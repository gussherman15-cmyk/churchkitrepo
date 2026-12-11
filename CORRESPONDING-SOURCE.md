# Corresponding source for ChurchKit distributions

ChurchKit's own application code is GPL-3.0-or-later. A paid or free binary
download must be accompanied by the source access required by the applicable
licences. This document describes the release procedure; it is not a statement
that every existing binary release has complete source provision.

## Distribution scope for 0.6.0

Version 0.6.0 is an **application-update-only release** for existing
updater-enabled ChurchKit 0.4.x/0.5.0 installations. Its committed package
metadata declares `churchkitDistribution.releaseKind` as `application-update`.
It distributes the signed application update, its signed JSON envelope, the
exact application source snapshot, source reports and release checksums.

It does not distribute a Windows runtime, full Windows ZIP, 0.3.0 bridge ZIP,
media-tool executables or component source ZIPs. The runtime and media tools
already installed on the user's computer are reused without modification.
The release verifier restricts the allowed artifacts and checks that the
signed application matches the committed source; changing the release-kind
label does not authorise including otherwise unverified binaries.

The media-source records below remain incomplete. Their absence from this
release's binary payload does not make those records complete, fix prior
source provision, or approve a future full bundled distribution. A `full`
release retains the exact component-source requirements and binary/source
checks described below. An older package without an explicit release kind is
treated as `full` by the release tooling.

## Application source

`scripts/prepare-source-release.py prepare` creates
`ChurchKit-<version>-Source.zip`, `source-release.json` and
`SOURCE-AVAILABILITY.md` from the exact build commit. The ZIP contains editable
code, the lockfile, build scripts, licence notices and build instructions, with
a file-by-file SHA-256 inventory. It includes neither Git history nor local
private keys, user data, build outputs, downloaded executables or node_modules.

Publish these source assets beside the matching signed application update and
any Windows binary assets included in the same distribution. The
release page must point clearly to the application source and required
third-party source bundles for binaries it actually distributes, with equivalent download access and no extra
charge. Preserve availability while distributing the binaries. GitHub's
automatic source link alone is not a substitute for sources absent from this
repository. A private development repository is compatible with providing
these source snapshots to recipients; recipients retain their GPL rights to
redistribute them.

## Current media-tool source status

The exact binary versions and hashes are in `tools/manifest.json`. The matching
source-delivery inventory is `tools/source-manifest.json`.

| Distribution | Materials already identified | Materials still needed |
| --- | --- | --- |
| Gyan FFmpeg/FFprobe 9.1 essentials | Main FFmpeg revision, upstream licence/build README, external-library versions and embedded configure string | Complete matching source for linked dependencies, any patches, and the build/control scripts and configuration needed for these binaries |
| yt-dlp 2026.12.06 Windows x64 | Downloaded and hash-verified main source tarball, pinned requirements and Windows build workflow | The matching complete bundled source set, including native dependencies and applicable build materials; a core-only tarball is insufficient |

These entries deliberately remain incomplete. Adding a GPL licence to
ChurchKit, retaining notices, or listing upstream URLs does not make missing
corresponding source appear. No one has been contacted on the owner's behalf.

Gyan's 9.1 release assets currently list binary archives and link the main
FFmpeg revision. The matching source request in issue 263 was closed as a
duplicate; a related maintainer response in issue 260 requests an official
email for additional materials. Those records provide no complete downloadable
source bundle. yt-dlp's bundled third-party notice says its maintainers can
help supply component sources; this is useful for obtaining materials but is
not the release's own completed online source-delivery arrangement.

The practical options are to obtain and preserve the exact missing materials,
replace a binary with a build whose complete sources are available and verified,
or change a future distribution to let users install that tool independently.
The 0.6.0 update keeps media features using the existing installed binaries;
it does not package those binaries again.

The core yt-dlp tarball was downloaded and inspected on 11 December 2026. Its
6,032,978 bytes match the upstream SHA-256, and its version file identifies
release commit `7912b5ffb83f2ec6781f7945c295edd493522224`. It contains 1,179
regular files, but omits the Windows workflow and `bundle/` build directory as
well as the frozen third-party dependency sources. The preserved build files
therefore remain necessary. The inspection record is
`tools/source-evidence/yt-dlp-core-source-verification.json`; the tarball is not
yet a published source asset and neither component is marked complete.

## Prepared source requests

The following drafts have **not been sent**. Use them if obtaining the exact
current binaries' source is preferred to replacing the media-tool builds.
Gyan's contact page lists `builds@gyan.dev`; the related issue response asks for
an official sender address and links to the application and organisation. The
yt-dlp bundled notice lists `maintainers@yt-dlp.org` for missing component
sources. Provide the publisher's real details before sending; do not invent an
organisation or claim that the present release is already compliant.

### Gyan FFmpeg/FFprobe 9.1

Subject: Complete corresponding source for FFmpeg 9.1 essentials in ChurchKit

We are preparing ChurchKit, a Windows desktop application, for distribution.
It uses the unmodified `ffmpeg.exe` and `ffprobe.exe` from
`ffmpeg-9.1-essentials_build.zip`, published on 20 November 2026 at
<https://github.com/GyanD/codexffmpeg/releases/tag/9.1>.

The ZIP SHA-256 is
`b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd`.
Our executable SHA-256 values are
`ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07`
for FFmpeg and
`df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08`
for FFprobe.

Please provide the complete corresponding source for these exact binaries,
including the matching source and exact revisions of statically linked
libraries, patches, configuration and build/control scripts, and applicable
licence notices. We have the main FFmpeg revision `74e4393595`, the included
README and the embedded configure flags, but those do not identify all build
inputs. In particular, our current records lack exact revisions and build
inputs for bzip2, GMP, GnuTLS, libiconv, fontconfig, libxml2, xz/liblzma and zlib.
Please also identify any components covered by applicable system-library
exceptions. We intend to preserve the supplied materials and make matching
source available alongside the binaries.

### yt-dlp 2026.12.06 Windows x64

Subject: Bundled Windows component sources for yt-dlp 2026.12.06 in ChurchKit

We are preparing ChurchKit for distribution with the unmodified Windows x64
`yt-dlp.exe` from <https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06>.
Its SHA-256 is
`ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5`.

We have verified the core `yt-dlp.tar.gz`, preserved the pinned requirements,
Windows workflow and PyInstaller script, and inventoried the frozen native
files without executing them. Please supply or identify the exact complete
source, patches and build inputs for the third-party components in this
binary, including `curl_cffi` 0.17.0 and its bundled libcurl-impersonate library,
Python 3.14.10 and its bundled native libraries, and the matching PyInstaller
bootloader. Please include applicable notices and identify any exclusions or
licence exceptions. We intend to preserve those materials and provide matching
source alongside the binary; the core source tarball alone is insufficient.

## Component source bundle protocol

The release gate accepts actual source ZIPs with an internal
`CORRESPONDING-SOURCE.json` inventory. This format supports local, inspectable
release assets and avoids treating a status flag or a generic repository URL
as proof of completeness.

For each component in `tools/source-manifest.json`, set `sourceBundle` to an
object containing `file`, `sha256`, and `bytes`. Place that ZIP in the directory
passed to `prepare --component-source-dir DIR`. Its root must contain:

```json
{
  "schemaVersion": 1,
  "component": "component-id-from-tools-source-manifest",
  "version": "exact-distribution-version",
  "binaryFiles": [{"name": "tool.exe", "sha256": "64-hex-digest"}],
  "materials": [
    {
      "id": "required-material-id",
      "revision": "exact-source-revision",
      "origin": "https://upstream.example/source",
      "paths": ["sources/component/source-file.c"],
      "licensePaths": ["sources/component/COPYING"],
      "buildPaths": ["build/build-component.sh"]
    }
  ],
  "files": [
    {"path": "sources/component/source-file.c", "bytes": 123, "sha256": "64-hex-digest"},
    {"path": "sources/component/COPYING", "bytes": 456, "sha256": "64-hex-digest"},
    {"path": "build/build-component.sh", "bytes": 789, "sha256": "64-hex-digest"}
  ]
}
```

The JSON is an explanatory schema example, not a completed manifest. List every
file in the ZIP except the inventory itself. Each required material must refer
to nonempty source files, licence notices and build/configuration files actually
present in that inventory. One build script can cover several components.
Keep upstream exceptions and notices. An item that is genuinely not part of
the binary or falls within a licence exception needs a documented, reviewed
inventory change supported by build evidence; do not delete requirements just
to pass the check.

The verifier checks exact binary identity against `tools/manifest.json`, every
source asset and contained file hash, required material coverage, archive path
safety, and referenced source/build/licence files. These checks establish
inventory consistency. They cannot determine from a filename that a source
set is semantically complete, licence-compatible or reproducibly builds the
binary; that requires reviewing the actual upstream build inputs and, where
practical, rebuilding. Do not certify source provision solely from a passing
mechanical check.

## Release commands

```text
python scripts/prepare-source-release.py prepare --commit FULL_COMMIT --output dist/source-release --component-source-dir /path/to/verified/source-zips
python scripts/prepare-source-release.py check --directory dist/source-release --app-dir dist/win-unpacked
```

The commands derive the distribution scope from the committed package metadata
and record it in both the source report and archive inventory. For
`application-update`, they prepare and verify the application source without
claiming to supply or certify source for unchanged tools on a user's computer.
No component source ZIPs are included in that release.

For `full`, `prepare` reports unresolved component-source materials and still
creates a reviewable application snapshot. `check` exits nonzero if those
materials remain incomplete. Both scopes reject a worktree preview, a
mismatched commit/version, changed source bytes or a conflicting release scope.
The package publisher additionally checks the signed application against its
source and validates the artifacts actually distributed. Full releases also
verify bundled binary identities against the component inventory. Run these
checks before publication. Local development and application testing do not
require complete redistribution source bundles.

## Licence references

- GPLv3 sections 1, 5 and 6: <https://gcc.gnu.org/onlinedocs/gcc/Copying.html>
- FFmpeg licensing information: <https://ffmpeg.org/legal.html>
- Gyan build/source metadata: <https://www.gyan.dev/ffmpeg/builds/>
- Gyan 9.1 release: <https://github.com/GyanD/codexffmpeg/releases/tag/9.1>
- Exact-build source request: <https://github.com/GyanD/codexffmpeg/issues/263>
- Related upstream response: <https://github.com/GyanD/codexffmpeg/issues/260#issuecomment-7057531903>
- yt-dlp release and licensing: <https://github.com/yt-dlp/yt-dlp/tree/2026.12.06#licensing>
