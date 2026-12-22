export const offlineHistory = (title) => ({
  icon: "wifi-off",
  title,
  text: "Offline. Connect to the hub to load its history.",
});
export function historyEmpty({ offline, filter, hasFolder }) {
  if (offline) return offlineHistory("No saved history");
  if (filter === "conflicts")
    return {
      icon: "conflict",
      title: "No conflicts",
      text: "Nothing needs your decision.",
    };
  if (filter === "deleted")
    return {
      icon: "trash",
      title: "No deleted files",
      text: "No file has been deleted here.",
    };
  if (hasFolder)
    return {
      icon: "history",
      title: "No changes in this folder",
      text: "Nothing has changed here yet.",
    };
  return {
    icon: "arca",
    title: "No history yet",
    text: "Changes to your files appear here.",
  };
}
