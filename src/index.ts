import { ExtensionReloader } from './plugin/ExtensionReloader';

// Never runs. Node.js reads it to learn that `ExtensionReloader` can be
// imported by name from an ES module, as `export =` alone only gives it the
// default export.
// eslint-disable-next-line @typescript-eslint/no-unused-expressions, no-constant-binary-expression
0 && (module.exports = { ExtensionReloader });

export = ExtensionReloader;
