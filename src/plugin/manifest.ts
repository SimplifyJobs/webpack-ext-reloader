import JSON5 from 'json5';

/** The files a manifest declares that only a reload of the whole extension can pick up. */
export interface ManifestFiles {
  /** The service worker or the background scripts. */
  background: string[];
  /** The scripts of the content scripts. */
  content: string[];
  /** The style sheets of the content scripts. */
  contentStyles: string[];
}

interface Manifest {
  background?: {
    service_worker?: unknown;
    scripts?: unknown;
  };
  content_scripts?: unknown;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * Reads the parts of a manifest that tell entries apart. Browsers accept
 * comments in `manifest.json`, hence the lenient parser.
 */
export function parseManifest(text: string): ManifestFiles {
  const manifest = JSON5.parse<Manifest | null>(text);

  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new TypeError('The manifest is not an object.');
  }

  const { background, content_scripts: contentScripts } = manifest;
  const scripts = Array.isArray(contentScripts)
    ? (contentScripts as Array<{ js?: unknown; css?: unknown } | null>)
    : [];

  return {
    background: [
      ...(typeof background?.service_worker === 'string' ? [background.service_worker] : []),
      ...strings(background?.scripts),
    ],
    content: scripts.flatMap((script) => strings(script?.js)),
    contentStyles: scripts.flatMap((script) => strings(script?.css)),
  };
}

const normalise = (file: string) => file.replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');

/**
 * Whether a file of the build is one of the files a manifest refers to.
 *
 * The manifest names files relative to the root of the extension, and
 * webpack relative to its output directory. They are usually the same
 * directory, but the output may also be a directory inside the extension, or
 * the other way around, so one path is allowed to be the end of the other.
 */
export function refersTo(references: string[], file: string): boolean {
  const target = normalise(file);

  return references.some((reference) => {
    const candidate = normalise(reference);

    return candidate === target || candidate.endsWith(`/${target}`) || target.endsWith(`/${candidate}`);
  });
}
