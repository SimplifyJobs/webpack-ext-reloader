import { api } from './api';
import { log } from './log';

interface Manifest {
  manifest_version?: number;
  content_security_policy?: string | { extension_pages?: string };
}

/** Only Firefox has this method, which is how it is told apart. */
export function isFirefox(): boolean {
  return typeof (api?.runtime as { getBrowserInfo?: unknown } | undefined)?.getBrowserInfo === 'function';
}

/**
 * Firefox gives Manifest V3 extensions a default content security policy
 * that contains `upgrade-insecure-requests`. It turns the connection to the
 * reload server into a secure one, which nothing answers, and there is no
 * way around it from here. All that can be done is to say so, as the only
 * other symptom is that nothing reloads.
 */
export function warnAboutUpgradedConnections(): void {
  if (!api || !isFirefox()) {
    return;
  }

  const { manifest_version: version, content_security_policy: policy } = api.runtime.getManifest() as Manifest;
  const pages = typeof policy === 'object' ? policy.extension_pages : undefined;

  if (version === 3 && (pages === undefined || pages.includes('upgrade-insecure-requests'))) {
    log.warn(
      'Firefox will not let this extension reach the reload server: the content security policy of a Manifest V3 ' +
        'extension upgrades insecure requests unless it says otherwise. To have the extension reloaded in Firefox, ' +
        'give the manifest of your development build a policy of its own, such as ' +
        '"content_security_policy": { "extension_pages": "script-src \'self\'" }.',
    );
  }
}
