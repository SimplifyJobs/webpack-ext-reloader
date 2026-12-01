# Contributing

## Setting up

Working on the project takes Node.js 22.18 or later, which is what the tests need to run as they are written. The package itself runs on Node.js 22 or later.

```bash
npm install
npm run build
```

## How the project is laid out

| Directory    | What is in it                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/plugin` | The webpack plugin: adds the client to the entries, and works out what each build changed                                                                    |
| `src/server` | The server the extension connects to, which decides what has to reload                                                                                       |
| `src/client` | The code added to the extension. It runs in the browser, so nothing from Node.js can be used there. The build puts it together in one file, `dist/client.js` |
| `src/shared` | The messages the server and the client exchange, used by both                                                                                                |
| `src/cli`    | The `webpack-ext-reloader` command                                                                                                                           |
| `sample`     | A small Manifest V3 extension to try the plugin with                                                                                                         |
| `test`       | The tests                                                                                                                                                    |

## Trying it in a browser

The `sample` directory holds an extension that uses the plugin as it is built in `dist`.

```bash
npm run build
npm run start:sample            # for Chrome and other Chromium browsers
npm run start:sample:firefox    # for Firefox
```

This runs webpack in watch mode and writes the extension to `sample/dist/chrome` or `sample/dist/firefox`.

- In Chrome, open `chrome://extensions`, turn on **Developer mode**, and **Load unpacked** that directory.
- In Firefox, open `about:debugging#/runtime/this-firefox`, and **Load Temporary Add-on** with the `manifest.json` in it.

Then edit the files in `sample/src`. Each of them says what is expected to reload.

After changing the plugin itself, run `npm run build` again and restart the sample.

## Tests

```bash
npm test             # builds, then runs the unit tests and checks the typings
npm run test:unit    # the unit and integration tests
npm run test:types   # checks the typings from the point of view of a project using the plugin
npm run test:e2e     # not part of `npm test`: loads the sample in Chrome and Firefox, and edits it
```

The tests run on the build in `dist`, so build first when running one of them on its own.

Most of the tests are integration tests: they run real webpack builds, and connect to the real server. Those in `test/client.test.mts` go one step further and run the bundles webpack produced in a stand-in for the browser, which makes it possible to test what the extension does without one.

The end-to-end tests need Google Chrome and Firefox to be installed, and skip the browser that is missing. `FIREFOX_BIN` can point to a Firefox that is not where it is expected.

## Linting and formatting

```bash
npm run lint
npm run format
```

Both are checked on every pull request, along with `npm audit`.

## Releasing

1. Set the `version` in `package.json`, and merge that.
2. Publish a release on GitHub with a tag of that version, such as `v2.0.0`.

Publishing the release runs the `publish` workflow, which builds the package and publishes it to npm. A version with a suffix, such as `2.1.0-rc.0`, is published under the `next` tag, and is not what `npm install` gives by default. There is no npm token to keep: npm trusts that workflow of this repository, as set up under **Trusted Publisher** in the settings of the package on npmjs.com. Renaming `publish.yml` or moving the repository takes updating those settings.

The workflow can also be run by hand, from the **Actions** tab. As it is, it does everything short of publishing, and fails when a release would not be published: use it after changing the workflow or the settings on npmjs.com. With **publish** ticked, and run on the tag of a release, it publishes that release, which is how to recover from a publication that failed.
