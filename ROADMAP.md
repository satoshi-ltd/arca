# Arca roadmap

Updated 2026-12-17 · Phase 1 release.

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

- **MOB-SYNC-TRACE** — The phone keeps a trace of why each sync ended
  `bug · agent · high`
  Reported 2026-12-16: on the Fold, sync stays idle for long stretches, and with photos pending upload it turns erratic after a photo is deleted in the system gallery. Nothing on the phone records why a cycle ended, so the cause cannot be read from the device or from the code alone. Accept: `replica.js` and `gallery.js` append one line per cycle end (how it ended: complete, more work, yielded, suspended, watchdog, hub unreachable, error), per folder turn that failed or yielded, per photo-library scan page (sort, offset, assets, changed) and per photo that failed, was released or went back to pending, each with the time, the folder ID, the error code and message and no file contents, credential or photo bytes; the trace is a bounded ring in app storage that a development build also mirrors to the console, so `adb logcat` shows it; tests cover the bound, what is left out and one line per exit path.

## In progress

_None._

## Needs maintainer

_None._

## Proposed

Ideas not yet approved, from the source audit of 2026-11-11 and later ones, reviewed against the code on 2026-11-18. The security model is sound as built: every `/v1` route passes one gate that refuses a missing or unknown credential, a player has an allow-list, every synced path passes `validPath`, the daemon listens on loopback unless told otherwise and the Docker image runs unprivileged. What stays here is what an intruder or a failing disk could really use; hardening against a hostile hub, against the owner's own files, or for a case that needs an unlikely coincidence is gone, because the hub and the owner's devices are the root of trust (SPEC §1, Single-owner trust). Unless an entry says reproduced or confirmed, its cause was traced in the code and not run, so its first step is the failing test its accept describes. Effort: small is one function and its tests, medium a few files or one subsystem, large a design change. No task in this lane is approved for implementation.

### Native — needs a build

Each ends with JavaScript and contract tests and needs a maintainer build; approve them together to share one.

- **NAT-IOS-HASH** — Native hashing on iOS
  `feature · agent · high · native`
  accept: a Swift `hashFile` using CryptoKit reads 1 MiB at a time off the main thread with the same storage check as Android's, and a JS test shows the native path is used instead of the JavaScript SHA-256 fallback in `files.js` (today every download verification, scan, album upload and preview check on iOS hashes in JavaScript and blocks the UI).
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

### Security — native

- **SEC-ANDROID-EXPOSURE** — A phone-to-phone transfer does not clone the device
  `bug · agent · normal · native` · small
  Android 12+ copies app data in a device-to-device migration whatever `allowBackup` says, so the new phone starts with the old one's credential and device identity, and two phones then sync as one. Accept: a `<device-transfer>` exclusion in `dataExtractionRules`, pinned by the manifest test; the new phone pairs and syncs again from the hub.
- **SEC-IOS-HARDENING** — The iPhone's background sync can read its credential while the phone is locked
  `bug · agent · normal · native` · small
  The credential is stored `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so a background task that starts on a locked phone cannot load it and ends as failed. Accept: after-first-unlock, this device only, re-saved once, pinned by a test; in the same change `NSAllowsLocalNetworking` replaces `NSAllowsArbitraryLoads` (the native module already refuses plain HTTP outside verified addresses) and the config test pins it.

### Phone review — 2026-11-30

Found reviewing the phone after the stray "Working…" row in sheets. Items marked SPEC break a contract SPEC already states.

- **MOB-DISMISSED-BLANK** — Dismissing an inline error never leaves an empty tab
  `bug · agent · normal` · small
  Recent, History and a file's versions render only the error card when loading failed; its × leaves a blank body. Devices keeps "Loading devices" forever after a failed `/v1/machines` (beside "No saved devices"), or when the connection is not linked. Accept: an empty state with Retry replaces the dismissed error; the skeleton only while loading.

- **PODCAST-WORDS-REST** — The last track wording on episodes, and desktop's Continue episode
  `bug · agent · low` · small
  Deleting an episode on the phone says "Track deleted" and the iPhone show page says "Open a track"; desktop's show Continue picks the newest-dated episode with a position, while its tile and the phone pick the most recently played. Accept: episode wording on both notices; desktop Continue uses the tile's choice, with tests.

- **MOB-EPISODE-MENU** — An episode's ⋯ offers what an episode needs
  `decision · maintainer · normal` · small
  Episodes lead with Add to playlist… (SPEC currently requires it on every track) and have no Mark as played, which Movies & TV episodes have; finished episodes look unplayed. Decide: drop Add to playlist for episodes, add a played state and Mark as played/unplayed; then a board.

- **MOB-QUIET-DISABLE** — Nothing is dimmed without a reason
  `bug · agent · normal` · small
  Video Download, Cancel download, Remove from this device and Details dim on any running action though they never use `run()` (music's do not); notice actions (Retry now, Undo, Open, Resume), the hub ⋯, View history and not-selected folder rows dim on any action; iPhone Continue/Start over dim with no note; the mini player's Next is disabled but looks live while Now playing keeps it enabled; Add to playlist rows ignore taps silently when locked. Accept: navigation and non-`run` actions never lock; a needed lock shows its reason.

- **MOB-DOWNLOAD-FEEDBACK** — Download actions report failure and scale
  `bug · agent · normal` · small
  Audio and video download actions close the sheet and swallow `add`/`removeMany` failures; a whole show or artist Download gives no count. Accept: a failure notice naming the item; a collection download says how many it queued.

- **MOB-GLYPH-COLUMN** — Streamed-library rows keep a fixed download column
  `decision · maintainer · low` · small
  `DownloadGlyph` returns null without state, so durations and ⋯ zig-zag in a streamed album; desktop keeps the column. Decide whether the phone matches; then a board.

- **MOB-SHOW-COUNTS** — Show and playlist status agree with what is on the phone
  `bug · agent · low` · small
  `showSummary` counts episodes not on the phone while albums say "N of M on this phone"; a pending playlist entry's ⋯ offers Add to playlist… and Delete… for a track that cannot play; a missing track reads "Not in this folder" while downloading; Storage shows "Unknown free" while still measuring. Accept: wording from the row's state, with tests.

- **MOB-RAW-OFFSETS** — Media badges use spacing tokens
  `chore · agent · low` · small
  `continuePlay`, `newPill`, `videoWatched`, `videoSaved` and `progressLine` use raw 6/8/2 offsets; move them to `sp` or named geometry.

### UI/UX review — 2026-12-01

An adversarial read of every desktop, web and phone screen after v0.10.23. Each entry was traced in the code with file and line; the top ones were rechecked by hand. Nothing here was run on a device. Items marked SPEC break a contract SPEC already states.

#### High

- **MOB-TRACK-UNSYNCED** — Deleting a track never promises a restore that cannot happen
  `bug · agent · high` · small
  `deleteTrack` always says History can restore it; Delete file and Delete playlist first check `hasUnsyncedContent` and say it cannot be undone. A track added or edited while offline or paused and then deleted is lost after a dialog that promised otherwise. Accept: the unsynced flag reaches `deleteTrack` and its copy says it cannot be undone, with tests.

#### Normal

- **DESK-FILE-STAYS** — Renaming a file keeps you on that file
  `bug · agent · normal` · small
  After Rename or Delete from History the app jumps to the folder at whatever subfolder was browsed last. Accept: after renaming `a/b.txt` to `c.txt` the detail shows `a/c.txt`; after Delete the browser shows `a`, or History when that is where it came from.

- **MOB-MEDIA-BACK-SELECTION** — Android Back clears a photo selection before it leaves the gallery
  `bug · agent · normal` · small
  The Back handler never checks `photoSelection`, so Back with 60 photos picked leaves the folder and loses them. Accept: with an active selection Back clears it and keeps the folder open.

- **MOB-MEDIA-SELECT-UNSYNCED** — Selection mode only accepts photos that can be deleted
  `bug · agent · normal` · small
  Long-press requires a hub revision, but taps in selection mode toggle any tile; a batch containing an unconfirmed photo fails after confirmation with "Refresh the selected photos before deleting", which refresh cannot fix. Accept: a tap on a tile without `rev` during selection leaves the selection unchanged.

- **MOB-MEDIA-VIEWER-SEQUENCE** — The phone viewer swipes through the whole timeline and counts every item
  `bug · agent · normal` · medium
  The viewer holds only rows already paged in: it reads "1 of 120" in a 5,000-photo gallery and jumps from a month's 60th row to the next month. Accept: swiping past the last loaded row of a month with more rows requests its next page; the counter uses the month totals.

- **MOB-MEDIA-RAIL-A11Y** — A screen reader can reach the date rail, and density changes are announced
  `bug · agent · normal` · small
  The rail unmounts 1.5 s after a scroll and the density pill is silent, also through the accessibility actions. Accept: with a screen reader on the rail renders without a scroll; a level change announces "Years".

- **MOB-ALBUM-BACK** — Back in "Choose albums" returns to Photo uploads with the picks kept
  `bug · agent · normal` · small
  The album checklist draws its own Back and the sheet has no `onBack`, so Android Back, the scrim or the grabber close the whole sheet and lose the selection (IncomingShare already does this right). Accept: Back from the checklist returns to the form with the ticked albums.

- **MOB-HISTORY-A11Y** — History and Recent rows speak their state
  `bug · agent · normal` · small
  Rows are labelled "View history for <path>", hiding Deleted, Conflict copy, size, folder and time. Accept: a deleted row's label includes "Deleted" and a conflict row's "Conflict".

- **MOB-SEARCH-STREAMED** — Search is offered when the phone only streams libraries
  `bug · agent · normal` · small · SPEC
  `searchable` needs a selected folder, although search covers streamed video libraries and SPEC puts search in every folder header. Accept: with no selected folder and one streamed library, Search renders.

- **MOB-HISTORY-STALE** — History refreshes while you watch it
  `bug · agent · normal` · small
  The History effect ignores `status.last` (Recent and Devices do not), and a resolved conflict says "Refresh History." for a control that does not exist. Accept: a `status.last` change refetches page one keeping what is shown; the message reads "This conflict is already resolved."

#### Low

- **MOB-MEDIA-VIEWER-A11Y** — The phone viewer and video player announce what is on screen
  `bug · agent · low` · small
  Every viewer page is labelled "Photo"; the hidden bar and filmstrip stay in the accessibility tree; Up next auto-advances without a live region (desktop has `role="status"`) and words it differently. Accept: a page label equals `tileLabel(item)`; the hidden bar is hidden from accessibility; Up next is a polite live region.

#### Decisions

- **DESK-KEEP-BOTH** — Does "Keep both" resolve a conflict?
  `decision · maintainer · normal`
  Keep both records nothing (SPEC), so the conflict stays in the sidebar count, the tray and the folder notice; the only way out is deleting or editing the copy. Decide: Keep both records a resolution without writing content, or the button goes since it equals Cancel.

- **MOB-SHARE-DISMISS** — Does a stray tap discard files shared into Arca?
  `decision · maintainer · normal`
  The Save sheet discards the temporary copies and typed names on a scrim tap or grabber drag, as SPEC says every sheet dismisses. Decide: this sheet closes only through Close or Back, or asks first when it holds items.

- **MOB-SHEET-BUSY-TRAP** — Can a working sheet be closed?
  `decision · maintainer · low`
  SPEC §9 says both "closing detaches the submission" and "busy operations disable all of them"; the phone does the second, so Change hub address to an unreachable host holds the sheet for probes of up to 10 s each. Decide one rule.

- **UX-DELETED-RECOVERABLE** — What does a deleted row promise?
  `decision · maintainer · low`
  "Deleted · recoverable" appears on phone and desktop even when retention is Off or past its window. Decide: retention-aware wording or plain "Deleted".

- **MOB-TAB-RETAP** — Does tapping the active tab go back to its root?
  `decision · maintainer · low`
  Tapping Folders inside a folder does nothing. Decide whether a re-tap returns to the list.

- **DESK-SIGNOUT-NATIVE** — Can a desktop hub sign out its web sessions?
  `decision · maintainer · low`
  The Browser session section renders only on the web, though `logout-all` has an unreachable native branch. Decide: show "Sign out all browsers…" on a native hub, or remove the branch.

### Design review — 2026-12-17

A look at every screen: desktop and web run for real with sample files, in both themes and at three widths; phone, Fold and Android Auto from the design kit and the code. The visual ideas are boards (UI-HISTORY-BURSTS, UI-FOLDER-PEEK, UI-MOB-FOLDER-GLANCE, UI-DESK-FILES-COLUMNS, UI-DESK-ONE-HEADER, UI-ARTISTS-ONE-LIST, UI-FIRST-LABEL); here are the defects and the logic.

- **DESK-LOOK-FIXES** — Seven small desktop and web defects
  `bug · agent · normal` · medium
  Seen in the running interface. (1) Regular buttons measure 36 px where SPEC says 32, because their padding and line add up to more than `--control-height`; next to the star or a selector the difference shows. (2) On a movie's or a show's page in the light theme the ⋯ (Movie actions, Show actions) is ink on the dark backdrop, almost invisible. (3) `.detail-side` scrolls and clips its cards, so the last one loses its bottom edge and all lose the ring at the sides. (4) At 760 px and below History hides the folder and the time of every row. (5) On a replica, Files never shows when a file changed: `browsePage` reads the date from `revisions`, which a replica does not have. (6) The page title sits at 27 px in Folders and 24 or 25 in Devices, History and Settings, so it moves between tabs. (7) In the playing track's row the progress bar pushes the artist's name above the line of the other columns. Accept: each one is fixed with a test that fails without it (the style ones as contracts over `style.css`, the replica's date against a real replica), and the kit pages match.

- **HISTORY-BURSTS** — The hub groups the changes that arrive together
  `feature · agent · normal` · medium · SPEC
  Idea. `/v1/activity` returns 50 loose versions, so importing 109 photos fills more than two pages with the same folder and minute, and a client cannot group what it has not loaded. Accept: History asks for groups, with no filter and under Deleted, and gets one entry (folder, device, kind, count, total size, first and last revision, up to 12 image files for the strip) when three or more consecutive rows of that answer share folder, device and kind with at most ten minutes between them; a row the filter leaves out neither splits a group nor is counted in it; under Conflicts, in a folder's Recent and in its conflicts card the answer stays as it is today; a page counts entries and never cuts a group; a group's files are read with the same filter, folder and device inside its revision range, 50 at a time; a replica's and a phone's saved History keep the groups offline; tests cover two devices writing at once, a group longer than a page and a deletion in the middle; the interface follows board UI-HISTORY-BURSTS.

- **FOLDER-PEEK** — Each media folder knows its newest images on this device
  `feature · agent · low` · medium · SPEC
  Idea. What the Folders list reads today has no images, so the strip needs its own data. Accept: for a gallery, an audio library and a Movies & TV folder the daemon and the phone answer with the keys of up to six newest photos, covers or posters already on this device, without asking the hub and without reading the folder on every refresh; a folder with fewer than two answers none; deleting or ignoring a file takes its image out of the strip; tests cover an offline replica and a folder still downloading; the interface follows board UI-FOLDER-PEEK.

### App review — 2026-12-16

A read of the phone, desktop and web apps at v0.10.32, after the transfer fixes. Each entry was traced in the code; those marked measured also come from the S24's system log or the hub's records. Nothing was run to reproduce the rest. The one purely visual idea is a board (UI-TEXT-SWAP).

#### High

- **MOB-NOTICE-WITHDRAW** — A notification goes away when its problem does
  `bug · agent · high` · small
  Measured: "Synchronization of podcasts stopped" stayed posted for hours with its first time. `publishConditions` forgets a condition that ended but never dismisses the delivered notification; only Erase this device does. After three failed tries the folder also keeps its older stored issue, so the text can name an earlier cause. Accept: a condition that ends dismisses its notification, also after a restart, and the stored issue is the latest cause, with tests.

- **MOB-SYNC-NOW-ENDS** — Sync now and the pull finish with the round they asked for
  `bug · agent · high` · medium · SPEC
  During a run `sync()` returns the whole run's promise, which loops while any folder has work, so the header button and the pull indicator spin for as long as another folder downloads. Accept: with a focus download still going, a forced sync's promise for the caller resolves after the next round, and both indicators use it.

- **MOB-CONFLICT-WAIT** — Restore selected is sent at once and fails only for its own reasons
  `bug · agent · high` · small
  `chooseConflict` waits for `r.sync()` and throws on `r.error` before it sends the choice: during a long download the sheet stays busy, and another folder's error refuses it. The hub already checks both revisions and the desktop sends first. Accept: with a sync that never settles, or another folder's error set, the choice is posted; a sync follows.

- **DESK-VIDEO-KEYS** — Space never closes a film, and going back cancels Up next
  `bug · agent · high` · small · SPEC
  The player opens with focus on Back and lets Space through to any focused button, so Space right after opening closes it. The Up next countdown never rechecks the position: rewinding to hear the last scene still jumps to the next episode. Accept: Space with Back focused pauses with the player open; a seek before the last 30 s hides the card and it returns when due.

- **DESK-VIEWER-PAGING** — The desktop photo viewer reaches the whole gallery and keeps its place after a search
  `bug · agent · high` · medium · SPEC
  Previous and Next come only from tiles already loaded, so Next stops at the last one. Opened from Search, newer photos load behind the viewer and shift its saved indexes, so Next can open an unrelated photo. Accept: with 130 photos Next from the 60th opens the 61st; with a newer page loaded behind an open photo, both neighbours and the closing tile are its own.

#### Normal

- **MOB-REOPEN-RESCAN** — Coming back to Arca does not hold the queue for a scan of every folder
  `bug · agent · normal` · medium
  Measured: after 14 minutes away the app spent about 12, 21 and 50 s in three folders with no transfer and the JavaScript thread busy. Returning after ten minutes (`INACTIVE_RESCAN_MS`) clears every folder's inventory, and each is scanned before the round goes on. Why a two-file folder takes 12 s is not known. Accept: first a measurement of one scan by step on a device; then uploads already due start before the rescans, and the costliest step it shows is fixed with a test that counts its calls.

- **MOB-PROGRESS-OWN-FILE** — The outline and the notification describe the file in hand
  `bug · agent · normal` · small · SPEC
  `progress` is cleared only when a cycle ends, so the next folder's row draws the previous folder's last file, and a video being exported sits at the previous photo's 100%. Accept: progress is empty at the start of a turn and after each file, the row shows the busy tile and the notification its indeterminate bar.

- **MOB-PLAYING-LINKS** — Artist, album and show in Now playing open their screen from every tab
  `bug · agent · normal` · small · SPEC
  `openPlaying` never goes to the Folders tab and looks only among synced folders: from Devices, History or Settings nothing opens, nor for a streamed library. Accept: from Settings, and for a streamed library, each link lands on its screen.

- **MOB-PAIR-AGAIN** — "Pair again" opens the pairing form and stays until it is done
  `bug · agent · normal` · small
  The card and the system notification open Settings, but the form is in Devices, and the card vanishes at the next scheduled sync. Accept: both open Devices; the condition survives a sync without a connection and clears on pairing; the last hub address is filled in.

- **MOB-NOTICE-COLD-START** — A folder's notification opens that folder after Android closed Arca
  `bug · agent · normal` · small · SPEC
  The saved tap goes to the first listener, which exists before the folders load, so the app lands on Folders. Accept: a tap received before the folders load is kept and opens its folder when they arrive.

- **MOB-IMPORT-FEEDBACK** — Add files, Add photos and Export folder show progress and how they ended
  `bug · agent · normal` · medium · SPEC
  Each closes its sheet and works in silence while other actions are refused; Export never says where it finished. Accept: a notice with "n of N" while files copy and "Exported to <folder>" at the end; album picks release the lock once journaled.

- **MOB-LAST-SYNC** — What does "Last sync" mean on a phone that always has something left?
  `decision · maintainer · normal`
  Measured: until the evening of 2026-12-16 the S24 reported 2026-10-20 as its last sync although it had transferred files all that day, because the date is saved only when no folder has work left. Decide: keep it, or record it when a round leaves every folder checked and only a long download continues.

- **DESK-GALLERY-RECHECK** — A date jump or the next page is never dropped while the gallery rechecks itself
  `bug · agent · normal` · small
  `seekMonth`, `state.load` and `loadNewer` return silently while `refreshGallery` re-reads every loaded page, and nothing retries them. Accept: with a recheck held open, a rail release lands on its month and reaching the bottom loads the next page without another scroll.

- **DESK-EPISODE-RESUME** — The next episode in the queue starts where you left it
  `bug · agent · normal` · small
  Tapping an episode resumes it; Next, Previous and the automatic advance start at 0 and then overwrite the saved position on every device. Android's queue looks the same and would be a separate native task. Accept: with a position saved on episode 2, the end of episode 1 and Next both start there; songs still start at 0.

- **DESK-PREVIEW-EPOCH** — Photos keep loading while an episode plays
  `bug · agent · normal` · small
  Almost every POST clears the gallery cache, including the position an episode saves every 15 s, so previews in flight come back empty and draw a broken image. Accept: a POST to `/v1/audio-position` leaves pending previews and stored pages alone; content changes still clear them.

- **DESK-SEARCH-ERROR** — A failed search says so and offers Retry
  `bug · agent · normal` · small
  The palette turns any error into "No matches for …", which reads as a file that does not exist; the phone already fixed this. Accept: a rejected `/v1/search` shows an error with Retry, and a failed Show more keeps the rows already listed.

- **DESK-VIDEO-CONNECTION** — A lost connection is not called an unsupported format, and Play tries again
  `bug · agent · normal` · medium
  An unrecognised failure of `/v1/video/compatible` ends playback with the format message, and after a second network error Play acts on the failed element. Accept: a transport error shows a connection message with Try again inside the player, Play asks for a new source at the same point, and a real 415 keeps the format message.

- **DESK-DEAD-BUTTONS** — Copy on an error's details and New code after a failed pairing code work
  `bug · agent · normal` · small · SPEC
  The notice's Copy uses `navigator.clipboard` directly, which a web admin over plain HTTP does not have; New code gets its handler only after the first code arrives. Accept: without `navigator.clipboard` Copy still copies; with the first `/v1/pairing` rejected New code requests another.

- **DESK-REPAINT-FOCUS** — A timed repaint never closes a menu or takes the keyboard focus
  `bug · agent · normal` · small · SPEC
  The sleep timer is rewritten every second, Settings → Movies & TV every two seconds while titles are matched, and the first-run folder list on every switch. Accept: focus and an open menu survive each of the three.

#### Low

- **MOB-DOWNLOAD-WAIT** — A film waiting to download says why
  `bug · agent · low` · small
  The queue stores "Waiting for your hub." and similar reasons, but `downloadNote` returns the generic line for anything active. Accept: it returns the stored reason while waiting, and a queued film that is not running reads "Waiting", not "0%".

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
- **SYNC-SCOPE-SPELLING** — A change reported under another spelling of a synced name is still scanned
  `bug · agent · normal` · medium
  Found by the review of 0.9.58. A scope is matched to index rows without regard to letter case but scanned by its exact spelling, and `SyncWork.mark` does not normalise it to NFC: with `dir` dirty beside a synced `Dir`, an edit under `Dir` waits for the six-hour reconciliation, a hub deletion of `Dir/a.txt` arriving in that cycle is recorded without removing the file (which then comes back for everyone), and on macOS a deletion under a name the watcher reports decomposed is missed until that reconciliation. Accept: `mark` stores NFC, a scope is scanned under the spelling the disk holds, and the incoming-row loop rescans a path its scope covered only by folding; tests for the three cases.
- **VIDEO-RELINK-UPLOAD** — A replica does not upload a film again when its folder becomes a Movies & TV library
  `bug · agent · normal` · small
  Found by the 0.9.61 pipeline. After the hub marks a folder as a video library, a replica rescans with the new fingerprints while its index still holds the old hashes, so it proposes each film, the hub answers that it holds no object for that fingerprint (it reads the film in place), and the replica stages and uploads the whole film. Accept: the replica adopts the hub's fingerprint rows before proposing on a library-type change, and a test counts no upload.
- **HUB-ASYNC-APPLY** — The daemon keeps answering while it writes a large file
  `feature · agent · normal` · large
  Accepting or pulling a file hashes it, copies it and fsyncs it synchronously on the main thread; hub reselection recovers every row with no yield. A 4 GB upload freezes the hub for about a minute on a hard disk: every device shows the hub unavailable and the Compose healthcheck fails. Measure it first on Atlas-like hardware with a real film; do it only if the freeze is confirmed. Accept: with a stubbed slow copy, `/v1/status` answers within a second while a row materializes and during hub reselection, and the journal and recovery tests keep passing. SPEC "Storage" changes with it.
- **MOB-EXPORT-DEADLINE** — A large video's export is limited by stalls, not by total time
  `bug · agent · normal · native` · small
  iOS and Android give the whole export one 90 s deadline, so an original that needs longer (an iCloud download, a long 4K clip) never uploads. Accept: the deadline restarts on each chunk in Swift and Kotlin; the JS contract test covers the error codes.

### Performance — measure first

A fix lands only for a cost the measurement shows.

- **PERF-DAEMON-STATEMENTS** — The daemon's hot paths run the statements they need and no more
  `feature · agent · normal` · medium
  Traced costs: each accepted proposal scans the folder's revision index for `MAX(rev)`, prunes with a 10,000-row `NOT IN` and makes five to seven fsync'd commits; the hourly retention pass loads every revision and hash; every replica cycle reads the whole index to collect an empty object store; a full pass writes two autocommit upserts per photo although nothing changed. Accept: a script counts statements and fsyncs per operation on a 30,000-file fixture and the three largest costs it finds are fixed, each with a test that counts statements through a wrapper; the rest stay unfixed.
- **PERF-MOB-CACHES** — The phone does not rebuild or re-read what has not changed
  `feature · agent · normal` · medium
  Traced costs: an open folder is walked, sorted and written as one JSON value on every refresh (20,000 photos is about 40,000 native calls); every cycle rebuilds each music library although the hub answered `unchanged`. Accept: measured on a 20,000-photo folder and a large music library, then an unchanged walk keeps the previous array and the library is memoized, with tests.

### Interface and documents

- **MOB-UI-FIXES** — Five small phone defects
  `bug · agent · normal` · medium
  Android Back closes the Audio or Subtitles panel before the film; the Off position of a switch uses `line` (about 1.5:1) where desktop and SPEC §9 use `control` (3:1); the video player rotates on the nearly square Fold; the Photo uploads sheet shows no sign that a selected album is gone and Save is disabled without a reason; the player and photo viewer bars ignore the cutout and the gesture bar. Accept: `onRequestClose` closes an open panel first; `switchTrack` uses the control token with a 3:1 test in both palettes; a pure rotation rule skips the rotation under an aspect ratio of about 1.2 or on a wide layout; the album row reads "Unavailable" and the button carries its reason; a `layout.js` helper gives both bars their four margins, tested for portrait, landscape and the rotated player; the kit is regenerated.
- **DOC-KIT-DRIFT** — SPEC and the kit say what the code does
  `chore · agent · normal` · medium
  Stale SPEC sentences found by the audit: the tray's Now playing row (§4 against §9), the phone's Devices hub actions menu, gallery tile announcements, the Movies & TV search group, the Stream and Keep labels, the Playlists tab in Android Auto, the 2,000-entry folder listing, the one-time photo picks, and §4 Gallery's Deletion bullet, which names `/v1/delete-file` where the desktop uses `/v1/gallery/delete`. SPEC also gains the limits of iOS exposing the Documents tree to Files (an edit there syncs like any edit; deleting a synced folder's directory stops that folder). In the kit: `.kit-tray` re-declares production rules with drifted literals, the Fold's music pane draws the ⋯ only for a show, the unfolded Fold draws a centred search and preview panes the app shows only from 1100 dp, the desktop gallery's header draws the folder tile the app does not show, the Fold's History draws Conflicts and Deleted without their padding, and History with no filter draws deletions and conflict copies it never lists (desktop, phone and Fold), redrawn to what ships. Accept: each sentence and drawing matches the shipped behaviour; `npm run design -- --check` and the design tests pass; no code changes.
- **UX-COPY-SWEEP** — Dialogs, confirmations and labels follow the copy rules
  `bug · agent · low` · medium
  Desktop: "Create a shared folder on hub <name>" and "Path on <name>" use the hub's configured name, "Stop syncing on this hub?" does not name the folder, Connect stacks three hints under one field, Restore says "rev" and "sha", a video in a gallery is called a photo, and a folder's "Last change" shows the last saved version after a deletion (rename it "Last saved version"). Phone: "Photos deleted" for one photo or a video, "Originals stay in Photos" in a folder with no linked album, "File renamed" and "Diagnostics copied" toasts against Quiet successes, Up next counts "tracks" for episodes. Deleting with history Off says it cannot be undone. The wording is part of the approval. Accept: each string follows SPEC's rules and is pinned by a string test; SPEC settles the hub-name rule, which §5 Offline contradicts; the kit pages match.

- **A11Y-REDUCED-MOTION** — Every desktop and web animation respects reduced motion
  `bug · agent · normal` · small
  Idea. `style.css` has 21 animations and 14 transitions but only five `prefers-reduced-motion: reduce` blocks (busy marks, the brand draw, notices, music bars, video bars); the JS `animate` helpers already check it. Sliding, scaling and looping CSS motion still plays for someone who asked the system for less. Accept: under reduced motion every CSS animation and transition is removed or reduced to an opacity change of at most `--motion-fast`, with a test that scans `style.css` for animations and transitions outside such a rule; SPEC §9's motion section says so.

### Low priority

- **ROLLBACK-CLIENTS** — The phone and the full backup notice a hub that went back in time
  `feature · agent · low` · medium
  After a hub is restored from an older copy, the phone skips hub rows older than its own and stays diverged (its newer files never upload and its edits are refused as stale); the backup worker's cursor gets 409 and later leaves a silent gap. Accept: both read the catalog's `history` epoch and head and, on a changed epoch or a cursor ahead of the head, relink as the desktop does, keeping newer local content as conflict copies or uploads, with a test against a restored hub each.
- **NAV-BACK-LEVELS** — Back goes up one folder level, on the web and on Android
  `feature · agent · low` · medium
  Idea. Files navigation keeps the subfolder out of the route, so Back in the web admin leaves the folder from three levels deep; Android Back from three levels deep, or with a hundred photos selected, drops to Folders. Accept: each level is a route entry (DOM test for Back and reload) and a pure `backStep(state)` reducer on the phone clears a photo selection first, with a test and no new control.
- **DEC-PICKER-GALLERY** — Remove the unreachable picker-only gallery path
  `chore · agent · low` · small
  Gallery mode `local` is accepted by `parseGallery`, nulled by `galleryConfig` and written by nothing, which the no-unused-code rule forbids. Accept: both tokens and SPEC's "same receipt pipeline" sentence are gone and the gallery tests pass.
- **BRAND-ONE-LINE** — Arca is described with one tagline and one descriptor everywhere
  `chore · agent · low` · small
  Idea. Four descriptions coexist: “Your files. Your devices.” (site hero and social image), “Your files, at home.” (design kit), “Free self-hosted cloud for files, photos, music & movies” (site title) and “A personal drive for your own devices” (README, AGENTS). Accept: the tagline “Your files. Your devices.” and the descriptor “personal drive” are the only two, in the site title and description, the social image, the kit's introduction, README's first line and the app manifests' descriptions. The exact words are part of the approval.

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
- **P3-I18N** — Localization
  `feature · agent · planned for phase 3`
  accept: strings in catalogs for Tauri, Expo and the shared web frontend; language selection; localized dates, numbers and sizes; dialogs, errors, tray menus and notifications; user content is never translated. English-only through phases 1 and 2.
