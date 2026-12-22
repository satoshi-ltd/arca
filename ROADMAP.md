# Arca roadmap

Updated 2026-12-22 · Phase 1 release.

This is the task pool. [SPEC.md](SPEC.md) owns current state, contracts, operations and the design system; [CHANGELOG.md](CHANGELOG.md) records what each version shipped; [AGENTS.md](AGENTS.md) defines the autonomous workflow that consumes this file.

## How this file works

Every task is one entry that a single commit can finish, with fixed fields (decisions only need their question):

- **ID** — stable, never reused. Keep an existing ID when SPEC or the changelog cites it.
- **type** — `bug`, `feature`, `chore`, `ui` (a visual change whose proposal is a board on `design/proposals.html`), `verify` (evidence from a real device or environment), `deploy` (build, install or publish outside the repository) or `decision`.
- **owner** — `agent` (Claude can finish it in the repository and prove it with tests) or `maintainer` (needs a device, a native build, Atlas or Casa, credentials or a product choice).
- **priority** — `high`, `normal` or `low`. Within each section, order is priority, then position.
- **native** — the change includes Kotlin or Swift, so it runs only after a maintainer build; the loop ends it with its JavaScript and contract tests.
- **depends** — IDs that must finish first.
- **accept** — what proves it done. Agent tasks need evidence a test or command can show.

Lanes:

- **Queue** — approved agent tasks, in the order they will be done. Only the maintainer moves a task here, with two exceptions that enter at the top: a bug the maintainer reports, and a red pipeline on `main`.
- **In progress** — at most one agent task.
- **Needs maintainer** — decisions, and approved native work waiting for a build window.
- **Proposed** — ideas not yet approved, from the maintainer or from Claude, ordered by priority and then by effort (small, medium, large). Never worked on until approved; approving one is moving it to Queue.

A purely visual idea is not filed here as Proposed: its board in `design/proposals.html` is the proposal. Once the maintainer approves it, it enters Queue as a `ui` task with the board ID and `accept: the board`; when it ships, delete the task and the board. A task that mixes logic and a screen splits: the screen is board `UI-<TASKID>`, the logic stays under its ID and its accept says "the interface follows board UI-<TASKID>"; a board ID never equals a non-`ui` task ID. When a task ships, delete it and record it in the changelog and in the SPEC section it changes. Device evidence is never filed ahead of the code: a `verify` task is created only when its implementation has shipped and the maintainer has not yet checked it on a device.

## Queue

- **SYNC-SCOPE-SPELLING** — A change reported under another spelling of a synced name is still scanned
  `bug · agent · normal` · medium
  Found by the review of 0.9.58. A scope is matched to index rows without regard to letter case but scanned by its exact spelling, and `SyncWork.mark` does not normalise it to NFC: with `dir` dirty beside a synced `Dir`, an edit under `Dir` waits for the six-hour reconciliation, a hub deletion of `Dir/a.txt` arriving in that cycle is recorded without removing the file (which then comes back for everyone), and on macOS a deletion under a name the watcher reports decomposed is missed until that reconciliation. Accept: `mark` stores NFC, a scope is scanned under the spelling the disk holds, and the incoming-row loop rescans a path its scope covered only by folding; tests for the three cases.
- **VIDEO-RELINK-UPLOAD** — A replica does not upload a film again when its folder becomes a Movies & TV library
  `bug · agent · normal` · small
  Found by the 0.9.61 pipeline. After the hub marks a folder as a video library, a replica rescans with the new fingerprints while its index still holds the old hashes, so it proposes each film, the hub answers that it holds no object for that fingerprint (it reads the film in place), and the replica stages and uploads the whole film. Accept: the replica adopts the hub's fingerprint rows before proposing on a library-type change, and a test counts no upload.
- **MUSIC-CONTINUE-QUEUE** — Continue on desktop plays the episode inside its show
  `bug · agent · normal` · small
  Idea, from the 2026-12-19 UI review. The resume card's Continue and Start over, the show tile's play button and its ⋯ Continue call `musicStart` with a one-track queue, so Next is disabled and nothing follows; starting the same episode from its show page queues the show, and the phone's `resumeFrom` plays it in its show or album. Accept: those four entry points queue the episode's show (a long track's album) from that item, as its page does, with a test that Next is enabled after Continue.
- **SEC-ANDROID-EXPOSURE** — A phone-to-phone transfer does not clone the device
  `bug · agent · normal · native` · small
  Android 12+ copies app data in a device-to-device migration whatever `allowBackup` says, so the new phone starts with the old one's credential and device identity, and two phones then sync as one. Accept: a `<device-transfer>` exclusion in `dataExtractionRules`, pinned by the manifest test; the new phone pairs and syncs again from the hub.
- **SEC-IOS-HARDENING** — The iPhone's background sync can read its credential while the phone is locked
  `bug · agent · normal · native` · small
  The credential is stored `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so a background task that starts on a locked phone cannot load it and ends as failed. Accept: after-first-unlock, this device only, re-saved once, pinned by a test; in the same change `NSAllowsLocalNetworking` replaces `NSAllowsArbitraryLoads` (the native module already refuses plain HTTP outside verified addresses) and the config test pins it.
- **MOB-EXPORT-DEADLINE** — A large video's export is limited by stalls, not by total time
  `bug · agent · normal · native` · small
  iOS and Android give the whole export one 90 s deadline, so an original that needs longer (an iCloud download, a long 4K clip) never uploads. Accept: the deadline restarts on each chunk in Swift and Kotlin; the JS contract test covers the error codes.
- **NAT-IOS-HASH** — Native hashing on iOS
  `feature · agent · high · native`
  accept: a Swift `hashFile` using CryptoKit reads 1 MiB at a time off the main thread with the same storage check as Android's, and a JS test shows the native path is used instead of the JavaScript SHA-256 fallback in `files.js` (today every download verification, scan, album upload and preview check on iOS hashes in JavaScript and blocks the UI).

## In progress

_None._

## Needs maintainer

_None._

## Proposed

Ideas not yet approved, from the source audit of 2026-11-11 and later ones, reviewed against the code on 2026-11-18. The security model is sound as built: every `/v1` route passes one gate that refuses a missing or unknown credential, a player has an allow-list, every synced path passes `validPath`, the daemon listens on loopback unless told otherwise and the Docker image runs unprivileged. What stays here is what an intruder or a failing disk could really use; hardening against a hostile hub, against the owner's own files, or for a case that needs an unlikely coincidence is gone, because the hub and the owner's devices are the root of trust (SPEC §1, Single-owner trust). Unless an entry says reproduced or confirmed, its cause was traced in the code and not run, so its first step is the failing test its accept describes. Effort: small is one function and its tests, medium a few files or one subsystem, large a design change. No task in this lane is approved for implementation.

### Native — needs a build

Each ends with JavaScript and contract tests and needs a maintainer build; approve them together to share one.

- **NAT-TRANSFER-STREAM** — Phone transfers stream over one connection
  `feature · agent · high · native`
  Today every block and every API call opens a new connection, and each 1 MiB block is fsynced. Accept: `ArcaNetwork` downloads and uploads an object as a resumable stream (or windows up to the hub's `maxChunkBytes`) over a kept-alive connection, writes blocks without an fsync each and fsyncs once before the hash check; `replica.js` uses it when the binary has it and keeps 1 MiB blocks otherwise; contract tests with a mocked native module cover resume offsets, cancellation, the yield between turns and a failed verification.
- **NAT-REPLACE-ASYNC** — `replaceFile` leaves the JavaScript thread
  `feature · agent · normal · native`
  Importing or sharing a GB-size file flushes it all on the JavaScript thread. Accept: `replaceFile` runs its fsyncs and rename as an async native function on Android and iOS, `files.js` awaits it, and the recovery contract (a failure before the rename leaves the destination untouched) keeps its tests.
- **NAT-IOS-BACKGROUND-DOWNLOAD** — iPhone downloads continue in the background
  `feature · agent · normal · native · depends: SEC-IOS-HARDENING`
  accept: an iOS background `URLSession` keeps fetching a pending download into its partial file while the app is suspended; the next cycle verifies the hash before materializing, pause, Stop syncing and Erase cancel it, and no file reaches the working copy without the journal; JS tests cover the hand-off contract.
- **MOB-SLEEP-FADE** — The phone's sleep timer fades out before pausing
  `feature · agent · low · native`
  accept: `MusicService` gains a volume command (or a timed fade) and the phone's sleep timer ramps the player volume to silence over about 5 s before pausing and restoring it, as desktop does; reduced motion keeps the fade because it is audio; JVM and contract tests cover it.

### Security

- **SEC-DEV-DEPS** — The test and build tooling carries no known high advisory
  `chore · agent · low` · small
  Found by the hand audit of SEC-DEPS (2026-11-19): `undici` 7.29.1, pulled in by `jsdom` for the DOM tests, has high advisories (fixed from 7.31); it never ships. The mobile graph has three moderate `minimatch` advisories through Expo whose only fix is a breaking Expo downgrade, and the Rust graph was not audited because `cargo-audit` is not installed. Accept: the root dev lockfile updates `undici` with `npm audit --audit-level=high` exiting 0, validated with `validate-local`; the mobile and Rust findings are recorded here with their reason.
- **SEC-RUNTIME-CHECKSUMS** — The desktop's FFmpeg is current and pinned by a committed checksum
  `chore · agent · normal` · medium
  The desktop bundles `ffmpeg-static` (FFmpeg 6.1.1, December 2023), fetched without a checksum, and runs it on every probe, thumbnail and stream; the Docker image uses the distribution's package and is not affected. Accept: a maintained static build chosen at implementation, with a committed checksum per platform that `stage-runtime.js` and `verify-bundle.js` check (a test swaps a byte and the stage fails). Node keeps its official checksum file.

### Typing flow

- **UX-APPROVAL-OVER-PALETTE** — The sign-in approval waits for the palette and Quick Look to close
  `bug · agent · normal` · small
  The approval poll checks only `#dialog`, so the prompt can open over the open palette or Quick Look; the palette's document keydown then takes Enter (runs its own action behind the prompt, Allow never submits), against SPEC's "Other open modals take precedence". Accept: the poll waits while either is open, or the palette ignores keys from inside `#dialog`, with a test.

- **UX-PATH-FOCUS** — Path dialogs open on their field in the native app
  `bug · agent · normal` · small
  `pathInput` puts the picker button before the input, so Locate folder, Change folder location, Enable hub backup and a sync destination open on the button and a mouse-opened dialog ends with nothing focused, against SPEC's "it comes last in the tab order so a dialog still opens on its first field". Accept: the picker follows the input in the markup with its look unchanged, and a test shows each dialog opening on the path field.

- **UX-CODE-RETRY** — A rejected pairing code clears its cells and focuses the first
  `feature · agent · normal` · small
  The web login already does this; the desktop Connect/Reconnect dialog and the wizard's pairing step keep the stale digits, and the phone's pairing clears them with the keyboard down. On a reconnect, or back on the wizard step, the address is already filled yet focus lands on it rather than the code. Accept: on all three a wrong code clears and focuses the first cell; with the address filled the code has focus on open (SPEC's wizard "first field" becomes "first empty field").

- **UX-RENAME-SELECT** — Renaming selects the name, not the extension
  `feature · agent · normal` · small
  Desktop Rename file, Rename shared folder and Rename playlist, and Change hub address, select nothing, so behaviour differs between WebKit and WebView2 and `.jpg` gets typed over or kept by accident; the phone's Rename sheet opens with the keyboard down, caret at the end. Accept: desktop selects the name up to the last dot (a folder, a playlist or an address entirely); the phone's Rename and Change hub address sheets open focused with the same selection.

- **UX-MOBILE-RETURN** — The phone's Return key moves on or submits
  `feature · agent · low` · small
  Return only hides the keyboard in Pairing (address → code → name → Pair), Rename, Change hub address (no URL keyboard either), the share picker's New folder and a typed-name confirmation; the pairing name field does not capitalise words as Settings does. The playlist name sheet is the pattern: `returnKeyType` plus `onSubmitEditing` guarded by the same condition as the button. Accept: each field chains or submits only when its button would be enabled, pinned by tests.

- **UX-ERASE-FOCUS** — Erase this device opens on the typed-name field
  `decision · maintainer · low` · small
  SPEC gives Cancel focus on open; Delete shared folder, with the same kind of field, opens on the field. Erase stays disabled until the name matches, so focusing the field cannot erase by accident. Decide whether both match.

### Reliability — normal

- **LIBRARY-PROGRESS-DELTA** — A position saved anywhere does not resend the whole Movies & TV library
  `feature · agent · normal` · medium
  Idea, from 2026-12-21: the hub's library version hashes every title's position to the minute and the day, so while any device plays a video each replica and phone that polls gets the whole library again (1.6 MB of JSON for 222 titles and 715 episodes, about 360 KB gzipped) although only positions moved. Accept: a client holding the current titles receives only the changed positions, watched marks and Watch next, with tests that a position saved on one device costs another device a small answer.

- **TEST-TIMING-FLAKES** — Two tests that fail under a slow runner pass reliably
  `bug · agent · low` · small
  Seen on 2026-11-25, each passing on the next pipeline: `tests/mobile-replica.test.js` "the first cycle against a silent hub reports it offline at the client deadline…" (Ubuntu, 0.10.12: the second sync, every request delayed 100 ms against a 1 s client deadline, ended with the hub marked unavailable) and `tests/video-compatible.test.js` "a start inside a long group of pictures begins at the keyframe before it…" (Windows, 0.10.14: "Condition not reached" after 62 s). Accept: each cause is traced; a real defect is fixed with a test, a test-only timing margin is widened without hiding it.

- **TEST-SHARED-DOWNLOAD-LOAD** — The shared-download test does not depend on the machine's load
  `bug · agent · low` · small
  Seen once on 2026-11-25 in the local pre-push suite, passing alone and on the next two runs: `tests/mobile-replica.test.js` "identical files materialize from one download across snapshot pages after the first copy moved into place" counted two downloads of the shared object where it expects one, after 18 s where it normally takes 3. Unknown whether a turn that yields under load really downloads the object twice on a slow phone. Accept: the cause is traced; a real double download is fixed with a test that forces the yield, a test-only timing assumption is removed.

- **IOS-PICKER-DEADLINE** — A file picker that never returns does not hold the iPhone's sync
  `bug · agent · normal · native` · small
  Found by the review of MOB-SHARE-WAIT. On iOS the provider's copy happens inside the system document picker and the photo picker, awaited with no deadline while `picking` stops every sync; Android's copy has had the share's stall deadline since 0.10.13. Accept: both pickers' copies end with the stall message after the same deadlines and release `picking`, with a test; needs a native or picker-side progress signal.

- **HUB-SCAN-SAME-FOLDER** — A proposal does not wait for a full scan of its own folder
  `feature · agent · normal` · medium
  Found by the review of HUB-SCAN-LOCK. A hub folder's scan holds that folder, so during a restart scan or the six-hour reconciliation of a large folder its own proposals, and the phones' gallery requests for it, wait for the whole scan and replicas can still mark the hub unavailable for that folder. A control that waited a second also holds back new folder work behind that scan. Accept: with a full scan of a folder held open by a stubbed scanner, a proposal for a path in that folder completes, and the scan never records a deletion or an older version over what the proposal committed.
- **HUB-ASYNC-APPLY** — The daemon keeps answering while it writes a large file
  `feature · agent · normal` · large
  Accepting or pulling a file hashes it, copies it and fsyncs it synchronously on the main thread; hub reselection recovers every row with no yield. A 4 GB upload freezes the hub for about a minute on a hard disk: every device shows the hub unavailable and the Compose healthcheck fails. Measure it first on Atlas-like hardware with a real film; do it only if the freeze is confirmed. Accept: with a stubbed slow copy, `/v1/status` answers within a second while a row materializes and during hub reselection, and the journal and recovery tests keep passing. SPEC "Storage" changes with it.

### Interface and documents

- **MOB-UI-FIXES** — Five small phone defects
  `bug · agent · normal` · medium
  Android Back closes the Audio or Subtitles panel before the film; the Off position of a switch uses `line` (about 1.5:1) where desktop and SPEC §9 use `control` (3:1); the video player rotates on the nearly square Fold; the Photo uploads sheet shows no sign that a selected album is gone and Save is disabled without a reason; the player and photo viewer bars ignore the cutout and the gesture bar. Accept: `onRequestClose` closes an open panel first; `switchTrack` uses the control token with a 3:1 test in both palettes; a pure rotation rule skips the rotation under an aspect ratio of about 1.2 or on a wide layout; the album row reads "Unavailable" and the button carries its reason; a `layout.js` helper gives both bars their four margins, tested for portrait, landscape and the rotated player; the kit is regenerated.
- **DOC-KIT-DRIFT** — SPEC and the kit say what the code does
  `chore · agent · normal` · medium
  Stale SPEC sentences found by the audit: the tray's Now playing row (§4 against §9), the phone's Devices hub actions menu, gallery tile announcements, the Movies & TV search group, the Stream and Keep labels, the Playlists tab in Android Auto, the 2,000-entry folder listing, the one-time photo picks, and §4 Gallery's Deletion bullet, which names `/v1/delete-file` where the desktop uses `/v1/gallery/delete`. SPEC also gains the limits of iOS exposing the Documents tree to Files (an edit there syncs like any edit; deleting a synced folder's directory stops that folder). In the kit: `.kit-tray` re-declares production rules with drifted literals, the Fold's music pane draws the ⋯ only for a show, the unfolded Fold draws a centred search and preview panes the app shows only from 1100 dp, the Fold's History draws Conflicts and Deleted without their padding, and History with no filter draws deletions and conflict copies it never lists (desktop, phone and Fold), redrawn to what ships. From the 2026-12-19 UI review: SPEC §5 still gives Now playing "Go to album" where §9 and the code use artist and album links; SPEC gives the Fold Preview card "Open" where the code says View details; the kit's Fold Files leaves out the "Stop syncing on this device" card; File detail stats draw dividers the folder stats do not; the kit's Movies caption promises Show more after 60 where the grid is windowed; the kit's Search caption endorses round artist art that SPEC forbids; the kit's video offline caption promises a Retry the code never shows; the kit's Fold title drawing squeezes the hero's facts into a narrow column and wraps "Mark all episodes as watched" into a circle at the 760 px Fold width; the kit's paused palette still offers Sync now, which SPEC hides while paused. Accept: each sentence and drawing matches the shipped behaviour; `npm run design -- --check` and the design tests pass; no code changes.
- **UX-COPY-SWEEP** — Dialogs, confirmations and labels follow the copy rules
  `bug · agent · low` · medium
  Desktop: "Create a shared folder on hub <name>" and "Path on <name>" use the hub's configured name, "Stop syncing on this hub?" does not name the folder, Connect stacks three hints under one field, Restore says "rev" and "sha", a video in a gallery is called a photo, and a folder's "Last change" shows the last saved version after a deletion (rename it "Last saved version"). Phone: "Photos deleted" for one photo or a video, "Originals stay in Photos" in a folder with no linked album, "File renamed" and "Diagnostics copied" toasts against Quiet successes, Up next counts "tracks" for episodes. Deleting with history Off says it cannot be undone. The wording is part of the approval. Accept: each string follows SPEC's rules and is pinned by a string test; SPEC settles the hub-name rule, which §5 Offline contradicts; the kit pages match.

- **A11Y-MEDIA-FOCUS** — Library pages on desktop and web keep focus and announce themselves
  `bug · agent · normal` · medium
  Idea, from the 2026-12-19 UI review. Opening an album, artist, playlist, show, movie or TV show rebuilds `#content` without `announceView`: deep pages head with an `h2`, so `document.title` stays "music · Arca" and focus falls to `body`. In-place actions (episode watched toggle, poster quick-watched, Mark as watched, Continue, Remove from Continue) and background redraws (2 s download poll, 30 s positions reread) rebuild the page under the focused control. SPEC §9 Navigation: every view change sets the title and moves focus to the new `h1`. Accept: a deep page's title is its `h1` and opening it announces "Kind of Blue · Arca" with focus there; in-place actions refocus the same control or its row; background redraws wait while focus is inside `#content`, as Devices does; tests cover each path.
- **A11Y-SPOKEN-NAMES** — Screen readers hear the item and its state
  `bug · agent · normal` · medium
  Idea, from the 2026-12-19 UI review. Desktop: episode toggles read "Mark as watched", every track ⋯ reads "Track actions" (episodes too), and the History badge reads a bare number ("History 3"). Phone: History and Recent rows read only "View history for path", `MachineRow` sets a label on a view that is not `accessible` (iOS ignores it), the playing track row does not say playing, video episode rows leave the download state out of the label, and Search rows and photo cells open a sheet on long press with no custom action. Accept: names carry the item and state ("Mark “Pilot” as watched", "So What actions", "History, 3 conflicts", "brief.md, docs › notes, Deleted · recoverable, 14:02", "So What, Miles Davis, playing"); long-press sheets are also an accessibility action "More actions"; string tests pin each.
- **A11Y-MOB-SCREEN-FOCUS** — TalkBack starts at the title when a phone screen opens
  `bug · agent · normal` · small
  Idea, from the 2026-12-19 UI review. The only `setAccessibilityFocus` call is for the file menu; the stacked header renders Back, Search, ⋯ and Sync now before the title, so opening a folder or a file reads four controls before its name. Desktop moves focus to the new `h1`. Accept: changing tab and opening a folder or file detail sets accessibility focus on the header title on phone and Fold, with a source-contract test; nothing moves visually.
- **SEARCH-LANDS-ON-EPISODE** — A desktop search hit on an episode opens its season
  `bug · agent · normal` · small
  Idea, from the 2026-12-19 UI review. The palette opens a TV hit with the show only, so `videoShow` picks the next-up episode's season and the searched episode may be off screen; a Kids movie opens with the Movies tab remembered. The phone passes the episode and the Kids tab. SPEC Search: Enter lands where the result lives. Accept: an episode hit opens its own season with the row marked (`aria-current` and the found tint) and a Kids title opens from Kids, with tests.
- **A11Y-REDUCED-MOTION** — Every desktop and web animation respects reduced motion
  `bug · agent · normal` · small
  Idea. `style.css` has 21 animations and 14 transitions but only five `prefers-reduced-motion: reduce` blocks (busy marks, the brand draw, notices, music bars, video bars); the JS `animate` helpers already check it. Sliding, scaling and looping CSS motion still plays for someone who asked the system for less. Accept: under reduced motion every CSS animation and transition is removed or reduced to an opacity change of at most `--motion-fast`, with a test that scans `style.css` for animations and transitions outside such a rule; SPEC §9's motion section says so.

## Later phases

- **PHOTO-PLACES** — Search Arca finds photos by place ("hua hin", "thailand", "tailandia")
  `feature · agent · low`
  accept: the hub reads GPS during gallery indexing and stores only a place label and a folded search text (city, district, province, country), never coordinates; names come from a bundled offline GeoNames extract (CC BY, attributed; no cloud geocoding, no new npm dependency), including Spanish and English alternate names for countries and first-level regions; existing photos re-index once; Search Arca gains a Places group (one row per place with its count, opening the gallery filtered to it) on desktop, web and phone, offline on the phone from the synchronized labels; photos without GPS are explained in the empty result; tests cover lookup (Hua Hin, open sea, antimeridian, invalid coordinates), indexing with and without GPS, and the three queries on hub and phone. Feasibility: GPS read 0.17 ms per photo, a dataset of about 2.5 MB plus alternate names, grid lookup about 13 µs.
- **MUSIC-CAR-SEARCH** — Search and voice requests in the car
  `feature · agent · low · native`
  accept: `MusicService` answers library search and "play … on Arca" voice requests by title, artist and album over the published library, and plays the best match; JVM tests cover the matching. Today search commands are not offered.
- **MOB-MUSIC-IOS** — Music playback on iPhone
  `feature · agent · planned after Expo SDK 58`
  accept: AVPlayer-based playback in `arca-network`'s Swift side with lock-screen controls and the same queue and library screens as Android.
- **MUSIC-CARPLAY** — Arca on CarPlay
  `feature · maintainer · planned after Expo SDK 58`
  accept: the `com.apple.developer.carplay-audio` entitlement granted (request it early at developer.apple.com/contact/carplay), the app on Expo SDK 58's scene lifecycle, a CarPlay scene with list, tab bar and Now Playing templates serving the same roots as Android Auto (Artists, Albums, Recent); proven on the CarPlay Simulator and in a car.
- **DESK-MUSIC-NATIVE** — Native Now Playing and media keys on desktop
  `feature · agent · planned for phase 3`
  accept: the desktop app reports the playing track to macOS Now Playing and the Windows media overlay and answers hardware media keys through a Tauri command; gapless playback and ALAC on Windows only if a native engine is adopted.
- **WEAR-META-GLASSES** — Arca on Meta glasses without a display (Ray-Ban Meta Gen 3)
  `feature · maintainer · native · re-checked weekly`
  Music already reaches the glasses as a Bluetooth headset, and the temple touchpad drives Arca's media session once Arca is playing (confirmed by the maintainer on 2026-12-19); this entry is what goes beyond that. State on 2026-12-18: Meta's Wearables Device Access Toolkit 1.0 (rolling out since 2026-09-30, Kotlin through Maven Central) extends a phone app with the glasses' camera, microphone and open-ear audio; display UI is only for Ray-Ban Display. Not offered yet: starting an app by voice ("Hey Meta, open …", announced as in development), and joining the assistant's music sources ("Hey Meta, play …" serves only Meta's partners such as Spotify). Apps outside the store install in Developer Mode, enough for a personal app; full access depends on the country. Implementable today: photos and video from the glasses' camera saved straight into an Arca folder; voice commands only while Arca holds an active session. Until then, a linked photo album with the glasses' imports already uploads them. Each week check developers.meta.com/wearables (FAQ, blog, toolkit changelog) for voice invocation, media-source or background capabilities and update this entry. Accept for a first step: once the maintainer chooses one capability, a board or task with its native build and Meta developer registration.
- **P3-I18N** — Localization
  `feature · agent · planned for phase 3`
  accept: strings in catalogs for Tauri, Expo and the shared web frontend; language selection; localized dates, numbers and sizes; dialogs, errors, tray menus and notifications; user content is never translated. English-only through phases 1 and 2.
