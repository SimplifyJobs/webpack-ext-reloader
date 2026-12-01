import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { until } from '../helpers/wait.mts';
import { buildSample, findFirefox, loadInFirefox, shows, type LoadedInFirefox, type Sample } from './harness.mts';

/**
 * Loads the sample extension in Firefox, where the background is a script
 * rather than a service worker, and the APIs return promises.
 */

// Read by the configuration of the sample, to build the manifest Firefox wants.
process.env.TARGET_BROWSER = 'firefox';

const BADGE = '.wer-sample-badge';
const firefox = findFirefox();

if (!firefox && process.env.CI) {
  throw new Error('Firefox is required to run these tests.');
}

describe('in Firefox', { skip: firefox ? false : 'Firefox is not installed', concurrency: false }, () => {
  let sample: Sample;
  let loaded: LoadedInFirefox;

  before(async () => {
    sample = await buildSample();
    loaded = await loadInFirefox(firefox!, sample.extension);
    await until(() => sample.count('Connected to Firefox (background)') === 1, 'the background to connect', 30_000);
  });

  after(async () => {
    await loaded?.close();
    await sample?.close();
  });

  it('reloads the extension when the background changes', async () => {
    await sample.edit('background.js', "'Sample extension installed'", "'Sample extension installed, edited'");

    await until(() => sample.count('Reloading the extension in Firefox') === 1, 'the extension to reload');
    await until(() => sample.count('Connected to Firefox (background)') === 2, 'the background to come back');
  });

  it('reloads the extension, then the tabs running its content script, when the content script changes', async () => {
    const tab = await loaded.openSite();
    await shows(tab, BADGE, 'webpack-ext-reloader sample');
    const reloads = sample.count('Reloading the extension in Firefox');

    await sample.edit('content-script.js', "'webpack-ext-reloader sample'", "'edited content script'");

    await shows(tab, BADGE, 'edited content script');
    assert.equal(sample.count('Reloading the extension in Firefox'), reloads + 1);
  });
});
