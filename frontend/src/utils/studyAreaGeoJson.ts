import {
  IntersectionAsset,
  RoadSegmentAsset,
  StudyAreaTopology,
  TransitStopStatus
} from '../types/twin';

export interface CustomStudyAreaMapAssets {
  roadSegments: RoadSegmentAsset[];
  intersections: IntersectionAsset[];
  corridorGeoJson: {
    type: 'FeatureCollection';
    features: any[];
  };
  transitStops: TransitStopStatus[];
  junctionBoxesGeoJson: {
    type: 'FeatureCollection';
    features: any[];
  };
  stoplinesGeoJson: {
    type: 'FeatureCollection';
    features: any[];
  };
  zebraCrossingsGeoJson: {
    type: 'FeatureCollection';
    features: any[];
  };
  inverseMaskGeoJson: {
    type: 'FeatureCollection';
    features: any[];
  };
  bounds: [[number, number], [number, number]];
}

function buildStoplineFeatures(ix: IntersectionAsset): any[] {
  const [lon, lat] = ix.coordinates;
  const offsetLat = 11 / 111320;
  const offsetLon = 11 / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const halfWidthLat = 6 / 111320;
  const halfWidthLon = 6 / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return [
    {
      type: 'Feature',
      id: `stopline-${ix.id}-w`,
      properties: { id: `stopline-${ix.id}-w`, name: `${ix.name} West Approach Stopline` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon - offsetLon, lat - halfWidthLat],
          [lon - offsetLon, lat + halfWidthLat]
        ]
      }
    },
    {
      type: 'Feature',
      id: `stopline-${ix.id}-e`,
      properties: { id: `stopline-${ix.id}-e`, name: `${ix.name} East Approach Stopline` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon + offsetLon, lat - halfWidthLat],
          [lon + offsetLon, lat + halfWidthLat]
        ]
      }
    },
    {
      type: 'Feature',
      id: `stopline-${ix.id}-n`,
      properties: { id: `stopline-${ix.id}-n`, name: `${ix.name} North Approach Stopline` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon - halfWidthLon, lat + offsetLat],
          [lon + halfWidthLon, lat + offsetLat]
        ]
      }
    }
  ];
}

function buildZebraFeatures(ix: IntersectionAsset): any[] {
  const [lon, lat] = ix.coordinates;
  const offsetLat = 15 / 111320;
  const offsetLon = 15 / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const halfWidthLat = 7.5 / 111320;
  return [
    {
      type: 'Feature',
      id: `zebra-${ix.id}-w`,
      properties: { id: `zebra-${ix.id}-w`, name: `${ix.name} West Pedestrian Crossing` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon - offsetLon, lat - halfWidthLat],
          [lon - offsetLon, lat + halfWidthLat]
        ]
      }
    },
    {
      type: 'Feature',
      id: `zebra-${ix.id}-e`,
      properties: { id: `zebra-${ix.id}-e`, name: `${ix.name} East Pedestrian Crossing` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon + offsetLon, lat - halfWidthLat],
          [lon + offsetLon, lat + halfWidthLat]
        ]
      }
    },
    {
      type: 'Feature',
      id: `zebra-${ix.id}-s`,
      properties: { id: `zebra-${ix.id}-s`, name: `${ix.name} South Pedestrian Crossing` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon - offsetLon * 0.5, lat - offsetLat],
          [lon + offsetLon * 0.5, lat - offsetLat]
        ]
      }
    }
  ];
}

function buildJunctionBoxPolygon(lon: number, lat: number, halfMeters = 10.5): number[][] {
  const latDelta = halfMeters / 111320;
  const lonDelta = halfMeters / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return [
    [lon - lonDelta, lat - latDelta],
    [lon + lonDelta, lat - latDelta],
    [lon + lonDelta, lat + latDelta],
    [lon - lonDelta, lat + latDelta],
    [lon - lonDelta, lat - latDelta]
  ];
}

function inferDirection(coords: [number, number][]): string {
  if (coords.length < 2) return 'BI';
  const [lon1, lat1] = coords[0];
  const [lon2, lat2] = coords[coords.length - 1];
  const dLon = lon2 - lon1;
  const dLat = lat2 - lat1;
  if (Math.abs(dLon) >= Math.abs(dLat)) {
    return dLon >= 0 ? 'EB' : 'WB';
  }
  return dLat >= 0 ? 'NB' : 'SB';
}

export function extractStudyAreaMapEntities(
  topology: StudyAreaTopology | null | undefined,
  fallbackBounds?: [[number, number], [number, number]] | null
): CustomStudyAreaMapAssets {
  const rawFeatures = Array.isArray((topology?.networkGeojson as any)?.features)
    ? ((topology?.networkGeojson as any).features as any[])
    : [];

  const roadSegments: RoadSegmentAsset[] = [];
  const intersections: IntersectionAsset[] = [];
  const transitStops: TransitStopStatus[] = [];
  const secondaryStreetFeatures: any[] = [];
  const buildingFeatures: any[] = [];
  const allLons: number[] = [];
  const allLats: number[] = [];

  const trackCoords = (c: any) => {
    if (Array.isArray(c) && c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
      allLons.push(c[0]);
      allLats.push(c[1]);
    }
  };

  rawFeatures.forEach((feat, idx) => {
    if (!feat || typeof feat !== 'object' || !feat.geometry) return;
    const props = feat.properties || {};
    const layer = String(props.layer || '').trim().toLowerCase();
    const entityType = String(props.entityType || '').trim();
    const gtype = String(feat.geometry.type || '');
    const coords = feat.geometry.coordinates;

    if (gtype === 'Point' && Array.isArray(coords) && coords.length >= 2) {
      const pt: [number, number] = [Number(coords[0]), Number(coords[1])];
      trackCoords(pt);

      if (layer === 'transit_stops' || entityType === 'TransitStop') {
        const stopId = String(props.id || feat.id || `STOP-CUSTOM-${idx + 1}`);
        const hasApc =
          typeof props.waitingPassengers === 'number' &&
          Number.isFinite(props.waitingPassengers) &&
          typeof props.crowdDensityPaxM2 === 'number' &&
          Number.isFinite(props.crowdDensityPaxM2);
        transitStops.push({
          stopId,
          studyAreaId: topology?.studyAreaId ?? null,
          stopName: String(props.name || stopId),
          observedAt: new Date().toISOString(),
          apcAvailable: hasApc,
          waitingPassengers: hasApc ? Number(props.waitingPassengers) : null,
          alightingEstimate:
            hasApc && typeof props.alightingEstimate === 'number'
              ? Number(props.alightingEstimate)
              : null,
          platformAreaM2: Number(props.platformAreaM2 || 36),
          crowdDensityPaxM2: hasApc ? Number(props.crowdDensityPaxM2) : null,
          surgeRisk: hasApc ? String(props.surgeRisk || 'LOW') : 'UNAVAILABLE',
          surgeAlertActive: hasApc ? Boolean(props.surgeAlertActive) : false,
          alertCode: props.alertCode ?? null,
          latitude: pt[1],
          longitude: pt[0],
          routes: Array.isArray(props.routes) ? props.routes : [],
          provenance: {
            sourceMode: 'REPLAY',
            sensorType: 'OSM Spatial Anchor',
            qualityStatus: hasApc ? 'VALID' : 'APC_UNAVAILABLE',
            unit: 'pax/m2'
          },
          advisoryNotice: hasApc
            ? 'Imported geospatial transit stop with optical APC reading.'
            : 'Imported geospatial transit stop; live APC passenger telemetry unavailable.'
        });
      } else if (layer === 'intersections' || layer === '' || entityType === 'Intersection') {
        const ixId = String(props.id || feat.id || `INT-CUSTOM-${idx + 1}`);
        intersections.push({
          id: ixId,
          name: String(props.name || ixId),
          controlType: String(props.controlType || 'SIGNALIZED'),
          coordinates: pt,
          cycleTimeSec: Number(props.cycleTimeSec || 90),
          phases: Number(props.phasesCount || props.phases || 4),
          connectedSegments: Array.isArray(props.connectedSegments) ? props.connectedSegments : []
        });
      }
    } else if (gtype === 'LineString' && Array.isArray(coords) && coords.length >= 2) {
      const pts: [number, number][] = coords
        .filter((p: any) => Array.isArray(p) && p.length >= 2)
        .map((p: any) => [Number(p[0]), Number(p[1])]);
      pts.forEach(trackCoords);

      if (layer === 'secondary_streets') {
        secondaryStreetFeatures.push({
          ...feat,
          properties: {
            ...props,
            layer: 'secondary_streets'
          }
        });
      } else if (layer === 'roads' || layer === '' || entityType === 'RoadSegment') {
        const segId = String(props.id || feat.id || `SEG-CUSTOM-${idx + 1}`);
        const laneCount = Number(props.laneCount || props.lanes || 2);
        roadSegments.push({
          id: segId,
          name: String(props.name || segId),
          direction: String(props.direction || inferDirection(pts)),
          lanes: Number.isFinite(laneCount) && laneCount > 0 ? laneCount : 2,
          speedLimitKmh: Number(props.speedLimitKmh || 50),
          coordinates: pts
        });
      }
    } else if ((gtype === 'Polygon' || gtype === 'MultiPolygon') && Array.isArray(coords)) {
      const trackPolygonRings = (rings: any[]) => {
        rings.forEach((ring: any) => {
          if (Array.isArray(ring)) ring.forEach(trackCoords);
        });
      };
      if (gtype === 'Polygon') {
        trackPolygonRings(coords);
      } else {
        coords.forEach((poly: any) => {
          if (Array.isArray(poly)) trackPolygonRings(poly);
        });
      }
      if (layer === 'buildings' || entityType === 'BuildingZone') {
        buildingFeatures.push({
          ...feat,
          properties: {
            ...props,
            layer: 'buildings'
          }
        });
      }
    }
  });

  // Compute corridor spotlight cutout ring for any geographic location
  let minLon: number;
  let maxLon: number;
  let minLat: number;
  let maxLat: number;
  if (allLons.length > 0 && allLats.length > 0) {
    minLon = Math.min(...allLons) - 0.0012;
    maxLon = Math.max(...allLons) + 0.0012;
    minLat = Math.min(...allLatListSafe(allLats)) - 0.0012;
    maxLat = Math.max(...allLatListSafe(allLats)) + 0.0012;
  } else if (fallbackBounds) {
    [[minLon, minLat], [maxLon, maxLat]] = fallbackBounds;
  } else {
    minLon = (topology?.centerLongitude ?? 0) - 0.006;
    maxLon = (topology?.centerLongitude ?? 0) + 0.006;
    minLat = (topology?.centerLatitude ?? 0) - 0.006;
    maxLat = (topology?.centerLatitude ?? 0) + 0.006;
  }

  // Populate connectedSegments on custom intersections from nearby road segments when omitted
  const enrichedIntersections = intersections.map((ix) => {
    if (Array.isArray(ix.connectedSegments) && ix.connectedSegments.length > 0) {
      return ix;
    }
    const [ixLon, ixLat] = ix.coordinates;
    const nearbyIds = roadSegments
      .filter((seg) =>
        seg.coordinates.some(
          ([lon, lat]) => Math.abs(lon - ixLon) <= 0.002 && Math.abs(lat - ixLat) <= 0.002
        )
      )
      .map((seg) => seg.id);
    return {
      ...ix,
      connectedSegments: nearbyIds
    };
  });

  const signalizedIntersections = enrichedIntersections.filter((ix) => ix.controlType === 'SIGNALIZED');
  const junctionBoxesGeoJson = {
    type: 'FeatureCollection' as const,
    features: signalizedIntersections.map((ix) => ({
      type: 'Feature',
      id: `box-${ix.id}`,
      properties: { id: `box-${ix.id}`, name: `${ix.name} Junction Box` },
      geometry: {
        type: 'Polygon',
        coordinates: [buildJunctionBoxPolygon(ix.coordinates[0], ix.coordinates[1])]
      }
    }))
  };

  const stoplinesGeoJson = {
    type: 'FeatureCollection' as const,
    features: signalizedIntersections.flatMap((ix) => buildStoplineFeatures(ix))
  };

  const zebraCrossingsGeoJson = {
    type: 'FeatureCollection' as const,
    features: signalizedIntersections.flatMap((ix) => buildZebraFeatures(ix))
  };

  return {
    roadSegments,
    intersections: enrichedIntersections,
    transitStops,
    corridorGeoJson: {
      type: 'FeatureCollection',
      features: [...secondaryStreetFeatures, ...buildingFeatures]
    },
    junctionBoxesGeoJson,
    stoplinesGeoJson,
    zebraCrossingsGeoJson,
    bounds: [
      [minLon, minLat],
      [maxLon, maxLat]
    ],
    inverseMaskGeoJson: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Custom Study Area Mask' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-180.0, -85.0],
                [180.0, -85.0],
                [180.0, 85.0],
                [-180.0, 85.0],
                [-180.0, -85.0]
              ],
              [
                [minLon, minLat],
                [maxLon, minLat],
                [maxLon, maxLat],
                [minLon, maxLat],
                [minLon, minLat]
              ]
            ]
          }
        }
      ]
    }
  };
}

function allLatListSafe(lats: number[]): number[] {
  return lats.length > 0 ? lats : [0];
}
