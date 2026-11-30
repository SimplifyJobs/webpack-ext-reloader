import { install } from 'source-map-support';
import { DEBUG, ERROR } from './constants/log.constants';
import ExtensionReloaderImpl from './ExtensionReloader';
import { setLogLevel } from './utils/logger';

install();
setLogLevel(process.env.NODE_ENV === 'production' ? ERROR : DEBUG);

// The class is the module itself, and it is also reachable as a named and as
// a default export, so that every import style ends up with the same value.
export = Object.assign(ExtensionReloaderImpl, {
  ExtensionReloader: ExtensionReloaderImpl,
  default: ExtensionReloaderImpl,
});
