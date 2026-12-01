import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { afterEach, describe, it, mock } from 'node:test';
import WebSocket from 'ws';
import { ReloadServer, type ReloadServerOptions } from '../dist/server/ReloadServer.js';
import { connectContext, createLogger, type FakeContext } from './helpers/extension.mts';
import { sleep, until, withTimeout } from './helpers/wait.mts';

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

describe('ReloadServer', () => {
  let server: ReloadServer | undefined;
  let logger = createLogger();
  const contexts: FakeContext[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  async function start(options: Partial<ReloadServerOptions> = {}) {
    logger = createLogger();
    server = new ReloadServer({ port: 0, strictPort: true, logger, reloadInterval: 0, ...options });

    return server.listen();
  }

  const connections = () => logger.messages.filter(({ message }) => message.startsWith('Connected to')).length;

  /** Connects a context, and waits for the server to know about it, so that what follows happens in order. */
  async function connect(port: number, options?: Parameters<typeof connectContext>[1]) {
    const expected = connections() + 1;
    const context = await connectContext(port, options);
    contexts.push(context);
    await until(() => connections() === expected, 'the server to greet the context');

    return context;
  }

  /** Gives the server the time to react, for the cases where it is expected not to. */
  const settle = () => sleep(60);

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
    await server?.close();
    server = undefined;
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  describe('listening', () => {
    it('answers the probe clients send before opening a WebSocket', async () => {
      const port = await start();
      const response = await fetch(`http://localhost:${port}/`);

      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'webpack-ext-reloader');
    });

    it('only listens on the loopback interface', async () => {
      const port = await start();
      const { networkInterfaces } = await import('node:os');
      const external = Object.values(networkInterfaces())
        .flat()
        .find((address) => address && !address.internal && address.family === 'IPv4');

      if (!external) {
        return;
      }

      await assert.rejects(fetch(`http://${external.address}:${port}/`, { signal: AbortSignal.timeout(2_000) }));
    });

    it('moves on to the next port when the default one is taken', async () => {
      const blocker = createServer();
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      cleanups.push(() => new Promise<void>((resolve) => void blocker.close(() => resolve())));
      const taken = (blocker.address() as { port: number }).port;

      const port = await start({ port: taken, strictPort: false });

      assert.notEqual(port, taken);
      assert.ok(port > taken && port < taken + 10);
    });

    it('fails with an explanation when a port that was asked for is taken', async () => {
      const blocker = createServer();
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      cleanups.push(() => new Promise<void>((resolve) => void blocker.close(() => resolve())));
      const taken = (blocker.address() as { port: number }).port;

      await assert.rejects(start({ port: taken, strictPort: true }), new RegExp(`Port ${taken} is already in use`));
    });

    it('turns away pages that are not an extension', async () => {
      const port = await start();
      const socket = new WebSocket(`ws://localhost:${port}`, { origin: 'https://example.com' });
      cleanups.push(() => socket.terminate());
      const status = await withTimeout(
        new Promise<number | undefined>((resolve) => {
          socket.on('unexpected-response', (request, response) => {
            resolve(response.statusCode);
            request.destroy();
          });
          socket.on('error', () => resolve(undefined));
        }),
        'the connection to be refused',
      );

      assert.equal(status, 403);
    });

    it('accepts Firefox and Safari extensions too', async () => {
      const port = await start();

      await connect(port, { origin: 'moz-extension://0b5c2f6a-7c1d-4b0e-9a57-1a2b3c4d5e6f' });
      await connect(port, { origin: 'safari-web-extension://0B5C2F6A-7C1D-4B0E-9A57-1A2B3C4D5E6F' });
    });

    it('stops accepting connections once closed', async () => {
      const port = await start();
      await server!.close();

      await assert.rejects(fetch(`http://localhost:${port}/`));
    });
  });

  describe('changes that need the whole extension', () => {
    it('asks the background to reload the extension', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });

      await background.next('reload');
    });

    it('leaves the pages alone when a background is there to do it', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });
      const page = await connect(port, { role: 'page', hash: 'h1' });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await background.next('reload');
      await settle();

      assert.deepEqual(page.received, []);
    });

    it('asks a page instead when no background is connected', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const popup = await connect(port, { role: 'page', hash: 'h1' });
      const options = await connect(port, { role: 'page', hash: 'h1' });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await popup.next('reload');
      await settle();

      assert.deepEqual(options.received, [], 'one page is enough to reload the extension');
    });

    it('asks every browser the extension is loaded in', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const chrome = await connect(port, { hash: 'h1' });
      const firefox = await connect(port, {
        hash: 'h1',
        origin: 'moz-extension://0b5c2f6a-7c1d-4b0e-9a57-1a2b3c4d5e6f',
        userAgent: FIREFOX,
      });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });

      await Promise.all([chrome.next('reload'), firefox.next('reload')]);
    });

    it('says so when no extension is connected to reload', async () => {
      await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.publish({ hash: 'h2', change: { kind: 'extension' } });

      assert.ok(logger.messages.some(({ message }) => /is not connected/.test(message)));
    });

    it('does not forget a reload that fell due while the build was failing', async () => {
      const port = await start({ reloadInterval: 150 });
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await background.next('reload');
      // Too soon after the previous one, so this one waits. The build breaks before its turn comes.
      server!.publish({ hash: 'h3', change: { kind: 'extension' } });
      server!.fail(['Module not found']);
      await background.next('errors');
      await sleep(250);
      assert.equal(
        background.received.filter(({ type }) => type === 'reload').length,
        1,
        'not while the build is broken',
      );

      // Fixed in a way that changes nothing compared to the last build that worked.
      server!.publish({ hash: 'h3', change: { kind: 'none' } });

      await background.next('reload');
    });

    it('reloads again for a change that leaves the hash of the build as it was', async () => {
      // The manifest and the locales are copied: editing them builds nothing.
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      for (const edit of ['first', 'second', 'third']) {
        const background = await connect(port, { hash: 'h1' });
        server!.publish({ hash: 'h1', change: { kind: 'extension' } });

        await background.next('reload');
        background.send({ type: 'reloading', tabs: [] });
        await background.next('reloading-ack');
        await background.close();
        contexts.splice(contexts.indexOf(background), 1);

        const back = await connect(port, { hash: 'h1' });
        await settle();
        assert.deepEqual(back.received, [], `left alone once it is back from the ${edit} edit`);
        await back.close();
        contexts.splice(contexts.indexOf(back), 1);
      }
    });

    it('does not reload more often than the browser tolerates', async () => {
      const port = await start({ reloadInterval: 200 });
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });

      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      server!.publish({ hash: 'h3', change: { kind: 'extension' } });
      server!.publish({ hash: 'h4', change: { kind: 'extension' } });

      await background.next('reload');
      await settle();
      assert.equal(background.received.length, 1, 'the first one goes out right away, the others wait');

      await background.next('reload');
      await sleep(300);
      assert.equal(background.received.length, 2, 'the builds that followed are covered by a single reload');
    });
  });

  describe('reloading the tabs that run a content script', () => {
    it('acknowledges the tabs, and hands them back once the extension has restarted', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { hash: 'h1' });
      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await before.next('reload');

      before.send({ type: 'reloading', tabs: [3, 7] });
      await before.next('reloading-ack');
      await before.close();

      const after = await connect(port, { hash: 'h2' });

      assert.deepEqual(await after.next('reload-tabs'), { type: 'reload-tabs', tabs: [3, 7] });
      assert.equal(after.received.length, 1, 'and it is not asked to reload again');
    });

    it('does not hand the tabs to a page while a background is expected back', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { hash: 'h1' });
      before.send({ type: 'reloading', tabs: [3] });
      await before.next('reloading-ack');
      await before.close();

      const page = await connect(port, { role: 'page', hash: 'h1' });
      const after = await connect(port, { hash: 'h1' });

      await after.next('reload-tabs');
      assert.deepEqual(page.received, []);
    });

    it('hands them to whatever comes back when a page did the reloading', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { role: 'page', hash: 'h1' });
      before.send({ type: 'reloading', tabs: [5] });
      await before.next('reloading-ack');
      await before.close();

      const first = await connect(port, { role: 'page', hash: 'h1' });
      await first.next('reload-tabs');
      const second = await connect(port, { role: 'page', hash: 'h1' });
      await settle();

      assert.deepEqual(second.received, [], 'only once');
    });

    it('does not hand back the tabs of a context that said it would reload, and did not', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { hash: 'h1' });
      before.send({ type: 'reloading', tabs: [3] });
      await before.next('reloading-ack');

      // It is still there long after, then goes away for a reason of its own.
      mock.timers.enable({ apis: ['Date'], now: Date.now() });
      cleanups.push(() => mock.timers.reset());
      mock.timers.tick(11_000);
      await before.close();

      const after = await connect(port, { hash: 'h1' });
      await settle();

      assert.deepEqual(after.received, []);
    });

    it('has nothing to hand back when no tab ran a content script', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { hash: 'h1' });
      before.send({ type: 'reloading', tabs: [] });
      await before.next('reloading-ack');
      await before.close();

      const after = await connect(port, { hash: 'h1' });
      await settle();

      assert.deepEqual(after.received, []);
    });
  });

  describe('contexts that are out of date when they connect', () => {
    it('reloads a background that missed a change while it was asleep', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.publish({ hash: 'h2', change: { kind: 'extension' } });

      const background = await connect(port, { hash: 'h1' });

      await background.next('reload');
    });

    it('reloads a background that slept through a change that left the hash as it was', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const awake = await connect(port, { hash: 'h1' });
      await awake.close();

      server!.publish({ hash: 'h1', change: { kind: 'extension' } });
      const woken = await connect(port, { hash: 'h1' });

      await woken.next('reload');
    });

    it('leaves alone an extension that was only loaded after such a change', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.publish({ hash: 'h1', change: { kind: 'extension' } });

      const background = await connect(port, { hash: 'h1' });
      await settle();

      assert.deepEqual(background.received, []);
    });

    it('leaves a background alone when what it missed only concerned pages', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.publish({ hash: 'h2', change: { kind: 'pages', entries: ['popup'], assets: [], stylesOnly: false } });

      const background = await connect(port, { hash: 'h1' });
      await settle();

      assert.deepEqual(background.received, []);
    });

    it('reloads a background left over from another session', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      const background = await connect(port, { hash: 'from-yesterday' });

      await background.next('reload');
    });

    it('leaves a background alone when restarting webpack produced the build it already runs', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      const background = await connect(port, { hash: 'h1' });
      await settle();

      assert.deepEqual(background.received, []);
    });

    it('waits for the first build before judging what connected early', async () => {
      const port = await start();
      const stale = await connect(port, { hash: 'from-yesterday' });
      const fresh = await connect(port, { hash: 'h1', origin: 'chrome-extension://another' });
      await settle();
      assert.deepEqual(stale.received, []);

      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      await stale.next('reload');
      await settle();
      assert.deepEqual(fresh.received, []);
    });

    it('tells a page that loaded an older build to catch up', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.publish({ hash: 'h2', change: { kind: 'pages', entries: ['popup'], assets: [], stylesOnly: false } });

      const page = await connect(port, { role: 'page', hash: 'h1' });

      assert.deepEqual(await page.next('update'), {
        type: 'update',
        hash: 'h2',
        entries: null,
        assets: [],
        stylesOnly: false,
      });
    });

    it('gives up, and says why, when reloading does not bring the extension up to date', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      const first = await connect(port, { hash: 'another-directory' });
      await first.next('reload');
      first.send({ type: 'reloading', tabs: [] });
      await first.next('reloading-ack');
      await first.close();

      const second = await connect(port, { hash: 'another-directory' });
      await settle();

      assert.deepEqual(second.received, [], 'reloading again would never end');
      assert.ok(
        logger.messages.some(({ level, message }) => level === 'warn' && /still runs an older build/.test(message)),
      );
    });

    it('tries again when the extension was asked to reload but never did', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      const first = await connect(port, { hash: 'from-yesterday' });
      await first.next('reload');
      await first.close();

      const second = await connect(port, { hash: 'from-yesterday' });

      await second.next('reload');
    });
  });

  describe('changes that only concern pages', () => {
    it('tells the pages what changed, and not the background', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });
      const page = await connect(port, { role: 'page', hash: 'h1' });

      server!.publish({
        hash: 'h2',
        change: { kind: 'pages', entries: ['popup'], assets: ['popup.css'], stylesOnly: true },
      });

      assert.deepEqual(await page.next('update'), {
        type: 'update',
        hash: 'h2',
        entries: ['popup'],
        assets: ['popup.css'],
        stylesOnly: true,
      });
      await settle();
      assert.deepEqual(background.received, []);
    });

    it('stays quiet when nothing the extension uses changed', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });
      const page = await connect(port, { role: 'page', hash: 'h1' });

      server!.publish({ hash: 'h1', change: { kind: 'none' } });
      await settle();

      assert.deepEqual([...background.received, ...page.received], []);
    });
  });

  describe('failing builds', () => {
    it('passes the errors on, and does not reload anything', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const background = await connect(port, { hash: 'h1' });
      const page = await connect(port, { role: 'page', hash: 'h1' });

      server!.fail(['Module not found']);

      assert.deepEqual(await background.next('errors'), { type: 'errors', errors: ['Module not found'] });
      assert.deepEqual(await page.next('errors'), { type: 'errors', errors: ['Module not found'] });
    });

    it('does not judge what connects while the build is broken', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.fail(['Module not found']);

      const background = await connect(port, { hash: 'broken' });
      const page = await connect(port, { role: 'page', hash: 'broken' });
      await settle();

      assert.deepEqual([...background.received, ...page.received], []);
    });

    it('brings what loaded the broken build up to date once it is fixed, even by undoing the change', async () => {
      // Webpack writes the files of a build that fails too, and undoing the
      // mistake gives the last good build again: nothing changed since then.
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const before = await connect(port, { role: 'page', hash: 'h1', origin: 'chrome-extension://other' });
      server!.fail(['Module not found']);
      await before.next('errors');
      const page = await connect(port, { role: 'page', hash: 'broken' });
      const background = await connect(port, { hash: 'broken' });

      server!.publish({ hash: 'h1', change: { kind: 'none' } });

      assert.deepEqual(await page.next('update'), {
        type: 'update',
        hash: 'h1',
        entries: null,
        assets: [],
        stylesOnly: false,
      });
      await background.next('reload');
      await settle();
      assert.deepEqual(before.received, [{ type: 'errors', errors: ['Module not found'] }]);
    });

    it('tells a page that loaded the broken build to catch up only once', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      server!.fail(['Module not found']);
      const page = await connect(port, { role: 'page', hash: 'broken' });

      server!.publish({ hash: 'h2', change: { kind: 'pages', entries: ['popup'], assets: [], stylesOnly: false } });
      await page.next('update');
      await settle();

      assert.deepEqual(page.received, [{ type: 'update', hash: 'h2', entries: null, assets: [], stylesOnly: false }]);
    });
  });

  describe('what is not a message', () => {
    const garbage = [
      'null',
      '5',
      '"hello"',
      '[]',
      '{}',
      '{"type":"nope"}',
      '{"type":"hello"}',
      '{"type":"hello","role":"admin","hash":"h1"}',
      '{"type":"hello","role":"page","hash":5}',
      '{"type":"role","entry":5,"role":"content"}',
      '{"type":"role","entry":"popup","role":"nope"}',
      '{"type":"reloading"}',
      '{"type":"reloading","tabs":5}',
      '{"type":"reloading","tabs":["one"]}',
      'not json',
    ];

    it('is ignored, whoever sends it and whenever', async () => {
      const roles: unknown[] = [];
      const port = await start({ onRole: (...role) => void roles.push(role) });
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });

      const open = async (origin?: string) => {
        const socket = new WebSocket(`ws://localhost:${port}`, { origin });
        cleanups.push(() => socket.terminate());
        await new Promise((resolve) => socket.once('open', resolve));
        return socket;
      };

      // From something that never introduces itself.
      const stranger = await open();
      for (const message of garbage) stranger.send(message);

      // And from a context that did, and then goes away.
      const context = await open('chrome-extension://misbehaving');
      context.send(JSON.stringify({ type: 'hello', role: 'background', hash: 'h1' }));
      for (const message of garbage) context.send(message);
      await settle();
      await new Promise<void>((resolve) => {
        context.once('close', () => resolve());
        context.close();
      });
      await settle();

      // The server is still there, has learnt nothing, and has no tabs to hand over.
      assert.deepEqual(roles, []);
      const after = await connect(port, { hash: 'h1', origin: 'chrome-extension://misbehaving' });
      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await after.next('reload');
      assert.deepEqual(
        after.received.map(({ type }) => type),
        ['reload'],
      );
    });

    it('is refused when it is far larger than a message', async () => {
      const port = await start();
      server!.publish({ hash: 'h1', change: { kind: 'initial' } });
      const context = await connect(port, { hash: 'h1' });
      const big = new WebSocket(`ws://localhost:${port}`);
      cleanups.push(() => big.terminate());
      big.on('error', () => {});
      await new Promise((resolve) => big.once('open', resolve));
      const closed = new Promise<number>((resolve) => big.once('close', resolve));

      big.send(JSON.stringify({ type: 'reloading', tabs: Array.from({ length: 50_000 }, (_, index) => index) }));

      // 1009: the message is too big.
      assert.equal(await withTimeout(closed, 'the connection to be closed'), 1009);
      assert.deepEqual(context.received, []);
      server!.publish({ hash: 'h2', change: { kind: 'extension' } });
      await context.next('reload');
    });
  });

  describe('what the extension reports', () => {
    it('passes the role of an entry on', async () => {
      const roles: Array<[string, string]> = [];
      const port = await start({ onRole: (entry, role) => void roles.push([entry, role]) });
      const background = await connect(port);

      background.send({ type: 'role', entry: 'injected', role: 'content' });
      await until(() => roles.length === 1, 'the role to be reported');

      assert.deepEqual(roles, [['injected', 'content']]);
    });

    it('ignores what is sent before saying hello, and what it cannot read', async () => {
      const roles: unknown[] = [];
      const port = await start({ onRole: (...role) => void roles.push(role) });
      const socket = new WebSocket(`ws://localhost:${port}`);
      await new Promise((resolve) => socket.once('open', resolve));
      cleanups.push(() => socket.terminate());

      socket.send(JSON.stringify({ type: 'role', entry: 'sneaky', role: 'content' }));
      socket.send('not json');
      await settle();

      assert.deepEqual(roles, []);
    });
  });
});
