import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
// The package importing itself by name, which goes through its `exports`
// like the import of a project depending on it.
import ExtensionReloader, { ExtensionReloader as Named } from 'webpack-ext-reloader';
import * as namespace from 'webpack-ext-reloader';

const require = createRequire(import.meta.url);

// https://github.com/rushilsrivastava/webpack-ext-reloader/issues/583
describe('the exports of the package', () => {
  it('are the plugin itself when required, as they always were', () => {
    const required = require('webpack-ext-reloader');

    assert.equal(typeof required, 'function');
    assert.equal(typeof new required().apply, 'function');
  });

  it('give the same class under every name, from CommonJS', () => {
    const required = require('webpack-ext-reloader');
    const { ExtensionReloader: named, default: byDefault } = require('webpack-ext-reloader');

    assert.equal(named, required);
    assert.equal(byDefault, required);
  });

  it('give the same class under every name, from an ES module', () => {
    const required = require('webpack-ext-reloader');

    assert.equal(ExtensionReloader, required);
    assert.equal(Named, required);
    assert.equal(namespace.default, required);
    assert.equal(namespace.ExtensionReloader, required);
  });

  it('let the package describe itself', () => {
    assert.equal(require('webpack-ext-reloader/package.json').name, 'webpack-ext-reloader');
  });

  it('keep what is internal out of reach', () => {
    assert.throws(() => require('webpack-ext-reloader/dist/server/ReloadServer.js'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    });
  });
});

describe('the manifest of the package', () => {
  const root = resolve(import.meta.dirname, '..');
  const manifest = () => readFile(join(root, 'package.json'), 'utf8');

  it('is published by npm as it is written', async () => {
    // What npm finds wrong in a `package.json`, it puts right in what it
    // publishes, with a warning: version 11 drops the command of a package
    // whose path starts with `./`. `npm pkg fix` makes the same corrections.
    const copy = await mkdtemp(join(tmpdir(), 'webpack-ext-reloader-manifest-'));

    try {
      await cp(join(root, 'package.json'), join(copy, 'package.json'));
      const npm = process.env.npm_execpath;
      const [command, args] = npm ? [process.execPath, [npm, 'pkg', 'fix']] : ['npm', ['pkg', 'fix']];
      execFileSync(command, args, { cwd: copy, stdio: 'ignore', shell: !npm && process.platform === 'win32' });

      assert.deepEqual(JSON.parse(await readFile(join(copy, 'package.json'), 'utf8')), JSON.parse(await manifest()));
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });

  it('names a command that is among the files it publishes', async () => {
    const { bin, files } = JSON.parse(await manifest()) as { bin: Record<string, string>; files: string[] };

    assert.deepEqual(Object.keys(bin), ['webpack-ext-reloader']);
    for (const script of Object.values(bin)) {
      assert.ok(
        files.some((published) => script.startsWith(`${published}/`)),
        `${script} is published`,
      );
      assert.ok(existsSync(join(root, script)), `${script} is built`);
      assert.match(
        await readFile(join(root, script), 'utf8'),
        /^#!\/usr\/bin\/env node\n/,
        'and can be run as a command',
      );
    }
  });
});
