#!/usr/bin/env python3
"""
gh_publish.py

Sanctioned GitHub Issue and Comment publication helper enforcing AGENTS.md Rule 11.
Validates all titles, bodies, and comments BEFORE invoking `gh`, preventing shell
escape corruption (PowerShell backtick-escape control characters, raw tabs, truncated
`npm` commands, orphaned backslashes, em/en dashes, emojis, or broken math blocks).
"""

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from scripts.verify_markdown_math import check_text_integrity  # noqa: E402


def validate_publish_payload(title: Optional[str], body: str) -> List[Tuple[str, int, str]]:
    """Validates optional issue title and markdown body before publishing to GitHub."""
    failures: List[Tuple[str, int, str]] = []
    if title is not None:
        for line_no, msg in check_text_integrity(
            title,
            enforce_no_dashes=True,
            enforce_no_emojis=True,
            reject_tabs=True,
        ):
            failures.append(("title", line_no, msg))
    for line_no, msg in check_text_integrity(
        body,
        enforce_no_dashes=True,
        enforce_no_emojis=True,
        reject_tabs=True,
    ):
        failures.append(("body", line_no, msg))
    return failures


def _read_body(body_file: str) -> str:
    if body_file == "-":
        return sys.stdin.read()
    return Path(body_file).read_text(encoding="utf-8")


def _run_gh_with_tempfile(cmd_builder, body: str) -> int:
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", suffix=".md", delete=False, newline="\n"
        ) as handle:
            handle.write(body)
            tmp_path = Path(handle.name)
        cmd = cmd_builder(str(tmp_path))
        res = subprocess.run(cmd)
        return res.returncode
    finally:
        if tmp_path and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def audit_github_issues(limit: int = 200) -> int:
    """Scans all repository GitHub issues and comments for control chars and escape corruption."""
    res = subprocess.run(
        [
            "gh",
            "issue",
            "list",
            "--state",
            "all",
            "--limit",
            str(limit),
            "--json",
            "number,title,body,comments,url",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if res.returncode != 0:
        print(res.stderr or "[FAIL] gh issue list failed.", file=sys.stderr)
        return res.returncode

    issues = json.loads(res.stdout)
    defect_count = 0
    for item in sorted(issues, key=lambda x: x["number"]):
        num = item["number"]
        for field in ("title", "body"):
            val = item.get(field) or ""
            errs = check_text_integrity(val, reject_tabs=True)
            for line_no, msg in errs:
                print(f"[ISSUE #{num} {field}:{line_no}] {msg}")
                defect_count += 1
        for idx, comment in enumerate(item.get("comments") or []):
            c_body = comment.get("body") or ""
            errs = check_text_integrity(c_body, reject_tabs=True)
            for line_no, msg in errs:
                print(f"[ISSUE #{num} comment#{idx} ({comment.get('url', '')}):{line_no}] {msg}")
                defect_count += 1

    if defect_count > 0:
        print(f"\n[FAIL] Detected {defect_count} integrity defect(s) across {len(issues)} GitHub issues.")
        return 1
    print(f"[OK] All {len(issues)} GitHub issues and their comments passed hygiene validation cleanly.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Validated GitHub issue/comment publisher and auditor.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_create = subparsers.add_parser("issue-create", help="Create a validated GitHub issue.")
    p_create.add_argument("--title", required=True)
    p_create.add_argument("--body-file", required=True, help="Path to Markdown body file or '-' for stdin.")
    p_create.add_argument("--label", default="")

    p_edit = subparsers.add_parser("issue-edit", help="Edit a GitHub issue body cleanly.")
    p_edit.add_argument("number", type=int)
    p_edit.add_argument("--title", default=None)
    p_edit.add_argument("--body-file", required=True)

    p_comment = subparsers.add_parser("issue-comment", help="Post a validated comment on a GitHub issue.")
    p_comment.add_argument("number", type=int)
    p_comment.add_argument("--body-file", required=True)

    p_cedit = subparsers.add_parser("comment-edit", help="Update an existing issue comment by databaseId or REST id.")
    p_cedit.add_argument("comment_id", type=int)
    p_cedit.add_argument("--repo", default="AshrafGalaxy/Digital_Twin")
    p_cedit.add_argument("--body-file", required=True)

    p_audit = subparsers.add_parser("audit", help="Scan all repository GitHub issues and comments for corruption.")
    p_audit.add_argument("--limit", type=int, default=200)

    args = parser.parse_args()

    if args.command == "audit":
        return audit_github_issues(limit=args.limit)

    body = _read_body(args.body_file)
    title = getattr(args, "title", None)
    failures = validate_publish_payload(title, body)
    if failures:
        for scope, line_no, msg in failures:
            print(f"[PUBLISH BLOCKED] {scope}:{line_no}: {msg}", file=sys.stderr)
        print("[FAIL] Aborted GitHub publication due to text/escape corruption.", file=sys.stderr)
        return 1

    if args.command == "issue-create":
        def build_cmd(tmp_file: str) -> List[str]:
            cmd = ["gh", "issue", "create", "--title", args.title, "--body-file", tmp_file]
            if args.label:
                cmd.extend(["--label", args.label])
            return cmd

        return _run_gh_with_tempfile(build_cmd, body)

    if args.command == "issue-edit":
        def build_cmd(tmp_file: str) -> List[str]:
            cmd = ["gh", "issue", "edit", str(args.number), "--body-file", tmp_file]
            if args.title:
                cmd.extend(["--title", args.title])
            return cmd

        return _run_gh_with_tempfile(build_cmd, body)

    if args.command == "issue-comment":
        return _run_gh_with_tempfile(
            lambda tmp_file: ["gh", "issue", "comment", str(args.number), "--body-file", tmp_file],
            body,
        )

    if args.command == "comment-edit":
        tmp_path: Optional[Path] = None
        try:
            payload = json.dumps({"body": body}, ensure_ascii=False)
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", suffix=".json", delete=False, newline="\n"
            ) as handle:
                handle.write(payload)
                tmp_path = Path(handle.name)
            res = subprocess.run(
                [
                    "gh",
                    "api",
                    "--method",
                    "PATCH",
                    f"repos/{args.repo}/issues/comments/{args.comment_id}",
                    "--input",
                    str(tmp_path),
                ]
            )
            return res.returncode
        finally:
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)

    return 1


if __name__ == "__main__":
    sys.exit(main())
