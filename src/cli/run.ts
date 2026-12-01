import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Configuration, MultiStats, Stats } from 'webpack';
import { ExtensionReloader } from '../plugin/ExtensionReloader';
import { DEFAULT_PORT, type EntriesOption, type PluginOptions } from '../plugin/options';

const DEFAULT_CONFIG = 'webpack.config.js';
const MAX_PORT = 65535;

export const USAGE = `
Usage:
  webpack-ext-reloader [options]

Builds the extension with webpack in watch mode, and reloads it in the
browser on every change.

Options:
  --config <path>             Path to the webpack configuration (default: ${DEFAULT_CONFIG})
  --port <number>             Port of the reload server (default: ${DEFAULT_PORT}, or the next free one).
                              With several configurations, each one takes the port after the previous one's
  --manifest <path>           Path to the manifest.json (default: the one in the build output)
  --background <entry>        Name of the entry of the background script or service worker
  --content-script <entries>  Names of the entries of the content scripts, separated by commas
  --extension-page <entries>  Names of the entries of the extension pages, separated by commas
  --hmr                       Update the pages of the extension in place, with Hot Module Replacement
  --no-page-reload            Do not reload the tabs running a content script
  --no-keep-alive             Let the browser stop the service worker when it is idle
  --help                      Show this help
  --version                   Show the version

The entries are read from the manifest unless one of --background,
--content-script and --extension-page is given.
`;

export class UsageError extends Error {}

export interface CliArguments {
  config: string;
  options: PluginOptions;
  help: boolean;
  version: boolean;
}

const list = (value: string | undefined) =>
  value
    ?.split(',')
    .map((name) => name.trim())
    .filter(Boolean);

export function parseArguments(argv: string[]): CliArguments {
  let values;

  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        config: { type: 'string' },
        port: { type: 'string' },
        manifest: { type: 'string' },
        background: { type: 'string' },
        'content-script': { type: 'string' },
        'extension-page': { type: 'string' },
        hmr: { type: 'boolean' },
        'no-page-reload': { type: 'boolean' },
        'no-keep-alive': { type: 'boolean' },
        help: { type: 'boolean' },
        version: { type: 'boolean' },
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }

  const options: PluginOptions = {};

  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) {
      throw new UsageError(`--port expects a number between 0 and ${MAX_PORT}, got "${values.port}".`);
    }
    options.port = port;
  }
  if (values.manifest !== undefined) options.manifest = resolve(values.manifest);
  if (values.hmr) options.hmr = true;
  if (values['no-page-reload']) options.reloadPage = false;
  if (values['no-keep-alive']) options.keepAlive = false;

  const entries: EntriesOption = {};
  if (values.background !== undefined) entries.background = values.background;
  if (values['content-script'] !== undefined) entries.contentScript = list(values['content-script']);
  if (values['extension-page'] !== undefined) entries.extensionPage = list(values['extension-page']);
  if (Object.keys(entries).length > 0) options.entries = entries;

  return {
    config: values.config ?? DEFAULT_CONFIG,
    options,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}

type ConfigExport = Configuration | Configuration[] | ((env: object, argv: object) => unknown);

/** Loads a webpack configuration the way webpack does: CommonJS or ES module, object, array or function. */
export async function loadConfigurations(path: string): Promise<Configuration[]> {
  const file = resolve(path);
  let loaded: { default?: ConfigExport } | ConfigExport;

  if (!existsSync(file)) {
    throw new UsageError(`There is no webpack configuration at ${file}.`);
  }

  try {
    loaded = (await import(pathToFileURL(file).href)) as { default?: ConfigExport };
  } catch (error) {
    // The configuration is code, and failed as such: what went wrong, and
    // where, is in the error it threw, which is kept whole.
    throw new Error(`Could not load the webpack configuration at ${file}`, { cause: error });
  }

  let config = ('default' in loaded && loaded.default !== undefined ? loaded.default : loaded) as ConfigExport;
  if (typeof config === 'function') {
    config = (await config({ WEBPACK_WATCH: true }, { mode: 'development', watch: true })) as
      Configuration | Configuration[];
  }

  return (Array.isArray(config) ? config : [config]).map((item) => ({ ...item }));
}

/** Adds the plugin to a configuration, in place of any instance it already has. */
export function withReloader(config: Configuration, options: PluginOptions): Configuration {
  const plugins = (config.plugins ?? []).filter((plugin) => !(plugin instanceof ExtensionReloader));

  return {
    ...config,
    // The plugin only runs in development, which is what this command is for.
    mode: config.mode ?? 'development',
    plugins: [...plugins, new ExtensionReloader(options)],
  };
}

/**
 * Adds the plugin to each configuration. Each has a reload server of its
 * own, and they cannot share a port that was asked for, so each takes the
 * one after the previous configuration's.
 */
export function withReloaders(configurations: Configuration[], options: PluginOptions): Configuration[] {
  if (options.port && options.port + configurations.length - 1 > MAX_PORT) {
    throw new UsageError(
      `--port ${options.port} leaves no port for each of the ${configurations.length} configurations: ` +
        `the last one would get ${options.port + configurations.length - 1}. Use ${MAX_PORT - configurations.length + 1} or less.`,
    );
  }

  return configurations.map((config, index) =>
    withReloader(config, options.port ? { ...options, port: options.port + index } : options),
  );
}

export async function run(argv: string[]): Promise<void> {
  const { config, options, help, version } = parseArguments(argv);

  if (help) {
    console.log(USAGE);
    return;
  }
  if (version) {
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      version: string;
    };
    console.log(manifest.version);
    return;
  }

  const { default: webpack } = await import('webpack');
  const configurations = withReloaders(await loadConfigurations(config), options);
  const compiler = webpack(configurations);

  const stop = (code: number) => (watching ? watching.close(() => process.exit(code)) : process.exit(code));

  const watching = compiler.watch(
    configurations.map((item) => item.watchOptions ?? {}),
    (error: Error | null | undefined, stats: Stats | MultiStats | undefined) => {
      if (error) {
        // Not a build that failed, which is reported with the rest and can
        // be fixed by the next change: webpack could not build at all, as
        // when the port that was asked for is taken. Watching on would
        // only look as if it worked.
        console.error(error.stack ?? error);
        process.exitCode = 1;
        setImmediate(() => stop(1));
        return;
      }
      if (stats) {
        console.log(stats.toString({ colors: process.stdout.isTTY }));
      }
    },
  );

  process.once('SIGINT', () => stop(0));
  process.once('SIGTERM', () => stop(0));
}
