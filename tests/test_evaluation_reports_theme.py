"""Verification checks for Task 7: Evaluation Reports light-theme boxes and typography."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EVAL_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "views" / "PilotEvaluationView.tsx"


def test_evaluation_reports_use_theme_tokens() -> None:
    """Benchmarks, coverage boxes, and briefing KPI values must use CSS theme tokens."""
    src = EVAL_VIEW_PATH.read_text(encoding="utf-8")

    assert "#F0F6FC" not in src
    assert "rgba(255,255,255,0.02)" not in src
    assert "rgba(255,255,255,0.06)" not in src
    assert "background: 'var(--color-surface-subtle)'" in src
    assert "color: 'var(--text-main)'" in src
