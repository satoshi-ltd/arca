import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { browsePage } from "../packages/daemon/pages.js";
test("browse groups directories, ignores a search parameter and paginates without including deleted files", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE files(volume TEXT, path TEXT, size INTEGER, rev INTEGER, deleted INTEGER, directory INTEGER DEFAULT 0, hash TEXT, created TEXT)",
    );
    db.exec("CREATE TABLE revisions(rev INTEGER PRIMARY KEY, volume TEXT, path TEXT, created TEXT)");
    db.exec("INSERT INTO revisions VALUES(1,'v','root.txt','2026-03-04T10:00:00.000Z')");
    const put = db.prepare(
      "INSERT INTO files(volume,path,size,rev,deleted) VALUES(?,?,?,?,?)",
    );
    for (const [path, size, deleted] of [
      ["notes/a.md", 10, 0],
      ["notes/deep/b.md", 20, 0],
      ["notes/removed.md", 30, 1],
      ["notes.md", 1, 0],
      ["notes b/y.md", 1, 0],
      ["notes0/x.md", 1, 0],
      ["notesZ/z.md", 1, 0],
      ["root.txt", 5, 0],
      ["📁/hello.txt", 4, 0],
    ])
      put.run("v", path, size, 1, deleted);
    put.run("other", "leak.txt", 100, 1, 0);
    db.exec("UPDATE files SET hash='content-hash' WHERE path='root.txt'");
    const browse = (values = {}) =>
      browsePage({ db, fileSource: () => "files" }, "v", new URLSearchParams(values));
    const first = browse({ limit: "1" });
    assert.equal(first.entries[0].name, "notes");
    assert.equal(first.entries[0].files, 2);
    assert.equal(first.entries[0].size, 30);
    assert.ok(first.next);
    assert.equal(first.entries[0].hash, undefined);
    assert.equal(first.entries[0].created, undefined, "a folder row carries no time");
    assert.equal(browse().entries.find((r) => r.name === "root.txt").created, "2026-03-04T10:00:00.000Z");
    assert.equal(browse({ prefix: "notes" }).entries.find((r) => r.name === "a.md").created, undefined, "a revision of another file never lends its time");
    db.exec("UPDATE files SET hash='a-hash', rev=7, created='2026-03-05T10:00:00.000Z' WHERE path='notes/a.md'");
    const synced = () => browse({ prefix: "notes" }).entries.find((r) => r.name === "a.md").created;
    assert.equal(synced(), "2026-03-05T10:00:00.000Z", "a replica, which keeps no revisions, reads the date the hub sent");
    db.exec("CREATE VIEW here AS SELECT volume,path,size,rev,deleted,directory,CASE path WHEN 'notes/a.md' THEN 'edited' ELSE hash END AS hash FROM files");
    assert.equal(
      browsePage({ db, fileSource: () => "here" }, "v", new URLSearchParams({ prefix: "notes" })).entries.find((r) => r.name === "a.md").created,
      undefined,
      "a file changed here and not accepted yet never shows the date of the version it replaces",
    );
    assert.equal(browse().entries.find((r) => r.name === "root.txt").hash, "content-hash");
    assert.equal(
      browse({ limit: "1", after: first.next }).entries[0].name,
      "notes b",
    );
    assert.deepEqual(
      browse({ prefix: "notes" }).entries.map((r) => r.name),
      ["deep", "a.md"],
    );
    assert.equal(browse({ prefix: "📁" }).entries[0].name, "hello.txt");
    assert.deepEqual(
      browse({ prefix: "notes", search: "B.MD" }).entries.map((r) => r.path),
      ["notes/deep", "notes/a.md"],
      "the folder browser has no search of its own; the global search finds files",
    );
    assert.deepEqual(browse({ prefix: "../" }).entries, []);
    assert.ok(!browse({ prefix: "notes" }).entries.some((r) => r.name === "removed.md"));
    assert.throws(() => browse({ limit: "100000" }));
  } finally {
    db.close();
  }
});
