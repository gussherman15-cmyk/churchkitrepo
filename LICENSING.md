# ChurchKit licence

SPDX-License-Identifier: GPL-3.0-or-later

Copyright (C) 2026 ChurchKit contributors.

ChurchKit is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.

ChurchKit is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU General Public License for more details.

You should have received a copy of the GNU General Public License along with
ChurchKit. If not, see <https://www.gnu.org/licenses/>. The complete version 3
licence text is included in [LICENSE](LICENSE).

## Scope

This grant applies to the ChurchKit application code, including the owner's
VerseCue and AGM/VoteCue code and their ChurchKit adaptations, and the project's
original build scripts and documentation, unless a file identifies another
licence. Existing third-party copyright and licence notices remain in effect.

Bible translations and other content, speech models, third-party JavaScript,
Electron/Chromium, media executables and their dependencies retain their own
terms. This grant does not claim ownership of, or relicense, those materials.
See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and notices in the relevant
files. A customer's recordings, transcripts, election records, imported media
and other original user data do not become GPL-licensed merely by using
ChurchKit.

## Version 0.6.0 distribution

The 0.6.0 release supplies an application-only update and the exact application
source, licence notices and build instructions. It is for an existing
updater-enabled ChurchKit installation and reuses its Windows runtime and media
tools unchanged. It contains no full Windows/bridge package or media-tool
executables.

The incomplete component-source records remain in
`tools/source-manifest.json`. They must be resolved before distributing a full
release that includes those binaries. The application-update scope does not
certify earlier distributions or remove the obligations attached to any
third-party material actually redistributed.

## Selling ChurchKit

You may charge for copies of ChurchKit, installation, support and updates.
Recipients retain the GPL rights to use, study, modify and redistribute the
covered software, including redistribution for a fee. A sale agreement must
not remove those rights or impose a separate charge for exercising them.

Provide the corresponding source for the version supplied, together with its
licence notices and build instructions, as described in
[CORRESPONDING-SOURCE.md](CORRESPONDING-SOURCE.md). Adding this licence does not
by itself satisfy source obligations for third-party binaries.

## Private development repository

Development may take place in a private repository. Recipients of distributed
binaries must still receive the source access and redistribution rights required
by the GPL. A versioned source snapshot can supply the relevant source without
revealing private Git history, credentials, unrelated projects or customer data.
Customers do not need access to the development repository when the required
source is supplied another permitted way. They may share the supplied source.

## Modified builds

Keep copyright/licence notices, identify modifications and their dates, and
provide corresponding source when distributing modified builds. See the full
licence for its terms. [BUILDING-FROM-SOURCE.md](BUILDING-FROM-SOURCE.md) explains
how to build and run a modified copy using your own update-signing key. The
publisher's private signing key is not included in a source release.
