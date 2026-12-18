#!/usr/bin/env python3
"""Package verified Windows assets and publish a complete GitHub release.

Only Python's standard library and the installed Node/GitHub CLIs are used.
Signing remains in the separate build scripts; this file never reads a private key.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import importlib.util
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
REPOSITORY_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")
VERSION = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
SHA = re.compile(r"^[a-f0-9]{40}$")
BRIDGE_FILES = [
    "resources/app.asar", "resources/churchkit-base.asar",
    "resources/churchkit-base.json", "UPGRADE-INSTRUCTIONS.txt", "MIGRATION.json",
]
PAYLOAD_ROOTS = {"desktop", "server", "public", "updater"}
PAYLOAD_FILES = {"README.md", "THIRD-PARTY-NOTICES.md", "UPDATE-GUIDE.md", "VALIDATION.md",
                 "LICENSE", "LICENSING.md", "CORRESPONDING-SOURCE.md", "BUILDING-FROM-SOURCE.md"}
SOURCE_SPEC = importlib.util.spec_from_file_location("churchkit_source_rules", PROJECT / "scripts/prepare-source-release.py")
SOURCE_RULES = importlib.util.module_from_spec(SOURCE_SPEC)
SOURCE_SPEC.loader.exec_module(SOURCE_RULES)


def release_kind(package: dict) -> str:
    try:
        return SOURCE_RULES.release_kind(package)
    except (ValueError, TypeError) as error:
        raise RuntimeError("Invalid application release kind.") from error


def report_release_kind(report: dict) -> str:
    kind = report.get("releaseKind", "full")
    if not isinstance(kind, str) or kind not in SOURCE_RULES.RELEASE_KINDS:
        raise RuntimeError("Invalid source report release kind.")
    return kind


def application_payload_path(name: str) -> bool:
    return name in PAYLOAD_FILES or name.split("/", 1)[0] in PAYLOAD_ROOTS


def validate_application_payload(inventory: dict) -> None:
    if release_kind(inventory.get("package", {})) != "application-update":
        raise RuntimeError("The signed application does not declare an application-update release.")
    for name, item in inventory.get("files", {}).items():
        if not application_payload_path(name) or not SOURCE_RULES.source_path(name) or item.get("binaryFormat"):
            raise RuntimeError("An application-update payload contains an unexpected native/binary file: " + name)


def check_application_release_directory(directory: Path, names: list[str]) -> None:
    allowed = set(names) | {"release-manifest.json", "SHA256SUMS.txt", "RELEASE-NOTES.md"}
    if any(file.relative_to(directory).as_posix() not in allowed for file in folder_files(directory)):
        raise RuntimeError("An application-update release directory contains unexpected files.")


def check_application_remote_scope(release: dict, names: list[str], *, complete: bool = False) -> None:
    actual = [item.get("name") for item in release.get("assets", [])]
    expected = set(names)
    if len(set(actual)) != len(actual) or set(actual) - expected or (complete and set(actual) != expected):
        raise RuntimeError("The application-update release has unexpected or incomplete assets.")


def run(arguments: list[str], *, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(arguments, cwd=PROJECT, text=True, encoding="utf-8", errors="replace", capture_output=True, shell=False)
    if check and result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip() or f"{arguments[0]} failed with exit {result.returncode}.")
    return result


def command_json(arguments: list[str]) -> dict:
    return json.loads(run(arguments).stdout)


def load_json(file: Path) -> dict:
    return json.loads(file.read_text(encoding="utf-8"))


def release_destination(value: str | None) -> str:
    config = load_json(PROJECT / "updater/config.json")
    repository = value or config["repository"]
    allowed = [config["repository"], *config.get("previousRepositories", [])]
    if not REPOSITORY_NAME.fullmatch(repository) or repository.lower() not in {item.lower() for item in allowed if isinstance(item, str)}:
        raise RuntimeError("Publish only to the configured public update repository or an explicitly listed previous repository for a transition release.")
    return repository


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


def signed_payload_inventory(file: Path) -> dict:
    # Derive the inventory from the verified, signed bytes, not the worktree or
    # a claimed Git commit. Only Git's Windows newline conversion is tolerated.
    program = r"""
const fs=require('node:fs'),crypto=require('node:crypto');
const core=require('./updater/core.cjs');
const trust=JSON.parse(fs.readFileSync('updater/trust.json','utf8'));
const config=JSON.parse(fs.readFileSync('updater/config.json','utf8'));
const {manifest,asarBuffer}=core.verifyUpdateBundle(fs.readFileSync(process.argv[1]),trust,config);
const start=8+asarBuffer.readUInt32LE(4),header=JSON.parse(asarBuffer.subarray(16,16+asarBuffer.readUInt32LE(12)));
const files=Object.create(null);let packageInfo;
function hash(value){return crypto.createHash('sha256').update(value).digest('hex');}
function binaryFormat(bytes){
  if(bytes.subarray(0,8).toString('hex')==='0061736d01000000')return 'webassembly';
  const signatures=['4d5a','7f454c46','feedface','cefaedfe','feedfacf','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca','0061736d','213c617263683e0a',
    '504b0304','504b0506','504b0708','1f8b','377abcaf271c','526172211a07','425a68','fd377a585a00','28b52ffd'];
  if(signatures.some(value=>bytes.subarray(0,value.length/2).toString('hex')===value))return 'native-or-archive';
  return bytes.subarray(257,262).toString('ascii')==='ustar'?'tar':null;
}
function walk(node,prefix=''){
  if(node.files){for(const [name,child] of Object.entries(node.files))walk(child,prefix?prefix+'/'+name:name);return;}
  const bytes=asarBuffer.subarray(start+Number(node.offset),start+Number(node.offset)+node.size);
  if(prefix==='package.json'){packageInfo=JSON.parse(bytes.toString('utf8'));return;}
  const text=/\.(?:cjs|mjs|js|json|html|css|md|txt|svg)$/.test(prefix)||prefix==='LICENSE';
  const decoded=text?bytes.toString('utf8'):null;
  files[prefix]={sha256:hash(bytes),bytes:bytes.length};
  const format=binaryFormat(bytes);if(format)files[prefix].binaryFormat=format;
  if(text&&Buffer.from(decoded,'utf8').equals(bytes))files[prefix].textSha256=hash(Buffer.from(decoded.replace(/\r\n/g,'\n'),'utf8'));
}
walk(header);console.log(JSON.stringify({version:manifest.version,package:packageInfo,files}));
"""
    return command_json(["node", "-e", program, str(file)])


# These are outputs of one specific offline build step. All other files
# continue through the ordinary source/native-file checks without exceptions.
OCR_NAMES = {"engine.mjs", "tesseract-core.wasm", "tesseract-core-fallback.wasm",
             "eng.traineddata", "ron.traineddata"}
OCR_PREFIX = "public/song-ocr/"
OCR_RECIPE = "scripts/stage-song-ocr.cjs"
OCR_PINS = "scripts/song-ocr-assets.json"


def verify_song_reader(inventory: dict, archive: zipfile.ZipFile, prefix: str, package: dict) -> set[str]:
    """Bind each generated output to the pinned lockfile and reproducible build recipe."""
    declared = prefix + OCR_PINS in archive.namelist()
    generated = {name for name in inventory["files"] if name.startswith(OCR_PREFIX)}
    if not declared and not generated and prefix + OCR_RECIPE not in archive.namelist():
        return set()  # Existing releases without the reader.
    if not declared or generated != {OCR_PREFIX + name for name in OCR_NAMES}:
        raise RuntimeError("Missing or unexpected SongCue reader assets.")
    if any(name.startswith(prefix + OCR_PREFIX) for name in archive.namelist()):
        raise RuntimeError("SongCue generated files cannot replace editable source inputs.")
    for name in (OCR_PINS, OCR_RECIPE, "package-lock.json"):
        try:
            source = archive.read(prefix + name).replace(b"\r\n", b"\n")
        except KeyError as error:
            raise RuntimeError("Missing SongCue source input: " + name) from error
        if source != (PROJECT / name).read_bytes().replace(b"\r\n", b"\n"):
            raise RuntimeError("SongCue source input differs from the release checkout: " + name)
    pins = json.loads((PROJECT / OCR_PINS).read_bytes())
    lock = json.loads(archive.read(prefix + "package-lock.json"))["packages"]
    if set(pins["files"]) != OCR_NAMES or set(pins["packages"]) != {
            "tesseract-wasm", "@tesseract.js-data/eng", "@tesseract.js-data/ron", "comlink"}:
        raise RuntimeError("Invalid SongCue dependency inventory.")
    for name, expected in pins["packages"].items():
        entry = lock["node_modules/" + name]
        if (entry.get("version") != expected["version"] or entry.get("integrity") != expected["integrity"]
                or not expected["integrity"].startswith("sha512-")
                or (name != "comlink" and package.get("devDependencies", {}).get(name) != entry["version"])):
            raise RuntimeError("SongCue dependency does not match the version and integrity pins: " + name)
    for name in OCR_NAMES:
        item = inventory["files"][OCR_PREFIX + name]
        expected = pins["files"][name]
        expected_format = "webassembly" if name.endswith(".wasm") else None
        if (item.get("binaryFormat") != expected_format or item.get("bytes") != expected["bytes"]
                or item.get("sha256") != expected["sha256"]
                or not SOURCE_RULES.SHA256.fullmatch(expected["sha256"])):
            raise RuntimeError("SongCue signed asset differs from the pinned build output: " + name)
    return generated


def compare_source_inventory(inventory: dict, archive_file: Path, version: str) -> None:
    if inventory.get("version") != version or not isinstance(inventory.get("files"), dict) or not inventory["files"]:
        raise RuntimeError("The signed application source inventory is invalid.")
    prefix = f"ChurchKit-{version}-Source/"
    with zipfile.ZipFile(archive_file) as archive:
        source_package = json.loads(archive.read(prefix + "package.json"))
        packaged = inventory.get("package", {})
        kind = release_kind(source_package)
        if release_kind(packaged) != kind:
            raise RuntimeError("The signed application release kind differs from its corresponding source.")
        generated = verify_song_reader(inventory, archive, prefix, source_package)
        direct_files = {name: record for name, record in inventory["files"].items() if name not in generated}
        if kind == "application-update":
            validate_application_payload({**inventory, "files": direct_files})
            expected = {name[len(prefix):] for name in archive.namelist() if name.startswith(prefix)
                        and not name.endswith("/") and application_payload_path(name[len(prefix):])}
            actual = set(direct_files)
            if actual != expected:
                details = []
                if expected - actual:
                    details.append("missing: " + ", ".join(sorted(expected - actual)))
                if actual - expected:
                    details.append("unexpected: " + ", ".join(sorted(actual - expected)))
                raise RuntimeError("The application-update payload file set differs from its complete application source (" + "; ".join(details) + ").")
        for required in ["name", "version", "main", "license", "churchkitUpdate"]:
            if required not in packaged or packaged[required] != source_package.get(required):
                raise RuntimeError("The signed package metadata differs from its corresponding source: " + required)
        if any(key not in source_package or source_package[key] != value for key, value in packaged.items()):
            raise RuntimeError("The signed package contains metadata absent from its corresponding source.")
        for name, expected in direct_files.items():
            if name.startswith("/") or "\\" in name or any(part in {"", ".", ".."} for part in name.split("/")):
                raise RuntimeError("The signed source inventory contains an invalid filename.")
            try:
                content = archive.read(prefix + name)
            except KeyError as error:
                raise RuntimeError("The signed application includes a file missing from its source archive: " + name) from error
            if kind == "application-update" and SOURCE_RULES.binary_format(content):
                raise RuntimeError("An application-update payload contains a native executable or archive: " + name)
            if hashlib.sha256(content).hexdigest() == expected.get("sha256"):
                continue
            if expected.get("textSha256"):
                try:
                    normalized = content.decode("utf-8").replace("\r\n", "\n").encode("utf-8")
                except UnicodeError:
                    normalized = content
                if hashlib.sha256(normalized).hexdigest() == expected["textSha256"]:
                    continue
            raise RuntimeError("The signed application does not match its corresponding source: " + name)


def verify_source_matches_update(directory: Path, version: str, source_report: dict) -> None:
    inventory = signed_payload_inventory(directory / f"ChurchKit-{version}.churchkit-update")
    kind = release_kind(inventory.get("package", {}))
    if kind != report_release_kind(source_report):
        raise RuntimeError("The source report release kind differs from the signed application.")
    compare_source_inventory(inventory, directory / source_report["applicationSource"]["name"], version)
    if kind == "application-update":
        if source_report.get("componentSources", []):
            raise RuntimeError("An application-update release must not distribute component archives.")
        return
    # Validate the actual separately bundled executables, not only a copied
    # source manifest or a build folder that may have changed since packaging.
    with zipfile.ZipFile(directory / f"ChurchKit-{version}-Source.zip") as source:
        manifest = json.loads(source.read(f"ChurchKit-{version}-Source/tools/manifest.json"))
    with zipfile.ZipFile(directory / f"ChurchKit-{version}-Windows.zip") as binaries:
        tool_prefix = f"ChurchKit-{version}-Windows/resources/tools/"
        try:
            packaged_manifest = json.loads(binaries.read(tool_prefix + "manifest.json"))
        except KeyError as error:
            raise RuntimeError("The full release is missing its media tool manifest.") from error
        if packaged_manifest != manifest:
            raise RuntimeError("The packaged tool inventory differs from its corresponding-source inventory.")
        declared = {item["name"].lower() for tool in manifest["tools"] for item in tool["installedFiles"]}
        shipped = [name[len(tool_prefix):] for name in binaries.namelist() if name.startswith(tool_prefix) and not name.endswith("/")]
        if len({name.lower() for name in shipped}) != len(shipped):
            raise RuntimeError("The packaged tools contain duplicate or ambiguous filenames.")
        if any(name.lower().endswith((".exe", ".dll", ".pyd", ".node")) and name.lower() not in declared for name in shipped):
            raise RuntimeError("The full release contains an executable absent from its corresponding-source inventory.")
        for tool in manifest["tools"]:
            for item in tool["installedFiles"]:
                value = hashlib.sha256()
                try:
                    with binaries.open(tool_prefix + item["name"]) as stream:
                        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                            value.update(chunk)
                except KeyError as error:
                    raise RuntimeError("The full release is missing the source-identified tool: " + item["name"]) from error
                if value.hexdigest() != item["sha256"]:
                    raise RuntimeError("The full release tool differs from its corresponding-source identity: " + item["name"])


def package_assets(arguments: argparse.Namespace) -> dict:
    package = load_json(PROJECT / "package.json")
    kind = release_kind(package)
    version = package["version"]
    if not VERSION.fullmatch(version):
        raise RuntimeError("Use a stable three-part package version.")
    tag = arguments.tag or "v" + version
    if tag != "v" + version:
        raise RuntimeError("The release tag must exactly match package.json version.")
    commit = arguments.commit or os.environ.get("SOURCE_COMMIT")
    if not SHA.fullmatch(commit or ""):
        raise RuntimeError("The source commit must be a full 40-character Git SHA.")
    repository = release_destination(arguments.repo)
    release_commit = arguments.release_commit or (commit if repository == REPOSITORY else None)
    if not SHA.fullmatch(release_commit or ""):
        raise RuntimeError("Provide the destination repository commit with --release-commit; it need not expose private source history.")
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
    if kind == "full":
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
    if kind == "full":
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
    source_arguments = [sys.executable, "scripts/prepare-source-release.py", "prepare", "--output", str(output_dir), "--commit", commit]
    if arguments.component_source_dir:
        source_arguments.extend(["--component-source-dir", str(Path(arguments.component_source_dir).resolve())])
    source_report = command_json(source_arguments)
    if source_report.get("version") != version or source_report.get("commit") != commit or report_release_kind(source_report) != kind:
        raise RuntimeError("The source archive does not match the built application version and commit.")
    if kind == "application-update":
        verify_source_matches_update(output_dir, version, source_report)
    names = asset_names(version, source_report)
    assets = [{"name": name, "bytes": (output_dir / name).stat().st_size, "sha256": digest(output_dir / name)} for name in names]
    release_manifest = {
        "formatVersion": 1, "repository": repository, "sourceRepository": REPOSITORY, "tag": tag, "version": version,
        "releaseKind": kind,
        "commit": commit, "releaseCommit": release_commit, "releaseSequence": manifest["releaseSequence"], "baseRuntimeId": manifest["baseRuntimeId"],
        "keyId": manifest["keyId"], "payloadSha256": manifest["rawSha256"], "publishedAt": manifest["publishedAt"], "assets": assets,
    }
    write_json(output_dir / "release-manifest.json", release_manifest)
    checksum_names = names + ["release-manifest.json"]
    checksums = "".join(digest(output_dir / name) + "  " + name + "\n" for name in checksum_names)
    (output_dir / "SHA256SUMS.txt").write_text(checksums, encoding="utf-8", newline="\n")
    source_url = f"https://github.com/{repository}/releases/download/{tag}/ChurchKit-{version}-Source.zip"
    availability_url = f"https://github.com/{repository}/releases/download/{tag}/SOURCE-AVAILABILITY.md"
    source_notes = f"\n\n## Source code\n\n[Application source and build instructions]({source_url}) · [Source availability and release scope]({availability_url}). Source downloads are provided alongside this release at no extra charge.\n"
    (output_dir / "RELEASE-NOTES.md").write_text(notes + source_notes, encoding="utf-8", newline="\n")
    if kind == "application-update":
        check_application_release_directory(output_dir, names)
    print(json.dumps({"output": str(output_dir), "tag": tag, "assets": assets}, indent=2), flush=True)
    return release_manifest


def github_json(endpoint: str, *, missing_ok: bool = False) -> dict | list | None:
    result = run(["gh", "api", endpoint], check=False)
    if result.returncode:
        if missing_ok and "HTTP 404" in result.stderr:
            return None
        raise RuntimeError(result.stderr.strip() or "The GitHub API request failed.")
    return json.loads(result.stdout)


CREATED_RELEASE_IDS: dict[tuple[str, str], int] = {}


def find_release(repository: str, tag: str, *, missing_ok: bool = False) -> dict | None:
    def checked(value: dict, release_id: int | None = None) -> dict:
        if not isinstance(value, dict) or value.get("tag_name") != tag or type(value.get("id")) is not int or value["id"] < 1 or type(value.get("draft")) is not bool:
            raise RuntimeError("GitHub returned an invalid release identity.")
        if release_id is not None and value["id"] != release_id:
            raise RuntimeError("The release identity changed during lookup.")
        return value

    created_id = CREATED_RELEASE_IDS.get((repository, tag))
    if created_id is not None:
        return checked(github_json(f"repos/{repository}/releases/{created_id}"), created_id)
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


def source_asset_names(version: str, report: dict) -> list[str]:
    if report.get("applicationSource", {}).get("name") != f"ChurchKit-{version}-Source.zip":
        raise RuntimeError("The source report has an unexpected application archive name.")
    names = [f"ChurchKit-{version}-Source.zip", "source-release.json", "SOURCE-AVAILABILITY.md"]
    if report_release_kind(report) == "application-update" and report.get("componentSources", []):
        raise RuntimeError("An application-update release must not distribute component archives.")
    for component in report.get("componentSources", []):
        name = component.get("name", "")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*\.zip", name) or name in names:
            raise RuntimeError("The source report contains an unsafe or duplicate component archive name.")
        names.append(name)
    return names


def asset_names(version: str, source_report: dict) -> list[str]:
    names = [] if report_release_kind(source_report) == "application-update" else [f"ChurchKit-{version}-Windows.zip", f"ChurchKit-{version}-Upgrade-from-0.3.0.zip"]
    names += [f"ChurchKit-{version}.churchkit-update", f"ChurchKit-{version}.churchkit-update.json"] + source_asset_names(version, source_report)
    if len({name.lower() for name in names}) != len(names):
        raise RuntimeError("Binary and source asset names must be distinct.")
    return names


def check_remote_assets(release: dict, descriptors: list[dict]) -> None:
    actual = {asset["name"]: asset for asset in release.get("assets", [])}
    for expected in descriptors:
        remote = actual.get(expected["name"])
        if not remote or remote.get("state") != "uploaded" or remote.get("size") != expected["bytes"]:
            raise RuntimeError("The release upload is incomplete: " + expected["name"])
        if remote.get("digest") and remote["digest"] != "sha256:" + expected["sha256"]:
            raise RuntimeError("The uploaded asset checksum does not match: " + expected["name"])


def verify_existing_asset(repository: str, tag: str, asset: dict, expected: dict) -> None:
    check_remote_assets({"assets": [asset]}, [expected])
    if not asset.get("digest"):
        with tempfile.TemporaryDirectory(prefix="churchkit-asset-check-") as temporary:
            run(["gh", "release", "download", tag, "--repo", repository, "--pattern", expected["name"], "--dir", temporary])
            file = Path(temporary) / expected["name"]
            regular_file(file)
            if digest(file) != expected["sha256"]:
                raise RuntimeError("An existing release asset has different bytes: " + expected["name"])


def publish_assets(arguments: argparse.Namespace) -> dict:
    directory = Path(arguments.directory or PROJECT / "dist/release").resolve()
    repository = release_destination(arguments.repo)
    manifest = load_json(directory / "release-manifest.json")
    version = manifest.get("version", "")
    if not VERSION.fullmatch(version) or manifest.get("tag") != "v" + version or manifest.get("repository") != repository or not SHA.fullmatch(manifest.get("commit") or ""):
        raise RuntimeError("The release manifest needs a matching stable tag, repository, and exact source commit.")
    tag, commit = manifest["tag"], manifest["commit"]
    release_commit = manifest.get("releaseCommit") or (commit if repository == REPOSITORY else None)
    if not SHA.fullmatch(release_commit or "") or manifest.get("sourceRepository", REPOSITORY) != REPOSITORY:
        raise RuntimeError("The release must identify its source repository and destination tag commit.")
    destination = github_json(f"repos/{repository}")
    if destination.get("private") is not False or destination.get("archived") is not False:
        raise RuntimeError("The app uses unauthenticated updates. Publish to an active public releases repository, even when development is private.")
    source_report = load_json(directory / "source-release.json")
    source_check = command_json([sys.executable, "scripts/prepare-source-release.py", "check", "--directory", str(directory), "--commit", commit])
    if source_check.get("verified") is not True or source_check.get("version") != version or source_check.get("commit") != commit:
        raise RuntimeError("The source release must verify before any binary release is published.")
    kind = report_release_kind(source_check)
    if report_release_kind(source_report) != kind or report_release_kind(manifest) != kind:
        raise RuntimeError("The release kind does not match its verified source snapshot.")
    names = asset_names(version, source_report)
    if kind == "application-update":
        check_application_release_directory(directory, names)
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
    verify_source_matches_update(directory, version, source_report)
    extra_names = ["release-manifest.json", "SHA256SUMS.txt"]
    expected_checksums = "".join(digest(directory / name) + "  " + name + "\n" for name in names + ["release-manifest.json"])
    if (directory / "SHA256SUMS.txt").read_text(encoding="utf-8") != expected_checksums:
        raise RuntimeError("The release checksum list does not match the packaged assets.")
    descriptors = manifest["assets"] + [{"name": name, "bytes": (directory / name).stat().st_size, "sha256": digest(directory / name)} for name in extra_names]
    notes = directory / "RELEASE-NOTES.md"
    if not notes.is_file() or not notes.read_text(encoding="utf-8").strip():
        raise RuntimeError("Release notes are required before publication.")
    existing = find_release(repository, tag, missing_ok=True)
    if kind == "application-update" and existing:
        check_application_remote_scope(existing, names + extra_names, complete=not existing["draft"])
    require_remote_tag(repository, tag, release_commit, arguments.allow_create_tag)
    if existing and not existing["draft"]:
        # Published releases are immutable to this script, including retries.
        required = set(names + extra_names)
        if not required.issubset({asset["name"] for asset in existing.get("assets", [])}):
            raise RuntimeError("The existing published release is incomplete; it will not be overwritten.")
        with tempfile.TemporaryDirectory(prefix="churchkit-published-") as temporary:
            run(["gh", "release", "download", tag, "--repo", repository, "--pattern", "release-manifest.json", "--pattern", f"ChurchKit-{version}.churchkit-update", "--dir", temporary])
            remote_manifest = load_json(Path(temporary) / "release-manifest.json")
            if remote_manifest != manifest:
                raise RuntimeError("This version was published from different content. Use a new release version.")
            for descriptor in descriptors:
                asset = next((item for item in existing.get("assets", []) if item.get("name") == descriptor["name"]), {})
                verify_existing_asset(repository, tag, asset, descriptor)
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
        for asset in existing.get("assets", []):
            expected = next(item for item in descriptors if item["name"] == asset["name"])
            verify_existing_asset(repository, tag, asset, expected)
    else:
        # Creating through REST returns the immutable release ID immediately.
        # GitHub's list/tag endpoints can temporarily omit newly created drafts.
        # Keep all subsequent checks tied to this exact ID rather than trusting
        # eventual consistency of draft listing.
        created = run(["gh", "api", "--method", "POST", f"repos/{repository}/releases",
                       "-f", "tag_name=" + tag, "-f", "name=ChurchKit " + version,
                       "-F", "draft=true", "-f", "body=" + notes.read_text(encoding="utf-8")])
        response = json.loads(created.stdout)
        if response.get("tag_name") != tag or type(response.get("id")) is not int or response.get("draft") is not True:
            raise RuntimeError("GitHub did not confirm the identity of the new draft release.")
        CREATED_RELEASE_IDS[(repository, tag)] = response["id"]
        existing = find_release(repository, tag)

    def require_draft() -> dict:
        current = find_release(repository, tag)
        if current["id"] != existing["id"] or not current["draft"]:
            raise RuntimeError("The release is no longer the same draft; it may have been published by another process.")
        if {item["name"] for item in current.get("assets", [])} - set(names + extra_names):
            raise RuntimeError("The draft gained unexpected assets; publication was stopped.")
        if kind == "application-update":
            check_application_remote_scope(current, names + extra_names)
        return current

    for descriptor in descriptors:
        name = descriptor["name"]
        current = require_draft()
        present = next((item for item in current.get("assets", []) if item.get("name") == name), None)
        if present:
            verify_existing_asset(repository, tag, present, descriptor)
            continue
        print("Uploading draft asset: " + name, flush=True)
        # Never overwrite or demote an existing release, including during a
        # concurrent retry. A name collision stops the upload for review.
        run(["gh", "release", "upload", tag, str(directory / name), "--repo", repository])
    uploaded = require_draft()
    if kind == "application-update":
        check_application_remote_scope(uploaded, names + extra_names, complete=True)
    check_remote_assets(uploaded, descriptors)
    # GitHub may omit an asset digest. New uploads need the same byte-level
    # verification as reused draft assets before the release becomes public.
    for descriptor in descriptors:
        asset = next(item for item in uploaded["assets"] if item["name"] == descriptor["name"])
        verify_existing_asset(repository, tag, asset, descriptor)
    require_remote_tag(repository, tag, release_commit, False)
    final_draft = require_draft()
    if kind == "application-update":
        check_application_remote_scope(final_draft, names + extra_names, complete=True)
    run(["gh", "release", "edit", tag, "--repo", repository, "--draft=false", "--prerelease=false", "--latest", "--verify-tag"])
    print(f"Published https://github.com/{repository}/releases/tag/{tag}", flush=True)
    return {"published": True, "alreadyPublished": False, "tag": tag}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    package = commands.add_parser("package", help="Validate and ZIP the already signed Windows build")
    for argument in ["tag", "notes", "commit", "app-dir", "update", "output-dir", "repo", "release-commit", "component-source-dir"]:
        package.add_argument("--" + argument)
    publish = commands.add_parser("publish", help="Upload verified assets as a draft, then publish")
    publish.add_argument("--directory")
    publish.add_argument("--repo")
    publish.add_argument("--allow-create-tag", action="store_true", help="For an intentional manual release; never moves an existing tag")
    arguments = parser.parse_args()
    try:
        if arguments.command == "package":
            package_assets(arguments)
        else:
            publish_assets(arguments)
    except (OSError, ValueError, KeyError, RuntimeError, zipfile.BadZipFile) as error:
        print("Release failed: " + str(error), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
