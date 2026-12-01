import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { loadConfigurations, parseArguments, UsageError, withReloader, withReloaders } from '../dist/cli/run.js';
import { createProject, ExtensionReloader, type Project } from './helpers/project.mts';

const require = createRequire(import.meta.url);
const CLI = resolve(import.meta.dirname, '../dist/cli/index.js');
const { version } = require('../package.json') as { version: string };

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the command, optionally stopping it once its output matches. */
function cli(args: string[], { cwd, stopOn }: { cwd?: string; stopOn?: RegExp } = {}): Promise<Result> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`The command did not finish.\n${stdout}\n${stderr}`));
    }, 30_000);

    const check = () => {
      if (stopOn?.test(stdout + stderr)) child.kill('SIGINT');
    };
    child.stdout.on('data', (data) => {
      stdout += data;
      check();
    });
    child.stderr.on('data', (data) => {
      stderr += data;
      check();
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

describe('the command line', () => {
  let project: Project | undefined;

  afterEach(async () => {
    await project?.remove();
    project = undefined;
  });

  describe('arguments', () => {
    it('default to the configuration webpack would pick, and to no options', () => {
      assert.deepEqual(parseArguments([]), { config: 'webpack.config.js', options: {}, help: false, version: false });
    });

    it('map to the options of the plugin', () => {
      const { config, options } = parseArguments([
        '--config',
        'webpack.dev.js',
        '--port',
        '9100',
        '--manifest',
        'src/manifest.json',
        '--hmr',
        '--no-page-reload',
        '--no-keep-alive',
      ]);

      assert.equal(config, 'webpack.dev.js');
      assert.deepEqual(options, {
        port: 9100,
        manifest: resolve('src/manifest.json'),
        hmr: true,
        reloadPage: false,
        keepAlive: false,
      });
    });

    it('take several entries separated by commas', () => {
      const { options } = parseArguments([
        '--background',
        'worker',
        '--content-script',
        'first,second',
        '--extension-page',
        'popup, options',
      ]);

      assert.deepEqual(options.entries, {
        background: 'worker',
        contentScript: ['first', 'second'],
        extensionPage: ['popup', 'options'],
      });
    });

    it('are rejected when they make no sense', () => {
      assert.throws(() => parseArguments(['--port', 'nope']), UsageError);
      assert.throws(() => parseArguments(['--port', '70000']), /between 0 and 65535/);
      assert.throws(() => parseArguments(['--nope']), UsageError);
    });
  });

  describe('the configuration', () => {
    it('gets the plugin, in place of one it already has', () => {
      const other = { apply() {} };
      const config = withReloader({ plugins: [other, new ExtensionReloader({ port: 1 })] }, { port: 2 });

      assert.equal(config.plugins!.length, 2);
      assert.equal(config.plugins![0], other);
      assert.ok(config.plugins![1] instanceof ExtensionReloader);
    });

    it('runs in development unless it says otherwise', () => {
      assert.equal(withReloader({}, {}).mode, 'development');
      assert.equal(withReloader({ mode: 'production' }, {}).mode, 'production');
    });

    it('gets a port of its own when there are several and one was asked for', () => {
      const optionsOf = (config: { plugins?: unknown[] }) =>
        (config.plugins!.at(-1) as unknown as { options: { port: number; strictPort: boolean } }).options;

      assert.deepEqual(
        withReloaders([{}, {}, {}], { port: 9100 }).map((config) => optionsOf(config).port),
        [9100, 9101, 9102],
      );

      assert.throws(
        () => withReloaders([{}, {}], { port: 65535 }),
        (error: Error) => {
          assert.ok(error instanceof UsageError);
          assert.match(error.message, /Use 65534 or less/);
          return true;
        },
      );
      assert.equal(optionsOf(withReloaders([{}, {}], { port: 65534 })[1]!).port, 65535);

      // Left to the plugin otherwise, which moves on from a port that is taken.
      for (const config of withReloaders([{}, {}], {})) {
        assert.equal(optionsOf(config).port, 9090);
        assert.equal(optionsOf(config).strictPort, false);
      }
    });

    it('is left as it was', () => {
      const config = { plugins: [] };
      withReloader(config, {});

      assert.deepEqual(config, { plugins: [] });
    });

    it('can be a CommonJS module, an ES module, a function or a list', async () => {
      project = await createProject({
        'object.cjs': 'module.exports = { name: "object" };',
        'module.mjs': 'export default { name: "module" };',
        'function.cjs': 'module.exports = (env, argv) => ({ name: `function in ${argv.mode}` });',
        'promise.mjs': 'export default async () => ({ name: "promise" });',
        'list.cjs': 'module.exports = [{ name: "first" }, { name: "second" }];',
      });
      const names = async (file: string) =>
        (await loadConfigurations(join(project!.dir, file))).map(({ name }) => name);

      assert.deepEqual(await names('object.cjs'), ['object']);
      assert.deepEqual(await names('module.mjs'), ['module']);
      assert.deepEqual(await names('function.cjs'), ['function in development']);
      assert.deepEqual(await names('promise.mjs'), ['promise']);
      assert.deepEqual(await names('list.cjs'), ['first', 'second']);
    });

    it('is asked for clearly when it is not there', async () => {
      await assert.rejects(loadConfigurations('/nowhere/webpack.config.js'), (error: Error) => {
        assert.ok(error instanceof UsageError);
        assert.match(error.message, /There is no webpack configuration at \/nowhere\/webpack\.config\.js/);
        return true;
      });
    });

    it('keeps the error of a configuration that fails, with where it happened', async () => {
      project = await createProject({
        'broken.cjs': 'const plugins = undefined;\nmodule.exports = { plugins: plugins.concat() };',
      });
      const file = join(project.dir, 'broken.cjs');

      await assert.rejects(loadConfigurations(file), (error: Error) => {
        assert.ok(!(error instanceof UsageError), 'the arguments are not what is wrong');
        assert.ok(error.message.includes(`Could not load the webpack configuration at ${file}`));
        assert.match(String((error.cause as Error).stack), /broken\.cjs:2/);
        return true;
      });
    });
  });

  describe('the command', () => {
    it('prints its usage', async () => {
      const { code, stdout } = await cli(['--help']);

      assert.equal(code, 0);
      assert.match(stdout, /Usage:\s+webpack-ext-reloader \[options\]/);
      for (const option of [
        '--config',
        '--port',
        '--manifest',
        '--background',
        '--content-script',
        '--extension-page',
        '--hmr',
      ]) {
        assert.ok(stdout.includes(option), `mentions ${option}`);
      }
    });

    it('prints its version', async () => {
      const { code, stdout } = await cli(['--version']);

      assert.equal(code, 0);
      assert.equal(stdout.trim(), version);
    });

    it('explains what is wrong with its arguments, and fails', async () => {
      const { code, stderr } = await cli(['--port', 'nope']);

      assert.equal(code, 1);
      assert.match(stderr, /--port expects a number/);
      assert.match(stderr, /Usage:/);
    });

    it('builds, watches and starts the reload server, until it is interrupted', async () => {
      project = await createProject({
        'src/background.js': 'console.log("background");',
        'webpack.config.js': `
          module.exports = {
            context: __dirname,
            entry: { background: './src/background.js' },
            output: { path: __dirname + '/dist' },
            devtool: false,
          };
        `,
      });

      const { code, stdout, stderr } = await cli(['--port', '0'], {
        cwd: project.dir,
        stopOn: /compiled successfully[\s\S]*|Listening on[\s\S]*compiled successfully/,
      });

      assert.equal(code, 0);
      assert.match(stderr, /\[webpack-ext-reloader\] Listening on ws:\/\/localhost:\d+/);
      assert.match(stdout, /compiled successfully/);
      assert.match(await project.read('dist/background.js'), /client\.js\?entry=background/);
    });

    it('fails, instead of watching on, when webpack cannot build at all', async () => {
      project = await createProject({
        'src/background.js': 'console.log("background");',
        'webpack.config.js': `
          module.exports = {
            context: __dirname,
            entry: { background: './src/background.js' },
            output: { path: __dirname + '/dist' },
            devtool: false,
          };
        `,
      });
      // The port that is asked for is taken.
      const taken = createServer();
      await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
      const { port } = taken.address() as AddressInfo;

      try {
        const { code, stderr } = await cli(['--port', String(port)], { cwd: project.dir });

        assert.equal(code, 1);
        assert.match(stderr, new RegExp(`Port ${port} is already in use`));
      } finally {
        await new Promise((resolve) => taken.close(resolve));
      }
    });
  });
});
