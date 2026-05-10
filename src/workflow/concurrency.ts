export type ConcurrencyLimiter = <T>(task: () => Promise<T>) => Promise<T>;

export function createConcurrencyLimiter(maxActive: number): ConcurrencyLimiter {
  if (!Number.isInteger(maxActive) || maxActive <= 0) {
    throw new Error("parallelism.global_max_active_agents must be a positive integer");
  }

  let active = 0;
  const queue: Array<() => void> = [];

  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    if (active >= maxActive) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
      });
    }

    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      queue.shift()?.();
    }
  };
}
