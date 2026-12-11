# MediaCue tools for Windows x64

This folder contains the media tools used by ChurchKit. No separate media-tool installation is required by the portable Windows package.

| File | Upstream version | Purpose |
| --- | --- | --- |
| `yt-dlp.exe` | 2026.12.06 | Video details and authorised YouTube downloads |
| `deno.exe` | 2.9.9 | JavaScript runtime required by current YouTube extraction |
| `ffmpeg.exe` | FFmpeg 9.1, Gyan essentials build | Merge video/audio and convert MP3 audio |
| `ffprobe.exe` | FFmpeg 9.1, Gyan essentials build | Inspect streams during audio conversion |

The executable distributions were obtained directly from their upstream release locations on 11 December 2026. Their SHA-256 digests were checked against upstream release checksums before extraction. All four executables have Windows AMD64 PE headers. They were not executed in the Linux build environment; verification of the downloads is separate from Windows runtime testing. This provenance statement does not mean that complete corresponding-source archives for the binaries were obtained.

`manifest.json` records exact download URLs, source versions, upstream checksum URLs, archive digests, extracted-file digests, sizes, and verification status. `licenses/` preserves the upstream license texts, yt-dlp third-party notices, the FFmpeg build README, and release checksum documents.

## Upstream sources

- yt-dlp release: <https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06>
- yt-dlp source: <https://github.com/yt-dlp/yt-dlp/tree/2026.12.06>
- yt-dlp YouTube runtime requirements: <https://github.com/yt-dlp/yt-dlp/wiki/EJS>
- Deno release: <https://github.com/denoland/deno/releases/tag/v2.9.9>
- Deno source: <https://github.com/denoland/deno/tree/v2.9.9>
- FFmpeg's Windows download providers: <https://ffmpeg.org/download.html>
- Gyan's FFmpeg builds, included-library list and source links: <https://www.gyan.dev/ffmpeg/builds/>
- FFmpeg source for this build: <https://github.com/FFmpeg/FFmpeg/commit/74e4393595>

## Licensing

The tools remain independent upstream programs launched as child processes. They retain their original copyrights and licenses. Deno is MIT licensed; its dependencies retain their respective licenses. The official bundled yt-dlp Windows executable and the Gyan FFmpeg essentials static build include GPLv3 components; see the preserved upstream texts and third-party notices. Retain this folder's notices and consult the upstream distribution and source requirements before redistributing these binaries in another product.

`source-manifest.json` identifies the exact binary hashes, available source/build
evidence and remaining required materials. The FFmpeg and yt-dlp corresponding
source sets are not yet complete. See `../CORRESPONDING-SOURCE.md` for the source
bundle format and verification command. A checksum-verified binary, the GPL
licence text, or a link to the main upstream project is not a substitute for
the complete applicable source/build materials.

## Updating or replacing tools

Close ChurchKit before replacing an executable. Obtain a replacement from the upstream sources above and verify its published checksum. Keep `ffmpeg.exe` and `ffprobe.exe` together from the same build. MediaCue checks executable versions when you select Check tools. If a bundled executable is absent, it looks for the same tool on Windows PATH. An external Deno version must be at least 2.3; an external Node.js version must be at least 22. Electron itself is not treated as an external Node runtime.

YouTube can change its extraction requirements, so a previously functioning download may require a newer yt-dlp version. The application reports the tool's error and leaves the job retryable. It does not retrieve credentials, use browser cookies, or bypass protected content. Downloads need internet access and the relevant media permissions.

## Output

MP4 downloads prefer H.264/AAC when those source formats are available. The selected resolution is an upper limit, not a guarantee that YouTube supplies that resolution or a particular codec. MP3 exports use 192 kbps audio. Media files are stored in the configured user media folder, separate from these executables. Interrupted or cancelled downloads are not automatically restarted.
