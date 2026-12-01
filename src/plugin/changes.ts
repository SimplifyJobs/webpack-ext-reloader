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
  files: string[];
}

/** The type webpack gives the modules of its own runtime. */
const RUNTIME_MODULE = 'runtime';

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
    const visited = new Set<ChunkGroup>();

    // Includes what the entry only loads on demand: it is its code too.
    const visit = (group: ChunkGroup) => {
      if (visited.has(group)) {
        return;
      }
      visited.add(group);

      for (const chunk of group.chunks) {
        for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
          // The runtime is where the hash of the build ends up, see above.
          if (module.type !== RUNTIME_MODULE) {
            modules.set(module.identifier(), moduleHash(compilation, module, chunk));
          }
        }
      }
      for (const child of group.childrenIterable) {
        visit(child);
      }
    };
    visit(entrypoint);

    entries.set(name, { modules, files: entrypoint.getFiles().filter((file) => !IGNORED_ASSET.test(file)) });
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

function sameModules(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [identifier, hash] of a) {
    if (b.get(identifier) !== hash) {
      return false;
    }
  }
  return true;
}

/** Names of the entries whose code differs between two builds, the ones that are gone included. */
export function changedEntries(previous: Snapshot, next: Snapshot): string[] {
  const changed: string[] = [];

  for (const [name, entry] of next.entries) {
    const before = previous.entries.get(name);
    if (!before || !sameModules(before.modules, entry.modules)) {
      changed.push(name);
    }
  }
  for (const name of previous.entries.keys()) {
    if (!next.entries.has(name)) changed.push(name);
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
