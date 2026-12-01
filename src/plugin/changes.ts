import { createHash } from 'node:crypto';
import type { Chunk, ChunkGroup, Compilation, Module } from 'webpack';

type Source = Compilation['assets'][string];

/** What a build is made of, recorded while its content is still at hand. */
export interface Snapshot {
  /** The modules each entry is made of, with a hash of each, and the files they were written to. */
  entries: Map<string, EntrySnapshot>;
  /** A hash of each file that does not come from an entry. */
  assets: Map<string, string>;
}

export interface EntrySnapshot {
  modules: Map<string, string>;
  /** The modules that are style sheets, among the ones above. */
  styles: Set<string>;
  /** The style sheets the entry is written to, the ones it loads on demand included. */
  styleSheets: string[];
  files: string[];
}

export interface ChangedEntry {
  name: string;
  /** Whether style sheets are all that changed in it. */
  stylesOnly: boolean;
}

/** The type webpack gives the modules of its own runtime. */
const RUNTIME_MODULE = 'runtime';

/**
 * Style sheets that end up in a file of their own, whether webpack or
 * mini-css-extract-plugin handles them, and that are nothing more than that.
 * A CSS module also gives its class names to the scripts importing it, which
 * makes a change to it a change to the code: webpack says so by generating
 * JavaScript for it too.
 */
const isStyleModule = (module: Module) => module.type.startsWith('css') && !module.getSourceTypes().has('javascript');
const STYLE_SHEET = /\.css$/;

/** Files webpack writes that are never loaded by the extension as such. */
const IGNORED_ASSET = /(?:\.map|\.hot-update\.(?:json|js|mjs)|\.LICENSE\.txt)$/;

function moduleHash(compilation: Compilation, module: Module, chunk: Chunk): string {
  try {
    return compilation.chunkGraph.getModuleHash(module, chunk.runtime);
  } catch {
    // Not every module is hashed for every runtime it is listed under.
    return String(module.buildInfo?.hash ?? '');
  }
}

/**
 * The files alone cannot tell whether an entry changed: webpack's runtime
 * embeds the hash of the whole build once anything asks for it, which
 * rewrites every entry on every build. The modules do not have that problem.
 */
function entriesOf(compilation: Compilation): Map<string, EntrySnapshot> {
  const entries = new Map<string, EntrySnapshot>();

  for (const [name, entrypoint] of compilation.entrypoints) {
    const modules = new Map<string, string>();
    const styles = new Set<string>();
    const styleSheets = new Set<string>();
    const visited = new Set<ChunkGroup>();

    // Includes what the entry only loads on demand: it is its code too.
    const visit = (group: ChunkGroup) => {
      if (visited.has(group)) {
        return;
      }
      visited.add(group);

      for (const chunk of group.chunks) {
        for (const file of chunk.files) {
          if (isStyleSheet(file)) styleSheets.add(file);
        }
        for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
          // The runtime is where the hash of the build ends up, see above.
          if (module.type !== RUNTIME_MODULE) {
            modules.set(module.identifier(), moduleHash(compilation, module, chunk));
            if (isStyleModule(module)) styles.add(module.identifier());
          }
        }
      }
      for (const child of group.childrenIterable) {
        visit(child);
      }
    };
    visit(entrypoint);

    entries.set(name, {
      modules,
      styles,
      styleSheets: [...styleSheets].sort(),
      files: entrypoint.getFiles().filter((file) => !IGNORED_ASSET.test(file)),
    });
  }

  return entries;
}

/** Plugins that copy files hand the same source back while the file is unchanged, so most are only hashed once. */
const contentHashes = new WeakMap<Source, string>();

function contentHash(source: Source): string {
  let hash = contentHashes.get(source);

  if (hash === undefined) {
    hash = createHash('sha1').update(source.buffer()).digest('hex');
    contentHashes.set(source, hash);
  }

  return hash;
}

/**
 * The files that do not come from an entry are the ones copied or generated
 * as they are: the manifest, HTML pages, locales, images.
 *
 * Webpack cannot be asked which of them changed. It writes a file again, and
 * reports it as such, whenever a plugin gives it a new source for it, which
 * some do on every build whether or not the content differs.
 */
function assetsOf(compilation: Compilation): Map<string, string> {
  const fromChunks = new Set<string>();

  for (const chunk of compilation.chunks) {
    for (const file of chunk.files) fromChunks.add(file);
    for (const file of chunk.auxiliaryFiles) fromChunks.add(file);
  }

  const assets = new Map<string, string>();

  for (const { name, source } of compilation.getAssets()) {
    if (!fromChunks.has(name) && !IGNORED_ASSET.test(name)) {
      assets.set(name, contentHash(source));
    }
  }

  return assets;
}

/** Has to be called before the build is written, as the content of the files is released after that. */
export function takeSnapshot(compilation: Compilation): Snapshot {
  return { entries: entriesOf(compilation), assets: assetsOf(compilation) };
}

/** The modules that are not the same in two versions of an entry, whichever side they are on. */
function differingModules(before: Map<string, string>, after: Map<string, string>): string[] {
  const differing = [...after]
    .filter(([identifier, hash]) => before.get(identifier) !== hash)
    .map(([identifier]) => identifier);

  for (const identifier of before.keys()) {
    if (!after.has(identifier)) differing.push(identifier);
  }

  return differing;
}

/** The entries whose code differs between two builds, the ones that are gone included. */
export function changedEntries(previous: Snapshot, next: Snapshot): ChangedEntry[] {
  const changed: ChangedEntry[] = [];

  for (const [name, entry] of next.entries) {
    const before = previous.entries.get(name);

    if (!before) {
      changed.push({ name, stylesOnly: false });
      continue;
    }

    const differing = differingModules(before.modules, entry.modules);
    if (differing.length > 0) {
      const isStyle = (identifier: string) => entry.styles.has(identifier) || before.styles.has(identifier);
      // A style sheet named after its content is a new file once it changes.
      // The page has to be told where it is, which is the job of a script.
      const sameStyleSheets = before.styleSheets.join('\n') === entry.styleSheets.join('\n');

      changed.push({ name, stylesOnly: sameStyleSheets && differing.every(isStyle) });
    }
  }
  for (const name of previous.entries.keys()) {
    if (!next.entries.has(name)) changed.push({ name, stylesOnly: false });
  }

  return changed;
}

/** The files not coming from an entry whose content differs between two builds, the ones that are gone included. */
export function changedAssets(previous: Snapshot, next: Snapshot): string[] {
  const changed = [...next.assets].filter(([file, hash]) => previous.assets.get(file) !== hash).map(([file]) => file);

  for (const file of previous.assets.keys()) {
    if (!next.assets.has(file)) changed.push(file);
  }

  return changed;
}

export function isStyleSheet(file: string): boolean {
  return STYLE_SHEET.test(file);
}
