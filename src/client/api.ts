/**
 * Access to the WebExtension APIs that works the same in every browser and
 * manifest version, without relying on a polyfill.
 */

type ExtensionApi = typeof chrome;

const scope = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };

/**
 * `browser` returns promises wherever it exists, and rejects callbacks in
 * Firefox. `chrome` accepts callbacks everywhere, but only returns promises
 * in Manifest V3. So each is called in the one style it always supports.
 */
const usesPromises = Boolean(scope.browser?.runtime);

export const api = (usesPromises ? scope.browser : scope.chrome) as ExtensionApi | undefined;

/**
 * Calls a method of an extension API and resolves with its result.
 *
 * It never rejects, and resolves with `undefined` when the call fails or the
 * API is not available in this context. Failures are expected here: a tab
 * without a content script, a background that is not running, a context
 * whose extension has just been reloaded. None of them should surface as an
 * error of the extension being developed.
 */
export function invoke<Result>(
  target: object | undefined,
  method: string,
  ...args: unknown[]
): Promise<Result | undefined> {
  return new Promise((resolve) => {
    const fn = (target as Record<string, unknown> | undefined)?.[method];

    if (typeof fn !== 'function') {
      resolve(undefined);
      return;
    }

    try {
      if (usesPromises) {
        Promise.resolve(fn.apply(target, args) as Result).then(resolve, () => resolve(undefined));
      } else {
        fn.call(target, ...args, (result: Result) => {
          // Reading it is what tells the browser the failure has been handled.
          void api?.runtime?.lastError;
          resolve(result);
        });
      }
    } catch {
      resolve(undefined);
    }
  });
}

export const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
