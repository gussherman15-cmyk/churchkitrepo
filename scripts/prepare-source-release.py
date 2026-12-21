#!/usr/bin/env python3
"""Create exact application source snapshots and verify bundled source assets.

SPDX-License-Identifier: GPL-3.0-or-later
Copyright (C) 2026 ChurchKit contributors.

This validates provenance/inventory consistency, not legal or semantic completeness.
It never downloads, executes, or extracts a third-party source archive.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile


PROJECT = Path(__file__).resolve().parents[1]
SCHEMA = 1
SHA256 = re.compile(r"^[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SOURCE_ROOTS = {".github", "bootstrap", "build", "desktop", "docs", "native", "public",
                "release-notes", "scripts", "server", "test", "tools", "updater", "validation"}
ROOT_FILES = {".gitignore", ".gitattributes", "package.json", "package-lock.json",
              "LICENSE", "COPYING", "NOTICE", "README.md", "THIRD-PARTY-NOTICES.md",
              "UPDATE-GUIDE.md", "VALIDATION.md", "LICENSING.md", "CORRESPONDING-SOURCE.md",
              "BUILDING-FROM-SOURCE.md"}
REQUIRED = {"LICENSE", "LICENSING.md", "CORRESPONDING-SOURCE.md", "BUILDING-FROM-SOURCE.md",
            "THIRD-PARTY-NOTICES.md", "package.json", "package-lock.json",
            "desktop/main.cjs", "bootstrap/loader.cjs", "server/index.cjs",
            "tools/manifest.json", "tools/source-manifest.json"}
RESERVED = "SOURCE-RELEASE.json"
RELEASE_KINDS = {"full", "application-update"}
BINARY_SUFFIXES = (".exe", ".dll", ".pyd", ".node", ".so", ".dylib", ".wasm", ".com", ".a", ".lib", ".o", ".obj", ".class",
                   ".zip", ".7z", ".rar", ".tar", ".gz", ".bz2", ".xz", ".zst")


def release_kind(package: dict) -> str:
    distribution = package.get("churchkitDistribution", {})
    if not isinstance(distribution, dict):
        raise ValueError("Invalid application distribution metadata.")
    kind = distribution.get("releaseKind", "full")
    if not isinstance(kind, str) or kind not in RELEASE_KINDS:
        raise ValueError("Unsupported release kind.")
    return kind


def binary_format(data: bytes) -> str | None:
    signatures = ((b"MZ", "PE"), (b"\x7fELF", "ELF"), (b"\xfe\xed\xfa\xce", "Mach-O"),
                  (b"\xce\xfa\xed\xfe", "Mach-O"), (b"\xfe\xed\xfa\xcf", "Mach-O"),
                  (b"\xcf\xfa\xed\xfe", "Mach-O"), (b"\xca\xfe\xba\xbe", "Mach-O"),
                  (b"\xbe\xba\xfe\xca", "Mach-O"), (b"\xca\xfe\xba\xbf", "Mach-O"),
                  (b"\xbf\xba\xfe\xca", "Mach-O"), (b"\x00asm", "WebAssembly"), (b"!<arch>\n", "ar"),
                  (b"PK\x03\x04", "ZIP"), (b"PK\x05\x06", "ZIP"), (b"PK\x07\x08", "ZIP"),
                  (b"\x1f\x8b", "gzip"), (b"7z\xbc\xaf\x27\x1c", "7z"), (b"Rar!\x1a\x07", "RAR"),
                  (b"BZh", "bzip2"), (b"\xfd7zXZ\x00", "xz"), (b"\x28\xb5\x2f\xfd", "zstd"))
    for signature, name in signatures:
        if data.startswith(signature):
            return name
    return "tar" if data[257:262] == b"ustar" else None


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def safe_path(name: str) -> str:
    if not isinstance(name, str) or not name or "\\" in name or "\x00" in name:
        raise ValueError("Invalid archive path.")
    value = PurePosixPath(name)
    if value.is_absolute() or any(x in {"", ".", ".."} for x in name.split("/")) or ":" in name:
        raise ValueError("Unsafe archive path: " + name)
    return name


def source_path(name: str) -> bool:
    safe_path(name)
    parts = PurePosixPath(name).parts
    lower = name.lower()
    if lower.startswith(("native/target/", "native/desktop/gen/")):
        return False
    if any(x.lower() in {".git", "node_modules", "dist", "__pycache__", "release-private",
                         ".downloads", ".cache", ".pytest_cache"} for x in parts):
        return False
    if any(x.lower().startswith(".env") for x in parts):
        return False
    if lower.endswith(BINARY_SUFFIXES + (".pem", ".key", ".p12", ".pfx", ".log", ".pyc")) or re.search(r"\.so(?:\.\d+)+$", lower):
        return False
    if len(parts) == 1:
        return name in ROOT_FILES
    return parts[0] in SOURCE_ROOTS


def git(project: Path, *arguments: str) -> bytes:
    result = subprocess.run(["git", "-C", str(project), *arguments], check=False,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        raise ValueError("Git source snapshot failed: " + result.stderr.decode("utf-8", "replace").strip())
    return result.stdout


def snapshot(project: Path, commit: str | None, worktree: bool) -> tuple[str, dict[str, bytes]]:
    resolved = git(project, "rev-parse", "--verify", (commit or "HEAD") + "^{commit}").decode().strip()
    if not COMMIT.fullmatch(resolved):
        raise ValueError("The source commit must resolve to a full 40-character Git SHA.")
    files: dict[str, bytes] = {}
    if worktree:
        names = git(project, "ls-files", "--cached", "--others", "--exclude-standard", "-z").decode().split("\0")
        for name in sorted(set(filter(None, names))):
            if not source_path(name):
                continue
            path = project / name
            if not path.exists():
                continue
            if path.is_symlink() or not path.is_file():
                raise ValueError("Source snapshots require regular files: " + name)
            files[name] = path.read_bytes()
    else:
        # Export an exact tree, without reading private history or untracked files.
        archive = git(project, "archive", "--format=tar", resolved)
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as source:
            for entry in source.getmembers():
                if entry.isdir():
                    continue
                name = entry.name
                if not source_path(name):
                    continue
                if not entry.isfile():
                    raise ValueError("Source snapshots require regular files: " + name)
                files[name] = source.extractfile(entry).read()
        tree = git(project, "ls-tree", "-r", resolved).decode()
        if any(line.startswith("160000 ") for line in tree.splitlines()):
            raise ValueError("Git submodules need explicit source inclusion before a release.")
    missing = sorted(REQUIRED - files.keys())
    if missing:
        raise ValueError("Source snapshot is missing required files: " + ", ".join(missing))
    if RESERVED in files:
        raise ValueError("Reserved generated source filename already exists.")
    package = json.loads(files["package.json"])
    if package.get("license") != "GPL-3.0-or-later":
        raise ValueError("The source snapshot must declare GPL-3.0-or-later in package.json.")
    if not VERSION.fullmatch(str(package.get("version", ""))):
        raise ValueError("The source version must be a stable three-part version.")
    if files["LICENSE"] != files.get("tools/licenses/GPL-3.0.txt"):
        raise ValueError("LICENSE must contain the complete preserved GPLv3 text.")
    if release_kind(package) == "application-update":
        for name, value in files.items():
            if binary_format(value):
                raise ValueError("An application-update source snapshot cannot include a native executable or archive: " + name)
    return resolved, files


def inventory(files: dict[str, bytes]) -> list[dict]:
    return [{"path": name, "bytes": len(value), "sha256": digest(value)} for name, value in sorted(files.items())]


def write_zip(path: Path, files: dict[str, bytes]) -> None:
    # Fixed metadata makes the archive independent of checkout time/host timezone.
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, value in sorted(files.items()):
            entry = zipfile.ZipInfo(safe_path(name), (2026, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(entry, value)


def zip_entries(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    entries = {}
    folded = set()
    for info in archive.infolist():
        if info.is_dir():
            continue
        name = safe_path(info.filename)
        if name.casefold() in folded:
            raise ValueError("Duplicate/case-conflicting ZIP entry: " + name)
        folded.add(name.casefold())
        mode = (info.external_attr >> 16) & 0o170000
        if mode not in {0, stat.S_IFREG} or info.flag_bits & 1:
            raise ValueError("Source ZIP must contain unencrypted regular files: " + name)
        if info.file_size > 256 * 1024 * 1024:
            raise ValueError("Unreasonably large individual source file: " + name)
        entries[name] = info
    if sum(info.file_size for info in entries.values()) > 8 * 1024**3:
        raise ValueError("Source ZIP exceeds the verifier's size limit.")
    return entries


def verify_inventory(archive: zipfile.ZipFile, files: list[dict], excluded: str) -> dict[str, dict]:
    entries = zip_entries(archive)
    table = {}
    if not isinstance(files, list) or not files:
        raise ValueError("Source inventory must contain actual files.")
    for item in files:
        name = safe_path(item["path"])
        if name in table or name == excluded:
            raise ValueError("Duplicate or reserved inventory path: " + name)
        if not SHA256.fullmatch(str(item.get("sha256", ""))) or not isinstance(item.get("bytes"), int):
            raise ValueError("Invalid source file digest/size: " + name)
        info = entries.get(name)
        if info is None or info.file_size != item["bytes"]:
            raise ValueError("Missing or changed source file: " + name)
        if digest(archive.read(name)) != item["sha256"]:
            raise ValueError("Source file checksum mismatch: " + name)
        table[name] = item
    if set(entries) != set(table) | {excluded}:
        raise ValueError("The source inventory must account for every file in the ZIP.")
    return table


def binary_map(items: list[dict]) -> dict[str, str]:
    if not isinstance(items, list) or not items:
        raise ValueError("Source provenance needs exact binary identities.")
    result = {}
    for item in items:
        name = safe_path(item["name"])
        if "/" in name or name in result or not SHA256.fullmatch(str(item.get("sha256", ""))):
            raise ValueError("Invalid or duplicate binary identity.")
        result[name] = item["sha256"]
    return result


def verify_component(component: dict, directory: Path) -> dict:
    spec = component.get("sourceBundle")
    if not isinstance(spec, dict):
        needed = ", ".join(x["id"] for x in component.get("requiredMaterials", []))
        raise ValueError("Missing complete source bundle; required materials: " + needed)
    name = safe_path(spec.get("file", ""))
    if "/" in name or not name.lower().endswith(".zip"):
        raise ValueError("Component source asset must be a ZIP filename.")
    path = directory / name
    if path.is_symlink() or not path.is_file():
        raise ValueError("Missing source asset: " + name)
    if not SHA256.fullmatch(str(spec.get("sha256", ""))) or path.stat().st_size != spec.get("bytes"):
        raise ValueError("Invalid source asset digest/size: " + name)
    if file_digest(path) != spec["sha256"]:
        raise ValueError("Source asset checksum mismatch: " + name)
    with zipfile.ZipFile(path) as archive:
        entries = zip_entries(archive)
        if "CORRESPONDING-SOURCE.json" not in entries:
            raise ValueError("Component source asset has no CORRESPONDING-SOURCE.json inventory.")
        manifest = json.loads(archive.read("CORRESPONDING-SOURCE.json"))
        if manifest.get("schemaVersion") != SCHEMA or manifest.get("component") != component["id"]:
            raise ValueError("Component source inventory identity mismatch.")
        if manifest.get("version") != component["version"]:
            raise ValueError("Component source version does not match the binary version.")
        if binary_map(manifest.get("binaryFiles")) != binary_map(component["binaryFiles"]):
            raise ValueError("Component source inventory is for different binary hashes.")
        table = verify_inventory(archive, manifest.get("files"), "CORRESPONDING-SOURCE.json")
        materials = manifest.get("materials")
        required = component.get("requiredMaterials")
        if not isinstance(materials, list) or not required:
            raise ValueError("Actual source/build material coverage is required.")
        by_id = {}
        for material in materials:
            identifier = material.get("id")
            if not identifier or identifier in by_id:
                raise ValueError("Duplicate or missing material identifier.")
            by_id[identifier] = material
            if not str(material.get("revision", "")).strip():
                raise ValueError("Missing exact revision for " + identifier)
            if not str(material.get("origin", "")).startswith("https://"):
                raise ValueError("Missing HTTPS source provenance for " + identifier)
            for field in ["paths", "licensePaths", "buildPaths"]:
                paths = material.get(field)
                if not isinstance(paths, list) or not paths:
                    raise ValueError("Missing " + field + " for " + identifier)
                for item in paths:
                    safe_path(item)
                    if item not in table or table[item]["bytes"] <= 0:
                        raise ValueError("Material references missing/empty files: " + item)
            if not set(material["paths"]) - set(material["licensePaths"]) - set(material["buildPaths"]):
                raise ValueError("Material needs source files in addition to notices/build files: " + identifier)
        for item in required:
            if item["id"] not in by_id:
                raise ValueError("Source bundle lacks required material: " + item["id"])
            revision = item.get("revision")
            if revision and by_id[item["id"]]["revision"] != revision:
                raise ValueError("Source material revision mismatch: " + item["id"])
    return {"name": name, "bytes": spec["bytes"], "sha256": spec["sha256"], "component": component["id"]}


def component_report(tool_manifest: dict, source_manifest: dict, directory: Path,
                     app_dir: Path | None = None) -> tuple[list[dict], list[str]]:
    if source_manifest.get("schemaVersion") != SCHEMA:
        raise ValueError("Unsupported tool source manifest schema.")
    expected = {}
    versions = {}
    for tool in tool_manifest["tools"]:
        if "GPL" in tool.get("license", ""):
            for name, sha in binary_map(tool["installedFiles"]).items():
                expected[name] = sha
                versions[name] = tool["version"]
    covered = {}
    assets, problems = [], []
    components = source_manifest.get("components")
    if not isinstance(components, list):
        raise ValueError("Tool source inventory must list its components.")
    ids = set()
    for component in components:
        identifier = component.get("id", "unknown")
        if identifier in ids:
            raise ValueError("Duplicate source component: " + identifier)
        ids.add(identifier)
        for name, sha in binary_map(component["binaryFiles"]).items():
            if name in covered or expected.get(name) != sha or component["version"] != versions.get(name):
                raise ValueError("Tool source inventory does not match the pinned binary: " + name)
            covered[name] = sha
            if app_dir is not None:
                binary = app_dir / "resources" / "tools" / name
                if not binary.is_file() or file_digest(binary) != sha:
                    problems.append(identifier + ": packaged binary missing or changed: " + name)
        try:
            assets.append(verify_component(component, directory))
        except (ValueError, KeyError, TypeError, zipfile.BadZipFile, OSError) as error:
            problems.append(identifier + ": " + str(error))
    if covered != expected:
        raise ValueError("Every pinned GPL executable needs a source inventory entry.")
    if len({asset["name"].casefold() for asset in assets}) != len(assets):
        raise ValueError("Each component source asset must have a distinct filename.")
    return assets, problems


def prepare(arguments: argparse.Namespace) -> dict:
    project = Path(arguments.project).resolve()
    commit, files = snapshot(project, arguments.commit, arguments.worktree)
    package = json.loads(files["package.json"])
    version = package["version"]
    kind = release_kind(package)
    prefix = "ChurchKit-" + version + "-Source"
    source_dir = Path(arguments.component_source_dir or arguments.output).resolve()
    assets, problems = ([], []) if kind == "application-update" else component_report(
        json.loads(files["tools/manifest.json"]), json.loads(files["tools/source-manifest.json"]), source_dir)
    source_info = {"schemaVersion": SCHEMA, "version": version, "commit": commit,
                   "releaseKind": kind,
                   "snapshot": "worktree-preview" if arguments.worktree else "git-commit",
                   "license": "GPL-3.0-or-later", "files": inventory(files)}
    output = Path(arguments.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="churchkit-source-") as temporary:
        stage = Path(temporary)
        name = prefix + ".zip"
        contents = {prefix + "/" + key: value for key, value in files.items()}
        contents[prefix + "/" + RESERVED] = json_bytes(source_info)
        write_zip(stage / name, contents)
        application = {"name": name, "bytes": (stage / name).stat().st_size,
                       "sha256": file_digest(stage / name)}
        report = {"schemaVersion": SCHEMA, "version": version, "commit": commit,
                  "releaseKind": kind,
                  "snapshot": source_info["snapshot"], "applicationSource": application,
                  "componentSources": assets, "complete": not problems and not arguments.worktree,
                  "unresolved": problems}
        text = "# Source for ChurchKit " + version + "\n\n"
        text += "Application source, licence and build instructions: [" + name + "](" + name + ").\n\n"
        text += "Source commit: `" + commit + "`. SHA-256: `" + application["sha256"] + "`.\n\n"
        if kind == "application-update":
            text += "This release contains a signed application update for an existing compatible ChurchKit installation. It does not distribute Electron, Windows/bridge packages, media executables or component source ZIPs. Existing runtime and media tools are reused. The preserved optional-tool source inventory remains incomplete and must be satisfied before a full bundled release.\n\n"
        for asset in assets:
            text += "- " + asset["component"] + ": [" + asset["name"] + "](" + asset["name"] + ").\n"
        if arguments.worktree:
            text += "\nThis is an uncommitted worktree preview and must not accompany a published binary release.\n"
        if problems:
            text += "\n## Incomplete third-party source provision\n\nDo not publish a bundled binary release until these materials are supplied and verified:\n\n"
            text += "".join("- " + item + "\n" for item in problems)
        else:
            text += "\nProvide these source assets with equivalent download access, without an additional charge, beside the matching binaries. Keep them available while distributing those binaries.\n"
        text += "\nSource recipients retain the applicable GPL redistribution rights. See LICENSING.md and CORRESPONDING-SOURCE.md inside the application source.\n"
        (stage / "SOURCE-AVAILABILITY.md").write_text(text, encoding="utf-8", newline="\n")
        report["availabilityNotice"] = {"name": "SOURCE-AVAILABILITY.md", "bytes": (stage / "SOURCE-AVAILABILITY.md").stat().st_size,
                                         "sha256": file_digest(stage / "SOURCE-AVAILABILITY.md")}
        (stage / "source-release.json").write_bytes(json_bytes(report))
        for asset in assets:
            if asset["name"] in {name, "source-release.json", "SOURCE-AVAILABILITY.md"}:
                raise ValueError("Component source asset conflicts with a generated filename.")
            shutil.copyfile(source_dir / asset["name"], stage / asset["name"])
        for file in stage.iterdir():
            target = output / file.name
            if target.exists() and target.read_bytes() != file.read_bytes():
                raise ValueError("Refusing to replace different source asset: " + str(target))
        for file in stage.iterdir():
            shutil.copyfile(file, output / file.name)
    return {"directory": str(output), **report}


def check(arguments: argparse.Namespace) -> dict:
    directory = Path(arguments.directory).resolve()
    report = json.loads((directory / "source-release.json").read_text(encoding="utf-8"))
    if report.get("schemaVersion") != SCHEMA or report.get("snapshot") != "git-commit":
        raise ValueError("Publishing requires a committed source snapshot, not a worktree preview.")
    if not COMMIT.fullmatch(str(report.get("commit", ""))):
        raise ValueError("Source report lacks an exact source commit.")
    if arguments.commit and report["commit"] != arguments.commit:
        raise ValueError("The source snapshot does not match the binary release commit.")
    version = report.get("version", "")
    if not VERSION.fullmatch(str(version)):
        raise ValueError("Invalid source release version.")
    prefix = "ChurchKit-" + version + "-Source"
    for key in ["applicationSource", "availabilityNotice"]:
        item = report[key]
        name = safe_path(item["name"])
        if "/" in name or (directory / name).is_symlink():
            raise ValueError("Invalid source release asset path.")
        file = directory / name
        if not file.is_file() or file.stat().st_size != item["bytes"] or file_digest(file) != item["sha256"]:
            raise ValueError("Source release asset missing or changed: " + name)
    if report["applicationSource"]["name"] != prefix + ".zip":
        raise ValueError("Application source asset name/version mismatch.")
    with zipfile.ZipFile(directory / report["applicationSource"]["name"]) as archive:
        entries = zip_entries(archive)
        record_name = prefix + "/" + RESERVED
        record = json.loads(archive.read(record_name))
        if any(record.get(k) != report[k] for k in ["schemaVersion", "version", "commit", "snapshot"]):
            raise ValueError("Source archive metadata does not match its release manifest.")
        file_inventory = [{**item, "path": prefix + "/" + safe_path(item["path"])} for item in record["files"]]
        verify_inventory(archive, file_inventory, record_name)
        names = {entry[len(prefix) + 1:] for entry in entries if entry.startswith(prefix + "/")}
        if not REQUIRED <= names or any(not source_path(name) for name in names - {RESERVED}):
            raise ValueError("Application archive contains excluded files or lacks required source files.")
        read = lambda name: archive.read(prefix + "/" + name)
        package = json.loads(read("package.json"))
        kind = release_kind(package)
        if report.get("releaseKind", "full") != kind or record.get("releaseKind", "full") != kind:
            raise ValueError("The source report release kind does not match the committed application metadata.")
        if package.get("version") != version or package.get("license") != "GPL-3.0-or-later":
            raise ValueError("Application source licence/version mismatch.")
        if read("LICENSE") != read("tools/licenses/GPL-3.0.txt"):
            raise ValueError("The complete GPL text is not preserved.")
        if kind == "application-update":
            for name in names - {RESERVED}:
                if binary_format(read(name)):
                    raise ValueError("An application-update source snapshot contains a native executable or archive: " + name)
            assets, problems = [], []
        else:
            assets, problems = component_report(json.loads(read("tools/manifest.json")),
                                                json.loads(read("tools/source-manifest.json")), directory,
                                                Path(arguments.app_dir).resolve() if arguments.app_dir else None)
    if report.get("componentSources") != assets:
        raise ValueError("Component source assets do not match the application snapshot inventory.")
    if problems:
        raise ValueError("Bundled source distribution is incomplete:\n- " + "\n- ".join(problems))
    if report.get("complete") is not True or report.get("unresolved"):
        raise ValueError("Source preparation reported unresolved materials.")
    return {"verified": True, "version": version, "commit": report["commit"],
            "releaseKind": kind,
            "applicationSource": report["applicationSource"], "componentSources": assets,
            "scope": "Archive and provenance consistency; semantic source completeness requires review."}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    prepare_parser = commands.add_parser("prepare", help="Prepare source assets; report unresolved third-party materials")
    prepare_parser.add_argument("--project", default=str(PROJECT))
    prepare_parser.add_argument("--commit")
    prepare_parser.add_argument("--worktree", action="store_true", help="Create a non-publishable preview of approved working source files")
    prepare_parser.add_argument("--output", required=True)
    prepare_parser.add_argument("--component-source-dir")
    check_parser = commands.add_parser("check", help="Fail unless the committed source assets and component inventories verify")
    check_parser.add_argument("--directory", required=True)
    check_parser.add_argument("--commit")
    check_parser.add_argument("--app-dir")
    arguments = parser.parse_args()
    try:
        if arguments.command == "prepare" and arguments.worktree and arguments.commit:
            raise ValueError("Choose an exact commit or a worktree preview, not both.")
        result = prepare(arguments) if arguments.command == "prepare" else check(arguments)
        print(json.dumps(result, indent=2))
    except (ValueError, KeyError, TypeError, OSError, zipfile.BadZipFile) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
