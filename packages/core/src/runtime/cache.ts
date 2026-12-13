let lifetime = {};

/** A host can reopen in the same JavaScript runtime, even with the same Platform object. */
export function backendCache<A extends object>(create: () => A) {
  const values = new WeakMap<object, A>();
  return () => {
    let value = values.get(lifetime);
    if (!value) {
      value = create();
      values.set(lifetime, value);
    }
    return value;
  };
}

/** Capture before awaiting host work that cannot be interrupted. */
export function captureBackend() {
  const started = lifetime;
  return () => lifetime === started;
}

export function forgetBackendCaches() {
  lifetime = {};
}
