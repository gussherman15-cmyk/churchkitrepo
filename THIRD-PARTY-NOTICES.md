# Third-party components

ChurchKit's original application code, including the owner's VerseCue and
AGM/VoteCue code and ChurchKit adaptations, is licensed under GPL-3.0-or-later.
See `LICENSE` and `LICENSING.md`. This grant does not relicense third-party
runtime code, Bible content, speech models or other separately licensed
materials. Retain their copyright, attribution and licence notices, including
the applicable notices embedded in `public/modules/versecue.html`.

## Offline QR codes

SongCue uses [uqr 0.1.2](https://github.com/unjs/uqr), copyright Project
Nayuki and Anthony Fu, under the MIT licence. The unmodified CommonJS file
from the npm package (dist/index.cjs) and licence are included in
server/vendor/uqr.cjs and server/vendor/uqr-LICENSE.txt.

## SongCue photo recognition

The Windows build stages tesseract-wasm 0.11.0 (BSD-2-Clause), which
includes Tesseract, Leptonica and Comlink. The English and Romanian
trained data come from the 4.0.0_best_int sets in @tesseract.js-data/eng
and @tesseract.js-data/ron 1.0.0. The browser module is renamed to
engine.mjs. The two trained data files are decompressed at build time.
The source links, credits and licence texts are in
`server/vendor/song-ocr-NOTICES.txt`. No recognition data is fetched
from third parties at runtime.

## Desktop runtime

The existing Windows runtime uses Electron 45.7.0 with its upstream license and Chromium third-party notices included by Electron's Windows package. The 0.6.0 application-only update retains that installed runtime and distributes no new Electron runtime copy. Source: https://github.com/electron/electron/tree/v45.7.0 . electron-builder 26.18.0 is a build-time tool; https://github.com/electron-userland/electron-builder . See their upstream licensing for each component.

## Media engine

Existing Windows installations use these standalone tools outside `app.asar`.
The 0.6.0 application-only update keeps the installed copies unchanged and does
not include these executables in its release assets:

- **yt-dlp 2026.12.06**, official Windows x64 executable. The official executable incorporates third-party code and is GPL-3.0-or-later as described by upstream, even though core source uses the Unlicense. Source: https://github.com/yt-dlp/yt-dlp/tree/2026.12.06 . Upstream distributions, checksums, license and third-party notices are recorded in `tools/manifest.json` and `tools/licenses/`.
- **Deno 2.9.9**, MIT, with separately licensed third-party components. Source: https://github.com/denoland/deno/tree/v2.9.9 . Included license copies cover Deno and major third-party notices supplied upstream.
- **FFmpeg and FFprobe 9.1**, Gyan essentials static Windows build, GPL-3.0-or-later. Build/source identification: https://github.com/FFmpeg/FFmpeg/commit/74e4393595 . Provider: https://www.gyan.dev/ffmpeg/builds/ . The original distribution's license/readme and GPL text are included. FFmpeg source and build information are available from the referenced upstream/provider locations; associated linked libraries retain their respective licenses.

Exact download URLs, versions, original archive SHA-256 hashes and installed-file hashes are retained in the manifest. The development source helper fetches those exact upstream releases and verifies them before installation. Those upstream projects are independent of ChurchKit.

## Typeface: Kumbh Sans

ChurchKit audience screens include the unmodified **Kumbh Sans** variable font,
copyright 2020 The KumbhSans Project Authors. It is separately licensed under
the **SIL Open Font License Version 1.1**. The font, its licence and changelog
are bundled as `public/fonts/KumbhSans-variable.ttf`,
`public/fonts/OFL-KumbhSans.txt`, and `public/fonts/FONTLOG-KumbhSans.txt`.
Original source: https://github.com/google/fonts/tree/main/ofl/kumbhsans .

## Corresponding source

`tools/source-manifest.json` records the source materials identified for the
exact media-tool binaries and the items still needed. The current FFmpeg and
yt-dlp source entries are incomplete; this notice does not certify their
corresponding-source provision. Upstream source links and notices alone do not
establish that all bundled dependency sources and build materials are supplied.

Application source snapshots, build instructions and the release gate are
described in `CORRESPONDING-SOURCE.md` and `BUILDING-FROM-SOURCE.md`. Binary
distribution, whether free or paid, must satisfy each applicable licence.
Preserve these notices and publish the matching required source assets beside
the binary downloads. A GPL grant for ChurchKit does not remove those
third-party obligations.

For the application-only 0.6.0 release, the source inventory covers the
application actually supplied; it does not mark the absent media binaries'
incomplete source records as complete. A future full distribution including
those binaries remains subject to their matching source/build requirements.
