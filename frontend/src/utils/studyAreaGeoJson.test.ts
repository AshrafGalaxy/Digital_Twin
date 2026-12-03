import { describe, expect, it } from 'vitest';
import { extractStudyAreaMapEntities } from './studyAreaGeoJson';
import { StudyAreaTopology } from '../types/twin';

describe('extractStudyAreaMapEntities', () => {
  it('separates primary roads, intersections, secondary streets, 2D/3D buildings, and transit stops', () => {
    const topology: StudyAreaTopology = {
      topologyId: 'topo-london-1',
      studyAreaId: 'corridor-oxford-1',
      version: '1.0.0',
      intersectionsCount: 1,
      roadSegmentsCount: 1,
      isVerified: true,
      canPromoteToAdvisory: true,
      verificationLayers: {},
      calibrationParams: {},
      centerLatitude: 51.515,
      centerLongitude: -0.141,
      timezone: 'Europe/London',
      status: 'ACTIVE',
      createdAt: '2026-12-03T10:00:00Z',
      networkGeojson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'INT-OX-1',
            properties: {
              id: 'INT-OX-1',
              name: 'Oxford Circus',
              layer: 'intersections',
              entityType: 'Intersection',
              controlType: 'SIGNALIZED',
              cycleTimeSec: 90,
            },
            geometry: { type: 'Point', coordinates: [-0.1419, 51.5152] },
          },
          {
            type: 'Feature',
            id: 'STOP-OX-1',
            properties: {
              id: 'STOP-OX-1',
              name: 'Oxford Circus Station',
              layer: 'transit_stops',
              entityType: 'TransitStop',
            },
            geometry: { type: 'Point', coordinates: [-0.1412, 51.5151] },
          },
          {
            type: 'Feature',
            id: 'SEG-OX-1',
            properties: {
              id: 'SEG-OX-1',
              name: 'Oxford Street West',
              layer: 'roads',
              entityType: 'RoadSegment',
              laneCount: 2,
              speedLimitKmh: 32,
            },
            geometry: {
              type: 'LineString',
              coordinates: [
                [-0.145, 51.5148],
                [-0.1419, 51.5152],
              ],
            },
          },
          {
            type: 'Feature',
            id: 'SEC-REGENT-1',
            properties: {
              id: 'SEC-REGENT-1',
              name: 'Regent Street',
              layer: 'secondary_streets',
            },
            geometry: {
              type: 'LineString',
              coordinates: [
                [-0.142, 51.517],
                [-0.1419, 51.5152],
              ],
            },
          },
          {
            type: 'Feature',
            id: 'BLD-OX-1',
            properties: {
              id: 'BLD-OX-1',
              name: 'Department Store Block',
              layer: 'buildings',
              category: 'COMMERCIAL_RETAIL',
              heightMeters: 28,
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[
                [-0.143, 51.5154],
                [-0.1422, 51.5154],
                [-0.1422, 51.5159],
                [-0.143, 51.5159],
                [-0.143, 51.5154],
              ]],
            },
          },
        ],
      },
    };

    const assets = extractStudyAreaMapEntities(topology);
    expect(assets.intersections).toHaveLength(1);
    expect(assets.intersections[0].name).toBe('Oxford Circus');
    expect(assets.roadSegments).toHaveLength(1);
    expect(assets.roadSegments[0].lanes).toBe(2);
    expect(assets.transitStops).toHaveLength(1);
    expect(assets.junctionBoxesGeoJson.features).toHaveLength(1);
    expect(assets.corridorGeoJson.features).toHaveLength(2);
    expect(assets.inverseMaskGeoJson.features[0].geometry.coordinates).toHaveLength(2);
  });
});
