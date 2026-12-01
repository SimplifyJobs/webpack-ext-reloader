import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Page } from 'puppeteer-core';
import { sleep, until } from '../helpers/wait.mts';
import { buildSample, findChrome, loadInChrome, shows, textOf, type LoadedExtension, type Sample } from './harness.mts';

/**
 * Loads the sample extension in Google Chrome, edits its files, and checks
 * what the browser ends up running. This is the only place where the
 * behaviour of a real Manifest V3 service worker is exercised.
 */

const BADGE = '.wer-sample-badge';
const EDITED_COLOUR = 'rgb(200, 30, 30)';
const chrome = await findChrome();

const colourOf = (page: Page, selector: string) =>
  page.evaluate((query) => getComputedStyle(document.querySelector(query)!).color, selector).catch(() => null);

/** Clicks the counter of the popup, whose count only lives in the page: a reload resets it. */
async function clickCounter(page: Page, times: number) {
  for (let click = 0; click < times; click++) {
    await page.click('#counter');
  }
}

if (!chrome && process.env.CI) {
  throw new Error('Google Chrome is required to run these tests.');
}

describe('in Google Chrome', { skip: chrome ? false : 'Google Chrome is not installed', concurrency: true }, () => {
  // One after the other: they share a browser, and each expects to be the only one editing.
  describe('editing the extension', { concurrency: false }, () => {
    let sample: Sample;
    let loaded: LoadedExtension;

    before(async () => {
      sample = await buildSample();
      loaded = await loadInChrome(sample.extension);
      await until(() => sample.count('Connected to Chrome (background)') === 1, 'the service worker to connect');
    });

    after(async () => {
      await loaded?.close();
      await sample?.close();
    });

    it('reloads the extension, then the tabs running its content script, when the content script changes', async () => {
      const tab = await loaded.openSite();
      await shows(tab, BADGE, 'webpack-ext-reloader sample');

      await sample.edit('content-script.js', "'webpack-ext-reloader sample'", "'edited content script'");

      await shows(tab, BADGE, 'edited content script');
      assert.equal(sample.count('Reloading the extension in Chrome'), 1);
      await tab.close();
    });

    it('only reloads the page when a page of the extension changes', async () => {
      const popup = await loaded.openPage('popup.html');
      await shows(popup, '#title', 'Hello from the popup');
      // The popup asks the background, through the messaging of the extension itself.
      await shows(popup, '#greeting', 'Hello from the background');
      await clickCounter(popup, 2);
      const reloads = sample.count('Reloading the extension');
      const connections = sample.count('Connected to Chrome (background)');

      // Nothing accepts the updates of this module, so the page has to reload.
      await sample.edit('popup.js', 'Clicked ${clicks} times', 'Pressed ${clicks} times');
      await until(async () => (await textOf(popup, '#counter')) === 'Clicked 0 times', 'the popup to reload');
      await clickCounter(popup, 1);

      assert.equal(await textOf(popup, '#counter'), 'Pressed 1 times', 'the page runs the new code');
      assert.equal(sample.count('Reloading the extension'), reloads, 'the extension kept running');
      assert.equal(sample.count('Connected to Chrome (background)'), connections, 'and so did its service worker');
      await popup.close();
    });

    it('updates a page in place when one of its modules accepts the change', async () => {
      const popup = await loaded.openPage('popup.html');
      await shows(popup, '#title', 'Hello from the popup');
      await clickCounter(popup, 3);

      await sample.edit('title.js', 'Hello from the popup', 'Hello from the edited popup');

      await shows(popup, '#title', 'Hello from the edited popup');
      assert.equal(await textOf(popup, '#counter'), 'Pressed 3 times', 'the page was not reloaded');
      await popup.close();
    });

    it('applies a change to a style sheet without reloading the page', async () => {
      const popup = await loaded.openPage('popup.html');
      await shows(popup, '#title', 'Hello from the edited popup');
      await clickCounter(popup, 3);
      assert.notEqual(await colourOf(popup, 'h1'), EDITED_COLOUR);

      await sample.edit('popup.css', 'color: #1d78c1;\n}\n\nbutton', `color: ${EDITED_COLOUR};\n}\n\nbutton`);

      await until(async () => (await colourOf(popup, 'h1')) === EDITED_COLOUR, 'the new colour to apply');
      assert.equal(await textOf(popup, '#counter'), 'Pressed 3 times', 'the page was not reloaded');
      await popup.close();
    });

    it('reloads the extension when the service worker changes', async () => {
      const reloads = sample.count('Reloading the extension');
      const connections = sample.count('Connected to Chrome (background)');

      await sample.edit('background.js', "'Sample extension installed'", "'Sample extension installed, edited'");

      await until(() => sample.count('Reloading the extension') === reloads + 1, 'the extension to reload');
      await until(
        () => sample.count('Connected to Chrome (background)') === connections + 1,
        'the service worker to come back',
      );
    });
  });

  describe('without Hot Module Replacement', () => {
    it('still applies a change to a style sheet without reloading the page', async () => {
      const sample = await buildSample({ hmr: false });
      const loaded = await loadInChrome(sample.extension);

      try {
        const popup = await loaded.openPage('popup.html');
        await shows(popup, '#title', 'Hello from the popup');
        await clickCounter(popup, 3);

        await sample.edit('popup.css', 'color: #1d78c1;\n}\n\nbutton', `color: ${EDITED_COLOUR};\n}\n\nbutton`);

        await until(async () => (await colourOf(popup, 'h1')) === EDITED_COLOUR, 'the new colour to apply');
        assert.equal(await textOf(popup, '#counter'), 'Clicked 3 times', 'the page was not reloaded');

        // Code cannot be swapped that way, so the page reloads for it.
        await sample.edit('title.js', 'Hello from the popup', 'Hello from the edited popup');
        await shows(popup, '#title', 'Hello from the edited popup');
        assert.equal(await textOf(popup, '#counter'), 'Clicked 0 times', 'the page was reloaded');

        // A style sheet that is only copied: changing it does not change the
        // hash of the build, and it still has to be fetched again each time.
        const options = await loaded.openPage('options.html');
        await shows(options, '#title', 'Options of the sample extension');
        await options.evaluate(() => {
          (globalThis as unknown as { stillThere?: boolean }).stillThere = true;
        });

        await sample.edit('options.css', 'color: #1d78c1;', `color: ${EDITED_COLOUR};`);
        await until(async () => (await colourOf(options, 'h1')) === EDITED_COLOUR, 'the first change to apply');
        await sample.edit('options.css', `color: ${EDITED_COLOUR};`, 'color: rgb(30, 140, 60);');
        await until(async () => (await colourOf(options, 'h1')) === 'rgb(30, 140, 60)', 'the second change to apply');

        const kept = await options.evaluate(() => (globalThis as unknown as { stillThere?: boolean }).stillThere);
        assert.equal(kept, true, 'the page was not reloaded');
      } finally {
        await loaded.close();
        await sample.close();
      }
    });
  });

  // Nothing of such an extension starts by itself once it has reloaded: a
  // page of it has to be open for it to reload at all, and closes with it.
  describe('an extension without a background', () => {
    it('reloads the tabs running a content script when a page of the extension reloaded it', async () => {
      const sample = await buildSample({}, { background: false });
      const loaded = await loadInChrome(sample.extension);

      try {
        const tab = await loaded.openSite();
        await shows(tab, BADGE, 'webpack-ext-reloader sample');
        await loaded.openPage('popup.html');
        await until(() => sample.count('Connected to Chrome (page)') === 1, 'the popup to connect');

        await sample.edit('content-script.js', "'webpack-ext-reloader sample'", "'edited without a background'");

        await until(() => sample.count('Reloading the extension in Chrome') === 1, 'the popup to reload the extension');
        await shows(tab, BADGE, 'edited without a background');
      } finally {
        await loaded.close();
        await sample.close();
      }
    });
  });

  // Chrome stops a service worker that has been idle for 30 seconds, which
  // is what used to cut the extension off from the reload server.
  describe('leaving the service worker idle', () => {
    it('keeps it running, and connected, for as long as webpack is watching', async () => {
      const sample = await buildSample();
      const loaded = await loadInChrome(sample.extension);

      try {
        const tab = await loaded.openSite();
        await shows(tab, BADGE, 'webpack-ext-reloader sample');
        loaded.workerStopped();

        await sleep(40_000);
        assert.equal(loaded.workerStopped(), false, 'the service worker was not stopped');

        await sample.edit('content-script.js', "'webpack-ext-reloader sample'", "'edited after a while'");
        await shows(tab, BADGE, 'edited after a while');
      } finally {
        await loaded.close();
        await sample.close();
      }
    });

    it('catches up as soon as it is woken, when it was allowed to stop', async () => {
      const sample = await buildSample({ keepAlive: false });
      const loaded = await loadInChrome(sample.extension);

      try {
        const tab = await loaded.openSite();
        await shows(tab, BADGE, 'webpack-ext-reloader sample');
        loaded.workerStopped();
        await until(() => loaded.workerStopped(), 'Chrome to stop the service worker', 60_000);

        await sample.edit('content-script.js', "'webpack-ext-reloader sample'", "'edited while asleep'");
        await until(() => sample.count('is not connected') === 1, 'the change to be held back');
        assert.equal(await textOf(tab, BADGE), 'webpack-ext-reloader sample', 'nothing can be reloaded yet');

        // Anything the extension does wakes its service worker up. Here, a
        // content script starting in a new tab.
        const other = await loaded.openSite();

        await shows(tab, BADGE, 'edited while asleep');
        await shows(other, BADGE, 'edited while asleep');
      } finally {
        await loaded.close();
        await sample.close();
      }
    });
  });
});
