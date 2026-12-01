import { zip } from 'lodash';
import { OPEN, Server } from 'ws';

import {
  FAST_RELOAD_CALLS,
  FAST_RELOAD_DEBOUNCING_FRAME,
  FAST_RELOAD_WAIT,
  NEW_FAST_RELOAD_CALLS,
  NEW_FAST_RELOAD_CHROME_VERSION,
  NEW_FAST_RELOAD_DEBOUNCING_FRAME,
} from '../constants/fast-reloading.constants';
import { debounceSignal, fastReloadBlocker } from '../utils/block-protection';
import { IBrowserInfo } from '../utils/browser';
import { signChange } from '../utils/signals';

export default class SignEmitter {
  private _safeSignChange: (
    reloadPage: boolean,
    onlyPageChanged: boolean,
    onSuccess: (val?: any) => void,
    onError: (err: Error) => void,
  ) => void;

  private _server: Server;

  /**
   * Set from the moment a signal asks for a full reload until a signal is
   * sent. Signals are debounced, which only keeps the last one: without
   * this, a change to a page coming right after a change to the background
   * would take its place, and the extension would not be reloaded.
   */
  private _fullReloadPending = false;

  constructor(server: Server, { isChromium, version }: IBrowserInfo) {
    this._server = server;
    if (isChromium) {
      const [reloadCalls, reloadDeboucingFrame] = this._satisfies(version, NEW_FAST_RELOAD_CHROME_VERSION)
        ? [NEW_FAST_RELOAD_CALLS, NEW_FAST_RELOAD_DEBOUNCING_FRAME]
        : [FAST_RELOAD_CALLS, FAST_RELOAD_DEBOUNCING_FRAME];

      const debouncer = debounceSignal(reloadDeboucingFrame, this);
      const blocker = fastReloadBlocker(reloadCalls, FAST_RELOAD_WAIT, this);
      this._safeSignChange = debouncer(blocker(this._setupSafeSignChange()));
    } else {
      this._safeSignChange = this._setupSafeSignChange();
    }
  }

  public safeSignChange(reloadPage: boolean, onlyPageChanged: boolean): Promise<any> {
    this._fullReloadPending = this._fullReloadPending || !onlyPageChanged;

    return new Promise((res, rej) => {
      this._safeSignChange(reloadPage, !this._fullReloadPending, res, rej);
    });
  }

  private _setupSafeSignChange() {
    return (reloadPage: boolean, onlyPageChanged: boolean, onSuccess: () => void, onError: (err: Error) => void) => {
      try {
        this._fullReloadPending = false;
        this._sendMsg(signChange({ reloadPage, onlyPageChanged }));
        onSuccess();
      } catch (err) {
        onError(err);
      }
    };
  }

  private _sendMsg(msg: any) {
    this._server.clients.forEach((client) => {
      if (client.readyState === OPEN) {
        client.send(JSON.stringify(msg));
      }
    });
  }

  private _satisfies(browserVersion: BrowserVersion, targetVersion: BrowserVersion) {
    const versionPairs: VersionPair[] = zip(browserVersion, targetVersion);

    for (const [version = 0, target = 0] of versionPairs) {
      if (version !== target) {
        return version > target;
      }
    }
    return true;
  }
}
