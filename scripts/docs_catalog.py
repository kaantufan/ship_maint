#!/usr/bin/env python3
"""Inventory repository documents without hydrating File Provider placeholders.

Only explicit overrides establish temporal status. Filesystem modification times
are inventory metadata, never evidence that guidance or a plan is current.
"""

from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import date, datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import sys
from typing import Iterator
from urllib.parse import quote, unquote, urlsplit
import uuid

SCHEMA_VERSION = 1
DATALESS_FLAG = 0x40000000
HASH_LIMIT = 2 * 1024 * 1024
SNAPSHOT_LIMIT = 16 * 1024 * 1024
OVERRIDES_PATH = "docs/catalog/overrides.json"
JSON_PATH = "docs/catalog/documents.json"
MARKDOWN_PATH = "docs/catalog/DOCUMENT_CATALOG.md"
DOCUMENT_EXTENSIONS = {".md", ".html", ".pdf", ".docx", ".pptx", ".txt"}
DATA_EXTENSIONS = {".json", ".csv", ".yaml", ".yml"}
STATUS_ORDER = (
    "CURRENT_GUIDANCE", "REPORTED_UNTRIAGED", "UNREVIEWED",
    "HISTORICAL_SNAPSHOT", "SUPERSEDED_GUIDANCE",
)
OVERRIDE_STATUSES = set(STATUS_ORDER) - {"UNREVIEWED"}
README_DIRECTORIES = (
    "backend", "frontend", "mobile", "shared", "tests/e2e", "stress-test",
    "zapier-integration",
)
EXCLUDED_DIRECTORIES = {
    ".git", "node_modules", ".venv", "venv", "__pycache__", ".cache",
    ".next", ".vite", ".turbo", ".pytest_cache", "dist", "build", "out",
    "output", "outputs", "coverage", "playwright-report", "test-results",
    "test-artifacts", "artifacts", "backup", "backups", "logs", "tmp", "temp",
    "workspace", "workspaces", "worktree", "worktrees", ".worktrees",
    "recovery-worktrees", "god-dashboard", "evidence", "screenshots", "captures",
}
SENSITIVE_DIRECTORIES = {".ssh", ".aws", "secrets", "credentials", "pgdata"}
SENSITIVE_EXTENSIONS = {
    ".env", ".db", ".sqlite", ".sqlite3", ".sql", ".pem", ".key", ".p12",
    ".pfx", ".jks", ".keystore", ".dump", ".backup",
}
SENSITIVE_STEMS = {
    "secret", "secrets", "credentials", "service-account", "service_account",
    "client_secret", "oauth_credentials", "id_rsa", "id_ed25519",
}
DATE_IN_NAME = re.compile(r"(?<!\d)(20\d{2})[-_](\d{2})[-_](\d{2})(?!\d)")
URI_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


class CatalogError(Exception):
    """A safe catalog operation could not be completed."""


def _is_dataless(info: os.stat_result) -> bool:
    return bool(getattr(info, "st_flags", 0) & DATALESS_FLAG)


def _relative_path(value: str) -> str:
    if not isinstance(value, str) or not value or "\\" in value or "\x00" in value:
        raise CatalogError(f"Invalid repository-relative path: {value!r}")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or path.as_posix() != value or value == ".":
        raise CatalogError(f"Non-canonical repository-relative path: {value!r}")
    return value


def _is_sensitive(relative: str) -> bool:
    parts = PurePosixPath(relative).parts
    for part in parts:
        lowered = part.casefold()
        if lowered in SENSITIVE_DIRECTORIES or lowered.startswith(".env"):
            return True
    name = PurePosixPath(relative).name.casefold()
    return (
        PurePosixPath(name).suffix in SENSITIVE_EXTENSIONS
        or PurePosixPath(name).stem in SENSITIVE_STEMS
        or name in {".npmrc", ".pypirc", ".netrc"}
    )


def _is_generated(relative: str) -> bool:
    if relative in {JSON_PATH, MARKDOWN_PATH}:
        return True
    path = PurePosixPath(relative)
    return (
        path.parent.as_posix() == "docs/catalog"
        and path.name.casefold().startswith("validation")
        and path.suffix.casefold() == ".json"
    )


@contextmanager
def _directory_fd(root: Path, relative: str = "") -> Iterator[int]:
    """Open each path component without following symlinks."""
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(root, flags)
    try:
        root_info = os.fstat(descriptor)
        if not stat.S_ISDIR(root_info.st_mode) or _is_dataless(root_info):
            raise CatalogError(f"Directory is unavailable for a metadata scan: {root}")
        for component in PurePosixPath(relative).parts:
            info = os.stat(component, dir_fd=descriptor, follow_symlinks=False)
            if not stat.S_ISDIR(info.st_mode) or _is_dataless(info):
                raise CatalogError(f"Unsafe or dataless directory: {relative}")
            child = os.open(component, flags, dir_fd=descriptor)
            child_info = os.fstat(child)
            if (child_info.st_dev, child_info.st_ino) != (info.st_dev, info.st_ino) or _is_dataless(child_info):
                os.close(child)
                raise CatalogError(f"Directory changed during scan: {relative}")
            os.close(descriptor)
            descriptor = child
        yield descriptor
    finally:
        os.close(descriptor)


def _stat_entry(descriptor: int, name: str) -> os.stat_result:
    return os.stat(name, dir_fd=descriptor, follow_symlinks=False)


def _stat_relative(root: Path, relative: str) -> os.stat_result:
    path = PurePosixPath(_relative_path(relative))
    with _directory_fd(root, path.parent.as_posix() if path.parent != PurePosixPath(".") else "") as descriptor:
        return _stat_entry(descriptor, path.name)


def _read_resident(root: Path, relative: str, limit: int, expected=None) -> bytes:
    """Read only a resident regular file, checking identity before and after."""
    path = PurePosixPath(_relative_path(relative))
    parent = path.parent.as_posix() if path.parent != PurePosixPath(".") else ""
    with _directory_fd(root, parent) as directory:
        before = _stat_entry(directory, path.name)
        if not stat.S_ISREG(before.st_mode) or _is_dataless(before):
            raise CatalogError(f"Refusing content read of non-resident regular file: {relative}")
        if before.st_size > limit:
            raise CatalogError(f"File exceeds the content-read limit ({limit} bytes): {relative}")
        if expected is not None and _identity(before) != _identity(expected):
            raise CatalogError(f"File changed before content read: {relative}")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        descriptor = os.open(path.name, flags, dir_fd=directory)
        try:
            opened = os.fstat(descriptor)
            if not stat.S_ISREG(opened.st_mode) or _is_dataless(opened):
                raise CatalogError(f"Refusing content read after file-state change: {relative}")
            if _identity(opened) != _identity(before):
                raise CatalogError(f"File identity changed during open: {relative}")
            chunks = []
            total = 0
            while True:
                chunk = os.read(descriptor, min(65536, limit + 1 - total))
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise CatalogError(f"File grew beyond the content-read limit: {relative}")
                chunks.append(chunk)
            after = os.fstat(descriptor)
            if _identity(after) != _identity(before):
                raise CatalogError(f"File changed during content read: {relative}")
            return b"".join(chunks)
        finally:
            os.close(descriptor)


def _identity(info) -> tuple:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, _is_dataless(info))


def _date(value: str, field: str) -> str:
    try:
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError
    except ValueError as error:
        raise CatalogError(f"{field} must be an ISO date (YYYY-MM-DD)") from error
    return value


def _load_overrides(root: Path, requested_date: str | None) -> tuple[str, dict]:
    try:
        _stat_relative(root, OVERRIDES_PATH)
    except FileNotFoundError:
        return _date(requested_date or datetime.now(timezone.utc).date().isoformat(), "--date"), {}
    try:
        data = json.loads(_read_resident(root, OVERRIDES_PATH, HASH_LIMIT).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise CatalogError(f"Invalid override JSON: {error}") from error
    if not isinstance(data, dict) or type(data.get("schema_version")) is not int or data["schema_version"] != SCHEMA_VERSION:
        raise CatalogError("Override schema_version must be 1")
    configured_date = _date(data.get("as_of"), "Override as_of")
    as_of = _date(requested_date, "--date") if requested_date is not None else configured_date
    if as_of != configured_date:
        raise CatalogError(f"--date {as_of} differs from override as_of {configured_date}")
    documents = data.get("documents")
    if not isinstance(documents, dict):
        raise CatalogError("Override documents must be an object keyed by relative path")
    allowed = {"status", "category", "source_date", "reviewed_on", "reason", "superseded_by"}
    for relative, override in documents.items():
        _relative_path(relative)
        if _is_sensitive(relative) or _is_generated(relative):
            raise CatalogError(f"Override targets an excluded path: {relative}")
        if not isinstance(override, dict) or set(override) - allowed:
            raise CatalogError(f"Invalid override fields: {relative}")
        if override.get("status") not in OVERRIDE_STATUSES:
            raise CatalogError(f"Invalid override status: {relative}")
        for field in ("category", "reason"):
            if not isinstance(override.get(field), str) or not override[field].strip():
                raise CatalogError(f"Override {field} must be a nonempty string: {relative}")
        for field in ("source_date", "reviewed_on"):
            if field in override:
                _date(override[field], f"{relative} {field}")
        if "superseded_by" in override:
            _relative_path(override["superseded_by"])
            if override["superseded_by"] == relative:
                raise CatalogError(f"A document cannot supersede itself: {relative}")
    return as_of, documents


def _entries(root: Path, relative: str):
    with _directory_fd(root, relative) as descriptor:
        with os.scandir(descriptor) as iterator:
            names = sorted(entry.name for entry in iterator)
        return [(name, _stat_entry(descriptor, name)) for name in names]


def _is_document(relative: str, extensions: set[str]) -> bool:
    return PurePosixPath(relative).suffix.casefold() in extensions


def _scan(root: Path) -> tuple[list[tuple[str, os.stat_result, bool]], list[dict]]:
    candidates: dict[str, tuple[os.stat_result, bool]] = {}
    skipped = []

    def add(relative, info, metadata_only=False):
        if not _is_sensitive(relative) and not _is_generated(relative):
            candidates[relative] = (info, metadata_only or any(part.casefold().startswith("decision_pending_") for part in PurePosixPath(relative).parts))

    def tree(relative, extensions, metadata_only=False):
        try:
            info = _stat_relative(root, relative)
        except FileNotFoundError:
            return
        except (OSError, CatalogError):
            skipped.append({"path": relative, "reason": "UNSAFE_OR_UNAVAILABLE_ANCESTOR"})
            return
        if not stat.S_ISDIR(info.st_mode) or _is_dataless(info):
            skipped.append({"path": relative, "reason": "SYMLINK_OR_NON_DIRECTORY" if not stat.S_ISDIR(info.st_mode) else "DATALESS_DIRECTORY"})
            return
        for name, child in _entries(root, relative):
            child_path = f"{relative}/{name}"
            if _is_sensitive(child_path):
                continue
            if stat.S_ISDIR(child.st_mode):
                if name.casefold() not in EXCLUDED_DIRECTORIES:
                    tree(child_path, extensions, metadata_only)
            elif stat.S_ISLNK(child.st_mode):
                if _is_document(child_path, extensions):
                    add(child_path, child, metadata_only)
                else:
                    skipped.append({"path": child_path, "reason": "SYMLINK_NOT_TRAVERSED"})
            elif _is_document(child_path, extensions):
                add(child_path, child, metadata_only)

    for name, info in _entries(root, ""):
        if _is_document(name, DOCUMENT_EXTENSIONS) and not stat.S_ISDIR(info.st_mode):
            add(name, info)
    tree("docs", DOCUMENT_EXTENSIONS | DATA_EXTENSIONS)
    tree("reports", {".md", ".html", ".pdf", ".json"})
    tree("memory", {".md"})
    tree(".agents/skills", DOCUMENT_EXTENSIONS, metadata_only=True)
    tree(".claude", DOCUMENT_EXTENSIONS, metadata_only=True)
    tree(".codex/agents", {".toml"}, metadata_only=True)
    for directory in README_DIRECTORIES:
        try:
            info = _stat_relative(root, directory)
        except FileNotFoundError:
            continue
        except (OSError, CatalogError):
            skipped.append({"path": directory, "reason": "UNSAFE_OR_UNAVAILABLE_README_ANCESTOR"})
            continue
        if not stat.S_ISDIR(info.st_mode) or _is_dataless(info):
            skipped.append({"path": directory, "reason": "SYMLINK_OR_UNAVAILABLE_README_DIRECTORY"})
            continue
        for name, child in _entries(root, directory):
            if PurePosixPath(name).stem.casefold() == "readme" and _is_document(name, DOCUMENT_EXTENSIONS):
                add(f"{directory}/{name}", child)
    return [(path, *candidates[path]) for path in sorted(candidates)], sorted(skipped, key=lambda item: item["path"])


def _category(relative: str) -> str:
    path = PurePosixPath(relative)
    name = path.name.casefold()
    if relative.startswith((".agents/", ".claude/", ".codex/")) or name in {"agents.md", "claude.md", "memory.md"}:
        return "agent-guidance"
    if "security" in name or "openchamber" in name or "pentest" in name or "cybersec" in name:
        return "security-report"
    if "plan" in name or "plans" in path.parts:
        return "plan"
    if "audit" in name or "audits" in path.parts:
        return "audit-report"
    if "report" in name or "reports" in path.parts:
        return "report"
    if path.stem.casefold() == "readme":
        return "readme"
    if relative == OVERRIDES_PATH:
        return "catalog-configuration"
    return "reference-document"


def _filename_date(relative: str) -> str | None:
    dates = set()
    for match in DATE_IN_NAME.finditer(PurePosixPath(relative).name):
        try:
            dates.add(date(*map(int, match.groups())).isoformat())
        except ValueError:
            continue
    return dates.pop() if len(dates) == 1 else None


def _mtime(info) -> str:
    seconds, nanoseconds = divmod(info.st_mtime_ns, 1_000_000_000)
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + f".{nanoseconds:09d}Z"


def _record(root: Path, relative: str, info, metadata_only: bool, override: dict) -> dict:
    availability = (
        "SYMLINK" if stat.S_ISLNK(info.st_mode)
        else "NON_REGULAR" if not stat.S_ISREG(info.st_mode)
        else "DATALESS" if _is_dataless(info)
        else "RESIDENT"
    )
    record = {
        "path": relative, "size": info.st_size, "mtime_utc": _mtime(info),
        "availability": availability, "sha256": None,
        "status": "UNREVIEWED", "category": _category(relative),
        "reason": "Temporal status is unreviewed. File mtime does not validate document content.",
    }
    source_date = _filename_date(relative)
    if source_date is not None:
        record.update(source_date=source_date, source_date_basis="FILENAME")
    record.update(override)
    if "source_date" in override:
        record["source_date_basis"] = "EXPLICIT_OVERRIDE"
    if record["category"] == "plan" or "plan" in PurePosixPath(relative).name.casefold() or "plans" in PurePosixPath(relative).parts:
        record["completion_status"] = "UNKNOWN"
    if availability != "RESIDENT":
        record["hash_skip_reason"] = availability
    elif metadata_only:
        record["hash_skip_reason"] = "LOCAL_DECISION_QUEUE_METADATA_ONLY" if any(part.casefold().startswith("decision_pending_") for part in PurePosixPath(relative).parts) else "AGENT_METADATA_ONLY"
    elif info.st_size > HASH_LIMIT:
        record["hash_skip_reason"] = "OVER_HASH_LIMIT"
    else:
        try:
            record["sha256"] = hashlib.sha256(_read_resident(root, relative, HASH_LIMIT, info)).hexdigest()
        except (CatalogError, OSError) as error:
            record["availability"] = "UNREADABLE_OR_CHANGED"
            record["hash_skip_reason"] = str(error)
    return record


def build_snapshot(root: Path, requested_date: str | None = None) -> dict:
    as_of, overrides = _load_overrides(root, requested_date)
    candidates, skipped = _scan(root)
    paths = {path for path, _, _ in candidates}
    for relative, override in overrides.items():
        if relative not in paths:
            raise CatalogError(f"Override path is missing or outside the document scope: {relative}")
        if "superseded_by" in override:
            target = override["superseded_by"]
            if _is_sensitive(target):
                raise CatalogError(f"Superseding target is a sensitive path: {target}")
            try:
                info = _stat_relative(root, target)
            except (OSError, CatalogError) as error:
                raise CatalogError(f"Superseding target does not safely exist: {target}") from error
            if not stat.S_ISREG(info.st_mode):
                raise CatalogError(f"Superseding target is not a regular file: {target}")
    records = [_record(root, path, info, metadata_only, overrides.get(path, {})) for path, info, metadata_only in candidates]
    return {
        "schema_version": SCHEMA_VERSION, "as_of": as_of,
        "policy": {
            "hash_limit_bytes": HASH_LIMIT,
            "mtime_is_validation_date": False,
            "plan_completion_inferred": False,
            "default_status": "UNREVIEWED",
            "root_extensions": sorted(DOCUMENT_EXTENSIONS),
            "recursive_document_roots": ["docs", "reports", "memory"],
            "reports_extensions": [".html", ".json", ".md", ".pdf"],
            "memory_extensions": [".md"],
            "local_decision_queue_content_reads": False,
            "docs_additional_extensions": sorted(DATA_EXTENSIONS),
            "direct_readme_directories": list(README_DIRECTORIES),
            "agent_metadata_roots": [".agents/skills", ".claude", ".codex/agents"],
            "excluded_directory_names": sorted(EXCLUDED_DIRECTORIES),
            "generated_exclusions": [JSON_PATH, MARKDOWN_PATH, "docs/catalog/validation*.json"],
            "dataless_or_symlink_content_reads": False,
            "local_link_validation": "CURRENT_GUIDANCE Markdown paths only; fragments are not validated",
        },
        "counts": {
            "total": len(records),
            "by_status": dict(sorted(Counter(item["status"] for item in records).items())),
            "by_category": dict(sorted(Counter(item["category"] for item in records).items())),
            "by_availability": dict(sorted(Counter(item["availability"] for item in records).items())),
        },
        "skipped_directories_or_symlinks": skipped,
        "documents": records,
    }


def _cell(value) -> str:
    return str(value).replace("\\", "\\\\").replace("|", "\\|").replace("\r", " ").replace("\n", " ").replace("`", "\\`")


def render_markdown(snapshot: dict) -> bytes:
    lines = [
        "# Document catalog", "", f"Inventory date: **{snapshot['as_of']}**. Schema: {SCHEMA_VERSION}.", "",
        "Generated by `scripts/docs_catalog.py`; edit `overrides.json` to change classifications.",
        "A source date or file modification time does not prove current guidance, completion, or a resolved security finding.",
        "`REPORTED_UNTRIAGED` preserves a reported result without claiming independent validation or remediation.",
        "`DATALESS` records contain metadata only. Agent configuration trees are metadata only. Symlinks are never traversed.",
        "Resident regular documents up to 2 MiB have SHA-256 values in `documents.json`; larger or unavailable files are labeled there.",
        "Filename-derived dates are explicitly labeled in JSON. Plans retain unknown completion unless separately evidenced.",
        "Local-link checks cover current Markdown path existence; they do not validate URL availability or fragment anchors.", "",
        "## Coverage", "",
        "Root documents; recursive `docs/` documents and data reports; `reports/` Markdown, HTML, PDF and JSON; `memory/` Markdown; direct README files in selected applications; agent metadata.",
        "Local `decision_pending_*` queues retain metadata only and are not treated as accepted decisions.",
        "Dependencies, workspaces, backups, builds, outputs, logs, test artifacts, infrastructure secrets and databases are excluded.",
        "The full scope and exclusions are recorded in `documents.json`.", "",
        "| Status | Documents |", "| --- | ---: |",
    ]
    for status in STATUS_ORDER:
        lines.append(f"| {status} | {snapshot['counts']['by_status'].get(status, 0)} |")
    lines += [f"| **Total** | **{snapshot['counts']['total']}** |", ""]
    skipped = snapshot["skipped_directories_or_symlinks"]
    if skipped:
        lines += ["### Untraversed paths", ""]
        lines += [f"- `{_cell(item['path'])}`: {_cell(item['reason'])}" for item in skipped]
        lines.append("")
    for status in STATUS_ORDER:
        members = [item for item in snapshot["documents"] if item["status"] == status]
        if not members:
            continue
        lines += [f"## {status}", ""]
        for category in sorted({item["category"] for item in members}):
            lines += [f"### {_cell(category)}", "", "| Document | Source date | Reviewed on | File mtime UTC | Availability | Bytes | Classification reason |", "| --- | --- | --- | --- | --- | ---: | --- |"]
            records = sorted((item for item in members if item["category"] == category), key=lambda item: item["path"])
            records.sort(key=lambda item: item.get("source_date", ""), reverse=True)
            for item in records:
                url = quote(posixpath.relpath(item["path"], "docs/catalog"), safe="/.-_")
                reason = item.get("reason", "")
                if "superseded_by" in item:
                    reason += f" Superseded by: {item['superseded_by']}."
                if item.get("completion_status") == "UNKNOWN":
                    reason += " Plan completion: UNKNOWN."
                values = [
                    f"[{_cell(item['path'])}]({url})", item.get("source_date", "Not established"),
                    item.get("reviewed_on", "Not reviewed"), item["mtime_utc"],
                    item["availability"], item["size"], reason,
                ]
                lines.append("| " + " | ".join(_cell(value) if index else value for index, value in enumerate(values)) + " |")
            lines.append("")
    return ("\n".join(lines).rstrip() + "\n").encode("utf-8")


def _markdown_destinations(text: str) -> list[str]:
    # Remove code and comments before parsing destinations. This is deliberately
    # a path validator, not a Markdown renderer or fragment/anchor validator.
    text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    kept = []
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if fence:
            if marker and marker.group(1)[0] == fence[0] and len(marker.group(1)) >= len(fence):
                fence = None
            continue
        if marker:
            fence = marker.group(1)
        else:
            kept.append(line)
    text = "\n".join(kept)
    text = re.sub(r"(`+).*?\1", "", text, flags=re.DOTALL)
    destinations = []
    for match in re.finditer(r"^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)", text, re.MULTILINE):
        destinations.append(match.group(1).strip("<>"))
    for match in re.finditer(r"\]\(", text):
        cursor = match.end()
        while cursor < len(text) and text[cursor].isspace():
            cursor += 1
        if cursor >= len(text):
            continue
        if text[cursor] == "<":
            end = text.find(">", cursor + 1)
            if end != -1:
                destinations.append(text[cursor + 1:end])
            continue
        depth = 0
        value = []
        while cursor < len(text):
            char = text[cursor]
            if char == "\\" and cursor + 1 < len(text):
                value.append(text[cursor + 1])
                cursor += 2
                continue
            if char == "(" :
                depth += 1
            elif char == ")":
                if depth == 0:
                    break
                depth -= 1
            elif char.isspace() and depth == 0:
                break
            value.append(char)
            cursor += 1
        if value:
            destinations.append("".join(value))
    return sorted(set(destinations))


def _link_target(root: Path, document: str, destination: str) -> str | None:
    if not destination or destination.startswith(("#", "//")):
        return None
    destination = re.sub(r":\d+(?:-\d+)?$", "", destination)
    if URI_SCHEME.match(destination):
        # Browser/app schemes are not filesystem paths. No remote fetch occurs.
        return None
    try:
        path = unquote(urlsplit(destination).path)
    except ValueError as error:
        raise CatalogError(f"Malformed local link in {document}: {destination}") from error
    if not path:
        return None
    path = re.sub(r":\d+(?:-\d+)?$", "", path)
    root_prefix = root.as_posix().rstrip("/") + "/"
    if path.startswith(root_prefix):
        relative = path[len(root_prefix):]
    elif path.startswith("/"):
        relative = path.lstrip("/")
    else:
        relative = posixpath.join(posixpath.dirname(document), path)
    normalized = posixpath.normpath(relative)
    if normalized in {"", "."}:
        return None
    return _relative_path(normalized)


def validate_current_links(root: Path, snapshot: dict) -> list[str]:
    errors = []
    for item in snapshot["documents"]:
        if item["status"] != "CURRENT_GUIDANCE" or PurePosixPath(item["path"]).suffix.casefold() != ".md":
            continue
        if item["availability"] != "RESIDENT" or item.get("hash_skip_reason", "").endswith("METADATA_ONLY"):
            errors.append(f"Cannot safely validate current Markdown content: {item['path']} ({item['availability']})")
            continue
        try:
            content = _read_resident(root, item["path"], HASH_LIMIT).decode("utf-8")
            for destination in _markdown_destinations(content):
                try:
                    target = _link_target(root, item["path"], destination)
                    if target is not None:
                        info = _stat_relative(root, target)
                        if stat.S_ISLNK(info.st_mode):
                            raise CatalogError("target is a symlink")
                except (OSError, CatalogError) as error:
                    errors.append(f"Broken or unsafe local link in {item['path']}: {destination} ({error})")
        except (OSError, CatalogError, UnicodeDecodeError) as error:
            errors.append(f"Cannot validate current Markdown links: {item['path']} ({error})")
    return errors


def _json_bytes(snapshot: dict) -> bytes:
    return (json.dumps(snapshot, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def _ensure_catalog_directory(root: Path):
    for relative in ("docs", "docs/catalog"):
        path = PurePosixPath(relative)
        parent = path.parent.as_posix() if path.parent != PurePosixPath(".") else ""
        with _directory_fd(root, parent) as descriptor:
            try:
                info = _stat_entry(descriptor, path.name)
            except FileNotFoundError:
                os.mkdir(path.name, mode=0o755, dir_fd=descriptor)
            else:
                if not stat.S_ISDIR(info.st_mode) or _is_dataless(info):
                    raise CatalogError(f"Refusing output through unsafe directory: {relative}")


def _atomic_write(root: Path, relative: str, content: bytes):
    path = PurePosixPath(relative)
    with _directory_fd(root, path.parent.as_posix()) as descriptor:
        try:
            info = _stat_entry(descriptor, path.name)
        except FileNotFoundError:
            info = None
        if info is not None:
            if not stat.S_ISREG(info.st_mode) or _is_dataless(info):
                raise CatalogError(f"Refusing to replace non-resident regular output: {relative}")
            if _read_resident(root, relative, SNAPSHOT_LIMIT, info) == content:
                return
        temporary = f".{path.name}.{uuid.uuid4().hex}.tmp"
        temporary_fd = None
        try:
            temporary_fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644, dir_fd=descriptor)
            offset = 0
            while offset < len(content):
                written = os.write(temporary_fd, content[offset:])
                if written == 0:
                    raise CatalogError(f"Output write made no progress: {relative}")
                offset += written
            os.fsync(temporary_fd)
            os.close(temporary_fd)
            temporary_fd = None
            try:
                current = _stat_entry(descriptor, path.name)
            except FileNotFoundError:
                current = None
            if (info is None) != (current is None) or (
                info is not None and (
                    not stat.S_ISREG(current.st_mode) or _is_dataless(current)
                    or _identity(current) != _identity(info)
                )
            ):
                raise CatalogError(f"Output changed before replacement: {relative}")
            os.replace(temporary, path.name, src_dir_fd=descriptor, dst_dir_fd=descriptor)
        finally:
            if temporary_fd is not None:
                os.close(temporary_fd)
            try:
                os.unlink(temporary, dir_fd=descriptor)
            except FileNotFoundError:
                pass


def _snapshot_differences(stored: dict, expected: dict) -> list[str]:
    if stored == expected:
        return []
    errors = ["Catalog snapshot differs from the scoped files or classifications; regenerate after review."]
    old_documents = stored.get("documents", [])
    if not isinstance(old_documents, list):
        return errors + ["Stored catalog documents must be an array."]
    old = {item["path"]: item for item in old_documents if isinstance(item, dict) and isinstance(item.get("path"), str)}
    new = {item["path"]: item for item in expected["documents"]}
    for label, paths in (("Missing from filesystem/scope", old.keys() - new.keys()), ("New document", new.keys() - old.keys()), ("Changed document", {path for path in old.keys() & new.keys() if old[path] != new[path]})):
        errors += [f"{label}: {path}" for path in sorted(paths)]
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("generate", "check"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument("--date", help="Inventory date YYYY-MM-DD; defaults to override as_of, otherwise UTC today")
    args = parser.parse_args(argv)
    root = Path(os.path.abspath(args.root.expanduser()))
    try:
        root_info = os.lstat(root)
        if not stat.S_ISDIR(root_info.st_mode) or _is_dataless(root_info):
            raise CatalogError(f"Root must be a resident directory, not a symlink: {root}")
        snapshot = build_snapshot(root, args.date)
        if args.command == "generate":
            _ensure_catalog_directory(root)
            for output in (JSON_PATH, MARKDOWN_PATH):
                try:
                    info = _stat_relative(root, output)
                except FileNotFoundError:
                    continue
                if not stat.S_ISREG(info.st_mode) or _is_dataless(info):
                    raise CatalogError(f"Refusing to replace non-resident regular output: {output}")
            _atomic_write(root, JSON_PATH, _json_bytes(snapshot))
            _atomic_write(root, MARKDOWN_PATH, render_markdown(snapshot))
            print(f"Generated {JSON_PATH} and {MARKDOWN_PATH}: {snapshot['counts']['total']} documents, as of {snapshot['as_of']}.")
            return 0
        errors = []
        try:
            stored = json.loads(_read_resident(root, JSON_PATH, SNAPSHOT_LIMIT).decode("utf-8"))
            if not isinstance(stored, dict):
                raise CatalogError("Stored catalog must be a JSON object")
            errors.extend(_snapshot_differences(stored, snapshot))
        except (OSError, CatalogError, UnicodeDecodeError, json.JSONDecodeError) as error:
            errors.append(f"Cannot read catalog snapshot safely: {error}")
        try:
            if _read_resident(root, MARKDOWN_PATH, SNAPSHOT_LIMIT) != render_markdown(snapshot):
                errors.append("Readable catalog is missing, edited, or stale; regenerate after review.")
        except (OSError, CatalogError) as error:
            errors.append(f"Cannot read readable catalog safely: {error}")
        errors.extend(validate_current_links(root, snapshot))
        errors += [f"Sensitive path was cataloged: {item['path']}" for item in snapshot["documents"] if _is_sensitive(item["path"])]
        if errors:
            for error in errors:
                print(f"ERROR: {error}", file=sys.stderr)
            return 1
        print(f"Catalog check passed: {snapshot['counts']['total']} documents, as of {snapshot['as_of']}; current Markdown local paths verified.")
        return 0
    except (OSError, CatalogError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
