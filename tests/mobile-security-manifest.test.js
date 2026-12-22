import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Android opts out of cloud backup and requests no overlay permission", () => {
  const config = JSON.parse(fs.readFileSync(new URL("../apps/mobile/app.json", import.meta.url), "utf8")).expo;
  assert.equal(config.android.allowBackup, false);
  assert.ok(config.android.blockedPermissions.includes("android.permission.SYSTEM_ALERT_WINDOW"));
});

test("an Android device transfer or cloud backup takes nothing of the app", () => {
  const read = (file) => fs.readFileSync(new URL(`../apps/mobile/${file}`, import.meta.url), "utf8");
  const main = "modules/arca-network/android/src/main/";
  assert.match(read(`${main}AndroidManifest.xml`), /<application android:dataExtractionRules="@xml\/arca_data_extraction_rules">/);
  const rules = read(`${main}res/xml/arca_data_extraction_rules.xml`);
  assert.doesNotMatch(rules, /<include/);
  for (const section of ["cloud-backup", "device-transfer"]) {
    const [, body] = rules.match(new RegExp(`<${section}>([\\s\\S]*?)</${section}>`));
    assert.deepEqual(
      [...body.matchAll(/<exclude domain="(\w+)" path="\." \/>/g)].map((match) => match[1]).sort(),
      ["database", "device_database", "device_file", "device_root", "device_sharedpref", "external", "file", "root", "sharedpref"],
      section,
    );
  }
  const { plugins } = JSON.parse(read("app.json")).expo;
  const store = plugins.find((plugin) => [plugin].flat()[0] === "expo-secure-store");
  assert.equal(store[1]?.configureAndroidBackup, false, "the plugin's own rules would override the module's");
});
