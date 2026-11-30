export interface IBrowserInfo {
  /** Display name of the browser, used only for logging. */
  name: string;
  /** Whether the browser is built on Chromium and so subject to its extension reload throttling. */
  isChromium: boolean;
  version: BrowserVersion;
}

const CHROMIUM = /\b(?:Chrome|Chromium)\/(\d+)(?:\.(\d+))?(?:\.(\d+))?/;
const FIREFOX = /\bFirefox\/(\d+)(?:\.(\d+))?(?:\.(\d+))?/;

// Chromium based browsers append their own token next to the `Chrome/` one.
const CHROMIUM_BRANDS: Array<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\bVivaldi\//, 'Vivaldi'],
  [/\bChromium\//, 'Chromium'],
];

const toVersion = ([, major, minor, patch]: RegExpMatchArray): BrowserVersion => [
  parseInt(major, 10) || 0,
  parseInt(minor, 10) || 0,
  parseInt(patch, 10) || 0,
];

/**
 * Extracts the little the reload server needs to know about the connected
 * browser out of its `User-Agent` header.
 */
export function parseBrowser(userAgent: string = ''): IBrowserInfo {
  const chromium = userAgent.match(CHROMIUM);
  if (chromium) {
    const brand = CHROMIUM_BRANDS.find(([pattern]) => pattern.test(userAgent));
    return { name: brand ? brand[1] : 'Chrome', isChromium: true, version: toVersion(chromium) };
  }

  const firefox = userAgent.match(FIREFOX);
  if (firefox) {
    return { name: 'Firefox', isChromium: false, version: toVersion(firefox) };
  }

  return { name: 'Other', isChromium: false, version: [0, 0, 0] };
}
