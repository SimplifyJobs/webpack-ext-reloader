/**
 * Puts the modules of the client together in one file.
 *
 * The client is handed to the webpack build of the extension, which would
 * otherwise run each of its modules through the loaders of that project: a
 * Babel configuration that cannot be resolved from here, instrumentation, a
 * linter. As a single file it can be requested with those turned off.
 *
 * It only has to deal with what the TypeScript compiler writes for the
 * modules of this project: CommonJS, requiring each other by relative path.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = new URL('../build/', import.meta.url);
const OUTPUT = new URL('../dist/client.js', import.meta.url);
const ENTRY = 'client/index';
const REQUIRE = /\brequire\("(\.{1,2}\/[^"]+)"\)/g;

/** The modules by their path in the build, without extension, in the order they are found. */
const modules = new Map();

function add(id) {
  if (modules.has(id)) {
    return;
  }
  // Reserves its place, for modules requiring each other.
  modules.set(id, '');

  const resolve = (request) => posix.join(posix.dirname(id), request);
  const code = readFileSync(new URL(`${id}.js`, SOURCE), 'utf8');

  modules.set(
    id,
    code.replace(REQUIRE, (_, request) => `require(${JSON.stringify(resolve(request))})`),
  );
  for (const [, request] of code.matchAll(REQUIRE)) {
    add(resolve(request));
  }
}

add(ENTRY);

const indent = (code) =>
  code
    .trimEnd()
    .split('\n')
    .map((line) => (line ? `    ${line}` : line))
    .join('\n');

const definitions = [...modules]
  .map(([id, code]) => `  ${JSON.stringify(id)}: function (exports, require) {\n${indent(code)}\n  }`)
  .join(',\n');

// `module`, `__resourceQuery` and `__webpack_hash__` are left for the
// webpack build of the extension to fill in, hence no `module` here.
const bundle = `/* webpack-ext-reloader: the code added to the extension to reload it. Generated, see src/client. */
(function () {
var modules = {
${definitions}
};
var cache = {};

function load(id) {
  if (!cache[id]) {
    cache[id] = {};
    modules[id](cache[id], load);
  }
  return cache[id];
}

load(${JSON.stringify(ENTRY)});
})();
`;

mkdirSync(dirname(fileURLToPath(OUTPUT)), { recursive: true });
writeFileSync(OUTPUT, bundle);
