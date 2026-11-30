import React, { useEffect, useState } from 'react';
import {
  MapPin,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Upload,
  ShieldCheck,
  Navigation,
  RefreshCw,
} from 'lucide-react';
import { StudyAreaSummary, StudyAreaTopology } from '../../types/twin';
import {
  fetchStudyAreas,
  onboardStudyArea,
  verifyStudyAreaLayers,
  fetchStudyAreaTopology,
} from '../../services/api';

const LAYER_LABELS: { key: string; label: string }[] = [
  { key: 'imported_base_map', label: '1. Imported Base Map (OSM/GIS Graph)' },
  { key: 'verified_network', label: '2. Verified Network (Lanes & Speed Limits)' },
  { key: 'connected_devices', label: '3. Connected Devices (Sensors & Controllers)' },
  { key: 'safety_policy', label: '4. Safety & Policy (Statutory Walk Envelopes)' },
  { key: 'calibration', label: '5. Calibration (Fleet Mix & Saturation Flow)' },
];

const SAMPLE_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { id: 'INT-SAMPLE-01', name: 'Sample Junction West', type: 'intersection' },
      geometry: { type: 'Point', coordinates: [77.5946, 12.9716] },
    },
    {
      type: 'Feature',
      properties: { id: 'INT-SAMPLE-02', name: 'Sample Junction East', type: 'intersection' },
      geometry: { type: 'Point', coordinates: [77.6046, 12.9716] },
    },
    {
      type: 'Feature',
      properties: { id: 'SEG-SAMPLE-01', name: 'Sample Arterial Link 1', type: 'road_segment' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.5946, 12.9716],
          [77.6046, 12.9716],
        ],
      },
    },
  ],
};

interface StudyAreaOnboardingPanelProps {
  onActivateStudyArea?: (topology: StudyAreaTopology) => void;
}

export const StudyAreaOnboardingPanel: React.FC<StudyAreaOnboardingPanelProps> = ({
  onActivateStudyArea,
}) => {
  const [studyAreas, setStudyAreas] = useState<StudyAreaSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [showOnboardForm, setShowOnboardForm] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [areaId, setAreaId] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [city, setCity] = useState<string>('');
  const [stateName, setStateName] = useState<string>('');
  const [country, setCountry] = useState<string>('India');
  const [primaryHighway, setPrimaryHighway] = useState<string>('');
  const [timezoneStr, setTimezoneStr] = useState<string>('Asia/Kolkata');
  const [crosswalkWidthM, setCrosswalkWidthM] = useState<string>('12');
  const [minWalkTimeSec, setMinWalkTimeSec] = useState<string>('12');
  const [geojsonText, setGeojsonText] = useState<string>('');

  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [draftLayers, setDraftLayers] = useState<Record<string, boolean>>({});
  const [savingLayers, setSavingLayers] = useState<boolean>(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);

  const loadStudyAreas = async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const data = await fetchStudyAreas();
      setStudyAreas(data.studyAreas || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch study areas');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStudyAreas();
  }, []);

  const handleLoadSample = () => {
    const suffix = Math.floor(1000 + Math.random() * 9000);
    setAreaId(`corridor-sample-${suffix}`);
    setName(`Sample Civic Corridor ${suffix}`);
    setCity('Bengaluru');
    setStateName('Karnataka');
    setCountry('India');
    setPrimaryHighway('MG Road');
    setTimezoneStr('Asia/Kolkata');
    setCrosswalkWidthM('12');
    setMinWalkTimeSec('12');
    setGeojsonText(JSON.stringify(SAMPLE_GEOJSON, null, 2));
    setErrorMsg(null);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setGeojsonText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleOnboardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    let parsedGeojson: Record<string, unknown>;
    try {
      parsedGeojson = JSON.parse(geojsonText) as Record<string, unknown>;
    } catch {
      setErrorMsg('Invalid JSON in Network GeoJSON field.');
      return;
    }

    try {
      setSubmitting(true);
      const res = await onboardStudyArea({
        id: areaId.trim(),
        name: name.trim(),
        city: city.trim(),
        state: stateName.trim() || 'N/A',
        country: country.trim(),
        primaryHighway: primaryHighway.trim(),
        timezone: timezoneStr.trim() || 'UTC',
        crosswalkWidthM: Number(crosswalkWidthM),
        minWalkTimeSec: Number(minWalkTimeSec),
        networkGeojson: parsedGeojson,
      });
      setSuccessMsg(
        `Onboarded '${res.studyArea.name}' (${res.studyArea.intersectionsCount} intersections, ${res.studyArea.roadSegmentsCount} segments) as ${res.studyArea.status}.`
      );
      setShowOnboardForm(false);
      await loadStudyAreas();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Onboarding failed');
    } finally {
      setSubmitting(false);
    }
  };

  const openVerifyLayers = (area: StudyAreaSummary) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerifyingId(verifyingId === area.id ? null : area.id);
    setDraftLayers({ ...(area.verificationLayers || {}) });
  };

  const handleSaveVerification = async (studyAreaId: string) => {
    try {
      setSavingLayers(true);
      setErrorMsg(null);
      const res = await verifyStudyAreaLayers(studyAreaId, draftLayers);
      setSuccessMsg(
        `Updated verification for '${res.studyArea.id}': status is now ${res.studyArea.status}.`
      );
      setVerifyingId(null);
      await loadStudyAreas();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update verification layers');
    } finally {
      setSavingLayers(false);
    }
  };

  const handlePreviewOnMap = async (studyAreaId: string) => {
    if (!onActivateStudyArea) return;
    try {
      setActivatingId(studyAreaId);
      setErrorMsg(null);
      const res = await fetchStudyAreaTopology(studyAreaId);
      onActivateStudyArea(res.topology);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load corridor topology');
    } finally {
      setActivatingId(null);
    }
  };

  const parsedWidth = Number(crosswalkWidthM);
  const parsedWalk = Number(minWalkTimeSec);
  const requiredWalkSec = parsedWidth > 0 ? parsedWidth / 1.2 : 0;
  const walkValid = parsedWidth > 0 && parsedWalk >= requiredWalkSec;

  return (
    <div className="analytics-card" style={{ marginBottom: '20px' }}>
      <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <MapPin size={16} color="var(--color-primary)" />
          <div>
            <span className="card-title">Location-Agnostic Study Area Onboarding &amp; Topology Importer</span>
            <div style={{ fontSize: '11px', color: 'var(--color-text-secondary)' }}>
              Register GeoJSON corridor graphs, verify the 5 safety layers, and preview imported topologies on the map.
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={loadStudyAreas}
            disabled={loading}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setShowOnboardForm((prev) => !prev)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <Plus size={13} />
            <span>{showOnboardForm ? 'Close Form' : 'Onboard Study Area'}</span>
          </button>
        </div>
      </div>

      <div style={{ padding: '16px' }}>
        {errorMsg && (
          <div
            role="alert"
            style={{
              background: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: 'var(--color-danger)',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '12px',
              marginBottom: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertTriangle size={15} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            style={{
              background: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: 'var(--color-success)',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '12px',
              marginBottom: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
            <span>{successMsg}</span>
          </div>
        )}

        {showOnboardForm && (
          <form
            onSubmit={handleOnboardSubmit}
            style={{
              background: 'var(--color-surface-subtle)',
              border: '1px solid var(--color-border)',
              borderRadius: '8px',
              padding: '16px',
              marginBottom: '16px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-text)' }}>
                Import New Corridor Network (GeoJSON FeatureCollection)
              </span>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleLoadSample}
                >
                  Load Sample Network
                </button>
                <label
                  className="btn btn-secondary btn-sm"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}
                >
                  <Upload size={12} />
                  <span>Upload GeoJSON</span>
                  <input
                    type="file"
                    accept=".json,.geojson"
                    onChange={handleFileUpload}
                    style={{ display: 'none' }}
                  />
                </label>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginBottom: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Study Area ID *
                </label>
                <input
                  type="text"
                  required
                  className="form-input"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  placeholder="corridor-mg-road"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Corridor Name *
                </label>
                <input
                  type="text"
                  required
                  className="form-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="MG Road Corridor"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  City *
                </label>
                <input
                  type="text"
                  required
                  className="form-input"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Bengaluru"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Country *
                </label>
                <input
                  type="text"
                  required
                  className="form-input"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  placeholder="India"
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Crosswalk Width (m)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  required
                  className="form-input"
                  value={crosswalkWidthM}
                  onChange={(e) => setCrosswalkWidthM(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Min Walk Time (s)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  required
                  className="form-input"
                  value={minWalkTimeSec}
                  onChange={(e) => setMinWalkTimeSec(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div style={{ fontSize: '11px', marginBottom: '10px', color: walkValid ? 'var(--color-success)' : 'var(--color-danger)' }}>
              Statutory Crossing Rule: t_walk &gt;= crosswalk_width / 1.2 m/s (minimum required: {requiredWalkSec.toFixed(1)}s).
            </div>

            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                Network GeoJSON (FeatureCollection of Points &amp; LineStrings) *
              </label>
              <textarea
                required
                rows={5}
                className="form-input"
                value={geojsonText}
                onChange={(e) => setGeojsonText(e.target.value)}
                placeholder='{"type":"FeatureCollection","features":[...]}'
                style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowOnboardForm(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={submitting}
              >
                {submitting ? 'Importing Topology...' : 'Submit Study Area Import'}
              </button>
            </div>
          </form>
        )}

        {/* Registered Study Areas Table */}
        <div className="table-responsive">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Study Area</th>
                <th>Location</th>
                <th>Graph Topology</th>
                <th>Status</th>
                <th>Advisory Gate</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {studyAreas.map((area) => {
                const hasTopology = area.intersectionsCount > 0 || area.roadSegmentsCount > 0;
                return (
                  <React.Fragment key={area.id}>
                    <tr>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{area.name}</div>
                        <div className="mono-cell" style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
                          {area.id} (v{area.activeTopologyVersion})
                        </div>
                      </td>
                      <td>
                        <div>{area.city}, {area.country}</div>
                        <div style={{ fontSize: '11px', color: 'var(--color-text-secondary)' }}>{area.timezone}</div>
                      </td>
                      <td className="mono-cell">
                        {hasTopology
                          ? `${area.intersectionsCount} nodes / ${area.roadSegmentsCount} links (${area.corridorLengthKm} km)`
                          : `Reference Pilot (${area.corridorLengthKm} km)`}
                      </td>
                      <td>
                        <span
                          className={`provenance-badge ${
                            area.isVerified ? 'badge-live' : 'badge-warning'
                          }`}
                        >
                          {area.status}
                        </span>
                      </td>
                      <td style={{ fontSize: '12px', color: area.canPromoteToAdvisory ? 'var(--color-success)' : 'var(--color-warning)' }}>
                        {area.canPromoteToAdvisory ? 'Eligible' : 'Blocked (Unverified)'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '6px' }}>
                          {hasTopology && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => openVerifyLayers(area)}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                <ShieldCheck size={12} />
                                <span>Verify Layers</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => handlePreviewOnMap(area.id)}
                                disabled={activatingId === area.id}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                <Navigation size={12} />
                                <span>{activatingId === area.id ? 'Loading...' : 'Preview on Map'}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {verifyingId === area.id && (
                      <tr>
                        <td colSpan={6} style={{ background: 'var(--color-surface-subtle)', padding: '12px 16px' }}>
                          <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-text)', marginBottom: '8px' }}>
                            5-Layer Onboarding Verification Pipeline: {area.name}
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px', marginBottom: '10px' }}>
                            {LAYER_LABELS.map((layer) => (
                              <label
                                key={layer.key}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '8px',
                                  fontSize: '12px',
                                  color: 'var(--color-text)',
                                  cursor: 'pointer',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(draftLayers[layer.key])}
                                  onChange={(e) =>
                                    setDraftLayers((prev) => ({
                                      ...prev,
                                      [layer.key]: e.target.checked,
                                    }))
                                  }
                                />
                                <span>{layer.label}</span>
                              </label>
                            ))}
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setVerifyingId(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={savingLayers}
                              onClick={() => handleSaveVerification(area.id)}
                            >
                              {savingLayers ? 'Saving...' : 'Save Verification State'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
