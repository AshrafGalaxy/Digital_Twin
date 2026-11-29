"""Verification checks for Task 6: Recommendations KPI number contrast and light-theme surfaces."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REC_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "views" / "RecommendationsView.tsx"
ADVISORY_CARD_PATH = ROOT / "frontend" / "src" / "components" / "advisory" / "AdvisoryCard.tsx"
AUTH_MODAL_PATH = ROOT / "frontend" / "src" / "components" / "advisory" / "AuthorizeAdvisoryModal.tsx"
INDEX_CSS_PATH = ROOT / "frontend" / "src" / "index.css"


def test_recommendations_kpi_numbers_and_audit_header_use_theme_tokens() -> None:
    """Recommendations KPIs, active tabs, and audit log header must use theme tokens."""
    src = REC_VIEW_PATH.read_text(encoding="utf-8")

    assert "#F0F6FC" not in src
    assert "rgba(15, 15, 18, 0.7)" not in src
    assert "color: 'var(--color-text)'" in src
    assert "background: 'var(--color-surface-subtle)'" in src


def test_advisory_card_auth_modal_and_btn_secondary_use_theme_tokens() -> None:
    """AdvisoryCard audit drawer, AuthorizeAdvisoryModal, and .btn-secondary must adapt to light/dark themes."""
    card_src = ADVISORY_CARD_PATH.read_text(encoding="utf-8")
    modal_src = AUTH_MODAL_PATH.read_text(encoding="utf-8")
    css_src = INDEX_CSS_PATH.read_text(encoding="utf-8")

    assert "rgba(5, 5, 7, 0.75)" not in card_src
    assert "#F0F6FC" not in card_src
    assert "rgba(15, 15, 18, 0.8)" not in modal_src
    assert "rgba(0, 0, 0, 0.5)" not in modal_src
    assert "#F0F6FC" not in modal_src
    assert "background: var(--color-surface-raised);" in css_src
