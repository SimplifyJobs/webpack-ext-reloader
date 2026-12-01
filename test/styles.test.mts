import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
// The client is published as one file. Its modules are in the directory it is built from.
import { refreshStyles } from '../build/client/styles.js';

const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

/** Stands for a `<link>` of a page, with what `refreshStyles` uses of it. */
class Link {
  dataset: Record<string, string> = {};

  href: string;

  private readonly page: Link[];

  private listeners = new Map<string, () => void>();

  constructor(href: string, page: Link[]) {
    this.href = href;
    this.page = page;
  }

  cloneNode(): Link {
    const clone = new Link(this.href, this.page);
    clone.dataset = { ...this.dataset };
    return clone;
  }

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }

  after(link: Link): void {
    this.page.splice(this.page.indexOf(this) + 1, 0, link);
  }

  remove(): void {
    const index = this.page.indexOf(this);
    if (index >= 0) this.page.splice(index, 1);
  }

  /** What the browser does once it has fetched the style sheet, or failed to. */
  settle(result: 'load' | 'error'): void {
    this.listeners.get(result)?.();
  }
}

describe('loading the style sheets of a page again', () => {
  const scope = globalThis as unknown as { document?: unknown; location?: unknown };
  let page: Link[];
  let failures: number;
  const onFailure = () => {
    failures += 1;
  };

  const add = (href: string) => {
    const link = new Link(href, page);
    page.push(link);
    return link;
  };
  const addresses = () => page.map(({ href }) => href);

  beforeEach(() => {
    page = [];
    failures = 0;
    scope.document = { querySelectorAll: () => [...page] };
    scope.location = { protocol: 'chrome-extension:', host: 'abcdefghijklmnopabcdefghijklmnop' };
  });

  afterEach(() => {
    delete scope.document;
    delete scope.location;
  });

  it('adds a copy of each of them at a new address, next to the one it replaces', () => {
    add(`${ORIGIN}/popup.css`);
    add(`${ORIGIN}/theme.css?dark=1`);

    assert.equal(refreshStyles(onFailure), true);

    assert.equal(page.length, 4);
    assert.equal(page[0]!.href, `${ORIGIN}/popup.css`);
    assert.match(page[1]!.href, /\/popup\.css\?webpack-ext-reloader=[\w.]+$/);
    assert.match(page[3]!.href, /\/theme\.css\?dark=1&webpack-ext-reloader=[\w.]+$/);
  });

  it('keeps the previous one until the new one is loaded, so that the page is never unstyled', () => {
    const original = add(`${ORIGIN}/popup.css`);

    refreshStyles(onFailure);
    assert.ok(page.includes(original));

    page[1]!.settle('load');
    assert.ok(!page.includes(original));
    assert.equal(page.length, 1);
  });

  // The hash of a build is the same before and after a change to a file that is only copied.
  it('uses an address the page has never loaded, every time', () => {
    add(`${ORIGIN}/options.css`);

    refreshStyles(onFailure);
    page[1]!.settle('load');
    const first = addresses();
    refreshStyles(onFailure);
    page[1]!.settle('load');

    assert.equal(page.length, 1);
    assert.notEqual(addresses()[0], first[0]);
  });

  it("leaves the style sheets that are not the extension's alone", () => {
    add('https://fonts.example.com/font.css');

    assert.equal(refreshStyles(onFailure), false, 'which leaves it nothing to load again');
    assert.deepEqual(addresses(), ['https://fonts.example.com/font.css']);
  });

  it('says so when a style sheet is not there anymore', () => {
    add(`${ORIGIN}/lazy.3f2a.css`);

    refreshStyles(onFailure);
    assert.equal(failures, 0);
    page[1]!.settle('error');

    assert.equal(failures, 1);
  });

  it('copes with another change coming in before the first one is loaded', () => {
    const original = add(`${ORIGIN}/popup.css`);

    refreshStyles(onFailure);
    const first = page[1]!;
    refreshStyles(onFailure);
    const second = page[2]!;

    assert.equal(page.length, 3, 'only the latest one is replaced again');
    first.settle('load');
    second.settle('load');

    assert.deepEqual(page, [second]);
    assert.ok(!page.includes(original));
  });
});
