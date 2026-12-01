const MARKER = 'webpack-ext-reloader';

let refreshes = 0;

/** Whether a file belongs to the extension. Compared part by part: not every environment gives extension addresses an origin. */
const isOwn = (url: URL) => url.protocol === location.protocol && url.host === location.host;

/**
 * Makes the page load its style sheets again, which applies a change to
 * them without reloading the page, and so without losing its state.
 *
 * Returns whether there was anything to load again: if not, the styles of
 * the page come from somewhere this cannot reach. `onFailure` is called when
 * one of them turns out not to be there anymore, having been renamed or
 * removed: the page then needs more than this to catch up.
 */
export function refreshStyles(onFailure: () => void): boolean {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')].filter(
    // Style sheets from elsewhere are not part of the build, and the ones already being replaced are on their way out.
    (link) => isOwn(new URL(link.href)) && !link.dataset.replaced,
  );

  for (const link of links) {
    const url = new URL(link.href);
    // The browser only fetches a style sheet again if its address changes.
    // It has to differ every time: the hash of the build would not do, as
    // it stays the same when the only change is to a file copied as it is.
    refreshes += 1;
    url.searchParams.set(MARKER, `${Date.now().toString(36)}.${refreshes}`);

    const replacement = link.cloneNode() as HTMLLinkElement;
    replacement.href = url.href;
    link.dataset.replaced = 'true';

    // Kept until the new one is loaded, so that the page is never unstyled.
    replacement.addEventListener('load', () => link.remove(), { once: true });
    replacement.addEventListener('error', onFailure, { once: true });
    link.after(replacement);
  }

  return links.length > 0;
}
