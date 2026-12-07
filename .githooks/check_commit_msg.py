#!/usr/bin/env python3
"""
commit-msg Git Hook for Digital Twin Smart City Platform.

Enforces rules defined in AGENTS.md:
1. Commit message subject length must be strictly < 60 characters.
2. Strictly NEVER include the word 'phase' or phase tags (e.g. 'Phase 8', 'P4B').
3. Conventional commit prefix (feat, fix, refactor, test, chore, docs, perf, style, ci, build).
4. Strictly NO raw emojis in the commit message.
5. Strictly NO em dashes (\u2014) or en dashes (\u2013).
"""

import sys
import re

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
    flags=re.UNICODE
)

CONVENTIONAL_PATTERN = re.compile(
    r"^(feat|fix|refactor|test|chore|docs|perf|style|ci|build)(\([a-zA-Z0-9_\-\./]+\))?!?: .+"
)

PHASE_PATTERN = re.compile(r"(?i)\bphase\b|\bP\d+[A-Za-z0-9]*\b")


# All dangerous non-printable ASCII control characters + Unicode replacement char U+FFFD + TAB
CONTROL_AND_TAB_PATTERN = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd\t]")
TRUNCATED_NPM_PATTERN = re.compile(r"(?m)^\s*(?:[-*+]\s+)?pm(?:\s+--prefix|\s+run|\s+test|\s+ci|\s+install)\b")


def validate_commit_message_text(full_message: str) -> tuple[bool, str]:
    """Validates commit message subject and body against AGENTS.md hygiene and scoping rules."""
    lines = [line.rstrip("\r\n") for line in full_message.splitlines() if not line.strip().startswith("#")]
    non_empty = [line.strip() for line in lines if line.strip()]
    if not non_empty:
        return False, "[GIT HOOK ERROR] Commit message cannot be empty."

    subject = non_empty[0]
    body_text = "\n".join(lines)

    # Rule 1: Subject length < 60 characters
    if len(subject) >= 60:
        return (
            False,
            f"[GIT HOOK ERROR] Commit message subject exceeds 60 characters ({len(subject)} chars):\n  '{subject}'\nPer AGENTS.md Section 7, commit messages must strictly be <60 characters.",
        )

    # Rule 2: Strictly NO word 'phase' or phase tags
    match_phase = PHASE_PATTERN.search(subject)
    if match_phase:
        return (
            False,
            f"[GIT HOOK ERROR] Commit message contains forbidden word or tag '{match_phase.group(0)}':\n  '{subject}'\nPer AGENTS.md Section 7, strictly NEVER include the word 'phase' or phase tags.",
        )

    # Rule 3: Strictly NO raw emojis across subject or body
    if EMOJI_PATTERN.search(body_text):
        return False, "[GIT HOOK ERROR] Commit message contains raw emojis (prohibited by AGENTS.md Section 2.6)."

    # Rule 4: Strictly NO em dashes or en dashes across subject or body
    if "\u2014" in body_text or "\u2013" in body_text:
        return False, "[GIT HOOK ERROR] Commit message contains em dash or en dash (AGENTS.md Section 2.7)."

    # Rule 5: Strictly NO ASCII control characters, literal tabs, or truncated shell artifacts
    ctrl = CONTROL_AND_TAB_PATTERN.findall(body_text)
    if ctrl:
        codes = ", ".join(f"0x{ord(c):02x}" for c in sorted(set(ctrl), key=ord))
        return (
            False,
            f"[GIT HOOK ERROR] Commit message contains illegal control/tab characters ({codes}). Avoid unescaped backticks in @" + '"..."@' + " PowerShell strings.",
        )
    if TRUNCATED_NPM_PATTERN.search(body_text) or re.search(r"\\(?:tests|frontend|backend|ml|scripts|docs)[\\/]", body_text):
        return (
            False,
            "[GIT HOOK ERROR] Commit message appears corrupted by shell escape expansion (e.g. truncated 'pm' or leading backslash before path).",
        )

    # Rule 6: Conventional Commit Syntax
    if not CONVENTIONAL_PATTERN.match(subject):
        return (
            False,
            f"[GIT HOOK ERROR] Commit message does not follow Conventional Commits syntax:\n  '{subject}'\nAllowed prefixes: feat, fix, refactor, test, chore, docs, perf, style, ci, build.",
        )

    # Rule 7: Strictly NO domain word 'road' in commit message
    road_pattern = re.compile(r"(?i)\broads?\b")
    match_road = road_pattern.search(body_text)
    if match_road:
        return (
            False,
            f"[GIT HOOK ERROR] Commit message contains forbidden domain word '{match_road.group(0)}':\nPer AGENTS.md Rule 8, use 'segment', 'edge', 'link', 'corridor', or 'arterial'.",
        )

    return True, ""


def main() -> int:
    if len(sys.argv) < 2:
        print("[GIT HOOK ERROR] Path to commit message file missing.")
        return 1

    msg_file = sys.argv[1]
    try:
        with open(msg_file, "r", encoding="utf-8") as f:
            raw_text = f.read()
    except Exception as e:
        print(f"[GIT HOOK ERROR] Could not read commit message file: {e}")
        return 1

    ok, err_msg = validate_commit_message_text(raw_text)
    if not ok:
        print(err_msg)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
