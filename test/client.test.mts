import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createExtension, type FakeContext, type FakeExtension } from './helpers/browser.mts';
import {
  configure,
  copy,
  createProject,
  ExtensionReloader,
  watch,
  type Build,
  type PluginOptions,
  type Project,
} from './helpers/project.mts';
import { sleep, until } from './helpers/wait.mts';

/**
 * These run the bundles webpack builds, client included, in a stand-in for
 * the browser, against the server the plugin starts. Nothing of the
 * reloader is replaced: only the browser is.
 */

const MANIFEST = {
  manifest_version: 3,
  name: 'fixture',
  version: '1.0.0',
  background: { service_worker: 'background.js' },
  content_scripts: [{ matches: ['<all_urls>'], js: ['content.js'] }],
};

const FILES = {
  'manifest.json': JSON.stringify(MANIFEST),
  // Answers a message of its own, like the background of any extension.
  'src/background.js': `
    const api = globalThis.browser ?? globalThis.chrome;
    api.runtime.onMessage.addListener((message, sender, respond) => {
      if (message.type === 'greet') respond('hello');
    });
  `,
  'src/content.js': 'console.log("content");',
  'src/injected.js': 'console.log("injected");',
  'src/popup.js': `
    const api = globalThis.browser ?? globalThis.chrome;
    const report = (answer) => __ownMessage({ answer });
    const sent = api.runtime.sendMessage({ type: 'greet' }, globalThis.browser ? undefined : report);
    if (sent) sent.then(report);
  `,
  'src/options.js': 'console.log("options");',
};

const ENTRIES = {
  background: './src/background.js',
  content: './src/content.js',
  injected: './src/injected.js',
  popup: './src/popup.js',
  options: './src/options.js',
};

describe('the client, running in the extension', () => {
  let project: Project | undefined;
  let build: Build | undefined;
  let extension: FakeExtension | undefined;

  async function start(
    options: PluginOptions = { port: 0 },
    files: Record<string, string> = FILES,
    manifest: object = MANIFEST,
  ) {
    project = await createProject({ ...files, 'manifest.json': JSON.stringify(manifest) });
    build = await watch(
      configure(project, { entry: ENTRIES, plugins: [copy('manifest.json'), new ExtensionReloader(options)] }),
    );
    extension = createExtension({ manifest });

    return { extension, build, project };
  }

  const bundle = (name: string) => project!.read(join('dist', `${name}.js`));

  /** Loads an entry in a context, as the browser does when the context is created. */
  const load = async (context: FakeContext, name: string) => {
    context.run(await bundle(name));
    return context;
  };

  const connections = () => build!.logs.filter(({ message }) => message.startsWith('Connected to')).length;

  /** Loads an entry in a context that connects to the server, and waits for it to be connected. */
  const loadConnected = async (context: FakeContext, name: string) => {
    const expected = connections() + 1;
    await load(context, name);
    await until(() => connections() === expected, `${name} to connect`);
    return context;
  };

  async function edit(file: string, content: string) {
    const next = build!.nextBuild();
    await project!.write(file, content);
    await next;
    await build!.idle();
  }

  const printed = (context: FakeContext, level?: string) =>
    context.console.filter((entry) => !level || entry.level === level).map(({ message }) => message);

  afterEach(async () => {
    extension?.close();
    await build?.close();
    await project?.remove();
    extension = undefined;
    build = undefined;
    project = undefined;
  });

  describe('in a service worker', () => {
    it('connects, and says so', async () => {
      await start();
      const background = await loadConnected(extension!.background(), 'background');

      await until(() => printed(background, 'info').length > 0, 'the client to report');
      assert.deepEqual(printed(background, 'info'), ['[webpack-ext-reloader] Connected, watching for changes']);
      assert.deepEqual(printed(background, 'error'), []);
    });

    it('reloads the extension when the background changes', async () => {
      await start();
      await loadConnected(extension!.background(), 'background');

      await edit('src/background.js', 'console.log("edited");');

      await until(() => extension!.reloads === 1, 'the extension to reload');
    });

    it('reloads the tabs running a content script once the extension is back, and only those', async () => {
      await start();
      await loadConnected(extension!.background(), 'background');
      await load(extension!.tab(1), 'content');
      await load(extension!.tab(4), 'content');
      extension!.emptyTab(2);

      await edit('src/content.js', 'console.log("content, edited");');
      await until(() => extension!.reloads === 1, 'the extension to reload');
      assert.deepEqual(extension!.reloadedTabs, [], 'not before the extension has restarted');

      // What the browser does when an extension reloads: its contexts go
      // away, and the background starts again from the new files.
      extension!.shutdown();
      await loadConnected(extension!.background(), 'background');

      await until(() => extension!.reloadedTabs.length === 2, 'the tabs to reload');
      assert.deepEqual(extension!.reloadedTabs.sort(), [1, 4]);
      assert.equal(extension!.reloads, 1, 'and the extension is left alone');
    });

    it('leaves the tabs alone when asked to', async () => {
      await start({ port: 0, reloadPage: false });
      await loadConnected(extension!.background(), 'background');
      await load(extension!.tab(1), 'content');

      await edit('src/content.js', 'console.log("content, edited");');
      await until(() => extension!.reloads === 1, 'the extension to reload');
      extension!.shutdown();
      await loadConnected(extension!.background(), 'background');
      await sleep(100);

      assert.deepEqual(extension!.reloadedTabs, []);
    });

    it('tries again when the browser did not reload the extension', async () => {
      await start();
      // The stand-in only counts the calls: the context stays, as if the browser had ignored it.
      await loadConnected(extension!.background(), 'background');

      await edit('src/background.js', 'console.log("edited");');
      await until(() => extension!.reloads === 1, 'the extension to be asked to reload');

      await edit('src/background.js', 'console.log("edited again");');
      await sleep(300);
      assert.equal(extension!.reloads, 1, 'not while the first one may still be under way');

      // What was asked for in the meantime is not lost: it gets its turn once the first one had its chance.
      await until(() => extension!.reloads === 2, 'the extension to be asked to reload again');
    });

    it('learns that an entry is a content script when the manifest does not say so', async () => {
      await start();
      await loadConnected(extension!.background(), 'background');
      // Injected by the extension at some point, with the scripting API.
      await load(extension!.tab(1), 'injected');
      await until(
        () => build!.logs.some(({ message }) => message.includes('runs the entry "injected" as a content script')),
        'the plugin to learn what the entry is',
      );

      await edit('src/injected.js', 'console.log("injected, edited");');

      await until(() => extension!.reloads === 1, 'the extension to reload');
    });

    it('keeps running when the code of the extension fails to load, so that fixing it reloads', async () => {
      await start({ port: 0 }, { ...FILES, 'src/background.js': 'throw new Error("broken");' });
      const background = extension!.background();
      const expected = connections() + 1;

      await assert.rejects(load(background, 'background'), /broken/);
      await until(() => connections() === expected, 'the client to connect anyway');

      await edit('src/background.js', 'console.log("fixed");');

      await until(() => extension!.reloads === 1, 'the extension to reload');
    });

    it('prints the errors of a build that fails, and does not reload', async () => {
      await start();
      const background = await loadConnected(extension!.background(), 'background');

      await edit('src/background.js', 'import "./missing.js";');

      await until(() => printed(background, 'error').length > 0, 'the errors to be printed');
      assert.match(printed(background, 'error')[0]!, /The build failed, the extension was not reloaded/);
      assert.match(printed(background, 'error')[0]!, /Can't resolve '\.\/missing\.js'/);
      assert.equal(extension!.reloads, 0);
    });

    it('catches up after webpack is restarted', async () => {
      const { build: first } = await start();
      const port = await first.port();
      await loadConnected(extension!.background(), 'background');

      await first.close();
      await project!.write('src/background.js', 'console.log("edited while webpack was not running");');
      build = await watch(
        configure(project!, { entry: ENTRIES, plugins: [copy('manifest.json'), new ExtensionReloader({ port })] }),
      );

      await until(() => extension!.reloads === 1, 'the extension to reload', 20_000);
    });
  });

  describe('in a background page', () => {
    it('is recognised, and reloads the extension', async () => {
      await start();
      extension = createExtension({
        manifest: { ...MANIFEST, background: { scripts: ['background.js'] } },
        promises: true,
      });
      await loadConnected(extension.backgroundPage(), 'background');

      await edit('src/background.js', 'console.log("edited");');

      await until(() => extension!.reloads === 1, 'the extension to reload');
    });
  });

  describe('with Hot Module Replacement on', () => {
    // webpack then looks for the script element that loaded each entry,
    // and a content script does not come from one.
    it('still starts in a content script, and lets its own code run', async () => {
      await start({ port: 0, hmr: true });
      await loadConnected(extension!.background(), 'background');
      const tab = await load(extension!.tab(1), 'content');

      assert.deepEqual(printed(tab, 'log'), ['content'], 'the code of the content script ran');

      await edit('src/content.js', 'console.log("content, edited");');
      await until(() => extension!.reloads === 1, 'the extension to reload');
      extension!.shutdown();
      await loadConnected(extension!.background(), 'background');
      await until(() => extension!.reloadedTabs.length === 1, 'the tab to reload');
    });

    it('still fails the way webpack does where there is no extension to fall back on', async () => {
      await start({ port: 0, hmr: true });
      const { default: vm } = await import('node:vm');
      const code = await bundle('injected');

      assert.throws(
        () => vm.runInContext(code, vm.createContext({ console: { log() {} } })),
        /Automatic publicPath is not supported in this browser/,
      );
    });
  });

  describe('in Firefox', () => {
    const firefox = (manifest: object) => createExtension({ manifest, promises: true });
    const warnings = (context: FakeContext) =>
      printed(context, 'warn').filter((message) => /Firefox will not let/.test(message));

    it('explains why nothing reloads under the default policy of Manifest V3', async () => {
      await start();
      extension = firefox({ ...MANIFEST, background: { scripts: ['background.js'] } });
      const background = await load(extension.backgroundPage(), 'background');
      const popup = await load(extension.page('/popup.html'), 'popup');

      assert.equal(warnings(background).length, 1);
      assert.match(warnings(background)[0]!, /"extension_pages": "script-src 'self'"/);
      assert.equal(warnings(popup).length, 1);
    });

    it('explains it too when the policy of the extension asks for the upgrade itself', async () => {
      await start();
      extension = firefox({
        ...MANIFEST,
        content_security_policy: { extension_pages: "script-src 'self'; upgrade-insecure-requests" },
      });

      assert.equal(warnings(await load(extension.backgroundPage(), 'background')).length, 1);
    });

    it('has nothing to say once the policy lets the connection through', async () => {
      await start();
      extension = firefox({ ...MANIFEST, content_security_policy: { extension_pages: "script-src 'self'" } });

      assert.deepEqual(warnings(await loadConnected(extension.backgroundPage(), 'background')), []);
    });

    it('has nothing to say about Manifest V2 either, nor in other browsers', async () => {
      await start();
      extension = firefox({ ...MANIFEST, manifest_version: 2 });
      assert.deepEqual(warnings(await loadConnected(extension.backgroundPage(), 'background')), []);

      extension.shutdown();
      extension = createExtension({ manifest: MANIFEST });
      assert.deepEqual(warnings(await loadConnected(extension.background(), 'background')), []);
    });
  });

  describe('in a page of the extension', () => {
    it('reloads the page when its code changes, and nothing else', async () => {
      await start();
      await loadConnected(extension!.background(), 'background');
      const popup = await loadConnected(extension!.page('/popup.html'), 'popup');
      const options = await loadConnected(extension!.page('/options.html'), 'options');

      await edit('src/popup.js', 'console.log("popup, edited");');

      await until(() => popup.reloaded, 'the popup to reload');
      await sleep(100);
      assert.equal(options.reloaded, false);
      assert.equal(extension!.reloads, 0);
    });

    it('tells apart several entries loaded in the same page', async () => {
      await start();
      const page = extension!.page('/popup.html');
      await loadConnected(page, 'popup');
      // Shares the connection of the first one.
      await load(page, 'options');

      await edit('src/options.js', 'console.log("options, edited");');

      await until(() => page.reloaded, 'the page to reload');
    });

    it('reloads the extension itself when no background is there to do it', async () => {
      await start();
      await loadConnected(extension!.page('/popup.html'), 'popup');

      await edit('src/content.js', 'console.log("content, edited");');

      await until(() => extension!.reloads === 1, 'the extension to reload');
    });

    describe('when the extension has no background', () => {
      // Nothing of such an extension starts by itself once it has reloaded,
      // to reload the tabs that still run the content scripts it had before.
      const { background: _, ...withoutBackground } = MANIFEST;

      it('has the tabs running a content script reload themselves, once the extension has reloaded', async () => {
        await start({ port: 0 }, FILES, withoutBackground);
        await loadConnected(extension!.page('/popup.html'), 'popup');
        const tab = await load(extension!.tab(1), 'content');
        extension!.emptyTab(2);

        await edit('src/content.js', 'console.log("content, edited");');
        await until(() => extension!.reloads === 1, 'the popup to reload the extension');
        assert.equal(tab.reloaded, false, 'not before the extension has: the tab would get the same content script');

        // The browser goes through with it, which closes the popup.
        extension!.shutdown();

        await until(() => tab.reloaded, 'the tab to reload itself');
        assert.deepEqual(extension!.reloadedTabs, [], 'nothing was left to reload it from the outside');
      });

      it('reloads the whole tab when the content script only runs in a frame of it', async () => {
        await start({ port: 0 }, FILES, withoutBackground);
        await loadConnected(extension!.page('/popup.html'), 'popup');
        const frame = await load(extension!.tab(1, 'https://example.com/embedded', 'same-origin'), 'content');

        await edit('src/content.js', 'console.log("content, edited");');
        await until(() => extension!.reloads === 1, 'the popup to reload the extension');
        extension!.shutdown();

        await until(() => frame.tabReloaded, 'the frame to reload its tab');
        assert.equal(frame.reloaded, false, 'the frame alone would leave what the script did to the page around it');
      });

      it('reloads the frame alone when the page around it is out of its reach', async () => {
        await start({ port: 0 }, FILES, withoutBackground);
        await loadConnected(extension!.page('/popup.html'), 'popup');
        const frame = await load(extension!.tab(1, 'https://embedded.example/', 'cross-origin'), 'content');

        await edit('src/content.js', 'console.log("content, edited");');
        await until(() => extension!.reloads === 1, 'the popup to reload the extension');
        extension!.shutdown();

        await until(() => frame.reloaded, 'the frame to reload itself');
        assert.equal(frame.tabReloaded, false);
      });

      it('leaves the tabs alone when the browser did not reload the extension after all', async () => {
        await start({ port: 0 }, FILES, withoutBackground);
        await loadConnected(extension!.page('/popup.html'), 'popup');
        const tab = await load(extension!.tab(1), 'content');

        await edit('src/content.js', 'console.log("content, edited");');
        await until(() => extension!.reloads === 1, 'the popup to ask for the extension to reload');
        await sleep(1_500);

        assert.equal(tab.reloaded, false);
      });

      it('leaves the tabs alone when asked to', async () => {
        await start({ port: 0, reloadPage: false }, FILES, withoutBackground);
        await loadConnected(extension!.page('/popup.html'), 'popup');
        const tab = await load(extension!.tab(1), 'content');

        await edit('src/content.js', 'console.log("content, edited");');
        await until(() => extension!.reloads === 1, 'the popup to reload the extension');
        extension!.shutdown();
        await sleep(1_500);

        assert.equal(tab.reloaded, false);
      });
    });

    it('reloads once when it was loaded from an older build, and then stops', async () => {
      await start();
      const old = await bundle('popup');
      await edit('src/popup.js', 'console.log("popup, edited");');
      const storage = new Map<string, string>();

      const first = extension!.page('/popup.html', storage);
      first.run(old);
      await until(() => first.reloaded, 'the page to reload');

      // The reload did not help: the browser serves the same old files.
      const second = extension!.page('/popup.html', storage);
      second.run(old);
      await until(() => printed(second, 'warn').length > 0, 'the page to give up');

      assert.equal(second.reloaded, false);
      assert.match(printed(second, 'warn')[0]!, /still runs an older build after reloading/);
    });

    it('does not reload a second time either for a change it was told about as it happened', async () => {
      await start();
      const old = await bundle('popup');
      const storage = new Map<string, string>();
      const first = await loadConnected(extension!.page('/popup.html', storage), 'popup');

      await edit('src/popup.js', 'console.log("popup, edited");');
      await until(() => first.reloaded, 'the page to reload');

      // The browser serves the same old files here too.
      const second = extension!.page('/popup.html', storage);
      second.run(old);
      await until(() => printed(second, 'warn').length > 0, 'the page to give up');

      assert.equal(second.reloaded, false);
    });
  });

  describe('alongside the code of the extension', () => {
    it('leaves the messages of the extension to the extension', async () => {
      await start();
      await loadConnected(extension!.background(), 'background');
      await loadConnected(extension!.page('/popup.html'), 'popup');

      await until(() => extension!.ownMessages.length === 1, 'the popup to get its answer');
      assert.deepEqual(extension!.ownMessages, [{ answer: 'hello' }]);
    });

    it('works the same with the promise based APIs of Firefox', async () => {
      await start();
      extension = createExtension({ manifest: MANIFEST, promises: true });
      await loadConnected(extension.background(), 'background');
      await load(extension.tab(1), 'content');
      await loadConnected(extension.page('/popup.html'), 'popup');

      await until(() => extension!.ownMessages.length === 1, 'the popup to get its answer');
      assert.deepEqual(extension.ownMessages, [{ answer: 'hello' }]);

      await edit('src/content.js', 'console.log("content, edited");');
      await until(() => extension!.reloads === 1, 'the extension to reload');
      extension.shutdown();
      await loadConnected(extension.background(), 'background');

      await until(() => extension!.reloadedTabs.length === 1, 'the tab to reload');
      assert.deepEqual(extension.reloadedTabs, [1]);
    });

    it('does not report failures of its own when nothing answers', async () => {
      await start();
      // No background: nothing receives what the page and the content script send.
      const popup = await loadConnected(extension!.page('/popup.html'), 'popup');
      const tab = await load(extension!.tab(1), 'content');
      await sleep(100);

      assert.deepEqual([...printed(popup, 'error'), ...printed(tab, 'error')], []);
    });
  });

  describe('outside an extension', () => {
    it('does nothing at all', async () => {
      await start();
      const before = connections();
      // The same bundle, loaded somewhere the extension APIs do not exist:
      // a script the extension injects in the page's own world, for one.
      const { default: vm } = await import('node:vm');
      const output: unknown[] = [];
      const sandbox = vm.createContext({ console: { log: (...args: unknown[]) => void output.push(args) } });

      vm.runInContext(await bundle('injected'), sandbox);
      await sleep(200);

      assert.deepEqual(output, [['injected']], 'the code of the entry ran, and nothing else was printed');
      assert.equal(connections(), before);
      assert.deepEqual(Object.getOwnPropertySymbols(sandbox), [], 'nothing was left behind');
    });
  });
});
