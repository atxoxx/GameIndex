/**
 * Give the browser a real task boundary so layout, paint and input can run.
 *
 * A microtask (`Promise.resolve()`) is not enough: the work would still finish
 * in the same task, which is exactly what turns a long fan-out into a frozen
 * window. `setTimeout(0)` hands control back to the event loop between slices;
 * the small timer cost is irrelevant next to the crypto/IO being sliced.
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
