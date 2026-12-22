import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/${file}`, import.meta.url), "utf8");
const source = read("src/persistence.js").replace(/^import .*;\r?$/gm, "").replaceAll("export const", "const");

function phone(items = {}) {
  const keychain = new Map(Object.entries(items));
  const access = new Map();
  let refuse = false;
  const SecureStore = {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "after-first-unlock",
    getItemAsync: async (key) => keychain.get(key) ?? null,
    setItemAsync: async (key, value, options) => {
      if (refuse) throw new Error("keychain refused");
      if (!keychain.has(key)) access.set(key, options.keychainAccessible);
      keychain.set(key, value);
    },
    deleteItemAsync: async (key) => {
      keychain.delete(key);
      access.delete(key);
    },
  };
  let secrets;
  vm.runInNewContext(source, {
    SecureStore,
    SQLite: { openDatabaseAsync: async () => ({}) },
    resolvePrivateURL: null,
    nativeFetch: null,
    createClient: (options) => (({ secrets } = options), {}),
  });
  return { keychain, access, secrets, refuse: (value) => (refuse = value) };
}
const hub = { hubId: "hub-a", token: "secret" };

test("a new credential can be read by a background sync after the first unlock", async () => {
  const f = phone();
  await f.secrets.write(hub);
  assert.deepEqual([...f.access.values()], ["after-first-unlock"]);
  assert.equal(JSON.stringify(await f.secrets.read()), JSON.stringify(hub));
});

test("a credential saved for an unlocked phone moves once to the new accessibility", async () => {
  const f = phone({ "arca.hub": JSON.stringify(hub) });
  assert.equal(JSON.stringify(await f.secrets.read()), JSON.stringify(hub));
  assert.equal(f.keychain.has("arca.hub"), false);
  assert.deepEqual([...f.access.values()], ["after-first-unlock"]);
  assert.equal(JSON.stringify(await f.secrets.read()), JSON.stringify(hub));
});

test("a refused move keeps the pairing and is tried again, and unpairing clears both copies", async () => {
  const f = phone({ "arca.hub": JSON.stringify(hub) });
  f.refuse(true);
  assert.equal(JSON.stringify(await f.secrets.read()), JSON.stringify(hub));
  assert.ok(f.keychain.has("arca.hub"));
  f.refuse(false);
  await f.secrets.read();
  f.keychain.set("arca.hub", "left behind");
  await f.secrets.clear();
  assert.equal(f.keychain.size, 0);
});

test("a new pairing leaves no copy of the credential an interrupted move left behind", async () => {
  const f = phone({ "arca.hub": JSON.stringify(hub), "arca.hub.background": JSON.stringify(hub) });
  await f.secrets.write({ hubId: "hub-b", token: "other" });
  assert.deepEqual([...f.keychain.keys()], ["arca.hub.background"]);
});

test("iOS allows plain HTTP only to local names and the private ranges Arca verifies", () => {
  const { NSAppTransportSecurity: ats } = JSON.parse(read("app.json")).expo.ios.infoPlist;
  assert.equal("NSAllowsArbitraryLoads" in ats, false);
  assert.equal(ats.NSAllowsLocalNetworking, true);
  assert.deepEqual(Object.keys(ats.NSExceptionDomains).sort(), ["10.0.0.0/8", "100.64.0.0/10", "172.16.0.0/12", "192.168.0.0/16"]);
  for (const rule of Object.values(ats.NSExceptionDomains)) assert.deepEqual(rule, { NSExceptionAllowsInsecureHTTPLoads: true });
});
