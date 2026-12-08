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
  Globe,
  Layers
} from 'lucide-react';
import { OsmTopologySummary, StudyAreaSummary, StudyAreaTopology } from '../../types/twin';
import {
  fetchStudyAreas,
  onboardStudyArea,
  verifyStudyAreaLayers,
  fetchStudyAreaTopology,
  fetchOsmCorridorTopology,
  enrichStudyAreaOsm
} from '../../services/api';
import { SkeletonTableRows } from '../common/Skeleton';
import { useNotify } from '../common/NotificationContext';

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
      id: 'INT-MGR-01',
      properties: {
        id: 'INT-MGR-01',
        name: 'Anil Kumble Circle Junction',
        layer: 'intersections',
        entityType: 'Intersection',
        controlType: 'SIGNALIZED',
        cycleTimeSec: 90,
        phasesCount: 4,
      },
      geometry: { type: 'Point', coordinates: [77.6001, 12.9756] },
    },
    {
      type: 'Feature',
      id: 'INT-MGR-02',
      properties: {
        id: 'INT-MGR-02',
        name: 'Brigade Road / MG Road Junction',
        layer: 'intersections',
        entityType: 'Intersection',
        controlType: 'SIGNALIZED',
        cycleTimeSec: 90,
        phasesCount: 4,
      },
      geometry: { type: 'Point', coordinates: [77.6068, 12.9752] },
    },
    {
      type: 'Feature',
      id: 'INT-MGR-03',
      properties: {
        id: 'INT-MGR-03',
        name: 'Trinity Circle Junction',
        layer: 'intersections',
        entityType: 'Intersection',
        controlType: 'SIGNALIZED',
        cycleTimeSec: 100,
        phasesCount: 4,
      },
      geometry: { type: 'Point', coordinates: [77.6170, 12.9733] },
    },
    {
      type: 'Feature',
      id: 'SEG-MGR-EB-01',
      properties: {
        id: 'SEG-MGR-EB-01',
        name: 'MG Road West Link (Anil Kumble - Brigade)',
        layer: 'roads',
        entityType: 'RoadSegment',
        direction: 'EB',
        laneCount: 3,
        speedLimitKmh: 50,
        osmHighway: 'primary',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.6001, 12.9756],
          [77.6025, 12.9755],
          [77.6048, 12.9753],
          [77.6068, 12.9752],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'SEG-MGR-EB-02',
      properties: {
        id: 'SEG-MGR-EB-02',
        name: 'MG Road East Link (Brigade - Trinity)',
        layer: 'roads',
        entityType: 'RoadSegment',
        direction: 'EB',
        laneCount: 3,
        speedLimitKmh: 50,
        osmHighway: 'primary',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.6068, 12.9752],
          [77.6105, 12.9746],
          [77.6138, 12.9740],
          [77.6170, 12.9733],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'SEC-MGR-BRIGADE',
      properties: { id: 'SEC-MGR-BRIGADE', name: 'Brigade Road', layer: 'secondary_streets', osmHighway: 'secondary' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.6068, 12.9776],
          [77.6068, 12.9752],
          [77.6069, 12.9722],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'SEC-MGR-CHURCH',
      properties: { id: 'SEC-MGR-CHURCH', name: 'Church Street', layer: 'secondary_streets', osmHighway: 'tertiary' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [77.6008, 12.9765],
          [77.6052, 12.9762],
          [77.6096, 12.9758],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'BLD-MGR-CIVIC-1',
      properties: {
        id: 'BLD-MGR-CIVIC-1',
        name: 'Barton Centre Commercial Tower',
        layer: 'buildings',
        entityType: 'BuildingZone',
        category: 'COMMERCIAL_OFFICE',
        heightMeters: 36,
        buildingLevels: 10,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [77.6055, 12.9747],
          [77.6064, 12.9747],
          [77.6064, 12.9741],
          [77.6055, 12.9741],
          [77.6055, 12.9747],
        ]],
      },
    },
    {
      type: 'Feature',
      id: 'BLD-MGR-RETAIL-2',
      properties: {
        id: 'BLD-MGR-RETAIL-2',
        name: 'Public Utility Building',
        layer: 'buildings',
        entityType: 'BuildingZone',
        category: 'CIVIC_EDUCATION',
        heightMeters: 42,
        buildingLevels: 12,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [77.6088, 12.9742],
          [77.6098, 12.9742],
          [77.6098, 12.9735],
          [77.6088, 12.9735],
          [77.6088, 12.9742],
        ]],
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
  const notify = useNotify();
  const [studyAreas, setStudyAreas] = useState<StudyAreaSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [showOnboardForm, setShowOnboardForm] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [fetchingOsm, setFetchingOsm] = useState<boolean>(false);
  const [osmSummary, setOsmSummary] = useState<OsmTopologySummary | null>(null);

  const [areaId, setAreaId] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [city, setCity] = useState<string>('');
  const [stateName, setStateName] = useState<string>('');
  const [country, setCountry] = useState<string>('India');
  const [primaryHighway, setPrimaryHighway] = useState<string>('');
  const [centerLatInput, setCenterLatInput] = useState<string>('');
  const [centerLonInput, setCenterLonInput] = useState<string>('');
  const [radiusKmInput, setRadiusKmInput] = useState<string>('0.75');
  const [timezoneStr, setTimezoneStr] = useState<string>('Asia/Kolkata');
  const [crosswalkWidthM, setCrosswalkWidthM] = useState<string>('12');
  const [minWalkTimeSec, setMinWalkTimeSec] = useState<string>('12');
  const [geojsonText, setGeojsonText] = useState<string>('');

  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [draftLayers, setDraftLayers] = useState<Record<string, boolean>>({});
  const [savingLayers, setSavingLayers] = useState<boolean>(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);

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
    setCenterLatInput('12.9746');
    setCenterLonInput('77.6085');
    setTimezoneStr('Asia/Kolkata');
    setCrosswalkWidthM('12');
    setMinWalkTimeSec('12');
    setGeojsonText(JSON.stringify(SAMPLE_GEOJSON, null, 2));
    setOsmSummary({
      intersectionsCount: 3,
      roadSegmentsCount: 2,
      buildingsCount: 2,
      secondaryStreetsCount: 2,
      transitStopsCount: 0,
      centerLatitude: 12.9746,
      centerLongitude: 77.6085,
      corridorLengthKm: 1.85,
    });
    setErrorMsg(null);
  };

  const handleFetchOsmMap = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const hasCoords = centerLatInput.trim() !== '' && centerLonInput.trim() !== '';
    if (!hasCoords && (!city.trim() || !country.trim())) {
      setErrorMsg('Enter City and Country (or Center Latitude & Longitude) before fetching OpenStreetMap geometry.');
      return;
    }

    const generatedSlug = `corridor-${(primaryHighway || city || 'osm')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32)}-${Math.floor(100 + Math.random() * 900)}`;

    const effectiveId = areaId.trim() || generatedSlug;
    const effectiveName = name.trim() || `${primaryHighway.trim() || city.trim()} Digital Twin Corridor`;

    if (!areaId.trim()) setAreaId(effectiveId);
    if (!name.trim()) setName(effectiveName);

    try {
      setFetchingOsm(true);
      notify.loading('Fetching OpenStreetMap Corridor', 'Querying Overpass topology for junctions, segments, and buildings...', {
        id: 'osm-fetch',
      });
      const res = await fetchOsmCorridorTopology({
        studyAreaId: effectiveId,
        name: effectiveName,
        city: city.trim(),
        state: stateName.trim() || undefined,
        country: country.trim(),
        primaryHighway: primaryHighway.trim(),
        latitude: hasCoords ? Number(centerLatInput) : undefined,
        longitude: hasCoords ? Number(centerLonInput) : undefined,
        radiusKm: Number(radiusKmInput) || 0.75,
      });
      setGeojsonText(JSON.stringify(res.networkGeojson, null, 2));
      setOsmSummary(res.summary);
      setCenterLatInput(String(res.centerLatitude));
      setCenterLonInput(String(res.centerLongitude));
      const okMsg = `Fetched real OpenStreetMap geography for '${res.resolvedLocation}': ${res.summary.intersectionsCount} junctions, ${res.summary.roadSegmentsCount} primary links, ${res.summary.secondaryStreetsCount} side streets, and ${res.summary.buildingsCount} buildings.`;
      setSuccessMsg(okMsg);
      notify.success('OSM Topology Loaded', `${res.summary.intersectionsCount} junctions, ${res.summary.roadSegmentsCount} segments ready.`, {
        id: 'osm-fetch',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch OpenStreetMap geometry';
      setErrorMsg(msg);
      notify.error('OSM Fetch Failed', msg, { id: 'osm-fetch' });
    } finally {
      setFetchingOsm(false);
    }
  };

  const handleEnrichDraftGeojson = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    let parsedSeed: Record<string, unknown>;
    try {
      parsedSeed = JSON.parse(geojsonText) as Record<string, unknown>;
    } catch {
      setErrorMsg('Paste or upload valid GeoJSON before enriching with OpenStreetMap buildings and streets.');
      return;
    }

    try {
      setFetchingOsm(true);
      const res = await fetchOsmCorridorTopology({
        studyAreaId: areaId.trim() || 'corridor-enriched',
        name: name.trim() || 'Enriched Corridor Study Area',
        primaryHighway: primaryHighway.trim(),
        seedGeojson: parsedSeed,
      });
      setGeojsonText(JSON.stringify(res.networkGeojson, null, 2));
      setOsmSummary(res.summary);
      setSuccessMsg(
        `Enriched uploaded GeoJSON with surrounding OSM layers: ${res.summary.intersectionsCount} junctions, ${res.summary.roadSegmentsCount} primary links, ${res.summary.secondaryStreetsCount} side streets, and ${res.summary.buildingsCount} buildings.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to enrich GeoJSON with OpenStreetMap');
    } finally {
      setFetchingOsm(false);
    }
  };

  const handleEnrichExistingRow = async (area: StudyAreaSummary) => {
    try {
      setEnrichingId(area.id);
      setErrorMsg(null);
      setSuccessMsg(null);
      const res = await enrichStudyAreaOsm(area.id, area.primaryHighway || '');
      setSuccessMsg(
        `Enriched '${area.name}' with real OSM vectors: ${res.summary.intersectionsCount} junctions, ${res.summary.roadSegmentsCount} primary links, ${res.summary.secondaryStreetsCount} side streets, and ${res.summary.buildingsCount} buildings.`
      );
      await loadStudyAreas();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to enrich existing study area');
    } finally {
      setEnrichingId(null);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        try {
          const parsed = JSON.parse(reader.result) as { type?: string; features?: unknown[] };
          if (!parsed || parsed.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
            setErrorMsg('Uploaded file must be a valid GeoJSON FeatureCollection with a features array.');
            return;
          }
          setGeojsonText(reader.result);
          setOsmSummary(null);
        } catch {
          setErrorMsg('Uploaded file does not contain valid JSON.');
        }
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
      notify.loading('Onboarding Study Area', `Registering ${name.trim()} topology in persistence engine...`, {
        id: 'study-area-onboard',
      });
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
      notify.success('Study Area Onboarded', `${res.studyArea.name} (${res.studyArea.intersectionsCount} junctions) registered.`, {
        id: 'study-area-onboard',
      });
      setShowOnboardForm(false);
      await loadStudyAreas();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Onboarding failed';
      setErrorMsg(msg);
      notify.error('Onboarding Failed', msg, { id: 'study-area-onboard' });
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
    <div className="analytics-card" style={{ gap: '10px' }}>
      <div className="analytics-card-header" style={{ marginBottom: 0 }}>
        <div className="analytics-card-title-group">
          <span className="analytics-heading-icon" aria-hidden="true">
            <MapPin size={14} />
          </span>
          <div>
            <span className="card-title">Location-Agnostic Study Area Onboarding &amp; Topology Importer</span>
            <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)' }}>
              Fetch real OpenStreetMap vectors or import GeoJSON graphs, verify the 5 safety layers, and render full 2D/3D digital twins on any municipal corridor.
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            className="eval-action-btn eval-action-neutral"
            onClick={loadStudyAreas}
            disabled={loading}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            className="eval-action-btn eval-action-primary"
            onClick={() => setShowOnboardForm((prev) => !prev)}
          >
            <Plus size={13} />
            <span>{showOnboardForm ? 'Close Form' : 'Onboard Study Area'}</span>
          </button>
        </div>
      </div>

      <div>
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
              marginBottom: '10px',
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
              marginBottom: '10px',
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
              borderRadius: 'var(--radius-sm)',
              padding: '14px',
              marginBottom: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-text)' }}>
                Import or Fetch Corridor Geography (OpenStreetMap &amp; GeoJSON)
              </span>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="eval-action-btn eval-action-primary"
                  style={{ height: '28px', padding: '0 10px' }}
                  onClick={handleFetchOsmMap}
                  disabled={fetchingOsm}
                >
                  <Globe size={12} className={fetchingOsm ? 'animate-spin' : ''} />
                  <span>{fetchingOsm ? 'Fetching OSM...' : 'Fetch Real OSM Map'}</span>
                </button>
                <button
                  type="button"
                  className="eval-action-btn eval-action-accent"
                  style={{ height: '28px', padding: '0 10px' }}
                  onClick={handleEnrichDraftGeojson}
                  disabled={fetchingOsm || !geojsonText.trim()}
                  title="Surround pasted or uploaded GeoJSON coordinates with real OSM roads, signals, and buildings"
                >
                  <Layers size={12} />
                  <span>Enrich GeoJSON with OSM</span>
                </button>
                <button
                  type="button"
                  className="eval-action-btn eval-action-neutral"
                  style={{ height: '28px', padding: '0 10px' }}
                  onClick={handleLoadSample}
                >
                  Load Sample Network
                </button>
                <label
                  className="eval-action-btn eval-action-neutral"
                  style={{ height: '28px', padding: '0 10px', cursor: 'pointer' }}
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

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', marginBottom: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Study Area ID *
                </label>
                <input
                  type="text"
                  required
                  className="form-text-input no-icon"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  placeholder="corridor-mg-road"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Corridor Name *
                </label>
                <input
                  type="text"
                  required
                  className="form-text-input no-icon"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="MG Road Corridor"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Primary Street / Highway (for OSM)
                </label>
                <input
                  type="text"
                  className="form-text-input no-icon"
                  value={primaryHighway}
                  onChange={(e) => setPrimaryHighway(e.target.value)}
                  placeholder="e.g. MG Road or Oxford Street"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  City *
                </label>
                <input
                  type="text"
                  required
                  className="form-text-input no-icon"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Bengaluru"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Country *
                </label>
                <input
                  type="text"
                  required
                  className="form-text-input no-icon"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  placeholder="India"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Center Lat (optional)
                </label>
                <input
                  type="number"
                  step="any"
                  className="form-text-input no-icon"
                  value={centerLatInput}
                  onChange={(e) => setCenterLatInput(e.target.value)}
                  placeholder="Auto via Nominatim"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  Center Lon (optional)
                </label>
                <input
                  type="number"
                  step="any"
                  className="form-text-input no-icon"
                  value={centerLonInput}
                  onChange={(e) => setCenterLonInput(e.target.value)}
                  placeholder="Auto via Nominatim"
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                  OSM Fetch Radius (km)
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0.25"
                  max="1.8"
                  className="form-text-input no-icon"
                  value={radiusKmInput}
                  onChange={(e) => setRadiusKmInput(e.target.value)}
                  style={{ width: '100%', height: '34px' }}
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
                  className="form-text-input no-icon"
                  value={crosswalkWidthM}
                  onChange={(e) => setCrosswalkWidthM(e.target.value)}
                  style={{ width: '100%', height: '34px' }}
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
                  className="form-text-input no-icon"
                  value={minWalkTimeSec}
                  onChange={(e) => setMinWalkTimeSec(e.target.value)}
                  style={{ width: '100%', height: '34px' }}
                />
              </div>
            </div>

            {osmSummary && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px', alignItems: 'center' }}>
                <span className="provenance-badge compact badge-live">OSM VECTORS READY</span>
                <span className="analytics-meta-pill">{osmSummary.intersectionsCount} Junctions</span>
                <span className="analytics-meta-pill">{osmSummary.roadSegmentsCount} Primary Links</span>
                <span className="analytics-meta-pill">{osmSummary.secondaryStreetsCount} Side Streets</span>
                <span className="analytics-meta-pill">{osmSummary.buildingsCount} 2D/3D Buildings</span>
                <span className="analytics-meta-pill">{osmSummary.corridorLengthKm} km</span>
              </div>
            )}

            <div style={{ fontSize: '11px', marginBottom: '10px', color: walkValid ? 'var(--color-success)' : 'var(--color-danger)' }}>
              Statutory Crossing Rule: t_walk &gt;= crosswalk_width / 1.2 m/s (minimum required: {requiredWalkSec.toFixed(1)}s).
            </div>

            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                Network GeoJSON (FeatureCollection of Roads, Intersections, Side Streets &amp; Buildings) *
              </label>
              <textarea
                required
                rows={5}
                className="form-textarea-input"
                value={geojsonText}
                onChange={(e) => setGeojsonText(e.target.value)}
                placeholder='Click "Fetch Real OSM Map", "Load Sample Network", or paste GeoJSON {"type":"FeatureCollection","features":[...]}'
                style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                onClick={() => setShowOnboardForm(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="eval-action-btn eval-action-primary"
                disabled={submitting || fetchingOsm || !walkValid || !geojsonText.trim()}
                title={!walkValid ? 'Increase Min Walk Time to satisfy statutory crossing speed' : undefined}
              >
                {submitting ? 'Importing Topology...' : 'Submit Study Area Import'}
              </button>
            </div>
          </form>
        )}

        {/* Registered Study Areas Table */}
        <div className="table-responsive analytics-table-frame">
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
              {loading && studyAreas.length === 0 ? (
                <SkeletonTableRows rows={3} columns={6} />
              ) : (
                studyAreas.map((area) => {
                const hasTopology = area.intersectionsCount > 0 || area.roadSegmentsCount > 0;
                const isVerifying = verifyingId === area.id;
                const checkedCount = LAYER_LABELS.filter((layer) => Boolean(draftLayers[layer.key])).length;
                const needsOsmEnrich = hasTopology && area.hasRichGis === false;
                return (
                  <React.Fragment key={area.id}>
                    <tr className={`study-area-row ${isVerifying ? 'expanded' : ''}`}>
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
                        <div style={{ display: 'inline-flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {hasTopology && (
                            <>
                              {needsOsmEnrich && (
                                <button
                                  type="button"
                                  className="eval-action-btn eval-action-accent"
                                  style={{ height: '26px', padding: '0 10px', fontSize: '11.5px' }}
                                  onClick={() => handleEnrichExistingRow(area)}
                                  disabled={enrichingId === area.id}
                                  title="Fetch real OpenStreetMap streets, signals, and 2D/3D buildings around this study area"
                                >
                                  <Globe size={12} className={enrichingId === area.id ? 'animate-spin' : ''} />
                                  <span>{enrichingId === area.id ? 'Enriching...' : 'Enrich OSM'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className={`eval-action-btn ${isVerifying ? 'eval-action-accent' : 'eval-action-neutral'}`}
                                style={{ height: '26px', padding: '0 10px', fontSize: '11.5px' }}
                                aria-expanded={isVerifying}
                                onClick={() => openVerifyLayers(area)}
                              >
                                <ShieldCheck size={12} />
                                <span>Verify Layers</span>
                              </button>
                              <button
                                type="button"
                                className="eval-action-btn eval-action-primary"
                                style={{ height: '26px', padding: '0 10px', fontSize: '11.5px' }}
                                onClick={() => handlePreviewOnMap(area.id)}
                                disabled={activatingId === area.id}
                              >
                                <Navigation size={12} />
                                <span>{activatingId === area.id ? 'Loading...' : 'Preview on Map'}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isVerifying && (
                      <tr className="study-area-verify-row">
                        <td colSpan={6} className="study-area-verify-cell">
                          <div className="study-area-verify-box">
                            <div className="study-area-verify-header">
                              <span className="study-area-verify-title">
                                5-Layer Onboarding Verification Pipeline: {area.name}
                              </span>
                              <span className={`provenance-badge compact ${checkedCount === LAYER_LABELS.length ? 'badge-live' : 'badge-warning'}`}>
                                {checkedCount} / {LAYER_LABELS.length} LAYERS CHECKED
                              </span>
                            </div>
                            <div className="study-area-layers-grid">
                              {LAYER_LABELS.map((layer) => {
                                const isChecked = Boolean(draftLayers[layer.key]);
                                return (
                                  <label
                                    key={layer.key}
                                    className={`study-area-layer-tile ${isChecked ? 'checked' : ''}`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={(e) =>
                                        setDraftLayers((prev) => ({
                                          ...prev,
                                          [layer.key]: e.target.checked,
                                        }))
                                      }
                                    />
                                    <span>{layer.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                            <div className="study-area-verify-footer">
                              <span className="study-area-verify-hint">
                                Checking all {LAYER_LABELS.length} verification layers activates the study area and unlocks advisory promotion.
                              </span>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                <button
                                  type="button"
                                  className="eval-action-btn eval-action-neutral"
                                  style={{ height: '28px' }}
                                  onClick={() => setVerifyingId(null)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="eval-action-btn eval-action-primary"
                                  style={{ height: '28px' }}
                                  disabled={savingLayers}
                                  onClick={() => handleSaveVerification(area.id)}
                                >
                                  {savingLayers ? 'Saving...' : 'Save Verification State'}
                                </button>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
