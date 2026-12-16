import { setTimeout, clearTimeout } from "./timers.js";
export const START_MS = 20000;
// A foreground lease belongs to one sync run and is always released on exit.
export class TransferSession {
  constructor({ start, stop, update, visible, unanswered: late = () => {}, startMs = START_MS }) {
    Object.assign(this, { start, stop, update, visible, late, startMs });
    this.active = false;
    this.starting = null;
    this.wanted = false;
    this.unanswered = false;
  }
  // A start Android has not answered holds nothing: transfers go on without the lease and the app does not stay awake for it.
  get pending() {
    return !!this.starting && !this.unanswered;
  }
  async begin() {
    if (this.active) return true;
    if (!this.visible()) return false;
    this.wanted = true;
    if (this.unanswered) return false;
    if (!this.starting)
      this.starting = this.start()
        .then(async () => {
          if (!this.wanted) {
            await this.stop();
            return false;
          }
          this.active = true;
          return true;
        })
        .finally(() => {
          this.starting = null;
          this.unanswered = false;
        });
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        this.unanswered = true;
        this.late();
        resolve(false);
      }, this.startMs);
    });
    try {
      return await Promise.race([this.starting, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  async end() {
    this.wanted = false;
    if (this.pending) await this.starting.catch(() => {});
    if (!this.active) return;
    this.active = false;
    await this.stop();
  }
  progress(progress) {
    if (this.active) void this.update(progress).catch(() => {});
  }
}
export const shouldStopSync = (state, leased) =>
  state === "background" && !leased;
