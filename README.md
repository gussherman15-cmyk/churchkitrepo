# ChurchKit for Windows

**Version 0.6.14 · signed update for existing installations · Windows 10/11, x64**

ChurchKit brings scripture, elections, media, local audio streaming and song submissions into one Windows desktop workspace. The English KJV is built in. You can install other Bible translations in VerseCue.

## Install 0.6.14

Open **Settings → Updates → Check for updates** in a compatible ChurchKit installation. Choose **Download update**, review **0.6.14**, then choose **Install and restart** when your current work has finished.

For an offline computer, download `ChurchKit-0.6.14.churchkit-update` from the release page on another computer, copy it across, then use **Settings → Updates → Choose update file**. The same signature and compatibility checks apply.

The update retains your installed Windows runtime, media tools, settings and saved data. The release contains the signed application update, its verification metadata and the exact application source. It does not include a fresh Windows application ZIP, a 0.3.0 bridge ZIP or media-tool executables. A new installation or a damaged runtime needs a separate full-installation route; this update cannot provide one.

## AudioCue

1. Connect the microphones to the ChurchKit PC and open **AudioCue**. Choose **Enable microphones** if prompted. The access check closes the microphone without starting a broadcast. If you only see one input while Windows finishes listing the others, choose **Refresh devices**.
2. Tick the Windows audio inputs you want to share. For example, select both the pulpit and choir mics. An interface that Windows exposes as one recording device appears as one input. VerseCue keeps its own microphone selection.
3. Get permission to broadcast. Choose the Wi-Fi or Ethernet adapter used by your listeners, then **Start broadcast**. If a selected mic fails to open, check the device or untick it and try again.
4. Choose **Copy link**. Anyone on the private network with the link can listen. Listeners open it in a browser and tap **Listen**. Keep TCP port 47822 on your trusted private network.
5. Adjust volume, mute, select or deselect mics while live. Each input meter shows the signal before volume and mute. **Broadcast level** shows the combined mono audio. Mute the last mic for silence while keeping the link open.
6. If a mic disconnects, the other mics stay live. Reconnect it, choose **Refresh devices** if needed and tick it again. Losing the last mic or choosing **Stop broadcast** ends the session and expires the link. Share the new link when you restart.

## SongCue

1. Connect the ChurchKit PC to the church network. In **SongCue**, choose the Wi-Fi or Ethernet adapter on the same subnet as the singers. If you already printed a 0.6.10 QR code, expand **Keep a QR code from 0.6.10** and paste its full link before opening submissions for the first time. The address must match the selected adapter. Select **Open submissions** to save the permanent link.
2. Reserve that IP address for the ChurchKit PC in your router's DHCP settings before printing. Click the QR code to enlarge it, choose **Save QR image** to print it, **Copy link** to share it or **Save slide** for a 1920 × 1080 PNG for ProPresenter. Keep ChurchKit running. You can switch to other apps while the form is open.
3. Singers join the church Wi-Fi, scan or open the link, enter their group and add a song title, a photo of the song, or both. They see a receipt after ChurchKit saves their entry. The form can send another song for the same group.
4. A banner and pending count appear in the operator window. Choose **Review** to open the inbox. With ChurchKit in the background, a silent Windows notification and taskbar flash also alert the operator. Windows notification settings can suppress the notification. SongCue leaves the audience output unchanged.
5. Use **View photo** to zoom in or save a copy. **Mark done** moves an entry to **Done**, where **Reopen** returns it to **Pending**. **Delete** removes the entry and its stored photo. Any copy you downloaded separately stays where you saved it.
6. Choose **Close submissions** when finished. Scanning the same QR code now shows a closed message. Select **Open submissions** at the next service. The link and inbox survive restarts and updates. ChurchKit starts with submissions closed and must be running for the phone page to load.

If the PC's address changes, SongCue keeps the original link and warns you. Restore the reserved address to keep using printed copies. Use **Regenerate QR** only to replace the link deliberately. Confirming the change invalidates the previous code and slide, so share new copies. Your inbox stays intact.

### Recognise a song and search ProPresenter

1. In **PresenterLink**, save the host and network API port shown in ProPresenter's network settings. Select **Save & test connection**.
2. Open **SongCue**. Titles load first. ChurchKit reads the enabled slide text in the background, one presentation at a time. Expand **ProPresenter & photo reading** to pause indexing, refresh changed presentations or clear the local index. Refresh after adding songs or editing lyrics in ProPresenter.
3. Set **Photo language** to English or Romanian. New photos are read automatically on this PC, including when another ChurchKit tool is active. Opening the inbox also processes pending photos that have never been read.
4. Choose **Find song** beside a submission. Compare the possible matches with the submitted title, original photo and extracted text. **Read again** lets you try the other language. **Copy text** copies the reading. Photo recognition works best on clear, upright printed lyrics. Check it carefully, especially handwriting, chords or sheet music.
5. Use **Search songs** without a submission or type in the search field to override a suggestion. Search by title, hymn number or a phrase from the slides. Accents, punctuation and capitalisation are optional. **Use submission** restores the automatic search.
6. Choose **Preview** to check the words and library. **Prepare in ProPresenter** selects the presentation in the operator interface. Start the first slide yourself in ProPresenter. SongCue never sends a slide trigger.

ChurchKit stores the extracted text with the local inbox entry. Deleting the entry also deletes this text. The separate ProPresenter index under the SongCue data folder keeps titles and slide text for offline searches. A disconnected presentation can show a saved preview. Preparing a song requires a connection. The index is limited to 12,000 presentations and 12 million characters of text, up to 16,000 per song. **Clear local index** leaves the original presentations and inbox intact.

### Network and storage

The form uses local HTTP on TCP port 47823, separate from the operator and AudioCue. Use a trusted private network. Anyone on the same subnet with the current link can submit a song. The form has no inbox or audience controls. There is no cloud upload or internet access requirement.

If a phone cannot connect, check that it is on Wi-Fi, that the PC uses the selected adapter, and that Windows allows ChurchKit on the private network. Guest Wi-Fi can block communication between devices. Keep port 47823 off the public internet.

ChurchKit keeps up to 250 submissions, including completed ones, in the SongCue folder under the local data directory. Delete old entries when you no longer need them. The phone prepares a JPEG up to 2400 pixels on its longest side and 2 MiB in size. If the browser cannot read the image, try a screenshot or enter the title instead.

## What changed in 0.6.0

- VoteCue displays up to **14 candidates per page**, in two columns of seven by default. Audience output, layout previews and PNG export use the same pagination. Existing saved layouts keep their chosen page size; set **Layouts → Results → Results bars → Candidates per page → 14** and save to expand one.
- ChurchKit, VerseCue and AGM application code are now GPL-3.0-or-later. See [LICENSING.md](LICENSING.md), [BUILDING-FROM-SOURCE.md](BUILDING-FROM-SOURCE.md) and [CORRESPONDING-SOURCE.md](CORRESPONDING-SOURCE.md).
- English KJV remains built in. The bundled Romanian translation is removed. Install Romanian or other translations from local JSON, USFM or USX files; existing user imports remain on the computer.
- Chrome speech has a language/dialect picker and a custom locale option. The choices follow Google's published Chrome speech demo; availability depends on Chrome's online service. The local Parakeet models retain their own language limits.
- MediaCue asks for YouTube authorisation and any required rights-holder permission before it checks or downloads a video. Changing a link and retrying a job require a fresh confirmation.
- Publishing can use a separate public releases repository while development stays private. Existing installations can migrate their update source through a signed update. See [Private development and updates](docs/PRIVATE-UPDATES.md).

The 0.6.0 distribution is application-update-only. Complete matching source/build bundles for the media binaries are still required before publishing a future full distribution that includes them. The update does not replace those binaries or change the source-completeness status of earlier releases. See [Corresponding source](CORRESPONDING-SOURCE.md).

## What changed in 0.5.0

**Editable audience screens and live vote counting.** Open **Layouts** to arrange the vote-count, waiting and scripture screens on a 1920 × 1080 canvas. Add images, text, shapes and live result bars; move and resize them; change fonts, colours and alignment. Save a layout to apply it to the audience. Unsaved edits are retained as a private draft.

VoteCue now has one **Show counting / Hide counting** switch. While shown, each saved **+1**, **−1** or exact count updates the audience display with animated bars and totals. Hiding switches to the waiting layout without candidate names or counts. There is no separate publish step for each change.

**Chrome online speech is available in the Windows app.** VerseCue can use an installed Google Chrome through a dedicated microphone helper. The first recording asks for permission in Chrome; once it is listening you can minimise the helper and keep working in ChurchKit. See [Chrome speech setup](docs/CHROME-SPEECH.md).

These 0.5.0 features are retained in 0.6.0. Existing 0.4.x and 0.5.0 installations can use the update instructions above.

## Update system introduced in 0.4.0

**Small updates are built into Settings.** ChurchKit checks the public GitHub Releases at [gussherman15-cmyk/churchkitrepo](https://github.com/gussherman15-cmyk/churchkitrepo). Routine application updates contain only the application code and interface, keeping the existing Electron runtime and media tools. The update screen shows the actual download size for the selected release.

- Automatic checks wait at least 30 seconds after the interface has loaded and are limited to one scheduled check per six hours. They do not delay the first window or start media tools.
- **Settings → Updates → Check for updates** shows the available version, size and release notes. Choose **Download update**, review it, then **Install and restart** when you are ready. ChurchKit never installs or restarts automatically.
- **Choose update file** lets you import the same `.churchkit-update` file from a USB drive or another computer.
- Updates must pass the pinned publisher signature, size, hash, archive structure and runtime compatibility checks before installation. A GitHub asset alone cannot authorize application code.
- Installation saves election work, private layout drafts and loaded transcript data first. Recording, queued/running media downloads, pending saves and active ProPresenter operations prevent a restart. Editing and new API writes are held while the restart completes.
- The last working application remains available. An update that fails to confirm startup falls back on the next launch. **Backup and recovery → Restore previous version and restart** provides deliberate recovery after a successfully installed update.
- The fast folder-based launch from 0.3.0 remains: no repeated whole-application extraction, deferred MediaCue dependency checks and first-use VerseCue loading.

### Compatibility and earlier installations

Version 0.6.0 uses the existing `churchkit-win-x64-e45.7.0-b1` runtime, bootstrap API 1 and data schema 1. An installation without **Settings → Updates**, including an unmodified 0.3.0 folder, cannot import this update directly. Historical installation and migration steps belong to their respective release notes; there is no new 0.6.0 full Windows folder or bridge package.

The application name, saved-session format and data locations are retained. Existing elections and settings load automatically; the audience page starts blank until you deliberately show a screen. Run one version of ChurchKit at a time.

The application-payload signature is separate from Windows Authenticode. It does not change the certificate status of the installed Windows executable. Native Windows launch/restart, your physical ProPresenter, microphone and printer still need verification on your PC. See `VALIDATION.md` for checks performed here.

The update reuses the installed Electron runtime, yt-dlp, FFmpeg, FFprobe and Deno. End users do not need to install Node.js or Python for the update. Internet access is needed for GitHub update checks, YouTube downloads, Chrome online speech and the first Parakeet model download. Local Bible searching, saved elections and manually imported update files work offline.

## Publishing future updates

The repository includes a Windows GitHub Actions release workflow. After the one-time signing-secret setup, publishing a matching version tag or running that workflow builds and publishes the release assets. Installed ChurchKit copies discover the new stable release from Settings. Read **[UPDATE-GUIDE.md](UPDATE-GUIDE.md)** for the exact setup, release and recovery procedure. No GitHub token is stored in the desktop application.

## VerseCue

Open **VerseCue** for Bible search, reference recognition, transcript history, local Bible imports, microphone selection, and speech-model tools.

- English KJV is built in with its conversion licence/credit notice. Romanian and other translations are user-installed; removing the retired Romanian default does not delete your imported editions. See [Bible installation](docs/BIBLES.md).
- Manual Bible search is ready without a speech-model download.
- Local transcription uses the original on-device Parakeet engine. Select and download a model inside VerseCue: the small English model is approximately 136 MB, the multilingual CPU model approximately 670 MB, and the GPU model approximately 1.26 GB, plus a runtime download. These sizes come from the supplied model catalog; performance depends on your hardware.
- **Chrome online speech** uses Google Chrome 135 or later installed on the same PC and needs internet access. Select Chrome in VerseCue, press Record, then allow the microphone in the helper window. Choose the microphone in that helper; Chrome and ChurchKit have separate microphone settings. After it shows Listening, minimise it and control Record/Stop from VerseCue. Audio is processed by Google's online speech service. No local model download or Google API key is needed for this option.
- Chrome opens only on demand and uses a dedicated ChurchKit profile. Normal startup does not launch Chrome or scan its version. Choose a Chrome language/dialect or a valid custom BCP 47 locale. The existing English/Romanian Auto option remains available; adding a speech language does not install a Bible or add languages to a Parakeet model. A missing/old Chrome installation, denied permission or a network/service failure produces a visible error; Parakeet remains available offline after its model is downloaded.
- New profiles start with automatic scripture projection **off**. Turn it on deliberately in VerseCue after testing its matching and projection settings.
- **Show** and **Auto-show** both use the saved ChurchKit Scripture layout on the audience web page. No scripture Message or ProPresenter network connection is required. If upgrading from Message output, clear any old scripture Message in ProPresenter if it is still visible; ChurchKit attempts to clear the configured legacy scripture Message once on first display. VerseCue retains scripture-specific accuracy and translation display settings.
- Use VerseCue's export tools to back up transcripts, imported Bibles and other data. These are stored in the application's local browser profile.

## VoteCue

### Set up and count

1. Open **VoteCue**. Select **Election** or **Motion**.
2. For an election, type a **Candidate name**, optionally add a role, then click **Add candidate** or press **Enter**. The candidate appears immediately and the name field is ready for the next entry. You can add candidates before entering attendance.
3. Enter a session title, the number of members present and the passing threshold. These settings save when you leave the field. They are also committed before showing counting and closing the application.
4. Use each candidate's **+1 / −1** controls or enter an exact vote count. Motions use **For / Against / Abstain**. **Order** and **Layout** let you choose how to view the tally.
5. The **Saved** indicator confirms successful persistence. If a save fails, a banner keeps the issue visible and offers **Retry save**, **Download current copy** and **Reload saved session**. Keep a backup before replacing unsaved work.
6. Use the top **Backup** button to keep an independent JSON copy. Expand **Print & backup** for older AGM/ChurchKit session import, ballots, scrutineer sheets, results reports and new-session controls. Expand **Ballot & branding** for logos, letterhead and voting instructions.

The election rule matches the original controller: a candidate reaches the configured threshold when their votes are at least **ceil(members present × percentage / 100)**. Decimal percentages are calculated exactly before rounding to avoid a floating-point extra-vote error. The denominator is **members present**, not votes cast. A threshold marker does not resolve ties, limited seats, preferential voting, nominations, eligibility, quorum or your constitution's other rules. Those are not implemented in this preview.

Each candidate may receive up to the number of members present. Multiple candidates can receive votes from the same member, so the sum across candidates can exceed attendance. The application rejects publication if any candidate's votes plus whole no-vote papers exceed attendance, or if the total motion votes exceed attendance. Whole no-vote papers are retained and shown in the published election footer.

New changes append timestamped activity entries. The activity history is a local administrative record, not a tamper-proof or independently certified ballot ledger. Editing setup and switching vote type preserve existing candidate and motion tallies and history. Resetting counts, removing a candidate with recorded votes, importing a session and starting a new session use an in-app confirmation.

### Show or hide live counting

The **Audience screen** panel previews the actual screen being displayed. Use its single switch:

- **Show counting** validates and saves the current session, then shows live results. Each subsequent saved count updates the bars and totals automatically. Rapid clicks retain the latest complete tally; the display animates from its current value to the new value.
- **Hide counting** shows the editable waiting screen. Candidate names, votes, attendance, threshold totals and audit history are excluded from that public snapshot. Counting can continue privately.
- An impossible tally is kept in the private session for correction and automatically hides live counting. Correct it, then deliberately show counting again.
- Opening a scripture screen stops live election output. Subsequent private election edits do not overwrite scripture.
- Restarting ChurchKit restores the private session and layout draft, but starts its audience page blank. It does not automatically clear or replay a Message already visible in ProPresenter.

Use **Edit screen** in the audience panel to design the vote-count screen. Open **Layouts** in the sidebar to switch between vote-count, waiting and scripture designs.

**Open audience screen** creates a separate audience window. Move it to your display and press **F11** for fullscreen; **Esc** leaves fullscreen. The audience page is also available at `http://127.0.0.1:47821/output` while ChurchKit is open.

**Low-power ProPresenter web output:** The regular `/output` address is now optimised for embedding multiple web fills on the same PC. It uses event-driven updates, avoids animated counts, limits rapid vote bursts to approximately 10 updates per second (while always keeping the latest total), and skips unnecessary layout work. Screen changes remain immediate, and results still rotate through pages every 10 seconds. Nothing needs changing in your existing ProPresenter web fill URLs.

- `http://127.0.0.1:47821/output` — recommended low-power live output (default).
- `http://127.0.0.1:47821/output?lite=1` — explicit low-power mode.
- `http://127.0.0.1:47821/output?page=1` — pin ProPresenter to results page one (candidates 1–14).
- `http://127.0.0.1:47821/output?page=2` — independently show results page two (candidates 15–28). Both pages update live without rotating; higher page numbers also work. If the election has fewer pages, the last available page is displayed.
- `http://127.0.0.1:47821/output?animate=1` — smooth vote/count transitions (higher resource use).
- `http://127.0.0.1:47821/output?lite=0` — same full-motion mode for compatibility.

Transparent layouts, Kumbh Sans text, all custom screen objects and the public live-count/privacy controls are preserved. PNG export is not throttled. Two separate ProPresenter website fills still mean two browser engines; this optimisation reduces ChurchKit's redraw work but cannot remove ProPresenter's own rendering cost. If the two screens should be identical, ProPresenter's **Mirrored Screen** feature can send one rendered Screen to multiple outputs instead of using two independent live pages.

Expand **More output options** and use **Export PNG slides** to capture the displayed design at 1920 × 1080 in the desktop app. Each result-bar object can use up to 14 candidates per page; the default layout shows two columns of seven. The audience screen advances through larger lists every 10 seconds without restarting pagination on each vote. The exporter captures every page from one snapshot. Import the PNGs into ProPresenter for a static presentation.

### Design the screens

1. Open **Layouts**, then choose the vote-count, waiting or scripture screen.
2. Select an object on the canvas or in the object list. Drag to move it and drag a corner to resize it. Use the position and size fields for precise placement.
3. Add a text box, image, rectangle, live text field or vote bars. Image files are embedded PNG, JPEG or WebP, up to 3 MB each; the complete layout library is limited to 12 MB.
4. Use the inspector to set fonts, size, weight, text alignment and colours. Bars have separate name, total, secondary text, normal-bar, threshold-reached and track colours, plus one/two-column arrangement and candidates per page.
5. Duplicate objects, change their layer order or delete them. Undo and redo include canvas moves. When the canvas has focus, arrow keys move the selection by one pixel; hold Shift for ten pixels.
6. **Save layout** applies your design to the audience. Until then, the canvas is a private preview. Unsaved drafts are retained separately across close/restart and updates; saving a draft does not make it live. Import/export JSON keeps an independent copy of all three designs.

Text can be static or linked to live data such as the session title, candidate results, scripture reference and verse. Linked fields change with the selected content. Choose ordinary text when you want your own unchanging wording. The editor changes ChurchKit's audience-page designs; it does not edit ProPresenter's native themes or presentations. Ballot printing keeps its separate **Ballot & branding** settings.

In **VerseCue**, use **Show on audience screen** on a verse card to display that passage with the saved scripture layout. **Hide scripture** clears only scripture, leaving an election screen alone. These explicit audience controls work independently of the existing ProPresenter Message controls and do not enable automatic scripture projection.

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

ProPresenter documents a **Web page** fill for a slide object. On the **same PC** as ChurchKit, enter `http://127.0.0.1:47821/output` for that fill. The page receives accepted display changes over a local event stream, with a polling fallback. Images and unchanged layout data are reused between count updates. The edited fonts, images and animated bars are rendered by this page; ProPresenter Message tokens carry text and do not reproduce this design.

Rehearse this in your installed ProPresenter version: embedded web rendering and refresh behavior have not been tested against your actual installation. Native Message output and PNG export remain alternative presentation paths. The Web page address is loopback-only; a ProPresenter computer elsewhere on the LAN can use the Message API connection but cannot load this loopback page from your ChurchKit computer. No native NDI sender is bundled in this version.

## MediaCue

1. Paste a single YouTube video URL or select **Batch download** and paste up to 20 video links, one per line.
2. Confirm that YouTube authorises the download or that you have its prior written permission, and that you have any required rights-holder permission to download and use every item. Editing the links or switching modes clears the confirmation.
3. For a single video, **Check link** previews the title, channel and duration. Choose **MP4 video** and a resolution cap (720p, 1080p or 2160p), or **MP3 audio**. The same settings apply to the whole batch.
4. Select **Download** or **Download batch**. MediaCue checks the list before queuing anything and skips repeated videos within the batch. Correct any flagged lines and submit again. The queue accepts up to 20 active jobs in total. A failed or cancelled item does not stop the others. **Retry** returns that item to the form for a fresh confirmation.
5. **Show file** reveals a completed download. Drag it from Windows Explorer into the ProPresenter media bin or playlist.

Downloads run one at a time with a queue, progress, cancellation and recovery of interrupted jobs. The MP4 route prefers H.264/AAC when available and uses FFmpeg for merging/conversion; the source determines available quality. MP3 extraction uses 192 kbps. No trimming or normalization editor is included yet.

This preview supports individual public YouTube videos. Playlists, live streams, cookie import, sign-in and access-restriction bypass are not included. A source can still be unavailable or change its download behavior. Failures remain visible in the queue and never appear as completed files.

The existing media-tool versions and checksums are recorded in `tools/manifest.json`. Licenses and upstream notices are in `tools/licenses`. Version 0.6.0 ships no media executables and continues using the installed copies. The recorded Windows binaries were checked against upstream hashes and verified as x64 PE binaries; they were not executed during Linux-side development. The actual Windows media workflow still needs a rehearsal download on your machine.

## Where things are saved

| Data | Windows location |
| --- | --- |
| Settings, election session, saved layouts, private layout draft and media queue | `%APPDATA%\ChurchKit` |
| Downloaded media | Your Windows Videos folder, inside `ChurchKit` |
| Verified application updates and recovery journal | `%LOCALAPPDATA%\ChurchKit\Updates\churchkit-win-x64-e45.7.0-b1` |
| VerseCue models, Bible imports and transcript history | ChurchKit's local Electron browser profile |
| Exported JSON, PNG and printed PDFs | The location you choose |

**Settings → Files on this computer** displays the actual paths and has folder buttons. Deleting the program does not automatically delete your sessions or media. The application binds its local server only to `127.0.0.1:47821`; keep that port available. Private API changes require the app session, matching origin and client header. Candidate data is included in the public output API only when results are deliberately shown. Audit records and unsaved design drafts are never included there.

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
npm run build:update -- --notes release-notes/0.6.0.md
```

`fetch-windows-tools.cjs` is available for local media development. It downloads the manifest's exact official upstream releases, verifies the archive SHA-256, extracts only the listed executables and verifies each extracted file. Build commands run the source syntax gate, package the application, create the fixed bootstrap and signed base, then validate both archives and their compatibility. The Windows build directory `dist/win-unpacked` is a staging directory; the 0.6.0 release does not upload it as a Windows ZIP or installer. The private signing key must match `updater/trust.json`; keep it outside the repository. You can repeat the packaged check with `npm run check:package`. A developer can build an installer with `npm run build:win:installer`, but distributing a full build that includes the tools remains subject to the complete matching source requirements in [CORRESPONDING-SOURCE.md](CORRESPONDING-SOURCE.md).

For browser-only development, `npm run start:web` starts the same local server, without native window/print/PNG/folder operations or application update installation. Production dependencies are implemented using Node built-ins; Electron and electron-builder are development/build dependencies. VoteCue is implemented in `public/votecue.js` and `public/votecue.css` and runs directly inside the main page. The supplied VerseCue remains a substantial standalone HTML module in `public/modules` and is integrated through a small adapter so its existing engine stays intact. Its readability stylesheet is kept in a separate file to avoid changing embedded engine code.

### Validation included

Automated tests cover ProPresenter request contracts, exact election thresholds, hidden-count privacy, live saving/output, layout and draft validation/persistence, streamed events, optimistic conflicts, restart behavior, legacy session import, print escaping, archive syntax, media processing and signed updates. ProPresenter and media process tests use controlled local mocks, not claims of physical integration. See `VALIDATION.md` for the executed checks and their limits.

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
