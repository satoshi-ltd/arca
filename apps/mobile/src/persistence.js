import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { resolvePrivateURL, nativeFetch } from "./private-network";
import { createClient } from "./client";

const KEY = "arca.hub.background";
const LOCKED_KEY = "arca.hub";
const saveSecret = (value) =>
  SecureStore.setItemAsync(KEY, value, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
const database = SQLite.openDatabaseAsync("arca.sqlite");
async function db() {
  const value = await database;
  await value.execAsync(
    "CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  return value;
}
export const positionCache = {
  async read() {
    const row = await (
      await db()
    ).getFirstAsync("SELECT value FROM cache WHERE key = ?", "audio-positions");
    return row ? JSON.parse(row.value) : null;
  },
  async write(value) {
    await (await db()).runAsync(
      "INSERT OR REPLACE INTO cache VALUES (?, ?)",
      "audio-positions",
      JSON.stringify(value),
    );
  },
};
export const client = createClient({
  resolvePrivateURL,
  fetcher: nativeFetch,
  fileTransfers: true,
  secrets: {
    async read() {
      const value = await SecureStore.getItemAsync(KEY);
      if (value) return JSON.parse(value);
      // The keychain keeps an item's accessibility when it is updated, so the credential moves to a new key once.
      const locked = await SecureStore.getItemAsync(LOCKED_KEY);
      if (!locked) return null;
      try {
        await saveSecret(locked);
        await SecureStore.deleteItemAsync(LOCKED_KEY);
      } catch {}
      return JSON.parse(locked);
    },
    async write(value) {
      await saveSecret(JSON.stringify(value));
      await SecureStore.deleteItemAsync(LOCKED_KEY).catch(() => {});
    },
    async clear() {
      await SecureStore.deleteItemAsync(LOCKED_KEY);
      await SecureStore.deleteItemAsync(KEY);
    },
  },
  cache: {
    async read() {
      const row = await (
        await db()
      ).getFirstAsync("SELECT value FROM cache WHERE key = ?", "catalog");
      return row ? JSON.parse(row.value) : null;
    },
    async write(value) {
      const database = await db();
      if (value === null) {
        await database.execAsync(
          "PRAGMA secure_delete=ON; DELETE FROM cache; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)",
        );
        return;
      }
      await database.runAsync(
        "INSERT OR REPLACE INTO cache VALUES (?, ?)",
        "catalog",
        JSON.stringify(value),
      );
    },
  },
});
