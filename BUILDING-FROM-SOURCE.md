# Build ChurchKit from source

This snapshot contains the editable application files, dependency lockfile,
tests, packaging scripts and public update-trust configuration for its exact
release. No Git history or publisher private keys are required to run the app.

Version 0.6.0 is distributed as an application update for existing compatible
installations. Its source includes the full application and development/build
scripts even though the release contains no Windows runtime, full Windows ZIP,
bridge ZIP or media-tool executables.

## Run an editable copy

Use the Node.js version pinned in `.github/workflows/release.yml` (currently
24.24.0), npm, and Windows x64 for the desktop build. Python 3.11 or later and
Git are used by the release/source packaging scripts. Build dependencies and
the Electron runtime are downloaded by npm; their versions and integrity
values are recorded in `package-lock.json`.

```powershell
npm ci --no-audit --no-fund
npm run check
npm test
npm start
```

For the local web interface, use `npm run start:web`. The editable desktop entry
point is `desktop/main.cjs`; it does not require a publisher-signed update bundle.
Source files under `public/` are used directly, without a minification step.

## Media tools

`tools/manifest.json` identifies the upstream media binaries used by existing
Windows installations. Version 0.6.0 reuses those installed tools and does not
distribute new copies. To obtain and verify them for local media development:

```powershell
node scripts/fetch-windows-tools.cjs
```

The helper verifies downloads; it does not build those programs from source.
Their source-delivery status and matching build/source materials are recorded in
`tools/source-manifest.json`. See `CORRESPONDING-SOURCE.md` before redistributing
the binaries. The application also supports independently installed compatible
tools on PATH when bundled executables are absent.

## Package your own Windows build

The production bootstrap verifies its application payload with a public key.
For a modified build, create your own Ed25519 key, put its public half in your
copy of `updater/trust.json` under the key ID used by `updater/config.json`, and
keep its private half outside the source directory. Do not request or include
the ChurchKit publisher's private key.

The following example uses a separate directory for your private key. Run it
in your own extracted source copy. It replaces that copy's trusted key:

```powershell
$env:CHURCHKIT_LOCAL_KEY_DIR = Join-Path $env:LOCALAPPDATA 'ChurchKit-build-keys'
New-Item -ItemType Directory -Force $env:CHURCHKIT_LOCAL_KEY_DIR | Out-Null
@'
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = JSON.parse(fs.readFileSync('updater/config.json', 'utf8'));
const pair = crypto.generateKeyPairSync('ed25519');
const privateFile = path.join(process.env.CHURCHKIT_LOCAL_KEY_DIR, 'local-build.pem');
fs.writeFileSync(privateFile, pair.privateKey.export({type: 'pkcs8', format: 'pem'}), {flag: 'wx', mode: 0o600});
const trust = JSON.parse(fs.readFileSync('updater/trust.json', 'utf8'));
trust.keys = {[config.keyId]: pair.publicKey.export({type: 'spki', format: 'pem'})};
fs.writeFileSync('updater/trust.json', JSON.stringify(trust, null, 2) + '\n');
console.log('Created a private local build key outside the source directory.');
'@ | node
$env:CHURCHKIT_UPDATE_SIGNING_KEY = Join-Path $env:CHURCHKIT_LOCAL_KEY_DIR 'local-build.pem'
npm run build:win
```

The result is `dist/win-unpacked`. The generated key file uses exclusive
creation so an existing build key is not silently overwritten. Reuse the same
key and matching public trust file for subsequent builds. Your own trust key
means official ChurchKit update signatures will not validate in that copy;
configure a release feed for your build if you distribute updates.

To build the NSIS installer, use `npm run build:win:installer`. A standalone
installer/full folder built with your own key is sufficient to install and run
modified code. No activation key or publisher permission is required by the
application licence.

The existence of a local build does not make it a publishable full
distribution. If it contains media binaries, the matching complete component
source bundles must pass the full-release checks before redistribution.

## Build an application-update release

For the 0.6.0 distribution, `package.json` declares
`churchkitDistribution.releaseKind` as `application-update`. Build and sign the
application with the matching key, then package the exact committed source:

```powershell
npm run build:win
npm run build:update -- --notes release-notes/0.6.0.md
$churchkitSourceCommit = git rev-parse HEAD
python scripts/package-release.py package --tag v0.6.0 --commit $churchkitSourceCommit --notes release-notes/0.6.0.md
```

The Windows build folder is staging input only. The release directory contains
the signed application update and JSON envelope, application source ZIP, source
report/availability notice, release manifest and checksums. The publisher
checks the signed application against that source. It does not include the
staging runtime, a bridge package, media-tool binaries or component source ZIPs.
Use your own key/trust configuration for modified builds; an official installed
runtime will not accept an update signed with an unrelated key.

## Source snapshots for a release

In a Git checkout, create a source snapshot from the exact build commit:

```powershell
python scripts/prepare-source-release.py prepare --commit FULL_40_CHARACTER_COMMIT --output dist/source-release
python scripts/prepare-source-release.py check --directory dist/source-release --app-dir dist/win-unpacked
```

The commands read the distribution kind from the committed package metadata
and verify it against the report and archive. Application-update scope requires
the exact application source and contains no component source ZIPs. A `full`
release requires the complete source/build bundles matching every included GPL
media executable; the current unresolved bundles continue to block that route.
A `--worktree` preview is available for reviewing uncommitted changes; it is
explicitly not publishable. See `CORRESPONDING-SOURCE.md` for the component-bundle
format and the current unresolved materials.
