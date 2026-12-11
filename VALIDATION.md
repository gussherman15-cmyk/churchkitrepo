# ChurchKit 0.6.0 change validation

Date: 11 December 2026. Status: changes prepared; no 0.6.0 binary release published.

- **185 Node tests passed** with zero failures, skips or cancellations in the development environment. New cases cover installed-Bible validation/migration/index rollback, Unicode aliases/text search, additional Chrome locale propagation, permission enforcement and update-source migration. Follow-up regressions verify that importing an abbreviation such as German `Pr` cannot change an English Proverbs reference, and that ambiguous imported names resolve within the selected language.
- **8 source-archive regression tests passed** (`python scripts/test-source-release.py`), including exact-commit inventories, exclusion of secrets/binaries/history, altered/missing source rejection, component identity and build material checks.
- **24 release publication/source-binding tests passed** (`python test/test_release_publishing.py`). They cover public destinations, distinct source/release commits, actual signed-ASAR source matching, full ZIP tool inventories, matching source hashes, immutable tags, no-clobber retries and concurrent publication detection. Newly uploaded assets are downloaded and hashed when GitHub omits a digest; a corrupted upload remains a draft.
- **12 real-browser smoke checks passed** in an isolated profile, with zero console/page errors, microphone requests or external network requests. The UI checks cover English-only defaults; Spanish import, preview, activation, aliases, phrase search, export, reload and removal; preservation of an existing Romanian import; and exact preset/custom Chrome locale persistence without a matching Bible.
- Source syntax check passed: **34 JavaScript files, 4 inline scripts and 3 embedded workers**. `git diff --check` passed.
- The 14-candidate display follow-up passed **37 targeted Node tests** across screen layouts, the server and VoteCue, plus the source syntax check. The default page holds 14 candidates; a fifteenth starts another page.
- **Five focused browser checks passed** for the larger display: seven candidates per column at 1920 × 1080 and 1280 × 720 with contained names, counts, roles and tracks; candidate 14's live vote/bar update; PNG export-helper pagination of 15 candidates into 14 + 1; and editor limits, saved-size preservation, saving and reloading 14. No page or console errors occurred. These used isolated temporary data and the real application files in Chromium.

`.github/workflows/validate.yml` runs the syntax check, application/updater tests and both Python suites on Windows for pull requests and main-branch changes. It uses no production signing key or publishing credential and performs no release publication. The Windows suite has one deliberate skip for a filesystem-link check; a successful run is separate evidence from native GUI, microphone or ProPresenter testing.

Source preparation correctly reports missing complete source bundles for the existing Gyan FFmpeg/FFprobe and yt-dlp binaries. Publication requires those materials and verifies the source archive against actual signed app files and packaged tool identities. This status is not a finding that the missing corresponding-source materials have been obtained.

The evidence below records the earlier 0.5.0 release checks and remains useful for the unchanged Windows runtime.

---

# ChurchKit 0.5.0 release validation

Date: 11 December 2026. Target: Windows x64. Delivery: full application folder ZIP, one-time 0.3.0 migration ZIP and signed small application update.

## Application checks

The development run passed **160 Node tests**, with zero failures or skips. The source suite covers the existing election, ProPresenter, media, archive, bootstrap, GitHub and update regressions. New tests cover validated screen objects, local layout persistence, private draft restoration, live counting, hidden-count privacy, scripture output, streamed events, image/layout reuse and the Chrome speech lifecycle. The release workflow repeats the Node and package gates on Windows.

### Screen model and server

- Three fresh, validated default layouts load identically in Node and the browser.
- Finite geometry, object IDs, permitted bindings, colour/font/image formats, object counts and encoded library sizes are checked before a layout is saved.
- Images are embedded PNG/JPEG/WebP. External URLs, SVG and executable content cannot become image objects. Text is rendered literally.
- Saved layouts and private drafts each use optimistic revisions, including draft deletion. Invalid/stale designs do not replace saved work. Close/update verifies the draft is still retained before reporting success. Private drafts remain separate from the audience and restore after restarting.
- Showing counting requires a saved, valid session. Accepted count changes then update output automatically. Hiding removes candidate names, counts, attendance and audit information from the public snapshot.
- Impossible live tallies are saved privately, switch to the waiting screen, and require deliberately showing counting again after correction.
- Switching to scripture stops live election output. Clearing scripture cannot accidentally clear an election screen.
- The public event stream contains only display data. Unchanged embedded layout data is omitted after the initial frame. Reconnecting sends a full frame; unchanged polling responses use HTTP304.
- Layout and election mutations follow the existing cookie/origin/client-header checks and update freeze. Large layout libraries are absent from startup bootstrap data.

### Chrome speech

- Twelve launcher tests cover standard Windows Chrome detection, native executable metadata/version checks, shell-safe arguments, dedicated profile creation, idempotent launch, owned-window focus, settings persistence, process exit/forwarding, and retryable owned-process shutdown. Windows subprocesses and filesystem paths are injected in these tests.
- Ten helper tests cover normal permission prompting, capture only after an operator start, duplicate starts, final/interim fallback delivery, pending microphone cancellation, fatal errors, immediate track release, stream loss, retired sessions, retries and shutdown. Recognition and microphone events are simulated.
- Eight real HTTP bridge tests cover separate operator/helper authentication, ordered replay and duplicate prevention, bounded/validated events, private transcripts, final delivery before end, shutdown, orphaned connections, stale-session reconnects, failed process-close update guards and a stop during delayed launch.
- Seven VerseCue adapter tests cover replay/deduplication, final delivery before Stop completes, fatal/gap handling, language switching, failed launches, late-launch cancellation and the existing in-browser/Parakeet paths.
- A real Chromium helper page connected to the actual authenticated server passed three groups of simulated speech/microphone checks: initial permission and final ordering; chosen microphone and Romanian speech; and denied permission without retry. It reported no page errors or horizontal overflow at 560 px and 360 px, with controls at least 46 px high.
- Four real VerseCue browser groups passed with a controlled helper: saved Chrome selection restores without activating/downloading Parakeet; the Record/Stop buttons receive and persist final speech over authenticated events; recording blocks updates; and close drains final text into IndexedDB, propagates a forced save failure, and restores transcript/provider state on reload. No JavaScript or console errors occurred. The Electron side never acquired the Chrome microphone.
- The server blocks updates throughout recording and stopping, and retains the guard if the owned Chrome process cannot close. Helper final events remain deliverable while the application closes.
- Real Google Chrome, Google's online recognition service and a physical Windows microphone are not available in this development environment. Automated microphone/recognition simulation does not establish live service accuracy or availability on the target PC.

### Browser integration

Three Chromium/server suites exercised the actual application files:

| Suite | Passed checks | Scope |
| --- | ---: | --- |
| Visual layout editor | 19 groups | Text, fonts, colours, geometry, dragging, eight resize handles, single-action undo/redo, keyboard focus, layer ordering, image upload, validation, private drafts, explicit saving, import/export, reset/discard, conflicting editor windows, retained-draft checks and undo-to-clean recovery |
| Combined shell and live counting | 9 groups | Single switch, durable saves, ten rapid increments, stable focused controls/rows, invalid-count hiding, hidden saves/reload, lazy startup, close/update draft persistence and bilingual scripture output |
| Audience renderer | 8 groups | Keyed animated counts/reordering, live event delivery, stable pagination, deterministic export, reduced motion, scripture fit, hidden/blank privacy, preview messaging, generic objects and polling fallback |

The suites reported no page or console errors. The editor was checked at1366×768,1440×900 and1024×768 with no horizontal overflow. At1366×768, the full canvas fits above the status bar and the inspector scrolls independently. The live-counting shell was checked at1366×768.

The live test added ten votes to a candidate starting at10 and verified exactly20 in both the saved session and audience. The focused control and audience row retained their DOM identity. Bar lengths use attendance as the denominator, including a leader's67→68 update changing its bar from67% to68%.

The output test verified that working event streaming made no repeated output GET requests, and that a delayed polling response could not overwrite a newer event. Custom five-candidate pagination exported exactly the requested page, with pixel-identical repeated renders and animations disabled. Reduced-motion output displayed final values immediately. Unsaved designs survived both the close and update preparation hooks without appearing publicly.

Screenshots of sample layouts are in [docs/SCREEN-EDITOR.md](docs/SCREEN-EDITOR.md). These checks ran in headless Chromium with the real local server, not a native Windows desktop session.

## Release artifact gates

`npm run build:win` checks source syntax, creates the Windows runtime folder, wraps the application in the fixed bootstrap, signs its base payload and checks both ASAR archives. `npm run build:update` produces and verifies the small signed update. `scripts/package-release.py` builds and hashes the release assets, verifies uploaded files, and publishes only a complete draft at its original source tag.

The same runtime generation, bootstrap API and data schema are retained. Existing election/settings files remain compatible; saved layouts and drafts use new separate JSON files. New editor code and image assets are loaded only when the editor or an active audience screen needs them. Normal startup still avoids the large VerseCue module, media-tool probes and editor assets.

The update verifier continues to check Ed25519 signatures, payload hashes, archive bounds, trusted publisher, compatibility and increasing versions/sequences before activation. Installation waits for durable application saves; an unsuccessful startup can recover to the preceding verified application. Private signing-key material is excluded from source and release assets.

## Platform limits

Native Windows GUI launch/restart, physical ProPresenter output, microphone inference, printer output and a live Windows media download were not executed in this development environment. The GitHub release workflow builds and runs the automated gates on Windows. Browser integration and deterministic render/export checks do not claim an on-site ProPresenter test.

The Windows executable has no Authenticode certificate. Application updates use the existing pinned ChurchKit publisher signature. The optional NSIS installer is not the distributed installation path; the Windows ZIP contains the ready-to-run folder.

## Re-run

```powershell
npm ci
npm test
npm run check
$env:CHURCHKIT_UPDATE_SIGNING_KEY = 'C:\private\ChurchKit-Release-Signing-Key.pem'
npm run build:win
npm run check:package
npm run build:update -- --notes release-notes/0.5.0.md
python scripts/package-release.py package --tag v0.5.0 --notes release-notes/0.5.0.md
```

Keep the signing key outside the repository. Only its matching public key is shipped.
