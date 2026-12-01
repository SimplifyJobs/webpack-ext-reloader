import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseManifest, refersTo } from '../dist/plugin/manifest.js';

describe('parseManifest', () => {
  it('finds the service worker and the content scripts of a Manifest V3 extension', () => {
    const files = parseManifest(
      JSON.stringify({
        manifest_version: 3,
        background: { service_worker: 'background.js' },
        content_scripts: [
          { matches: ['<all_urls>'], js: ['content.js', 'vendor.js'], css: ['content.css'] },
          { matches: ['https://example.com/*'], js: ['example.js'] },
        ],
      }),
    );

    assert.deepEqual(files, {
      background: ['background.js'],
      content: ['content.js', 'vendor.js', 'example.js'],
      contentStyles: ['content.css'],
    });
  });

  it('finds the background scripts of a Manifest V2 or Firefox extension', () => {
    const files = parseManifest(JSON.stringify({ background: { scripts: ['polyfill.js', 'background.js'] } }));

    assert.deepEqual(files.background, ['polyfill.js', 'background.js']);
  });

  it('accepts both keys together, as cross-browser manifests have them', () => {
    const files = parseManifest(JSON.stringify({ background: { service_worker: 'sw.js', scripts: ['sw.js'] } }));

    assert.deepEqual(files.background, ['sw.js', 'sw.js']);
  });

  it('copes with a manifest that has neither', () => {
    assert.deepEqual(parseManifest('{ "name": "pages only" }'), { background: [], content: [], contentStyles: [] });
  });

  it('accepts comments, like browsers do', () => {
    const files = parseManifest(`{
      // The worker
      "background": { "service_worker": "background.js" }, /* trailing comma next */
    }`);

    assert.deepEqual(files.background, ['background.js']);
  });

  it('ignores values of the wrong type instead of failing on them', () => {
    const files = parseManifest(
      JSON.stringify({ background: { service_worker: 1, scripts: 'nope' }, content_scripts: [null, { js: 'nope' }] }),
    );

    assert.deepEqual(files, { background: [], content: [], contentStyles: [] });
  });

  it('rejects what is not a manifest', () => {
    assert.throws(() => parseManifest('null'), /not an object/);
    assert.throws(() => parseManifest('42'), /not an object/);
    assert.throws(() => parseManifest('[{ "background": { "service_worker": "background.js" } }]'), /not an object/);
    assert.throws(() => parseManifest('{ nope'));
  });
});

describe('refersTo', () => {
  it('matches a file named the same way on both sides', () => {
    assert.equal(refersTo(['background.js'], 'background.js'), true);
    assert.equal(refersTo(['background.js'], 'popup.js'), false);
  });

  it('ignores how the path starts', () => {
    assert.equal(refersTo(['./js/background.js'], 'js/background.js'), true);
    assert.equal(refersTo(['/js/background.js'], 'js\\background.js'), true);
  });

  it('matches when webpack writes inside the extension directory', () => {
    assert.equal(refersTo(['js/background.js'], 'background.js'), true);
  });

  it('matches when the extension directory is inside what webpack writes', () => {
    assert.equal(refersTo(['background.js'], 'extension/background.js'), true);
  });

  it('does not match a file whose name merely ends the same way', () => {
    assert.equal(refersTo(['background.js'], 'not-background.js'), false);
    assert.equal(refersTo(['js/background.js'], 'other/background.js'), false);
  });
});
