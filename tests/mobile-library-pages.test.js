import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { offsetPage } from "../apps/mobile/src/library-pages.js";

// Android's library as expo-media-library reads it: `after` is a position and the end cursor the position reached.
function library(count) {
  const assets = Array.from({ length: count }, (_, index) => ({ id: `photo-${index}` }));
  const queries = [];
  return {
    assets,
    queries,
    query: async (after, first) => {
      queries.push([after, first]);
      const from = Number(after) || 0;
      return {
        assets: assets.slice(from, from + first),
        hasNextPage: from + first < assets.length,
        endCursor: String(Math.min(from + first, assets.length)),
        totalCount: assets.length,
      };
    },
  };
}
async function scan(lib, between = () => {}) {
  const seen = [];
  let after = null;
  for (let page = 0; ; page++) {
    const result = await offsetPage(lib.query, after);
    seen.push(...result.assets.map((asset) => asset.id));
    if (!result.hasNextPage) return seen;
    assert.notEqual(result.endCursor, after, "every page moves the cursor");
    after = result.endCursor;
    between(page);
  }
}

test("an Android library scan pages a library that does not change exactly once", async () => {
  const lib = library(350);
  assert.deepEqual(await scan(lib), lib.assets.map((asset) => asset.id));
  assert.deepEqual(lib.queries[0], [null, 100], "the first page is a plain page");
  assert.deepEqual(lib.queries[1], [null, 200], "the second reads back over the first");
  assert.deepEqual(lib.queries[2], ["100", 200]);
});

test("a photo deleted between two pages of an Android scan skips none of the rest", async () => {
  const lib = library(350);
  const all = lib.assets.map((asset) => asset.id);
  const seen = await scan(lib, (page) => {
    if (page === 0) lib.assets.splice(40, 1);
    if (page === 1) lib.assets.splice(0, 30);
  });
  const remaining = new Set(lib.assets.map((asset) => asset.id));
  assert.deepEqual([...remaining].filter((id) => !seen.includes(id)), [], "every photo still in the library was visited");
  assert.equal(new Set(seen).size, seen.length, "and none was read twice");
  assert.ok(all.length > remaining.size);
});

test("photos taken between two pages of an Android scan return none of the earlier ones twice", async () => {
  const lib = library(350);
  const before = lib.assets.map((asset) => asset.id);
  const seen = await scan(lib, (page) => {
    if (page === 0) lib.assets.unshift({ id: "new-1" }, { id: "new-2" });
    if (page === 1) lib.assets.unshift(...Array.from({ length: 100 }, (_, index) => ({ id: `burst-${index}` })));
  });
  assert.deepEqual(seen, before, "the photos already in the library keep their one visit; new ones wait for the next scan");
});

test("an Android scan whose last photo was deleted reads its overlap again rather than skip", async () => {
  const lib = library(250);
  const seen = await scan(lib, (page) => {
    if (page === 0) lib.assets.splice(99, 1);
  });
  for (const asset of lib.assets) assert.ok(seen.includes(asset.id), `${asset.id} was visited`);
});

test("a position saved by an earlier scan continues from that position", async () => {
  const lib = library(250);
  const page = await offsetPage(lib.query, "100");
  assert.deepEqual(lib.queries, [["100", 100]]);
  assert.equal(page.assets[0].id, "photo-100");
  assert.equal(page.endCursor, "200:photo-199");
});

test("only Android pages its library through the overlap; iOS keeps the asset cursor", async () => {
  const source = await readFile(new URL("../apps/mobile/src/media-library.js", import.meta.url), "utf8");
  assert.match(source, /return Platform\.OS === "android" \? offsetPage\(query, source\.after\) : query\(source\.after, PAGE\);/);
});
