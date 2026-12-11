# ChurchKit updates

Release source: **https://github.com/gussherman15-cmyk/churchkitrepo**  
Latest published release: **0.5.0**, Windows x64
Prepared source changes: **0.6.0**; see [release notes](release-notes/0.6.0.md) and [validation](VALIDATION.md).

First updater-enabled release: **0.4.0**, Windows x64

## Install this update once

If you already use the supplied **0.3.0 Windows folder**, use `ChurchKit-0.5.0-Upgrade-from-0.3.0.zip`. Close ChurchKit, extract the upgrade, make a backup copy of the existing `resources/app.asar`, and copy the upgrade's three `resources` files into the existing application's `resources` folder. Reopen the same `ChurchKit.exe`. The included `UPGRADE-INSTRUCTIONS.txt` gives the complete steps and the way to undo this initial migration.

For a new computer or an older 0.1.0/0.2.0 portable version, extract the full `ChurchKit-0.5.0-Windows.zip` and open its executable. Keep all supplied files together.

If **0.4.0 or 0.4.1** is already installed, use **Settings → Updates** to download and install **0.5.0**. The updater is already present, so the manual three-file migration is unnecessary.

Your election/settings folder, VerseCue browser profile and downloaded media are retained. The runtime and media tools are reused by routine updates. No end-user Node.js or Python installation is needed.

## Take future updates inside ChurchKit

1. Open **Settings → Updates**. The repository is already set to `gussherman15-cmyk/churchkitrepo`.
2. Click **Check for updates**, or leave **Check automatically** enabled.
3. Click **Download update** when a new version is available. Read its version and release notes.
4. Click **Install and restart** when the service or meeting has finished.

Automatic checks start no sooner than 30 seconds after the interface is ready. Scheduled checks are spaced by six hours and the last check is remembered between launches. A manual check can be requested at any time. ChurchKit does not download or install a release merely because it finds one, and it never chooses a restart time for you.

The app checks only the latest published stable GitHub release. Draft and prerelease entries do not become automatic updates. An unavailable network, missing release or rate limit is reported without preventing the app from opening.

The download is verified before it becomes installable. The install step waits for election and transcript persistence; actual recording, queued/running downloads and active application writes stop the restart with an explanation. Finish those operations and try again. Published audience output is not automatically replayed after restart.

### An offline computer

On another computer, download the `.churchkit-update` asset from the same release. Copy it using a USB drive, then use **Settings → Updates → Choose update file**. The same verification, review, save and restart flow applies. Do not rename a ZIP to `.churchkit-update`; they are different formats.

## Private development repository

Use a separate public releases repository for the current desktop transport. The release workflow accepts `CHURCHKIT_RELEASE_REPOSITORY` and a publishing credential held only in Actions. A signed transition update can migrate the old official source. Follow [docs/PRIVATE-UPDATES.md](docs/PRIVATE-UPDATES.md) before changing repository visibility.

## Set up GitHub publishing once

This part is for the repository owner or maintainer, not each church computer.

### 1. Put the source in the repository

The source tree includes `.github/workflows/release.yml`, the exact package lock, build scripts, tests, media manifests/licenses and release notes. Commit those files to the repository's `main` branch. Do not commit `node_modules`, `dist`, tool executables, user data or a private signing key. The supplied `.gitignore` excludes normal generated files and PEM/key files.

### 2. Add the private release-signing secret

The supplied private backup is named **ChurchKit-Release-Signing-Key.pem**. Open the repository's **Settings → Secrets and variables → Actions → New repository secret**.

- Name: `CHURCHKIT_UPDATE_SIGNING_KEY`
- Secret: the complete contents of that PEM file, including its BEGIN/END lines.

Save it as a repository Actions secret. Keep a separate private backup of the PEM file. Never attach it to a public release, commit it, paste it into an issue or put it in the application. GitHub stores the secret for the release workflow; the app contains only the corresponding public verification key.

The included public key has ID `churchkit-2026-01`. Its SHA-256 fingerprint over the public PEM is:

```text
e548774d4cbf2219a3f58ddf1d09a349db35d57faf39767a9da4514fc8c733a4
```

This is application-payload signing. It is separate from a Windows Authenticode code-signing certificate, and does not remove a Windows publisher warning for the executable.

### 3. Publish the first release

Open **Actions → Release ChurchKit → Run workflow** and choose `main`. The workflow reads the version from `package.json`, runs the checks on a Windows runner, builds and signs the application, and produces the release files. It creates the matching version tag if one does not exist. If a tag already exists, it must identify the same source commit; the workflow never moves an existing tag.

The release is prepared as a draft. Files are uploaded and verified before it is published. Missing/wrong signing keys, failing tests, packaging errors or a mismatched tag stop publication. A retry can finish an unpublished draft; it must not replace files in an already published release.

Once **v0.5.0** is published, an installed **0.4.0 or 0.4.1** app should discover **0.5.0** as available. An installed **0.5.0** app should report that it is current. Existing version tags stay attached to their original source commits.

## Publish the next routine update

For example, to publish the next patch, **0.5.1**:

1. Make the code changes. Update `package.json` and `package-lock.json` to `0.5.1` (`npm version 0.5.1 --no-git-tag-version` does both).
2. Increase `package.json` → `churchkitUpdate.releaseSequence` from `5000` to `5001` or another strictly greater number. Every published release needs a greater sequence and a greater version.
3. Add `release-notes/0.5.1.md` describing the user-visible changes. Keep saved data compatible with the preceding release.
4. Commit and push to `main`, then run **Release ChurchKit** from the Actions page. Alternatively, push the matching `v0.5.1` tag; that triggers the same workflow.
5. After the workflow publishes successfully, open ChurchKit and click **Check for updates**. Download, review and install it on a rehearsal computer before a service.

The ordinary user downloads only the small application asset. The full Windows ZIP remains available for a new installation or runtime upgrade. The package size may grow as the application gains features; the runtime is kept separate so routine downloads do not include it.

## Release assets

| File | Purpose |
| --- | --- |
| `ChurchKit-VERSION.churchkit-update` | Small signed application update for an updater-enabled installation |
| `ChurchKit-VERSION-Windows.zip` | Complete Windows application folder for a new computer |
| `ChurchKit-VERSION-Upgrade-from-0.3.0.zip` | One-time installation of the updater into the supplied 0.3.0 runtime |
| `ChurchKit-VERSION-Source.zip` | Exact application source snapshot, GPL grant and build instructions |
| `source-release.json` and `SOURCE-AVAILABILITY.md` | Source inventory and links to the matching component sources |
| Component source ZIPs | Corresponding source/build material for bundled GPL executables |
| Checksums and release metadata | Verification and release troubleshooting |

Keep the exact `.churchkit-update` naming convention. The client requires a single uploaded `ChurchKit-VERSION.churchkit-update` asset on a published stable `vVERSION` release. A GitHub download is only the transport: its contents still need the pinned publisher signature and compatible manifest.

## Recovery

An update is accepted only after the selected payload starts the server and the renderer restores its saved election session. If it crashes or closes before confirming startup, reopen ChurchKit; the previous verified application is selected. A load error reports the failure and asks you to reopen it.

After a successful update, **Settings → Updates → Backup and recovery → Restore previous version and restart** restores the preceding working application. It saves current work first and preserves user data. The release sequence already accepted is retained, so ordinary update import cannot silently reinstall a rejected older release. After deliberate rollback, publish a higher-version corrected release to resume forward updates.

Updates cannot repair a deleted runtime, a damaged fixed bootstrap, missing media tools or an incompatible saved-data change. Restore the full application folder for those cases. Keep election JSON and transcript exports as independent backups; application rollback is not a data-backup system.

## What requires a full upgrade

This first runtime generation is `churchkit-win-x64-e45.7.0-b1`, with bootstrap API 1 and data schema 1. Small releases must use those same values and work with the installed Electron/media binaries. When changing Electron, the updater bootstrap, trusted signing keys, bundled tools or an incompatible data schema, prepare a new full-runtime release and an explicit migration plan. Do not label an incompatible release as compatible just to pass the checks.

The updater cache and journal are under `%LOCALAPPDATA%\ChurchKit\Updates\churchkit-win-x64-e45.7.0-b1`. Settings, elections and media queue records remain under `%APPDATA%\ChurchKit`. The updater never extracts an arbitrary ZIP or overwrites the running application's ASAR file.

## Corresponding-source preparation

The publisher now requires source assets as well as binaries. Obtain and review the exact component source bundles, then pin each filename, byte count and SHA-256 in `tools/source-manifest.json`. See [CORRESPONDING-SOURCE.md](CORRESPONDING-SOURCE.md) for the required inventory. The current Gyan and yt-dlp source bundles remain outstanding.

For GitHub Actions, attach the pinned bundles to a dedicated release in the configured public release repository and set `CHURCHKIT_COMPONENT_SOURCE_TAG` to that tag. The workflow downloads only the manifest-listed names, verifies size and hash, and passes them to packaging. Use a prerelease for the component-source collection so it cannot become the latest stable application update. During a two-repository transition, make the component source assets available to each publishing destination.

For a local release, pass `--component-source-dir PATH` to the package command and supply the exact `--commit` used for the build. Application source is generated from that commit without Git history or secrets. Before publication its shipped files are compared with the signed ASAR, and the actual tools inside the full ZIP are compared with the source inventory. A matching version number alone is insufficient.

## Local release build

On the Windows development machine, with the private PEM outside the repository:

```powershell
npm ci
node scripts/fetch-windows-tools.cjs
npm test
$env:CHURCHKIT_UPDATE_SIGNING_KEY = 'C:\private\ChurchKit-Release-Signing-Key.pem'
npm run build:win
npm run build:update -- --notes release-notes/0.6.0.md
$churchkitSourceCommit = git rev-parse HEAD
python scripts/package-release.py package --tag v0.6.0 --commit $churchkitSourceCommit --notes release-notes/0.6.0.md --component-source-dir C:\sources\churchkit-components
```

The package command writes release assets to `dist/release`. Use the actual version and its notes file for later releases. The normal updater build refuses to sign with a key that does not match the public trust file. The private key is read for signing and is not copied into an artifact.

## Validation limits

The code, signatures, bounded downloads, installation journal, fallback selection, save fences and packaged browser flows are tested separately. This development environment cannot execute the native Windows desktop application. Native install/restart, physical microphone inference, printer behavior, live YouTube downloads and a real ProPresenter output still need a Windows rehearsal. See `VALIDATION.md` for the executed evidence.

## Primary reference documentation

- GitHub releases: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
- GitHub Actions secrets: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets
- GitHub release API: https://docs.github.com/en/rest/releases/releases
- Electron relaunch behavior: https://www.electronjs.org/docs/latest/api/app
- Electron ASAR files: https://www.electronjs.org/docs/latest/tutorial/asar-archives
