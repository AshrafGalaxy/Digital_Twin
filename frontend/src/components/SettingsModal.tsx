import React, { useState, useEffect } from 'react';
import {
  X,
  Settings,
  Bell,
  Gauge,
  Activity,
  Check,
  RotateCcw,
  ShieldCheck,
  Sun,
  Moon
} from 'lucide-react';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface PlatformPreferences {
  theme: 'dark' | 'light';
  telemetryIntervalSeconds: number;
  enableAlertChimes: boolean;
  speedUnit: 'kmh' | 'mph';
  highContrastMap: boolean;
  strictProvenancePills: boolean;
  showTestFixtures: boolean;
}

export const DEFAULT_PREFERENCES: PlatformPreferences = {
  theme: 'dark',
  telemetryIntervalSeconds: 2,
  enableAlertChimes: true,
  speedUnit: 'kmh',
  highContrastMap: false,
  strictProvenancePills: true,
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
                Configure workspace theme, telemetry cadence, display units, and test fixture visibility.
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

          {/* Section 1: Telemetry & Streaming */}
          <div className="settings-section">
            <div className="settings-section-header">
              <Activity size={14} color="var(--color-primary)" />
              <span>Telemetry Ingestion &amp; Cadence</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Update Refresh Interval</label>
                <span className="settings-control-help">
                  Controls polling fallback and telemetry heartbeat stepping frequency.
                </span>
              </div>
              <div className="settings-segmented-group">
                {[1, 2, 5].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    className={`settings-segmented-btn ${preferences.telemetryIntervalSeconds === sec ? 'active' : ''}`}
                    onClick={() => updateAndPersistImmediate((prev) => ({ ...prev, telemetryIntervalSeconds: sec }))}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Section 2: Display & Metrics */}
          <div className="settings-section">
            <div className="settings-section-header">
              <Gauge size={14} color="var(--color-primary)" />
              <span>Units &amp; Localization</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Speed &amp; Velocity Units</label>
                <span className="settings-control-help">
                  Primary metric displayed across corridor segments and intersection approaches.
                </span>
              </div>
              <div className="settings-segmented-group">
                <button
                  type="button"
                  className={`settings-segmented-btn ${preferences.speedUnit === 'kmh' ? 'active' : ''}`}
                  onClick={() => updateAndPersistImmediate((prev) => ({ ...prev, speedUnit: 'kmh' }))}
                >
                  km/h (Metric)
                </button>
                <button
                  type="button"
                  className={`settings-segmented-btn ${preferences.speedUnit === 'mph' ? 'active' : ''}`}
                  onClick={() => updateAndPersistImmediate((prev) => ({ ...prev, speedUnit: 'mph' }))}
                >
                  mph (Imperial)
                </button>
              </div>
            </div>
          </div>

          {/* Section 3: Audio & Alerts */}
          <div className="settings-section">
            <div className="settings-section-header">
              <Bell size={14} color="var(--color-warning)" />
              <span>Advisory &amp; Incident Alerts</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Audible Advisory Chimes</label>
                <span className="settings-control-help">
                  Play subtle alert tones when high-urgency corridor advisories are generated.
                </span>
              </div>
              <button
                type="button"
                className={`settings-toggle-switch ${preferences.enableAlertChimes ? 'checked' : ''}`}
                onClick={() =>
                  updateAndPersistImmediate((prev) => ({
                    ...prev,
                    enableAlertChimes: !prev.enableAlertChimes
                  }))
                }
                role="switch"
                aria-checked={preferences.enableAlertChimes}
                aria-label="Toggle audible advisory chimes"
              >
                <span className="settings-toggle-knob" />
              </button>
            </div>
          </div>

          {/* Section 4: Provenance, Governance & Data Hygiene */}
          <div className="settings-section">
            <div className="settings-section-header">
              <ShieldCheck size={14} color="var(--color-primary)" />
              <span>Governance, Provenance &amp; Data Hygiene</span>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-info">
                <label className="settings-control-label">Strict Provenance Enforcement</label>
                <span className="settings-control-help">
                  Display sourceMode badges on every sensor metric and model prediction card.
                </span>
              </div>
              <button
                type="button"
                className={`settings-toggle-switch ${preferences.strictProvenancePills ? 'checked' : ''}`}
                onClick={() =>
                  updateAndPersistImmediate((prev) => ({
                    ...prev,
                    strictProvenancePills: !prev.strictProvenancePills
                  }))
                }
                role="switch"
                aria-checked={preferences.strictProvenancePills}
                aria-label="Toggle strict provenance enforcement"
              >
                <span className="settings-toggle-knob" />
              </button>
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
