import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import webpack, {
  type Compiler,
  type Configuration,
  type MultiCompiler,
  type Stats,
  type WebpackPluginInstance,
} from 'webpack';
// The plugin as a project using it gets it.
import ExtensionReloader from '../../dist/index.js';
import { until, withTimeout } from './wait.mts';

export { ExtensionReloader };
export type PluginOptions = ConstructorParameters<typeof ExtensionReloader>[0];

const PLUGIN_NAME = 'webpack-ext-reloader';

/**
 * Replaces a file in one step, the way editors save. Written in place, the
 * file is empty for a moment, which is when webpack may happen to read it.
 */
export async function writeAtomically(path: string, content: string): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;

  await writeFile(temporary, content);
  await rename(temporary, path);
}

export interface Project {
  dir: string;
  write(file: string, content: string): Promise<void>;
  read(file: string): Promise<string>;
  remove(): Promise<void>;
}

/** Creates a project on disk, as webpack needs real files to watch. */
export async function createProject(files: Record<string, string>): Promise<Project> {
  // Resolved, as watching does not see through the symlink temporary directories are behind on macOS.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'webpack-ext-reloader-')));

  const project: Project = {
    dir,
    async write(file, content) {
      const path = join(dir, file);
      await mkdir(dirname(path), { recursive: true });
      await writeAtomically(path, content);
    },
    read: (file) => readFile(join(dir, file), 'utf8'),
    remove: () => rm(dir, { recursive: true, force: true }),
  };

  await Promise.all(Object.entries(files).map(([file, content]) => project.write(file, content)));

  return project;
}

export interface CopyOptions {
  to?: string;
  /**
   * Hand webpack a new source on every build, even when the file did not
   * change. Webpack then writes the file again each time, and reports it as
   * changed. Plugins generating a file do this; copy-webpack-plugin does not.
   */
  alwaysNew?: boolean;
}

/** Writes a file of the project to the output as is, as copy-webpack-plugin would. */
export function copy(file: string, { to = file, alwaysNew = false }: CopyOptions = {}): WebpackPluginInstance {
  return {
    apply(compiler: Compiler) {
      const { Compilation, sources } = compiler.webpack;
      let last: { content: Buffer; source: InstanceType<typeof sources.RawSource> } | undefined;

      compiler.hooks.thisCompilation.tap('copy', (compilation) => {
        compilation.hooks.processAssets.tapPromise(
          { name: 'copy', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
          async () => {
            const path = join(compiler.context, file);
            const content = await readFile(path);

            if (alwaysNew || !last || !last.content.equals(content)) {
              last = { content, source: new sources.RawSource(content) };
            }

            compilation.fileDependencies.add(path);
            compilation.emitAsset(to, last.source);
          },
        );
      });
    },
  };
}

export interface LogEntry {
  level: string;
  message: string;
}

export interface Build {
  /** What the plugin logged, on all levels. */
  logs: LogEntry[];
  /** The result of each build so far. */
  stats: Stats[];
  /** Port of the reload server, once it is listening. */
  port(): Promise<number>;
  /** Resolves with the result of the next build to finish. */
  nextBuild(): Promise<Stats>;
  /** Resolves when no build is running or about to, for when nothing is expected to happen. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

function capture(compiler: Compiler, logs: LogEntry[]): void {
  compiler.hooks.infrastructureLog.tap('test', (name, level, args) => {
    if (name !== PLUGIN_NAME) {
      return undefined;
    }
    logs.push({ level, message: (args ?? []).join(' ') });
    // Keeps it out of the output of the tests.
    return true;
  });
}

export function configure(project: Project, config: Configuration = {}): Configuration {
  return {
    mode: 'development',
    context: project.dir,
    devtool: false,
    ...config,
    output: { path: join(project.dir, 'dist'), filename: '[name].js', ...config.output },
  };
}

/** Runs webpack in watch mode on a project, and resolves once the first build is done. */
export async function watch(config: Configuration): Promise<Build> {
  const compiler = webpack(config)!;
  const logs: LogEntry[] = [];
  const stats: Stats[] = [];
  const waiting = new Set<{ resolve(result: Stats): void; reject(error: Error): void }>();

  capture(compiler, logs);

  const nextBuild = (what = 'the next build') =>
    withTimeout(new Promise<Stats>((resolve, reject) => void waiting.add({ resolve, reject })), what, 30_000);

  const first = nextBuild('the first build');

  const watching = compiler.watch({ aggregateTimeout: 20 }, (error, result) => {
    const settle = [...waiting];
    waiting.clear();

    if (error || !result) {
      for (const { reject } of settle) reject(error ?? new Error('The build did not produce a result'));
      return;
    }
    stats.push(result);
    for (const { resolve } of settle) resolve(result);
  })!;

  const close = () =>
    new Promise<void>((resolve, reject) => {
      watching.close(() => compiler.close((error) => (error ? reject(error) : resolve())));
    });

  try {
    await first;
  } catch (error) {
    await close();
    throw error;
  }

  return {
    logs,
    stats,
    async port() {
      const pattern = /Listening on ws:\/\/localhost:(\d+)/;
      await until(() => logs.some(({ message }) => pattern.test(message)), 'the reload server to listen');

      return Number(logs.find(({ message }) => pattern.test(message))!.message.match(pattern)![1]);
    },
    nextBuild: () => nextBuild(),
    async idle() {
      let count: number;

      do {
        count = stats.length;
        // Longer than it takes webpack to notice a change and start on it.
        await new Promise((resolve) => setTimeout(resolve, 250));
      } while (count !== stats.length || watching.running || watching.invalid);
    },
    close,
  };
}

/** Runs webpack once, without watching. */
export function runOnce(config: Configuration | Configuration[]): Promise<{ logs: LogEntry[]; errors: string[] }> {
  const compiler = webpack(config as Configuration)! as Compiler | MultiCompiler;
  const logs: LogEntry[] = [];

  for (const child of 'compilers' in compiler ? compiler.compilers : [compiler]) capture(child, logs);

  return new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      const errors = (stats?.toJson({ all: false, errors: true }).errors ?? []).map(({ message }) => message);

      compiler.close((closeError) => (error || closeError ? reject(error ?? closeError) : resolve({ logs, errors })));
    });
  });
}
