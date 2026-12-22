import { bytes, count, fileCount } from "./format.js";

export const FOLDER_SECTIONS = [
  { kind: "folders", label: "Folders" },
  { kind: "photos", label: "Photos" },
  { kind: "audio", label: "Audio" },
  { kind: "video", label: "Movies & TV" },
];

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
export const nameOrder = (a, b) => collator.compare(a ?? "", b ?? "");

export function folderSections(folders, kindOf) {
  return FOLDER_SECTIONS.map((section) => ({
    ...section,
    folders: folders
      .filter((folder) => kindOf(folder) === section.kind)
      .sort((a, b) => nameOrder(a.name, b.name)),
  })).filter((section) => section.folders.length);
}

export const sharedState = ({ connected, paused, issue, offline }) =>
  !connected ? "Disconnected" : paused ? "Paused" : issue ? "Needs attention" : offline ? "Offline" : null;
export function folderStatus({ paused, issue, offline, connected, syncing, completed, queued, pending, cycle }) {
  const shared = sharedState({ connected, paused, issue, offline });
  if (shared) return shared;
  if (syncing) return "Syncing";
  if (!completed) return cycle ? "Waiting" : "Not synced yet";
  if (queued) return "Waiting";
  return pending ? "Incomplete" : "Up to date";
}
const DAY = 86400;
const VERSIONS_KEPT = { off: "Off", "1d": "1 day", "1w": "1 week", "1m": "30 days", forever: "Forever" };
const monthDay = (value, now, month) =>
  new Date(value).toLocaleDateString("en", {
    month,
    day: "numeric",
    ...(new Date(value).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
function changeAge(value, now) {
  const seconds = Math.max(0, (now - Date.parse(value)) / 1000);
  if (seconds < 60) return { shown: "just now", spoken: "just now" };
  if (seconds >= DAY) return { shown: monthDay(value, now, "short"), spoken: monthDay(value, now, "long") };
  const [size, unit, short] = seconds < 3600 ? [60, "minute", "min"] : [3600, "hour", "h"];
  const n = Math.floor(seconds / size);
  return { shown: `${n} ${short} ago`, spoken: `${count(n, unit, `${unit}s`)} ago` };
}
// Three facts on one line, or null for the full summary. A change still being read, or a visit with nothing left to download (rest), never swaps them: the list below would jump.
export function folderGlance({ state, rest = state, conflicts, change, retention, now = Date.now() }) {
  if (rest !== "Up to date" || conflicts) return null;
  if (change !== undefined && (!change?.change || change.saved)) return null;
  const age = change && changeAge(change.change.created, now);
  const versions = VERSIONS_KEPT[retention] || VERSIONS_KEPT["1m"];
  return {
    cells: [["Status", state], ["Last change", age?.shown ?? "…"], ["Versions", versions]],
    label: [state, age && `last change ${age.spoken}`, retention === "off" ? "older versions not kept" : `versions kept ${versions.toLowerCase()}`].filter(Boolean).join(", "),
  };
}
export const bytesLeft = (remote, local) => Math.max(0, (Number(remote) || 0) - (Number(local) || 0));
// The engine lists a folder as waiting only after its first turn; until then it waits while a cycle runs and the hub holds more.
export const downloadQueued = ({ id, waiting, focus, cycle, left }) =>
  waiting.includes(id) || (left > 0 && (!!cycle || focus === id));
export function folderCaption({ state, left, files, local }) {
  if (state === "Waiting" && left > 0) return `${bytes(left)} to download`;
  return Number.isFinite(files) ? `${fileCount(files)} · ${bytes(local)} local` : "Not counted yet";
}
export function localCopyNote({ issue, completed, paused, offline, connected }) {
  if (!connected) return completed ? "Available offline." : "Disconnected · connect to a hub to finish the first copy.";
  if (paused) return completed ? "Available offline." : "Sync is paused · resume to finish the first copy.";
  if (issue) return "Sync needs attention.";
  if (completed) return "Available offline.";
  if (offline) return "Offline · reconnect to finish the first copy.";
  return "Keep the app open to finish syncing.";
}
const QUIET_STATES = ["Paused", "Offline", "Disconnected"];
export function folderState({ status, conflict }) {
  if (status === "Syncing") return { tone: null, word: null, icon: null };
  if (status === "Needs attention") return { tone: "danger", word: status, icon: "alert" };
  if (conflict) return { tone: "warning", word: "Conflict", icon: "conflict" };
  if (QUIET_STATES.includes(status)) return { tone: "neutral", word: status, icon: null };
  if (status && status !== "Up to date") return { tone: null, word: status, icon: null };
  return { tone: null, word: null, icon: null };
}
export function streamedOfflineCaption(volume, video, downloads) {
  const done = [...downloads.values()].filter((row) => row.volume === volume && row.state === "done").length;
  if (!done) return "Nothing downloaded";
  return video ? `${count(done, "download", "downloads")} to watch` : `${count(done, "track", "tracks")} downloaded`;
}
export function libraryLine({ video = false, offline = false, live = true, volume, downloads, indexing, matching, tracks = 0, episodes = false }) {
  if (offline) return `Offline · ${streamedOfflineCaption(volume, video, downloads)}`;
  if (!live) return "";
  if (!video) return !indexing ? "" : tracks ? `Reading… ${episodes ? count(tracks, "episode", "episodes") : count(tracks, "track", "tracks")} so far` : "Reading…";
  const counted = (state, verb, noun) =>
    state?.total > 0 ? `${verb} ${(state.done || 0).toLocaleString("en")} of ${count(state.total, noun, noun)}…` : `${verb} ${noun}…`;
  return indexing ? counted(indexing, "Reading", "videos") : matching ? counted(matching, "Matching", "titles") : "";
}
export const libraryState = (line) => /^(Offline|Reading|Matching)/.exec(line || "")?.[0] || "";
export function machineTone(state) {
  if (["Needs attention", "Removed"].includes(state)) return "danger";
  if (QUIET_STATES.includes(state)) return "neutral";
  return null;
}
export function historyTone(row) {
  if (row.deleted) return "neutral";
  if (row.path.includes(".conflict-") && !row.resolved) return "warning";
  return null;
}
export const historyPath = (path) => {
  const cut = path.lastIndexOf("/");
  return { name: path.slice(cut + 1), dir: path.slice(0, Math.max(cut, 0)) };
};
export const historyCaption = (row, size) =>
  row.deleted
    ? "Deleted · recoverable"
    : row.path.includes(".conflict-")
      ? row.resolved
        ? "Conflict resolved · copy kept"
        : "Conflict copy retained"
      : size;
const DEVICE_WARNINGS = ["Paused", "Offline", "Disconnected"];
export const deviceLabel = (name, device) => [name, device.word, device.last].filter(Boolean).join(", ");

export const hubChecking = (replica) => !!(replica.checking && replica.busy);
export const pullHeld = ({ busy, checking }) => !!(busy || checking);

export function deviceStatus({ connected, paused, offline, checking, busy, error, last }, when) {
  const word =
    sharedState({ connected, paused, issue: !!error && !offline, offline }) ||
    (checking ? "Checking hub…" : busy ? "Syncing" : last ? "Up to date" : "Not synced yet");
  const tone = word === "Needs attention" ? "danger" : DEVICE_WARNINGS.includes(word) ? "warning" : null;
  return { word, tone, last: last ? `Last sync ${when(last)}` : "" };
}
