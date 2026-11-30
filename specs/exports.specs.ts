import { assert } from 'chai';
import ExtensionReloader = require('../src/index');
import ExtensionReloaderImpl from '../src/ExtensionReloader';

describe('package exports', () => {
  it('Should export the plugin class as the module itself', () => {
    assert.strictEqual(ExtensionReloader, ExtensionReloaderImpl);
    assert.isFunction(new ExtensionReloader().apply);
  });

  it('Should also expose the class as a named and as a default export', () => {
    assert.strictEqual(ExtensionReloader.ExtensionReloader, ExtensionReloaderImpl);
    assert.strictEqual(ExtensionReloader.default, ExtensionReloaderImpl);
  });
});
