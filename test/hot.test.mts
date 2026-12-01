import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
// The client is published as one file. Its modules are in the directory it is built from.
import { createHotUpdater, type HotApi } from '../build/client/hot.js';

/** Stands for webpack's runtime: holds the build the page is at, and applies updates when asked. */
function createRuntime(start: string) {
  let hash = start;
  let status = 'idle';
  const checks: Array<{ resolve(updated: unknown[] | null): void; reject(error: Error): void }> = [];

  const api: HotApi = {
    status: () => status,
    check() {
      status = 'check';
      return new Promise((resolve, reject) => void checks.push({ resolve, reject }));
    },
  };

  return {
    api,
    currentHash: () => hash,
    checks,
    /** The update that was asked for is applied, and brings the page to a build. */
    async apply(to: string, modules: unknown[] = ['./src/popup.js']) {
      hash = to;
      status = 'idle';
      checks.shift()!.resolve(modules);
      await new Promise((resolve) => setImmediate(resolve));
    },
    /** There is no update to go from the build the page is at. */
    async missing() {
      status = 'idle';
      checks.shift()!.resolve(null);
      await new Promise((resolve) => setImmediate(resolve));
    },
    async fail(as: string) {
      status = as;
      checks.shift()!.reject(new Error('Aborted because ./src/popup.js is not accepted'));
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe('updating a page in place', () => {
  let reloads: number;
  const reload = () => {
    reloads += 1;
  };

  beforeEach(() => {
    reloads = 0;
    for (const level of ['info', 'warn', 'debug', 'error'] as const) mock.method(console, level, () => {});
  });

  afterEach(() => mock.restoreAll());

  const printed = (level: 'info' | 'warn') =>
    (console[level] as unknown as { mock: { calls: Array<{ arguments: unknown[] }> } }).mock.calls.map((call) =>
      String(call.arguments[0]),
    );

  it('asks webpack for the update, and leaves the page alone when it applies', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    assert.equal(runtime.checks.length, 1);
    await runtime.apply('h2');

    assert.equal(reloads, 0);
    assert.deepEqual(printed('info'), ['[webpack-ext-reloader] Updated 1 module without reloading']);
  });

  it('does nothing when the page is already at that build', () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h1');

    assert.equal(runtime.checks.length, 0);
  });

  it('keeps going until the page has caught up with the builds that followed', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    updater.update('h3');
    assert.equal(runtime.checks.length, 1, 'one update at a time');

    await runtime.apply('h2');
    assert.equal(runtime.checks.length, 1, 'then the next one');
    await runtime.apply('h3');

    assert.equal(runtime.checks.length, 0);
    assert.equal(reloads, 0);
  });

  it('says nothing about an update that only brought the runtime in step', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    await runtime.apply('h2', []);

    assert.deepEqual(printed('info'), []);
  });

  it('reloads the page when nothing in it accepts the update', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    await runtime.fail('abort');

    assert.equal(reloads, 1);
  });

  it('reloads the page when applying the update failed', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    await runtime.fail('fail');

    assert.equal(reloads, 1);
  });

  it('reloads the page when it is too far behind for webpack to have an update for it', async () => {
    const runtime = createRuntime('from-long-ago');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h9');
    await runtime.missing();

    assert.equal(reloads, 1);
  });

  it('reloads the page when the update could not be fetched, which leaves the runtime stuck', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    // webpack stays in this status when fetching the update fails.
    await runtime.fail('check');

    assert.equal(reloads, 1);
  });

  it('only reports a failure the runtime recovered from', async () => {
    const runtime = createRuntime('h1');
    const updater = createHotUpdater(runtime.api, runtime.currentHash, reload);

    updater.update('h2');
    await runtime.fail('idle');

    assert.equal(reloads, 0);
    assert.match(printed('warn')[0]!, /The update failed: Aborted because/);
  });
});
