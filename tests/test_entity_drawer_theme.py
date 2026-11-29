"""Verification checks for Task 9: EntityDetailDrawer light-theme surface and compact close button."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DRAWER_PATH = ROOT / "frontend" / "src" / "components" / "EntityDetailDrawer.tsx"


def test_entity_drawer_uses_theme_surface_and_compact_close_button() -> None:
    """EntityDetailDrawer must use theme surface/text tokens and a compact 28x28 close button."""
    src = DRAWER_PATH.read_text(encoding="utf-8")

    assert "backgroundColor: 'var(--bg-surface)'" in src
    assert "color: 'var(--text-main)'" in src
    assert "width: 28," in src
    assert "height: 28," in src
    assert "#FCA5A5" not in src
    assert "#22D3EE" not in src
    assert "rgba(0,0,0,0.3)" not in src
