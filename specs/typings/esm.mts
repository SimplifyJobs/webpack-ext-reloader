import ExtensionReloader, { ExtensionReloader as Named, type IPluginOptions } from 'webpack-ext-reloader';

const options: IPluginOptions = { manifest: 'manifest.json' };

export const plugin = new ExtensionReloader(options);
export const named = new Named(options);
