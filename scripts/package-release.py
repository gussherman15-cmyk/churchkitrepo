#!/usr/bin/env python3
"""Package verified Windows assets and publish a complete GitHub release.

Only Python's standard library and the installed Node/GitHub CLIs are used.
Signing remains in the separate build scripts; this file never reads a private key.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

PROJECT = Path(__file__).resolve().parent.parent
REPOSITORY = "gussherman15-cmyk/churchkitrepo"
VERSION = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
SHA = re.compile(r"^[a-f0-9]{40}$")
BRIDGE_FILES = [
    "resources/app.asar", "resources/churchkit-base.asar",
    "resources/churchkit-base.json", "UPGRADE-INSTRUCTIONS.txt", "MIGRATION.json",
]


def run(arguments: list[str], *, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(arguments, cwd=PROJECT, text=True, encoding="utf-8", errors="replace", capture_output=True, shell=False)
    if check and result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip() or f"{arguments[0]} failed with exit {result.returncode}.")
    return result


def command_json(arguments: list[str]) -> dict:
    return json.loads(run(arguments).stdout)


def load_json(file: Path) -> dict:
    return json.loads(file.read_text(encoding="utf-8"))


def digest(file: Path) -> str:
    value = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def regular_file(file: Path) -> None:
    if file.is_symlink() or (hasattr(file, "is_junction") and file.is_junction()) or not file.is_file():
        raise RuntimeError(f"Expected an ordinary release file: {file}")
    if file.suffix.lower() in {".pem", ".key", ".p12", ".pfx"}:
        raise RuntimeError("Signing-key files must never be included in a release.")


def write_json(file: Path, value: dict) -> None:
    temporary = file.with_name(file.name + ".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, file)


def folder_files(root: Path) -> list[Path]:
    files = []
    for directory, directories, names in os.walk(root, followlinks=False):
        for name in directories:
            child = Path(directory) / name
            if child.is_symlink() or (hasattr(child, "is_junction") and child.is_junction()):
                raise RuntimeError("Release folders must not contain filesystem links.")
        for name in names:
            file = Path(directory) / name
            regular_file(file)
            files.append(file)
    return sorted(files, key=lambda file: file.relative_to(root).as_posix())


def make_zip(root: Path, files: list[Path], output: Path, prefix: str) -> None:
    print(f"Packaging {output.name} ({len(files)} files)", flush=True)
    temporary = output.with_name(output.name + ".tmp")
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as archive:
            for file in files:
                regular_file(file)
                relative = file.relative_to(root).as_posix()
                if any(part in {"", ".", ".."} for part in relative.split("/")):
                    raise RuntimeError("Unsafe release archive path.")
                info = zipfile.ZipInfo(prefix + "/" + relative, date_time=(2000, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = (0o100644 << 16) | 0x20
                with file.open("rb") as source, archive.open(info, "w", force_zip64=True) as destination:
                    shutil.copyfileobj(source, destination, length=1024 * 1024)
        with zipfile.ZipFile(temporary) as archive:
            bad = archive.testzip()
            if bad:
                raise RuntimeError("Release ZIP verification failed: " + bad)
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


def verify_update(file: Path) -> dict:
    # Arguments stay separate from JavaScript source and never pass through a shell.
    program = """
const fs=require('node:fs');
const core=require('./updater/core.cjs');
const trust=JSON.parse(fs.readFileSync('updater/trust.json','utf8'));
const config=JSON.parse(fs.readFileSync('updater/config.json','utf8'));
const result=core.verifyUpdateBundle(fs.readFileSync(process.argv[1]),trust,config);
console.log(JSON.stringify(result.manifest));
"""
    return command_json(["node", "-e", program, str(file)])


def package_assets(arguments: argparse.Namespace) -> dict:
    package = load_json(PROJECT / "package.json")
    version = package["version"]
    if not VERSION.fullmatch(version):
        raise RuntimeError("Use a stable three-part package version.")
    tag = arguments.tag or "v" + version
    if tag != "v" + version:
        raise RuntimeError("The release tag must exactly match package.json version.")
    commit = arguments.commit or os.environ.get("SOURCE_COMMIT")
    if commit and not SHA.fullmatch(commit):
        raise RuntimeError("The source commit must be a full 40-character Git SHA.")
    app_dir = Path(arguments.app_dir or PROJECT / "dist/win-unpacked").resolve()
    output_dir = Path(arguments.output_dir or PROJECT / "dist/release").resolve()
    bridge_dir = (PROJECT / "dist" / f"ChurchKit-{version}-Upgrade-from-0.3.0").resolve()
    if output_dir.is_relative_to(app_dir) or output_dir.is_relative_to(bridge_dir):
        raise RuntimeError("The release output directory cannot be inside an input folder.")
    notes_file = Path(arguments.notes or PROJECT / "release-notes" / f"{version}.md").resolve()
    # Match Node's signed UTF-8 text exactly, including CRLF Windows checkouts.
    notes = notes_file.read_bytes().decode("utf-8")
    if not notes.strip() or len(notes) > 16000:
        raise RuntimeError("Provide release notes between 1 and 16000 characters.")
    checked = command_json(["node", "scripts/check-updater-package.cjs", "--app-dir", str(app_dir), "--json"])
    update_file = Path(arguments.update or PROJECT / "dist" / f"ChurchKit-{version}.churchkit-update").resolve()
    regular_file(update_file)
    manifest = verify_update(update_file)
    baseline = app_dir / "resources/churchkit-base.asar"
    if checked["version"] != version or manifest["version"] != version or manifest["releaseSequence"] != package["churchkitUpdate"]["releaseSequence"] or checked["releaseSequence"] != manifest["releaseSequence"]:
        raise RuntimeError("The package, signed application, and update versions/sequences must agree.")
    if manifest["releaseNotes"] != notes:
        raise RuntimeError("Build the small update with --notes pointing to these exact release notes.")
    if manifest["rawSha256"] != digest(baseline) or manifest["rawSha256"] != checked["payloadSha256"]:
        raise RuntimeError("The small update does not contain this full release's application payload.")
    if manifest["baseRuntimeId"] != checked["baseRuntimeId"]:
        raise RuntimeError("The update and desktop runtime are incompatible.")
    tool_manifest = load_json(app_dir / "resources/tools/manifest.json")
    for tool in tool_manifest["tools"]:
        for specification in tool["installedFiles"]:
            file = app_dir / "resources/tools" / specification["name"]
            regular_file(file)
            if digest(file) != specification["sha256"]:
                raise RuntimeError("The packaged media tool checksum is wrong: " + specification["name"])
    command_json(["node", "scripts/build-migration.cjs", "--app-dir", str(app_dir), "--output-dir", str(bridge_dir), "--json"])
    for name in BRIDGE_FILES:
        regular_file(bridge_dir / name)
    proof = load_json(bridge_dir / "MIGRATION.json")
    if proof["toVersion"] != version:
        raise RuntimeError("The bridge package has the wrong version.")
    for record in proof["files"]:
        if record["path"] not in BRIDGE_FILES or digest(bridge_dir / record["path"]) != record["sha256"]:
            raise RuntimeError("The bridge package checksum is wrong.")
    output_dir.mkdir(parents=True, exist_ok=True)
    full_name = f"ChurchKit-{version}-Windows.zip"
    bridge_name = f"ChurchKit-{version}-Upgrade-from-0.3.0.zip"
    make_zip(app_dir, folder_files(app_dir), output_dir / full_name, full_name.removesuffix(".zip"))
    make_zip(bridge_dir, [bridge_dir / name for name in BRIDGE_FILES], output_dir / bridge_name, bridge_name.removesuffix(".zip"))
    update_name = f"ChurchKit-{version}.churchkit-update"
    if update_file != output_dir / update_name:
        shutil.copyfile(update_file, output_dir / update_name)
    # Preserve the exact signed envelope already produced with this bundle.
    envelope_file = Path(str(update_file) + ".json")
    envelope = load_json(envelope_file)
    with update_file.open("rb") as stream:
        prefix = stream.read(12)
        manifest_bytes = stream.read(int.from_bytes(prefix[8:12], "big"))
        signature = stream.read(64)
    if envelope.get("formatVersion") != 1 or envelope.get("manifest") != manifest_bytes.decode("utf-8") or envelope.get("signature") != base64.b64encode(signature).decode("ascii"):
        raise RuntimeError("The update envelope does not match the verified update file.")
    if envelope_file != output_dir / (update_name + ".json"):
        shutil.copyfile(envelope_file, output_dir / (update_name + ".json"))
    names = [full_name, bridge_name, update_name, update_name + ".json"]
    assets = [{"name": name, "bytes": (output_dir / name).stat().st_size, "sha256": digest(output_dir / name)} for name in names]
    release_manifest = {
        "formatVersion": 1, "repository": REPOSITORY, "tag": tag, "version": version,
        "commit": commit, "releaseSequence": manifest["releaseSequence"], "baseRuntimeId": manifest["baseRuntimeId"],
        "keyId": manifest["keyId"], "payloadSha256": manifest["rawSha256"], "publishedAt": manifest["publishedAt"], "assets": assets,
    }
    write_json(output_dir / "release-manifest.json", release_manifest)
    checksum_names = names + ["release-manifest.json"]
    checksums = "".join(digest(output_dir / name) + "  " + name + "\n" for name in checksum_names)
    (output_dir / "SHA256SUMS.txt").write_text(checksums, encoding="utf-8", newline="\n")
    (output_dir / "RELEASE-NOTES.md").write_text(notes, encoding="utf-8", newline="\n")
    print(json.dumps({"output": str(output_dir), "tag": tag, "assets": assets}, indent=2), flush=True)
    return release_manifest


def github_json(endpoint: str, *, missing_ok: bool = False) -> dict | list | None:
    result = run(["gh", "api", endpoint], check=False)
    if result.returncode:
        if missing_ok and "HTTP 404" in result.stderr:
            return None
        raise RuntimeError(result.stderr.strip() or "The GitHub API request failed.")
    return json.loads(result.stdout)


def find_release(repository: str, tag: str, *, missing_ok: bool = False) -> dict | None:
    def checked(value: dict, release_id: int | None = None) -> dict:
        if not isinstance(value, dict) or value.get("tag_name") != tag or type(value.get("id")) is not int or value["id"] < 1 or type(value.get("draft")) is not bool:
            raise RuntimeError("GitHub returned an invalid release identity.")
        if release_id is not None and value["id"] != release_id:
            raise RuntimeError("The release identity changed during lookup.")
        return value

    published = github_json(f"repos/{repository}/releases/tags/{tag}", missing_ok=True)
    if published is not None:
        return checked(published)

    # GitHub's tag endpoint returns published releases. Authenticated callers
    # with push access can discover drafts through the paginated collection.
    release_id = None
    for page in range(1, 101):
        releases = github_json(f"repos/{repository}/releases?per_page=100&page={page}")
        if not isinstance(releases, list):
            raise RuntimeError("GitHub returned an invalid release list.")
        for candidate in releases:
            if isinstance(candidate, dict) and candidate.get("tag_name") == tag:
                candidate = checked(candidate)
                if release_id is not None and release_id != candidate["id"]:
                    raise RuntimeError("More than one release has this tag; review the drafts before retrying.")
                release_id = candidate["id"]
        if len(releases) < 100:
            break
    else:
        raise RuntimeError("The release lookup exceeded 100 pages; publication was stopped.")
    if release_id is None:
        if missing_ok:
            return None
        raise RuntimeError("The expected release was not found after upload.")
    # Read by the API's actual numeric ID so post-upload asset validation uses
    # a fresh response, including a concurrent change from draft to published.
    return checked(github_json(f"repos/{repository}/releases/{release_id}"), release_id)


def require_remote_tag(repository: str, tag: str, commit: str, allow_create: bool) -> None:
    existing = github_json(f"repos/{repository}/git/ref/tags/{tag}", missing_ok=True)
    if existing is None:
        if not allow_create:
            raise RuntimeError("The release tag does not exist. Run the manual release workflow to create it intentionally.")
        result = run(["gh", "api", "--method", "POST", f"repos/{repository}/git/refs", "-f", "ref=refs/tags/" + tag, "-f", "sha=" + commit], check=False)
        if result.returncode:
            # A concurrent creator is acceptable only if it chose exactly this commit.
            if github_json(f"repos/{repository}/git/ref/tags/{tag}", missing_ok=True) is None:
                raise RuntimeError(result.stderr.strip() or "The release tag could not be created.")
    resolved = github_json(f"repos/{repository}/commits/{tag}")
    if resolved["sha"] != commit:
        raise RuntimeError("This tag already points to a different commit. Tags are never moved; use a new version.")


def asset_names(version: str) -> list[str]:
    return [f"ChurchKit-{version}-Windows.zip", f"ChurchKit-{version}-Upgrade-from-0.3.0.zip", f"ChurchKit-{version}.churchkit-update", f"ChurchKit-{version}.churchkit-update.json"]


def check_remote_assets(release: dict, descriptors: list[dict]) -> None:
    actual = {asset["name"]: asset for asset in release.get("assets", [])}
    for expected in descriptors:
        remote = actual.get(expected["name"])
        if not remote or remote.get("state") != "uploaded" or remote.get("size") != expected["bytes"]:
            raise RuntimeError("The release upload is incomplete: " + expected["name"])
        if remote.get("digest") and remote["digest"] != "sha256:" + expected["sha256"]:
            raise RuntimeError("The uploaded asset checksum does not match: " + expected["name"])


def publish_assets(arguments: argparse.Namespace) -> dict:
    directory = Path(arguments.directory or PROJECT / "dist/release").resolve()
    repository = arguments.repo or REPOSITORY
    if repository != REPOSITORY:
        raise RuntimeError("This workflow publishes only to the configured ChurchKit repository.")
    manifest = load_json(directory / "release-manifest.json")
    version = manifest.get("version", "")
    if not VERSION.fullmatch(version) or manifest.get("tag") != "v" + version or manifest.get("repository") != repository or not SHA.fullmatch(manifest.get("commit") or ""):
        raise RuntimeError("The release manifest needs a matching stable tag, repository, and exact source commit.")
    tag, commit = manifest["tag"], manifest["commit"]
    names = asset_names(version)
    if [asset["name"] for asset in manifest["assets"]] != names:
        raise RuntimeError("The release manifest contains unexpected asset names.")
    for descriptor in manifest["assets"]:
        file = directory / descriptor["name"]
        regular_file(file)
        if file.stat().st_size != descriptor["bytes"] or digest(file) != descriptor["sha256"]:
            raise RuntimeError("A local release asset changed after packaging: " + descriptor["name"])
    verified = verify_update(directory / f"ChurchKit-{version}.churchkit-update")
    if verified["version"] != version or verified["rawSha256"] != manifest["payloadSha256"] or verified["releaseSequence"] != manifest["releaseSequence"]:
        raise RuntimeError("The signed application disagrees with the release manifest.")
    extra_names = ["release-manifest.json", "SHA256SUMS.txt"]
    expected_checksums = "".join(digest(directory / name) + "  " + name + "\n" for name in names + ["release-manifest.json"])
    if (directory / "SHA256SUMS.txt").read_text(encoding="utf-8") != expected_checksums:
        raise RuntimeError("The release checksum list does not match the packaged assets.")
    descriptors = manifest["assets"] + [{"name": name, "bytes": (directory / name).stat().st_size, "sha256": digest(directory / name)} for name in extra_names]
    notes = directory / "RELEASE-NOTES.md"
    if not notes.is_file() or not notes.read_text(encoding="utf-8").strip():
        raise RuntimeError("Release notes are required before publication.")
    require_remote_tag(repository, tag, commit, arguments.allow_create_tag)
    existing = find_release(repository, tag, missing_ok=True)
    if existing and not existing["draft"]:
        # Published releases are immutable to this script, including retries.
        required = set(names + extra_names)
        if not required.issubset({asset["name"] for asset in existing.get("assets", [])}):
            raise RuntimeError("The existing published release is incomplete; it will not be overwritten.")
        with tempfile.TemporaryDirectory(prefix="churchkit-published-") as temporary:
            run(["gh", "release", "download", tag, "--repo", repository, "--pattern", "release-manifest.json", "--pattern", f"ChurchKit-{version}.churchkit-update", "--dir", temporary])
            remote_manifest = load_json(Path(temporary) / "release-manifest.json")
            if any(remote_manifest.get(key) != manifest.get(key) for key in ["tag", "version", "commit", "releaseSequence", "baseRuntimeId", "keyId", "payloadSha256"]):
                raise RuntimeError("This version was published from different content. Use a new release version.")
            check_remote_assets(existing, remote_manifest["assets"])
            remote_update = verify_update(Path(temporary) / f"ChurchKit-{version}.churchkit-update")
            if remote_update["rawSha256"] != remote_manifest["payloadSha256"] or remote_update["version"] != version:
                raise RuntimeError("The already published update could not be verified.")
        print("This complete release is already published; no published assets were changed.", flush=True)
        return {"published": True, "alreadyPublished": True, "tag": tag}
    latest = github_json(f"repos/{repository}/releases/latest", missing_ok=True)
    if latest and latest["tag_name"] != tag:
        latest_version = latest["tag_name"].removeprefix("v")
        if VERSION.fullmatch(latest_version) and tuple(map(int, version.split("."))) <= tuple(map(int, latest_version.split("."))):
            raise RuntimeError("A newer stable release is already published. Increase the package version and release sequence.")
    if existing:
        unexpected = {asset["name"] for asset in existing.get("assets", [])} - set(names + extra_names)
        if unexpected:
            raise RuntimeError("The draft has unexpected assets; review it before retrying publication.")
        run(["gh", "release", "edit", tag, "--repo", repository, "--draft", "--verify-tag", "--title", "ChurchKit " + version, "--notes-file", str(notes)])
    else:
        run(["gh", "release", "create", tag, "--repo", repository, "--draft", "--verify-tag", "--title", "ChurchKit " + version, "--notes-file", str(notes)])
    for name in names + extra_names:
        print("Uploading draft asset: " + name, flush=True)
        run(["gh", "release", "upload", tag, str(directory / name), "--repo", repository, "--clobber"])
    uploaded = find_release(repository, tag)
    if not uploaded["draft"]:
        raise RuntimeError("The release was published by another process during upload; refusing further changes.")
    check_remote_assets(uploaded, descriptors)
    require_remote_tag(repository, tag, commit, False)
    run(["gh", "release", "edit", tag, "--repo", repository, "--draft=false", "--prerelease=false", "--latest", "--verify-tag"])
    print(f"Published https://github.com/{repository}/releases/tag/{tag}", flush=True)
    return {"published": True, "alreadyPublished": False, "tag": tag}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    package = commands.add_parser("package", help="Validate and ZIP the already signed Windows build")
    for argument in ["tag", "notes", "commit", "app-dir", "update", "output-dir"]:
        package.add_argument("--" + argument)
    publish = commands.add_parser("publish", help="Upload verified assets as a draft, then publish")
    publish.add_argument("--directory")
    publish.add_argument("--repo", default=REPOSITORY)
    publish.add_argument("--allow-create-tag", action="store_true", help="For an intentional manual release; never moves an existing tag")
    arguments = parser.parse_args()
    try:
        if arguments.command == "package":
            package_assets(arguments)
        else:
            publish_assets(arguments)
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        print("Release failed: " + str(error), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
