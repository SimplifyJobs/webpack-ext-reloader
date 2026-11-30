import { Compiler } from 'webpack';

/**
 * Reloads a WebExtension whenever webpack rebuilds it.
 *
 * The class is the module itself, so every import style resolves to it:
 *
 * ```ts
 * const ExtensionReloader = require('webpack-ext-reloader');
 * import ExtensionReloader from 'webpack-ext-reloader';
 * import { ExtensionReloader } from 'webpack-ext-reloader';
 * ```
 */
declare class ExtensionReloader implements ExtensionReloader.IExtensionReloaderInstance {
  constructor(options?: ExtensionReloader.IPluginOptions);

  apply(compiler: Compiler): void;
}

declare namespace ExtensionReloader {
  /** One webpack entry name, or several of them. */
  export type EntryNames = string | string[] | null;

  export interface IEntriesOption {
    /** Entry name of the background script or service worker. Defaults to `background`. */
    background?: string;
    /** Entry name(s) of the content script(s). Defaults to `content-script`. */
    contentScript?: EntryNames;
    /** Entry name(s) of the extension page(s), such as the popup or options page. Defaults to `popup`. */
    extensionPage?: EntryNames;
  }

  export interface IPluginOptions {
    /** Port the reload server listens on. Defaults to `9090`. */
    port?: number;
    /** Whether to also reload the pages running a content script. Defaults to `true`. */
    reloadPage?: boolean;
    /** Path to the extension's `manifest.json`, to read the entries from instead of using `entries`. */
    manifest?: string;
    /** Names of the webpack entries that make up the extension. */
    entries?: IEntriesOption;
  }

  export interface IExtensionReloaderInstance {
    apply(compiler: Compiler): void;
  }

  export { ExtensionReloader, ExtensionReloader as default };
}

export = ExtensionReloader;
