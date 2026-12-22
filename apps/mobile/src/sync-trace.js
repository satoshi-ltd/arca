import { safeDetails } from "../../desktop/src/notice-contract.js";
export const TRACE_LINES = 2000;
const MESSAGE = 300;
const short = (value, length) => safeDetails(String(value)).slice(0, length);

export const failure = (error) =>
  error == null
    ? {}
    : {
        code: short(error.code ?? error.status ?? error.name ?? "Error", 60),
        message: short(error.message ?? error, MESSAGE),
      };

export class SyncTrace {
  constructor({ store, print = null, now = Date.now, limit = TRACE_LINES }) {
    Object.assign(this, { store, print, now, limit });
    this.writing = Promise.resolve();
  }
  add(event, { error, ...detail } = {}) {
    const line = JSON.stringify({
      at: new Date(this.now()).toISOString(),
      event,
      ...detail,
      ...failure(error),
    });
    try {
      this.print?.(line);
    } catch {}
    this.writing = this.writing
      .then(() => this.store.trace?.(line, this.limit))
      .catch(() => {});
  }
}
