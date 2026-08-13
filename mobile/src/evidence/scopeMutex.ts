const scopeLocks = new Map<string, Promise<void>>();

export async function withEvidenceScopeMutex<T>(scopeId: string, task: () => Promise<T>): Promise<T> {
  const previous = scopeLocks.get(scopeId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.catch(() => undefined).then(() => current);
  scopeLocks.set(scopeId, queued);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (scopeLocks.get(scopeId) === queued) scopeLocks.delete(scopeId);
  }
}
