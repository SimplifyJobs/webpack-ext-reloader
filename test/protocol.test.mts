import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHANNEL, isExtensionMessage } from '../dist/shared/protocol.js';

describe('isExtensionMessage', () => {
  it('recognises the messages of the reloader', () => {
    for (const type of ['content', 'wake', 'ping', 'reloading', 'pong']) {
      assert.equal(isExtensionMessage({ channel: CHANNEL, type, entry: 'content' }), true, type);
    }
  });

  it('leaves everything else to the extension', () => {
    assert.equal(isExtensionMessage({ type: 'ping' }), false, 'a message of the extension that looks the same');
    assert.equal(isExtensionMessage({ channel: 'another', type: 'ping' }), false);
    assert.equal(isExtensionMessage({ channel: CHANNEL }), false, 'no type');
    assert.equal(isExtensionMessage({ channel: CHANNEL, type: 'reload' }), false, 'not one of its types');
    assert.equal(isExtensionMessage(null), false);
    assert.equal(isExtensionMessage('ping'), false);
    assert.equal(isExtensionMessage(undefined), false);
  });
});
