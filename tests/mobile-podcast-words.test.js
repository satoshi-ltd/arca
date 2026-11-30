import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file) => fs.readFileSync(new URL(`../apps/mobile/src/${file}`, import.meta.url), "utf8");
const music = read("MusicLibrary.jsx");
const now = read("NowPlayingPage.jsx");

test("a show page says Continue and starts the episode in progress", () => {
  assert.match(music, /const resume = show \? showResume\(show, library, positions\) : null;/, "the page resumes the episode its tile resumes");
  assert.match(music, /\{ track: resume\.track, index: tracks\.indexOf\(resume\.track\.id\), position: isCurrent\(\{ track: resume\.track \}\) \? null : resume\.row\.position \}/, "the loaded episode is toggled, not restarted");
  assert.match(music, /menuLabel="Show actions"\s+episodes\s+show=\{show\}/);
  assert.match(music, /label=\{resume \? "Continue" : "Play"\}\s+icon="play"\s+onPress=\{\(\) => play\(context, start\.track, false, start\.index, start\.position\)\}/);
});

test("episodes are named as episodes and Now playing draws the podcast glyph", () => {
  assert.match(music, /const rowActions = \(track\) => \(track\?\.podcast \? "Episode actions" : "Track actions"\);/);
  assert.doesNotMatch(music, /"Track actions"\s*\}|accessibilityLabel="Track actions"/);
  assert.match(music, /rows\.some\(\(row\) => row\.track\?\.podcast\) \? "Show more episodes" : "Show more tracks"/);
  assert.match(music, /accessibilityLabel=\{track\?\.podcast \? "Next episode" : "Next track"\}/);
  assert.match(music, /track\?\.podcast \? "Unknown episode" : "Unknown track"/);
  assert.match(now, /icon=\{podcast \? "podcast" : "album"\} \/>/);
  assert.match(now, /podcast \? "Previous episode" : "Previous track"/);
  assert.match(now, /podcast \? "Next episode" : "Next track"/);
  assert.match(now, /podcast \? "Nothing after this episode\." : "Nothing after this track\."/);
});

test("a library whose contents are not known yet does not call itself music", () => {
  assert.doesNotMatch(music, /"Loading music"|artists and albums after the next sync|"No music on this phone yet"/);
  assert.match(music, /title="Nothing to play on this phone yet"/);
});
