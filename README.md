# Webpack Extension Reloader

A webpack plugin that reloads your browser extension as you edit it. Manifest V3 ready, for Chrome, Edge, Firefox and the other browsers built on them.

<div align="center">
  <a href="https://github.com/webpack/webpack">
    <img width="200" height="200" src="https://webpack.js.org/assets/icon-square-big.svg">
  </a>
  <br>
  <br>

[![npm version](https://img.shields.io/npm/v/webpack-ext-reloader)](https://www.npmjs.com/package/webpack-ext-reloader)
[![Test Status](https://github.com/rushilsrivastava/webpack-ext-reloader/workflows/tests/badge.svg)](https://github.com/rushilsrivastava/webpack-ext-reloader/actions?query=branch%3Amaster)
[![Known Vulnerabilities](https://snyk.io/test/github/rushilsrivastava/webpack-ext-reloader/badge.svg)](https://snyk.io/test/github/rushilsrivastava/webpack-ext-reloader/)
[![NPM Downloads](https://img.shields.io/npm/dt/webpack-ext-reloader.svg)](https://www.npmjs.com/package/webpack-ext-reloader)

</div>

![](.github/sample-gif.gif)

## What it does

Run webpack in watch mode, load the output directory in your browser once, and keep editing:

- **Nothing to configure.** The plugin reads the `manifest.json` of your build to tell the background, the content scripts and the pages of the extension apart.
- **Reloads no more than it has to.** A change to the popup reloads the popup. A change to a content script reloads the extension, and then the tabs that script runs in. A change to a style sheet of a page is applied to it without a reload.
- **Hot Module Replacement for your pages**, if you want it: the popup, the options and the other pages of the extension are updated in place and keep their state, which is also what makes React Fast Refresh work.
- **Made for Manifest V3.** The service worker stays connected while you work, and catches up by itself after the browser stopped it.
- **Stays out of your way.** It does not touch the messages your extension sends, does not add errors to the extensions page when webpack is not running, and does nothing at all outside development.
- **Tells you when the build breaks**, in the console of the extension, instead of reloading into a broken one.

## Installing

```bash
npm install webpack-ext-reloader --save-dev
```

It needs webpack 5 and Node.js 22 or later.

## Getting started

Add the plugin to your webpack configuration:

```js
const CopyWebpackPlugin = require('copy-webpack-plugin');
const ExtensionReloader = require('webpack-ext-reloader');

module.exports = {
  mode: 'development',
  entry: {
    background: './src/background.js',
    'content-script': './src/content-script.js',
    popup: './src/popup.js',
  },
  plugins: [
    new ExtensionReloader(),
    // Whatever writes your manifest.json and HTML files to the output, for instance copy-webpack-plugin:
    new CopyWebpackPlugin({ patterns: [{ from: 'src/manifest.json' }, { from: 'src/popup.html' }] }),
  ],
};
```

Then:

1. Run `webpack --watch`.
2. Load the output directory in the browser: **Load unpacked** in `chrome://extensions`, or **Load Temporary Add-on** in `about:debugging` in Firefox.
3. Edit your code.

The plugin only does something when the `mode` is `development` and webpack is watching. In any other build it leaves everything untouched, so it can stay in a configuration you also use for production.

> [!NOTE]
> Extensions are not allowed to run code through `eval`, which is what webpack's default source maps in development rely on. Set [`devtool`](https://webpack.js.org/configuration/devtool/) to a value that does not use it, such as `cheap-module-source-map`.

## What reloads when

| You change                                                | What happens                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The background script or service worker                   | The extension reloads                                                                             |
| A content script, or a style sheet the manifest gives it  | The extension reloads, then the tabs the content script was running in                            |
| Another script the manifest lists, copied as it is        | The extension reloads                                                                             |
| `manifest.json`, or a file in `_locales`                  | The extension reloads                                                                             |
| The code of a page: popup, options, side panel, devtools… | Only the pages that use it reload, or are updated in place with [`hmr`](#updating-pages-in-place) |
| A style sheet of a page                                   | It is applied to the pages that use it, without reloading them                                    |
| Another file of the output: HTML, images…                 | The pages of the extension reload                                                                 |
| Something that breaks the build                           | Nothing reloads, and the errors are printed in the extension's console                            |

The extension reloads at most once per second, however fast the builds come: browsers disable an extension that reloads too often.

## Options

Every option is optional.

```js
new ExtensionReloader({
  port: 9090,
  reloadPage: true,
  keepAlive: true,
  hmr: false,
  manifest: path.resolve(__dirname, 'src/manifest.json'),
  entries: {
    background: 'background',
    contentScript: ['content-script'],
    extensionPage: ['popup', 'options'],
  },
});
```

| Option       | Default                      | Description                                                                                                                                                             |
| ------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port`       | `9090`, or the next free one | Port of the server the extension connects to. When you set it, that exact port is used, and the build fails if it is taken.                                             |
| `reloadPage` | `true`                       | Whether to reload the tabs running a content script after the extension reloads. Without it, they keep running the old content script until you reload them.            |
| `keepAlive`  | `true`                       | Whether to keep a Manifest V3 service worker from being stopped while it is connected. See [Service workers](#service-workers).                                         |
| `hmr`        | `false`                      | Whether to update the pages of the extension in place, with Hot Module Replacement, instead of reloading them. See [Updating pages in place](#updating-pages-in-place). |
| `manifest`   | The one in the output        | Path to the `manifest.json` to read the entries from, when the one of the build is not the right one or is not in the output directory.                                 |
| `entries`    | Read from the manifest       | The names of the entries that make up the extension. See [Stating the entries yourself](#stating-the-entries-yourself).                                                 |

### How entries are told apart

Each entry of the webpack configuration is given a role:

- the entry that produces the `background.service_worker` or one of the `background.scripts` of the manifest is the **background**;
- the entries that produce a script listed in `content_scripts` are **content scripts**;
- every other entry is taken for a **page** of the extension.

A script you inject yourself, with `chrome.scripting.executeScript` or `registerContentScripts`, is not in the manifest. The plugin learns that it is a content script the first time it sees it running in a tab, and from then on reloads the extension when it changes. If you would rather not depend on that, state it in `entries`.

When no manifest can be found, every change reloads the whole extension, and the plugin says so once.

### Stating the entries yourself

When `entries` is set, the manifest is not consulted: only the entries you name are reloaded, with the role you give them.

```js
new ExtensionReloader({
  entries: {
    background: 'background',
    contentScript: ['content-script', 'injected-script'],
    extensionPage: ['popup', 'options'],
  },
});
```

Each kind takes one name or an array of names. A kind you leave out keeps its default name, `background`, `content-script` and `popup` respectively: pass `null` for a kind your extension does not have.

## Updating pages in place

Reloading a page throws away what you were doing in it: the popup closes its menus, the form you were filling is empty again. With `hmr`, the pages of the extension are updated through webpack's [Hot Module Replacement](https://webpack.js.org/concepts/hot-module-replacement/) instead, and keep their state:

```js
new ExtensionReloader({ hmr: true });
```

That is all there is to set up: the plugin turns Hot Module Replacement on, and tells the pages when an update is ready. You do not need `webpack-dev-server`, nor `HotModuleReplacementPlugin` in your configuration.

A page is updated in place when one of its modules [accepts](https://webpack.js.org/api/hot-module-replacement/#accept) the change. When none does, it reloads, as it would without `hmr`:

```js
import { render } from './render';

render();

if (module.hot) {
  module.hot.accept('./render', render);
}
```

Loaders that support Hot Module Replacement do this for you, `style-loader` and `mini-css-extract-plugin` among them.

The background and the content scripts cannot be updated this way: browsers only pick their new code up when the extension reloads. They keep reloading the extension with `hmr` on.

### Style sheets

A page whose style sheets changed, and nothing else, is not reloaded, with or without `hmr`: it loads its style sheets again and keeps its state.

This covers the style sheets a page loads with a `<link>` from the extension itself, which is what `mini-css-extract-plugin` and copied `.css` files give you. A few cases are more than a change to a style sheet, and reload the page unless `hmr` can update it in place:

- styles that are part of a script, as `style-loader` makes them;
- CSS Modules, when the change reaches the class names scripts get from them;
- style sheets named after their content, as a change gives them a new name.

A page that loads no style sheet of the extension reloads as well.

The style sheets the manifest gives a content script are another matter: the browser injects them itself, and only reads them again when the extension reloads.

### React Fast Refresh

[`@pmmmwh/react-refresh-webpack-plugin`](https://github.com/pmmmwh/react-refresh-webpack-plugin) builds on Hot Module Replacement, so it works in the pages of an extension once `hmr` is on. Turn its error overlay off, as it expects `webpack-dev-server` to be there:

```js
const ReactRefreshWebpackPlugin = require('@pmmmwh/react-refresh-webpack-plugin');
const ExtensionReloader = require('webpack-ext-reloader');

module.exports = {
  mode: 'development',
  module: {
    rules: [
      {
        test: /\.jsx?$/,
        exclude: /node_modules/,
        use: {
          loader: 'babel-loader',
          options: {
            presets: [['@babel/preset-react', { runtime: 'automatic' }]],
            plugins: ['react-refresh/babel'],
          },
        },
      },
    ],
  },
  plugins: [new ExtensionReloader({ hmr: true }), new ReactRefreshWebpackPlugin({ overlay: false })],
};
```

Only add `react-refresh/babel` and the plugin to your development build.

## Service workers

Chrome stops the service worker of a Manifest V3 extension after 30 seconds without activity, which also cuts its connection to webpack.

By default the plugin keeps the worker busy for as long as it is connected, so it is not stopped while webpack is watching. It only applies while you are developing, and stops as soon as webpack does.

That also hides the bugs that come from a worker losing its state when it stops. To work with the real life cycle, set `keepAlive: false`. The worker then stops as usual, and when a change happens while it is stopped, the extension reloads as soon as anything wakes it up: opening the popup, or loading a page a content script runs in.

## Firefox

Firefox gives Manifest V3 extensions a default content security policy that upgrades every request to a secure one, including the connection to the reload server, which then fails. Give the manifest of your **development** build a policy without `upgrade-insecure-requests`:

```json
"content_security_policy": {
  "extension_pages": "script-src 'self'"
}
```

The extension says so in its console when this is what keeps it from reloading. Manifest V2 extensions are not concerned.

## TypeScript

The package ships with its own typings, and the plugin can be imported in whichever style your configuration uses:

```ts
import ExtensionReloader from 'webpack-ext-reloader';
// or: import { ExtensionReloader } from 'webpack-ext-reloader';
// or: import ExtensionReloader = require('webpack-ext-reloader');
import type { PluginOptions } from 'webpack-ext-reloader';

const options: PluginOptions = { reloadPage: false };

export default {
  mode: 'development',
  plugins: [new ExtensionReloader(options)],
};
```

## CLI

To try the plugin without changing your configuration, the package comes with a command that adds it for you and runs webpack in watch mode:

```bash
npx webpack-ext-reloader --config webpack.config.js
```

| Option             | Default                      | Description                                                             |
| ------------------ | ---------------------------- | ----------------------------------------------------------------------- |
| `--config`         | `webpack.config.js`          | Path to the webpack configuration                                       |
| `--port`           | `9090`, or the next free one | Port of the reload server                                               |
| `--manifest`       | The one in the output        | Path to the `manifest.json`                                             |
| `--background`     |                              | Name of the entry of the background script or service worker            |
| `--content-script` |                              | Names of the entries of the content scripts, separated by commas        |
| `--extension-page` |                              | Names of the entries of the extension pages, separated by commas        |
| `--hmr`            |                              | Update the pages of the extension in place, with Hot Module Replacement |
| `--no-page-reload` |                              | Do not reload the tabs running a content script                         |
| `--no-keep-alive`  |                              | Let the browser stop the service worker when it is idle                 |
| `--help`           |                              | Show the help                                                           |
| `--version`        |                              | Show the version                                                        |

The configuration can be a CommonJS or an ES module, and export an object, a function or an array. The `mode` is set to `development` when the configuration does not set one.

## Troubleshooting

**Nothing reloads.** Check that webpack runs in watch mode with `mode: 'development'`: the plugin prints `Listening on ws://localhost:9090` when it is active. Then look at the console of the background of your extension, where the client says whether it is connected. In Firefox, see [above](#firefox).

**A page reloads although `hmr` is on.** Nothing in the page accepts the update: see [Updating pages in place](#updating-pages-in-place). The console of the page says so when that happens.

**Every change reloads the whole extension.** The plugin could not find your `manifest.json`, or the file names in it do not match what webpack writes. Set `manifest` to its path, or state the `entries`.

**The extension reloads, but the page still runs the old content script.** That is what `reloadPage: false` does. Tabs the browser has discarded to save memory are not reloaded either.

**The extension has no background, and changes to its content scripts are not picked up.** Nothing of such an extension is running to reload it, unless one of its pages is open: the popup, for instance. Keep one open while you work on the content scripts. It reloads the extension, and in Chrome the tabs then reload by themselves about a second later, unless `reloadPage` is off. Firefox runs the new content scripts in the open tabs as soon as the extension has reloaded.

**"The extension still runs an older build after reloading".** The browser loaded the extension from another directory than the one webpack writes to.

**The console shows `net::ERR_CONNECTION_REFUSED` for `localhost`.** webpack is not running: the extension is looking for the reload server, less and less often, and reconnects when it is back. These lines only show in the developer tools, not among the errors of the extension.

**The connection is refused by a content security policy.** If your manifest sets a `connect-src`, allow `ws://localhost:*` and `http://localhost:*` in development.

To see everything the plugin does, raise the level of webpack's [`infrastructureLogging`](https://webpack.js.org/configuration/infrastructureLogging/) to `'log'`.

## Migrating from version 1

Version 2 is a rewrite of how the plugin works, with the same options. Most configurations need no change.

- **Node.js 22 or later** is required.
- **The entries are read from the manifest by default.** Without `entries`, version 1 only looked at entries named `background`, `content-script` and `popup`. Version 2 handles every entry, and reads their role from the manifest. `entries` still works the way it did when you set it.
- **`entries` takes precedence over `manifest`**, as documented. Version 1 did the opposite, and ignored `entries` when `manifest` was set.
- **The WebExtension polyfill is no longer injected.** Version 1 prepended [`webextension-polyfill`](https://github.com/mozilla/webextension-polyfill) to every entry, which defined a global `browser` in Chrome during development only. If your code relied on it, import the polyfill yourself.
- **A single build does not start the server.** Version 1 kept `webpack` from exiting when it ran without `--watch` in development mode.
- **The port moves on when it is taken**, unless you set `port`. Two configurations that both use the default no longer collide.
- **The server only listens on this machine**, and only accepts connections from extensions.
- **Messages are logged through webpack**, as `[webpack-ext-reloader]`, and follow its `infrastructureLogging` settings. The plugin no longer warns when it is used outside development.
- **Types have new names**: `PluginOptions` and `EntriesOption`. The previous ones, `IPluginOptions` and `IEntriesOption`, still work.

## Contributing

Before opening an **issue** or a **pull request**, please refer to the [contribution guide](/.github/CONTRIBUTING.MD).

## License

This project is a fork of [rubenspgcavalcante/webpack-extension-reloader](https://github.com/rubenspgcavalcante/webpack-extension-reloader), which is licensed under the [MIT license](https://github.com/rubenspgcavalcante/webpack-extension-reloader/blob/master/LICENSE). All modifications made in this fork are also licensed under the [MIT license](https://github.com/rushilsrivastava/webpack-ext-reloader/blob/master/LICENSE).
