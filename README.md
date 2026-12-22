# arca

A personal drive for your own devices: complete files on disk, bidirectional sync, version history and a hub you control. No external account, public relay or telemetry. Free and open source under the [GNU AGPL-3.0](LICENSE).

**v0.10.50 · Phase 1 release.**

## How it works

- The **hub** creates shared folders and owns their catalog and history. Every other device, a replica in the protocol, chooses where its own folders live and keeps complete copies of the folders it selects; edits synchronize in both directions and there are no placeholders. Phones are always replicas.
- **Web** administers the server it connects to, **Tauri** manages its local daemon and the **CLI** is auxiliary. Pairing never grants hub administration.
- Pause, Stop syncing, hub Stop syncing here and hub Delete share are different operations; conflicts preserve both versions; history retention is per folder; full backup is optional and only for desktop and server replicas.
- Phones add photo-library uploads to a complete two-way copy, and hub folders can be opened as a gallery or an audio library. Movies & TV folders are an exception: their originals stay on the hub, clients stream them, and desktop and phone apps offer separate offline downloads. Audio libraries can stream the same way: a desktop or server replica chooses at Start syncing, and Android phones stream the ones they start, downloading albums, artists, shows or tracks for offline listening.
- Shared folders honor a synchronized `.arcaignore`; a fixed list of OS metadata, temporaries and caches is always excluded.

SPEC.md owns the contracts: [product decisions](SPEC.md#1-product-decisions), [synchronization](SPEC.md#3-synchronization), [desktop, server and web](SPEC.md#4-desktop-server-and-web) and [mobile](SPEC.md#5-mobile).

## Development

Requires Node.js 24+. Desktop also requires Rust and the platform's Tauri prerequisites.

```sh
npm ci
npm start --prefix apps/desktop
npm test
npm run build --prefix apps/desktop
npm run verify:bundle --prefix apps/desktop
```

Each environment owns its commands: the repository root keeps the daemon, tests, site and design kit, `apps/desktop` the desktop app and `apps/mobile` the phone app. Run them with `--prefix` or from inside the directory. `npm run start:clean --prefix apps/desktop` clears only Vite caches before the same startup. Development uses the real `~/.arca` unless `ARCA_HOME` is set; tests use isolated state. Vite serves the UI on port 1425 and the daemon uses 17831, where Docker and server installations also serve web. Closing the app leaves the daemon running, and building a bundle does not replace a running app. Details: [desktop development](SPEC.md#desktop-development).

Enable the hooks once per clone with `git config core.hooksPath .githooks`. Releases bump every manifest at once and validate a clean copy with the CI's Node version:

```sh
node scripts/bump-version.js            # next patch, or pass x.y.z
npx -y node@$(cat .node-version) scripts/validate-local.js
```

Hub load qualification (`node scripts/verify-hub-load.js . 100000`) is described in [isolated qualification](SPEC.md#isolated-qualification).

## Mobile

Expo/React Native JavaScript lives in `apps/mobile`. Expo Go cannot load its local native networking module.

```sh
npm ci --prefix apps/mobile
npm start --prefix apps/mobile
npm run check --prefix apps/mobile
```

`start` serves Metro for the installed development client; it does not build or launch an emulator. `check` exports Android and iOS JavaScript, not installers. Native modules and icon or splash changes need a new binary; Metro does not install them. Android build commands and their behavior are in [Android builds](SPEC.md#android-builds).

## Desktop updates

The packaged desktop app checks for a signed update at startup, every six hours and when the machine reconnects, and installs it with one action in the sidebar. The browser interface never updates itself. See [desktop updates](SPEC.md#desktop-updates).

## Connect over the local network

Enable the hub's **Settings → Network → Allow HTTP connections**, then use its private IPv4 address; the listener and Docker binding must be reachable. This is unencrypted local traffic, not public hosting; Tailscale or HTTPS are the alternatives, and a Tailscale address needs Tailscale on the phone itself. The LAN setting gates pairing and bearer credentials, not browser sign-in: restrict the published port and any proxy backend to trusted clients. Pairing and browser access use separate six-digit, single-use, ten-minute codes.

## Docker first run

```sh
docker compose up -d --build
docker compose exec arca node packages/cli/arca.js web-code
```

Open `http://localhost:17831` and follow the wizard: this machine, server access (paste the code), pairing for replicas, default folder location. `ARCA_FILES` names the persistent files mount inside a custom container and `ARCA_PORT` the published port. Details: [fresh Docker server](SPEC.md#fresh-docker-server).

## Release

The **publish** workflow tests on macOS, Windows and Linux; a new version on `main` builds the desktop installers and Docker images and publishes a GitHub prerelease and Docker Hub tags. Registry, signing and pipeline details: [release pipelines](SPEC.md#release-pipelines). What remains before distribution is in [ROADMAP.md](ROADMAP.md).

## Public website

The site in `site/` is static HTML and CSS with no framework, telemetry or runtime API: a home page (`index.html`) and one content page per file in `site/pages/`, wrapped by `page.html`. After adding a page or changing a heading, redraw the social cards with `CHROME=<path to Chrome> npm run site:cards`.

```sh
npm run site:build
python3 -m http.server --directory site/dist 4178
```

`npm run site:release` writes `site/release.json` from published releases (it needs `GH_TOKEN`, `GITHUB_TOKEN` or an authenticated GitHub CLI). Configuration and publication are in [website publication](SPEC.md#website-publication).

## Documentation

- [README.md](README.md): what Arca is and how to install, run and develop it.
- [AGENTS.md](AGENTS.md): the rules for working here, including the autonomous task workflow.
- [ROADMAP.md](ROADMAP.md): what is left to do.
- [SPEC.md](SPEC.md): how Arca works today.
- [CHANGELOG.md](CHANGELOG.md): what each version shipped.

## License and contributions

Copyright © Satoshi Ltd. (https://www.satoshi-ltd.com). Arca is free and open source software under the [GNU Affero General Public License, version 3](LICENSE) only: you may use it for any purpose, study it, change it and share it, and anyone who shares a changed version, or runs one as a service for other people, must offer them its source under the same license. It comes with no warranty.

To contribute, open an issue or a pull request on GitHub. By submitting one you confirm it is your own work and grant Satoshi Ltd. a perpetual, worldwide, royalty-free, irrevocable license to use, modify, sublicense and relicense it as part of Arca, with no obligation to accept it. Third-party dependencies keep their own licenses.
