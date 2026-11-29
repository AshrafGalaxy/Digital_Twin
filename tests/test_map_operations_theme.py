"""Verification checks for Operations hover card and junction marker light-theme styling."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MAP_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "MapOperationsView.tsx"
INDEX_CSS_PATH = ROOT / "frontend" / "src" / "index.css"


def test_building_hover_card_and_junction_hover_use_theme_tokens() -> None:
    """Building hover card and junction hover/selected pill must use CSS theme tokens."""
    map_src = MAP_VIEW_PATH.read_text(encoding="utf-8")
    css_src = INDEX_CSS_PATH.read_text(encoding="utf-8")

    assert "rgba(15, 23, 42, 0.95)" not in map_src
    assert "backgroundColor: 'var(--bg-surface)'" in map_src
    assert "color: 'var(--text-main)'" in map_src
    assert "var(--bg-elevated, #161B22)" not in css_src
    assert "background: var(--bg-surface-elevated);" in css_src
