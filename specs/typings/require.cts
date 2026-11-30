import ExtensionReloader = require('webpack-ext-reloader');

const options: ExtensionReloader.IPluginOptions = { port: 9091 };

export const plugin = new ExtensionReloader(options);
export const named = new ExtensionReloader.ExtensionReloader(options);
