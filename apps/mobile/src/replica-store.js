import { parseGallery } from "./validation.js";

const DOWNLOAD_TABLES = { video: "video_downloads", audio: "audio_downloads" };
// Only these tables feed folders(); every execAsync counts too, because a ROLLBACK undoes rows a reader may have cached.
export const TOTALS_WRITE = /\b(?:INTO|UPDATE|FROM)\s+(?:files|folders|gallery_sources)\b/i;

export class ReplicaStore {
  constructor(db) {
    this.writes = 0;
    this.pathDeletes = 0;
    const store = this;
    this.db = new Proxy(db, {
      get(target, key) {
        const value = target[key];
        if (key !== "runAsync" && key !== "execAsync")
          return typeof value === "function" ? value.bind(target) : value;
        return async (...args) => {
          const totals = key === "execAsync" || TOTALS_WRITE.test(String(args[0]));
          if (totals) store.writes++;
          if (/\bDELETE\s+FROM\s+files\b/i.test(String(args[0]))) store.pathDeletes++;
          try {
            return await value.apply(target, args);
          } finally {
            if (totals) store.writes++;
          }
        };
      },
    });
  }
  async init() {
    await this.db.execAsync(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS view_cache(scope TEXT,route TEXT,updated INTEGER,row TEXT,PRIMARY KEY(scope,route));
      CREATE TABLE IF NOT EXISTS gallery_sources (scope TEXT, volume TEXT, config TEXT NOT NULL, PRIMARY KEY(scope,volume));
      CREATE TABLE IF NOT EXISTS gallery_assets (scope TEXT, volume TEXT, asset TEXT, state TEXT NOT NULL, retryAt INTEGER DEFAULT 0, row TEXT NOT NULL, PRIMARY KEY(scope,volume,asset));
      CREATE INDEX IF NOT EXISTS gallery_work ON gallery_assets(scope,volume,state,retryAt);
      CREATE TABLE IF NOT EXISTS gallery_corrupt (scope TEXT, volume TEXT, asset TEXT, state TEXT, retryAt INTEGER, row TEXT, at INTEGER, PRIMARY KEY(scope,volume,asset));
      CREATE TABLE IF NOT EXISTS scan_cache (uri TEXT PRIMARY KEY, row TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS scan_due ON scan_cache(json_extract(row,'$.volume'), json_extract(row,'$.due'));
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS folders (scope TEXT, id TEXT, name TEXT, selected INTEGER DEFAULT 1, cursor INTEGER DEFAULT 0, initialized INTEGER DEFAULT 0, completed TEXT, issue TEXT, PRIMARY KEY(scope,id));
      CREATE TABLE IF NOT EXISTS files (scope TEXT, volume TEXT, path TEXT, row TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS pending (scope TEXT, volume TEXT, path TEXT, op TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS applying (scope TEXT, volume TEXT, path TEXT, row TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS music_libraries (scope TEXT, volume TEXT, version TEXT NOT NULL, indexing INTEGER NOT NULL DEFAULT 0, value TEXT NOT NULL, PRIMARY KEY(scope,volume));
      CREATE TABLE IF NOT EXISTS video_libraries (scope TEXT, volume TEXT, version TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope,volume));
      CREATE TABLE IF NOT EXISTS video_downloads (scope TEXT, volume TEXT, path TEXT, row TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS audio_downloads (scope TEXT, volume TEXT, path TEXT, row TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS video_positions (scope TEXT, volume TEXT, path TEXT, at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,volume,path));
      CREATE TABLE IF NOT EXISTS sync_trace (seq INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL);
`);
  }
  async trace(line, limit) {
    await this.db.runAsync("INSERT INTO sync_trace(line) VALUES (?)", line);
    await this.db.runAsync(
      "DELETE FROM sync_trace WHERE seq <= (SELECT MAX(seq) FROM sync_trace) - ?",
      limit,
    );
  }
  async traced() {
    return (
      await this.db.getAllAsync("SELECT line FROM sync_trace ORDER BY seq")
    ).map((row) => JSON.parse(row.line));
  }
  async reset() {
    await this.db.execAsync("PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    try {
      for (const table of [
        "sync_trace",
        "view_cache",
        "scan_cache",
        "music_libraries",
        "video_libraries",
        "video_downloads",
        "audio_downloads",
        "video_positions",
        "gallery_assets",
        "gallery_corrupt",
        "gallery_sources",
        "files",
        "pending",
        "applying",
        "folders",
        "settings",
      ])
        await this.db.execAsync(
          table === "settings"
            ? "DELETE FROM settings WHERE key != 'destroyPending'"
            : `DELETE FROM ${table}`,
        );
      await this.db.execAsync("COMMIT");
    } catch (error) {
      await this.db.execAsync("ROLLBACK");
      throw error;
    }
    await this.db.execAsync("VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
    // A process exit during compaction must retain the retry marker.
    await this.db.execAsync(
      "DELETE FROM settings WHERE key='destroyPending'; PRAGMA wal_checkpoint(TRUNCATE)",
    );
  }
  async quarantineGallery(scope) {
    const corrupt = `scope=? AND CASE WHEN json_valid(row) THEN (CASE WHEN json_type(row)='object' THEN (CASE WHEN json_type(row,'$.resources') IS NULL OR (json_type(row,'$.resources')='array' AND NOT EXISTS(SELECT 1 FROM json_each(row,'$.resources') WHERE type!='object')) THEN 1 ELSE 0 END) ELSE 0 END) ELSE 0 END=0`;
    await this.db.runAsync(
      `INSERT OR IGNORE INTO gallery_corrupt(scope,volume,asset,state,retryAt,row,at) SELECT scope,volume,asset,state,retryAt,row,? FROM gallery_assets WHERE ${corrupt}`,
      Date.now(),
      scope,
    );
    await this.db.runAsync(
      `DELETE FROM gallery_assets WHERE ${corrupt}`,
      scope,
    );
  }
  async quarantineGalleryRow(scope, volume, asset) {
    await this.db.runAsync(
      "INSERT OR IGNORE INTO gallery_corrupt(scope,volume,asset,state,retryAt,row,at) SELECT scope,volume,asset,state,retryAt,row,? FROM gallery_assets WHERE scope=? AND volume=? AND asset=?",
      Date.now(),
      scope,
      volume,
      asset,
    );
    await this.db.runAsync(
      "DELETE FROM gallery_assets WHERE scope=? AND volume=? AND asset=?",
      scope,
      volume,
      asset,
    );
  }
  async corruptPicks(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT asset,row FROM gallery_corrupt WHERE scope=? AND volume=? AND asset GLOB 'picked-*'",
        scope,
        volume,
      )
    ).map((row) => ({ id: row.asset, row: row.row }));
  }
  async forgetCorruptPick(scope, volume, asset) {
    await this.db.runAsync(
      "DELETE FROM gallery_corrupt WHERE scope=? AND volume=? AND asset=?",
      scope,
      volume,
      asset,
    );
  }
  async clearInterrupted(scope) {
    await this.quarantineGallery(scope);
    await this.db.runAsync(
      "UPDATE folders SET issue=NULL WHERE scope=? AND issue IN ('Request cancelled','Sync paused')",
      scope,
    );
    const rows = await this.db.getAllAsync(
      "SELECT volume,row FROM gallery_assets WHERE scope=? AND state='failed' AND json_extract(row,'$.issue') IN ('Request cancelled','Sync paused')",
      scope,
    );
    for (const item of rows)
      await this.putGalleryAsset(scope, item.volume, {
        ...JSON.parse(item.row),
        state: "pending",
        retryAt: 0,
        failures: 0,
        issue: null,
      });
  }
  async cachedHash(uri) {
    const row = await this.db.getFirstAsync(
      "SELECT row FROM scan_cache WHERE uri=?",
      uri,
    );
    return row ? JSON.parse(row.row) : null;
  }
  async folderMarks(scope) {
    return new Map(
      (
        await this.db.getAllAsync(
          "SELECT volume, COUNT(*) AS n, MAX(CAST(json_extract(row,'$.rev') AS INTEGER)) AS top, SUM(CAST(json_extract(row,'$.rev') AS INTEGER)) AS total FROM files WHERE scope=? GROUP BY volume",
          scope,
        )
      ).map((row) => [row.volume, `${row.n}:${row.top}:${row.total}`]),
    );
  }
  async cachedHashes(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT uri,row FROM scan_cache WHERE json_extract(row,'$.scope')=? AND json_extract(row,'$.volume')=?",
        scope,
        volume,
      )
    ).map((row) => [row.uri, JSON.parse(row.row)]);
  }
  async cacheHash(uri, value) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO scan_cache VALUES (?,?)",
      uri,
      JSON.stringify(value),
    );
  }
  async forgetHash(uri) {
    await this.db.runAsync("DELETE FROM scan_cache WHERE uri=?", uri);
  }
  async forgetVolumeHashes(scope, volume) {
    await this.db.runAsync(
      "DELETE FROM scan_cache WHERE json_extract(row,'$.scope')=? AND json_extract(row,'$.volume')=?",
      scope,
      volume,
    );
  }
  async pruneHashes(scope, roots = []) {
    const legacy = roots.length
      ? ` AND NOT (json_extract(row,'$.scope') IS NULL AND json_extract(row,'$.path') IS NULL AND (${roots.map(() => "substr(uri,1,length(?))=?").join(" OR ")}))`
      : "";
    await this.db.runAsync(
      `DELETE FROM scan_cache WHERE (json_extract(row,'$.scope') IS NOT ? OR json_extract(row,'$.path') IS NULL OR coalesce(json_extract(row,'$.volume'),'') NOT IN (SELECT id FROM folders WHERE scope=?))${legacy}`,
      scope,
      scope,
      ...roots.flatMap((root) => [root, root]),
    );
  }
  async dueHashes(scope, volume, now, limit) {
    return (
      await this.db.getAllAsync(
        "SELECT uri,row FROM scan_cache WHERE json_extract(row,'$.volume')=? AND json_extract(row,'$.due')<=? AND json_extract(row,'$.scope')=? ORDER BY json_extract(row,'$.due') LIMIT ?",
        volume,
        now,
        scope,
        limit,
      )
    ).map((entry) => ({ key: entry.uri, record: JSON.parse(entry.row) }));
  }
  async get(key, fallback = null) {
    const row = await this.db.getFirstAsync(
      "SELECT value FROM settings WHERE key=?",
      key,
    );
    return row ? JSON.parse(row.value) : fallback;
  }
  async set(key, value) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO settings VALUES(?,?)",
      key,
      JSON.stringify(value),
    );
  }
  async folders(scope) {
    const writes = this.writes;
    const cached = this.folderTotals;
    if (cached?.scope === scope && cached.writes === writes)
      return cached.rows.map((row) => ({ ...row }));
    const rows = await this.db.getAllAsync(
      `SELECT f.*, g.config AS gallery, COUNT(x.path) AS files,
       COALESCE(SUM(json_extract(x.row, '$.size')), 0) AS bytes,
       COALESCE(SUM(CASE WHEN instr(x.path, '.conflict-') > 0 AND COALESCE(json_extract(x.row, '$.resolved'), 0)=0 THEN 1 ELSE 0 END),0) AS conflicts
       FROM folders f LEFT JOIN gallery_sources g ON g.scope=f.scope AND g.volume=f.id LEFT JOIN files x ON x.scope=f.scope AND x.volume=f.id
         AND COALESCE(json_extract(x.row, '$.deleted'), 0)=0 AND COALESCE(json_extract(x.row, '$.directory'), 0)=0
       WHERE f.scope=? GROUP BY f.scope,f.id ORDER BY f.name`,
      scope,
    );
    if (this.writes === writes)
      this.folderTotals = { scope, writes, rows: rows.map((row) => ({ ...row })) };
    return rows;
  }
  folder(scope, id) {
    return this.db.getFirstAsync(
      "SELECT f.*, g.config AS gallery FROM folders f LEFT JOIN gallery_sources g ON g.scope=f.scope AND g.volume=f.id WHERE f.scope=? AND f.id=?",
      scope,
      id,
    );
  }
  selectionBytes(scope) {
    return this.db.getAllAsync(
      `SELECT f.id, f.selected, COALESCE(SUM(json_extract(x.row, '$.size')), 0) AS bytes
       FROM folders f LEFT JOIN files x ON x.scope=f.scope AND x.volume=f.id
         AND COALESCE(json_extract(x.row, '$.deleted'), 0)=0
         AND COALESCE(json_extract(x.row, '$.directory'), 0)=0
         AND COALESCE(json_extract(x.row, '$.unapplied'), 0)=0
       WHERE f.scope=? GROUP BY f.id, f.selected`,
      scope,
    );
  }
  async select(scope, volume) {
    await this.db.runAsync(
      "INSERT INTO folders(scope,id,name) VALUES(?,?,?) ON CONFLICT(scope,id) DO UPDATE SET selected=1,name=excluded.name,completed=NULL",
      scope,
      volume.id,
      volume.name,
    );
  }
  async forgetViews(scope, id) {
    const views = await this.db.getAllAsync(
      "SELECT route FROM view_cache WHERE scope=?",
      scope,
    );
    for (const view of views)
      if (new URLSearchParams(view.route.split("?")[1]).get("volume") === id)
        await this.db.runAsync(
          "DELETE FROM view_cache WHERE scope=? AND route=?",
          scope,
          view.route,
        );
  }
  async forgetStreamedLibrary(scope, id) {
    await this.db.execAsync("BEGIN IMMEDIATE");
    try {
      await this.forgetViews(scope, id);
      await this.db.runAsync(
        "DELETE FROM music_libraries WHERE scope=? AND volume=?",
        scope,
        id,
      );
      await this.db.execAsync("COMMIT");
    } catch (error) {
      await this.db.execAsync("ROLLBACK");
      throw error;
    }
  }
  async forgetFolder(scope, id) {
    await this.db.execAsync("BEGIN IMMEDIATE");
    try {
      await this.forgetViews(scope, id);
      for (const table of [
        "files",
        "pending",
        "applying",
        "gallery_assets",
        "gallery_corrupt",
        "gallery_sources",
        "music_libraries",
      ])
        await this.db.runAsync(
          `DELETE FROM ${table} WHERE scope=? AND volume=?`,
          scope,
          id,
        );
      await this.db.runAsync(
        "DELETE FROM settings WHERE key IN (?,?,?)",
        `gallery-list:${scope}:${id}`,
        `gallery-thumbnails:${scope}:${id}`,
        `snapshot:${scope}:${id}`,
      );
      for (const kind of ["requests", "originals", "cursor"])
        await this.db.runAsync(
          "DELETE FROM settings WHERE key=?",
          `gallery-deletions:${scope}:${id}:${kind}`,
        );
      await this.db.runAsync(
        "DELETE FROM scan_cache WHERE json_extract(row,'$.volume')=? AND json_extract(row,'$.scope')=?",
        id,
        scope,
      );
      await this.db.runAsync(
        "DELETE FROM folders WHERE scope=? AND id=?",
        scope,
        id,
      );
      await this.db.execAsync("COMMIT");
    } catch (error) {
      await this.db.execAsync("ROLLBACK");
      throw error;
    }
  }
  async gallery(scope, volume) {
    const row = await this.db.getFirstAsync(
      "SELECT config FROM gallery_sources WHERE scope=? AND volume=?",
      scope,
      volume,
    );
    return row ? parseGallery(row.config) : null;
  }
  async setGallery(scope, volume, config) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO gallery_sources VALUES(?,?,?)",
      scope,
      volume,
      JSON.stringify(config),
    );
  }
  async galleryAsset(scope, volume, asset) {
    const row = await this.db.getFirstAsync(
      "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND asset=?",
      scope,
      volume,
      asset,
    );
    if (!row) return null;
    try {
      const item = JSON.parse(row.row);
      if (item && typeof item === "object" && !Array.isArray(item))
        return item;
    } catch {}
    await this.quarantineGalleryRow(scope, volume, asset);
    return null;
  }
  async putGalleryAsset(scope, volume, item) {
    if (item.state === "accepted" && !item.acceptedAt)
      item.acceptedAt = Date.now();
    await this.db.runAsync(
      "INSERT OR REPLACE INTO gallery_assets VALUES(?,?,?,?,?,?)",
      scope,
      volume,
      item.id,
      item.state,
      item.retryAt || 0,
      JSON.stringify(item),
    );
  }
  async galleryAssetByGroup(scope, volume, group) {
    const row = await this.db.getFirstAsync(
      "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND json_extract(row,'$.group')=?",
      scope,
      volume,
      group,
    );
    return row ? JSON.parse(row.row) : null;
  }
  async unregisteredGalleryAssets(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND state='accepted' AND coalesce(json_extract(row,'$.registered'),0)=0 LIMIT 24",
        scope,
        volume,
      )
    ).map((r) => JSON.parse(r.row));
  }
  async galleryWork(scope, volume, now, limit = 3) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND state NOT IN ('accepted','removed','unavailable') AND retryAt<=? ORDER BY retryAt,asset LIMIT ?",
        scope,
        volume,
        now,
        limit,
      )
    ).map((r) => JSON.parse(r.row));
  }
  async galleryManual(scope, volume, now, limit) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND state NOT IN ('accepted','removed','unavailable') AND retryAt<=? AND json_extract(row,'$.manual')=1 ORDER BY retryAt,asset LIMIT ?",
        scope,
        volume,
        now,
        limit,
      )
    ).map((r) => JSON.parse(r.row));
  }
  async galleryNativeAsset(scope, volume, path, hash) {
    const row = await this.db.getFirstAsync(
      `SELECT asset.row FROM gallery_assets AS asset,
       json_each(asset.row, '$.resources') AS resource
       WHERE asset.scope=? AND asset.volume=? AND asset.state='accepted'
       AND json_extract(resource.value, '$.accepted')=1
       AND json_extract(resource.value, '$.path')=?
       AND json_extract(resource.value, '$.hash')=? LIMIT 1`,
      scope,
      volume,
      path,
      hash,
    );
    return row ? JSON.parse(row.row) : null;
  }
  async galleryReceipt(scope, volume, hash, size, pickedOnly = false) {
    const row = await this.db.getFirstAsync(
      `SELECT resource.value AS receipt FROM gallery_assets AS asset,
       json_each(asset.row, '$.resources') AS resource
       WHERE asset.scope=? AND asset.volume=?
       ${pickedOnly ? "AND asset.asset GLOB 'picked-*'" : ""}
       AND json_extract(resource.value, '$.accepted')=1
       AND json_extract(resource.value, '$.hash')=?
       AND json_extract(resource.value, '$.size')=? LIMIT 1`,
      scope,
      volume,
      hash,
      size,
    );
    return row ? JSON.parse(row.receipt) : null;
  }
  async galleryFailure(scope, volume) {
    const row = await this.db.getFirstAsync(
      "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND state='failed' ORDER BY COALESCE(json_extract(row,'$.failedAt'),retryAt) DESC LIMIT 1",
      scope,
      volume,
    );
    return row ? JSON.parse(row.row) : null;
  }
  async galleryPreview(scope, volume, accepted, limit = 12, offset = 0) {
    const rows = await this.db.getAllAsync(
      `SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND ${accepted ? "state='accepted'" : "state NOT IN ('accepted','removed','unavailable')"}
       ORDER BY ${accepted ? "COALESCE(json_extract(row, '$.acceptedAt'), json_extract(row, '$.creationTime'),0) DESC, asset" : "CASE WHEN state='failed' AND COALESCE(json_extract(row, '$.lost'),0)=0 THEN 0 ELSE 1 END, COALESCE(json_extract(row, '$.creationTime'),0) DESC, asset"} LIMIT ? OFFSET ?`,
      scope,
      volume,
      Math.min(24, Math.max(1, limit)),
      offset,
    );
    return rows.map((row) => JSON.parse(row.row));
  }
  async gallerySummary(scope, volume) {
    return this.db.getFirstAsync(
      `SELECT COUNT(*) AS discovered,
      COALESCE(SUM(state='accepted'),0) AS accepted,
      COALESCE(SUM(state='failed'),0) AS failed,
      COALESCE(SUM(state='failed' AND COALESCE(json_extract(row, '$.lost'),0)=1),0) AS lost,
      COALESCE(SUM(state NOT IN ('accepted','removed','unavailable')),0) AS pending,
      (SELECT COALESCE(SUM(size),0) FROM (
        SELECT DISTINCT json_extract(resource.value, '$.path') AS path,
          json_extract(resource.value, '$.hash') AS hash,
          json_extract(resource.value, '$.size') AS size
        FROM gallery_assets AS asset, json_each(asset.row, '$.resources') AS resource
        WHERE asset.scope=? AND asset.volume=? AND asset.state!='removed' AND json_extract(resource.value, '$.accepted')=1
      )) AS bytes
      FROM gallery_assets WHERE scope=? AND volume=?`,
      scope,
      volume,
      scope,
      volume,
    );
  }
  async dropQueuedGallery(scope, volume) {
    await this.db.runAsync(
      `DELETE FROM gallery_assets WHERE scope=? AND volume=?
       AND state NOT IN ('accepted','removed','unavailable')
       AND asset NOT GLOB 'picked-*'
       AND coalesce(json_extract(row,'$.manual'),0)=0
       AND json_type(row,'$.picked') IS NULL
       AND json_type(row,'$.previousResources') IS NULL
       AND NOT EXISTS (SELECT 1 FROM json_each(row,'$.resources') AS resource
         WHERE json_extract(resource.value,'$.accepted')=1
         OR json_extract(resource.value,'$.attempted')=1)`,
      scope,
      volume,
    );
  }
  async retryGalleryManual(scope, volume) {
    const { changes } = await this.db.runAsync(
      "UPDATE gallery_assets SET retryAt=0, row=json_set(row,'$.retryAt',0,'$.failures',0) WHERE scope=? AND volume=? AND state NOT IN ('accepted','removed','unavailable') AND json_extract(row,'$.manual')=1",
      scope,
      volume,
    );
    return changes;
  }
  async galleryLost(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM gallery_assets WHERE scope=? AND volume=? AND state='failed' AND json_extract(row,'$.lost')=1",
        scope,
        volume,
      )
    ).map((r) => JSON.parse(r.row));
  }
  async retryGalleryAsset(scope, volume, asset) {
    const result = await this.db.runAsync(
      "UPDATE gallery_assets SET retryAt=0, row=json_set(row,'$.retryAt',0,'$.failures',0) WHERE scope=? AND volume=? AND asset=? AND state='failed' AND COALESCE(json_extract(row,'$.lost'),0)=0",
      scope,
      volume,
      asset,
    );
    return result.changes > 0;
  }
  async retryGallery(scope, volume) {
    const { changes } = await this.db.runAsync(
      "UPDATE gallery_assets SET retryAt=0, row=json_set(row,'$.retryAt',0,'$.failures',0) WHERE scope=? AND volume=? AND state NOT IN ('accepted','removed','unavailable')",
      scope,
      volume,
    );
    return changes;
  }
  async transferHashes(scope) {
    const rows = await this.db.getAllAsync(
      `
      SELECT json_extract(op, '$.hash') AS hash FROM pending WHERE scope=?
      UNION SELECT json_extract(row, '$.hash') FROM applying WHERE scope=?`,
      scope,
      scope,
    );
    return rows.map((row) => row.hash).filter(Boolean);
  }
  async applyingHashes(scope) {
    const rows = await this.db.getAllAsync(
      "SELECT DISTINCT json_extract(row, '$.hash') AS hash FROM applying WHERE scope=?",
      scope,
    );
    return rows.map((row) => row.hash).filter(Boolean);
  }
  async issue(scope, id, message) {
    await this.db.runAsync(
      "UPDATE folders SET issue=? WHERE scope=? AND id=?",
      message,
      scope,
      id,
    );
  }
  async resetCursor(scope, id) {
    await this.db.runAsync(
      "UPDATE folders SET cursor=0,initialized=0,completed=NULL WHERE scope=? AND id=?",
      scope,
      id,
    );
    await this.saveSnapshotCursor(scope, id, null);
  }
  async complete(scope, id, cursor) {
    await this.db.runAsync(
      "UPDATE folders SET cursor=?,initialized=1,completed=?,issue=NULL WHERE scope=? AND id=?",
      cursor,
      new Date().toISOString(),
      scope,
      id,
    );
    await this.saveSnapshotCursor(scope, id, null);
  }
  snapshotCursor(scope, id) {
    return this.get(`snapshot:${scope}:${id}`);
  }
  async saveSnapshotCursor(scope, id, cursor) {
    if (cursor) await this.set(`snapshot:${scope}:${id}`, cursor);
    else
      await this.db.runAsync(
        "DELETE FROM settings WHERE key=?",
        `snapshot:${scope}:${id}`,
      );
  }
  async forgetExcluded(scope, volume, excluded) {
    const paths = (await this.rows(scope, volume))
      .filter((row) => excluded(row.path, !!row.directory))
      .map((row) => row.path);
    if (!paths.length) return 0;
    await this.db.execAsync("BEGIN IMMEDIATE");
    try {
      for (const path of paths)
        await this.db.runAsync(
          "DELETE FROM files WHERE scope=? AND volume=? AND path=?",
          scope,
          volume,
          path,
        );
      await this.db.execAsync("COMMIT");
    } catch (error) {
      await this.db.execAsync("ROLLBACK");
      throw error;
    }
    return paths.length;
  }
  async musicLibrary(scope, volume) {
    const row = await this.db.getFirstAsync(
      "SELECT version,indexing,value FROM music_libraries WHERE scope=? AND volume=?",
      scope,
      volume,
    );
    if (!row) return null;
    try {
      return {
        version: row.version,
        indexing: !!row.indexing,
        value: JSON.parse(row.value),
      };
    } catch {
      return null;
    }
  }
  musicVersion(scope, volume) {
    return this.db.getFirstAsync(
      "SELECT version,indexing FROM music_libraries WHERE scope=? AND volume=?",
      scope,
      volume,
    );
  }
  async saveMusicLibrary(scope, volume, value) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO music_libraries(scope,volume,version,indexing,value) VALUES(?,?,?,?,?)",
      scope,
      volume,
      value.version,
      value.indexing ? 1 : 0,
      JSON.stringify({
        tracks: value.tracks,
        playlists: Array.isArray(value.playlists) ? value.playlists : [],
      }),
    );
  }
  async setMusicIndexing(scope, volume, indexing) {
    await this.db.runAsync(
      "UPDATE music_libraries SET indexing=? WHERE scope=? AND volume=?",
      indexing ? 1 : 0,
      scope,
      volume,
    );
  }
  async videoLibrary(scope, volume) {
    const row = await this.db.getFirstAsync(
      "SELECT version,value FROM video_libraries WHERE scope=? AND volume=?",
      scope,
      volume,
    );
    if (!row) return null;
    try {
      return { version: row.version, value: JSON.parse(row.value) };
    } catch {
      return null;
    }
  }
  async videoLibraries(scope) {
    const rows = await this.db.getAllAsync(
      "SELECT volume,value FROM video_libraries WHERE scope=?",
      scope,
    );
    const libraries = [];
    for (const row of rows)
      try {
        libraries.push({ volume: row.volume, value: JSON.parse(row.value) });
      } catch {
        continue;
      }
    return libraries;
  }
  async saveVideoLibrary(scope, volume, value) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO video_libraries(scope,volume,version,value) VALUES(?,?,?,?)",
      scope,
      volume,
      String(value.version),
      JSON.stringify({ ...value, unchanged: undefined }),
    );
  }
  async pruneVideoLibraries(scope, keep) {
    const rows = await this.db.getAllAsync(
      "SELECT volume FROM video_libraries WHERE scope=?",
      scope,
    );
    for (const row of rows)
      if (!keep.includes(row.volume))
        await this.db.runAsync(
          "DELETE FROM video_libraries WHERE scope=? AND volume=?",
          scope,
          row.volume,
        );
  }
  async downloads(table, scope) {
    const rows = await this.db.getAllAsync(
      `SELECT row FROM ${DOWNLOAD_TABLES[table]} WHERE scope=?`,
      scope,
    );
    const list = [];
    for (const row of rows)
      try {
        list.push(JSON.parse(row.row));
      } catch {
        continue;
      }
    return list;
  }
  async saveDownload(table, scope, row) {
    await this.db.runAsync(
      `INSERT OR REPLACE INTO ${DOWNLOAD_TABLES[table]}(scope,volume,path,row) VALUES(?,?,?,?)`,
      scope,
      row.volume,
      row.path,
      JSON.stringify(row),
    );
  }
  async foreignDownloads(table, scope) {
    const rows = await this.db.getAllAsync(
      `SELECT scope,row FROM ${DOWNLOAD_TABLES[table]} WHERE scope IS NOT ?`,
      scope,
    );
    const list = [];
    for (const row of rows)
      try {
        list.push({ scope: row.scope, row: JSON.parse(row.row) });
      } catch {
        await this.db.runAsync(
          `DELETE FROM ${DOWNLOAD_TABLES[table]} WHERE scope IS ? AND row=?`,
          row.scope,
          row.row,
        );
      }
    return list;
  }
  async forgetDownload(table, scope, volume, path) {
    await this.db.runAsync(
      `DELETE FROM ${DOWNLOAD_TABLES[table]} WHERE scope=? AND volume=? AND path=?`,
      scope,
      volume,
      path,
    );
  }
  videoDownloads(scope) {
    return this.downloads("video", scope);
  }
  saveVideoDownload(scope, row) {
    return this.saveDownload("video", scope, row);
  }
  foreignVideoDownloads(scope) {
    return this.foreignDownloads("video", scope);
  }
  forgetVideoDownload(scope, volume, path) {
    return this.forgetDownload("video", scope, volume, path);
  }
  audioDownloads(scope) {
    return this.downloads("audio", scope);
  }
  saveAudioDownload(scope, row) {
    return this.saveDownload("audio", scope, row);
  }
  foreignAudioDownloads(scope) {
    return this.foreignDownloads("audio", scope);
  }
  forgetAudioDownload(scope, volume, path) {
    return this.forgetDownload("audio", scope, volume, path);
  }
  async queueVideoPosition(scope, body, at) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO video_positions(scope,volume,path,at,body) VALUES(?,?,?,?,?)",
      scope,
      body.volume,
      body.path,
      at,
      JSON.stringify(body),
    );
  }
  async videoPositions(scope, volume = null) {
    const rows = await this.db.getAllAsync(
      volume === null
        ? "SELECT at,body FROM video_positions WHERE scope=? ORDER BY at"
        : "SELECT at,body FROM video_positions WHERE scope=? AND volume=? ORDER BY at",
      ...(volume === null ? [scope] : [scope, volume]),
    );
    const list = [];
    for (const row of rows)
      try {
        list.push({ at: row.at, body: JSON.parse(row.body) });
      } catch {
        continue;
      }
    return list;
  }
  async dropVideoPosition(scope, volume, path, at) {
    await this.db.runAsync(
      "DELETE FROM video_positions WHERE scope=? AND volume=? AND path=? AND at<=?",
      scope,
      volume,
      path,
      at,
    );
  }
  async newestRow(scope, volume, cursor) {
    const found = await this.db.getFirstAsync(
      "SELECT row FROM files WHERE scope=? AND volume=? AND CAST(json_extract(row,'$.rev') AS INTEGER)<=? ORDER BY CAST(json_extract(row,'$.rev') AS INTEGER) DESC LIMIT 1",
      scope,
      volume,
      cursor,
    );
    return found ? JSON.parse(found.row) : null;
  }
  async holdsFiles(scope, volume) {
    return !!(await this.db.getFirstAsync(
      `SELECT 1 FROM files WHERE scope=? AND volume=?
         AND COALESCE(json_extract(row, '$.deleted'), 0)=0
         AND COALESCE(json_extract(row, '$.unapplied'), 0)=0 LIMIT 1`,
      scope,
      volume,
    ));
  }
  async paths(scope, volume) {
    return (
      await this.db.getAllAsync("SELECT path FROM files WHERE scope=? AND volume=?", scope, volume)
    ).map((r) => r.path);
  }
  async pathSignature(scope, volume) {
    const { n, m } = await this.db.getFirstAsync(
      "SELECT COUNT(*) AS n, MAX(rowid) AS m FROM files WHERE scope=? AND volume=?",
      scope,
      volume,
    );
    return `${this.pathDeletes}:${n}:${m}`;
  }
  async rows(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM files WHERE scope=? AND volume=? ORDER BY path",
        scope,
        volume,
      )
    ).map((r) => JSON.parse(r.row));
  }
  async searchRows(scope, volume, token, limit = 2000) {
    const live =
      "json_extract(row,'$.deleted') IS NOT 1 AND json_extract(row,'$.directory') IS NOT 1";
    const newest = "ORDER BY CAST(json_extract(row,'$.rev') AS INTEGER) DESC LIMIT ?";
    const read = async (where, ...values) =>
      (
        await this.db.getAllAsync(
          `SELECT row FROM files WHERE scope=? AND volume=? AND ${where} AND ${live} ${newest}`,
          scope,
          volume,
          ...values,
        )
      ).map((r) => JSON.parse(r.row));
    if (!/^[\x20-\x7e]+$/.test(token)) return read("1", limit * 5);
    const needle = token.toLowerCase();
    const matches = await read("instr(lower(path),?)>0", needle, limit);
    const accented = await read(
      "instr(lower(path),?)=0 AND path GLOB '*[^ -~]*'",
      needle,
      limit * 5,
    );
    return [...matches, ...accented].sort(
      (a, b) => Number(b.rev ?? 0) - Number(a.rev ?? 0),
    );
  }
  async knownFiles(scope, volume) {
    return new Map(
      (
        await this.db.getAllAsync(
          "SELECT path, json_extract(row,'$.rev') AS rev, json_extract(row,'$.hash') AS hash, json_extract(row,'$.size') AS size, json_extract(row,'$.deleted') AS deleted FROM files WHERE scope=? AND volume=?",
          scope,
          volume,
        )
      ).map((r) => [
        r.path,
        {
          rev: r.rev ?? undefined,
          hash: r.hash ?? null,
          size: r.size ?? undefined,
          deleted: !!r.deleted,
        },
      ]),
    );
  }
  async hasPath(scope, volume, path) {
    return !!(await this.db.getFirstAsync(
      "SELECT 1 AS found FROM files WHERE scope=? AND volume=? AND (path=? OR (path>=? AND path<?)) AND json_extract(row,'$.deleted') IS NOT 1 LIMIT 1",
      scope,
      volume,
      path,
      `${path}/`,
      `${path}0`,
    ));
  }
  async current(scope, volume, path) {
    const r = await this.db.getFirstAsync(
      "SELECT row FROM files WHERE scope=? AND volume=? AND path=?",
      scope,
      volume,
      path,
    );
    return r ? JSON.parse(r.row) : null;
  }
  async put(scope, row) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO files VALUES(?,?,?,?)",
      scope,
      row.volume,
      row.path,
      JSON.stringify(row),
    );
  }
  async queue(scope, op) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO pending VALUES(?,?,?,?)",
      scope,
      op.volume,
      op.path,
      JSON.stringify(op),
    );
  }
  async pending(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT op FROM pending WHERE scope=? AND volume=? ORDER BY path",
        scope,
        volume,
      )
    ).map((r) => JSON.parse(r.op));
  }
  async dequeue(scope, volume, path) {
    await this.db.runAsync(
      "DELETE FROM pending WHERE scope=? AND volume=? AND path=?",
      scope,
      volume,
      path,
    );
  }
  async journal(scope, row) {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO applying VALUES(?,?,?,?)",
      scope,
      row.volume,
      row.path,
      JSON.stringify(row),
    );
  }
  async applied(scope, row) {
    await this.put(scope, row);
    await this.db.runAsync(
      "DELETE FROM applying WHERE scope=? AND volume=? AND path=?",
      scope,
      row.volume,
      row.path,
    );
  }
  async discard(scope, row) {
    await this.db.runAsync(
      "DELETE FROM applying WHERE scope=? AND volume=? AND path=? AND json_extract(row,'$.rev')=?",
      scope,
      row.volume,
      row.path,
      row.rev,
    );
  }
  async applying(scope, volume) {
    return (
      await this.db.getAllAsync(
        "SELECT row FROM applying WHERE scope=? AND volume=?",
        scope,
        volume,
      )
    ).map((r) => JSON.parse(r.row));
  }
}
