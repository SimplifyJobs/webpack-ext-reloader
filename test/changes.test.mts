import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedAssets, changedEntries, type Snapshot } from '../dist/plugin/changes.js';

/** A build, from the hash of the modules of each entry and of each of its other files. */
function snapshot(entries: Record<string, Record<string, string>>, assets: Record<string, string> = {}): Snapshot {
  return {
    entries: new Map(
      Object.entries(entries).map(([name, modules]) => [
        name,
        { modules: new Map(Object.entries(modules)), files: [`${name}.js`] },
      ]),
    ),
    assets: new Map(Object.entries(assets)),
  };
}

describe('changedEntries', () => {
  const before = snapshot({ background: { 'background.js': 'a' }, popup: { 'popup.js': 'a', 'shared.js': 'a' } });

  it('finds nothing between two builds of the same code', () => {
    assert.deepEqual(
      changedEntries(
        before,
        snapshot({ background: { 'background.js': 'a' }, popup: { 'popup.js': 'a', 'shared.js': 'a' } }),
      ),
      [],
    );
  });

  it('names the entries a module of which changed, was added or was removed', () => {
    const changed = snapshot({ background: { 'background.js': 'a' }, popup: { 'popup.js': 'b', 'shared.js': 'a' } });
    const added = snapshot({
      background: { 'background.js': 'a', 'more.js': 'a' },
      popup: { 'popup.js': 'a', 'shared.js': 'a' },
    });
    const removed = snapshot({ background: { 'background.js': 'a' }, popup: { 'popup.js': 'a' } });

    assert.deepEqual(changedEntries(before, changed), ['popup']);
    assert.deepEqual(changedEntries(before, added), ['background']);
    assert.deepEqual(changedEntries(before, removed), ['popup']);
  });

  it('names the entries that are new, and the ones that are gone', () => {
    const next = snapshot({ background: { 'background.js': 'a' }, options: { 'options.js': 'a' } });

    assert.deepEqual(changedEntries(before, next), ['options', 'popup']);
  });
});

describe('changedAssets', () => {
  const before = snapshot({}, { 'manifest.json': 'a', 'popup.html': 'a', '_locales/en/messages.json': 'a' });

  it('finds nothing between two builds that wrote the same files', () => {
    assert.deepEqual(
      changedAssets(
        before,
        snapshot({}, { 'manifest.json': 'a', 'popup.html': 'a', '_locales/en/messages.json': 'a' }),
      ),
      [],
    );
  });

  it('names the files whose content changed, the new ones, and the ones that are gone', () => {
    const next = snapshot({}, { 'manifest.json': 'a', 'popup.html': 'b', 'icon.png': 'a' });

    assert.deepEqual(changedAssets(before, next), ['popup.html', 'icon.png', '_locales/en/messages.json']);
  });
});
