#!/usr/bin/env python3
"""Safety and drift tests for the documentation inventory, using temp fixtures."""

import contextlib
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

sys.dont_write_bytecode = True
import docs_catalog as catalog


AS_OF = "2026-10-23"


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="neryth-docs-catalog-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()

    def put(self, relative, content="Document\n"):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
        return path

    def overrides(self, documents, **extra):
        config = {"schema_version": 1, "as_of": AS_OF, "documents": documents}
        config.update(extra)
        self.put(catalog.OVERRIDES_PATH, json.dumps(config, indent=2) + "\n")

    def current(self, relative="README.md", **extra):
        override = {
            "status": "CURRENT_GUIDANCE", "category": "readme",
            "reviewed_on": AS_OF, "reason": "Reviewed current guidance for this fixture.",
        }
        override.update(extra)
        self.overrides({relative: override})

    def snapshot(self):
        return catalog.build_snapshot(self.root, AS_OF)

    def records(self):
        return {item["path"]: item for item in self.snapshot()["documents"]}

    def cli(self, command, date=AS_OF):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            code = catalog.main([command, "--root", str(self.root), "--date", date])
        return code, output.getvalue(), errors.getvalue()

    @staticmethod
    def dataless(info):
        return SimpleNamespace(
            st_mode=info.st_mode, st_size=info.st_size, st_mtime_ns=info.st_mtime_ns,
            st_dev=info.st_dev, st_ino=info.st_ino, st_flags=catalog.DATALESS_FLAG,
        )

    def test_symlink_directory_is_not_traversed_and_symlink_file_not_read(self):
        outside = tempfile.TemporaryDirectory(prefix="neryth-outside-docs-test-")
        self.addCleanup(outside.cleanup)
        external = Path(outside.name)
        (external / "outside.md").write_text("Outside bytes must never be read.")
        self.put("docs/resident.md")
        (self.root / "docs/linked-directory").symlink_to(external, target_is_directory=True)
        (self.root / "docs/linked-file.md").symlink_to(external / "outside.md")
        original = catalog._read_resident

        def guarded(root, relative, *args, **kwargs):
            self.assertNotIn("linked-", relative)
            return original(root, relative, *args, **kwargs)

        with mock.patch.object(catalog, "_read_resident", side_effect=guarded):
            snapshot = self.snapshot()
        records = {item["path"]: item for item in snapshot["documents"]}
        self.assertNotIn("docs/linked-directory/outside.md", records)
        self.assertEqual(records["docs/linked-file.md"]["availability"], "SYMLINK")
        self.assertIsNone(records["docs/linked-file.md"]["sha256"])
        self.assertIn({"path": "docs/linked-directory", "reason": "SYMLINK_NOT_TRAVERSED"}, snapshot["skipped_directories_or_symlinks"])

    def test_dataless_document_never_reaches_content_reader(self):
        self.put("docs/cloud.md", "Do not hydrate this fixture.")
        original = catalog._stat_entry

        def flagged(descriptor, name):
            info = original(descriptor, name)
            return self.dataless(info) if name == "cloud.md" else info

        with mock.patch.object(catalog, "_stat_entry", side_effect=flagged), mock.patch.object(catalog, "_read_resident") as reader:
            records = self.records()
            reader.assert_not_called()
        self.assertEqual(records["docs/cloud.md"]["availability"], "DATALESS")
        self.assertEqual(records["docs/cloud.md"]["hash_skip_reason"], "DATALESS")
        self.assertIsNone(records["docs/cloud.md"]["sha256"])
        self.assertEqual(records["docs/cloud.md"]["status"], "UNREVIEWED")

    def test_dataless_override_is_rejected_before_any_read(self):
        self.overrides({})
        original = catalog._stat_entry

        def flagged(descriptor, name):
            info = original(descriptor, name)
            return self.dataless(info) if name == "overrides.json" else info

        with mock.patch.object(catalog, "_stat_entry", side_effect=flagged), mock.patch.object(catalog.os, "read") as reader:
            code, _, errors = self.cli("generate")
            reader.assert_not_called()
        self.assertEqual(code, 1)
        self.assertIn("Refusing content read", errors)

    def test_recent_mtime_never_establishes_current_guidance(self):
        self.put("docs/new-guide.md")
        record = self.records()["docs/new-guide.md"]
        self.assertEqual(record["status"], "UNREVIEWED")
        self.assertNotIn("reviewed_on", record)
        self.assertNotIn("source_date", record)

    def test_old_mtime_never_establishes_supersession(self):
        path = self.put("docs/2000-01-01-plan.md")
        old = int(datetime(2000, 1, 1, tzinfo=timezone.utc).timestamp())
        os.utime(path, (old, old))
        record = self.records()["docs/2000-01-01-plan.md"]
        self.assertEqual(record["status"], "UNREVIEWED")
        self.assertEqual(record["source_date"], "2000-01-01")
        self.assertEqual(record["source_date_basis"], "FILENAME")
        self.assertEqual(record["completion_status"], "UNKNOWN")
        self.assertNotIn("superseded_by", record)

    def test_explicit_override_establishes_status_separately_from_availability(self):
        path = self.put("README.md")
        os.utime(path, (946684800, 946684800))
        self.current(source_date="2026-10-20")
        record = self.records()["README.md"]
        self.assertEqual(record["status"], "CURRENT_GUIDANCE")
        self.assertEqual(record["reviewed_on"], AS_OF)
        self.assertEqual(record["source_date_basis"], "EXPLICIT_OVERRIDE")
        self.assertEqual(record["availability"], "RESIDENT")
        self.assertTrue(record["mtime_utc"].startswith("2000-01-01"))

    def test_generation_is_byte_stable_and_check_does_not_write(self):
        self.put("README.md", "[Guide](docs/guide.md)\n")
        self.put("docs/guide.md", "Guide\n")
        self.current()
        self.assertEqual(self.cli("generate")[0], 0)
        output_paths = [self.root / catalog.JSON_PATH, self.root / catalog.MARKDOWN_PATH]
        original = [(path.read_bytes(), path.stat().st_mtime_ns) for path in output_paths]
        self.assertEqual(self.cli("generate")[0], 0)
        self.assertEqual(self.cli("check")[0], 0)
        self.assertEqual(original, [(path.read_bytes(), path.stat().st_mtime_ns) for path in output_paths])
        self.assertNotIn(catalog.JSON_PATH, self.records())
        self.assertNotIn(catalog.MARKDOWN_PATH, self.records())

    def test_modified_document_detected_even_with_unchanged_size_and_mtime(self):
        path = self.put("docs/guide.md", "before\n")
        self.assertEqual(self.cli("generate")[0], 0)
        before = path.stat()
        path.write_text("after!\n")
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("Changed document: docs/guide.md", errors)

    def test_missing_document_is_detected(self):
        path = self.put("docs/guide.md")
        self.assertEqual(self.cli("generate")[0], 0)
        path.unlink()
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("Missing from filesystem/scope: docs/guide.md", errors)

    def test_new_document_is_detected(self):
        self.put("README.md")
        self.assertEqual(self.cli("generate")[0], 0)
        self.put("docs/new.md")
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("New document: docs/new.md", errors)

    def test_broken_local_link_in_current_markdown_fails(self):
        self.put("README.md", "[Gone](docs/missing.md)\n")
        self.current()
        self.assertEqual(self.cli("generate")[0], 0)
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("Broken or unsafe local link in README.md: docs/missing.md", errors)

    def test_local_link_forms_and_code_examples_are_handled(self):
        self.put("docs/file (draft).md")
        self.put("README.md", """[Relative](<docs/file (draft).md>)
[Nested](docs/file%20(draft).md#heading)
[Root relative](/docs/file%20(draft).md)
[With title](<docs/file (draft).md> "Title")
[Ref][reference]
[reference]: <docs/file (draft).md>
[Remote](https://example.invalid/nonexistent)
[Email](mailto:example@example.invalid)
[Anchor](#heading)
`[Inline example](missing.md)`
```md
[Code example](also-missing.md)
```
<!-- [Comment](another-missing.md) -->
""")
        self.current()
        self.assertEqual(self.cli("generate")[0], 0)
        code, _, errors = self.cli("check")
        self.assertEqual(code, 0, errors)

    def test_historical_broken_links_do_not_claim_current_validation(self):
        self.put("docs/old.md", "[Old](not-here.md)")
        self.overrides({"docs/old.md": {"status": "HISTORICAL_SNAPSHOT", "category": "report", "reason": "Preserved historical report."}})
        self.assertEqual(self.cli("generate")[0], 0)
        self.assertEqual(self.cli("check")[0], 0)

    def test_current_link_cannot_escape_repository_or_follow_symlink(self):
        self.put("docs/inside.md")
        (self.root / "docs/linked.md").symlink_to(self.root / "docs/inside.md")
        self.put("README.md", "[Escape](../outside.md)\n[Symlink](docs/linked.md)\n")
        self.current()
        self.assertEqual(self.cli("generate")[0], 0)
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("../outside.md", errors)
        self.assertIn("target is a symlink", errors)

    def test_missing_override_key_and_missing_superseding_target_are_rejected(self):
        self.current("docs/not-here.md")
        code, _, errors = self.cli("generate")
        self.assertEqual(code, 1)
        self.assertIn("Override path is missing", errors)
        self.put("docs/old.md")
        self.overrides({"docs/old.md": {"status": "SUPERSEDED_GUIDANCE", "category": "guide", "reason": "Replacement identified.", "superseded_by": "docs/new.md"}})
        code, _, errors = self.cli("generate")
        self.assertEqual(code, 1)
        self.assertIn("Superseding target does not safely exist", errors)

    def test_scope_excludes_secrets_builds_and_unselected_source_documents(self):
        for relative in (
            "docs/.env.leak.md", "docs/credentials.json", "docs/secrets/key.md",
            "docs/build/generated.md", "docs/node_modules/package/README.md",
            "docs/evidence/raw.md", "docs/workspaces/copy/README.md",
            "docs/catalog/validation-latest.json", "backend/src/unselected.md",
            "god-dashboard/README.md", "backups/README.md",
        ):
            self.put(relative, "Do not catalog.\n")
        self.put("docs/reference.json", '{"summary":"retained"}\n')
        self.put("backend/README.md")
        records = self.records()
        self.assertEqual(set(records), {"backend/README.md", "docs/reference.json"})

    def test_reports_memory_and_agent_metadata_have_bounded_scope(self):
        for relative in (
            "reports/conductor/report.md", "reports/conductor/state.json",
            "memory/project.md", "memory/decision_pending_owner.md",
            ".agents/skills/example/SKILL.md", ".claude/agents/example.md",
            ".codex/agents/example.toml",
        ):
            self.put(relative)
        for relative in ("reports/evidence/raw.md", "reports/logs/raw.json", "reports/script.txt", ".claude/settings.local.json"):
            self.put(relative)
        records = self.records()
        self.assertEqual(len(records), 7)
        self.assertIsNotNone(records["memory/project.md"]["sha256"])
        self.assertEqual(records["memory/decision_pending_owner.md"]["hash_skip_reason"], "LOCAL_DECISION_QUEUE_METADATA_ONLY")
        for relative in (".agents/skills/example/SKILL.md", ".claude/agents/example.md", ".codex/agents/example.toml"):
            self.assertIsNone(records[relative]["sha256"])
            self.assertEqual(records[relative]["hash_skip_reason"], "AGENT_METADATA_ONLY")

    def test_large_document_is_not_content_read(self):
        self.put("docs/large.pdf", b"x" * (catalog.HASH_LIMIT + 1))
        with mock.patch.object(catalog, "_read_resident") as reader:
            record = self.records()["docs/large.pdf"]
            reader.assert_not_called()
        self.assertEqual(record["availability"], "RESIDENT")
        self.assertEqual(record["hash_skip_reason"], "OVER_HASH_LIMIT")

    def test_output_symlink_is_refused_without_changing_target(self):
        external = self.put("outside.txt", "Keep these exact bytes.\n")
        output = self.root / catalog.JSON_PATH
        output.parent.mkdir(parents=True)
        output.symlink_to(external)
        code, _, errors = self.cli("generate")
        self.assertEqual(code, 1)
        self.assertIn("Refusing to replace", errors)
        self.assertEqual(external.read_text(), "Keep these exact bytes.\n")
        self.assertTrue(output.is_symlink())

    def test_dataless_output_is_not_replaced_and_other_output_not_written(self):
        self.put("README.md")
        self.put(catalog.MARKDOWN_PATH, "Retained placeholder bytes.\n")
        original = catalog._stat_entry

        def flagged(descriptor, name):
            info = original(descriptor, name)
            return self.dataless(info) if name == "DOCUMENT_CATALOG.md" else info

        with mock.patch.object(catalog, "_stat_entry", side_effect=flagged):
            code, _, errors = self.cli("generate")
        self.assertEqual(code, 1)
        self.assertIn("Refusing to replace", errors)
        self.assertFalse((self.root / catalog.JSON_PATH).exists())
        self.assertEqual((self.root / catalog.MARKDOWN_PATH).read_text(), "Retained placeholder bytes.\n")

    def test_output_changed_during_write_is_preserved(self):
        self.put(catalog.JSON_PATH, "Original generated file.\n")
        original_fsync = catalog.os.fsync

        def concurrent_change(descriptor):
            self.put(catalog.JSON_PATH, "Other process wrote these bytes.\n")
            return original_fsync(descriptor)

        with mock.patch.object(catalog.os, "fsync", side_effect=concurrent_change):
            with self.assertRaisesRegex(catalog.CatalogError, "Output changed before replacement"):
                catalog._atomic_write(self.root, catalog.JSON_PATH, b"New catalog snapshot.\n")
        self.assertEqual((self.root / catalog.JSON_PATH).read_text(), "Other process wrote these bytes.\n")
        self.assertEqual(list((self.root / "docs/catalog").glob("*.tmp")), [])

    def test_scoped_symlink_ancestor_is_skipped(self):
        self.put("external/example/SKILL.md")
        (self.root / ".agents").symlink_to(self.root / "external", target_is_directory=True)
        snapshot = self.snapshot()
        self.assertEqual(snapshot["documents"], [])
        self.assertIn({"path": ".agents/skills", "reason": "UNSAFE_OR_UNAVAILABLE_ANCESTOR"}, snapshot["skipped_directories_or_symlinks"])

    def test_invalid_override_schema_and_date_are_rejected(self):
        self.overrides({}, schema_version=True)
        self.assertEqual(self.cli("generate")[0], 1)
        self.overrides({})
        code, _, errors = self.cli("generate", date="2026-10-24")
        self.assertEqual(code, 1)
        self.assertIn("differs from override as_of", errors)

    def test_malformed_stored_documents_fail_without_traceback(self):
        self.put("README.md")
        self.assertEqual(self.cli("generate")[0], 0)
        self.put(catalog.JSON_PATH, '{"documents": 42}\n')
        code, _, errors = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("Stored catalog documents must be an array", errors)

    def test_markdown_order_uses_source_date_then_path_not_mtime(self):
        self.put("docs/2020-01-01-z.md")
        self.put("docs/2026-01-01-b.md")
        self.put("docs/2026-01-01-a.md")
        self.put("docs/unknown.md")
        text = catalog.render_markdown(self.snapshot()).decode("utf-8")
        paths = ["docs/2026-01-01-a.md", "docs/2026-01-01-b.md", "docs/2020-01-01-z.md", "docs/unknown.md"]
        offsets = [text.index(f"[{path}]") for path in paths]
        self.assertEqual(offsets, sorted(offsets))


if __name__ == "__main__":
    unittest.main(verbosity=2)
