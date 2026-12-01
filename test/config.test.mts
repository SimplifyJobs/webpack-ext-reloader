import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseConfig, serializeConfig } from '../dist/shared/config.js';

describe('client configuration', () => {
  it('survives the trip through a module request', () => {
    const config = { entry: 'popup', port: 9090, reloadPage: true, keepAlive: false };

    assert.deepEqual(parseConfig(`?${serializeConfig(config)}`), config);
  });

  it('keeps entry names that are not plain words intact', () => {
    const config = { entry: 'pages/options & more?=', port: 1234, reloadPage: false, keepAlive: true };

    assert.deepEqual(parseConfig(`?${serializeConfig(config)}`), config);
  });
});
