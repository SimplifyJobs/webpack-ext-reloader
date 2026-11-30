import { ExtensionReloader, type IEntriesOption, type IPluginOptions } from 'webpack-ext-reloader';
import type { WebpackPluginInstance } from 'webpack';

const entries: IEntriesOption = { background: 'background', contentScript: null };
const options: IPluginOptions = { entries, reloadPage: false };

export const plugin: WebpackPluginInstance = new ExtensionReloader(options);

// The named export is the very same class as the default one.
export const instance: ExtensionReloader = new ExtensionReloader.default();
