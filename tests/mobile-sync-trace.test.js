import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SyncTrace, TRACE_LINES } from "../apps/mobile/src/sync-trace.js";
import { ReplicaStore } from "../apps/mobile/src/replica-store.js";

async function traceStore(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new ReplicaStore({
    execAsync: async (sql) => db.exec(sql),
    runAsync: async (sql, ...values) => db.prepare(sql).run(...values),
    getFirstAsync: async (sql, ...values) => db.prepare(sql).get(...values),
    getAllAsync: async (sql, ...values) => db.prepare(sql).all(...values),
  });
  await store.init();
  return store;
}

test("the sync trace keeps only its newest lines, in order, and mirrors each one", async (t) => {
  const store = await traceStore(t);
  const printed = [];
  const trace = new SyncTrace({ store, limit: 3, now: () => 0, print: (line) => printed.push(line) });
  for (let n = 0; n < 5; n++) trace.add("cycle", { ended: `${n}` });
  await trace.writing;
  assert.deepEqual((await store.traced()).map((line) => line.ended), ["2", "3", "4"]);
  assert.equal(printed.length, 5);
  assert.deepEqual(JSON.parse(printed[0]), { at: "1970-01-01T00:00:00.000Z", event: "cycle", ended: "0" });
  assert.ok(TRACE_LINES >= 500 && TRACE_LINES <= 5000);
});

test("the sync trace leaves out credentials and long messages, and never breaks the sync that writes it", async (t) => {
  const store = await traceStore(t);
  const trace = new SyncTrace({ store, print: () => { throw new Error("console gone"); } });
  trace.add("folder", { error: Object.assign(new Error(`Bearer abc123 token=xyz ${"m".repeat(5000)}`), { code: "HUB_TIMEOUT" }) });
  await trace.writing;
  const [line] = await store.traced();
  assert.equal(line.code, "HUB_TIMEOUT");
  assert.ok(line.message.length <= 300);
  assert.doesNotMatch(JSON.stringify(line), /abc123|xyz/);
  const broken = new SyncTrace({ store: { trace: async () => { throw new Error("disk full"); } } });
  broken.add("cycle", { ended: "complete" });
  await broken.writing;
});

test("erasing the device clears the sync trace", async (t) => {
  const store = await traceStore(t);
  await store.trace("{}", 10);
  await store.reset();
  assert.deepEqual(await store.traced(), []);
});

test("only a development build mirrors the trace to the console", () => {
  const runtime = fs.readFileSync(new URL("../apps/mobile/src/runtime.js", import.meta.url), "utf8");
  assert.match(runtime, /print: typeof __DEV__ !== "undefined" && __DEV__ \? .*console\.log.* : null/);
});
