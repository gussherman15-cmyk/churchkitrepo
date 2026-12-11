# Publishing ChurchKit releases

The workflow publishes to **gussherman15-cmyk/churchkitrepo**. It builds on a GitHub-hosted Windows runner and publishes a release only after tests, signatures, packaged application checks, ZIP checks, and artifact hashes succeed.

## One-time repository setup

In the repository, open **Settings → Secrets and variables → Actions → New repository secret**. Create `CHURCHKIT_UPDATE_SIGNING_KEY` with the complete private Ed25519 PEM supplied separately to the project owner. Its public key must match `updater/trust.json` and `updater/config.json`'s `keyId`.

Keep the private key out of Git, source archives, release assets, issues, and workflow logs. The workflow validates the key against the pinned public key before installing build dependencies or building a release. A missing or incorrect secret stops the job without publishing.

GitHub Actions must be enabled with permission for this workflow's `GITHUB_TOKEN` to write repository contents. No personal access token is required by the release workflow. The workflow file must be on the default branch for **Run workflow** to appear.

## Publish through the GitHub website

1. Commit the intended changes to the default branch. Update `package.json` and the matching root versions in `package-lock.json`.
2. Increase `package.json`'s `churchkitUpdate.releaseSequence` for each new release. This must exceed every previously published healthy release sequence. Keep the runtime and saved-data compatibility identifiers unchanged only when the release is compatible.
3. Add `release-notes/<version>.md`, such as `release-notes/0.4.1.md`. The workflow requires notes for the exact package version.
4. Open **Actions → Release ChurchKit → Run workflow**, choose the default branch, and run it. No Git command or manually typed tag is required.

The workflow derives `v<version>` from `package.json`. After validating every asset, it creates that tag if absent. If the tag exists, it must already point to the exact source commit being built. The workflow never moves an existing tag. Pushing a matching `v*` tag through your usual Git workflow is also supported.

The release starts as a draft. The job uploads the full Windows ZIP, the one-time 0.3.0 bridge ZIP, the small signed `.churchkit-update`, its signed envelope, a release manifest, and checksums. It verifies the uploaded assets before publishing the stable release.

## Retrying a failed run

Use **Re-run failed jobs** for the original commit, or run the workflow again from the same default-branch commit. A partial draft can be repaired and published by a retry. A complete published release is checked and left unchanged.

If the default branch has advanced after a tag was created, rerun the original workflow run instead of moving the tag. Changes to an already published version require a new package version and a higher release sequence. The publisher refuses to overwrite a published release or publish an older stable version as the latest release.

## Build the same assets locally

From the source project directory, with the signing key configured only in your local environment:

```text
npm ci
node scripts/fetch-windows-tools.cjs
npm test
npm run build:win
node scripts/build-update.cjs --notes release-notes/0.4.0.md
python scripts/package-release.py package --tag v0.4.0 --notes release-notes/0.4.0.md
```

Change the version and notes filename together for later releases. The last command writes verified assets into `dist/release`. Python uses only its standard library. The packager accepts optional `--app-dir`, `--update`, `--output-dir`, and `--commit` arguments. A full source commit is mandatory for publication but optional for local artifact preparation.

Signing is performed by the Node build scripts. The Python packager never reads the private key. Ed25519 application signatures do not imply Windows Authenticode signing of `ChurchKit.exe`.

## Build-tool policy and references

The workflow uses `npm ci` with the committed lockfile and downloads only the exact media tool versions and SHA-256 hashes in `tools/manifest.json`. It does not update dependencies or modify the lockfile. Checkout and Node setup actions are pinned to reviewed commit IDs; the build Node version is pinned separately. Automatic package-manager caching is disabled for the release job.

- [GitHub: manually running a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
- [Checkout v6.1.0](https://github.com/actions/checkout/releases/tag/v6.1.0)
- [Node setup v6.5.0](https://github.com/actions/setup-node/releases/tag/v6.5.0)
- [GitHub-hosted Windows runner software](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md)
- [GitHub CLI: create a release](https://cli.github.com/manual/gh_release_create)
- [GitHub CLI: upload release assets](https://cli.github.com/manual/gh_release_upload)
- [GitHub CLI: edit and publish a draft release](https://cli.github.com/manual/gh_release_edit)
