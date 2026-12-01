/**
 * Makes the package importable by its name from the files next to this one,
 * the way it is in a project that installed it: through `node_modules`.
 *
 * The typings are then found the way TypeScript finds them for real, by
 * following the `types` field of `package.json`, in CommonJS files as well
 * as in ES modules.
 */
import { mkdirSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const modules = new URL('./node_modules/', import.meta.url);
const link = fileURLToPath(new URL('webpack-ext-reloader', modules));

mkdirSync(modules, { recursive: true });

// Removes a link left by a previous run. Neither of these follows it, so
// what it points to is never touched.
for (const remove of [unlinkSync, rmdirSync]) {
  try {
    remove(link);
  } catch {
    // Not there, or not removable that way.
  }
}

symlinkSync(fileURLToPath(new URL('../../', import.meta.url)), link, 'junction');
