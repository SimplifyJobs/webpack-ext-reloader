/**
 * What the injected code needs to know about the build it belongs to. It
 * travels as the query string of the module request, which is how webpack
 * lets a plugin parameterise a module without generating its source.
 */
export interface ClientConfig {
  /** Name of the webpack entry the code was injected in. */
  entry: string;
  /** Port of the reload server. */
  port: number;
  /** Whether tabs running a content script are reloaded along with the extension. */
  reloadPage: boolean;
  /** Whether to keep the service worker alive while it is connected. */
  keepAlive: boolean;
}

const flag = (value: boolean) => (value ? '1' : '0');

export function serializeConfig({ entry, port, reloadPage, keepAlive }: ClientConfig): string {
  return new URLSearchParams({
    entry,
    port: String(port),
    reloadPage: flag(reloadPage),
    keepAlive: flag(keepAlive),
  }).toString();
}

export function parseConfig(query: string): ClientConfig {
  const params = new URLSearchParams(query);

  return {
    entry: params.get('entry') ?? '',
    port: Number(params.get('port')),
    reloadPage: params.get('reloadPage') !== '0',
    keepAlive: params.get('keepAlive') !== '0',
  };
}
