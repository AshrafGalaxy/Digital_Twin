import React, { useState, useEffect } from 'react';
import {
  X,
  Settings,
  Check,
  RotateCcw,
  ShieldCheck,
  Sun,
  Moon
} from 'lucide-react';
import { useNotify } from './common/NotificationContext';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface PlatformPreferences {
  theme: 'dark' | 'light';
  showTestFixtures: boolean;
}

const DEFAULT_PREFERENCES: PlatformPreferences = {
  theme: 'dark',
  showTestFixtures: false
};

export const STORAGE_KEY = 'digital_twin_platform_preferences';

export const readPlatformPreferences = (): PlatformPreferences => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      return { ...DEFAULT_PREFERENCES, ...JSON.parse(saved) };
    }
  } catch {
    // Fallback to defaults
  }
  return DEFAULT_PREFERENCES;
};

const emitPreferencesChanged = (next: PlatformPreferences) => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-preferences-change', { detail: next }));
  }
};

export const applyTheme = (theme: 'dark' | 'light') => {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    const parsed = saved ? { ...DEFAULT_PREFERENCES, ...JSON.parse(saved) } : { ...DEFAULT_PREFERENCES };
    parsed.theme = theme;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    emitPreferencesChanged(parsed);
  } catch {
    // Fallback ignore
  }
  window.dispatchEvent(new CustomEvent('platform-theme-change', { detail: { theme } }));
};

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose }) => {
  const notify = useNotify();
  const [preferences, setPreferences] = useState<PlatformPreferences>(readPlatformPreferences);
  const [savedFeedback, setSavedFeedback] = useState<boolean>(false);

  // Sync local modal state with current saved theme/preferences whenever opened or toggled externally
  useEffect(() => {
    if (isOpen) {
      setPreferences(readPlatformPreferences());
    }
  }, [isOpen]);

  useEffect(() => {
    const handleThemeChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ theme: 'dark' | 'light' }>;
      if (customEvent.detail?.theme) {
        setPreferences((prev) => ({ ...prev, theme: customEvent.detail.theme }));
      }
    };
    window.addEventListener('platform-theme-change', handleThemeChange);
    return () => window.removeEventListener('platform-theme-change', handleThemeChange);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const updateAndPersistImmediate = (updater: (prev: PlatformPreferences) => PlatformPreferences) => {
    setPreferences((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      emitPreferencesChanged(next);
      return next;
    });
  };

  const handleSave = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    applyTheme(preferences.theme);
    emitPreferencesChanged(preferences);
    setSavedFeedback(true);
    notify.success(
      'Preferences Saved',
      `Active theme: ${preferences.theme === 'light' ? 'Light Civic Cartography' : 'Dark Operations Console'}.`
    );
    setTimeout(() => {
      setSavedFeedback(false);
      onClose();
    }, 450);
  };

  const handleReset = () => {
    setPreferences(DEFAULT_PREFERENCES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_PREFERENCES));
    applyTheme(DEFAULT_PREFERENCES.theme);
    emitPreferencesChanged(DEFAULT_PREFERENCES);
    notify.info('Preferences Reset', 'Restored default console theme and display preferences.');
  };

  return (
    <div
      className="settings-modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="settings-modal-card">
        {/* Header */}
        <div className="settings-modal-header">
          <div className="settings-header-title-group">
            <div className="settings-icon-badge">
              <Settings size={17} color="var(--color-primary)" />
            </div>
            <div>
              <h2 id="settings-modal-title" className="settings-title">
                Platform Preferences &amp; Controls
              </h2>
              <p className="settings-description">
                Configure workspace color theme and automated test fixture visibility.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="settings-close-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="settings-modal-body">
          {/* Section 0: Theme & Cartographic Appearance */}
          <div className="settings-section">
            <div className="settings-section-header">
              {preferences.theme === 'light' ? (
                <Sun size={14} color="var(--color-warning)" />
              ) : (
                <Moon size={14} color="var(--color-primary)" />
              )}
              <span>Theme &amp; Cartographic Appearance</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Workspace Color Theme</label>
                <span className="settings-control-help">
                  Switch live between Dark Console and Light Civic themes.
                </span>
              </div>
              <div className="settings-segmented-group">
                <button
                  type="button"
                  className={`settings-segmented-btn ${preferences.theme === 'dark' ? 'active' : ''}`}
                  onClick={() => {
                    setPreferences((prev) => ({ ...prev, theme: 'dark' }));
                    applyTheme('dark');
                  }}
                >
                  <Moon size={13} aria-hidden="true" />
                  <span>Dark Console</span>
                </button>
                <button
                  type="button"
                  className={`settings-segmented-btn ${preferences.theme === 'light' ? 'active' : ''}`}
                  onClick={() => {
                    setPreferences((prev) => ({ ...prev, theme: 'light' }));
                    applyTheme('light');
                  }}
                >
                  <Sun size={13} aria-hidden="true" />
                  <span>Light Civic</span>
                </button>
              </div>
            </div>
          </div>

          {/* Section 1: Governance & Data Hygiene */}
          <div className="settings-section">
            <div className="settings-section-header">
              <ShieldCheck size={14} color="var(--color-primary)" />
              <span>Governance &amp; Data Hygiene</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Show Automated Pytest Fixtures</label>
                <span className="settings-control-help">
                  When disabled (default), hides repeated test-suite inquiry rows from Admin Console without deleting database records.
                </span>
              </div>
              <button
                type="button"
                className={`settings-toggle-switch ${preferences.showTestFixtures ? 'checked' : ''}`}
                onClick={() =>
                  updateAndPersistImmediate((prev) => ({
                    ...prev,
                    showTestFixtures: !prev.showTestFixtures
                  }))
                }
                role="switch"
                aria-checked={preferences.showTestFixtures}
                aria-label="Show automated pytest fixtures"
              >
                <span className="settings-toggle-knob" />
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="settings-modal-footer">
          <button
            type="button"
            className="settings-reset-btn"
            onClick={handleReset}
            title="Reset to default preferences"
          >
            <RotateCcw size={13} />
            <span>Reset Defaults</span>
          </button>
          <div className="settings-action-buttons">
            <button
              type="button"
              className="settings-cancel-btn"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="settings-save-btn"
              onClick={handleSave}
            >
              {savedFeedback ? (
                <>
                  <Check size={14} />
                  <span>Saved</span>
                </>
              ) : (
                <span>Save Preferences</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
