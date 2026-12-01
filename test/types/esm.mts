import ExtensionReloader, { ExtensionReloader as Named, type PluginOptions } from 'webpack-ext-reloader';

const options: PluginOptions = { manifest: 'manifest.json' };

export const plugin = new ExtensionReloader(options);
export const named = new Named(options);
