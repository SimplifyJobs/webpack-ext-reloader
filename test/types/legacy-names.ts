// The names version 1 gave its types still work.
import type { IEntriesOption, IExtensionReloaderInstance, IPluginOptions } from 'webpack-ext-reloader';
import ExtensionReloader from 'webpack-ext-reloader';

const entries: IEntriesOption = { background: 'background' };
const options: IPluginOptions = { entries, port: 9091 };

export const plugin: IExtensionReloaderInstance = new ExtensionReloader(options);
