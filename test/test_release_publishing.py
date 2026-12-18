#!/usr/bin/env python3
"""Exercise publication decisions without contacting GitHub or signing a release."""
import argparse
import base64
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile


SPEC = importlib.util.spec_from_file_location("package_release", Path(__file__).resolve().parents[1] / "scripts/package-release.py")
PUBLISHER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PUBLISHER)


class PublishingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="churchkit-publish-tests-")
        self.addCleanup(self.temporary.cleanup)
        self.project = Path(self.temporary.name).resolve()
        self.directory = self.project / "release"
        self.directory.mkdir()
        (self.project / "updater").mkdir()
        self.repository = "church-tools/public-releases"
        PUBLISHER.CREATED_RELEASE_IDS.pop((self.repository, "v0.6.0"), None)
        self.addCleanup(lambda: PUBLISHER.CREATED_RELEASE_IDS.pop((self.repository, "v0.6.0"), None))
        self.version = "0.6.0"
        self.source_commit = "a" * 40
        self.release_commit = "b" * 40
        (self.project / "updater/config.json").write_text(json.dumps({"repository": self.repository}))
        self.source_report = {
            "version": self.version, "commit": self.source_commit, "complete": True,
            "applicationSource": {"name": "ChurchKit-0.6.0-Source.zip"},
            "componentSources": [{"name": "Fixture-Component-Source.zip"}],
        }
        names = PUBLISHER.asset_names(self.version, self.source_report)
        for name in names:
            (self.directory / name).write_bytes(("fixture " + name).encode())
        (self.directory / "source-release.json").write_text(json.dumps(self.source_report))
        self.manifest = {
            "formatVersion": 1, "repository": self.repository, "sourceRepository": PUBLISHER.REPOSITORY,
            "tag": "v" + self.version, "version": self.version,
            "commit": self.source_commit, "releaseCommit": self.release_commit,
            "releaseSequence": 6000, "baseRuntimeId": "fixture-runtime", "keyId": "fixture-key",
            "payloadSha256": "c" * 64,
            "assets": [self.descriptor(name) for name in names],
        }
        (self.directory / "release-manifest.json").write_text(json.dumps(self.manifest))
        checksums = "".join(PUBLISHER.digest(self.directory / name) + "  " + name + "\n" for name in names + ["release-manifest.json"])
        (self.directory / "SHA256SUMS.txt").write_text(checksums)
        (self.directory / "RELEASE-NOTES.md").write_text("A complete fixture release.\n")
        self.descriptors = self.manifest["assets"] + [self.descriptor(name) for name in ["release-manifest.json", "SHA256SUMS.txt"]]
        self.destination = {"private": False, "archived": False}
        self.existing = False
        self.published = False
        self.remote_assets = {}
        self.remote_manifest = copy.deepcopy(self.manifest)
        self.calls = []
        self.tags = []
        self.source_verified = {"verified": True, "version": self.version, "commit": self.source_commit}
        self.publish_after_first_upload = False
        self.upload_count = 0
        self.binding_error = None
        self.omit_remote_digest = False
        self.corrupt_remote_download = None
        for name, replacement in [
            ("PROJECT", self.project), ("github_json", self.github),
            ("command_json", self.command_json), ("verify_update", self.verify_update),
            ("require_remote_tag", self.require_tag), ("find_release", self.find_release),
            ("run", self.execute),
            ("verify_source_matches_update", self.bind_sources),
        ]:
            mock = patch.object(PUBLISHER, name, replacement)
            mock.start()
            self.addCleanup(mock.stop)

    def descriptor(self, name):
        file = self.directory / name
        return {"name": name, "bytes": file.stat().st_size, "sha256": PUBLISHER.digest(file)}

    @staticmethod
    def remote(descriptor):
        return {"name": descriptor["name"], "state": "uploaded", "size": descriptor["bytes"], "digest": "sha256:" + descriptor["sha256"]}

    def github(self, endpoint, **kwargs):
        if endpoint == "repos/" + self.repository:
            return self.destination
        if endpoint.endswith("/releases/latest"):
            return None
        raise AssertionError("Unexpected GitHub read: " + endpoint)

    def command_json(self, arguments):
        self.calls.append(arguments)
        self.assertIn("scripts/prepare-source-release.py", arguments)
        self.assertEqual(arguments[arguments.index("--commit") + 1], self.source_commit)
        if isinstance(self.source_verified, Exception):
            raise self.source_verified
        return self.source_verified

    def verify_update(self, file):
        return {"version": self.version, "rawSha256": self.manifest["payloadSha256"], "releaseSequence": 6000}

    def bind_sources(self, directory, version, report):
        self.assertEqual(directory, self.directory)
        self.assertEqual(version, self.version)
        self.assertEqual(report, self.source_report)
        if self.binding_error:
            raise self.binding_error

    def require_tag(self, repository, tag, commit, allow_create):
        self.tags.append((repository, tag, commit, allow_create))

    def find_release(self, repository, tag, **kwargs):
        if not self.existing:
            return None
        return {"id": 123, "tag_name": tag, "draft": not self.published, "assets": list(self.remote_assets.values())}

    def execute(self, arguments, **kwargs):
        self.calls.append(arguments)
        if arguments[:3] == ["gh", "release", "download"]:
            target = Path(arguments[arguments.index("--dir") + 1])
            for index, argument in enumerate(arguments):
                if argument != "--pattern":
                    continue
                name = arguments[index + 1]
                if name == "release-manifest.json":
                    (target / name).write_text(json.dumps(self.remote_manifest))
                else:
                    shutil.copyfile(self.directory / name, target / name)
                if self.corrupt_remote_download == name:
                    content = bytearray((target / name).read_bytes())
                    content[-1] ^= 1
                    (target / name).write_bytes(content)
        elif arguments[:4] == ["gh", "api", "--method", "POST"] and arguments[4] == f"repos/{self.repository}/releases":
            self.existing = True
            return subprocess.CompletedProcess(arguments, 0, stdout=json.dumps({"id":123,"tag_name":"v"+self.version,"draft":True}), stderr="")
        elif arguments[:3] == ["gh", "release", "upload"]:
            name = Path(arguments[4]).name
            descriptor = next(item for item in self.descriptors if item["name"] == name)
            self.remote_assets[name] = self.remote(descriptor)
            if self.omit_remote_digest:
                self.remote_assets[name].pop("digest")
            self.upload_count += 1
            if self.publish_after_first_upload:
                self.published = True
        elif arguments[:3] == ["gh", "release", "edit"] and "--draft=false" in arguments:
            self.published = True
        return subprocess.CompletedProcess(arguments, 0, stdout="{}", stderr="")

    def publish(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return PUBLISHER.publish_assets(argparse.Namespace(directory=str(self.directory), repo=self.repository, allow_create_tag=True))

    def mutations(self):
        return [call for call in self.calls if (call[:2] == ["gh", "release"] and call[2] != "download") or (call[:4] == ["gh", "api", "--method", "POST"] and call[4] == f"repos/{self.repository}/releases")]

    def application_update(self):
        self.source_report.update(releaseKind="application-update", componentSources=[])
        self.source_verified["releaseKind"] = "application-update"
        names = PUBLISHER.asset_names(self.version, self.source_report)
        for file in self.directory.iterdir():
            if file.name not in names + ["release-manifest.json", "SHA256SUMS.txt", "RELEASE-NOTES.md"]:
                file.unlink()
        (self.directory / "source-release.json").write_text(json.dumps(self.source_report))
        self.manifest["releaseKind"] = "application-update"
        self.manifest["assets"] = [self.descriptor(name) for name in names]
        (self.directory / "release-manifest.json").write_text(json.dumps(self.manifest))
        checksums = "".join(PUBLISHER.digest(self.directory / name) + "  " + name + "\n" for name in names + ["release-manifest.json"])
        (self.directory / "SHA256SUMS.txt").write_text(checksums)
        self.descriptors = self.manifest["assets"] + [self.descriptor(name) for name in ["release-manifest.json", "SHA256SUMS.txt"]]
        self.remote_manifest = copy.deepcopy(self.manifest)

    def test_public_destination_and_distinct_source_release_commits(self):
        result = self.publish()
        self.assertTrue(result["published"])
        self.assertTrue(self.tags)
        self.assertTrue(all(call[2] == self.release_commit for call in self.tags))
        self.assertNotEqual(self.source_commit, self.release_commit)
        self.assertTrue(all(("--repo" in call and call[call.index("--repo") + 1] == self.repository) or (call[:4] == ["gh", "api", "--method", "POST"] and call[4] == f"repos/{self.repository}/releases") for call in self.mutations()))

    def test_nonpublic_and_archived_destinations_fail_before_any_mutation(self):
        for destination in [{"private": True, "archived": False}, {"private": False, "archived": True}, {"archived": False}]:
            with self.subTest(destination=destination):
                self.destination = destination
                with self.assertRaisesRegex(RuntimeError, "public"):
                    self.publish()
                self.assertFalse(self.mutations())
                self.assertFalse(self.tags)

    def test_incomplete_source_fails_before_tag_creation_or_upload(self):
        self.source_verified = RuntimeError("Missing complete source bundle")
        with self.assertRaisesRegex(RuntimeError, "Missing complete source bundle"):
            self.publish()
        self.assertFalse(self.mutations())
        self.assertFalse(self.tags)

    def test_source_verifier_must_return_the_same_source_commit(self):
        self.source_verified["commit"] = "d" * 40
        with self.assertRaisesRegex(RuntimeError, "source|commit"):
            self.publish()
        self.assertFalse(self.mutations())

    def test_packaging_requires_a_source_commit_before_inspecting_binary_inputs(self):
        (self.project / "package.json").write_text(json.dumps({"version": self.version}))
        arguments = argparse.Namespace(tag=None, commit=None, repo=self.repository, release_commit=self.release_commit,
                                       app_dir=None, output_dir=None, notes=None, update=None, component_source_dir=None)
        with patch.dict(os.environ, {"SOURCE_COMMIT": ""}):
            with self.assertRaisesRegex(RuntimeError, "source commit"):
                PUBLISHER.package_assets(arguments)

    def test_binary_source_mismatch_stops_before_any_remote_mutation(self):
        self.binding_error = RuntimeError("The signed application does not match its corresponding source")
        with self.assertRaisesRegex(RuntimeError, "corresponding source"):
            self.publish()
        self.assertFalse(self.tags)
        self.assertFalse(self.mutations())

    def test_component_assets_cannot_collide_with_binary_archive_names(self):
        report = copy.deepcopy(self.source_report)
        report["componentSources"] = [{"name": "ChurchKit-0.6.0-Windows.zip"}]
        with self.assertRaisesRegex(RuntimeError, "asset|name|duplicate|conflict"):
            PUBLISHER.asset_names(self.version, report)

    def test_uploads_never_overwrite_existing_remote_assets(self):
        self.publish()
        self.assertTrue(self.upload_count)
        self.assertTrue(all("--clobber" not in call for call in self.mutations()))

    def test_new_uploads_without_api_digests_are_downloaded_and_hashed_before_publication(self):
        self.omit_remote_digest = True
        result = self.publish()
        self.assertTrue(result["published"])
        downloaded = {call[call.index("--pattern") + 1] for call in self.calls if call[:3] == ["gh", "release", "download"]}
        self.assertEqual(downloaded, {item["name"] for item in self.descriptors})

    def test_corrupted_new_upload_without_api_digest_remains_a_draft(self):
        self.omit_remote_digest = True
        self.corrupt_remote_download = "ChurchKit-0.6.0-Source.zip"
        with self.assertRaisesRegex(RuntimeError, "different bytes"):
            self.publish()
        self.assertTrue(self.existing)
        self.assertFalse(self.published)
        self.assertFalse(any(call[:3] == ["gh", "release", "edit"] for call in self.mutations()))

    def test_a_draft_with_different_asset_bytes_is_refused_before_mutation(self):
        self.existing = True
        descriptor = copy.deepcopy(self.descriptors[0])
        descriptor["sha256"] = "e" * 64
        self.remote_assets[descriptor["name"]] = self.remote(descriptor)
        with self.assertRaisesRegex(RuntimeError, "different|checksum|changed|match"):
            self.publish()
        self.assertFalse(self.mutations())

    def test_concurrent_publication_stops_before_uploading_the_next_asset(self):
        self.publish_after_first_upload = True
        with self.assertRaisesRegex(RuntimeError, "published|draft"):
            self.publish()
        self.assertEqual(self.upload_count, 1)

    def test_identical_published_release_is_not_mutated_on_retry(self):
        self.existing = self.published = True
        self.remote_assets = {item["name"]: self.remote(item) for item in self.descriptors}
        result = self.publish()
        self.assertTrue(result["alreadyPublished"])
        self.assertFalse(self.mutations())

    def test_published_source_assets_must_match_the_local_verified_source_assets(self):
        self.existing = self.published = True
        self.remote_assets = {item["name"]: self.remote(item) for item in self.descriptors}
        source = next(item for item in self.remote_manifest["assets"] if item["name"].endswith("-Source.zip"))
        source["sha256"] = "e" * 64
        self.remote_assets[source["name"]] = self.remote(source)
        with self.assertRaisesRegex(RuntimeError, "different|checksum|changed|match"):
            self.publish()
        self.assertFalse(self.mutations())

    def test_application_update_publishes_only_the_update_and_application_sources(self):
        self.application_update()
        self.assertTrue(self.publish()["published"])
        self.assertEqual(set(self.remote_assets), {
            "ChurchKit-0.6.0.churchkit-update", "ChurchKit-0.6.0.churchkit-update.json",
            "ChurchKit-0.6.0-Source.zip", "source-release.json", "SOURCE-AVAILABILITY.md",
            "release-manifest.json", "SHA256SUMS.txt",
        })

    def test_application_update_report_cannot_override_verified_source_scope(self):
        self.application_update()
        self.source_verified["releaseKind"] = "full"
        with self.assertRaisesRegex(RuntimeError, "release kind"):
            self.publish()
        self.assertFalse(self.tags)
        self.assertFalse(self.mutations())

    def test_application_update_refuses_leftover_local_and_remote_binary_assets(self):
        self.application_update()
        binary_name = "ChurchKit-0.6.0-Windows.zip"
        (self.directory / binary_name).write_bytes(b"not part of this release")
        with self.assertRaisesRegex(RuntimeError, "unexpected files"):
            self.publish()
        (self.directory / binary_name).unlink()
        for published in [False, True]:
            with self.subTest(already_published=published):
                self.existing = True
                self.published = published
                self.remote_assets[binary_name] = {"name": binary_name, "state": "uploaded", "size": 1}
                with self.assertRaisesRegex(RuntimeError, "unexpected or incomplete assets"):
                    self.publish()
        self.assertFalse(self.tags)
        self.assertFalse(self.mutations())

    def test_application_update_stops_if_a_binary_asset_appears_during_upload(self):
        self.application_update()
        original = self.execute
        def upload_with_extra(arguments, **kwargs):
            result = original(arguments, **kwargs)
            if arguments[:3] == ["gh", "release", "upload"]:
                self.remote_assets["unexpected.exe"] = {"name": "unexpected.exe", "state": "uploaded", "size": 1}
            return result
        with patch.object(PUBLISHER, "run", upload_with_extra):
            with self.assertRaisesRegex(RuntimeError, "unexpected assets"):
                self.publish()
        self.assertFalse(self.published)

    def test_application_update_cannot_add_component_source_archives(self):
        report = {**self.source_report, "releaseKind": "application-update"}
        with self.assertRaisesRegex(RuntimeError, "component archives"):
            PUBLISHER.asset_names(self.version, report)

    def test_application_update_packaging_requires_no_tools_or_bridge_and_checks_the_signed_application(self):
        self.application_update()
        package = {"version": self.version, "churchkitUpdate": {"releaseSequence": 6000},
                   "churchkitDistribution": {"releaseKind": "application-update"}}
        (self.project / "package.json").write_text(json.dumps(package))
        app = self.project / "app"
        (app / "resources").mkdir(parents=True)
        payload = b"verified application fixture"
        (app / "resources/churchkit-base.asar").write_bytes(payload)
        notes = self.project / "notes.md"
        notes.write_text("Application update fixture.\n")
        update = self.project / "signed.churchkit-update"
        envelope_text = '{"fixture":"signed"}'
        signature = b"\x00" * 64
        update.write_bytes(b"FIXTURE!" + len(envelope_text).to_bytes(4, "big") + envelope_text.encode() + signature)
        Path(str(update) + ".json").write_text(json.dumps({"formatVersion": 1, "manifest": envelope_text,
                                                           "signature": base64.b64encode(signature).decode()}))
        verified = {"version": self.version, "releaseSequence": 6000, "baseRuntimeId": "fixture-runtime",
                    "rawSha256": hashlib.sha256(payload).hexdigest(), "releaseNotes": notes.read_bytes().decode("utf-8"),
                    "publishedAt": "2026-12-11T00:00:00Z", "keyId": "fixture-key"}
        calls = []
        def check(arguments):
            calls.append(arguments)
            if arguments[1] == "scripts/check-updater-package.cjs":
                return {**verified, "payloadSha256": verified["rawSha256"]}
            self.assertEqual(arguments[1], "scripts/prepare-source-release.py")
            return self.source_report
        arguments = argparse.Namespace(tag=None, commit=self.source_commit, repo=self.repository, release_commit=self.release_commit,
                                       app_dir=str(app), output_dir=str(self.directory), notes=str(notes), update=str(update), component_source_dir=None)
        with patch.object(PUBLISHER, "command_json", check), patch.object(PUBLISHER, "verify_update", return_value=verified), \
             patch.object(PUBLISHER, "make_zip", side_effect=AssertionError("No binary ZIP may be packaged")), \
             contextlib.redirect_stdout(io.StringIO()):
            result = PUBLISHER.package_assets(arguments)
        self.assertEqual(result["releaseKind"], "application-update")
        self.assertTrue(any(call[1] == "scripts/check-updater-package.cjs" for call in calls))
        self.assertFalse((self.directory / "ChurchKit-0.6.0-Windows.zip").exists())


class TagTests(unittest.TestCase):
    def test_existing_tag_is_never_moved_to_another_commit(self):
        with patch.object(PUBLISHER, "github_json", side_effect=[{"object": {"sha": "a" * 40}}, {"sha": "a" * 40}]), patch.object(PUBLISHER, "run") as run:
            with self.assertRaisesRegex(RuntimeError, "never moved"):
                PUBLISHER.require_remote_tag("church-tools/releases", "v0.6.0", "b" * 40, True)
            run.assert_not_called()


class SourceBindingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="churchkit-source-binding-")
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.version = "0.6.0"
        self.prefix = "ChurchKit-0.6.0-Source/"
        self.package = {"name": "churchkit", "version": self.version, "main": "desktop/main.cjs",
                        "license": "GPL-3.0-or-later", "churchkitUpdate": {"releaseSequence": 6000}}
        self.files = {"desktop/main.cjs": b"module.exports = {};\n", "desktop/preload.cjs": b"void 0;\n",
                      "server/index.cjs": b"module.exports = {};\n", "public/index.html": b"<!doctype html><title>ChurchKit</title>\n",
                      "public/icon.png": b"\x89PNG\r\n\x00\xff"}
        self.inventory = {"version": self.version, "package": copy.deepcopy(self.package), "files": {
            name: {"sha256": hashlib.sha256(data).hexdigest()} for name, data in self.files.items()
        }}
        self.tool = b"pinned executable bytes"
        self.tools = {"tools": [{"name": "fixture", "installedFiles": [{"name": "fixture.exe", "sha256": hashlib.sha256(self.tool).hexdigest()}]}]}
        self.source = self.directory / "ChurchKit-0.6.0-Source.zip"
        self.binary = self.directory / "ChurchKit-0.6.0-Windows.zip"
        self.report = {"applicationSource": {"name": self.source.name}}

    def write_source(self, *, files=None, package=None, tools=None):
        with zipfile.ZipFile(self.source, "w") as archive:
            archive.writestr(self.prefix + "package.json", json.dumps(self.package if package is None else package))
            archive.writestr(self.prefix + "tools/manifest.json", json.dumps(self.tools if tools is None else tools))
            for name, data in (self.files if files is None else files).items():
                archive.writestr(self.prefix + name, data)

    def write_binaries(self, *, files=None, tools=None):
        with zipfile.ZipFile(self.binary, "w") as archive:
            root = "ChurchKit-0.6.0-Windows/resources/tools/"
            archive.writestr(root + "manifest.json", json.dumps(self.tools if tools is None else tools))
            for name, data in ({"fixture.exe": self.tool} if files is None else files).items():
                archive.writestr(root + name, data)

    def compare(self, inventory=None):
        PUBLISHER.compare_source_inventory(self.inventory if inventory is None else inventory, self.source, self.version)

    def bind(self):
        with patch.object(PUBLISHER, "signed_payload_inventory", return_value=self.inventory):
            PUBLISHER.verify_source_matches_update(self.directory, self.version, self.report)

    def test_matching_runtime_source_and_removed_development_metadata_are_accepted(self):
        self.write_source(package={**self.package, "scripts": {"test": "node --test"}, "devDependencies": {"builder": "1.0"}})
        self.compare()

    def test_same_version_with_different_runtime_source_is_rejected(self):
        self.write_source(files={**self.files, "desktop/main.cjs": b"module.exports = {different: true};\n"})
        with self.assertRaisesRegex(RuntimeError, "does not match.*desktop/main.cjs"):
            self.compare()

    def test_every_runtime_file_must_have_source(self):
        self.write_source(files={name: data for name, data in self.files.items() if name != "desktop/preload.cjs"})
        with self.assertRaisesRegex(RuntimeError, "missing.*desktop/preload.cjs"):
            self.compare()

    def test_runtime_metadata_cannot_be_missing_changed_or_added(self):
        self.write_source()
        for change in [lambda data: data.pop("license"), lambda data: data.update(main="different.cjs"),
                       lambda data: data.update(dependencies={"unexpected": "1.0"}),
                       lambda data: data.update(churchkitUpdate={"releaseSequence": 5999})]:
            inventory = copy.deepcopy(self.inventory)
            change(inventory["package"])
            with self.assertRaisesRegex(RuntimeError, "metadata"):
                self.compare(inventory)

    def test_only_verified_utf8_crlf_conversion_is_accepted(self):
        file = "desktop/main.cjs"
        inventory = copy.deepcopy(self.inventory)
        inventory["files"][file] = {"sha256": hashlib.sha256(self.files[file].replace(b"\n", b"\r\n")).hexdigest(),
                                    "textSha256": hashlib.sha256(self.files[file]).hexdigest()}
        self.write_source()
        self.compare(inventory)
        self.write_source(files={**self.files, file: self.files[file].replace(b"\n", b"\r")})
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            self.compare(inventory)
        self.write_source(files={**self.files, "public/icon.png": self.files["public/icon.png"].replace(b"\r\n", b"\n")})
        with self.assertRaisesRegex(RuntimeError, "does not match.*icon.png"):
            self.compare()

    def test_source_comparison_rejects_paths_outside_archive_prefix(self):
        self.write_source()
        for name in ["/absolute.cjs", "../outside.cjs", "public/../outside.cjs", "public\\outside.cjs", "public//outside.cjs"]:
            inventory = copy.deepcopy(self.inventory)
            inventory["files"][name] = {"sha256": "a" * 64}
            with self.assertRaisesRegex(RuntimeError, "invalid filename"):
                self.compare(inventory)

    def test_tools_are_hashed_from_the_actual_full_release_zip(self):
        self.write_source()
        self.write_binaries()
        self.bind()
        self.write_binaries(files={"fixture.exe": b"changed executable bytes"})
        with self.assertRaisesRegex(RuntimeError, "tool differs"):
            self.bind()
        self.write_binaries(files={})
        with self.assertRaisesRegex(RuntimeError, "missing.*tool"):
            self.bind()

    def test_new_tool_missing_from_source_inventory_cannot_be_ignored(self):
        self.write_source()
        actual = copy.deepcopy(self.tools)
        added = b"newly added executable"
        actual["tools"].append({"name": "new", "installedFiles": [{"name": "new.exe", "sha256": hashlib.sha256(added).hexdigest()}]})
        self.write_binaries(files={"fixture.exe": self.tool, "new.exe": added}, tools=actual)
        with self.assertRaisesRegex(RuntimeError, "tool|inventory|source"):
            self.bind()

    def application_update(self):
        self.package["churchkitDistribution"] = {"releaseKind": "application-update"}
        self.inventory["package"] = copy.deepcopy(self.package)
        self.report.update(releaseKind="application-update", componentSources=[])

    def test_application_update_binds_to_source_without_a_full_windows_archive(self):
        self.application_update()
        self.write_source()
        self.bind()
        self.assertFalse(self.binary.exists())
        self.report["releaseKind"] = "full"
        with self.assertRaisesRegex(RuntimeError, "release kind"):
            self.bind()

    def song_reader(self):
        self.application_update()
        root = PUBLISHER.PROJECT
        inputs = {name: (root / name).read_bytes() for name in
                  (PUBLISHER.OCR_RECIPE, PUBLISHER.OCR_PINS, "package-lock.json")}
        self.package["devDependencies"] = json.loads((root / "package.json").read_bytes())["devDependencies"]
        pins = json.loads(inputs[PUBLISHER.OCR_PINS])
        for name, details in pins["files"].items():
            item = dict(details)
            if name.endswith(".wasm"):
                item["binaryFormat"] = "webassembly"
            self.inventory["files"][PUBLISHER.OCR_PREFIX + name] = item
        return {**self.files, **inputs}

    def test_only_exact_pinned_song_reader_outputs_are_accepted(self):
        files = self.song_reader()
        self.write_source(files=files)
        self.compare()
        for name in PUBLISHER.OCR_NAMES:
            key = PUBLISHER.OCR_PREFIX + name
            for change in ({"sha256": "0" * 64}, {"bytes": 0}, {"binaryFormat": "native-or-archive"}):
                with self.subTest(path=key, field=list(change)):
                    modified = copy.deepcopy(self.inventory)
                    modified["files"][key].update(change)
                    with self.assertRaisesRegex(RuntimeError, "SongCue signed asset"):
                        self.compare(modified)
            missing = copy.deepcopy(self.inventory)
            del missing["files"][key]
            with self.assertRaisesRegex(RuntimeError, "Missing or unexpected"):
                self.compare(missing)
        for key in ["public/song-ocr/extra.wasm", "public/song-ocr/extra.js",
                    "public/other.wasm", "server/other.dll", "public/tool.txt"]:
            extra = copy.deepcopy(self.inventory)
            extra["files"][key] = dict(extra["files"]["public/song-ocr/tesseract-core.wasm"])
            with self.assertRaises(RuntimeError):
                self.compare(extra)

    def test_song_reader_cannot_be_rebound_to_other_source_inputs(self):
        files = self.song_reader()
        for key in [PUBLISHER.OCR_RECIPE, PUBLISHER.OCR_PINS, "package-lock.json"]:
            with self.subTest(name=key):
                self.write_source(files={**files, key:b"{}"})
                with self.assertRaisesRegex(RuntimeError, "source input"):
                    self.compare()
                self.write_source(files={k:v for k,v in files.items() if k != key})
                with self.assertRaisesRegex(RuntimeError, "SongCue"):
                    self.compare()
        self.write_source(files={**files, "public/song-ocr/engine.mjs":b"void 0;"})
        with self.assertRaisesRegex(RuntimeError, "editable source"):
            self.compare()
        self.package["devDependencies"]["tesseract-wasm"] = "0.0.0"
        self.write_source(files=files)
        with self.assertRaisesRegex(RuntimeError, "integrity pins"):
            self.compare()

    def test_application_update_cannot_omit_files_or_change_signed_distribution_metadata(self):
        self.application_update()
        self.write_source()
        missing = copy.deepcopy(self.inventory)
        missing["files"].pop("desktop/preload.cjs")
        with self.assertRaisesRegex(RuntimeError, "missing: desktop/preload.cjs"):
            self.compare(missing)
        unexpected = copy.deepcopy(self.inventory)
        unexpected["files"]["public/unexpected.js"] = {"sha256": "0" * 64}
        with self.assertRaisesRegex(RuntimeError, "unexpected: public/unexpected.js"):
            self.compare(unexpected)
        full = copy.deepcopy(self.inventory)
        full["package"].pop("churchkitDistribution")
        with self.assertRaisesRegex(RuntimeError, "release kind"):
            self.compare(full)

    def test_application_update_rejects_native_or_archive_payloads_even_when_renamed(self):
        self.application_update()
        for name, data in [("tools/catalog.txt", b"tool content"), ("public/tool.exe", b"executable"),
                           ("public/renamed.js", b"MZ" + b"\x00" * 128),
                           ("public/renamed.js", b"\x7fELF" + b"\x00" * 128),
                           ("public/renamed.js", b"PK\x03\x04" + b"\x00" * 128)]:
            with self.subTest(path=name, header=data[:4]):
                files = {**self.files, name: data}
                self.write_source(files=files)
                inventory = copy.deepcopy(self.inventory)
                inventory["files"][name] = {"sha256": hashlib.sha256(data).hexdigest()}
                with self.assertRaisesRegex(RuntimeError, "native|binary|archive"):
                    self.compare(inventory)

    @staticmethod
    def asar(files):
        header, body, offset = {"files": {}}, [], 0
        for filename, data in files.items():
            parts = filename.split("/")
            node = header
            for directory in parts[:-1]:
                node = node["files"].setdefault(directory, {"files": {}})
            node["files"][parts[-1]] = {"size": len(data), "offset": str(offset)}
            body.append(data)
            offset += len(data)
        text = json.dumps(header, separators=(",", ":")).encode()
        header_bytes = 8 + ((len(text) + 3) // 4) * 4
        prefix = bytearray(8 + header_bytes)
        struct.pack_into("<IIII", prefix, 0, 4, header_bytes, header_bytes - 4, len(text))
        prefix[16:16 + len(text)] = text
        return bytes(prefix) + b"".join(body)

    def test_real_signed_asar_inventory_preserves_every_file_and_refuses_corruption(self):
        # Ephemeral test keys exist only in the child process; no production key
        # is read, and only the public test key is written into this fixture.
        real_project = Path(__file__).resolve().parents[1]
        (self.directory / "updater").mkdir()
        shutil.copyfile(real_project / "updater/core.cjs", self.directory / "updater/core.cjs")
        files = {"package.json": json.dumps(self.package).encode(), **self.files,
                 "__proto__": b"a valid ASAR file that must not disappear from an object accumulator"}
        files["desktop/main.cjs"] = files["desktop/main.cjs"].replace(b"\n", b"\r\n")
        files["public/renamed.js"] = b"MZ" + b"\x00" * 128
        (self.directory / "fixture.asar").write_bytes(self.asar(files))
        program = r"""
const fs=require('node:fs'),crypto=require('node:crypto'),core=require('./updater/core.cjs');
const keys=crypto.generateKeyPairSync('ed25519');
const config={appId:'app.churchkit.desktop',platform:'win32',arch:'x64',baseRuntimeId:core.BASE_RUNTIME_ID,bootstrapApi:1,dataSchemaVersion:1};
fs.writeFileSync('updater/config.json',JSON.stringify(config));
fs.writeFileSync('updater/trust.json',JSON.stringify({publisher:'Temporary fixture',keys:{fixture:keys.publicKey.export({type:'spki',format:'pem'})}}));
const bundle=core.createUpdateBundle({asarBuffer:fs.readFileSync('fixture.asar'),metadata:{version:'0.6.0',releaseSequence:6000,keyId:'fixture',releaseNotes:'Fixture only',publishedAt:'2026-12-11T00:00:00.000Z'},privateKey:keys.privateKey});
fs.writeFileSync('fixture.churchkit-update',bundle.buffer);
"""
        subprocess.run(["node", "-e", program], cwd=self.directory, capture_output=True, check=True)
        update = self.directory / "fixture.churchkit-update"
        with patch.object(PUBLISHER, "PROJECT", self.directory):
            inventory = PUBLISHER.signed_payload_inventory(update)
            self.assertEqual(inventory["package"], self.package)
            self.assertEqual(set(inventory["files"]), set(files) - {"package.json"})
            self.assertEqual(inventory["files"]["desktop/main.cjs"]["textSha256"], hashlib.sha256(self.files["desktop/main.cjs"]).hexdigest())
            self.assertNotIn("textSha256", inventory["files"]["public/icon.png"])
            self.assertTrue(inventory["files"]["public/renamed.js"]["binaryFormat"])
            corrupt = bytearray(update.read_bytes())
            corrupt[-1] ^= 1
            update.write_bytes(corrupt)
            with self.assertRaises(RuntimeError):
                PUBLISHER.signed_payload_inventory(update)


if __name__ == "__main__":
    unittest.main()
