import { assert } from 'chai';
import { parseBrowser } from '../src/utils/browser';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const OLD_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/72.0.3626.121 Safari/537.36';
const EDGE = `${CHROME} Edg/131.0.2903.86`;
const OPERA = `${CHROME} OPR/115.0.0.0`;
const VIVALDI = `${CHROME} Vivaldi/7.0.3495.27`;
const CHROMIUM =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Ubuntu Chromium/131.0.6778.85 Chrome/131.0.6778.85 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

describe('parseBrowser', () => {
  it('Should detect Chrome and its version', () => {
    assert.deepEqual(parseBrowser(CHROME), { name: 'Chrome', isChromium: true, version: [131, 0, 0] });
    assert.deepEqual(parseBrowser(OLD_CHROME).version, [72, 0, 3626]);
  });

  it('Should treat Chromium based browsers as Chromium, keeping the Chromium version', () => {
    assert.deepEqual(parseBrowser(EDGE), { name: 'Edge', isChromium: true, version: [131, 0, 0] });
    assert.deepEqual(parseBrowser(OPERA), { name: 'Opera', isChromium: true, version: [131, 0, 0] });
    assert.deepEqual(parseBrowser(VIVALDI), { name: 'Vivaldi', isChromium: true, version: [131, 0, 0] });
    assert.deepEqual(parseBrowser(CHROMIUM), { name: 'Chromium', isChromium: true, version: [131, 0, 6778] });
  });

  it('Should detect Firefox', () => {
    assert.deepEqual(parseBrowser(FIREFOX), { name: 'Firefox', isChromium: false, version: [133, 0, 0] });
  });

  it('Should fall back to an unknown browser when the header is missing or unrecognised', () => {
    const unknown = { name: 'Other', isChromium: false, version: [0, 0, 0] };

    assert.deepEqual(parseBrowser(undefined), unknown);
    assert.deepEqual(parseBrowser('curl/8.7.1'), unknown);
  });
});
