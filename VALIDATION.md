# ChurchKit 0.4.1 release validation

Date: 11 December 2026. Target: Windows x64. Delivery: full application folder ZIP, one-time 0.3.0 migration ZIP and signed small-update container.

## Executed automated checks

The initial **0.4.0 development suite passed 104 Node tests**, with zero failures or skips. These include the existing election, ProPresenter, media and package regressions, plus the update verifier, bootstrap, GitHub transport, desktop controller and HTTP save fence.

The **0.4.1 source passed 108 Node tests**, with zero failures or skips in the development environment. Eleven focused offline publisher checks also passed, covering draft lookup, pagination, upload verification, published-release immutability and exact-tag protection. The release workflow repeats the Node tests and signed packaging checks on Windows.

The subsequent [Windows CI run 48711994462](https://github.com/gussherman15-cmyk/churchkitrepo/actions/runs/48711994462), for commit `e43b620ad581672e00cfdf7e248f07fdd45dffdc`, passed its expanded test gate with no failures and one platform-specific symlink skip, then completed signed packaging and asset upload. Final draft publication failed afterward; 0.4.1 fixes that publishing step while keeping the application runtime behavior unchanged. The release workflow reruns the test and packaging gates for each release; the earlier run is not evidence of a completed 0.4.1 publication.

| Area | Evidence |
| --- | --- |
| Signed update verification | Generated Ed25519 fixtures; exact signed manifest; unknown/wrong key, altered signature, changed hashes, truncation, trailing bytes, decompression limits and incompatible runtime/schema rejected |
| Archive safety | Unsafe paths, links, unpacked entries, out-of-range files, wrong application name/version/entry point rejected |
| Recovery state | Separate stage, pending restart, attempting boot and healthy states; startup failure recovery; deliberate rollback; sequence high-water retained; pending restart cancellation |
| Bootstrap | Single-instance lock before journal access; fixed entry point; selected payload version; caught load failure recorded before exit |
| Build helpers | Real ASAR wrapping and signed-package round trip; incorrect signing key rejected before build mutation; tampered bundled payload rejected; three-level archive paths checked by both syntax gates; archive writes awaited before inspection |
| GitHub | Repository/asset matching, HTTPS/CDN redirects, bounded response size, exact download length, draft/prerelease handling, missing releases and rate limits |
| Desktop update flow | Actual verifier and journal behind chooser/download; saved work awaited before freeze/activation; failed saving or active work prevents update; restart failure cancels pending state and releases interaction |
| Automatic checks | Begin after UI health acknowledgment, at least 30 seconds later; persisted six-hour throttle; never automatically download or install |
| IPC | All nine update handlers validate the main renderer and frame before dispatch |
| Server fence | Incomplete request bodies, pending publication/inspection and active media jobs block restart; frozen mutations receive 503; reads remain available; cancellation restores saving |
| Existing application | Candidate add/save/import, exact thresholds, publication privacy, ProPresenter contracts, media queue and safe output paths remain covered |

Source syntax validation covers standalone scripts, executable inline scripts, embedded workers and locally referenced assets. The package build validates both `app.asar` (fixed bootstrap) and `churchkit-base.asar` (signed application), with compatibility metadata and public trust files checked together.

## Browser checks

The Settings update interface was exercised with the actual server and VerseCue module, using a mocked native desktop bridge. Six flow groups passed with no page errors or unexpected console errors. They covered configuration, release check/download/review, chooser cancellation, discard, recovery, text-only release notes, actual recording protection, election save failure, explicit IndexedDB transcript persistence and releasing the UI fence after activation failure.

The update interface was visually inspected at 1366×768 and 900px wide: controls remained reachable and readable, with no horizontal overflow. A separate packaged-payload harness checks candidate creation by mouse and Enter, validation, save/reload, fixed publication, clear, original AGM imports and the deferred media/VerseCue startup paths.

## Release artifact gates

`npm run build:win` runs source checks, creates the runtime folder, wraps the application in the fixed bootstrap, signs its bundled payload and runs the package gate. `scripts/package-release.py` is responsible for the release ZIPs and metadata. The delivery process then checks:

- The exact packaged payload served in browser QA.
- Every full-ZIP runtime file against the built application folder.
- The signed small-update file against the expected version and payload.
- Only three application resources in the 0.3.0 migration, with the original 0.3.0 executable and runtime unchanged.
- Private-key exclusion from source, application and release artifacts.

The migration checker uses the exact previously delivered 0.3.0 executable/archive hashes, copies the proposed resources into an isolated fixture, and verifies that the fixed bootstrap selects the signed baseline. This is a filesystem/bootstrap proof, not execution of the Windows binary.

## Startup preservation

The 0.3.0 folder-based launcher is retained: normal launches do not unpack the entire runtime and media tools. Automatic update checks run after startup, and the bootstrap performs local signature/hash checks only. No media tool is started for an ordinary Overview/VoteCue startup. MediaCue and VerseCue still load their costly work when first opened.

The historical 0.3.0 report, including the 726 MB repeated-extraction finding and 21-to-8 local-request comparison, is retained in `validation/0.3.0.md`. Those are previous-release diagnostic measurements, not new Windows launch benchmarks.

## Scope of signing and recovery

The signing key verifies application update payloads using a pinned public key. The Windows executable has no Authenticode certificate. Embedded Electron ASAR-integrity enforcement was already disabled in the delivered 0.3.0 runtime; no fuse is disabled or changed by the migration. The fixed bootstrap independently verifies the bundled and selected application payloads.

Routine updates are accepted only for the same runtime generation, bootstrap API and data schema. Full runtime/tool/trust changes need an explicit full upgrade. Application rollback preserves data and is not a substitute for independent election/transcript backups.

## Not executed in this environment

**Native Windows launch, installation and restart were not executed here.** The environment cannot run the Windows desktop process. The earlier standard installer tooling also encountered a host socket restriction. The optional NSIS command now packages the already wrapped folder with `--prepackaged`; it is intended for a native Windows developer machine and is not the delivered ZIP flow.

Real microphone inference, printer output, live Windows YouTube downloads and physical ProPresenter output remain acceptance checks on the church computer. ProPresenter/media unit tests use controlled mocks. No automatic-check test claims a release was published to GitHub.

## Re-run

```powershell
npm ci
npm test
npm run check
$env:CHURCHKIT_UPDATE_SIGNING_KEY = 'C:\private\ChurchKit-Release-Signing-Key.pem'
npm run build:win
npm run check:package
npm run build:update -- --notes release-notes/0.4.1.md
python scripts/package-release.py package --tag v0.4.1 --notes release-notes/0.4.1.md
```

Keep the signing key outside the repository. Only the matching public key is shipped in the application.
