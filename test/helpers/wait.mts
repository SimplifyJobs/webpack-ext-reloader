/** Fails a test that waits for something that never happens, instead of letting it hang. */
export function withTimeout<Value>(promise: Promise<Value>, what: string, milliseconds = 10_000): Promise<Value> {
  let timer: NodeJS.Timeout;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), milliseconds);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** Polls until a condition holds. */
export async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  milliseconds = 10_000,
): Promise<void> {
  const deadline = Date.now() + milliseconds;

  // The condition is on the clock as well: one that never settles would wait forever otherwise.
  while (!(await withTimeout(Promise.resolve(condition()), what, Math.max(deadline - Date.now(), 1)))) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await sleep(10);
  }
}
