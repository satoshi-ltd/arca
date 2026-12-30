# Changelog

## 0.10.53 — 2026-12-30

- Full backup cleanup keeps the last good copy of a file if the hub replaces it during a backup or the new copy fails verification.

Needs: desktop build

## 0.10.52 — 2026-12-25

- A converted video (an MKV, or audio the player cannot take) no longer stops after a few minutes: the hub or this computer keeps the stream's playlist growing while it holds the conversion back.
- Desktop: if a converted video does fail mid-film, the player restarts it once where it was.

Needs: desktop build · hub redeploy

## 0.10.51 — 2026-12-24

- The Arca mark now also comes as a flat SVG, the arch and door in one green with no tile, at `apps/desktop/src/assets/arca-glyph.svg`.

## 0.10.50 — 2026-12-22

- A release that finishes building late no longer replaces a newer one: the desktop updater keeps offering the highest published version, and the website keeps the page of the latest release.

## 0.10.49 — 2026-12-22

- Audio and Movies & TV: the line under the folder's name says how the library is, "Reading… 1,204 tracks so far" or "Offline · 84 tracks downloaded", and the captions under the tabs are gone, so covers no longer jump when the hub finishes reading.
- Offline, a streamed Audio library on the phone keeps every artist and album instead of hiding those with nothing downloaded. On every client what cannot play is dimmed and still opens.
- Phone: every row and button answers while you hold it, and a setting with a switch responds across its whole row.
- One name per thing: Backup, Local copy, Location and Default folder location everywhere, "All folders" in the phone's History filter, and … on every button that opens a dialog.
- A file with no saved history shows only the reason, without four boxes of Unknown and dashes.

Needs: native build · desktop build · hub redeploy

## 0.10.48 — 2026-12-22

- Desktop and web: renaming a file keeps you on its page, with the new name and its versions, instead of dropping you at the folder's root. On a replica the page shows the local copy until the hub receives the new name.
- Phone: a filtered History with nothing to show says so in desktop's words and offers Show all changes.
- Phone: Recent titles each change with the file's name and puts its folder in the caption, as History does. On the Fold, Recent and File versions line up in columns.
- Phone: Back on a file names the place it returns to: Folder, Folders, Devices, History or Settings.
- Phone: deep in a folder, the breadcrumb opens on the folder you are in.

Needs: native build · desktop build · hub redeploy

## 0.10.47 — 2026-12-22

- Podcasts: on desktop and web an episode has Back 15 seconds and Forward 30 seconds in the player, and only the show's name is a link, with the date as plain text. The phone marks the episodes played to the end.
- Phone: Play on an album, playlist or show turns into Pause while it plays and resumes where it stopped, Next is dimmed when nothing follows, and artists keep square covers in Search.
- Movies & TV: a title opened from Related returns to the title it came from, on every client.
- Movies & TV: the videos in Others can be marked as watched, downloaded and deleted, from a ⋯ on desktop and web and a long press on the phone. A long press on any movie or show poster on the phone opens its actions.
- Desktop and web: in a narrow window the "Pick up where you left off" card and the episode rows keep their text readable.

Needs: native build · desktop build · hub redeploy

## 0.10.46 — 2026-12-22

- Photos, Audio and Movies & TV say "empty", "still reading", "offline with nothing saved" and "could not be read" with the same words on the phone, and a library the hub fails to serve no longer reads as being offline. Saved lists shown offline carry one message.
- Before the first sync finishes, every surface says "Not synced yet"; Pending means a folder that has synced before. On desktop and web, Disconnected and Pending are neutral instead of a warning.
- A wrong or missing value marks its own field in setup, web sign-in and the phone's Rename file, Change hub address and playlist sheets, instead of a card or a notice.
- Desktop and web: every connect button reads "Reconnect…" when a hub is remembered and "Connect to hub…" otherwise, every retry reads "Retry", and settings or media that could not be read say so.
- Phone: one card at the top of Folders and of a folder says Disconnected or Paused with the actions that apply, and Devices says what is missing under the devices it shows.

Needs: native build · desktop build · hub redeploy

## 0.10.45 — 2026-12-22

- Phone: a large video from the photo library uploads however long its export takes, for example while it downloads from iCloud. It is given up only after 90 seconds without progress; before, every export had 90 seconds in all.
- Pausing, Stop syncing and Erase this device cancel an export in progress instead of waiting for it, and the photo is not marked as failed.

Needs: native build

## 0.10.44 — 2026-12-22

- iPhone: files are hashed by the system instead of in JavaScript, off the interface's thread, so checking downloads, scanning folders and preparing album uploads no longer block the app.

Needs: native build

## 0.10.43 — 2026-12-22

- iPhone: a background sync that starts while the phone is locked can read its credential, so it no longer fails. An existing pairing moves over by itself the first time the updated app opens.
- iPhone: plain HTTP is allowed only to local names and private or Tailscale addresses. A hub behind an HTTPS proxy needs TLS 1.2 or newer.

Needs: native build

## 0.10.42 — 2026-12-22

- Android: moving to a new phone no longer copies Arca's data to it. The new phone used to start with the old one's credential and identity, so two phones synced as one; now it starts empty, pairs and syncs again from the hub.

Needs: native build

## 0.10.41 — 2026-12-22

- Desktop and web: Continue and Start over play a podcast episode inside its show, and a long track inside its album, so Next works and playback goes on. Until now they played that one item and stopped.
- Continue no longer applies an old position to a file that has been replaced since.

Needs: desktop build · hub redeploy

## 0.10.40 — 2026-12-22

- Turning a folder into a Movies & TV library no longer makes a computer or server that already keeps it upload every film again. It waits while the hub reads the library, shown as pending or with the hub's error, and then takes the hub's records for the films it already has.
- A film deleted or replaced on the hub during that change is no longer brought back by another computer's old copy.

Needs: desktop build · hub redeploy

## 0.10.39 — 2026-12-22

- A change that the system reports under another spelling of a synced folder (`dir` for `Dir`, or accents written the way macOS stores them) is now scanned at once. Until now an edit could wait up to six hours, and a file deleted on the hub could stay on the device and come back everywhere.

Needs: desktop build · hub redeploy

## 0.10.38 — 2026-12-22

- Phone: Arca keeps a short trace of why each sync ended, which folder turn failed or gave way, which photo-library pages it read and which photos failed or went back to pending. It is there to find out why a phone's sync stays idle; it holds no file contents or credentials, stays on the phone and goes with Erase this device.
- A development build also prints the trace to the console: `adb logcat | grep arca-sync`.
- Phone: a sync suspended while it waited for an unreachable hub ends at once instead of retrying for up to five minutes, so the next sync starts clean.

Needs: native build

## 0.10.37 — 2026-12-21

- Desktop: a downloaded video, or one in a library this computer keeps, no longer stops with "Connect to your hub to watch" when the hub is away. A network hiccup during playback reopens this computer's copy at the same point; only a video that really needs the hub says so.
- On a slow link to the hub, a streamed Movies & TV or Audio library shows its saved copy instead of turning offline, and the newer library appears once it arrives. Until now the read gave up after 10 seconds, so a large library never arrived.
- The hub gzips its larger JSON answers for replicas, phones and browsers that are not on the same machine. A Movies & TV library of 1.6 MB now travels as about 360 KB.

Needs: desktop build · hub redeploy

## 0.10.36 — 2026-12-19

- Desktop and web: the playing song keeps the columns of its album or playlist. It counts down what is left in the length column and shows its progress as a thin line along the row, instead of a bar that pushed the artist out of line.
- Phone and Fold: Now playing has a larger cover, the title and "artist · album" aligned left, the times right under the bar and a soft tint at the top. The phone no longer shows Up next; the Fold keeps its queue, now headed Up next.
- Phone and Fold: Now playing names where the sound is going (Bluetooth glasses or earbuds, headphones, the car or "This phone"), and a tap opens Android's output switcher.
- Phone and Fold: an album, playlist or show puts Play and Shuffle on their own row under its header, so neither button wraps under the other and the title keeps the width beside the cover.

Needs: native build · desktop build · hub redeploy

## 0.10.35 — 2026-12-17

- Desktop and web: Files lines up name, date and size in columns, one line per file, so they can be compared down the list. A narrow window keeps the two lines.
- A desktop or server replica now knows when each file last changed, which Files left out there. The first sync after updating hub and replica reads each folder's list once more and downloads nothing.
- Desktop and web: photos, music, films and plain folders open under the same header, with the trail "Folders › name" instead of a back button in some of them and the folder's icon in all.
- Phone: the summary of a folder that is up to date takes one line (status, last change, versions), so more files fit on the screen. Any other state keeps the full one.
- Folders and Devices no longer repeat their own title over the first list, on desktop, web and phone.

Needs: native build · desktop build · hub redeploy

## 0.10.34 — 2026-12-17

- Android: the music and podcast player fits a phone held upright without scrolling. The cover took its size from the width alone and pushed the controls off the bottom; now it takes the height that is left.

Needs: native build

## 0.10.33 — 2026-12-17

- Phone: a folder waiting for another to finish downloading no longer looks up to date. It reads "Waiting · 6.2 GB to download", with what is left instead of the folder's whole size.
- Desktop and web: a photo folder can be added to Favorites with the star in its own header, like every other folder.

Needs: native build · desktop build · hub redeploy

## 0.10.32 — 2026-12-16

- Android: a photo or video from the library is ready to upload at once. The phone was checking each one the slow way first, about half a megabyte a second: four minutes for a 150 MB video and several seconds for every photo, with nothing else synchronizing meanwhile.

Needs: native build

## 0.10.31 — 2026-12-16

- Phone: photos waiting to upload no longer crawl behind a long download. Uploads had ten seconds of every minute, about half a photo on a slow connection, so a queue of photos took hours while another folder, or the album itself, was downloading. Uploads and the download now take a minute each in turn, with Arca on screen or not.

Needs: native build

## 0.10.30 — 2026-12-16

- Android: sync no longer freezes while Arca is not on screen. The app's timers stop there (on Samsung, four seconds after leaving the app), so the first retry delay or request deadline left sync hanging under its notification until the app was opened again. Sync, the hub connection and video downloads now keep time with the phone's own clock.

Needs: native build

## 0.10.29 — 2026-12-16

- On a slow or unstable connection to the hub, a phone folder whose requests failed three times was left alone until the next sync, and that sync did not come while another folder kept downloading: photos could wait unsent for hours beside "Synchronization stopped". The folder now rests five minutes and is tried again in the same sync.

Needs: native build

## 0.10.28 — 2026-12-16

- On the phone and the Fold, Pending uploads is one card the same height whatever is waiting: a row of thumbnails, failed photos first with a red dot, and the rest counted on the last tile ("+20"), instead of one row per photo that pushed the gallery off the screen. Tapping it opens a sheet with every waiting photo under its file name, why a failed one failed, and Retry or Dismiss per photo.
- A phone with many photos to upload sends them for its folder's whole ten-second turn instead of three per cycle, which was about three photos a minute while another folder downloaded something large. An already synced folder waiting behind that download now also downloads for ten seconds every minute instead of nothing until the other one finished.
- The phone no longer downloads back each photo and video it has just uploaded: it keeps the original it sent and places it in the folder, so an album upload moves half the data. A photo folder also stops saying that photos are "still downloading" after they were deleted, renamed or moved from another device.
- The hub keeps answering while it accepts a large file. It verified and copied each accepted file in one blocking step, 2.5 seconds per gigabyte on a fast disk, long enough with a long video for phones and desktops to read the hub as unreachable; the phone also waits for that answer in proportion to the file instead of fifteen seconds.
- On Android, a transfer session that Android never confirms no longer freezes sync until the app restarts, and a photo deleted or taken while Arca reads the library no longer makes the scan skip another. A photo whose upload is retried no longer reads the folder's whole change feed.

Needs: native build · hub redeploy

## 0.10.27 — 2026-12-13

- A gallery that is still loading shows the shape of its photo rows instead of a lone spinner, and placeholder rows and lines across desktop and web carry a faint moving sheen, which stops when the system asks for reduced motion.
- Dialogs, menus, tooltips, toasts and panels leave on their own accelerating curve, so closing reads crisper without taking longer.
- Keyboard shortcuts look the same everywhere, as one key chip in Search, Quick Look, the sidebar, the tray menu and tooltips, and tooltips read "Info ⌘I" with only your platform's modifier.
- Reaching Up to date draws its check, in the sidebar and on an open folder's Status, with a small settle; with reduced motion the check appears at once.

Needs: desktop build · hub redeploy

## 0.10.26 — 2026-12-02

- The phone finishes one large folder before starting the next instead of switching folders every ten seconds; other folders still get a quick round when something changes and at least once a minute, so small edits elsewhere land while a big download runs.
- An interrupted incremental download picks up at the page it reached instead of re-reading the change feed from the start.
- Each sync turn on the phone does less repeated work: a download that spans several turns loads its case-alias index once instead of every turn, the device report is sent only when it says something new, and the folder rotation is saved once per turn instead of on every folder visit.

Needs: native build

## 0.10.25 — 2026-12-01

- The hub-relocation tests talk to a hub restarted on the same address over a fresh connection, so CI no longer fails on a connection left open to the stopped hub.

## 0.10.24 — 2026-12-01

- Finishing an action while sync is paused reports it once instead of failing on the follow-up sync, so a restore is never repeated; the tray and ⌘R offer no Sync now while paused, and every dimmed desktop control says why.
- Failures say what failed ("Could not rename file") and offer only actions that work; field errors show at their field, a mistyped sign-in number is explained in the approval, a stopped folder explains itself in plain words with its fix, the tray says what the window says, bulk deletes show progress and partial failures, permanent choices use the red confirm, and replicas call it Full backup everywhere.
- Erase shows the exact name to type on desktop, web and phone; a phone stuck in Disconnection pending can Disconnect anyway, keeping its files; Pair again after revoked access reconnects to the same hub and keeps its folders.
- On the phone, the mini player follows you to every tab and shows buffering; streams, gallery videos, subtitles and the video player say what failed with Try again or Close; a video in the viewer has its bar, Info and Delete; a kept Movies & TV library plays offline; galleries say video for videos and Paused when paused.
- Also on the phone: Recent rows show when, a file not on the phone says why it cannot open, search shows it is working, status words agree, Settings errors stay in their card and the crash screen follows your theme with its trace under Details.

Needs: native build · desktop build · hub redeploy

## 0.10.23 — 2026-11-30

- On the phone, a show page says Continue and picks up the episode you were listening to, instead of always playing the newest one from the start.
- Podcasts read as podcasts: episode rows, the mini player and Now playing say episode instead of track, Now playing shows the podcast glyph when an episode has no cover, and a library still loading no longer calls itself music.

Needs: native build

## 0.10.22 — 2026-11-30

- On the phone, errors stay where they happened: a failed Pause sync, Background refresh, device name, appearance or text size shows in its own card, and a pairing failure shows on the form above Pair instead of floating over it.
- Hub errors inside a screen or sheet name the hub and, for something that needs it, say so instead of "your edits are saved locally"; an error shown in a sheet is no longer repeated once it closes.
- A device name saved on the phone but not yet on the hub is shown as news, not as a red failure.

Needs: native build

## 0.10.21 — 2026-11-30

- On the phone, a busy mark spins only on the action that is running: Erase this device no longer spins during other work, Skip for now no longer spins with Start syncing, a folder's Sync now spins from your tap or while that folder syncs, not while another folder does, and Show more versions spins while more versions load.

Needs: native build

## 0.10.20 — 2026-11-30

- On the phone, a folder's Status card says what its row in Folders says: an error in another folder, or a hub error, no longer turns it to Needs attention.

Needs: native build

## 0.10.19 — 2026-11-30

- On the phone, a sheet no longer shows a "Working…" line, greys out or refuses to close because of an action running somewhere else. The action you start shows its progress on the row or button you tapped, and its error appears in that sheet, lined up with the rows.

Needs: native build

## 0.10.18 — 2026-11-29

- A web sign-in request on desktop and on the phone now opens with the number field focused, so you can type the browser's number straight away. Before, Deny had focus and a reflexive Enter turned the request down. On the phone, each new request brings the number pad back up.

Needs: native build

## 0.10.17 — 2026-11-26

- On the phone, a film or show opens with its poster, title, facts and languages on the backdrop, as on desktop and the Fold, instead of a thin strip of picture with the poster hanging below it.

Needs: native build

## 0.10.16 — 2026-11-25

- The photo viewer on desktop and web shows its errors over the photo and its result notices above it: a Delete refused while the hub is away, or a deletion's result, no longer lands out of sight behind the viewer.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.10.15 — 2026-11-25

- On a computer or server that is not the hub, a folder whose requests keep losing the connection while the hub still answers no longer stops the folders after it: the problem shows on that folder, which retries on its own, instead of the whole device reading "hub unavailable". The phone has done this since 0.10.5.

Needs: desktop build · server replica redeploy

## 0.10.14 — 2026-11-25

- On the phone, repairing a linked album no longer blocks its folder for good when the hub no longer holds a file as the phone remembers it: the repair takes the hub's newer version or its deletion, leaves a file the hub cannot serve waiting as a single file issue, and the folder goes on syncing. Stop syncing is no longer the only way out.

Needs: native build

## 0.10.13 — 2026-11-25

- Adding files on the phone can no longer stop every sync until the app restarts: when the app that holds a file stops sending it, the import ends with a message instead of waiting forever.
- Saving a shared file waits at most 15 seconds for a running sync to stop and then says so, and a shared or added file is moved into its folder instead of copied, so it no longer needs its size twice in free space.

Needs: native build

## 0.10.12 — 2026-11-25

- A photo or video that cannot upload from the phone is no longer exported and hashed again every minute for as long as it fails: each further failure doubles the wait, up to an hour, and Retry or Sync now tries at once. One that `.arcaignore` excludes is no longer exported at all.

Needs: native build

## 0.10.11 — 2026-11-25

- On the phone, Search Arca shows each group of results as one card with full-height rows, like every other list; on the Fold its rows take the same height. The photo thumbnails sit as close together as in the gallery.
- Now playing's header is centred and a little taller, and the welcome headline is slightly larger.
- The file ⋯ menu has room above its first row and below its last.

Needs: native build

## 0.10.10 — 2026-11-25

- A hub on a slow or busy disk no longer refuses a device's change with "database is locked". Each folder scan used to ask for the index's write lock even with nothing to write, and a scan that still finds the index held now waits and tries again instead of failing the request.

Needs: desktop build · hub redeploy

## 0.10.9 — 2026-11-25

- With photo uploads on, the phone no longer re-reads the whole photo library every minute while Arca is open: it looks at the most recently changed photos and stops at the first page it already knows. A new or edited photo is still picked up within the minute, and the whole library is read when the app starts, on Sync now and at least every six hours.

Needs: native build

## 0.10.8 — 2026-11-25

- The phone renames a file you edited there before the edit has synced, instead of answering "Local file changed. Sync before renaming.". The edit reaches the hub under the new name, as it already did from a computer.

Needs: native build

## 0.10.7 — 2026-11-25

- On the Fold, the icon tile beside a folder's title has the same rounded corners as every other tile instead of looking like a circle, and the compact side rail gives its items the width the design draws.
- On Android, the labels of the bottom tabs and of segmented controls no longer carry the extra font padding that pushed them off centre.

Needs: native build

## 0.10.6 — 2026-11-25

- On a desktop or server that is not the hub, a Movies & TV library and its titles open at once from the copy saved on that device and update when the hub answers, instead of waiting up to ten seconds for a hub that is slow or away.

Needs: desktop build · server replica redeploy

## 0.10.5 — 2026-11-25

- On the phone, a folder that keeps failing no longer stops the folders after it from syncing: when one folder loses its connection while the hub still answers, the phone goes on with the rest, tries that folder again and shows the problem on it instead of "hub unavailable".
- A phone sync cut in the middle of a folder, also by closing the app, starts the next one at the folder after it.

Needs: native build

## 0.10.4 — 2026-11-25

- The photo viewer on desktop and web shows only the photo's date, at the lower left, instead of a centred file name with the date, time and raw coordinates. The name, the time and the coordinates stay in Info, and a video shows no caption.

Needs: desktop build · hub redeploy

## 0.10.3 — 2026-11-24

- Arca is now open source under the GNU AGPL-3.0, replacing the PolyForm Strict License and its personal and non-commercial use only: anyone may use it for any purpose, including at work, read the code, change it and share it. Whoever shares a changed version, or runs one as a service for other people, offers them its source under the same license.

## 0.10.2 — 2026-11-24

- A server that runs the Docker image now appears as Server with the server icon in every device list, on desktop, web and phone, instead of looking like a Linux computer. It shows once that server runs the new image.
- In the dark theme, cards on desktop and web draw a single outline: the faint second line inside it read as a double border around settings, devices and history.
- The website has a page for each library, comparisons with other products, setup guides and a changelog, opens dark, and every page shares its own card when its link is posted.

Needs: native build · desktop build · hub redeploy

## 0.10.1 — 2026-11-23

- The desktop app now takes over a daemon left running by another install or an older version: at launch it points the login service at itself and restarts the daemon, instead of quietly talking to old code. A Mac that had also run a development copy kept the old daemon after updating, so fixes such as the one for videos stopping never took effect.

Needs: desktop build

## 0.10.0 — 2026-11-23

- Arca has a new look on desktop, phone and the website: one brand green with white labels on every filled control, near-neutral greys, Manrope with Geist Mono for paths and numbers, capsule buttons, sentence-case labels and softer cards, in light and dark.
- The mark keeps its arch and door in the new green, on every app icon, splash and favicon. Entrances settle on one calm curve on desktop and phone, and a dialog blurs what is behind it.
- A syncing folder keeps its square tile and draws its progress around the tile's outline instead of turning into a circle.
- A downloaded video no longer stops after a few minutes or shows a loading mark while it plays, and it starts without asking the hub first. Its conversion used to end after a minute without requests, which a paused or well-buffered player reached easily.
- Search on a computer also finds the music and movies of the libraries it streams, and of a Movies & TV library it keeps. A favorite's tooltip appears only when its name is cut, and a dialog opened with the mouse no longer rings its first button.

Needs: native build · desktop build · hub redeploy

## 0.9.74 — 2026-11-22

- The phone's folder check at launch reuses what reading each folder already told it and loads a folder's saved checks at once, instead of asking the system and the database again for every file; on the maintainer's Fold that walk took about 50 seconds.
- A sync with nothing to do is much lighter: the music library, its covers and the car library file are rebuilt only when something changed, the saved History pages of a folder that has not changed are refreshed every fifteen minutes instead of every minute, and every folder's .arcaignore is checked in one round trip.

Needs: native build

## 0.9.73 — 2026-11-22

- Deleting shared photos on the phone no longer fails with "Wait for synchronization to finish" while a long download is running: the delete stops that sync, the photos disappear as soon as you confirm, and any the hub did not delete come back.
- Tapping around while the phone syncs no longer turns the running sync into a full rescan of every folder; only Sync now does, so a busy phone stops spending a minute re-walking large folders after each action.

Needs: native build

## 0.9.72 — 2026-11-21

- A photo or video upload from the phone's library that is cut off by its turn, interrupted or loses the hub now resumes from the copy it already exported instead of exporting and hashing the original again on every turn, so a large video no longer keeps Photos "Incomplete" for hours while the other folders wait behind it.

Needs: native build

## 0.9.71 — 2026-11-20

- On the desktop and the web, text lines are whole pixels in every engine: list titles and subtitles, settings hints, version and size cells, the tray's shortcut, tooltips and mono values no longer sit half a pixel off, so rows, cards and the icons beside them line up the same on macOS, Windows and Linux.
- The photo wall lays every row and tile on whole pixels with exact 6px gaps, so edges between photos stay sharp instead of blending into a soft seam.
- The large busy indicator's dots, the icon on an artist's small album covers and the older-version arrow on Devices now fit and sit centred in their boxes instead of blurring, overflowing or sitting low.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.70 — 2026-11-20

- On the phone, a segmented control's highlight sits on its option instead of a point high, a gallery tile's selection circle no longer grows when the photo is selected, and an episode's watched check, download ring and a notice's icon line up with what is beside them.
- Labels inside pills, chips, tabs and the pairing code are centred the same on Android as on iOS, and small icons in pills and badges, on the phone and the desktop, sit on whole pixels instead of blurring.

Needs: native build · desktop build

## 0.9.69 — 2026-11-20

- The phone's switches now keep their knob centred in the track, off and on, on Android and iOS; before, it sat a pixel low and touched the right edge when on.

Needs: native build

## 0.9.68 — 2026-11-19

- Every build now checks the libraries that read your synced photos, music and videos against published security advisories, and stops before release when one has a high or critical issue.

## 0.9.67 — 2026-11-19

- Connecting a computer or server to the hub survives a network hiccup right after the hub accepts the pairing code: trying again continues with the same registration instead of saying the code was already used and leaving an orphan device on the hub.

Needs: desktop build · server replica redeploy

## 0.9.66 — 2026-11-19

- A computer or server removed from the hub while it syncs now says it no longer has access and offers to pair again, instead of "Cannot read properties of null" or "Hub 401" on each folder.
- A server's web page no longer asks you to sign in again when the hub refuses a pairing code or this device's credential; it shows the hub's reason.
- A device deleting on the hub where only video and audio libraries allow it is told so, instead of "Local administrator credential required".

Needs: hub redeploy · desktop build · server replica redeploy

## 0.9.65 — 2026-11-19

- Renaming or removing a file whose name Arca cannot sync (such as `Why not?.docx`) now clears the folder's error at the next sync, instead of up to six hours later.

Needs: hub redeploy · desktop build · server replica redeploy

## 0.9.64 — 2026-11-19

- While the hub scans a large folder (after a restart or in its six-hour check), other folders keep syncing: uploads never wait for the scan, and changes and phone gallery requests wait only for a scan of their own folder. Before, every device saw the hub as unavailable until the whole scan ended.
- Pausing or another action while the hub scans no longer waits for a folder scan that had not started yet, and a busy hub can no longer keep a queued action waiting indefinitely.

Needs: hub redeploy

## 0.9.63 — 2026-11-19

- Pausing, restarting or redeploying during the first scan of a large folder no longer throws away the hashing already done: the scan saves its progress every 256 files and when it stops, so the next scan picks up where it left off.

Needs: hub redeploy · desktop build · server replica redeploy

## 0.9.62 — 2026-11-19

- A computer or server replica no longer needs free space for a second copy of its new files: it reads them in place and copies each one only while it uploads, freeing that copy before the next. Before, a folder larger than the free space failed with "Insufficient free disk space" on every cycle and nothing uploaded.
- Linking a folder that already holds the hub's files, or relinking after the hub went back, no longer copies every file to compare it.

Needs: desktop build · server replica redeploy

## 0.9.60 — 2026-11-19

- The hub now holds a mass deletion that a phone or an older computer sends it, using the same rule as its own scans (50 files and more than a quarter of the folder within an hour): it keeps the files, sends them back to that device, and shows the folder under Needs attention with Review. Before, a phone whose app storage was emptied deleted those files everywhere.
- Review names the device and offers Keep files or Delete from every device. Renaming a large folder on an up-to-date computer is never held.

Needs: hub redeploy · desktop build · server replica redeploy

## 0.9.59 — 2026-11-19

- A file whose bytes change on disk while nothing wrote it (silent disk damage) is no longer synced to every device as an edit: the hub restores it from its own copy and a computer restores it from the hub, keeping the damaged bytes beside it as a `.conflict-local-` copy. Without a good copy the folder names the file instead. FAT and exFAT drives, which cannot tell damage from an edit, behave as before.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.58 — 2026-11-18

- A change reported under a name that differs only by letter case from a synced folder (a `dir` created and removed beside `Dir`) no longer records that folder's files as deleted while they are still on disk, and a computer's own view no longer shows them as gone; a folder that is really gone is still deleted.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.57 — 2026-11-18

- A hub or device that listens on its Tailscale address beside loopback (the desktop app, or a daemon installed as a service, in Tailscale mode) could cut a request after as little as 5 seconds and drop idle connections its clients still reused; uploads over a slow or relayed tailnet link now get the same 65 seconds and 30-second keep-alive as everywhere else. Docker servers were not affected.

Needs: desktop build

## 0.9.56 — 2026-11-18

- A device or server that is not the hub now answers only its own administrator: any other credential is refused outright, where before it relied on each route's own check (nothing could reach it, since only the hub pairs devices).
- A new test calls every route with no credential, as a player and as a paired device, and fails if one of them reaches a route meant for the administrator or a path outside its folder; the hub passed as it is.

Needs: hub redeploy · server replica redeploy · desktop build

## 0.9.55 — 2026-11-18

- The local administrator credential (the one the desktop app and the CLI use) is accepted only from the same machine. From any other address it is refused, so a copied `config.json` no longer gives remote administration of a hub or a server; administering from another machine stays with the browser sign-in.

Needs: hub redeploy · server replica redeploy · desktop build

## 0.9.54 — 2026-11-18

- The first-run Folders step on desktop and web starts with no folder chosen instead of every one switched on, so nothing downloads until you pick it, and the page scrolls when the hub has more folders than fit the window.

Needs: desktop build · server replica redeploy

## 0.9.53 — 2026-11-18

- On the phone and the Fold, a screen's header actions (Folder actions, Sync now, Open, the ⋯ of a library page and of a file) are the small bordered button like desktop's, 12 dp apart and still easy to hit, instead of 48 dp squares; Back, Close and Search are unchanged.
- The sheets that offer choices (a search result's long press, the month sheet, the file preview) list them as rows under the sheet's header, like the folder and track action sheets, instead of as bordered buttons.

Needs: native build

## 0.9.52 — 2026-11-17

- Settings on desktop and web is shorter: a device shows six groups and a hub seven, with every control kept (Network gathers Tailscale, discovery and, on a hub, authorized devices and Allow HTTP; Theme joins This device; Photos and Movies & TV share Media; Recovery joins Service), and the Synchronization row, which repeated the status card, and the pointer to the hub's page are gone.
- A device is no longer labelled Replica: the status card, Devices, the phone's This device row and the Fold name only exceptions (Hub, Player, Full backup alone, This device). The status card says “2 conflicts” whole instead of cutting “Conflicts to review”, and shows its backup line only while a full backup is on or a hub holds reports.
- Start syncing shows its space message alone and adds “Files excluded by .arcaignore stay local.” only when the folder's `.arcaignore` holds a rule (a hub reports it in its catalog); View folder, Library and Photos are secondary buttons, so a library keeps one primary.
- Empty states lose their dashed frame on desktop, web, phone and Fold: an icon, a heading and a line.
- Phone fields take the desktop's soft fill inside their edge, and a switch's description is the same size as every other row's.

Needs: native build · desktop build · hub redeploy

## 0.9.51 — 2026-11-17

- Notices go where they belong: a lasting condition (hub unreachable, cannot reach this device) is a banner at the top of the page on desktop and web and under the header on the phone, never a card over the list; the floating stack keeps at most two cards that need you (one on the phone) and one result, a new result replaces the last, and the same one twice within two seconds shows once.
- Desktop and web are calmer and clearer: Folders, Devices, History, Settings and the music lists open without the page fade or rows rising in turn; fields keep their contrasting edge around a soft fill, and show focus and errors as a thin inset line; every dialog has a Close button; Pair a device shows the code first.
- A settings switch flips from anywhere on its row, shows Saving… while it saves, and a failed save puts it back with the reason in the row instead of a notice.
- On the phone, a held list row no longer shrinks, it only tints; on the unfolded Fold (under 1100 dp), opening a show, album, playlist or artist in a music library opens its page instead of stacking it below the list, so the choice is visible at once.
- The phone app uses the latest Expo SDK 57 patch releases.

Needs: native build · desktop build · hub redeploy

## 0.9.50 — 2026-11-16

- A hub's folder list never says Streaming: a folder the hub itself had stopped syncing locally was labelled as streamed since 0.8.20, which is a replica's word. It now reads like any other hub folder.

Needs: desktop build · hub redeploy

## 0.9.49 — 2026-11-16

- On macOS, clicking the menu-bar icon with either button opens Arca's own popover instead of the system menu, which newer macOS draws in its own style; Windows and Linux keep their menu.
- Clicking Arca's Dock icon shows the window again when it was closed or minimized, so it no longer takes the menu-bar icon to bring it back.

Needs: desktop build · server replica redeploy

## 0.9.48 — 2026-11-15

- A folder that stops syncing because the disk is full now reports how much space to free in its status (`needed`), on the hub and on replicas: every file that did not fit counted once, on the disk it needs, including the second copy a replica writes into the folder after downloading, so freeing that amount lets the next sync finish.
- Search finds photos by the camera that took them: `canon`, `eos r5` or `x100v img` match the EXIF make and model of photos in gallery folders on the hub and on desktop and server replicas; photos indexed before are read once more in the background.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.47 — 2026-11-12

- In a gallery, Shift-click or Shift+Space selects every photo between the last one you picked and this one, and the selection bar can download what you selected: one photo as itself, several as one ZIP named after the folder, up to 10,000 at a time.
- The desktop asks where to save and keeps working while the download runs; its delete button now reads Delete…, as on the phone, and on a narrow window both actions become icons.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.46 — 2026-11-12

- The phone's film player and Now playing show a handle on their progress line that you can drag: the time follows your finger and playback jumps there when you let go; a swipe that turns vertical never moves playback.
- On Android, the sleep timer, segments, switches, Now playing's artist and album links, Using local Wi-Fi? and the photo viewer's buttons are easier to hit, without looking different.

Needs: native build

## 0.9.45 — 2026-11-12

- The History folder filter, Settings selects and the tray's ⋯ menu now open in the same frame as every ⋯ menu: rounder corners, roomier padding, no extra outline, and the standard green focus ring when moving with the keyboard. The selected option keeps its highlight under the pointer and the focus ring.

Needs: desktop build · hub redeploy

## 0.9.44 — 2026-11-11

- A web sign-in waiting for this desktop's approval now shows in the tray even while the window is closed: the heading reads Needs your approval, a Review row opens Arca on the prompt, and the menu-bar icon takes its alert badge until the request is decided or expires.
- Approval changes reach only the devices that may approve and no longer start a sync on other devices; the hub and the computers need this version for it.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.43 — 2026-11-12

- Erase this hub and Erase this device now check the typed name on the server too, so an older app, a script or a direct API call cannot erase a hub or device without its exact name; an erase that outlasts the app's wait still completes in the window.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.42 — 2026-11-12

- When every folder chosen during phone onboarding streams and the phone is short of space, the warning now says that Arca needs 256 MB free instead of reading "0 B to download".

Needs: native build

## 0.9.41 — 2026-11-12

- The status card's one-line second line uses the app's single narrow-window breakpoint, so at a fractional window width it never both cuts and wraps.

Needs: desktop build · hub redeploy

## 0.9.40 — 2026-11-11

- When files vanish from a folder all at once (at least 50 and more than a quarter of the folder within an hour, or everything on a disk mounted inside it), the hub and computers now hold those deletions instead of sending them to every device: the folder shows Needs attention, and Review lets you check again after reconnecting the disk or confirm with Delete from every device. Renames and moves are not held.
- Phones are not covered yet, and the hub does not hold a mass deletion that a device sends it; a slower deletion (under 50 files, or under a quarter of the folder, per hour) still propagates.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.39 — 2026-11-12

- The release pipeline passes on Linux again: a test of a folder's own retry no longer depends on how fast the runner is.

## 0.9.38 — 2026-11-11

- The film player's progress line and times stay readable over a bright picture, on the phone, the desktop and the web.

Needs: desktop build · native build · hub redeploy

## 0.9.37 — 2026-11-11

- Erase this hub and Erase this device now ask you to type the device name before the red button works, as Delete shared folder already did; the phone asks the same way.

Needs: desktop build · native build · hub redeploy

## 0.9.36 — 2026-11-11

- The main window says when a timed pause ends: the status card reads "Until 15:30 · last sync …" under Paused, adding the day when it ends tomorrow.

Needs: desktop build · hub redeploy

## 0.9.35 — 2026-11-11

- Android Auto now says "No music on this phone yet" (or "Nothing downloaded on this phone" while a streamed library's hub is away) and to open Arca on the phone, instead of showing empty tabs.

Needs: native build

## 0.9.34 — 2026-11-11

- Onboarding now warns before you start when the chosen folders do not fit on the phone, and keeps Start syncing off until you untick a folder or choose Stream.

Needs: native build

## 0.9.33 — 2026-11-11

- With limited photo access, Photo uploads now offers Open settings: on iPhone it opens the system's photo selection, on Android the app's settings, and the count refreshes when you come back without asking for access again.

Needs: native build

## 0.9.32 — 2026-11-11

- Tapping a photo when 100 are already selected now says that 100 is the most you can select at once, instead of seeming to ignore the tap.

Needs: native build

## 0.9.31 — 2026-11-11

- Approving a web sign-in now asks you to type the number the browser shows instead of displaying it, so an Allow on someone else's request can no longer open a 24-hour administrator session; a number from another request ends that request and says so.
- Approving needs this version on the approving device: an older desktop or phone gets "That number belongs to a different request." from an updated hub, and Deny still works.

Needs: desktop build · native build · hub redeploy · server replica redeploy

## 0.9.30 — 2026-11-12

- The release pipeline gives the test suite 40 minutes instead of 20, because on Windows runners the grown suite no longer fit and the release never started.

## 0.9.29 — 2026-11-12

- The release pipeline passes on Windows again, so 0.9.x reaches the desktop updater, Docker and the website: one test kept the index open while its temporary folder was removed, which Windows refuses.

## 0.9.28 — 2026-11-11

- Locating a folder whose directory moved, after the hub had stopped syncing it, now brings in files devices uploaded meanwhile instead of recording them as deleted, and the hub scans the located folder at once.

Needs: hub redeploy

## 0.9.27 — 2026-11-11

- Reading the hub's archive no longer counts as a backup, so a device that is not a backup, a phone included, can no longer stop the hub from pruning old versions; phones are refused the archive and backup acknowledgements, and a real backup acknowledges itself before it reads anything.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.26 — 2026-11-11

- A notice goes away when you click or tap it anywhere outside its buttons, on the desktop, the web and the phone, the same way as its ×; Undo and other actions, Details, Copy and selecting text inside it still keep it, and an error shown inside a form stays until you close it.

Needs: desktop build · native build · hub redeploy

## 0.9.25 — 2026-11-11

- Recreating a folder's .arcaignore on the hub after deleting it no longer pauses desktop replicas and phones with “.arcaignore differs between this device and the hub”: a device with no rules of its own takes the hub's, and rules edited on the device still stop it until they agree.
- An empty .arcaignore on the hub is now written to a replica that has none, instead of the replica proposing its deletion and removing it from the hub.

Needs: native build · desktop build · server replica redeploy

## 0.9.24 — 2026-11-11

- Changing an album on the phone while it is still restoring files from an interrupted repair keeps the repair going, so every file it indexed comes back and none is proposed as deleted.

Needs: native build

## 0.9.23 — 2026-11-11

- A file that cannot be read or written (held open by another app, permission denied, changed or removed while it was scanned) no longer stops or slows its whole folder: the rest syncs both ways at the usual pace, the folder names that file, and it is never treated as deleted.
- This also stops a single file that cannot be written from making its whole folder wait, which 0.9.21 introduced.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.22 — 2026-11-11

- When the hub cannot write a file into its own folder, an edit from a device is still accepted once: repeated syncs no longer pile up identical versions or wake every device, the hub names the file on its folder, and a save made on the hub meanwhile keeps the device's edit as a conflict copy.
- Desktop, server replicas and phones from this version tell the hub they understand such an answer; older ones keep getting a refusal for that one file, as before, and never lose it.

Needs: desktop build · native build · hub redeploy · server replica redeploy

## 0.9.21 — 2026-11-11

- A folder that keeps failing (a symlink, a reserved name, a case collision) now waits on its own before retrying, on the hub and on computers, so edits in your other folders still sync within seconds instead of waiting up to five minutes behind it. Sync now retries every folder at once.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.20 — 2026-11-11

- Stopping Arca, by docker stop, a service manager or the desktop updater on macOS and Linux, now finishes within a few seconds even while a film is paused or a download is open: open connections are cut after two seconds, the index is closed cleanly and the lock released, and the bundled Compose file waits 15 seconds before killing the container.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.19 — 2026-11-11

- Release workflows run only pinned code: every action is pinned to a commit, the site deploy installs an exact wrangler and gives the Cloudflare credentials only to its check and deploy steps, and Dependabot proposes weekly grouped updates for actions, npm and cargo.
- The release note now says the desktop app updates itself from signed releases.

## 0.9.18 — 2026-11-11

- With Reduce Motion on, screens, sheets, rows and notices on the phone appear at once from the moment the app opens, instead of animating in at full length while the app was still reading the setting.

Needs: native build

## 0.9.17 — 2026-11-11

- Stopping sync of a folder on the phone in the middle of a download no longer leaves the partly downloaded file taking up space until Erase, and a cycle removes any partial download nothing is resuming.
- A download the hub has since replaced or deleted is abandoned instead of being finished before the newer version arrives.

Needs: native build

## 0.9.16 — 2026-11-11

- The tray popover no longer redraws itself every two seconds when nothing changed, so a failed Sync now, pause or Start service keeps its error on screen while the popover stays open, and keyboard focus stays on the control you were on.

Needs: desktop build · server replica redeploy

## 0.9.15 — 2026-11-11

- A movie, episode or track download on the phone left Waiting because the hub was slow to answer now tries again on its own a minute later and as soon as you return to the app, instead of waiting for the network to change or the app to restart.

Needs: native build

## 0.9.14 — 2026-11-11

- The release pipeline no longer gives a repository write token to the jobs that install dependencies and build: desktop builds hand their installers to a small job that uploads them to the release, the Docker build runs read-only, and no checkout leaves a token in the git configuration.
- A failed upload more than a day after its builds is retried with Re-run all jobs, because the hand-off artifacts expire after a day.

## 0.9.13 — 2026-11-11

- The desktop updater refuses a payload unless its signature was made for the version the update manifest announces, so an older signed build can no longer be offered under a newer number; the release also stops before publishing the manifest when a signature does not carry its version.
- The Tauri CLI that builds and signs the desktop app moves from 2.11 to 2.12, the first that records the version in the signature. Run `npm ci` before the next desktop build.

Needs: desktop build · server replica redeploy

## 0.9.12 — 2026-11-11

- A linked device can no longer put markup into the hub's Devices page through its backup report: the hub refuses a backup acknowledgement whose revision is not a whole number, whether backup is on or off, and Devices always prints that revision as a number.

Needs: desktop build · hub redeploy

## 0.9.11 — 2026-11-11

- Large photo libraries open and scroll faster: the hub or computer reads a gallery's photos once and reuses that for every page, the year and month views and On this day until something in the folder changes, instead of re-reading the whole library for each request.
- An open gallery on the desktop or the web no longer downloads its loaded pages again every five seconds; it refreshes when something changes, at most every five seconds, and otherwise checks once a minute; the five-second check remains only while the device is syncing or cannot hear about changes.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.10 — 2026-11-11

- An idle hub or computer does much less work in the background: the status that the app, the tray and other devices keep asking for no longer recounts every file and version each time, only after something changed.
- The desktop asks for status less often: a window sent to the tray stops polling unless it is playing music, and the tray popover refreshes only while it is on screen.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.9 — 2026-11-11

- The phone stays responsive while it syncs many small files: transfer progress refreshes the screen at most once a second instead of once per finished file, and the folder list no longer recounts every file each time a setting is saved.

Needs: native build

## 0.9.8 — 2026-11-11

- In large folders the hub and desktop or server replicas do far less work for each changed file: accepting an upload or noticing a local change reads only the affected paths from the index instead of going through the whole folder several times, which matters most while a phone backs up a big photo library.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.7 — 2026-11-11

- With TalkBack or VoiceOver on, the phone's film player keeps its controls on screen instead of hiding them after three seconds, so pausing, seeking and closing no longer race a timer; the area that shows and hides them is announced as a button.

Needs: native build

## 0.9.6 — 2026-11-11

- Deleting photos from a gallery on the desktop or the web no longer says “Originals stay in Photos”, which is only true for photos uploaded from a phone. It now says the files leave the shared folder on every device that syncs it, that nothing is removed from a phone's own photo library and that History can restore them while retention keeps them, and it counts videos as videos (“Delete 2 photos and 1 video?”).

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.5 — 2026-11-11

- Connecting a computer to a hub with a mistyped address, or while the hub is off, now says “Could not reach a hub at <address>. Check the address and that the hub is running.” instead of “Internal error”, and an address that belongs to some other server says the same instead of blaming the pairing code.
- Error messages that name an address, such as that one or Change address's, are shown as written on the desktop, the web and the phone; they used to be replaced by “The operation stopped. Review the details and try again.” with the reason folded under Details.

Needs: desktop build · native build · hub redeploy · server replica redeploy

## 0.9.4 — 2026-11-11

- A folder the hub has stopped syncing here, or whose directory the hub cannot reach, can no longer be set up as a Movies & TV library; the dialog says what to do first. Before, the hub accepted it and its next hourly maintenance removed its only copy of that folder's files older than a day.

Needs: hub redeploy

## 0.9.3 — 2026-11-11

- If the hub goes back to an earlier state (its index or its disk restored from a copy), desktop and server replicas no longer replace their newer files with the hub's older ones. The folder says once that the hub went back and is then linked to it again as when it was first selected, which needs free space in the state directory of about the folder's size: files the hub no longer has upload, changed ones are kept as conflict copies or, when the hub still holds that version, moved to the Trash, and files deleted since come back.
- The hub now keeps a small `history.json` beside its index to tell a restored index from the one it replaced. Leave it in place when restoring an index copy, and carry it along when moving a hub's state.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.2 — 2026-11-11

- A symbolic link found in place of a synced folder or file (for example, after moving a folder to another disk and linking it back) now stops that folder with “Symlink requires attention”, on the hub and on desktop and server replicas. Before, the quick scan that follows a change read the link as a deletion and removed the folder's files from every device; only the periodic full scan stopped.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.9.1 — 2026-11-11

- On the phone, a synced folder whose directory disappears (for example, removed in the iPhone's Files app) now stops with “Local folder is unavailable. Stop syncing this folder and start it again to download it.” Before, the next download or shared file recreated it empty, and every file it had held was then deleted on the hub and on every other device.

Needs: native build

## 0.9.0 — 2026-11-11

- A file saved to Arca on the phone from another app now uploads on the next sync even when you went back to the other app right away or the hub was away; before, it could stay on the phone for up to six hours. The same holds for files and photos you add, rename or delete on the phone and for playlist edits.
- When the app sharing a file stops sending it, the sheet ends with “The other app stopped sending the file. Share it again.” instead of staying on “Preparing files…” for good, and a new share made meanwhile replaces the one being prepared instead of being dropped.

Needs: native build

## 0.8.50 — 2026-11-10

- The desktop and web photo viewer zooms like the phone's: pinch on the trackpad to zoom around the pointer up to 4×, double-click the photo to zoom in and again to see it whole, and drag or scroll with two fingers to move around a zoomed photo.

Needs: desktop build · hub redeploy

## 0.8.49 — 2026-11-10

- A podcast episode whose title repeats its show's name drops it, so The Wild Project lists “#390 - Mònica Bernabé | …” instead of “The Wild Project #390 - …”, on the desktop, the web and the phone. A title that only begins with the same words, such as “Monos estocásticos en directo” in Monos, stays whole.

Needs: desktop build · native build · hub redeploy

## 0.8.48 — 2026-11-10

- Sharing files to Arca from another Android app no longer stops with “Cannot read property 'layout' of null”: a sheet keeps its measured height before Android recycles the layout event.

Needs: native build

## 0.8.47 — 2026-11-06

- A Linux distribution can name itself in the device list: a daemon started with `ARCA_PLATFORM=arcaOS` shows “arcaOS” under its name instead of “Linux”. macOS and Windows always show their own platform.

## 0.8.46 — 2026-11-05

- Notices are smaller and quieter: a result such as “Device name saved.” or “Removed from Watch next · Undo” is a one-line pill on the floating surface with a green check instead of a full green card, and leaves by itself (after eight seconds when it has an action; on the phone, with a screen reader on, it keeps a close button and waits). Longer results stay cards.
- Warnings and errors keep their reason, action, Details and close in a tighter card with a smaller icon and text.
- On the phone and the Fold only the newest result shows, centred above the tabs, replacing the one before instead of piling up.
- On the phone a notice no longer appears twice when a sheet closes, and one already on screen no longer replays its entrance when a sheet opens or closes.

Needs: native build · desktop build

## 0.8.45 — 2026-11-05

- On the phone and the Fold, every step deeper (a sub-folder, an artist or album, a movie or show, the next setup step) slides in from the right and back slides out to the left, a new level opens at its top, and going back returns to its scroll position; switching tabs still just fades.
- The phone's video player fades in and out like the photo viewer, and its controls and its Audio and Subtitles panels fade instead of blinking on a tap.
- Now playing's Up next and the long-press actions in Search Arca open as the same sheet as everything else, and the mini player and the photo selection bar stay put under a sheet, rising in and falling out each time they appear.
- The desktop and web video player fades in and out like the photo viewer instead of cutting.
- Every list row hovers with the same tone, so History, Files, music and episode rows no longer turn darker on hover in dark mode, and dropdown options now show their hover in light mode.

Needs: native build · desktop build

## 0.8.44 — 2026-11-05

- On a Windows hub, deleting a movie or episode first stops the hub's own leftover conversions and subtitle extraction of that file, and if a probe or preview still holds it answers "This file is in use. Close it and try again." without recording the deletion, instead of recording it and then failing to move the file away on every sync.

Needs: hub redeploy · desktop build

## 0.8.43 — 2026-11-04

- The hub refuses a replica's restore, gallery link and gallery delete in a folder that replica does not sync, and Watch next edits in a library it neither syncs nor streams, with "Start syncing this folder on this device first.", so a stale view can no longer act on the wrong folder. Devices now report the libraries they stream (at once when Streaming is chosen) and the phone reports its folders right before linking an album, restoring or editing Watch next; Watch next in a streamed library therefore needs the desktop and the phone on 0.8.43 together with the hub.

Needs: native build · desktop build · hub redeploy

## 0.8.42 — 2026-11-04

- When a full backup finds that a version it already copied is damaged, it asks the hub to keep that version until the backup has repaired it, so hub retention can no longer remove the only good copy first.

Needs: desktop build · hub redeploy · server replica redeploy

## 0.8.41 — 2026-11-04

- On Windows, Remove from this device works right after closing a video played through the compatible stream, and a newer copy replaces the old one at once: Arca first ends the conversion still reading that file instead of waiting up to a minute for it.

Needs: desktop build · server replica redeploy

## 0.8.40 — 2026-11-04

- HEIC and HEIF previews decode at most two at a time, refuse photos above 50 megapixels and pass the decoded pixels on without copying them, so a burst of large iPhone photos uses at most about 1.5 GB instead of growing with every request.

Needs: desktop build · hub redeploy

## 0.8.39 — 2026-11-04

- The desktop no longer opens synced programs and launchers of the common kinds (`.app`, `.command`, `.sh`, `.exe`, `.bat`, `.lnk`, `.AppImage` and the others SPEC lists): their file detail offers only Show in Finder or Show in folder, and the app reveals such a file even if asked to open it.

Needs: desktop build · server replica redeploy

## 0.8.38 — 2026-11-04

- A full backup no longer stops at an object that fails verification: it keeps copying everything else, reports the damaged object by its hash, never tells the hub that revision is backed up, and downloads it again every hour until it verifies.
- Once an hour a full backup re-verifies a batch of the objects it already stores and repairs any damaged one from the hub while the hub still keeps it; recovery refuses a backup whose latest version of a file is damaged or missing.

Needs: desktop build · server replica redeploy

## 0.8.37 — 2026-11-04

- A desktop or server replica that keeps a Movies & TV library deletes a movie or episode from its own copy and lets sync carry the deletion, so an edit that never reached the hub goes to the Trash instead of being overwritten; a replica that only streams still deletes through the hub.
- Arca 0.8 is the phase 1 release.

Needs: desktop build · server replica redeploy

## 0.8.36 — 2026-11-04

- In the video player the 10 and 30 second skip buttons show their number beside the arrow instead of on top of it, where it was unreadable.

Needs: desktop build · server replica redeploy

## 0.8.35 — 2026-11-04

- Start syncing warns "Not enough space: X to download · Y free" and stays off when a folder will not fit the destination, on the desktop and on the phone and the Fold.
- A folder in conflict lists its conflict copies in a card above Files, and Resolve conflict shows the first line of a text version or a thumbnail of an image under each version; hubs and server replicas need the new daemon for the previews.
- The photo viewer names the file, its capture date and coordinates under the photo, and Settings puts Tailscale, Local network and Device discovery right after the hub or sync sections instead of below media and backup.
- Pending photo uploads on the phone are rows that say why each failed, with Retry sending that photo now, or Dismiss for one no longer on the phone.
- The System, Desktop, Phone and Auto views were corrected against the code: control and sidebar sizes, the seven type roles, Settings order, the Erase wording and a dimmed Not on this phone row; unused kit rules were removed.

Needs: native build · desktop build · hub redeploy

## 0.8.34 — 2026-11-03

- A hub moved to another computer with its state copied can be followed from the desktop and server replicas: Change address… on the hub row (or `arca relocate URL`) checks that the new address is the same hub with this device still paired and not an older copy, then keeps syncing with the same pairing, folders and files, without downloading what it already has or adding a second entry on the hub. Phones do the same from the hub row's ⋯ in Devices.
- Disconnect… works while the hub is unreachable: Disconnect anyway (or `arca disconnect --force`) disconnects keeping local files, and leaves a stale entry the hub's administrator can remove. On the desktop and the phone, Change address… and Disconnect… live in the hub row's ⋯.
- A library that streams carries a STREAMING tag on Folders, on the desktop and the phone, instead of ending its line in “Streams from hub”, so the line keeps its size or what plays offline.

Needs: desktop build · native build · hub redeploy

## 0.8.33 — 2026-11-03

- With the hub away, a library that streams says Offline on Folders, on the desktop and the phone, and counts what still plays here, such as “2 downloads to watch”, instead of reading as if streaming still worked.
- With the hub away, a streamed Movies & TV library on the desktop shows only its downloads under “Offline · showing your downloads”, like the phone, instead of the whole library with blank posters for titles that cannot play.

Needs: desktop build · native build · hub redeploy

## 0.8.32 — 2026-11-03

- Android phones read, play and sync files whose names contain square brackets or a vertical bar, such as `06 Everchanging [Acoustic].mp3`, instead of failing with “Illegal character in path”.

Needs: native build

## 0.8.31 — 2026-11-03

- Erase this device and Erase this hub finish even when the system refuses to delete a folder, such as one placed directly in Documents on a Mac: Arca deletes what it is allowed to, leaves that folder in place and names it, instead of staying stuck halfway. This lets a device whose hub is gone be erased and connected to a new hub.

Needs: desktop build · hub redeploy

## 0.8.30 — 2026-11-02

- No change for people using Arca; fixes an intermittent Windows test failure that blocked publishing.

## 0.8.29 — 2026-11-02

- The desktop window opens 1200 px wide instead of 1080, so with the wider sidebar Devices shows version, folders and last seen in aligned columns again instead of folding them into one line per device.
- The desktop app notices a new version even when it stays in the tray for days: it checks six hours after the last check by the wall clock, so sleep and a hidden window no longer skip it, and again when you open the window or the tray an hour or more after the last check.

Needs: desktop build · server replica redeploy

## 0.8.28 — 2026-11-02

- Related on movie and show pages, and the "Because you watched" picks in Watch next, no longer come up empty or with one odd title in a small library: after the collection, the franchise and TMDB's recommendations, the hub also matches titles by rare keywords, genres, shared cast and year, so matched titles get fuller rows, and two copies of one film show once.

Needs: hub redeploy

## 0.8.27 — 2026-11-01

- Movies and shows matched on TMDB offer Trailer on desktop, web, phones and the Fold, which opens the official trailer on YouTube outside Arca. The hub gets it in the TMDB request it already makes, so nothing else leaves it; kids titles never show it, and it is hidden while the hub or the internet is away.
- A video title's trail reads Folders › library › title, without the tab it was opened from, and the library crumb returns to that tab. Music and video trails share a quieter style: soft crumbs, even gaps around the chevrons and the current place in bold, cut with an ellipsis when long.

Needs: native build · desktop build · hub redeploy

## 0.8.26 — 2026-11-01

- The phone's share picker no longer shows Close beside Back, so leaving the picker never throws away the files being saved; Close stays on the Save step.

Needs: native build

## 0.8.25 — 2026-11-01

- Podcasts and long audio on the phone resume where they stopped after the app is closed, even before the hub answers or while it is unreachable: the phone keeps its last known positions on the device and reads the saves its player has not sent yet, instead of starting the episode from 0 and then overwriting the right place on every device.
- Resuming from Bluetooth, the notification or Android Auto after the system closed the app starts from the latest saved place, not from the last pause or track change.

Needs: native build

## 0.8.24 — 2026-11-01

- Desktop and phones now draw from one design system: a single token source sets the same spacing scale (4 to 32), four radii and six type roles on both, replacing the one-off sizes that made spacing and corners differ from screen to screen. Captions on the phone are a step smaller, dialogs, notices and sheets share the 12 corner, onboarding and sign-in titles use the title size, and pairing and access codes use one display size on every device.
- Notices, dialog titles and segmented controls sit balanced: the close button no longer leaves extra space under a notice's text, a dialog's title line centres on its icon tile on desktop and phone, and segmented controls stand exactly at the control height.
- One set of components on both: buttons are primary, secondary, ghost or danger in two sizes, with danger only on the button that confirms a deletion; rows share one geometry and folders not selected lose the dashed outline; one inline message in neutral, warning or error tone replaces callouts, path checks and explanation cards; a field's hint or error always sits under it.
- Phone sheets keep their action in a fixed footer and close by the close button, a swipe or back, without Cancel. Now playing sits on the plain page with only the play button in the accent.
- Saving a shared file on the phone is one step: "Save to" starts at the last destination used for that hub, Change opens a picker in the same sheet with Recent and New folder…, and the button reads Save N files.

Needs: native build · desktop build · hub redeploy

## 0.8.23 — 2026-10-31

- Keep on a Movies & TV library now works like an Audio library on desktop, servers and phones: a complete two-way folder at a destination, with View folder and Open in Finder, played from the local copy. Libraries kept the old way keep their downloads until Stop syncing.
- The hub keeps older versions of Movies & TV files changed or deleted through Arca under its usual retention, moved into a hidden `.arca-versions` folder on the library's own disk instead of copying the library, so restore works as in any folder. A Movies & TV folder must sit on one disk.
- Folders on desktop refreshes as soon as a library is started with Stream, without switching views.

Needs: native build · desktop build · hub redeploy

## 0.8.22 — 2026-10-31

- The Umbrel package is gone: Arca ships for servers as the Docker image only, and the server sign-in and setup screens always show the Docker web-code command.
- Docs stop describing Arca as a pilot: the maintainer's servers are named as such, Atlas as the hub and Casa as a replica.
- Audio and Movies & TV libraries you have not started wait under On hub · not selected on desktop and phones alike, and Start syncing asks Stream or Keep (Keep by default for Audio, Stream for Movies & TV). Libraries that streamed without a choice show there once; their downloads stay.
- Phones can keep again: an Audio library as a full two-way copy, and a Movies & TV library by downloading every movie and episode, new ones too.
- The last setup step on a desktop or server replica lists the hub's folders with a switch each, and Stream or Keep for media; phone setup offers the same choice and counts only what downloads.

Needs: native build · desktop build · hub redeploy

## 0.8.21 — 2026-10-31

- Players can fetch only current visible gallery and audio content, so their credentials cannot retrieve unrelated stored objects by hash.
- Browser sessions behind HTTPS use a host-only secure cookie, reducing the risk of cookie interference from other subdomains.
- Android opts out of cloud backup of app data and removes the unused overlay permission.
- HTTP pairing and bearer access now need the LAN setting from IPv6 and other untrusted peers. Tailscale peers keep working, including on a Docker hub that cannot read Tailscale status, and browser access is unchanged.

Needs: native build · desktop build · hub redeploy

## 0.8.20 — 2026-10-31

- A desktop starting to sync an Audio or Movies & TV library chooses Stream from the hub or Keep on this device: a streamed Audio library plays from the hub with nothing copied, and a kept Movies & TV library downloads every title and follows the hub, stopping before the disk runs low. To change mode, stop syncing and start again.
- In a streamed Audio library the ⋯ of an album, artist or show and of each track downloads it for offline listening, cancels the download or removes the copy from this device, on the desktop and now on Android phones and the Fold, which stream every Audio library they start (one already kept on a phone stays a complete copy) through the lock screen, Bluetooth and Android Auto; replicas and phones also delete in Audio libraries through the hub.
- Download states read as one quiet icon instead of a text tag, in Movies & TV on the desktop and the phone and in Audio on the desktop: a dashed circle while waiting, a ring that fills while downloading and an arrow once downloaded, with the words in the tooltip and the accessibility label.
- On phones, a folder the hub offers is one row that opens Start syncing, so its name and size keep their line.
- Messages and labels inside the desktop, phone and daemon stop naming the app they are shown in ("Search", "The app closed unexpectedly", "Could not read or write…"); the name stays in menus, notifications, system settings, the folder marker and where it names another device.

Needs: Casa redeploy (first: older hubs refuse replica streaming) · desktop build · native build

## 0.8.19 — 2026-10-30

- The sidebar update card puts its mark beside the text, as the tray does: the download icon beside "v0.8.19 is available", the busy dots beside "Updating to v0.8.19", with no second line in the card or the tray.
- App text stops naming the app it is shown in: versions read "v0.8.19", and messages such as "Could not read this library", "Keep the app open to finish syncing" or "Files are copied and verified before switching" drop "Arca"; the name stays in menus, notifications and system settings, and where it names another device.
- Text fields, fields with an icon and dialog buttons share the 32 px height of every other control, set once in the base components instead of per dialog or settings row.
- Device rows give long names the free space and fit the longest last-seen date; in narrower windows, the default size included, each row stays one two-line row, with version, folders, size and last seen continuing the device line, instead of leaving the role and ⋯ on a line of their own.

Needs: Casa redeploy · desktop build · native build

## 0.8.18 — 2026-10-30

- Movies & TV titles can be deleted from desktop and phone, as the TV already could: Delete movie…, episode… or show… (and Delete season N… on the phone) always confirm and remove the file from the hub for every device, including from a desktop or phone that only streams the folder; the download on that device goes with it.
- Every movie and episode keeps all its actions in one ⋯ (Download, Cancel download or Remove from this device, then Delete), and the row shows only its state; the season bar no longer carries season-wide download controls. "Remove download" now reads "Remove from this device".
- Play and Continue skip an episode already watched that kept a saved position, so a show resumes on the next unwatched episode.
- Sizing and type pass on desktop and phone: one type scale and tag style for counters, a cleaner mini player without Next and a one-line status card, notices that sit above the tab bar, rail labels and rows that keep their size with large text, and Fold title pages in one column.

Needs: Casa redeploy · desktop build · native build

## 0.8.17 — 2026-10-30

- A TV deletes only in video and audio libraries, unexpected errors answer `Internal error` instead of the exception text, pairing names refuse control characters, a hub catalog with unusable fields is refused when connecting, and no name may exceed 255 bytes.
- The state directory is made private (`0700`) every time Arca starts, one device holds at most four waiting `/v1/events` requests, a web sign-in request is capped at three pending per address, and a browser session ends when the device that approved it is revoked or loses web approval.
- Deleting a file on a replica checks it again after verifying it, so an edit made meanwhile is never deleted, and a file another program holds answers "in use" instead of failing; renaming works on disks without hard links; a busy object no longer stops the hourly cleanup and the Windows Recycle Bin gets paths in batches that fit.
- The index records a schema version, so an older daemon refuses a newer index instead of failing on its first write, and a status poll hashes each stored object once instead of on every request.

Needs: Casa redeploy · desktop build

## 0.8.16 — 2026-10-29

- Erase only deletes folders that are still Arca's: a shared folder must still hold its `.arca-volume` marker, and the backup location its backup state. A folder you recreated by hand at the same place after Stop syncing here, or a reused backup path, now survives Erase.

Needs: desktop build · Casa redeploy

## 0.8.15 — 2026-10-29

- Erase never deletes the folder that holds Arca's state, or any folder above it, even when a shared folder was registered with different capitals or a short name (`/USERS/name`, `c:\Users\name`, `RUNNER~1`) on macOS or Windows. Choosing a folder, a move or backup destination, or the setup root applies the same check.

Needs: desktop build · Casa redeploy

## 0.8.14 — 2026-10-29

- Subtitles and Kodi `.nfo` files are parsed in time proportional to their size. A crafted `.srt` or `.nfo` synced into a Movies & TV folder could keep the hub busy for minutes on every library build or subtitle request, and the phone's player for longer.

Needs: Casa redeploy · native build

## 0.8.13 — 2026-10-29

- `.arcaignore` is limited to 200 rules and 64 wildcards, each rule at most 256 characters with at most two wildcards and one `**` before the end. A crafted rule could make the hub and every phone spend minutes matching one path; now the hub refuses it when a device proposes or saves it, and a folder that already has one stops with an error naming the line.

Needs: Casa redeploy · native build

## 0.8.12 — 2026-10-29

- The hub web now only answers browsers that reach it by an IP address, a single-label or `.local` name, its Tailscale name or a name you list in `network.webHosts` or `ARCA_WEB_HOSTS`. A page on another domain that points its DNS at the hub can no longer request web approval, try sign-in codes or use a session. The Umbrel code page applies the same rule, but the Umbrel package still runs hub 0.4.1 until it is updated.
- Web approval prompts show the address the browser used, next to its IP.

Needs: Casa redeploy · desktop build · native build

## 0.8.11 — 2026-10-29

- A TV deletion with a missing or malformed path answers 400 instead of a 500 that echoed the exception.
- The Windows test run also waits for the video indexer before deleting a film it may still be probing.

## 0.8.10 — 2026-10-29

- The Windows test run no longer fails when a film is deleted right after being downloaded: the test now reads the whole download first, as a player would, instead of deleting a file the hub still has open.

## 0.8.9 — 2026-10-29

- A paired TV (Player) can delete videos, photos and music: it sends the deletion to the hub, which removes the file and records it under the TV's name, so every copy follows. Photos and music keep their history; a Movies & TV deletion cannot be undone. The TV still cannot rename, restore, upload or change `.arcaignore`.

Needs: Casa redeploy

## 0.8.8 — 2026-10-27

- The update row in the tray now installs: Install starts the update without opening the window, and while it runs the row reads "Updating to Arca X" with no button. Before, it only brought the window forward and nothing was installed.

Needs: desktop build · server replica redeploy

## 0.8.7 — 2026-10-27

- Desktop: Sync now stays in place while it runs and Settings shows synchronization as a status pill; launch says "Starting Arca…"; updates say what they will do and the tray uses the app's words; notices close with one ×, and info notices with an action wait for you; Files rows show when each file changed, History offers Show all changes when empty, and deleting names the file.
- Desktop and web accessibility and feedback: page titles and focus follow navigation, folder cards with Review or Locate… are separate buttons, the wizard and web sign-in show busy and error states, Allow HTTP asks first, the video player shows loading and answers M, F and the arrow keys, and failed tracks, searches and libraries say so.
- Phone: photo selection has a bar above the tab bar with Clear and Delete…, confirmations stack the action over Cancel and name what they delete, pairing shows a rejected code under the field and prefills the model name, History rows lead with the file name, and Settings shows a dot when the device is not up to date.
- Phone: tapping outside a sheet closes it, notices announce themselves and close with one ×, a denied notification permission offers Open settings, going back keeps an album or show where you were, a show's Play continues the episode you were in, and Now playing is two panes on the Fold.
- The daemon reports when each file last changed on `/v1/browse`; older clients ignore it.

Needs: native build · desktop build · Casa redeploy

## 0.8.6 — 2026-10-27

- In desktop show pages, Download season sits to the right of the season control, and the season's download progress takes that space while it runs.

Needs: desktop build · server replica redeploy

## 0.8.5 — 2026-10-27

- Downloading a show says what is happening: the episode being downloaded shows "Downloading N%", the ones behind it say Waiting and finished ones say Downloaded, on desktop and on the phone.
- A season download has its own line under the season picker with its progress ("N of M" on desktop, a bar on both) and a Cancel that stops the queued and running episodes and keeps the finished ones; on the phone it is the only way to cancel an episode.

Needs: native build · desktop build · hub redeploy

## 0.8.4 — 2026-10-26

- No change for people using Arca: a release no longer fails when macOS keeps the verified installer's disk image busy for a moment after checking it.

## 0.8.3 — 2026-10-26

- No change for people using Arca: the test suite retries removing its temporary folders, so a file Windows has not released yet no longer fails a release.

## 0.8.2 — 2026-10-26

- A refined Arca mark everywhere: the door is now an arch inside the arch, the legs are a little lighter, the tile corners rounder and the door a brighter green, so it reads clearly at every size. The app icons, tray, launch animation, phone splash, favicon and website carry it.

Needs: native build · desktop build · hub redeploy

## 0.8.1 — 2026-10-26

- On Windows the compatible stream for MKV, AC3 and DTS files now starts: FFmpeg wrote its first part beside the running app instead of in the stream's own folder, so playback never began.

Needs: desktop build · server replica redeploy

## 0.8.0 — 2026-10-26

- Movies & TV: mark a hub folder with Set up as library… and it becomes a lightweight Jellyfin-style library on desktop, web and phones, with posters, overviews, ratings and cast from TMDB (optional, your own key in Settings → Movies & TV), movies, shows with seasons, a Watch next row on Home that never runs dry (what you are watching, each show's next episode, then daily picks from your own library: related to what you watched, new arrivals and what has waited longest, all chosen by the hub) and a Kids tab. The three library kinds are now named Photos, Audio and Movies & TV everywhere.
- Movies shows every movie as its own poster, a check on any poster marks it (or a whole show) watched without opening it on desktop and web, kids movies live only under Kids (shows always stay in TV Shows), A–Z skips a leading The, A, El, La…, and every movie and show page ends with Related: the rest of its collection, then its franchise (Star Wars: The Bad Batch with the Star Wars films), then what TMDB recommends, then films and shows sharing its TMDB keywords, worked out on the hub so desktop and phone show the same list. Watch next cards can be removed: a × on desktop and web, a long press on the phone and the Fold, and arca TV's hold OK. The hub keeps the title out of the row on every device until you play it again, and an Undo notice brings it back. Removing a started title keeps its saved position.
- Every video streams from the hub with resume positions, Up next, a choice of audio track, sidecar `.srt`/`.vtt` subtitles and the text subtitles inside MKV and MP4 files; each page shows its audio and subtitle languages as chips, and on the phone and the Fold its actions are one full-width Play or Resume with a row of equal tiles (Start over, Download, Watched) that never wraps, where a disabled Download says why. The desktop app and phones can download a movie, an episode or a season with its subtitles to watch offline; downloads go away when the hub no longer has the title, and positions watched away from the hub reach it when it is back without marking a replaced file watched.
- Files the player can't open directly, such as MKV in the desktop app or AC3 and DTS audio on Android, play through a compatible stream: the video is never re-encoded, audio the device plays is copied as it is, and any other audio becomes AAC with its channels kept. Erase stops active conversion sessions and TMDB lookups so late replies cannot restore erased metadata; oversized subtitles are rejected before loading them into memory, and unreadable metadata responses wait before retrying.
- The website presents the four libraries and arca TV, with one download card for each kind of device and a shorter FAQ, and a daemon whose container was killed and restarted no longer refuses to start because of the lock its previous run left behind.

Needs: native build · desktop build · Casa redeploy

## 0.7.97 — 2026-10-23

- Security updates for the image library (sharp), the TLS and QUIC crates desktop uses for updates and outbound connections, and development-only tooling in the root and mobile projects (Vite, shell-quote, brace-expansion, source-map-js).

Needs: desktop build · Casa redeploy

## 0.7.96 — 2026-10-23

- The website's mobile card now links to Arca on Google Play, with a dashed Coming soon in place of the App Store button until the iPhone app is listed; the desktop card shows Linux and Windows side by side and the mobile card's note sits at its bottom.
- In desktop Devices, the up-arrow of an outdated device no longer touches its version number.

Needs: desktop build · server replica redeploy

## 0.7.95 — 2026-10-22

- The website's hero is back to the design it had before 0.7.92, which broke the page.

## 0.7.94 — 2026-10-22

- The README is now a short orientation with the install, run and development commands; status, feature narration and operations point into SPEC, and it no longer lists Casa's address.

## 0.7.93 — 2026-10-22

- In desktop Devices, a device seen today reads just the time ("Seen at 19:18"), one seen yesterday says "Seen yesterday at 14:53", and older days name the date.

Needs: desktop build · server replica redeploy

## 0.7.92 — 2026-10-22

- In Devices on desktop, an outdated device's up-arrow now sits to the left of its version, so every version number lines up in the same column.
- The website's hero window now draws the real app (Folders, a photos row, a project syncing) and its floating phone card no longer covers the last row on a phone.

Needs: desktop build · server replica redeploy

## 0.7.91 — 2026-10-22

- Videos streamed to arca TV and other players start more smoothly: the hub now answers suffix ranges (`bytes=-N`) that players use to read the index of phone-recorded MP4s, and reads files in larger chunks.
- A device's last contact is written once every 30 seconds instead of on every request, so a player fetching many ranges no longer competes with sync for the database.

Needs: Casa redeploy

## 0.7.90 — 2026-10-22

- The desktop shell drops an unused internal command, with no change to the tray or to how Open Arca works.

Needs: desktop build · server replica redeploy

## 0.7.89 — 2026-10-22

- On the Fold and other wide layouts, photo wall tiles wider than 360 device pixels now sharpen to the 720 px preview once the wall stops moving, so large tiles stop looking soft.

Needs: native build

## 0.7.88 — 2026-10-22

- Desktop and server replicas that were already synced before the hub started sending each photo's added date now learn them once, with one metadata-only pass over the change feed that downloads nothing, so photos without a capture date stop showing "Date unknown" there. A replica paired with an older hub waits for it to be redeployed.

Needs: desktop build · Casa redeploy

## 0.7.87 — 2026-10-22

- A player can unlink itself from the hub: forgetting the hub on arca TV will delete its own device row instead of leaving a stale Player entry. arca TV must call `POST /v1/leave` when it disconnects.

Needs: Casa redeploy

## 0.7.86 — 2026-10-22

- On iPhone, cancelling a request while it is still being set up now stops it cleanly instead of risking a crash from a task created on a cancelled session.

Needs: native build

## 0.7.85 — 2026-10-21

- A device that only streams, such as arca TV, can pair as a Player: Devices shows it with a TV glyph, its app and version, and the folders it plays, instead of an empty Replica.
- A player's credential is read-only: it can browse and stream photos and music but cannot upload, delete, resolve conflicts or approve web sign-ins. A TV paired earlier must be removed and paired again to become a player.

Needs: desktop build · native build · Casa redeploy

## 0.7.84 — 2026-10-21

- On desktop and web, the ⋯ menu of the last device row is no longer cut off by its list, and a ⋯ menu near the bottom of the page now opens upward so every action stays visible.

Needs: desktop build · Casa redeploy

## 0.7.83 — 2026-10-21

- On the phone, podcast episode rows give the title the full width: the length moves to the second line beside the date ("Sep 24, 2026 · 1 h 20 min"), and once an episode is started that line shows the time left instead. Up next on Now Playing follows the same layout; songs keep their length column.
- Phone folder captions group thousands ("3,598 files"), and a folder's Recent rows use the same tinted glyph tiles and captions as History.
- In Replace hub, a folder whose local copy can be recovered shows a neutral Available pill, since green is reserved for verified states.

Needs: native build · desktop build · Casa redeploy

## 0.7.82 — 2026-10-20

- An automated retention test no longer fails intermittently on Windows build machines: its successive edits now differ in size, so they are detected whatever the file-time resolution.

## 0.7.81 — 2026-10-20

- Mobile Erase this device deletes local data even when background-task cleanup fails. Failed system cleanup stays pending and retries on launch; Arca also clears its scheduled and delivered notifications and forgets old notification responses before completing the reset.

Needs: native build

## 0.7.80 — 2026-10-20

- Erase this device and Erase this hub clear desktop searches, listening history and cached thumbnails, as well as diagnostic logs and abandoned configuration files. Interrupted interface cleanup resumes on launch when the browser allows its retry marker.
- Erasing desktop and mobile devices removes old database pages and waits for pending music writes, so local metadata and player files do not survive a completed reset. Hub content, Photos originals, exports and detached folders stay outside a device erase.

Needs: desktop build · Casa redeploy

## 0.7.79 — 2026-10-20

- Photo Info slides and fades while the photo area switches immediately to its final size, including when the panel closes. Progress bars update directly instead of animating their width.

Needs: desktop build · Casa redeploy

## 0.7.78 — 2026-10-20

- When all folders are selected, the Choose folders message now uses the same heading style as other empty states.

Needs: desktop build · Casa redeploy

## 0.7.77 — 2026-10-20

- Desktop setup now shows an example hub address before you type, with normal placeholder text and a monospace address.

Needs: desktop build · server replica redeploy

## 0.7.76 — 2026-10-17

- Retrying an edit after the same device has already sent a newer change no longer creates a conflict copy of its own older content. The newer file or deletion stays unchanged, and the device can finish synchronizing safely.

Needs: desktop build · Casa redeploy

## 0.7.75 — 2026-10-17

- Selecting a mobile folder now accounts for downloads still pending in other selected folders, so several selections cannot promise more storage than is available. Completed local files reduce the estimate, and simultaneous selections are checked in order.

## 0.7.74 — 2026-10-17

- Delayed or repeated Docker releases keep their version tags without moving `latest` back to an older release. Pending publications stay queued, and a failed promotion can retry without rebuilding the image.

## 0.7.73 — 2026-10-17

- Mobile preview timeouts no longer start extra renderers while earlier work is still running, keeping thumbnail generation within its concurrency limit and prioritizing visible photos.

## 0.7.72 — 2026-10-17

- Mobile thumbnails appear before cache cleanup starts. Large caches are maintained in small batches, and cleanup preserves files still being rendered.

## 0.7.71 — 2026-10-17

- Mobile galleries restore local paths for every previously listed photo after a restart, so large synchronized folders can reuse their existing thumbnails before the filesystem refresh finishes.

## 0.7.70 — 2026-10-17

- Desktop and web refresh playback positions every 30 seconds while an audio library is open, so podcast progress, remaining time and Continue details catch up with other devices.

Needs: desktop build · server replica redeploy

## 0.7.69 — 2026-10-14

- On the desktop, a song's row no longer keeps its progress bar and "N min left" after you move to another track: only the song that plays shows live progress, and the others show their length again. Podcast episodes still keep their saved position.

Needs: desktop build · server replica redeploy

## 0.7.68 — 2026-10-14

- On the desktop, Play on an album or playlist page now reads Pause while that album or playlist plays, and Play resumes the loaded track once paused instead of restarting the album.

Needs: desktop build · server replica redeploy

## 0.7.67 — 2026-10-14

- On the desktop, a podcast show's page shows Pause while one of its episodes is playing, instead of Continue, and goes back to Continue when you pause it.

Needs: desktop build · server replica redeploy

## 0.7.66 — 2026-10-13

- The Arca Synchronization notification and its Android service now appear only while a file is really being downloaded or uploaded; before, every sync cycle started them, so they flashed on and off all day even with nothing to transfer.
- With Background refresh off, leaving the app now stops the sync and no service starts; before, a sync started with the app open kept running in the background regardless of the setting.

Needs: native build

## 0.7.65 — 2026-10-13

- The phone no longer syncs all day: a scheduled cycle with nothing to transfer ends in seconds without re-walking any folder, folders are re-inventoried every six hours, on launch or after ten minutes away from the app, and the photo library every fifteen minutes at most; the OS background task runs one cheap cycle instead of a full scan.
- The Android sync service holds its wake lock on a ten-minute lease that only progress renews, and a run that shows no progress for ten minutes gives up, so a stalled sync can no longer keep the phone awake for hours (it had drained about 40% of a Fold's battery).
- Desktop and server replicas whose event stream answers poll the hub only every ten minutes as a safety net, instead of every 15 to 60 seconds; hub changes and local changes still sync within seconds.

Needs: native build · desktop build · Casa redeploy

## 0.7.64 — 2026-10-13

- In the native Mac app the onboarding screens keep the Arca logo and the steps clear of the red, yellow and green window buttons; the web and other platforms are unchanged.

Needs: desktop build · server replica redeploy

## 0.7.63 — 2026-10-13

- The desktop and web window no longer stays stale for 20–30 seconds when a change arrives while a status read is still running: the event now triggers one more read as soon as the slow one ends.

Needs: desktop build · server replica redeploy

## 0.7.62 — 2026-10-13

- In the native desktop app you can drag the window by an empty strip of the full-window photo viewer, as everywhere else; its buttons, the photo, videos and the Info panel still never start a drag.

Needs: desktop build · server replica redeploy

## 0.7.61 — 2026-10-13

- A card of On this day now takes you to its own photo, scrolled into view and tinted for a moment on the desktop, web and phone, instead of only to the start of its month, so you land among that day's photos ready to open one.

Needs: native build · desktop build · Casa redeploy

## 0.7.60 — 2026-10-13

- On the desktop and web photo wall, On this day no longer disappears for good after you open one of its cards and come back to the wall: it stays above the wall and is there when you scroll to the top.

Needs: desktop build · server replica redeploy

## 0.7.59 — 2026-10-12

- Large HEIC photos that Android cannot decode no longer leave "previews could not be made" on the phone: the grid and the background preparation pass both take the hub's preview, which is remembered, so Retry does not repeat the failing local attempt and the phone stops flooding its log.
- On Android any failure of the phone's own thumbnail generator on a HEIC photo, except path, storage or permission errors, goes straight to the hub preview instead of the JavaScript decoder that fails the same way.

Needs: native build

## 0.7.56 — 2026-10-12

- On the phone and the Fold, a favorite folder moves up to FAVORITES and leaves the Folders, Photos and Audio lists below, with the same files, size and state line as before; FAVORITES shows every pinned folder first and fills the rest of its five rows with pinned places.

Needs: native build

## 0.7.55 — 2026-10-12

- Search Arca on the phone shows photo results through the same thumbnail pipeline as the photo wall instead of decoding each full-size original: HEIC photos now show, and a search no longer loads dozens of 24-megapixel files.

Needs: native build

## 0.7.54 — 2026-10-12

- A podcast show in progress has Remove from Continue in its ⋯ menu on the desktop, the web, the phone and the Fold: it clears that episode's saved position, so the show stops reading as in progress.

Needs: native build · desktop build · hub redeploy

## 0.7.53 — 2026-10-12

- The resume card on the desktop and the phone has a ⋯ with Remove from Continue: it clears that file's saved position on the hub (also from a replica), so the next newest position takes the card; playing the file again brings it back.

Needs: native build · desktop build · Casa redeploy

## 0.7.52 — 2026-10-11

- An open music library on the phone re-reads the saved positions every 30 seconds and when you return to the app, so a podcast position saved on another device shows in the resume card and rows without leaving the folder.

Needs: native build

## 0.7.51 — 2026-10-11

- On Android the sleep timer and the podcast position saves run inside the playback service, so they keep working with the app asleep or reloaded; the app only sets and shows the timer, and saved positions reach the hub the next time it runs.

Needs: native build

## 0.7.50 — 2026-10-11

- The Podcasts tab in Android Auto opens on a Continue entry that resumes the newest episode you were listening to at its saved place, and every episode draws the car's partly played or played badge from the hub's positions.

Needs: native build

## 0.7.49 — 2026-10-11

- On the phone, a video in the photo viewer stays clear of the notch, camera cutout, status bar and gesture bar in portrait, landscape and on the unfolded Fold, instead of using fixed margins.

Needs: native build

## 0.7.48 — 2026-10-11

- On the phone, changing the linked albums or the videos setting no longer waits for pending uploads: photos queued from an unticked album (or videos once videos are off) leave the queue, while anything already uploaded, anything already part-sent and your photo library stay untouched.

Needs: native build

## 0.7.47 — 2026-10-11

- Desktop and server replicas date new and changed photos without capture information by the day they were added to the hub, like the hub does, instead of showing Date unknown; photos already synced to a replica fill the date in when they change or on a full resync.

Needs: desktop build · Casa redeploy

## 0.7.46 — 2026-10-11

- On this day cards on the phone load the hub's 720 px preview when a thumbnail is too small, instead of the 2048 px one, with their own cache budget: less data and memory for the same sharpness.

Needs: native build

## 0.7.45 — 2026-10-11

- A podcast show with a new episode carries a small New pill in its cover's corner instead of a word under the title; the caption keeps the day, and screen readers still say New.

Needs: native build · desktop build · Casa redeploy

## 0.7.44 — 2026-10-11

- Android Auto has a Podcasts tab: each show the phone holds, with its episodes newest first, instead of shows hiding at the end of Albums; Albums and the car's library shuffle now hold music only.

Needs: native build

## 0.7.43 — 2026-10-11

- Devices lines its rows up in columns: each device shows its Arca version (flagged with an arrow when older than the hub), its folders over their size and Connected or when it was last seen, between its name and its role chip; the Fold uses the same row, and the phone keeps one quiet line with presence as a dot on the device's icon and Disconnect as a compact button.

Needs: native build · desktop build · Casa redeploy

## 0.7.42 — 2026-10-11

- The tray popover opens inside the screen you clicked: above the click with a bottom taskbar, below it under a top menu bar or taskbar, never past any edge, including corners and a second monitor with a different scale (a Retina Mac with an external display included).

Needs: desktop build · server replica redeploy

## 0.7.41 — 2026-10-11

- After a crash, recovery always clears the leftover transfer files beside a file it repairs; on Windows a file timestamp slightly ahead of the clock could keep one behind.

Needs: desktop build · Casa redeploy

## 0.7.40 — 2026-10-11

- The phone no longer refuses to sync a folder that fits: choosing a folder, during setup or later, needs its own size plus a small margin free instead of twice its size, so 26 GB of photos sync with 40 GB free.

Needs: native build

## 0.7.39 — 2026-10-11

- Devices reads the same way everywhere: under each name the line says OS · folders · size, the Arca version appears only when a device is older than the hub, and every row ends in its role chip (Hub, Replica, Replica with Full backup); the Linked, Syncing, Running and Offline labels are gone. Devices now report their version to the hub.
- Importing a file on Android no longer stops the music: the app could be killed when a sync was cut short before its transfer service had started.
- Pressing play on a podcast episode paused at a later point on another device resumes there on the phone (including the lock screen, Bluetooth and Android Auto) and on the desktop; tapping the loaded episode continues it instead of restarting, and music tracks still resume where that device left them.

Needs: native build · desktop build · Casa redeploy

## 0.7.38 — 2026-10-11

- Sync handles races without losing work: an edit always wins over a deletion made elsewhere, an edit follows a file renamed on another device, a folder deleted elsewhere keeps files you added to it as conflicts, a file that keeps failing no longer holds every other device back, and a crash while a file is being replaced leaves no stray conflict copy.
- After a start, devices read "Checking hub…" until the hub answers instead of reporting a stale state, the last sync time survives a restart and only counts cycles that finished cleanly, and the desktop shows Service stopped with Start service at once while it keeps looking for a daemon that is still starting.
- The web admin reads Offline with "Cannot reach <device>" only after two failed reads in a row and recovers as soon as the device answers; a folder with a few files that would not sync says "Could not sync N files" instead of Path missing.
- Dark palette selection, memory previews, music indexing counts, the Fold's history revisions at large text sizes and the phone header summary no longer break or crop.

Needs: native build · desktop build · Casa redeploy

## 0.7.37 — 2026-10-11

- The photo wall groups by month only: no day labels, the month title stays at the top while its photos pass under it, and the Years · Months · Days control is gone on the desktop, web and Fold; pinch or ctrl+wheel still zooms, and the phone's levels now read Photos, Months and Years.
- On this day cards keep their photo look but take the wall's current row height at a 4:3 shape, in one row that scrolls sideways and loads a preview sized to the screen; the phone shows the same photo cards instead of text cards.
- The sidebar shows the logo alone and the status card now opens with this device's name and whether it is the Hub or a Replica; on the phone Settings opens with This device, and on the Fold the device's state sits at the foot of the navigation. Narrow windows keep their status on one line.
- Gallery pages from the hub no longer carry per-day counts that no client reads.

Needs: desktop build · native build · Casa redeploy

## 0.7.36 — 2026-10-10

- The photo wall is calm and sharp again: days keep their labels but flow together in full rows, tiles load a preview sized to the screen (a new 720 px hub preview), undated photos come after every month, and zeroed or epoch capture times fall back to the file date instead of "1970".
- One search finds everything: Search Arca groups folders, songs, albums, artists, shows, episodes, playlists, photos and files and opens each where it lives (a song plays in its album, an episode resumes, a photo opens in its gallery); libraries and folders no longer have a search of their own, and the search entry is quieter on the desktop and the phone.
- Podcasts open as a cover grid where shows in progress come first with their own play button and a finished episode no longer reads New, the sidebar and the Fold gain per-device Favorites ordered like Folders, folder states colour their tile instead of adding pills or rings, the tray popover only lists what needs attention, and the Just arrived row is gone.
- A cleaner Arca mark (one refined arch, a calm draw-in at sign-in, a door that breathes while Arca works, the arch as the placeholder for unloaded photos, covers and empty folders, new desktop, tray and phone icons), and every menu, dialog, tooltip and notice now leaves as smoothly as it arrives.
- The phone no longer re-reads every file each hour or on Sync now, trusts what it just downloaded, resumes interrupted downloads after local changes upload, keeps Android transfers through a brief Wi-Fi drop, and prepares each photo preview once; pull-to-refresh on Folders replaces the header Sync now.

Needs: native build · desktop build · Casa redeploy

## 0.7.35 — 2026-10-09

- Podcasts are recognised on their own (Podcast genre, dated downloads without an album or track number, long untagged audio) and get their own shows, newest first, with lengths like "1 h 10 min"; a folder of only podcasts opens straight on its shows with the podcast glyph, and search finds shows and episodes.
- Long episodes and tracks remember where you stopped, on every device through the hub: a "Pick up where you left off" card, progress and time left on each row, and Delete… removes an episode from every device while History keeps it.
- A sleep timer (30 minutes, 1 hour or end of the episode or track) pauses playback, fading out over 5 s on the desktop; episodes play without shuffle or repeat and music gets its choice back.
- Audio libraries have one way back: a single trail on the desktop and one back arrow on the phone, tabs only when there are two or more, and on the Fold the show or album opens beside the list.
- Lists share two row heights; Folders groups Folders, Photos and Audio and Devices is one list with the hub first; hover changes only the fill, and long names end with an ellipsis instead of wrapping.

Needs: desktop build · native build · Casa redeploy

## 0.7.34 — 2026-10-09

- The phone's and the Fold's gallery reads as days: each day has a heading and count, a busy day opens with a large tile, quiet days share one group, a pill names the level while you pinch, the Fold has a Years / Months / Days control and On this day shows earlier years from the hub.
- Lists share one rhythm on the desktop, the phone and the Fold: cards 12 apart, rows padded 12 by 16, phone rows at least 48 dp tall, labels 8 over their list and sections 24 apart.
- Small controls answer when touched: cards lift on hover, Copy turns into a tick, menus drop in, changed counts roll and status pills cross-fade on the desktop; the switch knob slides, selected photos settle with a tick and Sync now shows a tick when it finishes on the phone.
- On the phone, the mini player's cover grows into Now playing, and on the desktop closing the photo viewer shrinks the photo back into its thumbnail.
- "Music library" is now "audio library" everywhere in the app, so Enable audio library opens the way for podcasts; inside a folder you can swipe from the left edge to go back, and on iOS an arch mark follows the pull on Folders.

Needs: desktop build · native build

## 0.7.33 — 2026-10-09

- On the desktop, choosing Conflicts or Deleted in History no longer redraws the page, so the shake is gone: the buttons and the list update in place with a short fade.
- The search palette now drops in with its first results rising one after another, and the selected pill of every segmented control, like Artists, Albums, Playlists and Recent, slides to the new choice, on the desktop and on the phone.

Needs: desktop build · native build

## 0.7.32 — 2026-10-09

- A device that backs up the hub, like the umbrel server, now carries a Backs up hub tag in the Devices list on a desktop that is not the hub, and a Backs up hub tag on the phone and the Fold.

Needs: desktop build · native build

## 0.7.31 — 2026-10-09

- On the phone and the Fold, a photo grows out of the tile you tapped and shrinks back into it on Back; on the Fold a folder's icon travels into the folder header.
- The selected tab's tint slides to the new tab, a syncing folder draws a progress ring around its icon while a file transfers, and pulling Folders down starts a sync.
- Buttons and action rows shrink slightly while pressed, like folder rows. Reduced motion turns all of it off.
- Still on the board: the mini player's cover growing into Now playing, the edge swipe back and the arch mark that follows a pull.

Needs: native build

## 0.7.30 — 2026-10-09

- Devices goes back to its list: Hub connection, then one row per device, on the desktop, the phone and the Fold. The network map with its report lines is gone.
- History goes back to day groups without the 30-day activity strip, the per-device day summaries and the away banner. The activity-days endpoint goes with them.

Needs: Casa redeploy · desktop build · native build

## 0.7.29 — 2026-10-09

- On the phone and the Fold, the first six folders under "Selected on this device" rise in one after another when Folders first shows, and a folder that appears while you are looking at the list rises once and glows briefly, like on the desktop.
- A folder row you press shrinks slightly under your finger. Reduced motion turns all of it off.
- The remaining moments of the mobile motion proposal (shared elements, edge swipe, pull to sync, sync ring, tab tint slide) stay on its board until they are built and checked on a device.

Needs: native build

## 0.7.28 — 2026-10-09

- On the desktop and the web, motion shows where things come from: a photo opens from its own thumbnail, a folder card's icon travels into the folder header, and the first rows of a new page rise in one after another.
- A file that arrives through sync while you are looking at the list rises once and its row glows briefly; rows already there and refreshes stay still. Closing the photo viewer is still immediate.
- Three new motion tokens (shared, stagger, settle) are zeroed under reduced motion and mirrored for the phone.

Needs: desktop build · server replica redeploy

## 0.7.27 — 2026-10-09

- Folder cards on the desktop and on the phone go back to the folder's type icon: Images for a photo folder, Music for a music library, Folder for the rest. The photo mosaic, the stack of covers and the line naming the last file touched are gone, along with the read the hub served for the covers. The Just arrived strip and the conflict ring stay.

Needs: Casa redeploy · desktop build · native build

## 0.7.26 — 2026-10-09

- On Android, tapping the mini player opens Now playing as a full page that slides up: Playing from the album or playlist, the cover, the title with the artist and the album as links to their screens, the scrubber, the transport and an Up next row that lifts the queue; tap a track there to play it. On a wide Fold the page fills the window with the queue beside the player.
- The page uses the accent tint, not a tint taken from the cover, and the cover does not travel from the mini player; both need your validation before they are built. While shuffling, Up next says the order is chosen as you go.

Needs: native build

## 0.7.25 — 2026-10-09

- The phone's photo viewer opens without its bar: tap once to show it with a filmstrip of neighbouring photos and your position, and tap a thumbnail to jump there. Drag the photo down to close it (it shrinks and the background fades; let go early and it springs back), and swipe up to open Info as a sheet; swiping the sheet's header down closes it.
- On the Fold, Info stays a side panel opened by its button and swiping up does nothing; dragging down still closes. The photo shrinks in place rather than settling into its grid tile. TalkBack and VoiceOver get actions for the details, the controls and closing.

Needs: native build

## 0.7.24 — 2026-10-09

- The phone's Folders has a Search Arca field that opens a full-screen search of file names, photos, folders and music tracks (title, artist, album) across every folder on the phone, with All, Files, Photos and Music scopes, your last searches and quick actions. It reads only what the phone holds, so it works offline.
- On a wide Fold the search opens as a centred dialog with a preview of the selected result beside the list. Tapping a result opens the folder or the file's detail, not the photo viewer or the album.

Needs: native build

## 0.7.23 — 2026-10-09

- On the phone, image rows in Files show a thumbnail and a long press on any file opens a peek with the photo, or the first lines of a text or Markdown file, plus Open and Share. File detail shows the same preview above its stats.
- On a wide Fold, tapping a file fills a preview card in the side column instead of leaving the list, with an Open button. HEIC photos keep their icon because the phone cannot draw them, and audio and video keep theirs.

Needs: native build

## 0.7.22 — 2026-10-09

- Command-K (Control-K on Windows, Linux and the web) or the new Search field in the sidebar opens a palette that finds folders, files, photos and music tracks by name from any page, with All, Files, Photos and Music scopes, arrow keys and Enter, and your recent searches. Typing a short action name such as "sync" offers Sync now, Pause sync, Choose folders and Open Settings.
- A photo or a track opens its file detail from the palette, not the viewer or the album. The search reads only what this device already holds.

Needs: Casa redeploy · desktop build

## 0.7.21 — 2026-10-09

- Press Space on a file in a folder's Files list to open a Quick Look: the photo or a video's poster, or the first lines of a text, Markdown or code file. The arrow keys move through the folder's files, Space or Esc closes it and Enter opens the file.
- A file's detail page shows the same preview above its stats. Audio and other types keep their icon and metadata, and audio does not play in Quick Look.

Needs: Casa redeploy · desktop build

## 0.7.20 — 2026-10-09

- The phone's Folders opens with a Just arrived row of the three newest changes, and each folder row shows its newest photos or covers, a line with its latest change and its device, and no longer the path. A folder with a conflict draws its tile in the warning colour.
- The phone draws no progress ring on a syncing folder: it does not report per-folder file counts, so the nine-dot stays.

Needs: native build

## 0.7.19 — 2026-10-09

- Folders opens with a Just arrived strip of the three newest changes across your folders, each with the device that made it, and every folder card now shows what is inside: a photo folder a 2×2 mosaic of its newest photos, a music folder a stack of its newest covers, and a line with its latest change. The path moved to the folder's detail.
- While a folder syncs, a ring around its tile fills with the files checked or sent, replacing the thin bar; a conflict draws the ring in the warning colour.

Needs: Casa redeploy · desktop build

## 0.7.18 — 2026-10-09

- The desktop and web gallery now reads as days: each month is split by day with headings like "Saturday 12 September · 12 photos", a busy day opens on a large photo beside the next four, and runs of quiet days share one block under their date range. Above the first month, On this day brings back photos taken on today's date in earlier years.
- A Years / Months / Days control in the gallery header switches density: Years and Months show one representative photo per period with its count and open the days at that period. The default is Days, the photo wall.
- The hub and replicas answer three new gallery reads (per-day counts, year and month periods, photos from earlier years on a date); only capture dates are used.

Needs: Casa redeploy · desktop build

## 0.7.17 — 2026-10-09

- The phone's History gets the same Last 30 days strip: touch and hold a bar to read its day, lift to jump the list there. Each day heading counts the changes and the devices behind them, and a banner "Changed while you were away" appears when you come back after four hours or more. On a wide Fold the day groups sit beside the selected revision, with its device, time and File history.

Needs: native build · Casa redeploy

## 0.7.16 — 2026-10-09

- History opens with a Last 30 days strip of daily activity: tap or press a bar to jump to that day, and a conflict or a deletion shows as a coloured dot. Each day heading now says how many changes were made and by which devices, and a banner "Changed while you were away" counts what changed since you last had the window open after four hours or more.
- The hub and replicas answer a new per-day activity read, so a replica shows its hub's counts and keeps the last ones while the hub is away.

Needs: Casa redeploy · desktop build

## 0.7.15 — 2026-10-09

- The phone's Devices screen now shows the same network map: the hub row with a branch to each device, solid when it reported in the last five minutes, dashed when older and absent when it never did, with "Reported 2 min ago" under each name. With the hub away the branches disappear and rows read as last known. On the Fold the map sits in the side column beside the device list and choosing a device highlights its row.

Needs: native build

## 0.7.14 — 2026-10-09

- Devices opens on a Network map: the hub on top and every authorized device under it with the time of its last report. A solid line means a report in the last five minutes, a dashed one an older report and no line that the device never reported. Choosing a device highlights its row below; with the hub away the lines disappear and the times read as last known. The line says when the hub last heard from a device, never that it is synced.

Needs: desktop build · server replica redeploy

## 0.7.13 — 2026-10-09

- On a desktop or server replica, History, Recent and file detail now name the replica's own changes and every other device by name instead of "Device" plus eight characters. The hub's catalog hands each replica its own device id and the device names, and a replica keeps them for when the hub is away.

Needs: Casa redeploy

## 0.7.12 — 2026-10-09

- In Android Auto, a long list of artists or albums, or an artist with many albums, now opens on letter folders (A, B, … and # for digits and symbols, splitting further, or into numbered ranges, when a letter is still long), so every artist and album is reachable instead of only the first few hundred.

Needs: native build

## 0.7.11 — 2026-10-09

- In the web interface of a server replica, the conflict dialog's download links now work: they download the copy the server holds, and a version the server does not hold has no link instead of a link that failed.

Needs: desktop build · Casa redeploy

## 0.7.10 — 2026-10-09

- Two automated tests that failed intermittently on slow build machines now wait with margins that do not depend on the machine's speed, so a release is no longer held back by them.

## 0.7.9 — 2026-10-09

- On Android, Add files from the Files picker no longer freezes the app while a large file is copied: each pick is copied in the background and imported from there.

Needs: native build

## 0.7.8 — 2026-10-08

- On the phone, a sync that stops right after the hub reports a conflict (the connection drops, the app is closed, or you rename or delete something) no longer overwrites the other device's newer version on the next sync: that version stays where it is, and the phone's own change is kept as a conflict copy.

Needs: native build

## 0.7.7 — 2026-10-08

- Without the hub, a History filter or folder with no saved entries reads its normal empty state ("No conflicts", "No deleted files") instead of "History unavailable offline", which is kept for when nothing is saved, and a folder's Copies say "Hub unavailable. Showing last known copies." whenever the list comes from saved data.

Needs: desktop build · Casa redeploy

## 0.7.6 — 2026-10-08

- A hub that accepts connections but never answers no longer stalls the desktop: after the first saved view times out the rest answer at once from saved data, and Sync now says plainly that the hub is unavailable.
- On the phone, saving the device name, Photo Info and the gallery give up quickly, Add photos… and Change album… never ask a hub known to be away (Change album… now repairs a damaged album offline), and a hub lost during the music step ends the sync instead of reporting it complete.

Needs: native build · desktop build · Casa redeploy

## 0.7.5 — 2026-10-08

- The desktop window now shows Offline and the way back within a few seconds of the daemon knowing, instead of 20–25 seconds later, and pausing and resuming while the hub is away no longer erases why the device is offline.

Needs: desktop build · Casa redeploy

## 0.7.4 — 2026-10-08

- On the phone, with the hub away, a track you rename or delete follows at once in its album, Shuffle, search, playlists and Android Auto instead of staying listed as playable, and Delete file… and Delete playlist… work on anything you added or edited offline, after a confirmation that says such a change cannot be undone; a track that is not on the phone reads "Not on this phone yet" while offline rather than "Downloading".

Needs: native build

## 0.7.3 — 2026-10-08

- A desktop or server replica now shows what changed on its own disk while the hub is away or the replica is paused: files you rename, delete, add or edit appear in Files, the gallery and the music library with their real names and sizes, and Rename and Delete keep working on them, playlists made offline included; the next sync still uploads exactly those changes. A file the hub never received goes to the system Trash when you delete it, so nothing is lost.

Needs: desktop build · Casa redeploy

## 0.7.2 — 2026-10-08

- Add to playlist… no longer adds a track a playlist already lists: desktop, web and the phone say "This track is already in this playlist." and leave the file as it is. Playlists made elsewhere keep their repeated tracks, which still play and can be removed one at a time.

Needs: native build · desktop build · Casa redeploy

## 0.7.1 — 2026-10-08

- On a hub, a folder's Version history choices (Off, 1 day, 1 week, 30 days, Forever) stay on one row in the desktop side column and in the web admin on phones 360 px and wider, instead of dropping Forever to a second row.

Needs: desktop build · Casa redeploy

## 0.7.0 — 2026-10-08

- The hub can make a folder a music library from its ⋯ menu (Enable music library), and reads each track's tags and covers.
- A music library opens on Artists, Albums and Recent on desktop, web, the phone and in the car; Artists is an A–Z index under a heading per letter, each artist shown with its newest album's cover, and Recent lists the albums and playlists that device played last, never shared with the hub; desktop, web and the phone also search songs, albums and artists and shuffle the whole library or one artist.
- Playlists are `.m3u8` files in the folder's `Playlists/` directory, so they sync to every device and work outside Arca; desktop, web and the phone create them from a track's Add to playlist…, rename them, remove tracks and delete them into History, and the car lists them read-only; a playlist names each track's album; on the phone, an album keeps tracks that are still downloading in place, dimmed, with “10 of 12 on this phone” in its header.
- Desktop and web play the library with a player bar in the library, whose title, artist and album open what is playing, and a compact player in the sidebar everywhere else, and the desktop tray shows what plays with its controls; each device plays the copy its daemon holds, so a desktop replica plays offline too.
- Android plays it with a mini player, Now playing with Go to album, lock-screen and Bluetooth controls, and Arca appears in Android Auto with the same tabs and covers, track lengths and a queue named after what plays; a build installed outside the Play Store needs Unknown sources in Android Auto's developer settings; iPhone browses music libraries and opens tracks in other apps until it gets its own player.

Needs: native build · desktop build · Casa redeploy

## 0.6.117 — 2026-10-07

- The phone's Save file sheet now lists up to three recent destinations above the selected folders, most used first, so a file shared from another app lands in its usual subfolder with one tap; the list stays on the phone and forgets folders that stop syncing there.

Needs: native build

## 0.6.116 — 2026-10-04

- Pairing on the phone is one screen: Devices without a hub now shows the same address, six-cell code and name form as onboarding, with the same "Pair this phone" action and the note about HTTPS, Tailscale and local HTTP.

Needs: native build

## 0.6.115 — 2026-10-04

- Empty History, folder-filter, Recent and photo states now use the same wording on desktop and phone ("No history yet", "Set Shared folder to All to see every change.", "Photos added to this folder appear here.").

Needs: native build · desktop build · Casa redeploy

## 0.6.114 — 2026-10-04

- A conflict now shows the same triangle-alert icon on desktop and phone, in History rows, the empty state, the Resolve conflict dialog and the conflict notice, so it no longer looks like a branch in one place and a warning in another.
- The design kit matches the shipped app again: Settings, Devices, the phone tabs and the System page were redrawn from the real screens.

Needs: native build · desktop build · Casa redeploy

## 0.6.113 — 2026-10-04

- History now heads each day with Today, Yesterday or a short date and shows only the time on each row, on desktop and phone, so the day is no longer repeated in every row.

Needs: native build · desktop build · Casa redeploy

## 0.6.112 — 2026-10-04

- In dark mode, menus, dropdowns and dialogs now stand out from the cards under them, and the selected option of a segmented control (such as Version history) is clearly visible in light and dark on desktop and phone.

Needs: native build · desktop build · Casa redeploy

## 0.6.111 — 2026-10-04

- On the Mac, the photo and video viewer's Back button no longer hides under the window's red, yellow and green controls.

Needs: desktop build · server replica redeploy

## 0.6.110 — 2026-10-04

- The phone's Undated group now reloads when a photo without a date is replaced by another one even though the count stays the same, so it never shows stale photos after the hub changes.

Needs: native build · Casa redeploy

## 0.6.109 — 2026-10-04

- On Linux, a folder watcher that fails after it started no longer silently stops detecting changes: the folder is rescanned within a second and the watcher is recreated after a short pause, instead of waiting for the six-hour safety scan.

Needs: Casa redeploy · desktop build

## 0.6.108 — 2026-10-04

- Stop syncing can no longer delete OS-metadata files outside the folder when a directory in its cleanup plan is replaced by a link: the cleanup skips anything that is not a real directory at its own path.

Needs: Casa redeploy · desktop build

## 0.6.107 — 2026-10-04

- On iPhone, replacing a synced file now reports a failed flush or an unopenable file instead of claiming success, so the phone keeps its recovery record and retries instead of treating the file as written.

Needs: native build

## 0.6.106 — 2026-10-04

- Adding a file on the phone can no longer destroy data: a copy that fails (for example for lack of space) leaves the existing file untouched, and importing the same source again never overwrites an edited conflict copy; it uses the next free `.conflict-import` name instead.

Needs: native build

## 0.6.105 — 2026-10-03

- Choosing a photo that is already waiting to upload can no longer delete its saved copy when writing its name file fails, for example because the phone is out of space.

Needs: native build

## 0.6.104 — 2026-10-03

- A pending phone photo whose record is damaged is now sent again under its original name and to the same path, so the hub never ends up with a second copy of it.

Needs: native build

## 0.6.103 — 2026-10-03

- The desktop Files list no longer loses a file when the folder changes while you press Show more.
- A folder whose saved history is up to date no longer stops the next folders from refreshing theirs.
- A recovered pending photo keeps its own name instead of becoming `photo.jpg`, and the phone's Undated group loads again when its count grows.
- After a failed update, the watcher reports a daemon that cannot be started instead of closing without a trace.

Needs: native build · desktop build · Casa redeploy

## 0.6.102 — 2026-10-03

- The desktop tray no longer says "needs attention" with an alert icon when only the hub is unreachable: it keeps its plain icon and reads "Arca · offline", and real problems (conflicts, folder or backup errors) still raise the alert.

Needs: desktop build · server replica redeploy

## 0.6.101 — 2026-10-03

- The desktop Files list now grows with a Show more files button that appends the next rows, like History and the phone, instead of replacing the page, and keeps your scroll and search; History's and a file's list say Show more and Show more versions on desktop and phone.

Needs: native build · desktop build · Casa redeploy

## 0.6.100 — 2026-10-03

- History now says why it is empty: with the Conflicts or Deleted filter it names the filter and how to clear it, a folder filter says so, and the phone's offline, filtered and empty cases each have their own message and next step.

Needs: native build · desktop build · Casa redeploy

## 0.6.99 — 2026-10-03

- Buttons, rows, tabs and photo tiles now react when pressed, on the desktop interface and on the phone, so a tap no longer looks ignored; the web interface on a phone gets 44 px icon buttons.

Needs: native build · desktop build · Casa redeploy

## 0.6.98 — 2026-10-03

- Photo uploads now says what All photos uploads and how many items that is, on its row, on the summary row and in a confirmation before saving a switch from albums to All photos, since that uses mobile data; Open settings appears only when the phone refused photo access.

Needs: native build

## 0.6.97 — 2026-10-03

- Open file on Android now also tries the file as plain text and then as a generic file, so a Markdown, JSON or other text file opens in a text editor when no app claims its own type; when nothing can open it, the message says so and points to Share.
- Errors from the phone's native layer show their own message ("No installed app can open this file…") instead of the module's internal wrapper, which stays in Details.
- The phone's Devices tab, its empty state and the Copy diagnostics button show their own icons instead of the Folders one, and Proposals gains five polish boards (touch feedback, segmented controls, dark-mode depth, History days, empty states).

Needs: native build

## 0.6.96 — 2026-10-03

- The phone's Stop syncing confirmation now names the folder and says Stop syncing and delete, because it removes the phone's copy.
- Buttons, fields and toggles have a clearer border, a toggle shows a visible focus outline and the dark destructive button is legible.
- A phone screen reader hears each photo's kind, name and date and can select it; the selection is cleared with Clear selection.
- Paused is a warning everywhere, including the tray; a removed device reads Removed; the Arca service is no longer called the daemon; the site says "Your devices" and uses the app's colours.

Needs: native build · desktop build · hub redeploy

## 0.6.95 — 2026-10-03

- The phone gallery total now counts photos and videos that have no date, like the desktop header; they were listed but left out of the number.

## 0.6.94 — 2026-10-03

- A published Docker image now always gets its version tag: the release retries recording it, a re-run of a version already on Docker Hub only records the missing tag instead of publishing again, and a final failure says which command to run by hand.

## 0.6.93 — 2026-10-03

- The local pre-push check no longer runs the whole test suite a second time when validate-local has just passed on exactly the same files; any edit, new file or change of the pinned Node version makes it run the suite again.

## 0.6.92 — 2026-10-03

- On the phone, Photo uploads now lets you tick any number of albums instead of choosing all photos or a single album, and the row shows the choice ("Camera" or "2 albums"); an album that disappears is named while the others keep uploading, and a source saved with one album keeps it.

Needs: native build

## 0.6.91 — 2026-10-03

- On the phone, photos you deleted from your gallery before they were uploaded now leave Pending uploads by themselves instead of staying as "needs attention", even when Android cannot confirm the deletion any other way.

Needs: native build

## 0.6.90 — 2026-10-03

- In the desktop app, when the hub is slow or unavailable while preparing the preview of an older version of a photo, the row now shows a clock whose tooltip says why, instead of a plain grey tile; the browser version keeps the plain tile.

Needs: desktop build · Casa redeploy

## 0.6.89 — 2026-10-03

- On the phone, a photo you picked whose saved copy is gone now shows a plain placeholder in Pending uploads, with a line saying so and a small Dismiss action next to the remaining count, instead of a wide button under the strip.

Needs: native build

## 0.6.88 — 2026-10-03

- A slow hub that cannot prepare the preview of an older photo version in time now answers that it took too long, instead of claiming to be unreachable, and large previews wait up to 15 seconds instead of 3.

Needs: desktop build · Casa redeploy

## 0.6.87 — 2026-10-03

- A folder you start syncing while syncing is paused now shows up in History right away, instead of being missing until the next sync.

Needs: desktop build · Casa redeploy

## 0.6.86 — 2026-10-03

- The desktop gallery header now counts every photo and video, including those still waiting for a date, instead of reading "0 photos" over a grid of tiles.

Needs: desktop build · Casa redeploy

## 0.6.85 — 2026-10-03

- The Docker image is now built and tagged from the exact commit whose release triggered it, so two quick pushes can no longer publish the newer version's image or tag before that version's release exists.

## 0.6.84 — 2026-10-02

- In Clean up older versions, the numbers that say how many versions are kept now count older versions only, the same as Settings → History, so the two never disagree.

Needs: desktop build · Casa redeploy

## 0.6.83 — 2026-10-02

- The local pre-push check and `validate-local` now run the test suite on half of the machine's cores instead of all but one, so a full run no longer saturates the computer; set `ARCA_TEST_CONCURRENCY` to change it.

## 0.6.82 — 2026-10-02

- Arca now builds and runs on Node 24.21.0, which carries the security fixes of 24.14.1, 24.17.0 and 24.18.1, for the desktop app, the Docker image and the phone build tooling.

Needs: desktop build · Casa redeploy

## 0.6.81 — 2026-10-02

- On the phone, photos and videos that the folder's .arcaignore excludes no longer show up in the online gallery as "only on this phone".

Needs: native build

## 0.6.80 — 2026-10-02

- On the phone, one folder that keeps failing no longer makes every sync re-check all the other folders' files from scratch: the hourly full check now counts as done once the healthy folders have finished it.
- After an Add photos… failure while offline, Retry on the notice now starts a sync of the photos already queued instead of reopening the photo picker.

Needs: native build

## 0.6.79 — 2026-10-02

- A damaged record in the phone's photo upload list no longer stops Arca from starting or blocks other photos: it is set aside, and the photo it described is found again on the next scan (or, for a picked photo, from its saved copy) without deleting anything on the hub.

Needs: native build

## 0.6.78 — 2026-10-02

- Photos picked with Add photos… are now kept in Arca's own storage until the hub has them, so a cleared cache or a long offline stretch no longer loses them; they also upload when photo access is revoked or the album is gone, and Sync now retries failed picks at once even with automatic uploads off.
- A picked photo whose copy is gone can be dismissed from the Pending uploads strip instead of staying failed.

Needs: native build

## 0.6.77 — 2026-10-02

- Files shared into Arca on Android are now copied to generated names inside Arca's own inbox, so another app's file name can never decide where a shared file is written or overwrite one.

Needs: native build

## 0.6.76 — 2026-10-02

- Show in folder now works on Windows and Linux: from a file's detail or the photo viewer it opens the file's own folder (Explorer selects the file on Windows) instead of the shared folder's root.

Needs: desktop build · server replica redeploy

## 0.6.75 — 2026-10-02

- In Clean up older versions, changing either number after See the count clears the counts and goes back to counting, so Apply cleanup only removes what the screen showed.

Needs: desktop build · Casa redeploy

## 0.6.74 — 2026-10-02

- Settings → History counts only older versions: a hub with a hundred untouched files no longer reads "100 kept", because each file's current version and current deletions are left out.

Needs: desktop build · Casa redeploy

## 0.6.73 — 2026-10-02

- Plainer wording where people meet Arca cold: the erase-hub dialog says what it erases, the server sign-in help gives the Docker command and says to enter the six-digit code, the pair dialog covers phones as well as computers, and the local-network and file-listing messages say what is happening in everyday words.

Needs: desktop build · Casa redeploy

## 0.6.72 — 2026-10-02

- Every package manifest, the desktop crate, the iOS module (which said MIT), the Docker image and the Umbrel listing now state the PolyForm Strict License 1.0.0, so a copy of Arca always says what it may be used for.

## 0.6.71 — 2026-10-02

- A folder's summary on desktop, web and phone now shows three cells that add to its title: Status with when the last sync completed, Last change (when, which file and which device, or No changes yet) and Version history; the Files cell and the internal revision counter are gone.

Needs: native build · desktop build · Casa redeploy

## 0.6.70 — 2026-10-02

- Desktop, web and phone now use the same words: Devices (not Machines, and no Replica label), Start syncing and Stop syncing (not Select, Keep a local copy and Unlink), Version (not revision) and Erase (not Destroy); on the hub, a machine's Disconnect is now Remove device.
- The daemon's own messages, the tray and the update notices follow the same words.

Needs: native build · desktop build · Casa redeploy

## 0.6.69 — 2026-10-02

- On Windows, if the installer fails after Arca closes during an update, a small background watcher now starts the sync service again instead of leaving it stopped until you reopen Arca.

Needs: desktop build · server replica redeploy

## 0.6.68 — 2026-10-02

- Settings → History now has one row, Older revisions, with Clean up… and a line saying cleanup shows what it would remove first and never touches current files, pending changes or history not yet backed up. The dialog is titled Clean up older revisions, phrases its two fields as a sentence and shows the count before Apply cleanup; nothing is removed until then.
- If the hub's history changes between the count and Apply cleanup, the refused apply now takes the dialog back to counting instead of retrying the stale figures, and its message says "Count again before applying."

Needs: desktop build · Casa redeploy

## 0.6.67 — 2026-10-02

- On the hub, a folder's revision history choice moves from the summary into a Revision history panel in the side column, with full labels (Off, 1 day, 1 week, 30 days, Forever) and a sentence on what it keeps; the summary now only reads, on every role.

Needs: desktop build · Casa redeploy

## 0.6.66 — 2026-10-02

- A file's ⋯ menu reveals it as Show in Finder on macOS and Show in folder on Windows and Linux, where the item is new and opens the shared folder because only macOS can reveal a single file; the folder header still says Open in Finder or Open folder.

Needs: desktop build · server replica redeploy

## 0.6.65 — 2026-10-02

- An empty Folders shows Choose folders (replica) or Create shared folder (hub) once, in the header, instead of repeating it inside the empty state; on a replica the empty text points to the available folders below when there are any.

Needs: desktop build · Casa redeploy

## 0.6.64 — 2026-10-02

- Every empty list on the phone and Fold (Folders, Files, Recent, History, a file's history, Machines and the photo grid) now looks the same: a dashed frame with an icon, a heading and one line, and the offline cases keep Retry inside it.

Needs: native build

## 0.6.63 — 2026-10-02

- A folder's header keeps Open in Finder (Open folder elsewhere) and, on gallery folders, the Gallery toggle; on the hub, Enable gallery, Rename and .arcaignore… move into a Folder actions ⋯ menu like the one in the file detail.
- Desktop and server replicas no longer offer Enable gallery: only the hub sets a folder's gallery type (phones do it by linking an album), and a replica's daemon now refuses `/v1/gallery/link` like every hub-only route.

Needs: desktop build · Casa redeploy

## 0.6.62 — 2026-10-01

- Offline, a file's history on desktop and web shows only the saved revisions that follow each other without gaps, says it is showing recent entries only, and keeps Restore for when the hub is back instead of offering it.

Needs: desktop build · Casa redeploy

## 0.6.61 — 2026-10-01

- On a server replica's web administration, a file's detail now offers Download file, served from the replica's own copy, as the hub's already did.

Needs: Casa redeploy

## 0.6.60 — 2026-10-01

- Info notices (saved, copied, unlinked) are now the primary green with its on-green text on desktop, web and phones, instead of inverting the page's colours for the least important message.

Needs: native build · desktop build · Casa redeploy

## 0.6.59 — 2026-10-01

- Internal: the site and the weekly cleanup workflows use the same checkout and Node setup actions as the release workflows, and a test now keeps them aligned.

## 0.6.58 — 2026-10-01

- On phones, when Arca closes because of an uncaught error, the next launch shows one notice ("Arca closed unexpectedly") with the saved error under Details and a Copy button, so it can be reported; nothing is sent anywhere.

Needs: native build

## 0.6.57 — 2026-10-01

- Phone previews from the hub verify the local photo's contents first, so an edit that keeps the same size cannot display an older image.
- Manually picked library photos deleted before upload stop retrying even with automatic uploads disabled. Restricted or unavailable library access still keeps them retryable.

## 0.6.56 — 2026-10-01

- On phones, a photo deleted from the library before it uploads no longer stays as "Needs attention" and retried forever: it leaves the pending uploads, stops blocking Change album and Up to date, and nothing already in the hub is touched.

Needs: native build

## 0.6.55 — 2026-10-01

- On phones, opening a photo the phone cannot decode itself now shows the hub's large preview instead of "could not be displayed", and keeps it for offline use.

Needs: native build

## 0.6.54 — 2026-10-01

- On phones, a photo or video the phone cannot decode itself (such as a large HEIC on Android) now gets its preview from the hub, requested once and kept for offline use, instead of staying a grey tile.

Needs: native build

## 0.6.53 — 2026-10-01

- On phones, an open photo folder now prepares the previews of every photo it holds, newest first, instead of only the ones on screen, and a row above the grid shows how many are done or that some could not be made, with Retry.

Needs: native build

## 0.6.52 — 2026-10-01

- On phones, photo previews that cannot be made are no longer retried at every scroll, so unreadable files stop taking time from the readable ones.

Needs: native build

## 0.6.51 — 2026-10-01

- Internal: the setup wizard's detected-hubs list moved to a maintainer decision, because a fresh desktop installation has no daemon to ask before pairing.

## 0.6.50 — 2026-10-01

- On a Docker server, the first-run access step now shows the command that issues the web access code, with a Copy button, and says the code is the `code` value of its JSON reply, instead of a bare command with no container to run it in.

Needs: Casa redeploy

## 0.6.49 — 2026-10-01

- On desktop, web and server, the setup wizard now asks for the machine's name and role on one page, says who each role is for, and shows a three-step rail (This machine, Connect, Folders) in which Connect reads Not needed for a hub.

Needs: desktop build · Casa redeploy

## 0.6.48 — 2026-10-01

- On phones, the pairing screen now says that the hub's Machines → Pair a machine shows the address and the code, and asks for them in that order, then the phone's name, which keeps its default.

Needs: native build

## 0.6.47 — 2026-10-01

- On phones, the welcome screen now says where the hub comes from: install Arca on a computer or a server, make it the hub and open Machines → Pair a machine there for the code, instead of ending with a bare "You will need a hub and a pairing code."

Needs: native build

## 0.6.46 — 2026-10-01

- On phones, the photo gallery no longer crashes with "Cannot read property 'uri' of undefined" when it shows an item without a content hash, such as a pending or failed upload.

Needs: native build

## 0.6.45 — 2026-10-01

- Internal: six new proposal boards (five for onboarding on desktop, web, server and phones, one for preview progress in photo folders) and a fix so the mobile boards in the design kit render with their styles.

## 0.6.44 — 2026-10-01

- On phones, offline Recent, a file's detail and a photo folder with nothing saved now say "No saved revisions" or "Nothing saved on this phone" with a Retry that probes the hub again, instead of a bare error or a claim that there is no history or no photos.

Needs: native build

## 0.6.43 — 2026-10-01

- On desktop and web, a replica whose hub is unreachable now says Offline in its own Machines pill and in the tray heading instead of Syncing, other machines in the saved list read Offline and last known, and Recent and a file with no saved revisions say so ("No saved revisions") instead of claiming the hub has none.

Needs: desktop build · server replica redeploy

## 0.6.42 — 2026-10-01

- Internal: the design kit becomes a self-contained module with its own contract, a Proposals tab for visual ideas that are still proposals and a generator (`npm run design`) for the mobile tokens and the favicon.

## 0.6.41 — 2026-10-01

- On a phone with a slow hub, the saved copies of History and Recent now reach every folder instead of only the first ones in the list: the missing or oldest pages are fetched first, four at a time, so going offline later still shows each folder's recent changes.

Needs: native build

## 0.6.40 — 2026-10-01

- Internal: two daemon tests no longer depend on the filesystem's timestamp resolution, which made the Windows pipeline fail intermittently.

## 0.6.39 — 2026-10-01

- On Android, a sync that starts while the hub is known to be unreachable no longer raises the "Synchronizing folders" notification or asks for notification permission: it checks the hub first and starts the foreground service only once the hub answers.

Needs: native build

## 0.6.38 — 2026-10-01

- On a phone, Recent, Machines and an open file detail now refresh by themselves when the hub comes back, instead of staying on saved data until the next sync finishes. An open file detail gets its Restore button back without being reopened, and Machines only says it shows saved information when it really does.

Needs: native build

## 0.6.37 — 2026-09-30

- GitHub Actions now tidies itself every Monday: completed runs beyond the newest 10 per workflow that are a week old, and week-old artifacts, are deleted. A manual run can list what it would delete first.

## 0.6.36 — 2026-09-30

- On a phone without a hub connection, a file's detail now shows the phone's own copy as the current revision when the saved history does not include it or is older, and says "No saved revisions for this file" instead of implying it has no history.

Needs: native build

## 0.6.35 — 2026-09-30

- On a phone, shared gallery Delete (in the viewer and when several photos are selected) and Link album are disabled with "Needs the hub, which is unavailable." while the hub is unreachable, and failures of actions that need the hub no longer say your edits were saved locally.
- Disconnecting while offline now works: the phone records it, shows "Disconnect pending" and leaves the hub when it is reachable again, instead of showing an error. Renaming the phone offline confirms that the name was saved on the phone.

Needs: native build

## 0.6.34 — 2026-09-30

- On a desktop or server replica, Restore, Resolve conflict, Choose folders, Select, Enable gallery, gallery Delete and Disconnect… are disabled with a short reason while the hub is unavailable, instead of waiting 10 to 25 seconds and failing.
- Hub failures no longer read "Hub your hub unreachable", and an action that needs the hub no longer says your edits were saved locally.

Needs: desktop build · server replica redeploy

## 0.6.33 — 2026-09-30

- A phone applying a downloaded file no longer needs room for two copies of it: the verified download is moved into place, which matters for large videos on a nearly full phone. Identical files still download once.

Needs: native build

## 0.6.32 — 2026-09-30

- Offline, the phone's gallery keeps each photo in the month and order the hub gave it instead of moving everything to the day it was downloaded, and keeps its revision so Info still works.

Needs: native build

## 0.6.31 — 2026-09-30

- The phone's folder gallery now shows photos and videos that exist only on the phone (for example, imported while sync was paused) while the hub is reachable; before, it listed only what the hub's index already knew and could read "No photos yet" over a folder with photos.

Needs: native build

## 0.6.30 — 2026-09-30

- The phone's folder list now refreshes when a folder or file appears, disappears or changes only in case (`one.txt` to `ONE.txt`); before, it kept the old names until you reopened the folder.

Needs: native build

## 0.6.29 — 2026-09-30

- Add photos… on a linked album now keeps the photos you pick when the hub is unreachable and uploads them once it is back, even with automatic uploads off, instead of dropping them while the notice said your edits were saved. A picked photo that disappeared meanwhile says it must be picked again.

Needs: native build

## 0.6.28 — 2026-09-30

- A phone now calls a silent hub offline after 10 seconds instead of 15, and a hub that answers in time stays online. Renaming, deleting, importing or pausing while that check is running no longer throws its result away: the answer is recorded when it arrives.
- Disconnecting, deleting local copies or pairing while a check is stuck cancels it at once instead of asking you to wait.
- Offline, a photo's Info shows the local copy's details without contacting the hub.

Needs: native build

## 0.6.27 — 2026-09-30

- History on a desktop or server replica no longer waits on the hub once per folder when the hub is unreachable: it reads all folders together from saved data (seven folders took 24 seconds, past the web view's 20-second limit, and now take about 3), and phones read their History pages together too.
- Offline, a file's history comes from the saved folder history instead of showing only the local copy, Machines shows the machines saved after the last sync even if it was never opened, and a preview of an older revision fails at once instead of stalling row thumbnails for 60 seconds.

Needs: desktop build · native build

## 0.6.26 — 2026-09-30

- On desktop and web, opening a folder lists its local files at once instead of waiting for the hub's recent revisions, which took 7 to 10 seconds or more when the hub was unreachable; Recent and the latest-revision figure fill in when the hub, or its saved copy, answers.

Needs: desktop build · server image for server replicas

## 0.6.25 — 2026-09-30

- A desktop or server replica notices a hub that stops answering (for example a Tailscale peer that is down) within about 10 seconds when a sync starts, or 25 seconds between syncs, instead of 60–70 seconds, so the Offline state and saved views appear sooner. It also notices the hub coming back within about 10–15 seconds instead of up to 46.

Needs: desktop build · server replica redeploy

## 0.6.24 — 2026-09-30

- A desktop or server replica no longer reopens a stale "Allow this browser…" prompt every few seconds, even after restarts, while the hub is offline; Allow or Deny now fails at once when the hub is known unreachable instead of waiting 60 seconds.

Needs: desktop build · server replica redeploy

## 0.6.23 — 2026-09-30

- CI, the bundled desktop runtime and local validation read the Node version from one file, `.node-version`, and a test keeps the Dockerfile and the EAS profiles equal to it. EAS builds move from 24.14.1 to 24.14.0, the version everything else already used.

## 0.6.22 — 2026-09-30

- The release check now verifies every place the version bump writes, from one shared list, including the README, SPEC and design-kit banners, and names the files that disagree.

## 0.6.21 — 2026-09-30

- The release pipeline runs the desktop app's Rust unit tests (daemon identity and locks that guard self-updates, tray states) on pushes to `main` and on pull requests, and a failing test now blocks publication.

## 0.6.20 — 2026-09-30

- A phone retrying an interrupted photo upload no longer restarts a paused first download of that folder. Checking whether the hub had kept the upload as a conflict copy opened its own snapshot, which replaced the download's saved hub lease; it now reads the folder's change feed, which takes no lease.

Needs: native build

## 0.6.19 — 2026-09-30

- A web sign-in request made with "Approve on a machine" always lasts exactly ten minutes. Its creation and expiry times came from two clock reads that could land a millisecond apart, which made one test fail intermittently on Windows CI.

## 0.6.18 — 2026-09-30

- A phone whose Photo uploads settings for a folder become unreadable no longer fails to start or crashes its screens. That folder stops with "Photo uploads settings are damaged. Choose Change album… to repair them." and is not scanned, and its local files cannot be renamed or deleted, so a lost record can never turn missing files into deletions on the hub. Change album… repairs it, turning uploads back on after the usual confirmation and restoring any missing files before syncing again.

Needs: native build

## 0.6.17 — 2026-09-30

- SPEC describes how Arca works today instead of how it got there: every dated note, validation log and stale status is folded into the section that owns it, in the present tense, or dropped when git and this changelog already keep it. It opens with a short current-state summary, and the API reference now names the real pairing endpoints.
- SPEC is reorganized into product decisions, architecture and access, synchronization, desktop and web, mobile, API reference, operations and the design system. Superseded details are corrected on the way: the 17831 port for Casa and Umbrel, the backup's `state/`-only layout, the current CLI commands and desktop motion.
- README's pilot-update sections become pointers into SPEC operations, and links from README and ROADMAP follow the renamed headings.

## 0.6.16 — 2026-09-30

- The project runs as an autonomous loop: `ROADMAP.md` is a task pool with owners, priorities and acceptance criteria, and `AGENTS.md` wires the maintainer's `next-task` workflow (implement, test, adversarial review, release, watch CI) and defines what each document owns; the changelog is now `CHANGELOG.md`.
- New release tooling: `scripts/bump-version.js` moves every version manifest at once and `scripts/validate-local.js` validates a clean copy of the working tree with the CI's Node version.
- Desktop start, build and release prune the Cargo cache past 10 GB (incremental caches first), Android builds keep only the latest dev and production APK, and staged desktop runtimes no longer carry deleted modules.
- The scale and resilience qualification tools and the tray icon generator are now tracked and pass on the current product; unused dependencies, duplicate files, dead code and the `npm run build:site` alias are gone (use `npm run site:build`, which now clears its old output).

## 0.6.15 — 2026-09-30

- Documentation catches up with the product. README: gallery folders open in Gallery, the site's motion is CSS-only, web approvals expire after ten minutes, desktop installs update themselves, Docker images publish to Docker Hub only, and Umbrel helper updates have run for real. SPEC: dated notes that read as current status are marked as history (source versions, the desktop updater, long polling). The two documentation-debt items leave ROADMAP.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 396 tests with two platform skips and all 223 mobile source tests pass. An adversarial review confirmed every claim against the code; its corrections (the folder view's tabs, SPEC still describing itself as the roadmap, one dated note) are applied.

## 0.6.14 — 2026-09-29

- Relinking a desktop or server replica treats the hub as the source of truth, and so does any first sync that has not completed yet. Local files the hub deleted, or holds in a different version, go to the system Trash before anything is proposed, and the hub's version downloads. A relink no longer brings deleted files back or leaves conflict copies (the `photos-yuri` case). Files the hub never had still upload, and identical files are adopted.
- Each volume uses its own trash, as the operating system does, so stale files on an external disk are never copied onto the startup disk. On macOS they go to the Trash, without Finder's Put Back. On Windows they go to the Recycle Bin, on fixed drives only, and never when the bin is turned off or too small (Windows would delete the file permanently instead). Linux follows the freedesktop Trash, and Docker replicas keep theirs in the state volume. If a file cannot be trashed, the folder stops with an error that names the files to move by hand, nothing is proposed, and the hub is not re-read on every retry.
- The 0.6.13 release pipeline failed on one Windows test with `fetch failed`, which reran green. The likely cause is Node's 5-second keep-alive: a client reused an idle connection just as the daemon closed it. Daemons now keep idle connections for 30 seconds, which also removes that rare transient error between replicas and the hub. The test helpers report the underlying network error.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 396 tests with two platform skips and all 223 mobile source tests pass. An adversarial review's findings (Windows permanently deleting files the Recycle Bin cannot hold, a possible hang on a Recycle Bin dialog, stale files on other volumes copied onto the startup disk, a hub re-read on every failing cycle, the scope wording) are fixed with tests. The Windows Recycle Bin path is exercised with a simulated PowerShell only; a real Windows run is still open.

## 0.6.13 — 2026-09-29

- Phones keep each synchronized file once. Downloads and captured local edits used to stay in the app's object store after reaching the folder, doubling the space used: the Fold held about 55 GB for 26 GB of photos. The store now keeps only files still in transit (queued uploads and downloads being applied), and every successful sync collects the rest, so existing duplicates are freed on the first sync after updating.
- The mobile gallery shows its thumbnails. The folder listing restarted on every sync status change, and thumbnail preparation waited for it, so on a large syncing folder it almost never ran; the grid then decoded full-resolution originals, which Android cannot show for HEIC. Now one listing runs per folder (a request during it runs it once more), thumbnails prepare while folders sync, three at a time, and a tile shows a placeholder until its thumbnail is ready.
- Thumbnails and video posters come from the operating system: Android `ImageDecoder`/`MediaMetadataRetriever` and iOS ImageIO/AVFoundation decode directly at the target size instead of decoding each full-resolution original. The derivative cache is pruned in batches with separate budgets for grid thumbnails (512 MiB) and viewer renditions (256 MiB). HEIC photos open in the viewer from a 2048 px rendition made the same way, and the viewer shows the thumbnail at once while the full image loads. Needs a new native build; older binaries fall back to the previous renderers.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 390 tests with two platform skips and all 223 mobile source tests pass. The Android module compiles in debug and release builds and `Thumbnails.swift` typechecks against the iOS 16.4 SDK. Two adversarial reviews: a Swift line that would not compile, a stale folder shown while switching, cache pruning on every thumbnail with too small a budget, space not reclaimed when a folder fails, listings never refreshed after remote renames (and then refreshed every cycle through the hub-wide cursor), soft HEIC thumbnails and leftover partial files are fixed with tests. An emulator check crashed before reaching the gallery; acceptance on the Fold is open.

## 0.6.12 — 2026-09-29

- New `ROADMAP.md` owns everything still to do: next steps, maintainer decisions, pending Casa and desktop deployments, the phase 1 qualification gates, mobile, web, Umbrel, signing and website work, documentation debt, items to verify and close, and later phases, each with an ID, a status and its acceptance evidence. SPEC's remaining-work table moves there; AGENTS.md and README point to it.
- SPEC passages that still described replicas falling back to hub previews (superseded by v0.6.9) are corrected.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 390 tests with two platform skips and all 216 mobile source tests pass. An adversarial review found no missing task; its corrections (a Casa redeploy listed for catalog totals every current hub already returns, the hosted CI history, the desktop build version, dated relink notes and two dropped SPEC links) are applied.

## 0.6.11 — 2026-09-29

- Opening Info on a playing video pauses it and closing Info resumes it, instead of restarting it from the beginning. A video paused by hand, before or while Info is open, stays paused.
- Phones no longer reuse previews cached from the hub by earlier versions: the gallery's derivative cache only accepts its own flat files, and the old nested hub cache is deleted at the next thumbnail render, so every thumbnail comes from the phone's own files.
- The desktop and web gallery header counts videos apart from photos (“3,560 photos · 38 videos · 26.0 GB local”). The gallery timeline now reports each month's video count, and every refresh corrects a count read from an older cached page. The desktop header needs the new desktop build and the web header needs the hub (Casa) redeployed.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 390 tests with two platform skips and all 216 mobile source tests pass. An adversarial review's findings (a header left stale by pages cached before this version, a race deleting the old nested cache, Info resuming a video paused while it was open, the missing desktop-build note) are fixed with tests. No native build or deployment performed.

## 0.6.10 — 2026-09-29

- Mobile video tiles, year mosaics and the viewer show a poster made from the first frame of the phone's own file, like photos, instead of a play placeholder. It is generated locally with the video player already in the app and kept in the regenerable gallery cache. A video whose frame cannot be read keeps the placeholder.
- Opening a video in the mobile viewer starts playing it right away, as on desktop. Play remains only to retry after an error.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 390 tests with two platform skips and all 214 mobile source tests pass. Two adversarial reviews: posters that would never appear on iOS (the player attaches its item asynchronously, so the frame request now retries), repeated attempts for undecodable videos (now remembered until the file changes or the app returns to the foreground), photos waiting behind videos and malformed paths are fixed with tests. No native build or device verification performed.

## 0.6.9 — 2026-09-29

- Replicas show only their own files. The mobile gallery, viewer and video tiles read the phone's synchronized file or its own Photos original and never fetch hub previews. Offline, every downloaded photo appears, and a photo not downloaded yet stays a placeholder: the viewer says so instead of staying busy. The gallery keeps its cached hub order while linked. It falls back to the phone's own files once offline is detected or after two failed hub refreshes in a row.
- Desktop and web replicas no longer ask the hub for the preview of a current photo they do not hold. They answer “Sync this photo before previewing it”. Recent and file-history rows render the current revision from the local copy, and only other retained revisions come from the hub.
- Unlinking a folder on a desktop or web replica deletes its verified synced copy by default, so a stale copy cannot come back as local content on a later relink. Turn the option off to keep the files.
- Folder progress counts files and their size (“402 / 1,269 files sent · 4.3 GB / 14.0 GB”), never directories or deletions. A full download takes its totals from the hub's folder size, including what the same cycle uploaded.
- The desktop gallery header counts photos, and History revision numbers stay on one line. Mobile shows the gallery icon for shared photo folders that are not selected, both in the list and in the Select sheet, whose caption reads “Needs 1.6 GB · 41.2 GB free”.
- The `design/` kit mirrors these changes. SPEC moves the media placeholder and fast-scroll thumb contracts into the design section and lists relinking with the hub as the source of truth as a proposal (P1-RELINK).
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 390 tests with two platform skips and all 209 mobile source tests pass. Two adversarial reviews: the first review's findings (a revision column rule that never applied, the mobile gallery switching source on open, stale receive totals, current-revision previews still proxied to the hub, missing tests, stale docs) and the second's (totals doubled by files the hub already had, the kit version) are fixed with regression tests. Stale hub previews already cached on phones are left for the system to clear. No native build or deployment performed.

## 0.6.8 — 2026-09-29

- Desktop and web replicas show each unselected shared folder's file count and size instead of “Not counted yet”. Replicas now keep the hub catalog's totals. The selection dialog shows the folder's size on the hub and the space it needs next to the free space.
- Mobile unselected folder rows, the Select sheet and the pairing folder list show the hub's file count and size through one shared helper, with singular wording and “Not counted yet” when the hub has no count.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 383 tests with two platform skips and all 207 mobile source tests pass. An adversarial review found no blocking defect; its one suggestion (the pairing list wording) is applied. No native build or deployment performed.

## 0.6.7 — 2026-09-29

- Mobile gallery scrolls infinitely in both directions with no “Show more” button: it lays out the whole timeline from the hub's per-month counts, mounts only rows near the viewport and fetches the months you scroll to. Photos not yet fetched show as neutral squares. Returning to the present after a jump is plain scrolling.
- The mobile date rail is now a fast-scroll thumb on the right edge: an accent pill with up/down chevrons. It appears while scrolling, stays under the finger and drags continuously through the whole timeline. While dragging it shows a thin track, the month in an accent bubble and only sparse year chips, with no month ticks. Only the thumb takes touches, so edge photos stay tappable.
- Photos without a thumbnail look the same everywhere: desktop tiles, the mobile month grid, year mosaics and album previews share one `placeholder` design token and a soft image or play glyph. Dense mobile tiles show only the fill.
- Mobile gallery refresh reads one hub page every five seconds instead of every loaded page. Each page replaces the rows it covers, so edited, deleted and renamed photos never stay stale. A month that changed stays visible while it is re-read. Rows added above the viewport no longer move the photos being viewed. Offline, the gallery shows the phone's own working copy.
- Mobile sheets use the desktop dialog header: drag handle, icon tile, title, context subtitle and a divider, aligned with their content. Folder actions become a compact menu with the folder's icon, name and summary and 48 dp rows. Every sheet keeps an explicit Close on phones and the Fold, like desktop dialogs.
- The hub gallery timeline includes each month's newest revision, so clients notice edits that keep a month's count. Requires deploying the hub; older hubs fall back to counts.
- Desktop gallery: the bottom “Load more” button is gone. The page loads the next batch whenever its end stays in view after a load, and failed loads retry automatically.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 381 tests with two platform skips and all 206 mobile source tests pass. An adversarial review's findings (stale edited rows, blanking months during uploads, desktop first-page retry, scroll jumps, undated thumbnail pruning) are fixed with regression tests. A second, full-context adversarial review's findings (an unchanged refresh re-reading the newest month, a paired-but-offline gallery ignoring the local copy, the rail model re-rendering the app for every page) are fixed too. No native build or deployment performed; physical-device scrolling acceptance is pending.

## 0.6.6 — 2026-09-28

- Linked phone albums upload before the shared folder download in every cycle, with their own transfer turn. A large first download (the Fold's 26.6 GB `photos` copy) no longer blocks album uploads or keeps a stale album warning. A yielded or failing upload pass (for example, revoked Photos access) still lets the download run; the upload failure is reported after it.
- The first download of a folder resumes where it stopped instead of relisting and rechecking every downloaded file: the phone keeps its snapshot lease, page position, cursor and deferred rows across yielded turns, pauses, file operations, background expiry and lost connections. An expired lease restarts the snapshot; any other failure releases the lease and drops the saved position. Rows the phone pushed between turns are never rolled back by the older snapshot, and deferred rows are kept once. Unlinking a folder, a policy change or completion clears the saved position.
- The hub renews a snapshot lease whenever a page is read, so long downloads keep the same snapshot (desktop replicas benefit too). Takes effect when the hub runs 0.6.6; until then a lease still expires 10 minutes after it was created and the phone restarts that snapshot.
- Pinching out in the yearly gallery view works again when the fingers are below the last year card, and a grid pinch below a month's last row anchors to an existing tile.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 380 tests with two platform skips and all 195 mobile source tests pass. Two adversarial reviews: the first review's findings (snapshot rollback, upload failures skipping the download, lost resume position, duplicate deferred rows) and the second's low-severity leftovers (a finished listing's stale position, album failures hidden while the download yields) are fixed with regression tests. No native build or deployment performed.

## 0.6.5 — 2026-09-28

- Fix an intermittent mobile startup/reload crash when a saved hub connection becomes available before the replica runtime: Machines, automatic History and the Recent tab now wait for runtime readiness and load when it becomes ready.
- Mobile downloads re-read a local file before replacing or removing it whenever the size/mtime cache reports it unchanged, so a same-size edit hidden from that cache is kept as a conflict copy instead of being overwritten (a risk introduced by 0.6.4's cached-hash reuse).
- Reduce mobile download reconciliation overhead: build the case-insensitive path index once per pull instead of loading the whole folder for every file, and avoid rewriting already accepted rows after verifying unchanged bytes and revision. Preserve conflict checks and crash-journal recovery.
- Bump all project manifests to 0.6.5 and Android/iOS build numbers to 28. Source changes only; no native build or deployment performed.
- Keep photo-item failures in Photo uploads without duplicating them as folder failures; stop export batches when storage is exhausted and separate readable storage guidance from native diagnostics. A pass without a new failure shows the most recent failed photo's own reason instead of an older warning from another cause. Inside a folder, folder and photo-upload problems reappear as the explanatory notice (with Retry) instead of inline caption text, and Pending uploads separates waiting photos from those that need attention.
- Mobile gallery: float the transparent timeline over full-width photos, track the visible month, and keep its accent label on one line. Pinch through four columns (six on the Fold, the default), ten columns (twelve on the Fold, compact), and an annual mosaic overview. Reverse the gesture to return; tap a year to open its photos in the compact grid. The density follows folding or unfolding the Fold, dense grids keep loading while scrolling, and undated photos are labelled instead of showing an invalid date. Annual cards show total counts and bounded thumbnail samples; the timeline tracks the visible year.
- Recover a stale folder error caused by an unavailable local photo album without changing the album selection or hiding unrelated synchronization failures; show the album warning once.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 379 tests with two platform skips and all 186 mobile source tests pass. Two adversarial reviews found no data-loss or crash defect in the final state. No native build or deployment performed.

## 0.6.4 — 2026-09-28

- Clean commit validation on macOS with Node 24.14.0 and root-only dependencies: exact macOS CI command 378 passed/two skipped; mobile source suite 173 passed. Hosted CI and physical-device qualification remain pending.

- Keep foreground-started Android folder synchronization active when the screen turns off: acquire the existing transfer service for ordinary downloads/uploads as well as album uploads, retain it across continuation turns and release on completion/pause/failure. Scheduled background runs do not start it. Notifications describe file synchronization and report the Android service time limit. Source-only; no new native build or device validation for this fix. Local `npm test`: 551 passed, two platform skips.

- Include the shared timeline module in EAS build inputs; regenerated the signed Android 0.6.4/build 27 APK with the gallery corrections. Device visual acceptance remains pending.

- Align mobile date navigation with desktop: shared month spacing, muted years, compact accent drag label and no rail background. Mobile uses thin horizontal month ticks and the full measured gallery viewport, with a side gutter that keeps navigation off the photos.

- Mobile gallery shows the actual synchronization or album-upload error below the header instead of the generic “Needs attention” text; disabled uploads are identified explicitly.

- Fix an intermittent watcher test failure blocking update preflight: after changing exclusion rules, wait for the replacement parent watcher to receive an event before testing directory removal. Verified with 100 consecutive watcher runs and the complete `npm test` update preflight (546 passed, two platform skips).

- Mobile snapshot retries reuse verified hashes of unchanged local files instead of rereading their full contents; changed files and forced verification still check the bytes and preserve conflicts.

- An unavailable linked phone album now warns about photo uploads without failing shared-folder synchronization; incoming files continue downloading when the hub is reachable.

- Remove the remaining mobile deletion-review screen, menu actions, opt-in, pending queue and native original-removal code, plus the hub’s special restore/check endpoints and recovery pins. Confirmed shared deletions go directly to the hub; failures are reported without queuing. Live Photo grouping and source re-upload suppression remain, and Photos originals stay untouched.

- Desktop gallery uses an accent “View folder” header action and restores the gallery position when returning.
- Files, Recent and History load small media previews without blocking rows. Historical previews identify the retained revision exactly; unavailable previews keep their icons.
- Mobile galleries show a draggable date rail during scrolling and hide it after two idle seconds. Selecting a month jumps directly to its page; single-month galleries omit the rail.
- Fix mobile gallery Play opening file details: use an embedded player with native controls, resolve the current local video at playback time, and stop playback on navigation or backgrounding. Requires the rebuilt mobile client with `expo-video`.
- Mobile native build number 27; source changes do not update installed apps or the hub.
- Local post-review validation: 546 tests pass with two platform skips (complete sequential suite), Android/iOS JavaScript exports, version agreement and whitespace checks pass. Physical-device feedback and clean release qualification remain separate.

## 0.6.3 — 2026-09-28

- Excluded paths are outside Arca: when a folder's `.arcaignore` or the fixed exclusion list changes, the hub, desktop replicas and phones forget the excluded index rows. Their hub history then ages out under the folder's history setting as if they had been deleted at that moment (Off: at the next retention pass; Forever: kept), respecting backups and pins, and unused objects are collected afterwards. Files on disk are never touched and no deletion is propagated. Re-including a path imports it again; identical replica copies are adopted without conflicts and different content keeps both versions.
- Browsing and folder totals read the index directly instead of evaluating exclusion rules for every row, and no longer keep a totals cache.
- Fix the remaining v0.6.2 Windows CI failure: the gallery recovery test corrupts and restores the stored object in place, because Windows refuses to truncate a file another process has mapped.
- The EAS input test no longer inherits a Git hook's `GIT_DIR`; run from a linked worktree's pre-push hook, its `git init` had reinitialized the real repository as bare.
- Make the Linux watcher test wait until its directory watcher is live.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 376 tests with two platform skips and all 162 mobile source tests pass.

## 0.6.2 — 2026-09-27

- Always exclude OS metadata, temporary and lock files, trash, NAS thumbnails, other sync tools' state and regenerable caches (including `.git`, `node_modules`, `.venv`, `.cache` and `.m2/repository`) on the hub, desktop and phones, with or without `.arcaignore`; `!` rules cannot re-include them. Names that may be content (`cache/`, `build/`, `logs/`, `*.lock`, `.env`) still sync, as do `.gitignore` and `.github/`.
- macOS custom folder icons (`Icon\r`), unreadable volume folders and `.venv` environments no longer stop a hub or desktop folder scan; unlinking with local deletion also tolerates unreadable folders.
- New hub folders are always created with a rule-free `.arcaignore` of two comment lines; the create-folder checkbox is gone and the hub always shows the `.arcaignore…` button.
- Deleting an unlinked copy never removes a folder that still holds temporaries, caches or `.git`.
- On Linux (Docker hubs, Umbrel, Linux desktops), watch only non-excluded directories instead of Node's recursive watcher, which spent inotify watches on every excluded directory until the system limit ran out and folders fell back to hours-late scans (Casa: 46,394 watched directories down to 975). macOS and Windows keep their native recursive watcher. The host-only `fs.inotify.max_user_watches` setting, which a container cannot change, is documented for very large Linux trees.
- Faster folder browsing in large folders with many excluded files: subfolders read only their own rows through the index and exclusion results are remembered per directory (Casa: 1–2 s per click down to 20–200 ms).
- Deploy desktop and mobile replicas before or together with the hub: a 0.6.2 hub rejects proposals for fixed-excluded paths, which would stop those folders on older replicas.
- Verified locally: clean export on macOS with Node 24.14.0 and root-only dependencies; the exact macOS CI command passes 372 tests with two platform skips and all 161 mobile source tests pass. Windows fixes still need hosted CI.
- Fix the two Windows CI failures from 0.6.1: the gallery recovery test now waits for background preview preparation before rewriting a stored object, and the machine-rename test waits for the rename report before resetting its throttle.

## 0.6.1 — 2026-09-27

- Linked mobile albums now keep a complete synchronized local copy, including files contributed by other devices. Linking preserves existing files; previously upload-only phones download the shared folder, and disabling uploads keeps downloads active. Gallery images prefer local files and thumbnail progress survives refresh. Verified with all 161 mobile tests, Android/iOS JavaScript exports and version agreement; device installation remains separate.
- Shared gallery deletion: participants can request deletion from source phones and ordinary copies, including photos not yet downloaded. Explicit requests have durable IDs; verified Live Photo resources are deleted as a group. Mobile pending requests survive restart and can be reviewed and canceled before submission. Desktop/web keeps selection → Delete → confirmation, sends requests directly to the hub and reports failures without queuing or automatic retries.
- Gallery sources keep durable hub suppression for explicitly deleted assets, preventing automatic re-upload. Ordinary Photos deletions remain upload-only and never delete the Arca copy.
- Optional original-removal review is off by default per phone and album, applies only to future events, and requires foreground confirmation and a complete unchanged-resource check. Recovery content is pinned for seven days; restore, expiry and History Off block original removal. Android uses trash; iOS uses PhotoKit with local-only verification exports. Native build number 26 requires rebuilding/installing the app.
- Align iOS configuration with the installed SDK’s 16.4 minimum and describe the optional confirmed removal in photo-access permission text. Album changes clear original-removal opt-in.
- Final commit validation: clean staged-source export on macOS with Node 24.14.0 and root-only dependencies; exact macOS CI command passes 368 tests with two platform skips, and all 161 mobile source tests pass separately (529 passed total). Android/iOS JavaScript exports pass. Earlier native build checks do not replace physical-device qualification. No hosted CI, hub deployment or app installation is implied.

## 0.6.0 — 2026-09-26

- Show a connection loss as Offline on phones, desktop and web instead of a folder failure: Tailscale turned off, an interrupted transfer, iOS network errors and gateway answers now count as outages, while picker, provider and photo-export failures are reported as local problems rather than a hub outage.
- Keep phones paired when the hub briefly refuses a Tailscale address; only a revoked credential unpairs. The hub now answers such network gating with 503 and a machine-readable code.
- Keep local actions responsive while the hub is slow or unreachable. On the phone, Add files opens its picker at once, and Open and Share never wait behind other actions. Actions that need the hub are disabled while it is unreachable. A file never uploaded can be renamed offline. On desktop and web, restore, select, conflict choice, gallery link and backup acknowledgement fail at once while the hub is unavailable and no longer hold the local queue.
- Let slow links finish transfers: phone blocks get time proportional to their size, desktop uploads shrink their block after a timeout, and desktop downloads stop only when nothing arrives for 60 seconds. Pending phone uploads are no longer re-hashed on every retry.
- Never let a repeated old request change later content: a deletion or write the hub already accepted, sent again after newer edits from the same machine, is rejected or kept as a conflict copy, including after response-cache eviction, restart or history pruning. Durable receipts preserve that protection independently of cached responses. Finished uploads are verified from the bytes stored on the hub, so damage on disk between blocks is rejected.
- Release interrupted snapshot leases and let a device's new snapshot replace its own abandoned ones, so pauses, imports and connection drops no longer end in “Too many active snapshots”. A lost proposal reply followed by another edit from the same machine no longer creates a conflict.
- Leave Offline promptly when the hub returns: desktop connection backoff is capped at one minute and ends on the first successful hub event.
- Stop sheets on the phone from becoming invisible touch traps, let a cancelled share be followed by a new one, and show a Reload screen instead of a blank app after an unexpected error.
- Time out web admin requests and keep a submitting dialog closable. The desktop window shows Start service when its daemon stops mid-session and recovers on its own.
- Fix the replica gallery link, which failed after the hub had already linked the folder.
- Stop re-copying and re-hashing unchanged files on every full reconciliation: a file whose device, inode, size and nanosecond timestamps are unchanged reuses its cached capture, and is re-hashed only once every one to two weeks to catch same-size rewrites on coarse-timestamp disks; the hub also repairs a damaged stored copy then. A restarted hub no longer spends minutes rereading every photo while replicas wait and time out.
- Record each change the hub accepts as soon as it is accepted, so an interrupted desktop sync resumes where it stopped instead of proposing every file again.
- Date photos without capture metadata by their original file modification time, sent by desktop and server replicas, before falling back to the date added. The hub passes each date on to every replica, so desktop and server galleries show the same dates, offline too. Imported Immich libraries no longer pile undated photos into the current month, and undated photos no longer stop the gallery from loading further pages.
- Rebuild the gallery's date rail: it fits the window without scrolling, gives busier months more space without leaving long gaps, keeps year labels from overlapping while always showing the newest and oldest year, lights the viewed month's dot, and shows a date chip beside the dots while hovering, dragging or scrolling. After jumping to a month, scrolling up loads newer photos above it instead of ending the gallery there.
- Fit portrait videos to the viewer instead of letting them overflow the screen.
- Show the date rail while a gallery is still dating new photos, and let a month jump interrupt a page that is still loading. During a long sync the rail was hidden until every new photo had been dated.
- Stop replicas from storing every file twice. A replica now keeps content only in its folders: an upload or download is held in Arca's internal store just until it completes, unchanged files are never copied, hashed or downloaded again, and orphaned objects are collected every cycle and on unlink. Photo previews and video on a replica read the folder. On the pilot this frees about 56 GB on the Mac and 33 GB on Umbrel. Hub history cleanup no longer forces every unchanged file to be re-read, and promoting a replica to hub captures its files into the new hub's store.
- Let a replica delete its local copy when unlinking a folder, through a Delete the files on this Mac option, off by default, inside the usual compact confirmation, which now says the hub keeps the shared folder, its files and history. The folder is unlinked first and each file is deleted only after a fresh hash matches what the hub already has, so a failure can never reach the hub; files excluded by .arcaignore, changed since the last sync or never synced stay on disk, and the confirmation says how many were deleted and kept.
- Make the full backup a mirror of the hub: it keeps what each folder's history setting keeps and prunes what the hub prunes, instead of every version forever, and it no longer stores a second browsable copy of every file. Deleted shared folders stay in existing backups and recovery is unchanged. On the Umbrel pilot this removes about 25 GB of duplicates.
- Show a full backup's progress: the sidebar says Backing up… and Settings shows how many history revisions have been copied. A backup interrupted because the hub is unreachable now waits for it instead of reporting Needs attention, and hub folders not counted yet no longer show 0 files.
- Keep an Umbrel hub backup across container recreation: the package mounts `/data/backup`. In Docker a backup must now be on a mounted folder, an empty existing folder is accepted for a new backup, and a backup whose data vanished says so and can be restarted in the same empty folder. A missing backup location is never recreated, and a backup never restarts on an empty mount point whose disk is not mounted.
- Keep a thumbnail for every photo so the gallery scrolls without waiting: thumbnails are generated for the whole folder first and never evicted by large previews, which now fill only their own budget, newest photos first. Previously large previews pushed out about half the thumbnails.
- Use the accent colour for the gallery date chip, matching primary buttons in dark mode.
- On phones and the Fold, show folder summary values (status, files, last completed, history) at the row-title size instead of an oversized 20 dp.
- Give every dialog one type scale and layout: 16 px titles, 13 px text the size of their buttons, the same padding and icon tile, a red tile only for destructive actions and the filled red button for every destructive action.
- Give every dialog the same width: confirmations, restore, pairing, recovery and approval now use the default 480 px, and only conflict comparison, the .arcaignore editor and Destroy use the single wide size.
- Show Scanning and Syncing in the accent colour in the folder Status card and machine rows, as the sidebar and phone already did. The separate blue state colour is gone: a detected Arca and the Backs up hub tag are neutral.
- Remove JPEG-to-HEIC library conversion (Optimize space). The macOS encoder rewrites colour profiles and XMP and rounds GPS, so verification rejected almost every real photo, Windows had no encoder, and lossy recompression contradicts keeping originals. Regenerate previews stays; the Docker image no longer installs heif-enc.
- Show previews for JPEG files saved with a .HEIC name instead of failing to decode them.

## 0.5.6 — 2026-09-25

- Make the desktop update card more compact, with a neutral border matching the sync card, a single available-version heading and a small secondary Update and restart button.

## 0.5.5 — 2026-09-23

- Keep folder copy badges focused on machine roles: Hub, Replica, Album source and This machine. Stale reports or an unavailable hub no longer replace those roles with Last reported; revoked access and the shared cached-list explanation remain explicit.

## 0.5.4 — 2026-09-23

- Update the packaged desktop application from inside it. A card appears at the bottom of the sidebar only when a signed update exists, showing the current and offered versions, and one action downloads it, installs it and restarts the app. Checks run at startup, every six hours and on reconnection, and stay silent when the manifest is unreachable.
- Stop the local daemon before installing a desktop update and start it again from the new files, because it runs the bundled runtime from inside the installation being replaced. The payload is downloaded and verified first, so a network failure never interrupts synchronization. Only a daemon for this state directory is stopped; an unreadable lock or process listing, or a daemon that cannot be identified, refuses the update. A loaded Launch at login agent is unloaded during the install and loaded again afterwards. The daemon stays marked for restart until it answers again, and the Daemon stopped page explains a failed restart. Offer Debian installations their own package rather than an AppImage they would reject.
- Sign every desktop payload with the release key and publish a rolling updater manifest after each release; a manifest missing any platform is refused rather than published. The browser interface is unchanged.
- Report the desktop version from one constant instead of two literals that could drift apart.
- Show the sidebar's Last sync line only when the machine is not up to date. The tray offers Open Arca only while the main window is hidden or minimized, closes after Sync now or Pause succeeds like any menu, closes on a click anywhere outside it even when another app was active, and drops its footer note about quitting.

## 0.5.3 — 2026-09-23

- Give each release artifact its own workflow: `publish` builds the desktop installers and the GitHub release, the new `publish-docker` ships the image after that release and records the version it published, and `publish-site` is unchanged. A pull request touching the image or its verifier smoke-tests it without pushing.
- Run the phone app's tests on Ubuntu only. They exercise sync logic that ships to phones, so a macOS or Windows runner proves nothing about it and made desktop releases wait on unrelated failures.

## 0.5.2 — 2026-09-22

- Move the phone app to Expo SDK 57 with React Native 0.86 and React 19.2.3, realigning every Expo package. Copy and move now await the asynchronous file API, the gallery reads the media library through its legacy entry after the object-oriented rewrite, and the iOS deployment target rises to 16.4. React Native ships the corrected Gradle toolchain plugin, so the postinstall patch is gone. Restore the full-screen overlays after React Native removed `StyleSheet.absoluteFillObject`. A new mobile binary is required.

- Add verbose desktop packaging diagnostics and limit the macOS retry to packaging the already compiled application; persistent errors still fail the release. Allow the hardened embedded Node runtime to load its third-party native image libraries, fixing the packaged sharp Team ID validation failure.

## 0.5.1 — 2026-09-22

- Give each environment its own commands: `apps/desktop` now owns `start`, `start:clean`, `ui`, `build`, `release` and `verify:bundle`, and the repository root keeps only the daemon, tests and site. Release pipelines and documentation use the relocated commands.

## 0.5.0 — 2026-09-22

**Alpha prerelease — stabilization and user acceptance are still in progress. Not release-qualified.**

- Add a persistent global mobile Offline indicator; recognize LAN reachability failures and keep saved Machines and recent History available across offline cold starts, with bounded metadata preparation during sync.

- Show Offline once in the desktop sidebar rather than on every folder. Prepare bounded recent History metadata during replica sync for offline browsing and refresh it when folder retention changes.

- Prevent mobile Folder actions from crashing during its closing animation after a local folder or album link is removed, including shares already deleted on the hub.

- Pin the DOM test dependency to a version supporting the CI Node 24.14.0 runtime.

- Close snapshot worker SQLite handles before reporting completion, preventing a Windows file-lock race during immediate cleanup.

- Align desktop, daemon, CLI, Expo and native module versions at 0.5.0; advance the mobile native build number to 24.

- Prevent large sync snapshots from scanning newer revisions for every deleted entry; use the path-key index for replacement lookups. Read-only Casa diagnostics reproduced the expensive query behind prolonged HTTP unavailability; deployment of the fix remains pending.

- Capture sync snapshots in the existing worker, share overlapping captures of unchanged folders, and persist independent authenticated snapshots in bounded batches so HTTP remains available. Preserve content during concurrent retention and clean up interrupted snapshot construction.
- Index conflict summaries, calculate cold folder totals cooperatively, and stream upload/download hash verification instead of blocking the HTTP thread. Add an isolated Docker-capable hub load qualification command.
- Persist snapshot entry counts instead of recounting every page; index only live files for visible totals, distinguish sync entries from existing files in progress, and aggregate retention summaries in one traversal. Preserve deletion propagation and independent per-folder history policies when retention changes.

- Preserve newer successful connection state when an older remote view times out; finish mobile full verification across yielded transfer turns and stop gallery batches on connection loss without failing remaining photos.

- Keep offline, paused and folder-sync indicators consistent across desktop/web and mobile; ignore optional event-channel failures when determining connectivity and prevent late failed requests from overriding newer successful connections.

- Add shared keyboard-accessible tooltips and compact ghost sync controls; hide manual sync while a cycle is running.

- Avoid brand-animation flashes from brief requests and background status checks.

- Keep folder-total caches across unrelated database activity and stop repeated per-folder waits after a hub connection failure.
- Reuse each folder's ignore policy during hub reconciliation instead of querying and checking the policy file for every indexed entry.
- Serve replica galleries and known catalogs locally; retain bounded saved machine/history views with explicit offline feedback.

- Consolidate desktop/web synchronization controls in the sidebar status card, with aligned Pause/Resume and Sync now icon buttons, tooltips and a last-sync timestamp; a backup status row links to configuration or reported copies.

- Wake replica synchronization and open desktop/web galleries on hub changes, retaining periodic fallback checks.
- Reuse mobile hash verification across cold starts, reduce idle inventories and reports, and give folders bounded transfer turns.
- Keep lifecycle cancellation out of folder errors, preserve last successful sync, and avoid replaying stale connection alerts at startup.
- Transfer mobile file blocks through native file I/O with real request cancellation; updated Android/iOS binaries are required.

## 0.4.13 — 2026-09-21

- Rework the site footer: the brand keeps the version beside it using the shared masthead style, the tagline is gone, and the credit reads "By Satoshi Ltd. · no telemetry" with the company linked.

## 0.4.12 — 2026-09-21

- Fix Windows gallery and orientation tests by reusing immutable image objects and using separate fixture files for each orientation, avoiding overwrites of files retained by image readers.
- Restore the mobile gallery's Pending uploads preview row with tappable thumbnails, remaining count and upload/error markers.
- Drain outstanding UI requests before closing onboarding and conflict-review test windows, fixing the CI teardown race.

- Preserve every edge pixel when orienting JPEGs for HEIC conversion, without an intermediate lossy encode. Verify repeated optimization, passive-replica delivery, JPEG history restoration and retention cleanup.
- Keep optimized-photo native source references in the mobile gallery cache, prefer local HEIC previews and refresh open galleries while foregrounded. Clarify that optimization reports photo-size reduction rather than immediately freed disk space.

- Group gallery inventory and image-maintenance actions in one hub Settings card, with progress bars and processed counts beneath each action title. Keep row height stable while running, replace Start with Stop process in the same position, and simplify Optimize space copy without per-file skip logs. Keep conversion details in the JPEG replacement confirmation.

- Fix HEIC analysis on Linux: use the fast encoder preset, preserve orientation through a lossless JPEG transform, read embedded TIFF metadata directly and verify decoded dimensions. Show the active file, processing stage and elapsed time; preserve expanded errors while polling.

- Add hub Settings → Images with gallery photo/video counts, sizes, background preview regeneration and cancellable JPEG → HEIC optimization after a measured sample and explicit confirmation. Skip changed files, collisions, metadata mismatches and savings below 10%; reuse the durable rename journal and preserve retained JPEG history. Include the Linux encoder in Docker.
- Resolve accepted gallery photos to the linked phone’s unchanged native original, including hub-optimized HEIC derivatives; replicas use compatible previews.
- Align release manifests at 0.4.12 and mobile build 23.
- Show linked mobile albums in folder machine lists as Album source, separately from complete working copies.

- Decode HEIC/HEIF gallery previews with a bundled libheif WebAssembly worker on desktop/server, retaining original bytes and bounded JPEG caches.
- Display compatible HEIC previews in mobile; fall back to cached/hub previews when native thumbnail conversion fails.

## 0.4.11 — 2026-09-21

- Animate desktop section/folder navigation only on route changes; slide photo information in/out and add Command-I / Control-I within the viewer. Respect reduced-motion durations.
- Keep the mobile photo viewer toolbar visible when tapping or swiping; always show Info, Share and Delete, disabling unavailable actions without hiding them. Preserve double-tap zoom and system-gallery deletion restrictions.
- Remove confirmed desktop gallery deletions immediately from the grid and viewer; keep deleted revisions hidden across stale hub responses and app reloads while allowing newer restored revisions.
- Keep desktop navigation independent of pending mutations, queue writes with per-control feedback, preserve scroll during structural polling updates and patch folder counters in place.
- Keep mobile navigation and summary refresh independent of synchronization; interrupt stalled transfers for local rename, deletion and import with regression coverage.
- Yield during daemon transfer I/O and integrity checks, and reuse unchanged folder totals without weakening durable writes or exclusion handling.
- Share motion tokens between desktop and mobile: 120 ms fast, 200 ms enter and 140 ms exit with one easing curve and the touch push distance, all collapsing to zero under system reduce-motion settings.
- Use conventional navigation motion: desktop and web navigation uses a brief content entrance, mobile tabs cross-fade, and mobile details push in from the right and return from the left.
- Animate mobile sheets like the platform bottom sheets: the panel slides up from the edge with a fading backdrop and slides back before unmounting; centered dialogs fade and scale. Replace system alerts with an in-app confirmation dialog that mirrors the desktop layout: icon tile, title, description, Cancel and a destructive or primary action.
- Stabilize desktop motion: dialogs and menus animate on entry and close immediately, full-screen photos never scale or fade again during preview upgrades, and updated notices retain expanded details without replaying their entrance.
- Align release manifests at 0.4.11 and mobile build 22.


## 0.4.10 — 2026-09-21

- Unify mobile and Fold photo folders into a chronological gallery for source phones and downloaded copies, with cached hub metadata, local thumbnails and bounded remote previews. Preserve loaded pages during refresh and the current viewer session when new photos arrive.
- Add a full-screen mobile photo viewer with swipe navigation, pinch and double-tap zoom, local sharing and confirmed deletion for ordinary working copies.
- Read JPEG capture details locally and organize photo information into cards for file details, camera, exposure and location, with a phone sheet and Fold side panel. Keep metadata loading recoverable after closing the panel. Original photos remain unchanged.
- Share filename-based gallery date handling between the daemon and mobile. Improve Android LAN network selection and stale-handle recovery; bound device discovery waits and build ARM64 development APKs. Native networking changes require a rebuilt mobile binary.
- Align release manifests at 0.4.10 and mobile build 21.

## 0.4.9 — 2026-09-20

- Open gallery folders directly in Gallery, bypass unrelated folder-history reads and retain Exit gallery access to files.
- Prepare bounded thumbnail and large-preview caches on hubs and desktop replicas; serve local large JPEGs as binary images and show thumbnails immediately while neighboring photos preload. Original files remain unchanged.
- Refresh desktop/web gallery contents in the background while preserving scroll and active interactions. Persist bounded gallery pages and thumbnails across app sessions.
- Add offline mobile/Fold gallery browsing for synchronized working copies, including nested photos from other devices, with local thumbnail generation and persistent view caches. Mobile binaries must be rebuilt for the image-manipulator module.
- Move Android build commands into apps/mobile, check release versions before building and exclude generated APKs from EAS archives.
- Route every Android build through one shared script: `build:dev`/`build:prod` on EAS cloud, `build:local:dev`/`build:local:prod` on this machine, with development builds installed on the connected device or emulator. Force LF line endings on every checkout and keep mobile build tooling tests out of the root CI suite.
- Align release manifests at 0.4.9 and mobile build 20.

## 0.4.8 — 2026-09-16

- Publish verified installers through a GitHub draft release and Docker images directly to Docker Hub. Remove intermediate Actions artifacts and GHCR publication; preserve same-commit retries and existing site download URLs.

- Fix a Windows CI navigation-test race: wait for history actions to finish before toggling filters again, with delayed-response regression coverage.

- Update core GitHub actions to Node 24 runtimes.

- Fix the Windows test failure introduced in 0.4.7: accept CRLF when extracting the UI refresh function and exercise LF/CRLF in every runner.

- Keep folder/file information sidebars sticky in desktop/web and Fold two-column layouts, with internal scrolling when needed. Move detail summaries with the main content; preserve ordinary scrolling on compact phones.
- Move app version and diagnostics into Service. Show the installed mobile version, build and runtime information; remove maturity suffixes from Settings versions and the site header.
- Add persistent mobile text-size preferences using the same segmented control as Theme, while respecting system accessibility settings.
- Align Fold/tablet Settings descriptions on the left and controls on the right, retaining stacked controls on phones.
- Include the shared file-icon registry in EAS archives to fix production Android bundling, with regression coverage for shared build inputs.
- Align all version manifests at 0.4.8 and mobile build 19.

## 0.4.7 — 2026-09-15

- Keep mobile file opening, sharing and menus available during background sync; release the foreground action lock for manual sync, selection downloads and resume.
- Coalesce mobile status reads, retain unchanged UI snapshots, memoize file browsing and yield during directory scans. Reduce unrelated desktop/web detail refreshes and preserve focused input fields.
- Retry interrupted mobile HTTP reads once and show a readable connection error; never automatically replay ambiguous writes.
- Remove the repeated folder name from file headers across desktop, web, mobile and Fold; retain it in File location.
- Tighten mobile and Fold folder/file detail navigation spacing while preserving the Back touch target.
- Unify small button and header tile tokens across desktop and Fold, make mobile icon buttons square, and show folder file-count summaries instead of duplicated desktop header paths.
- Share Lucide file-type icons across web, desktop and mobile headers and file lists; show folder icons in Fold headers.
- Place Fold file search beside Files/Recent, preserving compact header placement.
- Simplify compact Android file headers to a single Arca activity icon without the folder subtitle; use smaller folder/file title tokens and align folder summaries beneath their names. Preserve Fold/tablet and iOS layouts.
- Show a clear local-network connection message instead of native bridge exceptions when mobile LAN routing is unavailable.
- Exclude macOS `.localized` metadata and Obsidian `.obsidian` settings, plugins and themes by default across daemon and mobile sync; preserve notes, attachments, existing disk files and history.
- Fix Android APK opening: declare installation-request permission, use the APK MIME type and explain how to authorize Arca in system settings. Installation remains user-confirmed by Android. Requires an updated native build.
- Add regression coverage for the permission prompt and explicit settings action.

## 0.4.6 — 2026-09-14

- Order photos and videos together by capture date. Repair previously indexed video dates while preserving dates provided by phones and original files.
- Keep later folders accessible in the tray and preserve scroll position during status updates.
- Support composed and decomposed accented filenames in sync and renaming, preserving local spelling and rejecting ambiguous Unicode collisions.
- Show the complete folder error when selecting Review, including the affected path.
- Add Open to mobile file details and move Share into the actions menu. Older installed clients explain when a new app build is required.
- Move desktop Open in Finder into the actions menu and add a divider above Delete file, matching mobile.
- Add regressions for gallery chronology and index repair, tray navigation, Unicode sync, error review and mobile file actions.
- Align release identifiers at 0.4.6 and mobile build 17. Mobile Open requires an updated native binary. Physical Samsung Fold scaling remains under investigation.

## 0.4.5 — 2026-09-14

- Add file renaming across web, desktop and mobile, with portable-name validation, collision protection, stale-content checks and case-only rename support. Retained history remains under the previous name.
- Journal hub renames and recover the destination before removing the source; support catalog-only hubs and offline mobile renaming of synchronized files.
- Group Rename and Delete in a header ellipsis menu across clients. Use an anchored dropdown on mobile, keep View folder visible in File location, and support outside-touch and Back dismissal.
- Refresh the single-page website with concise product copy, five setup points and ten practical FAQs. Fold storage ownership into the benefits section.
- Replace the setup diagram with illustrated laptop, phone, tablet and server devices, subtle transfer animation and reduced-motion support.
- Add API, sync, recovery, web-menu and mobile-layout regressions.
- Align release identifiers at 0.4.5 and mobile build 16. No deployment, native installation or publication workflow changes.

## 0.4.4 — 2026-09-14

- Preview the first three seconds of a video silently on mouse hover in desktop/web Gallery. Stop on pointer exit, scrolling or navigation, and respect reduced motion.
- Start video playback when opening the viewer, retaining manual controls when browser autoplay policy blocks it. Open every photo/video with Info closed.
- Keep last-known folder files and revisions visible while refreshing. Scope bounded session caches by machine, folder and query, and preserve known data when refresh fails.
- Retain mobile local file lists and Recent revisions during refresh; prevent delayed reads from replacing another folder’s contents.
- Replace the top loading line with the shared Busy inside the Arca logo. Keep its green rounded tile and replace only the inner glyph on desktop/web, Fold sidebar and narrow mobile headers.
- Wait for onboarding UI completion in its regression test, including delayed server replies, before closing the test window.
- Align release identifiers at 0.4.4 and mobile build 15. No storage conversion, automatic mobile publication or workflow changes.

## 0.4.3 — 2026-09-13

- Fix the Tauri gallery regression test clicking before folder-detail loading completes; retain delayed API responses to reproduce the Ubuntu timing race locally.
- Align release identifiers at 0.4.3 and mobile build 14. No application behavior or publication workflow changes.

## 0.4.2 — 2026-09-13

- Bound mobile response-body reads by the request deadline and preserve connections when an unfinished authorization response is cancelled.
- Verify that bundled FFmpeg actually runs during runtime staging and packaged desktop checks.

- Publish mobile machine names before file transfers, isolate manual renaming from sync cancellation, and show failures to update the hub instead of a misleading success notice.

- Coordinate desktop development restarts with the matching macOS login service, preventing KeepAlive from starting a competing daemon.
- Add `dev:clean` for Vite-cache-only development startup and check the UI port before replacing the local daemon.

- Prepare existing gallery folders in the background on activation and hub startup: persist capture metadata and thumbnail preparation, resume unfinished work, reuse derivatives and coalesce duplicate preview requests.
- Reuse gallery pages across desktop/web navigation with background refresh and catalog/write invalidation. Reserve separate thumbnail/large-preview pools so browsing full-size photos cannot evict the grid, retaining the total 64 MiB memory budget.
- Play gallery videos through authenticated byte-range streaming, independently of poster generation. Native playback uses short-lived, file-scoped loopback tickets; closing or changing the viewer stops playback. Browser/OS codec support still applies; unsupported formats retain original download.
- Add authenticated first-run server setup, an Umbrel code-access gateway and packaging templates, and use 17831 for new installations. Existing configured ports remain unchanged. Umbrel templates still pin the published 0.4.1 image until release packaging updates it.
- Add explicit hub destruction with recoverable cleanup journals, offline replica reset/unlink behavior, and cancellation isolated to the active sync operation. Preserve confirmation and file-loss boundaries.
- Keep Docker container port aligned during upgrades and allow `ARCA_PORT` to preserve an existing external client address.
- Use shared desktop tokens for onboarding dimensions and simplify retention maintenance work.

- Upload desktop/server replica files in bounded batches of three, negotiate blocks up to 8 MiB with the hub, deduplicate identical blobs within each batch and keep ordered publication, pause and resumability.

- Generate cached video poster frames, keep a visible video badge in the gallery and use the shared Busy indicator while loading/indexing. Bundle FFmpeg for desktop and install it in the hub container.

- Add local Android development build/install for the Fold emulator and a locally compiled, EAS-signed production APK command, without cloud build usage or automatic Metro startup.

- Keep Android photo uploads running after leaving the app using a foreground data-sync service, Headless JS, progress notification and Pause. Release the service and wake lock when finished; respect Android timeouts and preserve resumable transfers.
- Hash private Android files natively and avoid hashing freshly prepared gallery originals twice. The hub still verifies uploaded content before acceptance.
- Continue queued gallery batches during an active Android transfer without repeatedly forcing a full album scan.
- Retain a bounded 64 MB gallery preview cache across desktop/web navigation, share concurrent reads and let the selected photo load without waiting behind queued prefetch.
- Enable gallery view for ordinary shared folders from hub or selected desktop replicas, without changing files or sync mode.
- Align version 0.4.2 and mobile build 13. A new Android binary is required; physical Samsung/background qualification is pending.

## 0.4.1 — 2026-09-12

- Rename the main workflow to `publish` and connect `publish-site` to successful main-branch runs. Deploy the exact validated commit, exclude pull requests and failed/cancelled runs, and restrict manual site deployment to main.

- Fix clean CI installs: declare the mobile gallery hash dependency in root devDependencies so the root test suite can load mobile-replica tests without an Expo installation.

- Request web administrator access from authorized machines using the shared confirmation modal on desktop/web and mobile.
- Reproduce the access design with one segmented login card, grouped comparison reference, ten-minute countdown and browser/IP/request details; mobile approval uses the shared bottom sheet.
- Add explicit per-machine web-approval permission, expiring browser-bound requests, Allow/Deny, cancellation, rate limits and one-time session redemption.
- Close pending prompts when another machine responds; retain shell login codes for initial access and recovery.
- Align manifests at 0.4.1 and mobile build 12. Foreground delivery uses polling; background push and deployment are not included.

## 0.4.0 — 2026-09-11

- Add upload-only mobile gallery sources with verified conversion, resumable photo uploads, edited-photo revisions and native gallery export support.
- Add desktop/web Gallery mode with date grouping, timeline navigation, selection/deletion, adjacent-photo prefetch and EXIF information.
- Add per-folder revision retention: Off, 1 day, 1 week, 30 days (default) and Forever, with confirmed cleanup and replica policy display.
- Fix delayed object cleanup, gallery/source recovery and disconnected tray feedback; expand synchronization regression coverage.
- Unify folder/history copy, retention summaries and shared loading scaffolds across desktop/web and mobile.
- Align application versions at 0.4.0 and mobile native build numbers at 11. Updated native clients are required for native changes; physical-device qualification remains open.

## 0.3.8 — 2026-09-10

- Fix Windows development-launcher test cleanup: remove the isolated runtime asynchronously with bounded retries after stopping the daemon, allowing executable/file handles to be released. Persistent cleanup errors still fail the test.
- Make desktop/web main-view navigation immediate using current data while status and view-specific reads refresh in the background. Fetch discovery/roster concurrently, coalesce equivalent reads, cache history by scope/filter and retain updating feedback without locking navigation. Reject stale responses and preserve active settings edits.
- Fix Windows browser tests leaving ESM imports inside JSDOM when checkout uses CRLF. Accept both line endings and exercise CRLF on every runner; release jobs and build dependencies are unchanged.
- Add Arca identity to phone screen titles, align Fold sidebar branding with the main header and unify root-header height.
- Share section, list-row and touch typography tokens across phone/Fold and desktop. Group headings with their content, remove empty sections and keep row heights stable with or without actions. Preserve touch-sized controls and desktop-scale Fold titles.
- Align all release manifests at 0.3.8 and mobile native build numbers at 10.

## 0.3.7 — 2026-09-10

- Reduce notification noise: group hub connection/access failures, distinguish permissions from sign-in, remove redundant setting/export/busy notices and show an empty folder selector in context. Restore actions share Show links, including above mobile sheets.
- Use authoritative hub conflict resolution and revision markers so resolved conflicts disappear and new conflicts can notify while previous ones remain.

- Normalize web, desktop and mobile notices through one shared contract and token set: info/warning/error, three-item stack, four-second info timeout, stable incident dismissal, text actions and collapsed Details/Copy. Preserve native mobile confirmations.
- Match desktop confirmation and empty-state composition to the notification reference. Route mobile operational errors through the shared component instead of duplicate alerts.
- Use common condition copy for background system alerts; deduplicate by condition/folder, suppress foreground/completed-sync notifications and delay unreachable-hub alerts by one minute. Add mobile notification destinations and native clipboard support. Add desktop OS activation/action callbacks for macOS, Windows and Linux; clicking opens the corresponding screen and the explicit Retry now action requests synchronization.
- Align release manifests at 0.3.7 and mobile native build numbers at 9. Native clipboard and notification changes require rebuilt clients; no deployment or pipeline changes.

## 0.3.6 — 2026-09-10

- Stabilize mobile single-line input height before text entry, including icon fields and accessibility font scaling. Share explicit 48-dp mobile control sizing alongside desktop 32-px controls and enforce token parity.

- Apply the supplied desktop/mobile onboarding composition through shared design primitives, preserving the desktop step order and mobile pairing/first-folder flow. Mobile uses open welcome rows, grouped code cells, selection checks and bottom progress indicators; destinations remain app-owned.
- Standardize separate list-card spacing at 12 logical units across desktop/web and mobile through a shared token with automated parity coverage. Apply it to folder lists and selectors, including mobile onboarding; keep grouped rows contiguous and section spacing independent.
- Match desktop onboarding proportions and typography to the supplied reference, with leading feature icons, left-aligned code cells and separate capacity cards; visually review all five screens.
- Persist accepted pairing before catalog retrieval, resume unfinished setup safely and defer automatic synchronization until setup completes. Validate empty/new desktop roots and preflight aggregate mobile download space.
- Cover code expiry, concurrent single-use redemption and setup recovery; retain persistent guessing budgets and verified transport requirements.

- Make `npm run desktop` replace the local daemon with the current checkout before opening Tauri, preserving files, pairing and pause. Wait for daemon readiness; leave first-run initialization to onboarding and keep installed-app closing behavior unchanged.
- Add Destroy replica to desktop and mobile Settings with a concise Danger zone card and an explicit irreversible confirmation; desktop lists the affected local paths. Keep Disconnect unchanged.
- Remove the replica's hub registration and permanently delete its local folders, unsynced changes, configured desktop full backup, credentials, indexes, queues and caches. Preserve hub content/history, other machines and unrelated local files.
- Resume interrupted cleanup through durable deletion intent, reject changed desktop folder identities, and prevent normal synchronization while destruction is pending.
- Return to first-run setup with a fresh desktop identity/credential or cleared mobile pairing and settings. Support configuring the existing daemon again through its native bridge or authenticated web setup.
- Align all release versions at 0.3.6 and advance mobile native build numbers to 8. Expo builds remain manual; these changes are prepared locally and have not been deployed.
- Validation: 223 tests passed, one platform skip; desktop web build, Android/iOS JavaScript exports, Rust compilation checks and release-version agreement pass.

## 0.3.5 — 2026-09-10

- Fix stale proposal retries, incomplete backup restoration, hub local-copy reselection and corrupt object repair while preserving local edits and retained backup content.
- Isolate pending failures by folder on desktop/server and mobile; prevent incremental cursors from skipping unpublished revisions.
- Support safe file/directory transitions and case-only renames, including repeated renames, history and excluded local content. Require the new `pathTransitions` capability: update hub and replicas together.
- Persist pause and its optional deadline across daemon restarts. Report invalid exclusion policies per folder, bound failed watcher retries and identify nonportable filenames without accepting incomplete inventories.
- Reconcile removed remote exclusion policies, discard obsolete mobile pending deletions, flush desktop conflict copies before removing originals, and verify folder relocation through private staging with failure cleanup.
- Prevent promotion while the previous hub returns any HTTP response. Consolidate the audit into SPEC and regression coverage; remove the duplicate findings report.
- Align desktop, mobile, native modules, runtime versions and lockfiles at 0.3.5; advance mobile native build numbers to 7. Release pipeline remains desktop/Docker; Expo builds remain manual.
- Validation: 207 tests passed, one platform skip; desktop web build and Android/iOS JavaScript exports passed before the version-only bump. Native-device, cross-platform and sustained-operation qualification remain open. These local changes have not been deployed.

## 0.3.4 — 2026-09-09

- Remove automatic Expo/Android builds and the required APK artifact from release publication. Keep macOS, Windows, Linux and Docker builds; mobile EAS builds remain manual.
- Remove the unused APK collector and correct release notes and documentation so publication no longer requires Expo credentials.
- Align desktop, mobile, native modules, runtime versions and lockfiles at 0.3.4; advance mobile native build numbers to 6.

## 0.3.3 — 2026-09-09

- Fix Windows incoming-share integration fixtures by converting file URLs with Node URL helpers; cover source names containing spaces, `#` and `%`.
- Read production website release metadata from `site/release.json` by default, matching the release lookup. Explain missing metadata and document production preparation and local preview commands.
- Add isolated site-build coverage for default metadata, explicit overrides, missing files and preview mode.
- Align desktop, mobile, native modules and runtime versions at 0.3.3; advance mobile native build numbers to 5.

## 0.3.2 — 2026-09-09

- Add the first static Arca landing page, with responsive product illustrations, accessible CSS motion, macOS-first desktop downloads, mobile store destinations/direct APK and Docker setup.
- Generate download links and release notes from published GitHub assets; add automatic Cloudflare Pages publication after successful releases and an EAS Android release artifact. Store URLs currently use user-requested generic destinations until configured.
- Show ordinary revisions by default in desktop/mobile History, with separate conflicts and deleted filters. Simplify unverified-state copy and clarify mobile synchronization errors.
- Fix a macOS CI test teardown race by waiting for conflict restoration and its UI refresh to finish.
- Align versions at 0.3.2 and mobile native build numbers at 4. Cloudflare deployment and the new EAS release workflow still require live qualification.

## 0.3.1 — 2026-09-09

### Synchronization and file operations

- Synchronize empty directories across hub, desktop and mobile, with safe non-recursive removal and file-only counts.
- Scope replica History to selected folders still shared by the hub; handle unavailable history explicitly and allow confirmed mobile copy removal offline, including orphaned shares and unsynced local changes.
- Add confirmed, restorable file deletion on web/desktop; protect stale or unsynced file content on desktop/mobile. Yield background scans/transfers for interactive operations and schedule propagation after delete, restore and conflict resolution.
- Apply current exclusion rules to browsing and counts while retaining existing disk content and history.

### Mobile and interface

- Make incoming sharing transient: cancellation discards unsaved temporary copies. Allow correcting incompatible sender filenames before saving; preserve original files and binary contents.
- Unify file details and History across entry points and phone/Fold/desktop layouts; simplify file actions, empty states and synchronization feedback.
- Keep forms visible above the keyboard, allow inline device renaming, and refine shared sidebar widths, role chips, accent colors and disconnect icons.
- Prevent scrolling from dismissing the desktop/web exclusion editor. Give Android launcher and themed icons more breathing room.

### Cleanup and qualification

- Mobile is replica-only; remove full-backup UI/runtime/export support and the internal text editor. Remove obsolete schema/protocol compatibility branches and unused dependencies/helpers; desktop/server optional backup remains supported.
- Align runtime, desktop, mobile and native module versions at 0.3.1; advance mobile build numbers to 3. Docker publication derives its tag from this version.
- Validation: 165 tests passed, one platform skip; focused file-operation/conflict checks passed after the final queue change, Android/iOS exports and desktop frontend build passed, and release manifests agree.
- User confirmed COROS import and Android launcher appearance. Broader native, installer and cross-platform qualification remains open. Current daemon schema/protocol is required; this commit does not deploy or reset existing installations.

## 0.3.0 — 2026-09-08

### Added

- Expo iOS/Android replica with secure pairing, persistent whole-folder synchronization, resumable verified transfers, offline files and independent portable backup.
- Mobile file/photo import, incoming-share inbox and destination selection, existing-text editing, history/restore and OS background/notification integration.
- Desktop/web file explorer with scoped search, breadcrumbs and Files/Recent navigation; shared mobile file detail across explorer and history.
- Bounded blob downloads, explicit local-network HTTP opt-in and native mobile LAN/Tailscale routing.

### Fixed and refined

- Persist conflict resolution and propagate resolved state across clients while preserving both copies; guard unselected folders and stale decisions.
- Protect unsynced mobile content during explicit removal, recover interrupted cleanup and remove obsolete retained-copy states.
- Share built-in system-metadata exclusions across daemon and mobile.
- Align responsive phone/Fold layouts, typography, role chips, Lucide icons, machine identity, sheets and action feedback with the design system.
- Preserve incoming files when dismissing their destination sheet; update mobile icon and splash assets.
- Consolidate project documentation into AGENTS.md, README.md and SPEC.md (including the design system); retain changelog as the version ledger. Expose the private Casa-only deployment helper through npm.
- Remove unused generated Tauri icon variants, the empty root Expo placeholder, old demo/live-smoke helpers and the superseded Ubuntu test Dockerfile; retain active assets and maintained isolated checks.

### Version and qualification

- Align desktop, mobile, native modules and Docker runtime to 0.3.0; advance mobile build numbers to 2.
- Functional alpha: physical-device/native integration, installer acceptance, sustained load and independent recovery qualification remain open. No release or deployment is implied by this entry.

## 0.2.3 — 2026-09-07

- Fix legacy `.arcaignore` exceptions when the template uses Windows CRLF line endings. Preserve existing user rules.
- Cover LF/CRLF migration and isolate the symlink check with an explicit skip when Windows denies symlink creation privileges.
- Local validation: 108 tests passed, one skipped. Hosted Windows confirmation remains pending.

## 0.2.2 — 2026-09-07

### Fixed

- Open temporary content files with write access before flushing them to disk, fixing Windows EPERM errors during scans, uploads and materialization.
- Register desktop test server cleanup before initial synchronization so setup failures do not leave the test process running.

### Validation status

Local suite: 105 passed, one skipped; the regression covers bidirectional transfers under Windows flush restrictions and read-only source files. Windows hosted CI must confirm the fix. Native installer qualification remains open.

## 0.2.1 — 2026-09-07

### Changed

- Unify CI into one workflow: cross-platform tests first, desktop and Docker builds in parallel, then publication after all package checks pass. Pull requests run tests only.
- Limit macOS packages to Apple Silicon; retain Windows/Linux x64 and Docker amd64/arm64.
- Add persistent desktop zoom shortcuts: Command/Control +, − and 0, bounded to 70–150%.
- Use the theme accent for progress bars and simplify the tray header with a compact 24-hour completion time.
- Keep arca as the web login heading, with the server identity beneath it.
- Clarify system notification and backup report labels; show launch-at-login only on supported macOS desktops.
- Clarify recovery prerequisites and last-sync dates; wrap long settings labels and login addresses.

### Fixed

- Enforce the active-backup restriction in hub promotion, and reject known folder errors, pending transfers and unavailable local directories.
- Distinguish pending backup reports from received reports; omit backup size until a completed backup is recorded.
- Bound CI test execution and emit TAP diagnostics; report packaged Node startup failures separately from architecture mismatches.

### Validation status

This remains an alpha. Windows CI failures and downloaded macOS runtime startup require further investigation; these changes do not claim installer qualification. No automatic updater is included.

## 0.2.0 — 2026-09-07

- Initial alpha source baseline: hub/replica synchronization, revision history, optional full backup, shared desktop/server UI, and desktop/Docker packaging workflows.
