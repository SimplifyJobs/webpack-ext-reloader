/**
 * Checks the package the way it is published, which the specs cannot do as
 * they are built from the sources:
 *
 * - that the files `package.json` points to are among the published ones;
 * - that the built bundle gives the plugin under every name it is imported
 *   by, from CommonJS and from a native ES module. The named export only
 *   reaches ES modules through a hint appended to the bundle when it is
 *   built, see `webpack.config.js`.
 * - that the command it installs runs.
 *
 * Run it after building.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

// What `npm publish` would upload.
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const [{ files }] = JSON.parse(
  execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }),
);
const published = files.map(({ path }) => normalize(path));

for (const field of ['main', 'types', 'bin']) {
  assert.ok(published.includes(normalize(manifest[field])), `"${field}" points to ${manifest[field]}, which is not published`);
}

// From CommonJS, through the directory of the package, and so its `main`.
const required = createRequire(import.meta.url)(fileURLToPath(root));

assert.equal(typeof required, 'function', 'require() returns the plugin class');
assert.equal(typeof new required().apply, 'function');
assert.equal(required.ExtensionReloader, required);
assert.equal(required.default, required);

// From a native ES module, where named exports have to be detected by Node.js.
const imported = await import(new URL(manifest.main, root));

assert.equal(imported.default, required, 'the default import is the plugin class');
assert.equal(imported.ExtensionReloader, required, 'the named import is the plugin class');

// The command the package installs, which is a bundle of its own.
const help = execFileSync(process.execPath, [fileURLToPath(new URL(manifest.bin, root)), '--help'], { encoding: 'utf8' });

assert.match(help, /Usage:/, 'the command prints its usage');

console.log('The published package exposes the plugin as expected.');
