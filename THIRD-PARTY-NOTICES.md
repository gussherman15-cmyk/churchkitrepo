# Third-party components

ChurchKit preserves the user's supplied VerseCue and AGM application sources as adapted modules. Original VerseCue embedded Bible data, runtime code, licenses, copyright notices and model information are retained in `public/modules/versecue.html`. No ownership or relicensing of the supplied components is asserted.

## Desktop runtime

Electron 45.7.0 is distributed with its upstream license and Chromium third-party notices included by Electron's Windows package. Source: https://github.com/electron/electron/tree/v45.7.0 . electron-builder 26.18.0 is a build-time tool; https://github.com/electron-userland/electron-builder . See their upstream licensing for each component.

## Media engine

The Windows application bundles these standalone tools outside `app.asar`:

- **yt-dlp 2026.12.06**, official Windows x64 executable. The official executable incorporates third-party code and is GPL-3.0-or-later as described by upstream, even though core source uses the Unlicense. Source: https://github.com/yt-dlp/yt-dlp/tree/2026.12.06 . Upstream distributions, checksums, license and third-party notices are recorded in `tools/manifest.json` and `tools/licenses/`.
- **Deno 2.9.9**, MIT, with separately licensed third-party components. Source: https://github.com/denoland/deno/tree/v2.9.9 . Included license copies cover Deno and major third-party notices supplied upstream.
- **FFmpeg and FFprobe 9.1**, Gyan essentials static Windows build, GPL-3.0-or-later. Build/source identification: https://github.com/FFmpeg/FFmpeg/commit/74e4393595 . Provider: https://www.gyan.dev/ffmpeg/builds/ . The original distribution's license/readme and GPL text are included. FFmpeg source and build information are available from the referenced upstream/provider locations; associated linked libraries retain their respective licenses.

Exact download URLs, versions, original archive SHA-256 hashes and installed-file hashes are retained in the manifest. The development source helper fetches those exact upstream releases and verifies them before installation. Those upstream projects are independent of ChurchKit.

This preview is supplied with source for the ChurchKit integration. Review redistribution requirements, including corresponding source requirements for GPL components, before publishing a commercial or public release. Bundled executables must retain their upstream license notices.
