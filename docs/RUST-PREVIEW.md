# ChurchKit for Windows · Rust preview

This test build uses the existing ChurchKit interface in a Tauri 2 window. A Rust worker captures the selected Windows input and supplies AudioCue and offline VerseCue. Keep the installed ChurchKit build for live services while checking the preview with your mixer, displays and projection system.

## Try the Windows build

1. Download **ChurchKit-Rust-Preview-Windows-x64** from the Windows native preview check on [pull request 15](https://github.com/gussherman15-cmyk/churchkitrepo/pull/15). GitHub may require sign-in. Extract the entire ZIP to its own folder. The artifact expires after 30 days. The build instructions below also work from source.
2. Open **ChurchKit Preview.exe**. The portable test build needs Windows x64 and Microsoft Edge WebView2. It includes its own Node.js runtime. It is unsigned and does not install over the live application.
3. Select **Rust preview · Audio input** in the top bar. Choose **Windows · Rust** and your mixer. Device selection alone does not begin capture. You can choose **Browser** to compare the existing path.
4. In VerseCue choose **NVIDIA Parakeet · offline** and install a model in the preview profile. Start a recording. Check that the correct speaker is transcribed.
5. After obtaining permission to broadcast, open AudioCue, choose the private network adapter and select **Start broadcast**. Listen on a second device on that network. Check that the input meter moves, the listener count changes and the dropped-frame count remains zero.
6. Stop the broadcast while speaking. VerseCue should continue. Then repeat in reverse. Confirm each final phrase saves and the microphone closes after the last consumer stops. Try disconnecting the interface and refreshing devices before you rely on it.
7. Close the window and reopen to check that preview data survived. Returning to the installed app needs no conversion. Delete the extracted preview folder when you no longer need the executables.

## Separation from your installation

- The preview uses `%APPDATA%\ChurchKit-RustPreview` for server data and a dedicated WebView2 profile for offline Bibles, transcripts and speech models. Leave the existing Electron profile untouched. There is no automatic import or migration yet.
- The operator server listens on loopback port 47824. Only the initial window gets the one-use login URL. The read-only audience URL is `http://127.0.0.1:47824/output`. The existing private-network ports 47822 and 47823 are shared with production. Stop live broadcasts and submissions in the installed app before testing those features.
- A broadcast or ProPresenter action can reach real people or displays. Use a rehearsal network and test presentation. Enter connection settings separately.
- The preview neither reads nor installs signed Electron update packages. The production version, release workflow, update keys, fallback rules and installed runtime are unchanged. Do not feed the preview ZIP into Settings → Updates.

## What runs where

The Rust worker uses CPAL to open the selected Windows endpoint by ID. It mixes the input channels to mono, applies a low-pass filter and converts to 16 kHz, 16-bit PCM. Each 20 ms packet contains `CKA1`, a little-endian 32-bit sequence and 320 signed little-endian samples. The callback uses a ten-packet channel with nonblocking sends. A full channel drops the incoming packet and the next sequence gap increments the counter.

The Node.js bridge owns one worker per active device, fans out the same PCM to the private listener server and the local transcription stream, and closes the worker when its last subscriber leaves. A lost operator connection stops a native broadcast. Closing the audience screen alone leaves audio alone. The browser path has a separate five-buffer queue. Neither path guarantees zero loss if the computer stalls. The preview stores no raw microphone file as part of this routing.

Parakeet inference and phrase detection still run in the existing VerseCue browser code. The native stream covers offline transcription only. Other recording tools have separate inputs. The Electron Chrome helper, desktop file dialogs, slide PNG export, notifications, signed update installation and rollback do not have Tauri equivalents yet. MediaCue uses separately installed media tools on PATH. The preview retains the Node.js services for voting, songs, projection and storage.

## Reproduce the build

Use Windows x64, the MSVC C++ build tools and Windows SDK, WebView2, stable Rust with the MSVC toolchain and rustfmt, and x64 Node.js 24.24.0 with npm. From the repository root run the following in PowerShell.

```powershell
$env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
npm ci --no-audit --no-fund
npm run check
npm test
cargo fmt --manifest-path native/Cargo.toml --all --check
cargo test --manifest-path native/Cargo.toml --workspace --locked --release
cargo build --manifest-path native/Cargo.toml --workspace --locked --release
node native/smoke.cjs --release
node scripts/native-preview.cjs --release --smoke
node scripts/native-preview.cjs --release
```

The smoke tests use a synthetic tone and a temporary server directory. They do not request microphone access. To reproduce the portable artifact, use a clean Git checkout, run `npm run stage:ocr` and `node scripts/package-native-preview.cjs --release` after compilation. The output goes to `dist/native-preview`. The package includes a Git source snapshot, the Cargo and npm lockfiles, Rust component notices and the Node.js licence. No media binaries, user data or signing credentials are packaged.

## Before replacing the installed app

Measure cold launch to a usable election, total working set including WebView2 and Node, audio latency and sequence gaps while projecting and transcribing. Compare both builds with the same mixer and model. Check multi-monitor full-screen and transparency, live ProPresenter, a long service, offline recovery and interruption during saves. Port the remaining desktop functions, test data migration on copies and rehearse a signed full-runtime upgrade and rollback before changing the production channel.
