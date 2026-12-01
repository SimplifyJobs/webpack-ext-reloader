import { log } from './log';

/** The part of webpack's Hot Module Replacement API that is used here. */
export interface HotApi {
  status(): string;
  check(autoApply: boolean): Promise<unknown[] | null>;
}

export interface HotUpdater {
  /** Brings the page up to a build, without reloading it if that can be avoided. */
  update(hash: string): void;
}

/**
 * Applies the updates webpack prepares when Hot Module Replacement is on,
 * the way its own development server does, and falls back to reloading the
 * page whenever an update cannot be applied: when no module accepts it, or
 * when the page is too far behind for webpack to have an update for it.
 */
export function createHotUpdater(hot: HotApi, currentHash: () => string, reload: () => void): HotUpdater {
  let latest = currentHash();

  const upToDate = () => currentHash() === latest;

  function check(): void {
    // An update is already on its way. It looks at the latest build again when it is done.
    if (hot.status() !== 'idle') {
      return;
    }

    hot.check(true).then(
      (updated) => {
        if (!updated) {
          log.info('No update for this page, reloading it');
          reload();
          return;
        }

        // Other builds may have finished in the meantime.
        if (!upToDate()) {
          check();
          return;
        }

        // An update without any module only brings the runtime in step with the build.
        if (updated.length > 0) {
          log.info(`Updated ${updated.length} module${updated.length === 1 ? '' : 's'} without reloading`);
        }
      },
      (error: unknown) => {
        // The runtime only takes another update once it is back to idle. It
        // is not after giving up on one that nothing accepts, nor after
        // failing to fetch one, and then only a reload gets the page going.
        if (hot.status() === 'idle') {
          log.warn(`The update failed: ${error instanceof Error ? error.message : String(error)}`);
        } else {
          log.info('The update cannot be applied in place, reloading the page');
          reload();
        }
      },
    );
  }

  return {
    update(hash) {
      latest = hash;

      if (!upToDate()) {
        check();
      }
    },
  };
}
