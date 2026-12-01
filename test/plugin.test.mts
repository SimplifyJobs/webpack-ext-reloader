import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { Configuration } from 'webpack';
import { connectContext, ORIGIN, type FakeContext } from './helpers/extension.mts';
import {
  configure,
  copy,
  createProject,
  ExtensionReloader,
  runOnce,
  watch,
  type Build,
  type PluginOptions,
  type Project,
} from './helpers/project.mts';
import { until } from './helpers/wait.mts';

const MANIFEST = JSON.stringify({
  manifest_version: 3,
  name: 'fixture',
  version: '1.0.0',
  background: { service_worker: 'background.js' },
  content_scripts: [{ matches: ['<all_urls>'], js: ['content.js'], css: ['content.css'] }],
});

const FILES = {
  'manifest.json': MANIFEST,
  'popup.html': '<script src="popup.js"></script>',
  'content.css': 'body { color: red; }',
  '_locales/en/messages.json': '{}',
  'src/background.js': 'console.log("background");',
  'src/content.js': 'console.log("content");',
  'src/popup.js': 'import "./shared.js"; console.log("popup"); import("./lazy.js");',
  'src/options.js': 'import "./shared.js"; console.log("options");',
  'src/injected.js': 'console.log("injected");',
  'src/shared.js': 'console.log("shared");',
  'src/lazy.js': 'console.log("lazy");',
};

const ENTRIES = {
  background: './src/background.js',
  content: './src/content.js',
  popup: './src/popup.js',
  options: './src/options.js',
  injected: './src/injected.js',
};

const CLIENT = /client\.js\?entry=/;

const require = createRequire(import.meta.url);

describe('ExtensionReloader', () => {
  let project: Project | undefined;
  let build: Build | undefined;
  const contexts: FakeContext[] = [];

  /** Builds the fixture extension in watch mode, with the files of the extension copied to the output. */
  async function start(
    options: PluginOptions = { port: 0 },
    config: Configuration = {},
    files: Record<string, string> = FILES,
  ) {
    project = await createProject(files);
    const assets = ['manifest.json', 'popup.html', 'content.css', '_locales/en/messages.json'].filter(
      (file) => file in files,
    );

    build = await watch(
      configure(project, {
        entry: ENTRIES,
        ...config,
        plugins: [...assets.map((file) => copy(file)), ...(config.plugins ?? []), new ExtensionReloader(options)],
      }),
    );

    return { project, build, port: await build.port() };
  }

  /** Connects a context that runs the latest build, and waits for the server to know about it. */
  async function connect(role: 'background' | 'page' = 'background') {
    const { logs, stats } = build!;
    const greeted = () => logs.filter(({ message }) => message.startsWith('Connected to')).length;
    const expected = greeted() + 1;
    const context = await connectContext(await build!.port(), { role, hash: stats.at(-1)!.hash });

    contexts.push(context);
    await until(() => greeted() === expected, 'the server to greet the context');

    return context;
  }

  /** Changes a file and waits for the build that follows. */
  async function edit(file: string, content: string) {
    const next = build!.nextBuild();
    await project!.write(file, content);
    await next;
    await build!.idle();
  }

  const output = (file: string) => project!.read(join('dist', file));

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
    await build?.close();
    await project?.remove();
    build = undefined;
    project = undefined;
  });

  describe('injecting the client', () => {
    it('adds it to every entry, ahead of the code of the entry', async () => {
      await start();

      for (const name of Object.keys(ENTRIES)) {
        const bundle = await output(`${name}.js`);
        const client = bundle.indexOf(`__resourceQuery = "?entry=${name}&`);
        const own = bundle.indexOf(`console.log("${name}")`);

        assert.ok(client > 0, `the client is part of ${name}`);
        assert.ok(own > client, `the code of ${name} runs after the client`);
      }
    });

    it('tells the client where the server is, and what it was asked to do', async () => {
      const { port } = await start({ port: 0, reloadPage: false, keepAlive: false });
      const bundle = await output('background.js');

      assert.match(bundle, new RegExp(`entry=background&port=${port}&reloadPage=0&keepAlive=0`));
    });

    it('only adds it to the entries that were stated, when they are', async () => {
      await start({ port: 0, entries: { background: 'background', contentScript: 'content', extensionPage: 'popup' } });

      assert.match(await output('background.js'), CLIENT);
      assert.match(await output('content.js'), CLIENT);
      assert.match(await output('popup.js'), CLIENT);
      assert.doesNotMatch(await output('options.js'), CLIENT);
      assert.doesNotMatch(await output('injected.js'), CLIENT);
    });

    it('keeps it away from the loaders of the project', async () => {
      const files = {
        ...FILES,
        // Stands for a loader that cannot cope with code that is not the project's.
        'only-mine.js': `
          module.exports = function (source) {
            if (!this.resourcePath.startsWith(this.rootContext)) throw new Error('Not a file of this project: ' + this.resourcePath);
            return source + '\\n/* through the loader */';
          };
        `,
      };
      await start({ port: 0 }, { module: { rules: [{ test: /\.js$/, use: './only-mine.js' }] } }, files);

      const bundle = await output('popup.js');
      assert.deepEqual(build!.stats.at(-1)!.toJson({ all: false, errors: true }).errors, []);
      assert.match(bundle, CLIENT);
      assert.match(bundle, /through the loader/, 'the code of the project still goes through it');
    });

    it('copes with entries given as a function', async () => {
      await start({ port: 0 }, { entry: () => Promise.resolve(ENTRIES) });

      assert.match(await output('background.js'), CLIENT);
      assert.match(await output('popup.js'), CLIENT);
    });

    it('leaves the build alone when webpack is not watching, and lets it finish', async () => {
      project = await createProject(FILES);
      const { logs } = await runOnce(
        configure(project, { entry: ENTRIES, plugins: [new ExtensionReloader({ port: 0 })] }),
      );

      assert.doesNotMatch(await output('background.js'), CLIENT);
      assert.ok(!logs.some(({ message }) => message.startsWith('Listening')));
    });

    it('leaves the build alone outside development mode', async () => {
      project = await createProject(FILES);
      build = await watch(
        configure(project, { mode: 'production', entry: ENTRIES, plugins: [new ExtensionReloader({ port: 0 })] }),
      );

      assert.doesNotMatch(await output('background.js'), /webpack-ext-reloader/);
      assert.ok(!build.logs.some(({ message }) => message.startsWith('Listening')));
    });
  });

  describe('telling changes apart', () => {
    it('reloads the extension when the background changes', async () => {
      await start();
      const background = await connect();

      await edit('src/background.js', 'console.log("background, edited");');

      await background.next('reload');
    });

    it('reloads the extension when a content script changes', async () => {
      await start();
      const background = await connect();

      await edit('src/content.js', 'console.log("content, edited");');

      await background.next('reload');
    });

    it('only updates the pages when a page changes', async () => {
      await start();
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'import "./shared.js"; console.log("popup, edited"); import("./lazy.js");');

      const update = await page.next('update');
      assert.deepEqual(update.entries, ['popup']);
      assert.deepEqual(update.assets, []);
      assert.equal(update.hash, build!.stats.at(-1)!.hash);
      assert.deepEqual(background.received, [], 'the extension keeps running');
    });

    it('names every page a shared module is part of', async () => {
      await start();
      const page = await connect('page');

      await edit('src/shared.js', 'console.log("shared, edited");');

      assert.deepEqual((await page.next('update')).entries, ['popup', 'options']);
    });

    it('counts what a page loads on demand as part of it', async () => {
      await start();
      const page = await connect('page');

      await edit('src/lazy.js', 'console.log("lazy, edited");');

      assert.deepEqual((await page.next('update')).entries, ['popup']);
    });

    it('takes an entry the manifest does not mention for a page', async () => {
      await start();
      const background = await connect();
      const page = await connect('page');

      await edit('src/injected.js', 'console.log("injected, edited");');

      assert.deepEqual((await page.next('update')).entries, ['injected']);
      assert.deepEqual(background.received, []);
    });

    it('reloads the extension for such an entry once it has been seen running as a content script', async () => {
      await start();
      const background = await connect();
      background.send({ type: 'role', entry: 'injected', role: 'content' });
      // Sent on the same connection, so handled by the time this one is answered.
      background.send({ type: 'reloading', tabs: [] });
      await background.next('reloading-ack');

      await edit('src/injected.js', 'console.log("injected, edited");');

      await background.next('reload');
    });

    it('reloads the extension when the manifest changes', async () => {
      await start();
      const background = await connect();

      await edit('manifest.json', MANIFEST.replace('1.0.0', '1.0.1'));

      await background.next('reload');
    });

    it('reloads the extension when a translation changes', async () => {
      await start();
      const background = await connect();

      await edit('_locales/en/messages.json', '{ "name": { "message": "Fixture" } }');

      await background.next('reload');
    });

    it('reloads the extension when a style sheet of a content script changes', async () => {
      await start();
      const background = await connect();

      await edit('content.css', 'body { color: blue; }');

      await background.next('reload');
    });

    it('reloads the extension when a script of the manifest that is only copied changes', async () => {
      const manifest = MANIFEST.replace('"js":["content.js"]', '"js":["vendor.js","content.js"]');
      await start(
        { port: 0 },
        { plugins: [copy('vendor.js')] },
        { ...FILES, 'manifest.json': manifest, 'vendor.js': 'console.log("vendor");' },
      );
      const background = await connect();

      await edit('vendor.js', 'console.log("vendor, edited");');

      await background.next('reload');
    });

    it('reloads the extension when a style sheet of a content script that is built changes', async () => {
      const MiniCssExtractPlugin = require('mini-css-extract-plugin');
      const manifest = MANIFEST.replace('"css":["content.css"]', '"css":["content-style.css"]');
      await start(
        { port: 0 },
        {
          entry: { ...ENTRIES, 'content-style': './src/content-style.css' },
          // The project is in a directory of its own, from which the loader cannot be found by name.
          module: { rules: [{ test: /\.css$/, use: [MiniCssExtractPlugin.loader, require.resolve('css-loader')] }] },
          plugins: [new MiniCssExtractPlugin()],
        },
        { ...FILES, 'manifest.json': manifest, 'src/content-style.css': 'body { color: red; }' },
      );
      const background = await connect();

      await edit('src/content-style.css', 'body { color: blue; }');

      await background.next('reload');
    });

    it('reloads the extension when an entry it was loaded with goes away', async () => {
      const { content: _, ...rest } = ENTRIES;
      await start({ port: 0 }, { entry: () => (existsSync(join(project!.dir, 'src/content.js')) ? ENTRIES : rest) });
      const background = await connect();

      const next = build!.nextBuild();
      await rm(join(project!.dir, 'src/content.js'));
      await next;
      await build!.idle();

      await background.next('reload');
    });

    it('tells the pages about the other files that change', async () => {
      await start();
      const background = await connect();
      const page = await connect('page');

      await edit('popup.html', '<script src="popup.js"></script><p>edited</p>');

      const update = await page.next('update');
      assert.deepEqual(update.entries, []);
      assert.deepEqual(update.assets, ['popup.html']);
      assert.deepEqual(background.received, []);
    });

    it('does not take a file written again with the same content for a change', async () => {
      // Plugins that generate a file give webpack a new one on every build,
      // which it then reports as written, changed or not.
      await start(
        { port: 0 },
        { plugins: [copy('manifest.json', { alwaysNew: true }), copy('popup.html', { alwaysNew: true })] },
      );
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'console.log("popup, edited");');

      const update = await page.next('update');
      assert.deepEqual(update.assets, [], 'the page did not change');
      assert.deepEqual(background.received, [], 'and neither did the manifest');
    });

    it('goes by the stated entries when there are any, and ignores the others', async () => {
      await start({ port: 0, entries: { background: 'background', contentScript: 'popup', extensionPage: 'content' } });
      const background = await connect();
      const page = await connect('page');

      await edit('src/options.js', 'import "./shared.js"; console.log("options, edited");');
      assert.deepEqual([...background.received, ...page.received], [], 'options is not one of them');

      // Stated as a page, whatever the manifest says.
      await edit('src/content.js', 'console.log("content, edited");');
      assert.deepEqual((await page.next('update')).entries, ['content']);
      assert.deepEqual(background.received, []);

      // Stated as a content script.
      await edit('src/popup.js', 'console.log("popup, edited");');
      await background.next('reload');
    });
  });

  describe('style sheets', () => {
    const MiniCssExtractPlugin = require('mini-css-extract-plugin');
    // webpack learnt to handle CSS by itself along the way, behind `experiments.css`.
    const [, minor = 0] = (require('webpack/package.json') as { version: string }).version.split('.').map(Number);
    const nativeCss = minor >= 90;
    const withStyles: Configuration = {
      module: { rules: [{ test: /\.css$/, use: [MiniCssExtractPlugin.loader, 'css-loader'] }] },
      // The project is in a temporary directory, without dependencies of its own.
      resolveLoader: { modules: [resolve(import.meta.dirname, '../node_modules')] },
      plugins: [new MiniCssExtractPlugin(), copy('static.css')],
    };
    const files = {
      ...FILES,
      'static.css': 'h1 { color: red; }',
      'src/popup.css': 'body { color: red; }',
      'src/popup.js': 'import "./popup.css"; console.log("popup");',
    };

    it('are told apart when they are all that changed in a page', async () => {
      await start({ port: 0 }, withStyles, files);
      const page = await connect('page');

      await edit('src/popup.css', 'body { color: blue; }');

      const update = await page.next('update');
      assert.deepEqual(update.entries, ['popup']);
      assert.equal(update.stylesOnly, true);
    });

    it('are told apart when they are files copied as they are', async () => {
      await start({ port: 0 }, withStyles, files);
      const page = await connect('page');

      await edit('static.css', 'h1 { color: blue; }');

      const update = await page.next('update');
      assert.deepEqual(update.assets, ['static.css']);
      assert.equal(update.stylesOnly, true);
    });

    it('are not all that changed when they are named after their content', async () => {
      // Once changed, such a style sheet is a new file, and the page has to be told where it is.
      await start(
        { port: 0 },
        { ...withStyles, plugins: [new MiniCssExtractPlugin({ chunkFilename: '[id].[contenthash].css' })] },
        {
          ...files,
          'src/popup.js': 'import "./popup.css"; import("./lazy.js");',
          'src/lazy.js': 'import "./lazy.css";',
          'src/lazy.css': 'p { color: red; }',
        },
      );
      const page = await connect('page');

      await edit('src/lazy.css', 'p { color: blue; }');
      assert.equal((await page.next('update')).stylesOnly, false);

      // The one of the entry keeps its name, so the page can load it again.
      await edit('src/popup.css', 'body { color: blue; }');
      assert.equal((await page.next('update')).stylesOnly, true);
    });

    it(
      'are not all that changed when scripts get class names from them',
      { skip: !nativeCss && 'needs the CSS support of a more recent webpack' },
      async () => {
        // CSS Modules, here as webpack handles them itself.
        await start(
          { port: 0 },
          { experiments: { css: true } },
          {
            ...FILES,
            'src/popup.js':
              'import "./plain.css"; import * as styles from "./named.module.css"; console.log(styles.title);',
            'src/plain.css': 'body { color: red; }',
            'src/named.module.css': '.title { color: red; }',
          },
        );
        const page = await connect('page');

        await edit('src/named.module.css', '.heading { color: red; }');
        assert.equal((await page.next('update')).stylesOnly, false);

        await edit('src/plain.css', 'body { color: blue; }');
        assert.equal((await page.next('update')).stylesOnly, true);
      },
    );

    it('are not all that changed when code changed too', async () => {
      await start({ port: 0 }, withStyles, files);
      const page = await connect('page');

      await edit('src/popup.js', 'import "./popup.css"; console.log("popup, edited");');
      assert.equal((await page.next('update')).stylesOnly, false);

      await edit('popup.html', '<script src="popup.js"></script><p>edited</p>');
      assert.equal((await page.next('update')).stylesOnly, false);
    });
  });

  describe('Hot Module Replacement', () => {
    const HMR_RUNTIME = 'webpack/runtime/hot module replacement';

    it('is left off unless asked for', async () => {
      await start();

      assert.ok(!(await output('popup.js')).includes(HMR_RUNTIME));
    });

    it('is left off in a build that does not watch, whatever the option says', async () => {
      project = await createProject(FILES);
      await runOnce(configure(project, { entry: ENTRIES, plugins: [new ExtensionReloader({ port: 0, hmr: true })] }));

      assert.ok(!(await output('popup.js')).includes(HMR_RUNTIME));
    });

    it('is turned on by the `hmr` option', async () => {
      await start({ port: 0, hmr: true });

      assert.ok((await output('popup.js')).includes(HMR_RUNTIME));
    });

    it('is not turned on twice when the configuration already has it', async () => {
      const { default: webpack } = await import('webpack');
      await start({ port: 0, hmr: true }, { plugins: [new webpack.HotModuleReplacementPlugin()] });

      assert.ok((await output('popup.js')).includes(HMR_RUNTIME));
      assert.equal(build!.stats.at(-1)!.hasErrors(), false);
    });

    it('is not held back by what a build that does not watch left in the cache, nor the other way round', async () => {
      // Webpack can keep the modules it has read from one run to the next,
      // and does not read them the same way with Hot Module Replacement on.
      const accepting = /module\.hot\.accept\(/;
      const files = {
        ...FILES,
        'src/popup.js': 'import "./shared.js"; if (module.hot) module.hot.accept("./shared.js", () => {});',
      };
      project = await createProject(files);
      const config = () =>
        configure(project!, {
          entry: ENTRIES,
          cache: { type: 'filesystem', cacheDirectory: join(project!.dir, '.cache') },
          // By content: the files are too recent for webpack to trust when they were written.
          snapshot: { module: { hash: true }, resolve: { hash: true } },
          plugins: [copy('manifest.json'), new ExtensionReloader({ port: 0, hmr: true })],
        });

      assert.deepEqual((await runOnce(config())).errors, []);
      assert.doesNotMatch(await output('popup.js'), accepting);

      build = await watch(config());
      assert.equal(build.stats.at(-1)!.hasErrors(), false);
      assert.match(await output('popup.js'), accepting, 'read again, to take updates');
      await build.close();
      build = undefined;

      assert.deepEqual((await runOnce(config())).errors, []);
      assert.doesNotMatch(await output('popup.js'), accepting, 'and again, to do without');

      build = await watch(config());
      assert.equal(build.stats.at(-1)!.hasErrors(), false);
      assert.match(await output('popup.js'), accepting);
    });

    it('still tells pages from the rest, although it rewrites every entry on every build', async () => {
      await start({ port: 0, hmr: true });
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'import "./shared.js"; console.log("popup, edited"); import("./lazy.js");');

      assert.deepEqual((await page.next('update')).entries, ['popup']);
      assert.deepEqual(background.received, [], 'the extension keeps running');

      await edit('src/background.js', 'console.log("background, edited");');
      await background.next('reload');
    });

    it('gives webpack the root of the extension to fall back on, to find its files', async () => {
      await start({ port: 0, hmr: true });
      const bundle = await output('content.js');

      assert.match(bundle, /catch \(error\) \{[\s\S]*__webpack_require__\.p = extension\.runtime\.getURL\("\/"\);/);
    });

    it('writes the updates the pages ask for', async () => {
      const { project } = await start({ port: 0, hmr: true });
      const before = build!.stats.at(-1)!.hash;

      await edit('src/popup.js', 'import "./shared.js"; console.log("popup, edited"); import("./lazy.js");');

      const manifest = JSON.parse(await project.read(`dist/popup.${before}.hot-update.json`));
      assert.deepEqual(manifest.c, ['popup']);
    });
  });

  describe('finding the manifest', () => {
    const withoutManifest = Object.fromEntries(Object.entries(FILES).filter(([file]) => file !== 'manifest.json'));

    it('reads the one the `manifest` option points to, and rebuilds when it changes', async () => {
      await start(
        { port: 0, manifest: 'extension/manifest.json' },
        {},
        { ...withoutManifest, 'extension/manifest.json': MANIFEST },
      );
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'console.log("popup, edited");');
      await page.next('update');
      assert.deepEqual(background.received, [], 'the manifest told the popup from the background');

      await edit('extension/manifest.json', MANIFEST.replace('1.0.0', '1.0.1'));
      await background.next('reload');
    });

    it('reloads the extension when the manifest goes away, and stops going by it', async () => {
      await start(
        { port: 0, manifest: 'extension/manifest.json' },
        {},
        { ...withoutManifest, 'extension/manifest.json': MANIFEST },
      );
      const background = await connect();

      const next = build!.nextBuild();
      await rm(join(project!.dir, 'extension/manifest.json'));
      await next;
      await build!.idle();
      await background.next('reload');

      // Nothing tells the popup from the background any more.
      await edit('src/popup.js', 'console.log("popup, edited");');
      await background.next('reload');
    });

    it('reads the one already in the output directory when the build does not write it', async () => {
      await start({ port: 0 }, {}, { ...withoutManifest, 'dist/manifest.json': MANIFEST });
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'console.log("popup, edited");');

      await page.next('update');
      assert.deepEqual(background.received, []);
    });

    it('does not rebuild forever when the build is what writes the manifest it points to', async () => {
      await start(
        { port: 0, manifest: 'dist/manifest.json' },
        { plugins: [copy('manifest.json', { alwaysNew: true })] },
      );

      await build!.idle();
      const builds = build!.stats.length;
      await build!.idle();

      assert.equal(build!.stats.length, builds);
      assert.ok(builds <= 2, `the build settled, after ${builds} builds`);
    });

    it('reloads the extension on every change when there is none, and says how to avoid it', async () => {
      await start({ port: 0 }, {}, withoutManifest);
      const background = await connect();

      await edit('src/popup.js', 'console.log("popup, edited");');

      await background.next('reload');
      assert.equal(build!.logs.filter(({ level }) => level === 'warn').length, 1);
      assert.match(build!.logs.find(({ level }) => level === 'warn')!.message, /No manifest\.json was found/);
    });

    it('matches the manifest to files written in a directory of their own', async () => {
      const manifest = MANIFEST.replace('"background.js"', '"js/background.js"').replace(
        '"content.js"',
        '"js/content.js"',
      );
      await start({ port: 0 }, { output: { filename: 'js/[name].js' } }, { ...FILES, 'manifest.json': manifest });
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'console.log("popup, edited");');
      await page.next('update');
      assert.deepEqual(background.received, []);

      await edit('src/content.js', 'console.log("content, edited");');
      await background.next('reload');
    });
  });

  describe('builds that fail', () => {
    it('passes the errors on instead of reloading, and picks up where it left once fixed', async () => {
      await start();
      const background = await connect();
      const page = await connect('page');

      await edit('src/popup.js', 'import "./missing.js";');

      const { errors } = await page.next('errors');
      assert.equal(errors.length, 1);
      assert.match(errors[0]!, /src\/popup\.js/);
      assert.match(errors[0]!, /Can't resolve '\.\/missing\.js'/);
      // eslint-disable-next-line no-control-regex
      assert.doesNotMatch(errors[0]!, /\u001B/, 'without the colours of the terminal');
      await background.next('errors');

      await edit('src/popup.js', 'console.log("popup, fixed");');

      assert.deepEqual((await page.next('update')).entries, ['popup']);
      assert.ok(
        // The broken build may have run more than once.
        background.received.every(({ type }) => type === 'errors'),
        'the extension never reloaded',
      );
    });
  });

  describe('several builds at once', () => {
    it('gives each instance a server of its own', async () => {
      project = await createProject(FILES);
      const first = configure(project, {
        name: 'first',
        entry: { background: './src/background.js' },
        plugins: [new ExtensionReloader()],
      });
      const second = configure(project, {
        name: 'second',
        entry: { popup: './src/popup.js' },
        output: { path: join(project.dir, 'dist-second') },
        plugins: [new ExtensionReloader()],
      });

      build = await watch([first, second] as unknown as Configuration);
      const pattern = /Listening on ws:\/\/localhost:(\d+)/;
      await until(
        () => build!.logs.filter(({ message }) => pattern.test(message)).length === 2,
        'both servers to listen',
      );

      const ports = build.logs
        .filter(({ message }) => pattern.test(message))
        .map(({ message }) => message.match(pattern)![1]);
      assert.notEqual(ports[0], ports[1]);
      assert.match(await output('background.js'), new RegExp(`port=${ports[0]}&`));
      assert.match(await project.read('dist-second/popup.js'), new RegExp(`port=${ports[1]}&`));
    });
  });

  describe('shutting down', () => {
    it('does not leave the server behind when watching stops while it is starting', async () => {
      // A port that is free, to know where to look afterwards.
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const { port } = probe.address() as AddressInfo;
      await new Promise<void>((done) => void probe.close(() => done()));

      project = await createProject(FILES);
      const { default: webpack } = await import('webpack');
      const compiler = webpack(configure(project, { entry: ENTRIES, plugins: [new ExtensionReloader({ port })] }))!;
      compiler.hooks.infrastructureLog.tap('test', () => true);

      const watching = compiler.watch({}, () => {})!;
      await new Promise<void>((done) => watching.close(() => compiler.close(() => done())));
      await new Promise((done) => setTimeout(done, 200));

      await assert.rejects(fetch(`http://localhost:${port}/`), 'nothing listens there anymore');
    });

    it('stops the server when webpack stops watching', async () => {
      const { port } = await start();
      const background = await connect();

      await build!.close();
      build = undefined;

      await assert.rejects(fetch(`http://localhost:${port}/`));
      await background.close();
      assert.ok(existsSync(join(project!.dir, 'dist/background.js')));
    });
  });

  it('refuses connections from pages that are not the extension', async () => {
    const { port } = await start();

    await assert.rejects(connectContext(port, { origin: 'https://example.com' }));
    await connectContext(port, { origin: ORIGIN }).then((context) => contexts.push(context));
  });
});
