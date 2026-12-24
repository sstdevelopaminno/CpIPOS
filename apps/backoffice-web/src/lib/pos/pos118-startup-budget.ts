// Optional presentation preferences must not keep the cashier covered by the
// full-screen gate. The mandatory fresh entitlement response is never raced.
export function settlePos118OptionalStartup<T>(task: Promise<T>, fallback: T, budgetMs = 1200): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), budgetMs);
    void task.then(value => { clearTimeout(timer); resolve(value); }, () => {
      clearTimeout(timer); resolve(fallback);
    });
  });
}


