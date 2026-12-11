# ChurchKit for Windows

**Version 0.4.1 · development preview · Windows 10/11, x64**

ChurchKit brings VerseCue, the AGM election controller and a YouTube media downloader into one Windows desktop workspace. The supplied VerseCue engine and embedded Bible data are retained. VoteCue now runs directly inside the shared interface, with a straightforward candidate form, automatic saving and deliberate publication to the audience.

## What changed in 0.4.1

This patch improves Windows packaging and GitHub release publication. It fixes nested archive paths, waits for completed archive writes, preserves Windows line endings in signed release notes, and makes verified build-time tool downloads more resilient. The application interface, runtime generation and saved-data format are unchanged.

If you already have **0.4.0**, open **Settings → Updates**, check for updates, download **0.4.1**, then choose **Install and restart** when ready. The one-time 0.3.0 upgrade and full download below also install 0.4.1.

## Update system introduced in 0.4.0

**Small updates are now built into Settings.** ChurchKit checks the public GitHub Releases at [gussherman15-cmyk/churchkitrepo](https://github.com/gussherman15-cmyk/churchkitrepo). Routine application updates contain only the application code and interface, keeping the existing Electron runtime and media tools. The initial small application update is approximately 3 MB; the complete Windows download is approximately 309 MB.

- Automatic checks wait at least 30 seconds after the interface has loaded and are limited to one scheduled check per six hours. They do not delay the first window or start media tools.
- **Settings → Updates → Check for updates** shows the available version, size and release notes. Choose **Download update**, review it, then **Install and restart** when you are ready. ChurchKit never installs or restarts automatically.
- **Choose update file** lets you import the same `.churchkit-update` file from a USB drive or another computer.
- Updates must pass the pinned publisher signature, size, hash, archive structure and runtime compatibility checks before installation. A GitHub asset alone cannot authorize application code.
- Installation saves election work and loaded transcript data first. Recording, queued/running media downloads, pending saves and active ProPresenter operations prevent a restart. Editing and new API writes are held while the restart completes.
- The last working application remains available. An update that fails to confirm startup falls back on the next launch. **Backup and recovery → Restore previous version and restart** provides deliberate recovery after a successfully installed update.
- The fast folder-based launch from 0.3.0 remains: no repeated whole-application extraction, deferred MediaCue dependency checks and first-use VerseCue loading.

### One-time upgrade from 0.3.0

Use **ChurchKit-0.4.1-Upgrade-from-0.3.0.zip** to avoid downloading the whole application again.

1. Close ChurchKit completely. Extract the small upgrade ZIP into a separate folder.
2. Open the existing folder containing `ChurchKit.exe`, then open its `resources` folder.
3. Make a backup copy of the existing `app.asar` as `app-0.3.0-backup.asar`.
4. Copy the three files from the upgrade's `resources` folder into the existing `resources` folder. Allow `app.asar` to be replaced. Keep the existing `tools` folder and all other files.
5. Run the existing `ChurchKit.exe`. Open **Settings → Updates** and check that the current version is **0.4.1**.

After this one-time change, future routine updates are installed from inside ChurchKit. This upgrade is specific to the supplied 0.3.0 Windows x64 folder release. If the initial upgrade cannot start, close ChurchKit, replace the new `app.asar` with your saved `app-0.3.0-backup.asar`, and reopen it. This first migration does not rely on the in-app recovery system already being installed.

### New installation, or upgrade from 0.1.0/0.2.0

1. Extract **all** of **ChurchKit-0.4.1-Windows.zip** into a permanent folder, such as `Documents\ChurchKit`.
2. Open that folder and run **ChurchKit.exe**. Keep the executable, `resources`, `locales`, DLLs and other supplied files together. Create a shortcut to this executable for subsequent launches.
3. Open **Settings** to name the workspace, then use the applications in the left sidebar.

The application name, saved-session format and data locations are retained. Existing elections and settings load automatically; the audience page starts blank until you deliberately publish. Run one version of ChurchKit at a time. There is no installer or self-extracting launch wrapper in this ZIP, and ordinary launches from your own folder do not need administrator rights.

The Windows executable does not have an Authenticode certificate. The new signature verifies ChurchKit update payloads; it does not remove a Windows unrecognised-publisher notice. Native Windows launch/restart, your physical ProPresenter, microphone and printer still need verification on your PC. See `VALIDATION.md` for checks performed here.

The full folder includes the runtime, yt-dlp, FFmpeg, FFprobe and Deno. An end user does not need Python, Node.js or a separate media-tool installation. Internet access is needed for GitHub update checks, YouTube downloads and the first speech-model download. Local Bible searching, saved elections and manually imported update files work offline.

## Publishing future updates

The repository includes a Windows GitHub Actions release workflow. After the one-time signing-secret setup, publishing a matching version tag or running that workflow builds and publishes the release assets. Installed ChurchKit copies discover the new stable release from Settings. Read **[UPDATE-GUIDE.md](UPDATE-GUIDE.md)** for the exact setup, release and recovery procedure. No GitHub token is stored in the desktop application.

## VerseCue

Open **VerseCue** for the existing English/Romanian Bible search, reference recognition, transcript history, Bible import, microphone selection, and local speech-model tools.

- The supplied built-in Bible data and original license/credit material are retained.
- Manual Bible search is ready without a speech-model download.
- Live transcription requires selecting and downloading a model inside VerseCue. The small English model is approximately 136 MB, the multilingual CPU model approximately 670 MB, and the GPU model approximately 1.26 GB, plus a runtime download. These sizes come from the supplied model catalog.
- Speech processing uses the original on-device Parakeet engine in the Windows app. Model performance depends on your hardware. The Chrome online speech option is disabled inside Electron.
- New profiles start with automatic scripture projection **off**. Turn it on deliberately in VerseCue after testing its matching and projection settings.
- Shared computer address, API port and scripture Message mapping come from **PresenterLink**. VerseCue retains scripture-specific accuracy, bilingual display and automatic-output settings.
- Use VerseCue's export tools to back up transcripts, imported Bibles and other data. These are stored in the application's local browser profile.

## VoteCue

### Set up and count

1. Open **VoteCue**. Select **Election** or **Motion**.
2. For an election, type a **Candidate name**, optionally add a role, then click **Add candidate** or press **Enter**. The candidate appears immediately and the name field is ready for the next entry. You can add candidates before entering attendance.
3. Enter a session title, the number of members present and the passing threshold. These settings save when you leave the field. They are also committed before publication and closing the application.
4. Use each candidate's plus/minus controls or enter an exact vote count. Motions use **For / Against / Abstain**. **Order** and **Layout** let you choose how to view the tally.
5. The **Saved** indicator confirms successful persistence. If a save fails, a banner keeps the issue visible and offers **Retry save**, **Download current copy** and **Reload saved session**. Keep a backup before replacing unsaved work.
6. Use the top **Backup** button to keep an independent JSON copy. Expand **Print & backup** for older AGM/ChurchKit session import, ballots, scrutineer sheets, results reports and new-session controls. Expand **Ballot & branding** for logos, letterhead and voting instructions.

The election rule matches the original controller: a candidate reaches the configured threshold when their votes are at least **ceil(members present × percentage / 100)**. Decimal percentages are calculated exactly before rounding to avoid a floating-point extra-vote error. The denominator is **members present**, not votes cast. A threshold marker does not resolve ties, limited seats, preferential voting, nominations, eligibility, quorum or your constitution's other rules. Those are not implemented in this preview.

Each candidate may receive up to the number of members present. Multiple candidates can receive votes from the same member, so the sum across candidates can exceed attendance. The application rejects publication if any candidate's votes plus whole no-vote papers exceed attendance, or if the total motion votes exceed attendance. Whole no-vote papers are retained and shown in the published election footer.

New changes append timestamped activity entries. The activity history is a local administrative record, not a tamper-proof or independently certified ballot ledger. Editing setup and switching vote type preserve existing candidate and motion tallies and history. Resetting counts, removing a candidate with recorded votes, importing a session and starting a new session use an in-app confirmation.

### Publish results deliberately

The editable tally is private. The **Audience screen** panel previews exactly what is currently published. Tally edits never automatically replace that published frame.

- **Publish results** freezes the latest saved snapshot for the audience.
- **Show counting** publishes only the session title/branding and a waiting message; candidate names, counts and audit records are excluded from that public response.
- **Clear screen** clears the ChurchKit audience display, including when an unfinished private edit cannot be saved. With the ProPresenter destination selected, **Clear ProPresenter** also clears the mapped election Message.
- Choose **ProPresenter + audience screen** to send text through the shared connection as well as updating the graphical audience page. A successful API acknowledgement does not prove the physical output is visible: check ProPresenter's audience screen and Message theme.
- Further count adjustments remain private until you publish again.
- Restarting ChurchKit restores the private session but starts its audience page blank. It does not automatically clear or replay an already visible Message in ProPresenter.

**Open audience screen** creates a separate audience window. Move it to your display and press **F11** for fullscreen; **Esc** leaves fullscreen. The audience page is also available at `http://127.0.0.1:47821/output` while ChurchKit is open.

Expand **More output options** and use **Export PNG slides** to capture the deliberately published results at 1920 × 1080 in the desktop app. Results use up to 12 candidates per page; the audience display cycles through larger candidate lists every 10 seconds. For more than one page, the exporter saves every page from the same frozen snapshot into a new results folder. Import those PNGs into ProPresenter when that fits your production workflow.

Print commands open the Windows print dialog. Choose a printer or **Microsoft Print to PDF** when you want a PDF copy. Print a sample before the meeting to check paper size, margins, logos and the number of candidate rows.

## Connect ProPresenter

### One shared connection

1. In ProPresenter **Settings → Network**, enable its network/API service. Note the address and **actual port displayed there**.
2. In ChurchKit **PresenterLink**, enter that address and port. The initial value 1025 is a starting preference from your existing VerseCue file, not a guaranteed ProPresenter default. Use `127.0.0.1` for the same PC or a private LAN IP for another ProPresenter computer.
3. Click **Save & test connection**. ChurchKit requests `/version`; it does not show a connected state just because settings were saved.
4. Create two different Messages in ProPresenter, then click **Refresh Messages**:

| Purpose | Text tokens to create in ProPresenter | Suggested Message name |
| --- | --- | --- |
| Scripture | `Reference` and `Verse` | ChurchKit Scripture |
| Election results | `Title` and `Results` | ChurchKit Election |

Use ProPresenter's Message token editor to insert text tokens, not merely visible text containing braces. Token names are case sensitive. Apply appropriate themes with room for the expected text. Select each Message in ChurchKit and save the configuration. Expand **Custom token names** in PresenterLink if you need to match different token names in your ProPresenter Messages.

ChurchKit uses the official Message trigger API with an array of nested text tokens, for example:

```json
[
  { "name": "Title", "text": { "text": "Deacon election" } },
  { "name": "Results", "text": { "text": "Candidate name: 72 votes" } }
]
```

Each module clears only its configured Message. The app does not create or replace presentations, invoke a Bible-lookup API, or take control of your whole ProPresenter output. If a request times out after being sent, the app reports uncertainty rather than silently sending it twice.

### Animated bars inside ProPresenter

ProPresenter documents a **Web page** fill for a slide object. On the **same PC** as ChurchKit, enter `http://127.0.0.1:47821/output` for that fill. The page reads the published snapshot over local HTTP and therefore does not rely on browser BroadcastChannel sharing.

Rehearse this in your installed ProPresenter version: embedded web rendering and refresh behavior have not been tested against your actual installation. Native Message output and PNG export remain alternative presentation paths. The Web page address is loopback-only; a ProPresenter computer elsewhere on the LAN can use the Message API connection but cannot load this loopback page from your ChurchKit computer. No native NDI sender is bundled in this version.

## MediaCue

1. Paste a single YouTube video URL.
2. Use **Check link** to load its title, channel and duration.
3. Choose **MP4 video** and a resolution cap (720p, 1080p or 2160p), or **MP3 audio**.
4. Confirm that you own or have permission to download and use the media, then click **Download**.
5. **Show file** reveals a completed download. Drag it from Windows Explorer into the ProPresenter media bin or playlist.

Downloads run one at a time with a queue, progress, cancellation and recovery of interrupted jobs. The MP4 route prefers H.264/AAC when available and uses FFmpeg for merging/conversion; the source determines available quality. MP3 extraction uses 192 kbps. No trimming or normalization editor is included yet.

This preview supports individual public YouTube videos. Playlists, live streams, cookie import, sign-in and access-restriction bypass are not included. A source can still be unavailable or change its download behavior. Failures remain visible in the queue and never appear as completed files.

The bundled media versions and checksums are recorded in `tools/manifest.json`. Licenses and upstream notices are in `tools/licenses`. The included Windows executables were checked against upstream hashes and verified as x64 PE binaries; they were not executed during Linux-side development. The actual Windows media workflow still needs a rehearsal download on your machine.

## Where things are saved

| Data | Windows location |
| --- | --- |
| Settings, election session and media queue | `%APPDATA%\ChurchKit` |
| Downloaded media | Your Windows Videos folder, inside `ChurchKit` |
| Verified application updates and recovery journal | `%LOCALAPPDATA%\ChurchKit\Updates\churchkit-win-x64-e45.7.0-b1` |
| VerseCue models, Bible imports and transcript history | ChurchKit's local Electron browser profile |
| Exported JSON, PNG and printed PDFs | The location you choose |

**Settings → Files on this computer** displays the actual paths and has folder buttons. Deleting the program does not automatically delete your sessions or media. The application binds its local server only to `127.0.0.1:47821`; keep that port available. Private API changes require the app session, matching origin and client header. Candidate/audit data is never included in the public output API until the appropriate results are explicitly published, and audit records are never included there.

## Develop or rebuild

The separate source ZIP includes JavaScript/HTML source, tests, pinned package lock, media manifests/licenses and a helper to obtain the matching media binaries. It omits `node_modules`, build outputs and large executable copies.

On a Windows development machine with the pinned Node.js 24.24.0:

```powershell
npm ci
node scripts/fetch-windows-tools.cjs
npm test
npm run check
npm start
$env:CHURCHKIT_UPDATE_SIGNING_KEY = 'C:\private\ChurchKit-Release-Signing-Key.pem'
npm run build:win
npm run build:update -- --notes release-notes/0.4.1.md
```

`fetch-windows-tools.cjs` downloads the manifest's exact official upstream releases, verifies the archive SHA-256, extracts only the listed executables and verifies each extracted file. The default Windows build produces a ready-to-run application folder at `dist/win-unpacked`; open `ChurchKit.exe` in that folder. Build commands run the source syntax gate, package the application, create the fixed bootstrap and signed base, then validate both archives and their compatibility. The private signing key must match `updater/trust.json`; keep it outside the repository. You can repeat the packaged check with `npm run check:package`. To create a conventional per-user installer on a Windows development machine, run `npm run build:win:installer`. This release distributes the application folder in a ZIP; the installer target has not been executed on native Windows during this development session. Building and changing the source requires reviewing the licenses of any redistributed dependencies.

For browser-only development, `npm run start:web` starts the same local server, without native window/print/PNG/folder operations or application update installation. Production dependencies are implemented using Node built-ins; Electron and electron-builder are development/build dependencies. VoteCue is implemented in `public/votecue.js` and `public/votecue.css` and runs directly inside the main page. The supplied VerseCue remains a substantial standalone HTML module in `public/modules` and is integrated through a small adapter so its existing engine stays intact. Its readability stylesheet is kept in a separate file to avoid changing embedded engine code.

### Validation included

Automated tests cover ProPresenter request contracts and error handling, election thresholds, privacy of unpublished counts, optimistic save conflicts, fixed publication snapshots, restart behavior, invalid tallies, legacy session import, printable content escaping, packaged-script syntax, media argument validation, queue processing, failed/cancelled/interrupted jobs and output-file confinement. ProPresenter and media process tests use controlled local mocks, not claims of physical integration. See `VALIDATION.md` for the executed checks and their limits.

The browser interface is also exercised with headless Chromium. Windows desktop launch, actual microphone inference, printer behavior and a real ProPresenter/YouTube round trip are acceptance checks for your PC.

## Reference documentation

- ProPresenter official API: https://openapi.propresenter.com/
- ProPresenter API specification: https://openapi.propresenter.com/swagger.json
- ProPresenter user guide (Web page fill): https://files.renewedvision.com/propresenter/support/Pro7UserGuide.pdf
- GitHub release documentation: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
- GitHub Actions secrets: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets
- Electron security practices: https://www.electronjs.org/docs/latest/tutorial/security
- yt-dlp documentation: https://github.com/yt-dlp/yt-dlp
- yt-dlp JavaScript runtime requirements: https://github.com/yt-dlp/yt-dlp/wiki/EJS
- FFmpeg Windows build providers: https://ffmpeg.org/download.html

ChurchKit is a working name for this project; branding availability has not been cleared. ProPresenter remains a separate product from Renewed Vision.
