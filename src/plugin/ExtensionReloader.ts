import { readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Compilation, Compiler, Stats } from 'webpack';
import { ReloadServer, type Change } from '../server/ReloadServer';
import { serializeConfig } from '../shared/config';
import type { EntryRole } from '../shared/protocol';
import { changedAssets, changedEntries, isStyleSheet, takeSnapshot, type Snapshot } from './changes';
import { parseManifest, refersTo, type ManifestFiles } from './manifest';
import {
  resolveOptions,
  type EntriesOption,
  type EntryNames,
  type PluginOptions,
  type ResolvedOptions,
} from './options';

const PLUGIN_NAME = 'webpack-ext-reloader';

/**
 * The module added to the entries of the extension. The `!!` keeps it away
 * from the loaders of the project, which have no business with it: it is
 * already built, and may be out of reach of their configuration.
 */
const CLIENT = `!!${join(__dirname, '..', 'client.js')}`;

const MANIFEST = 'manifest.json';
const LOCALES = /(?:^|\/)_locales\//;

/** How many build errors are passed on to the extension. The terminal has them all. */
const MAX_ERRORS = 5;

// eslint-disable-next-line no-control-regex
const ANSI_STYLES = /\u001B\[[0-9;]*m/g;

type InfrastructureLogger = ReturnType<Compiler['getInfrastructureLogger']>;

function formatErrors(stats: Stats): string[] {
  const { errors = [] } = stats.toJson({ all: false, errors: true });

  const formatted = errors.slice(0, MAX_ERRORS).map(({ moduleName, loc, message }) => {
    const location = [moduleName, loc].filter(Boolean).join(' ');

    return [location, message].filter(Boolean).join('\n').replace(ANSI_STYLES, '');
  });

  if (errors.length > MAX_ERRORS) {
    formatted.push(`… and ${errors.length - MAX_ERRORS} more, see the output of webpack.`);
  }

  return formatted;
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** What the plugin keeps track of for one compiler, while it is watching. */
class Session {
  private server: ReloadServer | undefined;

  private port = 0;

  /** What the last successful build was made of, to compare the next one with. */
  private snapshot: Snapshot | undefined;

  /** What the build in progress is made of. */
  private pending: Snapshot | undefined;

  /** The manifest as the build last wrote it, when the build is what writes it. */
  private emittedManifest: string | undefined;

  private manifestText: string | undefined;

  private manifestFiles: ManifestFiles | undefined;

  private warnedAboutManifest = false;

  /** Roles reported by the running extension, for what the manifest does not tell. */
  private readonly reportedRoles = new Map<string, EntryRole>();

  constructor(
    private readonly compiler: Compiler,
    private readonly options: ResolvedOptions,
    private readonly logger: InfrastructureLogger,
  ) {
    const { hooks } = compiler;

    // Only fires when watching: a single build has nothing to reload.
    hooks.watchRun.tapPromise(PLUGIN_NAME, () => this.start());

    hooks.finishMake.tapPromise(PLUGIN_NAME, async (compilation) => {
      // Child compilers, such as the ones building HTML or extracting CSS,
      // inherit this hook. Their output is not an entry of the extension.
      if (this.server && compilation.compiler === compiler) {
        this.watchManifest(compilation);
        await this.injectClient(compilation);
      }
    });

    // The content of the files is released once they are written, so this
    // is the last moment the build can be looked at.
    hooks.emit.tap(PLUGIN_NAME, (compilation) => {
      if (this.server) {
        this.pending = takeSnapshot(compilation);
        this.emittedManifest = compilation.getAsset(MANIFEST)?.source.source().toString();
      }
    });

    hooks.done.tap(PLUGIN_NAME, (stats) => this.report(stats));

    hooks.watchClose.tap(PLUGIN_NAME, () => void this.stop());
    hooks.shutdown.tapPromise(PLUGIN_NAME, () => this.stop());
  }

  /** Whether webpack is still watching. It runs a build that was already under way after watching was stopped. */
  private get watching(): boolean {
    return this.compiler.watchMode;
  }

  private async start(): Promise<void> {
    if (this.server || !this.watching) {
      return;
    }

    const { port, strictPort } = this.options;
    const server = (this.server = new ReloadServer({
      port,
      strictPort,
      logger: this.logger,
      onRole: (entry, role) => {
        // Pages are what entries are taken for anyway, and stated entries are not second-guessed.
        if (role !== 'page' && !this.options.entries && this.reportedRoles.get(entry) !== role) {
          this.reportedRoles.set(entry, role);
          this.logger.log(
            `The extension runs the entry "${entry}" as ${role === 'content' ? 'a content script' : 'its background'}`,
          );
        }
      },
    }));

    try {
      this.port = await server.listen();
    } catch (error) {
      if (this.server === server) {
        this.server = undefined;
      }
      throw error;
    }

    // Watching was stopped while the server was starting.
    if (this.server !== server || !this.watching) {
      if (this.server === server) {
        this.server = undefined;
      }
      await server.close();
      return;
    }

    this.logger.info(`Listening on ws://localhost:${this.port}`);
  }

  private async stop(): Promise<void> {
    const { server } = this;

    this.server = undefined;
    this.snapshot = undefined;
    await server?.close();
  }

  /** Path of the manifest when it is a file to read, rather than something the build writes. */
  private manifestPath(): string {
    const { manifest } = this.options;

    return manifest ? resolve(this.compiler.context, manifest) : join(this.compiler.outputPath, MANIFEST);
  }

  /**
   * Makes webpack rebuild when the manifest the `manifest` option points to
   * changes, even if nothing in the build refers to it.
   *
   * Not when it is in the output directory though: the build may be what
   * writes it there, and would then trigger itself forever.
   */
  private watchManifest(compilation: Compilation): void {
    if (!this.options.manifest) {
      return;
    }

    const path = this.manifestPath();
    const fromOutput = relative(this.compiler.outputPath, path);

    if (fromOutput === '..' || fromOutput.startsWith(`..${sep}`)) {
      compilation.fileDependencies.add(path);
    }
  }

  /**
   * Adds the client to the entries, ahead of their own modules: should the
   * code of the extension throw while loading, the client is already
   * running, and can still reload it once it is fixed.
   */
  private async injectClient(compilation: Compilation): Promise<void> {
    const { EntryPlugin } = this.compiler.webpack;
    const { entries, reloadPage, keepAlive } = this.options;
    const names = [...compilation.entries.keys()].filter((name) => !entries || entries.has(name));

    await Promise.all(
      names.map(
        (name) =>
          new Promise<void>((done, fail) => {
            const query = serializeConfig({ entry: name, port: this.port, reloadPage, keepAlive });
            const dependency = EntryPlugin.createDependency(`${CLIENT}?${query}`, { name });

            compilation.addEntry(this.compiler.context, dependency, { name }, (error) => {
              if (error) {
                fail(error);
                return;
              }

              const dependencies = compilation.entries.get(name)?.dependencies;
              const index = dependencies?.indexOf(dependency) ?? -1;
              if (dependencies && index > 0) {
                dependencies.splice(index, 1);
                dependencies.unshift(dependency);
              }
              done();
            });
          }),
      ),
    );
  }

  /** Reads the manifest again, and tells whether it changed since the last build. */
  private refreshManifest(): boolean {
    const text = this.options.manifest
      ? readFile(this.manifestPath())
      : (this.emittedManifest ?? readFile(this.manifestPath()));
    // Showing up and going away are changes as well. What this returns for the first build is not used.
    const changed = text !== this.manifestText;

    if (text !== this.manifestText) {
      this.manifestText = text;
      this.manifestFiles = undefined;

      if (text !== undefined) {
        try {
          this.manifestFiles = parseManifest(text);
        } catch (error) {
          this.logger.warn(`Could not read the manifest: ${(error as Error).message}`);
        }
      }
    }

    if (text === undefined && !this.options.entries && !this.warnedAboutManifest) {
      this.warnedAboutManifest = true;
      this.logger.warn(
        `No ${MANIFEST} was found in the build output, so every change will reload the whole extension. ` +
          'Set the `manifest` option to its path, or `entries` to the names of the entries.',
      );
    }

    return changed;
  }

  /** What an entry is used for, or `undefined` when there is no way to tell. */
  private roleOf(name: string, files: string[]): EntryRole | undefined {
    const { entries } = this.options;
    if (entries) {
      return entries.get(name);
    }

    const reported = this.reportedRoles.get(name);
    if (reported) {
      return reported;
    }

    const manifest = this.manifestFiles;
    if (!manifest) {
      return undefined;
    }
    if (files.some((file) => refersTo(manifest.background, file))) {
      return 'background';
    }
    // An entry can also be nothing but a style sheet the manifest gives a content script.
    if (files.some((file) => refersTo(manifest.content, file) || refersTo(manifest.contentStyles, file))) {
      return 'content';
    }
    return 'page';
  }

  private report(stats: Stats): void {
    const { server } = this;
    if (!server) {
      return;
    }

    if (stats.hasErrors()) {
      this.pending = undefined;
      server.fail(formatErrors(stats));
      return;
    }

    const previous = this.snapshot;
    const next = this.pending;

    // Nothing was written, so nothing changed for the extension.
    if (!next) {
      return;
    }

    const manifestChanged = this.refreshManifest();

    this.pending = undefined;
    this.snapshot = next;
    server.publish({
      hash: stats.compilation.hash ?? '',
      change: previous ? this.classify(previous, next, manifestChanged) : { kind: 'initial' },
    });
  }

  private classify(previous: Snapshot, next: Snapshot, manifestChanged: boolean): Change {
    const stated = this.options.entries;
    const entries = changedEntries(previous, next).filter(({ name }) => !stated || stated.has(name));
    const assets = changedAssets(previous, next);
    const { background = [], content = [], contentStyles = [] } = this.manifestFiles ?? {};
    // The scripts of the manifest are not always built: they can be copied as they are too.
    const loadedWithExtension = [...background, ...content, ...contentStyles];
    const filesOf = (name: string) => (next.entries.get(name) ?? previous.entries.get(name))?.files ?? [];

    // Browsers only read these when they load the extension.
    const needsExtensionReload =
      manifestChanged ||
      assets.some((file) => file === MANIFEST || LOCALES.test(file) || refersTo(loadedWithExtension, file)) ||
      entries.some(({ name }) => this.roleOf(name, filesOf(name)) !== 'page');

    if (needsExtensionReload) {
      return { kind: 'extension' };
    }
    if (entries.length > 0 || assets.length > 0) {
      return {
        kind: 'pages',
        entries: entries.map(({ name }) => name),
        assets,
        stylesOnly: entries.every(({ stylesOnly }) => stylesOnly) && assets.every(isStyleSheet),
      };
    }
    return { kind: 'none' };
  }
}

/**
 * Hot Module Replacement makes every entry work out where the files of the
 * build are, to fetch its updates from there. By default webpack reads it
 * off the script element that loaded the entry, and throws when there is
 * none, which is the case of a content script on a page without scripts of
 * its own. The content script would then fail to start for the sake of
 * updates it can never receive.
 *
 * This gives webpack the root of the extension to fall back on, instead of
 * throwing, when the code runs in an extension.
 */
function keepPublicPathFromThrowing(compiler: Compiler): void {
  const { publicPath } = compiler.webpack.RuntimeGlobals;

  compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation) => {
    compilation.hooks.runtimeModule.tap(PLUGIN_NAME, (module) => {
      if (module.name !== 'publicPath') {
        return;
      }

      const generate = module.generate.bind(module);

      module.generate = () => {
        const source = generate();

        if (source === null) {
          return source;
        }

        return [
          'try {',
          source,
          '} catch (error) {',
          '\tvar extension = typeof browser !== "undefined" && browser.runtime ? browser : typeof chrome !== "undefined" ? chrome : undefined;',
          '\tif (!extension || !extension.runtime || !extension.runtime.getURL) throw error;',
          `\t${publicPath} = extension.runtime.getURL("/");`,
          '}',
        ].join('\n');
      };
    });
  });
}

/**
 * Turns Hot Module Replacement on when webpack starts watching, and not
 * before: a build that does not watch has no use for it, and is left as it
 * would be without the plugin.
 */
function enableHotModuleReplacement(compiler: Compiler): void {
  const { HotModuleReplacementPlugin } = compiler.webpack;
  // HotModuleReplacementPlugin asks for this unless the configuration says
  // otherwise, which can only be told now: webpack fills the defaults in next.
  const strictErrorHandlingUnset = compiler.options.output.strictModuleErrorHandling === undefined;
  // Applying it twice makes webpack fail, and the configuration may have it already.
  const alreadyThere = compiler.options.plugins.some((plugin) => plugin instanceof HotModuleReplacementPlugin);
  let enabled = false;

  compiler.hooks.watchRun.tap(PLUGIN_NAME, () => {
    if (enabled) {
      return;
    }
    enabled = true;

    if (!alreadyThere) {
      if (strictErrorHandlingUnset) {
        compiler.options.output.strictModuleErrorHandling = true;
      }
      new HotModuleReplacementPlugin().apply(compiler);
    }
    keepPublicPathFromThrowing(compiler);
  });

  // With the plugin in the configuration, every build has it, and reads the modules the same way.
  if (!alreadyThere) {
    keepCachedModulesApart(compiler, () => enabled);
  }
}

/** Where a module says, in what webpack caches of it, that it was read with Hot Module Replacement on. */
const READ_HOT = 'webpackExtReloaderHot';

/**
 * Webpack does not read a module the same way with Hot Module Replacement
 * on: that is when it finds out which updates the module accepts. With a
 * cache that outlives the process, it also keeps what it read from one run
 * to the next, and older versions do not tell the two ways apart.
 *
 * As this plugin only turns Hot Module Replacement on when watching, a
 * build that does not watch would hand its modules over to the next one
 * that does, which would then never update them in place. The other way
 * round, a build that does not watch would get modules it cannot make
 * anything of. So each module is marked with how it was read, and read
 * again when that is not how the build at hand needs it.
 */
function keepCachedModulesApart(compiler: Compiler, isHot: () => boolean): void {
  const { NormalModule } = compiler.webpack;
  const wasReadHot = (module: { buildInfo?: object }) =>
    Boolean((module.buildInfo as Record<string, unknown> | undefined)?.[READ_HOT]);

  compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation) => {
    // Child compilers inherit this hook, but not Hot Module Replacement.
    if (compilation.compiler !== compiler) {
      return;
    }

    const hooks = NormalModule.getCompilationHooks(compilation);

    hooks.beforeSnapshot.tap(PLUGIN_NAME, (module) => {
      if (isHot() && module.buildInfo) {
        (module.buildInfo as Record<string, unknown>)[READ_HOT] = true;
      }
    });
    // Only asked about the modules webpack would otherwise take from the cache.
    hooks.needBuild.tapAsync(PLUGIN_NAME, (module, _context, callback) => {
      if (wasReadHot(module) !== isHot()) {
        callback(null, true);
      } else {
        // Left to whatever else has a say.
        callback();
      }
    });
  });
}

/**
 * Reloads a WebExtension as it is rebuilt.
 *
 * The plugin only does something when webpack runs in `development` mode and
 * is watching. Anywhere else it leaves the build untouched, so it can stay
 * in a configuration that is shared with production builds.
 */
class ExtensionReloader {
  private readonly options: ResolvedOptions;

  constructor(options?: PluginOptions) {
    this.options = resolveOptions(options);
  }

  public apply(compiler: Compiler): void {
    const logger = compiler.getInfrastructureLogger(PLUGIN_NAME);

    if (compiler.options.mode !== 'development') {
      logger.log('Not running: the mode of the build is not `development`.');
      return;
    }

    if (this.options.hmr) {
      enableHotModuleReplacement(compiler);
    }

    new Session(compiler, this.options, logger);
  }
}

// The class is the module itself, as it has always been, so that
// `require('webpack-ext-reloader')` keeps returning it. It also carries itself
// as a named and as a default export, for every import style to work.
// eslint-disable-next-line @typescript-eslint/no-namespace
declare namespace ExtensionReloader {
  /** @deprecated Use `PluginOptions`. */
  export type IPluginOptions = PluginOptions;
  /** @deprecated Use `EntriesOption`. */
  export type IEntriesOption = EntriesOption;
  /** @deprecated Use `ExtensionReloader`. */
  export type IExtensionReloaderInstance = ExtensionReloader;

  export { ExtensionReloader, ExtensionReloader as default, PluginOptions, EntriesOption, EntryNames };
}

Object.assign(ExtensionReloader, { ExtensionReloader, default: ExtensionReloader });

export { ExtensionReloader };
