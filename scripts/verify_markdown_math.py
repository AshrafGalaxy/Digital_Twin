#!/usr/bin/env python3
"""
verify_markdown_math.py

Automated validator for Markdown documents, LaTeX math notation integrity, and
ASCII/PowerShell escape corruption hygiene (AGENTS.md Rule 11).
1. Detects ALL dangerous non-printable ASCII control characters (NUL..BS, VT, FF,
   SO..US, DEL, U+FFFD replacement char).
2. Detects PowerShell backtick-escape corruption (literal tabs in prose, truncated
   commands like newline + 'pm --prefix', and mangled backslash identifiers).
3. Enforces zero em/en dashes and zero raw emojis in strict mode (issues/PRs/commits).
4. Verifies balanced LaTeX math delimiters ($$) and braces ({, }).
5. Supports both repo-wide Markdown scans and standalone --text-file checks before
   GitHub issue/comment publishing or git commits.
"""

import argparse
import re
import sys
from pathlib import Path
from typing import List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent

EXCLUDED_DIRS = {
    ".venv",
    "node_modules",
    ".git",
    "dist",
    "build",
    ".pytest_cache",
    "__pycache__",
}

# All dangerous non-printable ASCII control characters + Unicode replacement char U+FFFD
# Keeps standard whitespace \n (0x0a), \r (0x0d), and \t (0x09 checked separately below)
CONTROL_CHAR_PATTERN = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]")

# Backslash-wrapped corrupted identifiers outside fenced code blocks
ESCAPED_IDENTIFIER_PATTERN = re.compile(r"\\[A-Z]+-[A-Z0-9-]+\\")

# PowerShell backtick-t corruption: e.g. \tests, \timestamp, \traffic, \tsc, \transformerLossKw
TAB_TRUNCATED_TOKEN_PATTERN = re.compile(
    r"\t(?:ests?|imestamp|raffic|arget|sc|elem|imezone|echnical|ransformer|ype|itle|rue|oken|able|rigger|emplate)\b"
)

# PowerShell backtick-n before "npm", "num_vars", "new Date" splits into newline + truncated word
TRUNCATED_NPM_PATTERN = re.compile(
    r"^\s*(?:[-*+]\s+)?(?:pm(?:\s+--prefix|\s+run|\s+test|\s+ci|\s+install)|ew\s+Date\(|um_vars\b|ul\b)"
)

EMOJI_PATTERN = re.compile(
    "["
    "\U0001F600-\U0001F64F"
    "\U0001F300-\U0001F5FF"
    "\U0001F680-\U0001F6FF"
    "\U0001F1E0-\U0001F1FF"
    "\U00002702-\U000027B0"
    "\U000024C2-\U0001F251"
    "\U0001F900-\U0001F9FF"
    "\U0001FA70-\U0001FAFF"
    "\U00002600-\U000026FF"
    "]+",
    flags=re.UNICODE,
)


def check_text_integrity(
    content: str,
    enforce_no_dashes: bool = False,
    enforce_no_emojis: bool = False,
    reject_tabs: bool = True,
) -> List[Tuple[int, str]]:
    """Inspects raw Markdown/text content for control chars, escape truncation, and broken math."""
    errors: List[Tuple[int, str]] = []
    # Normalize CRLF line endings first; any remaining bare \r is backtick-r corruption
    normalized = content.replace("\r\n", "\n")
    lines = normalized.split("\n")

    in_code_block = False
    non_code_lines: List[Tuple[int, str]] = []

    for line_idx, line in enumerate(lines, start=1):
        stripped = line.strip()

        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_code_block = not in_code_block
            continue

        # 1. Non-printable ASCII control characters (incl. bare \r) & U+FFFD are always illegal
        if "\r" in line:
            errors.append((line_idx, "Contains bare CR (\\r / 0x0d) character (PowerShell backtick-r corruption)"))
        ctrl_matches = CONTROL_CHAR_PATTERN.findall(line)
        if ctrl_matches:
            codes = ", ".join(f"0x{ord(c):02x}" for c in sorted(set(ctrl_matches), key=ord))
            errors.append(
                (line_idx, f"Contains illegal ASCII control characters ({codes}) or U+FFFD replacement glyph")
            )

        # 2. PowerShell backtick-n / backtick-t / backslash truncation checks
        if TAB_TRUNCATED_TOKEN_PATTERN.search(line):
            errors.append(
                (line_idx, "Contains literal tab followed by truncated token fragment (PowerShell backtick-t corruption)")
            )

        if TRUNCATED_NPM_PATTERN.search(line):
            errors.append(
                (line_idx, "Contains truncated 'pm ...' fragment (likely PowerShell backtick-n corruption of `npm`)")
            )

        if not in_code_block:
            non_code_lines.append((line_idx, line))

            if reject_tabs and "\t" in line:
                errors.append(
                    (line_idx, "Contains literal TAB character in Markdown prose (use spaces or code spans)")
                )

            mangled_id = ESCAPED_IDENTIFIER_PATTERN.search(line)
            if mangled_id:
                errors.append(
                    (
                        line_idx,
                        f"Contains corrupted shell escape identifier: '{mangled_id.group(0)}' (use code backticks instead)",
                    )
                )

            if re.search(r"(?:^|\s)\\(?:tests|frontend|backend|ml|scripts|docs)/[^\s]*", line):
                errors.append(
                    (line_idx, "Contains file path with unexpected leading backslash escape (use forward slashes in backticks)")
                )

        # 3. Strict hygiene checks (used for commits, GitHub issues, and comments)
        if enforce_no_dashes and ("\u2014" in line or "\u2013" in line):
            errors.append((line_idx, "Contains forbidden em dash or en dash (use hyphen '-', colon ':', or comma)"))

        if enforce_no_emojis and EMOJI_PATTERN.search(line):
            errors.append((line_idx, "Contains forbidden emoji character (AGENTS.md Section 2.6)"))

    # 4. Block-level math delimiter balance check ($$) outside fenced code blocks
    display_math_occurrences: List[int] = []
    for line_idx, line in non_code_lines:
        count = line.count("$$")
        for _ in range(count):
            display_math_occurrences.append(line_idx)

    if len(display_math_occurrences) % 2 != 0:
        errors.append(
            (
                display_math_occurrences[-1] if display_math_occurrences else 1,
                f"Unbalanced display math ($$) delimiter detected: total count is {len(display_math_occurrences)} (odd)",
            )
        )

    # 5. Brace balancing inside display math ($$ ... $$) and fenced math (```math ... ```)
    math_blocks: List[Tuple[int, str]] = []
    parts = content.split("$$")
    if len(parts) >= 3 and len(parts) % 2 == 1:
        current_line = 1
        for idx, part in enumerate(parts):
            lines_in_part = part.count("\n")
            if idx % 2 == 1:
                math_blocks.append((current_line, part))
            current_line += lines_in_part

    in_math_block = False
    math_block_start = 1
    math_buffer: List[str] = []
    for line_idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped == "```math":
            in_math_block = True
            math_block_start = line_idx
            math_buffer = []
            continue
        if in_math_block and stripped == "```":
            in_math_block = False
            math_blocks.append((math_block_start, "\n".join(math_buffer)))
            math_buffer = []
            continue
        if in_math_block:
            math_buffer.append(line)

    for start_line, block_text in math_blocks:
        open_braces = 0
        for char_idx, char in enumerate(block_text):
            if char == "{" and (char_idx == 0 or block_text[char_idx - 1] != "\\"):
                open_braces += 1
            elif char == "}" and (char_idx == 0 or block_text[char_idx - 1] != "\\"):
                open_braces -= 1
                if open_braces < 0:
                    errors.append((start_line, "Unbalanced closing brace '}' inside LaTeX math block"))
                    break
        if open_braces > 0:
            errors.append((start_line, f"Unbalanced open brace '{{' inside LaTeX math block ({open_braces} unclosed)"))

    return errors


def check_file_integrity(
    file_path: Path,
    enforce_no_dashes: bool = False,
    enforce_no_emojis: bool = False,
) -> List[Tuple[int, str]]:
    """Inspects a single markdown/text file for formatting, encoding, and LaTeX math defects."""
    try:
        content = file_path.read_text(encoding="utf-8")
    except Exception as e:
        return [(1, f"Failed to read file as UTF-8: {e}")]
    return check_text_integrity(
        content,
        enforce_no_dashes=enforce_no_dashes,
        enforce_no_emojis=enforce_no_emojis,
        reject_tabs=True,
    )


def collect_markdown_files(paths: Optional[List[str]] = None) -> List[Path]:
    """Finds all target markdown files in the repository."""
    if paths:
        target_files = []
        for p in paths:
            path_obj = Path(p)
            if path_obj.is_file() and path_obj.suffix.lower() == ".md":
                target_files.append(path_obj.resolve())
        return target_files

    all_files = []
    for p in ROOT_DIR.rglob("*.md"):
        parts = p.relative_to(ROOT_DIR).parts
        if any(excluded in parts for excluded in EXCLUDED_DIRS):
            continue
        all_files.append(p)
    return sorted(all_files)


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify markdown, LaTeX math, and escape hygiene.")
    parser.add_argument("--files", nargs="*", help="Optional list of specific .md files to verify.")
    parser.add_argument("--text-file", help="Validate an arbitrary text/markdown file (commit, issue, comment) before use.")
    parser.add_argument("--strict", action="store_true", help="Also enforce zero em/en dashes and zero emojis.")
    args = parser.parse_args()

    if args.text_file:
        target = Path(args.text_file)
        errors = check_file_integrity(
            target,
            enforce_no_dashes=args.strict,
            enforce_no_emojis=args.strict,
        )
        if errors:
            for line_no, msg in errors:
                print(f"[ERROR] {target}:{line_no}: {msg}")
            print(f"\n[FAIL] Found {len(errors)} integrity defect(s) in {target}.")
            return 1
        print(f"[OK] Text integrity verified cleanly for {target}.")
        return 0

    files_to_check = collect_markdown_files(args.files)
    if not files_to_check:
        print("[OK] No markdown files found to verify.")
        return 0

    total_errors = 0
    checked_count = 0

    for file_path in files_to_check:
        rel_path = file_path.relative_to(ROOT_DIR) if file_path.is_relative_to(ROOT_DIR) else file_path
        errors = check_file_integrity(
            file_path,
            enforce_no_dashes=args.strict,
            enforce_no_emojis=args.strict,
        )
        checked_count += 1
        if errors:
            for line_no, msg in errors:
                print(f"[ERROR] {rel_path}:{line_no}: {msg}")
                total_errors += 1

    if total_errors > 0:
        print(f"\n[FAIL] Found {total_errors} integrity defect(s) across {checked_count} file(s).")
        return 1

    print(f"[OK] Markdown and LaTeX math integrity verified cleanly across {checked_count} file(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
