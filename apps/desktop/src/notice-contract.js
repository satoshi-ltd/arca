// Platform-neutral notice data. Renderers own interaction and OS presentation.
// The stack-frame form only: prose such as “a hub at http://…” must stay readable in the notice body.
const TECHNICAL = /Error:|E_[A-Z_]+|\bGET |\bPOST |^\s+at \S/m;
export const noticeMetrics = Object.freeze({
  width: 360,
  icon: 16,
  line: 18,
  detailsHeight: 32,
  distance: 8,
  infoTimeout: 4000,
  actionTimeout: 8000,
  lastingBody: 90,
  pillTitle: 40,
  repeatWindow: 2000,
});
export const noticeReleaseDismisses = ({ dx, dy }) => dy > 32 || (Math.abs(dx) < 10 && Math.abs(dy) < 10);
export const noticePill = (item) =>
  item.kind === "info" &&
  !item.body &&
  !item.details &&
  String(item.title || "").length <= noticeMetrics.pillTitle;
export const lastingNotice = (n) =>
  !noticePill(n) &&
  (Boolean(n.action) || String(n.body || "").length > noticeMetrics.lastingBody);
export const stateNotice = (n) => n.cause === "connection" && (n.id === "connection" || n.id === "status:connection");
export function noticeLayout(items, { attention = 2, results = 1 } = {}) {
  const rest = items.filter((n) => !stateNotice(n));
  const waits = (n) => n.kind !== "info" || lastingNotice(n);
  return {
    state: items.filter(stateNotice).at(-1) || null,
    stack: [...rest.filter(waits).slice(-attention), ...rest.filter((n) => !waits(n)).slice(-results)],
  };
}
export const HUB_ONLY_REASON = "Needs the hub, which is unavailable.";
export function safeDetails(value) {
  return String(value || "")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]")
    .replace(
      /((?:token|password|secret|code)\s*[=:]\s*)[^\s&,"'}]+/gi,
      "$1[redacted]",
    )
    .replace(
      /(["'](?:token|password|secret|code)["']\s*:\s*)(["'])(.*?)\2/gi,
      "$1$2[redacted]$2",
    )
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, "https://[redacted]@");
}
const connectionCodes = new Set([
  "HUB_UNREACHABLE",
  "HUB_TIMEOUT",
  "CONNECTION_LOST",
]);
const localCodes = new Set(["SOURCE_UNAVAILABLE", "GALLERY_ITEMS_FAILED"]);
const localText = /keep arca open and retry|from the app that provides it/i;
const connectionText = new RegExp(
  [
    "cannot reach the hub",
    "cannot connect using this address",
    "connect this device to the hub",
    "connect tailscale (?:first|on this device)",
    "tailscale access unavailable",
    "hub unavailable",
    "connection to the hub was interrupted",
    "\\bHub 50[234]\\b",
    "fetch failed",
    "network request failed",
    "\\bECONN(?:REFUSED|RESET|ABORTED)\\b",
    "\\bENOTFOUND\\b",
    "\\bE(?:HOST|NET)UNREACH\\b",
    "\\bEAI_AGAIN\\b",
    "ETIMEDOUT",
    "(?:request|connection|connect|read|socket|operation) timed out",
    "aborted due to timeout",
    "(?:network|host|hub) is unreachable",
    "appears to be offline",
    "ConnectException",
    "failed to connect",
    "connection refused",
    "connection reset",
    "broken pipe",
    "unexpected end of stream",
    "SocketTimeoutException",
    "NoRouteToHostException",
    "UnknownHostException",
    "could not connect to the server",
    "network connection was lost",
    "server with the specified hostname could not be found",
    "data connection is not currently allowed",
  ].join("|"),
  "i",
);
export function isHubUnreachable(error) {
  if (error && typeof error === "object") {
    if (localCodes.has(error.code)) return false;
    if (error.hubUnavailable || connectionCodes.has(error.code)) return true;
  }
  const text = String(error?.message || error || "");
  return !localText.test(text) && connectionText.test(text);
}
export function errorNotice(
  error,
  { id = "action", hubName = "your hub", action = "retry", hubOnly = false, title = "Could not complete action" } = {},
) {
  const details = safeDetails(error?.message || error);
  const message = details.replace(
    /^(?:[^\n]*?: )?Call to function '[^']+' has been rejected\.?\s*(?:→\s*)?(?:Caused by:\s*)?(?:[\w.$]+(?:Exception|Error):\s*)?/,
    "",
  );
  const offline = isHubUnreachable(error);
  const revoked = /\b401\b|revoked|unauthorized|no longer has access|refused this device's credential|was removed there/i.test(
    details,
  );
  const forbidden =
    !revoked &&
    /\b403\b|forbidden|administrator credential required/i.test(details);
  const storage = /not enough storage|no space left on device|\bENOSPC\b/i.test(
    details,
  );
  const technical = TECHNICAL.test(details);
  return {
    id,
    kind: "error",
    icon: offline ? "wifi-off" : "circle-alert",
    title: offline
      ? hubName === "your hub"
        ? "Hub unreachable"
        : `Hub ${hubName} unreachable`
      : revoked
        ? /revoked|no longer has access|was removed there/i.test(details)
          ? "Hub access revoked"
          : "Hub sign-in required"
        : forbidden
          ? "Permission required"
          : title,
    body: storage
      ? "Not enough storage space. Free storage, then retry synchronization."
      : offline
        ? hubOnly
          ? `This needs ${hubName}. Try again when it is reachable.`
          : `Your edits are saved locally and sync when ${hubName} is back.`
        : revoked
          ? "Your local files are kept. Pair again with a fresh code from the hub."
          : forbidden
            ? "This action requires permission on the hub. Ask its administrator to review your access."
            : technical
              ? "The operation stopped. Review the details and try again."
              : message || details,
    details:
      storage ||
      offline ||
      revoked ||
      forbidden ||
      TECHNICAL.test(details)
        ? details
        : message && message !== details
          ? details
          : "",
    action: revoked ? "pair" : forbidden ? null : action,
    cause: offline ? "connection" : revoked ? "access" : "",
    actionLabel: revoked ? "Pair again" : "Retry now",
    offline,
  };
}
const problemFiles = (error) =>
  [...error.matchAll(/(?:^|; )Could not (?:sync|write|read) (\d+) files?\b/g)].reduce((sum, match) => sum + Number(match[1]), 0);
export function folderProblem(error, name = "this folder") {
  const raw = String(error || "");
  if (/^Could not (?:sync|write|read) \d+ files?\b/.test(raw)) {
    const files = problemFiles(raw);
    return { word: `Could not sync ${files.toLocaleString("en")} ${files === 1 ? "file" : "files"}`, line: raw, body: raw, raw };
  }
  if (/^(?:ENOENT|ENOTDIR)\b|^Volume unavailable or marker missing|^Local folder is unavailable/.test(raw))
    return {
      word: "Path missing",
      line: "The folder is not where Arca left it.",
      body: "The folder is not where Arca left it. Reconnect its disk, or show Arca where it is now; nothing has been deleted.",
      fix: "locate",
      raw,
    };
  if (/^ENOSPC\b|^Insufficient free disk space|no space left on device/i.test(raw))
    return {
      word: "Disk full",
      line: "The disk holding this folder is full. Sync continues when space is free.",
      body: `The disk holding ${name} is full. Free some space, or move the folder to a disk with room; sync continues on its own.`,
      fix: "move",
      raw,
    };
  if (/letter case|Case collision/i.test(raw)) {
    const pair = raw.match(/"([^"]+)" and "([^"]+)" differ only by letter case/);
    const names = pair ? `“${pair[1]}” and “${pair[2]}”` : "Two names";
    return {
      word: "Name collision",
      line: `${names} differ only by letter case.`,
      body: `${names} in ${name} differ only by letter case, which this disk cannot hold. Rename one of them; sync continues on its own.`,
      raw,
    };
  }
  return { word: "Needs attention", line: raw, body: raw, raw };
}
export function conditionNotices(status = {}) {
  const notices = [];
  const hubName = status.hubName || status.catalog?.name || "your hub";
  const shared = new Map();
  const addError = (error, options = {}) => {
    const item = errorNotice(error, { hubName, ...options });
    if (item.cause) {
      if (!shared.has(item.cause))
        shared.set(item.cause, { ...item, id: item.cause });
      return;
    }
    notices.push({
      ...item,
      ...options,
      action: item.action || "folder",
      actionLabel: item.action ? item.actionLabel : "Review",
    });
  };
  for (const local of status.volumes || []) {
    if (
      status.role !== "hub" &&
      (local.selected === false || local.selected === 0)
    )
      continue;
    const remote = status.catalog?.volumes?.find((v) => v.id === local.id);
    const folder = {
      ...local,
      ...(remote && {
        conflicts: remote.conflicts,
        conflictRevision: remote.conflictRevision,
      }),
    };
    if (folder.conflicts > 0)
      notices.push({
        id: `conflict:${folder.id}`,
        incident: folder.conflictRevision || folder.conflicts,
        kind: "warning",
        icon: "triangle-alert",
        title: `Conflict in ${folder.name}`,
        body: "Files were edited on two devices. Both files were kept.",
        action: "review",
        actionLabel: "Review",
        volume: folder.id,
      });
    let album = folder.gallery;
    if (typeof album === "string")
      try {
        album = JSON.parse(album);
      } catch {
        album = null;
      }
    if (album?.enabled && album.issue)
      addError(
        { message: album.issue, code: "SOURCE_UNAVAILABLE" },
        {
          id: `photo-uploads:${folder.id}`,
          title: `Photo uploads from ${folder.name} need attention`,
          volume: folder.id,
        },
      );
    const folderError = folder.sync?.error || folder.issue;
    if (folderError && !(album?.enabled && album.issue === folderError))
      addError(folderError, {
        id: `folder:${folder.id}`,
        title: `Synchronization of ${folder.name} stopped`,
        volume: folder.id,
      });
  }
  if (status.backup?.error) {
    const item = errorNotice(status.backup.error, { hubName });
    if (item.cause) addError(status.backup.error);
    else
      notices.push({
        ...item,
        id: "backup",
        title: "Hub backup stopped",
        action: "backup",
        actionLabel: "Backup settings",
      });
  }
  if (status.error) {
    const item = errorNotice(status.error, { hubName });
    if (item.cause || !notices.some((n) => n.id.startsWith("folder:")))
      addError(status.error, { id: "hub" });
  }
  notices.push(...shared.values());
  return notices;
}
export function createNoticeStore({
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let entries = [],
    sequence = 0;
  const listeners = new Set(),
    timers = new Map(),
    dismissed = new Map();
  const signature = (n) =>
    JSON.stringify([
      n.incident,
      n.kind,
      n.icon,
      n.title,
      n.body,
      n.cause || n.details,
      n.action,
      n.actionLabel,
      n.volume,
      n.videoId,
    ]);
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const lasting = lastingNotice;
  function arm(id) {
    cancel(timers.get(id));
    const item = entries.find((n) => n.id === id);
    const timer = schedule(
      () => remove(id, false),
      item?.action ? noticeMetrics.actionTimeout : noticeMetrics.infoTimeout,
    );
    timer?.unref?.();
    timers.set(id, timer);
  }
  function remove(id, remember = true) {
    const item = entries.find((n) => n.id === id);
    if (remember && item && item.kind !== "info")
      dismissed.set(id, signature(item));
    cancel(timers.get(id));
    timers.delete(id);
    entries = entries.filter((n) => n.id !== id);
    emit();
  }
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    all() {
      return entries.slice();
    },
    push(value) {
      const item = {
        kind: "info",
        ...value,
        id: value.id || `info:${++sequence}`,
      };
      if (dismissed.get(item.id) === signature(item)) return item.id;
      if (item.kind === "error") {
        const sameFailure = (n) =>
          n.kind === "error" &&
          ((item.cause && item.cause === n.cause) ||
            (!item.cause &&
              !n.cause &&
              (item.details || item.body) === (n.details || n.body)));
        const held = (n) => n.id.startsWith("status:") || n.id === "connection";
        if (!held(item) && entries.some((n) => sameFailure(n) && held(n))) return item.id;
        for (const n of [...entries])
          if (sameFailure(n) && n.id !== item.id && !held(n)) remove(n.id, false);
      }
      if (item.kind === "info" && !lasting(item)) {
        const twin = entries.find(
          (n) => n.kind === "info" && signature(n) === signature(item) && now() - n.created < noticeMetrics.repeatWindow,
        );
        if (twin) return twin.id;
        for (const n of [...entries])
          if (n.kind === "info" && n.id !== item.id && !n.action && !lasting(n)) remove(n.id, false);
      }
      const old = entries.find((n) => n.id === item.id);
      if (old && signature(old) === signature(item)) return item.id;
      cancel(timers.get(item.id));
      dismissed.delete(item.id);
      entries = [
        ...entries.filter((n) => n.id !== item.id),
        { ...item, created: now() },
      ];
      if (item.kind === "info" && !lasting(item)) arm(item.id);
      emit();
      return item.id;
    },
    hold(id) {
      cancel(timers.get(id));
      timers.delete(id);
    },
    release(id) {
      const item = entries.find((n) => n.id === id);
      if (item?.kind === "info" && !lasting(item)) arm(id);
    },
    remove,
    clear(id) {
      dismissed.delete(id);
      remove(id, false);
    },
    reconcile(items, prefix = "status:") {
      const ids = new Set(items.map((n) => prefix + n.id));
      for (const id of new Set([
        ...entries.map((n) => n.id),
        ...dismissed.keys(),
      ]))
        if (id.startsWith(prefix) && !ids.has(id)) this.clear(id);
      for (const n of items) this.push({ ...n, id: prefix + n.id });
    },
    dispose() {
      for (const timer of timers.values()) cancel(timer);
      listeners.clear();
      timers.clear();
      entries = [];
      dismissed.clear();
    },
  };
}
