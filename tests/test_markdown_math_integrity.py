"""
test_markdown_math_integrity.py

Automated hermetic tests enforcing AGENTS.md Rule 11:
1. Unit tests for Markdown formatting, LaTeX syntax, and shell-escape validation.
2. Full repository scan verifying zero broken math blocks or corrupted escapes across all documentation.
"""

from pathlib import Path
import importlib.util
import pytest
from scripts.verify_markdown_math import (
    check_file_integrity,
    check_text_integrity,
    collect_markdown_files,
)
from scripts.gh_publish import validate_publish_payload

ROOT_DIR = Path(__file__).resolve().parent.parent


def _load_commit_msg_validator():
    hook_path = ROOT_DIR / ".githooks" / "check_commit_msg.py"
    spec = importlib.util.spec_from_file_location("check_commit_msg", hook_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.validate_commit_message_text


def test_validator_detects_corrupted_shell_escape(tmp_path):
    """Verifies that mangled shell escape identifiers like \\BUG-54\\ are rejected."""
    sample_file = tmp_path / "corrupted_id.md"
    sample_file.write_text("# Title\n\n- **Defect:** \\BUG-54\\\n", encoding="utf-8")

    errors = check_file_integrity(sample_file)
    assert len(errors) == 1
    assert "corrupted shell escape identifier" in errors[0][1]


def test_validator_detects_ascii_control_characters(tmp_path):
    """Verifies that all PowerShell backtick-mangled control characters are rejected."""
    sample_file = tmp_path / "control_chars.md"
    sample_file.write_text("# Title\n\nSome text with \x00, \x07, \x08, \x0b, and \x0c.\n", encoding="utf-8")

    errors = check_file_integrity(sample_file)
    assert len(errors) == 1
    assert "illegal ASCII control characters" in errors[0][1]


def test_validator_detects_powershell_tab_and_npm_truncation():
    """Verifies literal tab truncation (`timestamp`, `tests/`) and `pm --prefix` are caught."""
    corrupted = (
        "## Acceptance Criteria\n"
        "- Compute \timestamp from \tests/test_power_balance.py.\n"
        "- pm --prefix frontend test passes cleanly.\n"
    )
    errors = check_text_integrity(corrupted, enforce_no_dashes=True, enforce_no_emojis=True, reject_tabs=True)
    msgs = " | ".join(msg for _, msg in errors)
    assert "literal TAB character" in msgs or "truncated token fragment" in msgs
    assert "truncated 'pm ...' fragment" in msgs


def test_gh_publish_blocks_control_chars_before_gh():
    """Ensures gh_publish validator blocks corrupted issue bodies and comments before calling gh."""
    failures = validate_publish_payload(
        "[BUG-80] Clean title",
        "Broken \x08ess_optimizer and \x0ceederLengthKm and \x07ctive_kw\n",
    )
    assert "PowerShell backtick-r" in "\n".join(
        m for _, m in check_text_integrity("Bad \rankedSegments\n", reject_tabs=True)
    )
    assert len(failures) >= 1
    assert any("illegal ASCII control characters" in msg for _, _, msg in failures)


def test_commit_msg_hook_blocks_body_control_chars_and_dashes():
    """Ensures git commit-msg hook validates body control chars, tabs, truncated npm, and dashes."""
    validate = _load_commit_msg_validator()

    ok_bad_ctrl, msg_ctrl = validate("fix(ui): clean subject\n\n- Broken \x08ody line.\n")
    assert not ok_bad_ctrl
    assert "control/tab" in msg_ctrl

    ok_bad_dash, msg_dash = validate("fix(ui): clean subject\n\n- Em dash \u2014 in body.\n")
    assert not ok_bad_dash
    assert "em dash" in msg_dash

    ok_clean, msg_clean = validate("fix(ui): clean subject\n\n- Valid bullet cleanly formatted.\n\nCloses #120\n")
    assert ok_clean, msg_clean


def test_validator_detects_unbalanced_display_math(tmp_path):
    """Verifies that an odd number of $$ delimiters is rejected."""
    sample_file = tmp_path / "unbalanced_display.md"
    sample_file.write_text("# Title\n\n$$ C_0 = \\frac{1.5 L + 5}{1 - Y} \n\nNo closing delimiter.", encoding="utf-8")

    errors = check_file_integrity(sample_file)
    assert any("Unbalanced display math" in msg for _, msg in errors)


def test_validator_detects_unbalanced_braces_in_math_block(tmp_path):
    """Verifies that unbalanced braces within LaTeX math blocks are rejected."""
    sample_file = tmp_path / "unbalanced_braces.md"
    sample_file.write_text("# Title\n\n$$\n\\frac{a}{b\n$$\n", encoding="utf-8")

    errors = check_file_integrity(sample_file)
    assert any("Unbalanced open brace" in msg for _, msg in errors)


def test_validator_accepts_clean_math_and_plain_text(tmp_path):
    """Verifies that valid LaTeX math and plain text pass cleanly."""
    sample_file = tmp_path / "valid_doc.md"
    sample_file.write_text(
        "# Title\n\n"
        "Here is plain text: `C_0 = (1.5 * L + 5) / (1 - Y)`.\n\n"
        "$$\n"
        "C_0 = \\frac{1.5 L + 5}{1 - Y}\n"
        "$$\n\n"
        "```math\n"
        "P_{\\text{grid}}(t) = P_{\\text{load}}(t) - \\hat{P}_{\\text{pv}}(t)\n"
        "```\n",
        encoding="utf-8"
    )

    errors = check_file_integrity(sample_file)
    assert len(errors) == 0


def test_repository_all_markdown_files_pass_integrity():
    """Scans all markdown files in the repository and verifies 100% clean integrity."""
    files = collect_markdown_files()
    assert len(files) > 0, "Expected to find repository markdown files"

    all_failures = []
    for f in files:
        rel = f.relative_to(ROOT_DIR)
        errors = check_file_integrity(f)
        for line_no, msg in errors:
            all_failures.append(f"{rel}:{line_no}: {msg}")

    assert len(all_failures) == 0, f"Found {len(all_failures)} markdown integrity issues:\n" + "\n".join(all_failures)
