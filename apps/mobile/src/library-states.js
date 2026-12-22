import { errorNotice } from "../../desktop/src/notice-contract.js";

const KINDS = {
  photos: {
    icon: "image",
    offline: () => "Photos from this folder appear here once they have downloaded.",
    reading: "Photos appear as this folder is read.",
    empty: ["No photos yet", "Photos added to this folder appear here."],
  },
  audio: {
    icon: "music",
    offline: (hub) => `This library appears once ${hub} answers.`,
    reading: "Albums appear as their tags are read.",
    empty: ["No music on this phone yet", "Tracks and episodes appear here as this folder finishes syncing."],
  },
  video: {
    icon: "clapperboard",
    offline: (hub) => `This library streams from ${hub}; join your home network or Tailscale to watch.`,
    reading: "Movies and shows appear as their files are read.",
    empty: ["No videos yet", "Movies, shows and other videos added to this folder appear here."],
  },
};

export function libraryState(kind, state, { hubName = "your hub", error = "" } = {}) {
  const words = KINDS[kind];
  if (state === "failed")
    return {
      icon: words.icon,
      title: "Library unavailable",
      text: "Could not read this library. Try again.",
      hint: error ? errorNotice(error, { hubName, hubOnly: true }).body : "",
      retry: true,
    };
  if (state === "offline")
    return {
      icon: words.icon,
      title: "Nothing saved on this phone",
      text: `You are offline. ${words.offline(hubName)}`,
      retry: true,
      devices: true,
    };
  if (state === "reading") return { icon: "arca", title: "Reading this library", text: words.reading };
  return { icon: "arca", title: words.empty[0], text: words.empty[1] };
}
