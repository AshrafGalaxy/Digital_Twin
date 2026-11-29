"""Verification checks for Task 6: Recommendations KPI number contrast and light-theme surfaces."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REC_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "views" / "RecommendationsView.tsx"


def test_recommendations_kpi_numbers_and_audit_header_use_theme_tokens() -> None:
    """Recommendations KPIs, active tabs, and audit log header must use theme tokens."""
    src = REC_VIEW_PATH.read_text(encoding="utf-8")

    assert "#F0F6FC" not in src
    assert "rgba(15, 15, 18, 0.7)" not in src
    assert "color: 'var(--color-text)'" in src
    assert "background: 'var(--color-surface-subtle)'" in src
