import { isHubUnreachable } from "../../desktop/src/notice-contract.js";
import { parseTrackNode } from "./music-library.js";

export const GENERIC_TRACK_ERROR = "This track couldn’t be played.";

const hubAway = (hubName) => (hubName ? `Hub ${hubName} unreachable` : "Hub unreachable");

export function hubFailure(error, hubName = "") {
  if (isHubUnreachable(error)) return hubAway(hubName);
  return String(error?.message || error || "");
}

export function playingNoun(track, id) {
  if (track) return track.podcast ? "episode" : "track";
  return parseTrackNode(id)?.context?.startsWith("show:") ? "episode" : null;
}

export function playbackError(state, { podcast = false, noun = podcast ? "episode" : "track", streamed = false, reachable = true, hubName = "" } = {}) {
  const raw = state?.error;
  if (!raw) return "";
  if (streamed && (raw.replace("'", "’") === GENERIC_TRACK_ERROR || isHubUnreachable(raw)))
    return reachable ? `Couldn’t stream this${noun ? ` ${noun}` : ""} from ${hubName || "your hub"}.` : hubAway(hubName);
  if (!noun) return /\btrack\b/.test(raw) ? "Couldn’t play this." : raw;
  return noun === "episode" ? raw.replace(/\btrack\b/g, "episode") : raw;
}

export const loadedIn = (state, settled, tracks) =>
  !!state?.id && !state.ended && settled === state.id && tracks.includes(parseTrackNode(state.id)?.track);

export const loadingControl = (state) => !!state?.buffering && !state.error && state.playWhenReady !== false;
