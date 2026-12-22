import { bytes, count, fileCount } from "./format.js";
import { mediaCount, mediaWord } from "./media-words.js";

const baseName = (path) => String(path).split("/").pop();

const hubLine = (pending) =>
  pending == null
    ? "Files not yet on the hub could not be counted."
    : pending
      ? `${fileCount(pending)} not yet on the hub.`
      : "Everything is on the hub.";

export const deleteFile = (name, unsynced, offline) => ({
  title: `Delete “${baseName(name)}”?`,
  message:
    (unsynced
      ? "Its latest changes have not reached the hub, so this cannot be undone."
      : "Deletes from all synced copies. Retained history can be restored.") +
    (offline ? " Deletion will sync when connected and resumed." : ""),
  label: "Delete file",
  icon: "trash",
  destructive: true,
});

export const deleteTrack = (title, offline) => ({
  title: `Delete “${title}”?`,
  message:
    "It is removed from every device. History keeps it for the folder's retention and you can restore it from History." +
    (offline ? " Deletion will sync when connected and resumed." : ""),
  label: "Delete track",
  icon: "trash",
  destructive: true,
});

export const deletePlaylist = (name, unsynced, offline) => ({
  title: `Delete “${name}”?`,
  message:
    (unsynced
      ? "Its latest changes have not reached the hub, so this cannot be undone."
      : "Deletes it from all synced copies. Retained history can be restored.") +
    (offline ? " Deletion will sync when connected and resumed." : ""),
  label: "Delete playlist",
  icon: "trash",
  destructive: true,
});

export const deletePhotos = (items) => {
  const list = Array.isArray(items) ? items : [items];
  const one = list.length === 1;
  const videos = list.filter((item) => mediaWord(item) === "video").length;
  const nouns = !videos ? "photos" : videos === list.length ? "videos" : "photos and videos";
  return {
    title: `Delete ${mediaCount(list, "this")}?`,
    message: `Deletes the selected ${nouns} and their Live Photo resources from the shared gallery for everyone. Originals stay in Photos. Recovery depends on this folder’s version retention.`,
    label: one ? `Delete ${mediaWord(list[0])}` : `Delete ${mediaCount(list)}`,
    icon: "trash",
    destructive: true,
  };
};

export const restoreVersion = (row, when) => ({
  title: `Restore “${baseName(row.path)}”?`,
  message: `The hub creates a new version from the one saved ${when} (rev ${row.rev}). It will synchronize to every selected copy.`,
  label: "Restore",
  icon: "restore",
  destructive: false,
});

export const disconnectHub = () => ({
  title: "Disconnect from hub?",
  message: "Local files are kept. A new pairing code will be required to reconnect.",
  label: "Disconnect",
  icon: "unplug",
  destructive: true,
});

export const disconnectAnyway = (hub) => ({
  title: `Disconnect from ${hub || "the hub"}?`,
  message: `${hub || "The hub"} cannot be reached, so it cannot be told. This phone stops syncing and keeps its local files; ${hub || "the hub"} keeps a stale entry for it that you can remove in its Devices.`,
  label: "Disconnect anyway",
  icon: "unplug",
  destructive: true,
});

export const stopSyncing = ({ name, files, size, pending, sourceOnly }) => ({
  title: `Stop syncing “${name}”?`,
  message:
    `${Number.isFinite(files) ? `${fileCount(files)} · ` : ""}${bytes(size)} on this phone will be deleted; ${hubLine(pending)} ` +
    (sourceOnly
      ? "Stops photo uploads and removes this folder’s Arca copy and album link. Originals in Photos, hub files and history are kept. Unsynced local changes will be lost; export the folder first to keep them."
      : "Removes this folder’s copy from this phone. Hub files and history are kept. Unsynced local changes will be lost; use Export folder first to keep them."),
  label: "Stop syncing and delete",
  icon: "unlink",
  destructive: true,
});

export const stopStreaming = ({ name, files, size }) => ({
  title: `Stop syncing “${name}”?`,
  message: `${files ? `${fileCount(files)} · ${bytes(size)} downloaded on this phone will be deleted. ` : ""}Stops streaming it here. Hub files and history are kept.`,
  label: files ? "Stop syncing and delete" : "Stop syncing",
  icon: "unlink",
  destructive: true,
});

export const stopVideo = ({ name, files, size, kept }) => ({
  title: `Stop syncing “${name}”?`,
  message: `${files ? `${fileCount(files)} · ${bytes(size)} downloaded on this phone will be deleted. ` : ""}${kept ? "Stops keeping it on this phone" : "Stops streaming it here"}. Hub files and history are kept.`,
  label: files ? "Stop syncing and delete" : "Stop syncing",
  icon: "unlink",
  destructive: true,
});

export const eraseDevice = ({ folders, size, pending, name }) => ({
  title: "Erase this device?",
  message:
    `${count(folders, "folder", "folders")} · ${bytes(size)} on this phone will be deleted; ${hubLine(pending)} ` +
    "Permanently deletes every downloaded folder, any unsynced changes and this phone’s pairing and saved settings. The app returns to first-run setup. Hub files and history and other devices are kept. This cannot be undone. Works offline. If the hub cannot be reached, remove this device from its Devices list separately.",
  label: "Erase this device",
  confirmName: name,
  confirmLabel: `Type “${name}” to confirm`,
  icon: "trash",
  destructive: true,
});

export const deleteVideo = ({ title, season = null, unit, items }) => {
  const what = unit === "movie" || unit === "video" ? "the file" : `${count(items.length, "episode", "episodes")}`;
  return {
    title: `Delete “${title}”${season == null ? "" : ` season ${season}`}?`,
    message: `Removes ${what} from the hub for every device. Retained history can restore it. The download${items.length === 1 ? "" : "s"} on this device ${items.length === 1 ? "goes" : "go"} with it.`,
    label: unit === "movie" || unit === "video" ? `Delete ${unit}` : `Delete ${count(items.length, "episode", "episodes")}`,
    icon: "trash",
    destructive: true,
  };
};
