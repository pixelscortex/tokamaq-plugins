const pending = new Map<string, Promise<unknown>>();

/** Runs operations with one key after each other. */
export async function serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const turn = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  pending.set(key, turn);
  try {
    return await turn;
  } finally {
    if (pending.get(key) === turn) pending.delete(key);
  }
}
