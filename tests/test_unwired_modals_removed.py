"""
Verification checks for Issue #68 (ENH-08):
Ensure unwired ScenarioStudio, AdvisoryCenterModal, and RoleAuthModal components are removed
while keeping ScenarioStudioView intact.
"""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
APP_PATH = ROOT / "frontend" / "src" / "App.tsx"
COMPONENTS_DIR = ROOT / "frontend" / "src" / "components"


def test_unwired_modals_are_deleted_and_unreferenced() -> None:
    """Dead modal files must not exist or be imported/mounted in App.tsx."""
    assert not (COMPONENTS_DIR / "ScenarioStudio.tsx").exists()
    assert not (COMPONENTS_DIR / "AdvisoryCenterModal.tsx").exists()
    assert not (COMPONENTS_DIR / "RoleAuthModal.tsx").exists()

    app_src = APP_PATH.read_text(encoding="utf-8")
    assert "AdvisoryCenterModal" not in app_src
    assert "RoleAuthModal" not in app_src
    assert "isScenarioStudioOpen" not in app_src
    assert "isAdvisoryCenterOpen" not in app_src
    assert "ScenarioStudioView" in app_src
