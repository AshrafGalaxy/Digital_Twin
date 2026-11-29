"""
Verification checks for Issue #69 (ENH-09):
Ensure viewports at 768px (tablet portrait) and above are not blocked by DesktopViewportGuard.
"""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
GUARD_PATH = ROOT / "frontend" / "src" / "components" / "common" / "DesktopViewportGuard.tsx"
INDEX_CSS_PATH = ROOT / "frontend" / "src" / "index.css"


def test_viewport_guard_does_not_block_768px_viewports() -> None:
    """DesktopViewportGuard default minWidth and CSS media rule must allow 768px viewports."""
    guard_src = GUARD_PATH.read_text(encoding="utf-8")
    css_src = INDEX_CSS_PATH.read_text(encoding="utf-8")

    assert "minWidth = 1024" not in guard_src
    assert "minWidth = 640" in guard_src
    assert "@media (min-width: 640px) {\n  .desktop-viewport-guard {" in css_src
