"""Verification checks for Task 8: System Health & Governance Registry light-theme styling."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HEALTH_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "views" / "SystemHealthView.tsx"


def test_system_health_and_governance_registry_use_theme_tokens() -> None:
    """System Health banners, Governance Registry card, and modals must use CSS theme tokens."""
    src = HEALTH_VIEW_PATH.read_text(encoding="utf-8")

    assert "rgba(22, 27, 34" not in src
    assert "#0D1117" not in src
    assert "#161B22" not in src
    assert "#30363D" not in src
    assert "#F0F6FC" not in src
    assert "background: 'var(--color-surface-subtle)'" in src
    assert "backgroundColor: 'var(--color-surface)'" in src
    assert "color: 'var(--color-text)'" in src
