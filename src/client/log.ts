const PREFIX = '[webpack-ext-reloader]';

export const log = {
  debug: (message: string) => console.debug(`${PREFIX} ${message}`),
  info: (message: string) => console.info(`${PREFIX} ${message}`),
  warn: (message: string) => console.warn(`${PREFIX} ${message}`),
  error: (message: string) => console.error(`${PREFIX} ${message}`),
};

export function logBuildErrors(errors: string[]): void {
  log.error(`The build failed, the extension was not reloaded.\n\n${errors.join('\n\n')}`);
}
