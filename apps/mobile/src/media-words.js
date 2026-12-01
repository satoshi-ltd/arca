import { count } from "./format.js";

export const mediaWord = (item) => (item?.kind === "video" ? "video" : "photo");
const capital = (word) => word[0].toUpperCase() + word.slice(1);

export function mediaCount(items, alone = "") {
  const list = Array.isArray(items) ? items : [items];
  const videos = list.filter((item) => item?.kind === "video").length;
  const photos = list.length - videos;
  if (alone && list.length === 1) return `${alone} ${mediaWord(list[0])}`;
  return [photos && count(photos, "photo", "photos"), videos && count(videos, "video", "videos")].filter(Boolean).join(" and ") || count(0, "photo", "photos");
}

export function viewerWords(item) {
  const word = mediaWord(item);
  const title = capital(word);
  return {
    word,
    label: title,
    share: `Share ${word}`,
    details: `${title} details`,
    remove: `Delete ${word}`,
    dismiss: `Close ${word}`,
    failed: `This ${word} could not be displayed.`,
  };
}

export const positionLabel = (item, at, total) => `${capital(mediaWord(item))} ${at} of ${total}`;

export function missingLine(item, paused = false) {
  const word = mediaWord(item);
  return paused
    ? `This ${word} is not on this phone yet. Synchronization is paused; resume it to download this ${word}.`
    : `This ${word} is not on this phone yet. It appears once synchronization downloads it.`;
}

export function downloadingRow(items, paused = false) {
  const what = mediaCount(items);
  return paused
    ? { icon: "pause", title: `Paused · resume to download ${what}`, caption: "Previews appear once synchronization resumes." }
    : { icon: "download", title: `${what} still downloading`, caption: "Previews appear as each one reaches this phone." };
}
