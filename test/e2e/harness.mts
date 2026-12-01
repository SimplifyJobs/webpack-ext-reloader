import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import webpack, { type Configuration, type Stats } from 'webpack';
import ExtensionReloader from '../../dist/index.js';
import { writeAtomically } from '../helpers/project.mts';
import { until } from '../helpers/wait.mts';

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dirname, '../..');

/** Where Google Chrome is installed, if it is. */
export async function findChrome(): Promise<string | undefined> {
  try {
    return await puppeteer.executablePath('chrome');
  } catch {
    return undefined;
  }
}

/** Where Firefox is installed, if it is. `FIREFOX_BIN` overrides the usual places. */
export function findFirefox(): string | undefined {
  const usual =
    process.platform === 'darwin'
      ? ['/Applications/Firefox.app/Contents/MacOS/firefox']
      : process.platform === 'win32'
        ? [join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Mozilla Firefox', 'firefox.exe')]
        : ['/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox'];

  return (process.env.FIREFOX_BIN ? [process.env.FIREFOX_BIN] : usual).find((path) => existsSync(path));
}

export interface Sample {
  /** The directory the extension is built in, to load in the browser. */
  extension: string;
  /** How many times the plugin logged a message containing some text. */
  count(text: string): number;
  /** Replaces some text in a source file of the sample, which starts a build. */
  edit(file: string, from: string, to: string): Promise<void>;
  close(): Promise<void>;
}

export interface SampleOptions {
  /** Leave the background out of the manifest, as an extension made of pages and content scripts has it. */
  background?: boolean;
}

/**
 * Builds a copy of the sample extension in watch mode, with the plugin as it
 * is published. A copy, so that editing it does not touch the repository.
 */
export async function buildSample(
  options: ConstructorParameters<typeof ExtensionReloader>[0] = {},
  { background = true }: SampleOptions = {},
): Promise<Sample> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'webpack-ext-reloader-e2e-')));
  const source = join(dir, 'sample');
  const extension = join(dir, 'extension');

  await cp(join(ROOT, 'sample'), source, {
    recursive: true,
    filter: (path) => !path.includes(`${join('sample', 'dist')}`),
  });

  if (!background) {
    const path = join(source, 'manifest.json');
    const { background: _, ...manifest } = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    await writeFile(path, JSON.stringify(manifest, null, 2));
  }

  const base = require('../../sample/webpack.config.js') as Configuration;
  const compiler = webpack({
    ...base,
    context: source,
    output: { ...base.output, path: extension },
    // The copy has no dependencies of its own.
    resolveLoader: { modules: [join(ROOT, 'node_modules')] },
    plugins: base.plugins!.map((plugin) =>
      // Hot Module Replacement is on in the sample.
      plugin instanceof ExtensionReloader ? new ExtensionReloader({ port: 0, hmr: true, ...options }) : plugin,
    ),
  })!;

  const logs: string[] = [];
  compiler.hooks.infrastructureLog.tap('e2e', (name, _level, args) => {
    if (name !== 'webpack-ext-reloader') {
      return undefined;
    }
    logs.push((args ?? []).join(' '));
    return true;
  });

  const builds: Stats[] = [];
  let failure: Error | undefined;
  const watching = compiler.watch({ aggregateTimeout: 20 }, (error, stats) => {
    if (error) failure = error;
    else if (stats?.hasErrors()) failure = new Error(stats.toString('errors-only'));
    else if (stats) builds.push(stats);
  })!;

  const close = async () => {
    await new Promise<void>((done) => watching.close(() => compiler.close(() => done())));
    await rm(dir, { recursive: true, force: true });
  };

  try {
    await until(() => builds.length > 0 || failure !== undefined, 'the sample to build', 60_000);
    if (failure) throw failure;
  } catch (error) {
    await close();
    throw error;
  }

  return {
    extension,
    count: (text) => logs.filter((message) => message.includes(text)).length,
    async edit(file, from, to) {
      const path = join(source, 'src', file);
      const content = await readFile(path, 'utf8');

      if (!content.includes(from)) {
        throw new Error(`"${from}" is not in ${file}`);
      }
      await writeAtomically(path, content.replace(from, to));
    },
    close,
  };
}

interface Site {
  url: string;
  close(): Promise<void>;
}

/** A website for the content script of the sample to run on. */
async function startSite(): Promise<Site> {
  const site = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>A website</title><h1>A website</h1>');
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));

  return {
    url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`,
    close: () =>
      new Promise<void>((done) => {
        site.close(() => done());
        site.closeAllConnections();
      }),
  };
}

/**
 * Sets a browser that has just been started up for a test, and closes it
 * if that fails: nothing would be left to do it otherwise, and the browser
 * would outlive the tests.
 */
async function prepare<Loaded>(
  browser: Browser,
  setUp: (site: Site, close: () => Promise<void>) => Promise<Loaded>,
): Promise<Loaded> {
  let site: Site | undefined;
  const child = browser.process();
  const close = async () => {
    await browser.close();
    // The helpers of a browser can outlive it for a while, and hold on to
    // the pipes it was started with. Waiting for them would keep the tests
    // from finishing long after they have passed.
    for (const stream of child?.stdio ?? []) {
      stream?.destroy();
    }
    await site?.close();
  };

  try {
    site = await startSite();
    return await setUp(site, close);
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

export interface LoadedExtension {
  browser: Browser;
  id: string;
  /** Opens a tab on a website, where the content script of the sample runs. */
  openSite(): Promise<Page>;
  /** Opens a page of the extension in a tab. */
  openPage(path: string): Promise<Page>;
  /** Whether the service worker has been stopped since the last call. */
  workerStopped(): boolean;
  close(): Promise<void>;
}

/** Starts Chrome with an unpacked extension loaded, the way someone developing it has it. */
export async function loadInChrome(extension: string): Promise<LoadedExtension> {
  const browser = await puppeteer.launch({
    channel: 'chrome',
    headless: true,
    // Loading extensions goes through the pipe in the Chrome that is distributed.
    pipe: true,
    enableExtensions: [extension],
    // The sandbox of Chrome cannot start in the containers CI runs in.
    args: process.env.CI ? ['--no-sandbox'] : [],
  });

  return prepare(browser, async (site, close) => {
    // Chrome disables an unpacked extension that reloads unless developer mode
    // is on. It is for whoever loaded one by hand, but not in a new profile.
    const settings = await browser.newPage();
    await settings.goto('chrome://extensions');
    await settings.evaluate(
      () =>
        new Promise<void>((done) => {
          type Settings = { updateProfileConfiguration(update: { inDeveloperMode: boolean }, done: () => void): void };
          const { developerPrivate } = (globalThis as unknown as { chrome: { developerPrivate: Settings } }).chrome;
          developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, done);
        }),
    );

    // Asked for rather than read off the service worker: not every extension has one.
    const id = await settings.evaluate(
      () =>
        new Promise<string | undefined>((done) => {
          type Item = { id: string; location: string };
          type Extensions = { getExtensionsInfo(options: object, done: (items: Item[]) => void): void };
          const { developerPrivate } = (globalThis as unknown as { chrome: { developerPrivate: Extensions } }).chrome;
          developerPrivate.getExtensionsInfo({}, (items) =>
            done(items.find((item) => item.location === 'UNPACKED')?.id),
          );
        }),
    );
    if (!id) {
      throw new Error('Chrome did not load the extension.');
    }
    await settings.close();

    let stopped = false;
    browser.on('targetdestroyed', (target) => {
      if (target.type() === 'service_worker') stopped = true;
    });

    const open = async (address: string) => {
      const page = await browser.newPage();
      await page.goto(address);
      return page;
    };

    return {
      browser,
      id,
      openSite: () => open(site.url),
      openPage: (path) => open(`chrome-extension://${id}/${path}`),
      workerStopped() {
        const result = stopped;
        stopped = false;
        return result;
      },
      close,
    };
  });
}

export interface LoadedInFirefox {
  browser: Browser;
  /** Opens a tab on a website, where the content script of the sample runs. */
  openSite(): Promise<Page>;
  close(): Promise<void>;
}

/** Starts Firefox with the extension installed as a temporary add-on, as `about:debugging` does. */
export async function loadInFirefox(executablePath: string, extension: string): Promise<LoadedInFirefox> {
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath,
    headless: true,
    // Firefox can take longer than the default of 30 seconds to start, on a
    // machine that is running the tests of Chrome at the same time.
    timeout: 120_000,
  });

  return prepare(browser, async (site, close) => {
    await browser.installExtension(extension);

    return {
      browser,
      async openSite() {
        const page = await browser.newPage();
        await page.goto(site.url);
        return page;
      },
      close,
    };
  });
}

/** The text of an element, or `null` while it is not there, the page reloading included. */
export const textOf = (page: Page, selector: string): Promise<string | null> =>
  page.evaluate((query) => document.querySelector(query)?.textContent ?? null, selector).catch(() => null);

/** Waits for an element of a page to show some text, through any number of reloads. */
export const shows = (page: Page, selector: string, text: string, timeout = 15_000): Promise<void> =>
  until(async () => (await textOf(page, selector)) === text, `"${text}" to show in ${selector}`, timeout);
