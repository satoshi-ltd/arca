// React Native fires timers from display frames, which Android withholds from an app in the background: sync waits on the native clock.
let clock = null;
let last = 0;
const live = new Set();

export function useNativeClock(native) {
  clock = native;
}

export function setTimeout(run, ms = 0) {
  if (!clock) return globalThis.setTimeout(run, ms);
  const id = ++last;
  live.add(id);
  clock.wait(id, Math.max(0, Number(ms) || 0)).then(
    (elapsed) => {
      if (live.delete(id) && elapsed) run();
    },
    () => live.delete(id),
  );
  return { native: id };
}

export function clearTimeout(timer) {
  if (!timer?.native) return globalThis.clearTimeout(timer);
  if (live.delete(timer.native)) clock.endWait(timer.native);
}

export function setInterval(run, ms) {
  if (!clock) return globalThis.setInterval(run, ms);
  const timer = { native: 0 };
  const next = () => {
    timer.native = setTimeout(() => {
      next();
      run();
    }, ms).native;
  };
  next();
  return timer;
}

export function clearInterval(timer) {
  if (!timer?.native) return globalThis.clearInterval(timer);
  clearTimeout(timer);
}
