// Keeps big jobs from running all at once. The free server has 512 MB of memory,
// and reading a slip needs about eight times the size of its file.

/**
 * @param {number} capacity - how much may be in progress at the same time
 * @returns {<T>(weight: number, job: () => Promise<T>) => Promise<T>} runs a job as
 *   soon as there is room for it, in order; one that is too big for that runs alone.
 *   A job must not wait for another turn: with little room left, neither would end.
 */
export function createLimiter(capacity) {
  let busy = 0;
  const queue = [];
  const startNext = () => {
    while (queue.length && (busy === 0 || busy + queue[0].weight <= capacity)) {
      const { weight, start } = queue.shift();
      busy += weight;
      start();
    }
  };
  return async (weight, job) => {
    await new Promise(start => { queue.push({ weight, start }); startNext(); });
    try {
      return await job();
    } finally {
      busy -= weight;
      startNext();
    }
  };
}

export const MB = 1024 * 1024;

/** Shared by everything that keeps whole files or long lists in memory. */
export const takeTurns = createLimiter(16 * MB);
