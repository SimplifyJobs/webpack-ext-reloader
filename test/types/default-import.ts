import ExtensionReloader from 'webpack-ext-reloader';
import type { Configuration } from 'webpack';

// Every option is optional.
export const withDefaults = new ExtensionReloader();

export const withOptions = new ExtensionReloader({
  port: 9090,
  reloadPage: true,
  keepAlive: false,
  hmr: true,
  manifest: 'manifest.json',
  entries: {
    background: 'background',
    contentScript: ['content-script', 'another-content-script'],
    extensionPage: 'popup',
  },
});

// It is a valid webpack plugin.
export const config: Configuration = {
  mode: 'development',
  plugins: [new ExtensionReloader({ entries: { background: 'background', extensionPage: ['popup', 'options'] } })],
};

// @ts-expect-error `port` has to be a number
new ExtensionReloader({ port: '9090' });

// @ts-expect-error unknown options are rejected
new ExtensionReloader({ reload: true });

// @ts-expect-error so are unknown kinds of entries
new ExtensionReloader({ entries: { popup: 'popup' } });
