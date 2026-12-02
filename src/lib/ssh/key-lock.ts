const tails = new Map<string, Promise<void>>();

/**
 * In-process serialization for operations that must not race on one SSH key
 * file. Server create/confirm hold the lock across SSH authentication and the
 * DB write; delete acquires the same lock and re-checks usage afterwards, so a
 * server cannot be persisted against a key that is being removed.
 */
export async function withKeyLock<T>(name: string, task: () => Promise<T> | T): Promise<T> {
  const previous = tails.get(name) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  tails.set(name, tail);

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (tails.get(name) === tail) {
      tails.delete(name);
    }
  }
}
