# Sample extension

A small Manifest V3 extension that uses the plugin, to see it at work and to try changes to it.

It has one of everything the plugin tells apart: a service worker, a content script with its style sheet, and two pages, the popup and the options.

## Running it

From the root of the repository:

```bash
npm install
npm run build
npm run start:sample            # for Chrome and other Chromium browsers
npm run start:sample:firefox    # for Firefox
```

webpack keeps running, and writes the extension to `sample/dist/chrome` or `sample/dist/firefox`. Load that directory in the browser:

- **Chrome**: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the directory.
- **Firefox**: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and pick the `manifest.json` in the directory.

`sample/src` cannot be loaded as it is: it has to go through webpack first.

## What to try

Open any website in a tab: the content script adds a small badge to the bottom right corner. Then edit the files in `src`, and the `manifest.json` next to it:

| Edit                              | What reloads                                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `background.js`                   | The extension                                                                                               |
| `content-script.js` or its `.css` | The extension, then the tab showing the badge                                                               |
| `title.js`                        | The title of the popup is updated in place: the counter keeps its count                                     |
| `popup.css`                       | The popup is restyled, without being reloaded                                                               |
| `popup.js`                        | The popup reloads, as nothing accepts its updates. The extension keeps running                              |
| `options.js`                      | The options page, if it is open                                                                             |
| `options.css`                     | The options page is restyled, without being reloaded. This one is copied as it is, not imported by a script |
| `manifest.json`                   | The extension                                                                                               |

To watch a page of the extension reload, open it in a tab: the address of the popup is `chrome-extension://<the id of the extension>/popup.html`.

The console of the service worker, which opens from the extension's card in `chrome://extensions`, shows what the reloader is doing.

## How it is set up

[`webpack.config.js`](./webpack.config.js) is all there is to it. The plugin finds out which entry is the background and which are content scripts by reading the `manifest.json` that `CopyWebpackPlugin` writes to the output. The only option it is given here, `hmr`, is what lets the popup be updated in place: `popup.js` accepts the updates of `title.js`.

The manifest is adapted for Firefox, which runs the background as a script instead of a service worker, and needs a content security policy that lets the extension reach the reload server. See the main README for why.
