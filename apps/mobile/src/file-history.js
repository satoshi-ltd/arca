export function offlineFileHistory(page, saved, localEntry) {
  const versions = page.versions || [];
  const own = saved && !saved.deleted ? saved : null;
  if (!page.offline || !own || !localEntry || versions[0]?.rev >= own.rev)
    return { versions, currentRev: own ? own.rev : versions[0]?.rev };
  return {
    versions: [
      {
        rev: own.rev,
        size: localEntry.size ?? own.size,
        created: localEntry.mtime
          ? new Date(localEntry.mtime).toISOString()
          : null,
        deleted: false,
        local: true,
      },
      ...versions,
    ],
    currentRev: own.rev,
  };
}

export const sameDetail = (sheet, target) =>
  sheet?.kind === "history" &&
  sheet.volume === target.volume &&
  sheet.path === target.path;
export const restorable = (row) => !row.deleted && row.kept !== false;
export const NOT_HERE_YET = "Not on this phone yet. Open, Share, Rename and Delete work once it downloads.";
export const DELETED_HERE = "Deleted · restore a version to get it back.";
export const missingNote = ({ localEntry, connected, offline, current }) =>
  localEntry || !connected || offline ? null : current?.deleted ? DELETED_HERE : NOT_HERE_YET;
