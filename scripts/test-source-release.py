#!/usr/bin/env python3
"""Regression checks for source delivery integrity and private-file exclusions."""

import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location("source_release", Path(__file__).with_name("prepare-source-release.py"))
SOURCE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SOURCE)


class SourceReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="churchkit-source-tests-")
        self.root = Path(self.temporary.name)
        self.project = self.root / "project"
        self.project.mkdir()
        self.binary = b"fixture binary; not executable"
        self.component = {
            "id": "fixture", "version": "1.0", "binaryFiles": [{"name": "fixture.exe", "sha256": SOURCE.digest(self.binary)}],
            "requiredMaterials": [{"id": "fixture-source", "revision": "r1"}], "sourceBundle": None,
        }
        self.tool_manifest = {"tools": [{"name": "fixture.exe", "version": "1.0", "license": "GPL-3.0-or-later",
                                         "installedFiles": self.component["binaryFiles"]}]}
        self.source_manifest = {"schemaVersion": 1, "components": [self.component]}
        licence = (SOURCE.PROJECT / "LICENSE").read_bytes()
        for name in SOURCE.REQUIRED:
            self.write(name, b"Editable fixture source\n")
        self.write("LICENSE", licence)
        self.write("tools/licenses/GPL-3.0.txt", licence)
        self.write("package.json", SOURCE.json_bytes({"name": "churchkit", "version": "1.2.3", "license": "GPL-3.0-or-later"}))
        self.write("package-lock.json", SOURCE.json_bytes({"version": "1.2.3"}))
        self.write("tools/manifest.json", SOURCE.json_bytes(self.tool_manifest))
        self.save_manifest()
        self.git("init", "--quiet")
        self.git("config", "user.email", "source-test@example.invalid")
        self.git("config", "user.name", "Source release test")

    def tearDown(self):
        self.temporary.cleanup()

    def write(self, name, value):
        path = self.project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value)

    def save_manifest(self):
        self.write("tools/source-manifest.json", SOURCE.json_bytes(self.source_manifest))

    def git(self, *arguments):
        return subprocess.check_output(["git", "-C", str(self.project), *arguments], stderr=subprocess.PIPE).decode().strip()

    def commit(self):
        self.git("add", "--all")
        self.git("commit", "--quiet", "-m", "Fixture source snapshot")
        return self.git("rev-parse", "HEAD")

    def prepare(self, name="output", worktree=False):
        return SOURCE.prepare(argparse.Namespace(project=str(self.project), commit=None, worktree=worktree,
                                               output=str(self.root / name), component_source_dir=str(self.root)))

    def check(self, report, app_dir=None):
        return SOURCE.check(argparse.Namespace(directory=report["directory"], commit=report["commit"], app_dir=app_dir))

    def component_zip(self, change=None):
        files = {"src/main.c": b"int main(void) { return 0; }\n", "COPYING": b"GPL fixture licence\n",
                 "build.sh": b"#!/bin/sh\ncc src/main.c -o fixture\n"}
        metadata = {"schemaVersion": 1, "component": "fixture", "version": "1.0",
                    "binaryFiles": self.component["binaryFiles"],
                    "materials": [{"id": "fixture-source", "revision": "r1", "origin": "https://example.invalid/source/r1",
                                   "paths": ["src/main.c"], "licensePaths": ["COPYING"], "buildPaths": ["build.sh"]}],
                    "files": SOURCE.inventory(files)}
        if change:
            change(metadata, files)
        files["CORRESPONDING-SOURCE.json"] = SOURCE.json_bytes(metadata)
        path = self.root / "fixture-source.zip"
        SOURCE.write_zip(path, files)
        self.component["sourceBundle"] = {"file": path.name, "bytes": path.stat().st_size, "sha256": SOURCE.file_digest(path)}
        self.save_manifest()
        return path

    def test_source_snapshot_excludes_private_and_binary_files_and_git_history(self):
        for name in [".env", "release-private/publisher.pem", "tools/fixture.exe", "tools/fixture.node", "tools/binaries.zip", "node_modules/private/index.js",
                     "dist/private.txt", "scripts/__pycache__/secret.pyc", "unrelated/private.txt", "private-notes.md"]:
            self.write(name, b"PRIVATE_OR_BINARY_CONTENT")
        first = self.commit()
        self.write("desktop/main.cjs", b"modified editable source\n")
        second = self.commit()
        report = self.prepare()
        with zipfile.ZipFile(Path(report["directory"]) / report["applicationSource"]["name"]) as archive:
            names = archive.namelist()
            self.assertTrue(any(x.endswith("desktop/main.cjs") for x in names))
            self.assertFalse(any(".git/" in x or "node_modules" in x or x.endswith(".exe") for x in names))
            self.assertFalse(any(b"PRIVATE_OR_BINARY_CONTENT" in archive.read(x) for x in names))
            self.assertIn(second.encode(), archive.read("ChurchKit-1.2.3-Source/SOURCE-RELEASE.json"))
            self.assertNotIn(first.encode(), archive.read("ChurchKit-1.2.3-Source/SOURCE-RELEASE.json"))

    def test_missing_source_cannot_be_approved_by_boolean(self):
        self.component["complete"] = True
        self.save_manifest()
        self.commit()
        report = self.prepare()
        self.assertFalse(report["complete"])
        report_path = Path(report["directory"]) / "source-release.json"
        external = json.loads(report_path.read_text())
        external["complete"] = True
        external["unresolved"] = []
        report_path.write_bytes(SOURCE.json_bytes(external))
        with self.assertRaisesRegex(ValueError, "Missing complete source bundle"):
            self.check(report)

    def test_matching_source_assets_are_verified_and_deterministic(self):
        self.component_zip()
        self.commit()
        first = self.prepare("first")
        second = self.prepare("second")
        self.assertEqual(first["applicationSource"], second["applicationSource"])
        app = self.root / "app"
        (app / "resources/tools").mkdir(parents=True)
        (app / "resources/tools/fixture.exe").write_bytes(self.binary)
        self.assertTrue(self.check(first, str(app))["verified"])
        (app / "resources/tools/fixture.exe").write_bytes(b"different binary")
        with self.assertRaisesRegex(ValueError, "packaged binary missing or changed"):
            self.check(first, str(app))

    def test_source_for_different_binary_is_rejected(self):
        self.component_zip(lambda metadata, files: metadata.update(binaryFiles=[{"name": "fixture.exe", "sha256": "0" * 64}]))
        with self.assertRaisesRegex(ValueError, "different binary hashes"):
            SOURCE.verify_component(self.component, self.root)

    def test_source_payload_tampering_is_rejected(self):
        self.component_zip(lambda metadata, files: files.update({"src/main.c": b"altered after inventory"}))
        with self.assertRaisesRegex(ValueError, "changed source file|checksum mismatch"):
            SOURCE.verify_component(self.component, self.root)

    def test_empty_build_claim_is_rejected(self):
        self.component_zip(lambda metadata, files: metadata["materials"][0].update(buildPaths=[]))
        with self.assertRaisesRegex(ValueError, "Missing buildPaths"):
            SOURCE.verify_component(self.component, self.root)

    def test_worktree_preview_cannot_be_published(self):
        self.component_zip()
        self.commit()
        self.write("desktop/main.cjs", b"uncommitted changes\n")
        report = self.prepare(worktree=True)
        self.assertEqual(report["snapshot"], "worktree-preview")
        with self.assertRaisesRegex(ValueError, "not a worktree preview"):
            self.check(report)

    def application_update(self):
        package = json.loads((self.project / "package.json").read_bytes())
        package["churchkitDistribution"] = {"releaseKind": "application-update"}
        self.write("package.json", SOURCE.json_bytes(package))

    def test_application_update_supplies_application_source_without_claiming_missing_tool_sources(self):
        self.application_update()
        self.commit()
        report = self.prepare()
        self.assertTrue(report["complete"])
        self.assertEqual(report["releaseKind"], "application-update")
        self.assertEqual(report["componentSources"], [])
        self.assertEqual(self.check(report)["releaseKind"], "application-update")
        with zipfile.ZipFile(Path(report["directory"]) / report["applicationSource"]["name"]) as archive:
            manifest = json.loads(archive.read("ChurchKit-1.2.3-Source/tools/source-manifest.json"))
            self.assertIsNone(manifest["components"][0]["sourceBundle"])
        self.assertIn("does not distribute", (Path(report["directory"]) / "SOURCE-AVAILABILITY.md").read_text())

    def test_report_mode_cannot_switch_the_committed_distribution_scope(self):
        for update in [False, True]:
            with self.subTest(application_update=update):
                if update:
                    self.application_update()
                self.commit()
                report = self.prepare("scope-" + str(update))
                changed = json.loads((Path(report["directory"]) / "source-release.json").read_bytes())
                changed.update(releaseKind="full" if update else "application-update", complete=True, unresolved=[])
                (Path(report["directory"]) / "source-release.json").write_bytes(SOURCE.json_bytes(changed))
                with self.assertRaisesRegex(ValueError, "release kind"):
                    self.check(report)

    def test_application_source_rejects_renamed_native_executables_and_archives(self):
        self.application_update()
        for index, content in enumerate([b"MZ" + b"\x00" * 128, b"\x7fELF" + b"\x00" * 128, b"PK\x03\x04" + b"\x00" * 128]):
            with self.subTest(header=content[:4]):
                self.write("public/renamed.js", content)
                self.commit()
                with self.assertRaisesRegex(ValueError, "native executable or archive"):
                    self.prepare("renamed-" + str(index))

    def test_unknown_release_scope_is_not_a_full_gate_bypass(self):
        package = json.loads((self.project / "package.json").read_bytes())
        package["churchkitDistribution"] = {"releaseKind": "skip-source"}
        self.write("package.json", SOURCE.json_bytes(package))
        self.commit()
        with self.assertRaisesRegex(ValueError, "Unsupported release kind"):
            self.prepare()

    def test_archive_path_traversal_is_rejected(self):
        path = self.root / "unsafe.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("../outside.c", b"source")
        with zipfile.ZipFile(path) as archive:
            with self.assertRaisesRegex(ValueError, "Unsafe archive path"):
                SOURCE.zip_entries(archive)


if __name__ == "__main__":
    unittest.main()
