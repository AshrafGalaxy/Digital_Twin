"""Verification checks for Task 5: Scenario Studio simplified flat sliders and light-theme notices."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STUDIO_VIEW_PATH = ROOT / "frontend" / "src" / "components" / "views" / "ScenarioStudioView.tsx"
STUDIO_MODAL_PATH = ROOT / "frontend" / "src" / "components" / "ScenarioStudio.tsx"
INDEX_CSS_PATH = ROOT / "frontend" / "src" / "index.css"


def test_intervention_sliders_are_simple_and_glow_free() -> None:
    """Range sliders in Scenario Studio must be compact, flat, and free of hover glow."""
    css = INDEX_CSS_PATH.read_text(encoding="utf-8")
    view_src = STUDIO_VIEW_PATH.read_text(encoding="utf-8")
    modal_src = STUDIO_MODAL_PATH.read_text(encoding="utf-8")

    assert ".control-slider::-webkit-slider-thumb:hover {\n  background: var(--color-primary-hover);\n  box-shadow: none;\n}" in css
    assert ".control-slider::-moz-range-thumb:hover {\n  background: var(--color-primary-hover);\n  box-shadow: none;\n}" in css
    assert "width: 14px;" in css
    assert "linear-gradient(to right, #2F81F7" not in view_src
    assert "linear-gradient(to right, #2F81F7" not in modal_src


def test_scenario_studio_baseline_and_pills_use_theme_tokens() -> None:
    """Baseline control box, preset pills, and Scientific Notice must adapt cleanly to Light mode."""
    css = INDEX_CSS_PATH.read_text(encoding="utf-8")
    view_src = STUDIO_VIEW_PATH.read_text(encoding="utf-8")

    assert "rgba(255, 255, 255, 0.04)" not in view_src
    assert "background: var(--color-surface-subtle);" in css
    assert "background: var(--color-primary-subtle);" in css
