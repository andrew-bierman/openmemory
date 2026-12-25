const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Set by the first signal while a run is watching. */
export const interrupt = { requested: false };

/**
 * Lets a run finish the requests in flight and record them before it exits. The
 * listener goes away after the first signal, so a second one ends the process.
 */
export function watchSignals(): () => void {
  interrupt.requested = false;
  const stop = () => {
    for (const signal of SIGNALS) process.off(signal, onSignal);
  };
  const onSignal = () => {
    interrupt.requested = true;
    stop();
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);
  return () => {
    stop();
    interrupt.requested = false;
  };
}
