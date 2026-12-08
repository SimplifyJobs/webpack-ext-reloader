import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveOptions } from '../dist/plugin/options.js';

describe('resolveOptions', () => {
  it('fills the defaults in', () => {
    assert.deepEqual(resolveOptions(), {
      port: 9090,
      strictPort: false,
      reloadPage: true,
      keepAlive: true,
      hmr: false,
      manifest: undefined,
      entries: undefined,
    });
  });

  it('keeps a port that was asked for, and marks it as not negotiable', () => {
    const options = resolveOptions({ port: 9091 });

    assert.equal(options.port, 9091);
    assert.equal(options.strictPort, true);
  });

  it('reads the entries from the manifest unless they are stated', () => {
    assert.equal(resolveOptions({ manifest: 'manifest.json' }).entries, undefined);
  });

  it('completes stated entries with the default names, as version 1 did', () => {
    const { entries } = resolveOptions({ entries: { contentScript: ['a', 'b'] } });

    assert.deepEqual(
      [...entries!],
      [
        ['popup', 'page'],
        ['a', 'content'],
        ['b', 'content'],
        ['background', 'background'],
      ],
    );
  });

  it('keeps the default name of a kind that is given as undefined', () => {
    const { entries } = resolveOptions({ entries: { background: 'worker', contentScript: undefined } });

    assert.deepEqual([...entries!].sort(), [
      ['content-script', 'content'],
      ['popup', 'page'],
      ['worker', 'background'],
    ]);
  });

  it('lets a kind of entry be left out with null', () => {
    const { entries } = resolveOptions({ entries: { background: 'worker', contentScript: null, extensionPage: null } });

    assert.deepEqual([...entries!], [['worker', 'background']]);
  });

  it('gives an entry stated twice the role that reloads the most', () => {
    const { entries } = resolveOptions({
      entries: { background: 'shared', contentScript: 'shared', extensionPage: 'shared' },
    });

    assert.equal(entries!.get('shared'), 'background');
  });

  // https://github.com/rushilsrivastava/webpack-ext-reloader/issues/622
  it('does not let the options of an instance leak into the next one', () => {
    const first = resolveOptions({ port: 9091, entries: { contentScript: ['cs-a', 'cs-b', 'cs-c'] } });
    const second = resolveOptions({ entries: { contentScript: ['cs-x'] } });
    const third = resolveOptions();

    assert.equal(first.port, 9091);
    assert.equal(second.port, 9090);
    assert.equal(second.strictPort, false);
    assert.deepEqual(
      [...second.entries!.entries()].filter(([, role]) => role === 'content'),
      [['cs-x', 'content']],
    );
    assert.equal(third.port, 9090);
    assert.equal(third.entries, undefined);
  });

  it('accepts a null manifest as not set, as the version 1 CLI passed it', () => {
    assert.equal(resolveOptions({ manifest: null as unknown as undefined }).manifest, undefined);
  });

  describe('rejects', () => {
    const invalid: Array<[string, unknown, RegExp]> = [
      ['a port that is not a number', { port: '9090' }, /`port` must be an integer/],
      ['a port out of range', { port: 70000 }, /`port` must be an integer/],
      ['a reloadPage that is not a boolean', { reloadPage: 'yes' }, /`reloadPage` must be a boolean/],
      ['a keepAlive that is not a boolean', { keepAlive: 1 }, /`keepAlive` must be a boolean/],
      ['an hmr that is not a boolean', { hmr: 'yes' }, /`hmr` must be a boolean/],
      ['a manifest that is not a path', { manifest: {} }, /`manifest` must be the path/],
      ['an unknown option', { reload: true }, /unknown option `reload`/],
      ['an unknown kind of entry', { entries: { popup: 'popup' } }, /unknown entry kind `popup`/],
      ['entry names that are not strings', { entries: { contentScript: [1] } }, /`entries.contentScript` must be/],
      ['options that are not an object', 'yes', /expected an object/],
    ];

    for (const [name, options, message] of invalid) {
      it(name, () => {
        assert.throws(() => resolveOptions(options as never), message);
      });
    }
  });
});
