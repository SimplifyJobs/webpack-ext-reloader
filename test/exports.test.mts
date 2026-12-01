import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
// The package importing itself by name, which goes through its `exports`
// like the import of a project depending on it.
import ExtensionReloader, { ExtensionReloader as Named } from 'webpack-ext-reloader';
import * as namespace from 'webpack-ext-reloader';

const require = createRequire(import.meta.url);

// https://github.com/SimplifyJobs/webpack-ext-reloader/issues/583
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
