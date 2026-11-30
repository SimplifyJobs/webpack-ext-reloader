import { assert } from 'chai';
import { SinonSpy, spy } from 'sinon';
import SignEmitter from '../src/hot-reload/SignEmitter';
import * as blockProtection from '../src/utils/block-protection';
import { IBrowserInfo } from '../src/utils/browser';
import * as logger from '../src/utils/logger';

import {
  FAST_RELOAD_CALLS,
  FAST_RELOAD_DEBOUNCING_FRAME,
  FAST_RELOAD_WAIT,
  NEW_FAST_RELOAD_CALLS,
  NEW_FAST_RELOAD_CHROME_VERSION,
  NEW_FAST_RELOAD_DEBOUNCING_FRAME,
} from '../src/constants/fast-reloading.constants';

describe('SignEmitter', () => {
  let mockedServer: any;
  let mockedBrowser: IBrowserInfo;
  let debounceSpy: SinonSpy;
  let warnSpy: SinonSpy;
  let fastReloadBlockerSpy: SinonSpy;

  beforeEach(() => {
    mockedServer = {
      clients: [],
    };
    mockedBrowser = { name: 'Chrome', isChromium: true, version: [0, 0, 0] };
    debounceSpy = spy(blockProtection, 'debounceSignal');
    warnSpy = spy(logger, 'warn');
    fastReloadBlockerSpy = spy(blockProtection, 'fastReloadBlocker');
  });
  afterEach(() => {
    debounceSpy.restore();
    fastReloadBlockerSpy.restore();
    warnSpy.restore();
  });

  it('Should setup signal debounce as fast reload blocker to avoid extension blocking', () => {
    new SignEmitter(mockedServer, mockedBrowser);

    assert(debounceSpy.calledWith(FAST_RELOAD_DEBOUNCING_FRAME));
    assert(fastReloadBlockerSpy.calledWith(FAST_RELOAD_CALLS, FAST_RELOAD_WAIT));
  });

  it(`Should assign new rules if the Chrome/Chromium version is >= ${NEW_FAST_RELOAD_CHROME_VERSION}`, () => {
    new SignEmitter(mockedServer, { ...mockedBrowser, version: NEW_FAST_RELOAD_CHROME_VERSION });

    assert(debounceSpy.calledWith(NEW_FAST_RELOAD_DEBOUNCING_FRAME));
    assert(fastReloadBlockerSpy.calledWith(NEW_FAST_RELOAD_CALLS, FAST_RELOAD_WAIT));
  });

  it('Should not throttle browsers that are not built on Chromium', () => {
    new SignEmitter(mockedServer, { name: 'Firefox', isChromium: false, version: [133, 0, 0] });

    assert(debounceSpy.notCalled);
    assert(fastReloadBlockerSpy.notCalled);
  });
});
