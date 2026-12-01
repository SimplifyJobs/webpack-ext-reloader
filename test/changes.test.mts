import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedAssets, changedEntries, type ChangedEntry, type Snapshot } from '../dist/plugin/changes.js';

/**
 * A build, from the hash of the modules of each entry and of each of its
 * other files. The modules named as style sheets are taken for some.
 */
function snapshot(entries: Record<string, Record<string, string>>, assets: Record<string, string> = {}): Snapshot {
  return {
    entries: new Map(
      Object.entries(entries).map(([name, modules]) => [
        name,
        {
          modules: new Map(Object.entries(modules)),
          styles: new Set(Object.keys(modules).filter((module) => module.endsWith('.css'))),
          // Named after the entry, whatever is in them.
          styleSheets: Object.keys(modules).some((module) => module.endsWith('.css')) ? [`${name}.css`] : [],
          files: [`${name}.js`],
        },
      ]),
    ),
    assets: new Map(Object.entries(assets)),
  };
}

const names = (entries: ChangedEntry[]) => entries.map(({ name }) => name);

describe('changedEntries', () => {
  const before = snapshot({
    background: { 'background.js': 'a' },
    popup: { 'popup.js': 'a', 'shared.js': 'a', 'popup.css': 'a' },
  });

  it('finds nothing between two builds of the same code', () => {
    const same = snapshot({
      background: { 'background.js': 'a' },
      popup: { 'popup.js': 'a', 'shared.js': 'a', 'popup.css': 'a' },
    });

    assert.deepEqual(changedEntries(before, same), []);
  });

  it('names the entries a module of which changed, was added or was removed', () => {
    const changed = snapshot({
      background: { 'background.js': 'a' },
      popup: { 'popup.js': 'b', 'shared.js': 'a', 'popup.css': 'a' },
    });
    const added = snapshot({
      background: { 'background.js': 'a', 'more.js': 'a' },
      popup: { 'popup.js': 'a', 'shared.js': 'a', 'popup.css': 'a' },
    });
    const removed = snapshot({ background: { 'background.js': 'a' }, popup: { 'popup.js': 'a', 'popup.css': 'a' } });

    assert.deepEqual(changedEntries(before, changed), [{ name: 'popup', stylesOnly: false }]);
    assert.deepEqual(changedEntries(before, added), [{ name: 'background', stylesOnly: false }]);
    assert.deepEqual(changedEntries(before, removed), [{ name: 'popup', stylesOnly: false }]);
  });

  it('says when style sheets are all that changed in an entry', () => {
    const restyled = snapshot({
      background: { 'background.js': 'a' },
      popup: { 'popup.js': 'a', 'shared.js': 'a', 'popup.css': 'b' },
    });
    const both = snapshot({
      background: { 'background.js': 'a' },
      popup: { 'popup.js': 'b', 'shared.js': 'a', 'popup.css': 'b' },
    });

    assert.deepEqual(changedEntries(before, restyled), [{ name: 'popup', stylesOnly: true }]);
    assert.deepEqual(changedEntries(before, both), [{ name: 'popup', stylesOnly: false }]);
  });

  it('names the entries that are new, and the ones that are gone', () => {
    const next = snapshot({ background: { 'background.js': 'a' }, options: { 'options.js': 'a' } });

    assert.deepEqual(changedEntries(before, next), [
      { name: 'options', stylesOnly: false },
      { name: 'popup', stylesOnly: false },
    ]);
    assert.deepEqual(names(changedEntries(next, before)), ['popup', 'options']);
  });
});

describe('changedAssets', () => {
  const before = snapshot({}, { 'manifest.json': 'a', 'popup.html': 'a', '_locales/en/messages.json': 'a' });

  it('finds nothing between two builds that wrote the same files', () => {
    const same = snapshot({}, { 'manifest.json': 'a', 'popup.html': 'a', '_locales/en/messages.json': 'a' });

    assert.deepEqual(changedAssets(before, same), []);
  });

  it('names the files whose content changed, the new ones, and the ones that are gone', () => {
    const next = snapshot({}, { 'manifest.json': 'a', 'popup.html': 'b', 'icon.png': 'a' });

    assert.deepEqual(changedAssets(before, next), ['popup.html', 'icon.png', '_locales/en/messages.json']);
  });
});
