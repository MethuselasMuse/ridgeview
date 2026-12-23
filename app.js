'use strict';

// --- Constants ---
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0088;
const EPSILON = 1e-12;
const ARC_EPSILON = 1e-9;
const GEOJSON_STEP_DEG = 5;
const INTERSECTION_COLOR = '#10b981';

const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE',
  'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW',
  'W', 'WNW', 'NW', 'NNW',
];

const PRESETS = {
  transatlantic: {
    a: '40.7128, -74.0060',
    b: '51.5074, -0.1278',
    c: '35.6762, 139.6503',
    d: '-23.5505, -46.6333',
  },
  equator: {
    a: '0, -30',
    b: '0, 60',
    c: '-45, 0',
    d: '45, 0',
  },
  antimeridian: {
    a: '35.6762, 139.6503',
    b: '37.7749, -122.4194',
    c: '-33.8688, 151.2093',
    d: '21.3069, -157.8583',
  },
};

// --- State ---
const state = {
  precision: 5,
  colors: {
    gc1: '#3b82f6', // Default Blue
    gc2: '#eab308', // Default Yellow
  },
  // Array of validated, analyzed box objects:
  // { id, label, vertices, longEdge1, longEdge2, longAvgMeters, shortAvgMeters, nexus, distanceKm }
  loadedBoxes: [],
  activeBoxIndex: 0,
  lastIntersectionResult: null,
  map: null,
  mapLayerGroup: null,
};

// --- DOM References ---
const inputs = {
  a: document.getElementById('ptA'),
  b: document.getElementById('ptB'),
  c: document.getElementById('ptC'),
  d: document.getElementById('ptD'),
};

const hints = {
  a: document.getElementById('hintA'),
  b: document.getElementById('hintB'),
  c: document.getElementById('hintC'),
  d: document.getElementById('hintD'),
};

const azimuth1El = document.getElementById('azimuth1');
const azimuth2El = document.getElementById('azimuth2');
const resultsContainer = document.getElementById('resultsContainer');

const copyGeoJson1Btn = document.getElementById('copyGeoJson1');
const copyGeoJson2Btn = document.getElementById('copyGeoJson2');
const copyBothGeoJsonBtn = document.getElementById('copyBothGeoJson');

const copyMapBtn = document.getElementById('copyMapBtn');
const saveMapBtn = document.getElementById('saveMapBtn');

const uploadBoxBtn = document.getElementById('uploadBoxBtn');
const togglePasteBtn = document.getElementById('togglePasteBtn');
const geoJsonFileInput = document.getElementById('geoJsonFileInput');

const pastePanel = document.getElementById('pastePanel');
const pasteGeoJsonInput = document.getElementById('pasteGeoJsonInput');
const loadPastedBtn = document.getElementById('loadPastedBtn');
const clearPasteBtn = document.getElementById('clearPasteBtn');
const closePasteBtn = document.getElementById('closePasteBtn');

const uploadStatusBar = document.getElementById('uploadStatusBar');
const uploadStatusText = document.getElementById('uploadStatusText');
const featureSelectorWrap = document.getElementById('featureSelectorWrap');
const activeFeatureSelect = document.getElementById('activeFeatureSelect');

const showNexusBtn = document.getElementById('showNexusBtn');
const nexusMapPanel = document.getElementById('nexusMapPanel');
const nexusDistanceReadout = document.getElementById('nexusDistanceReadout');

const colorControls = {
  gc1: {
    input: document.getElementById('colorInput1'),
    swatch: document.getElementById('colorSwatch1'),
    hex: document.getElementById('colorHex1'),
    dot: document.getElementById('gcDot1'),
  },
  gc2: {
    input: document.getElementById('colorInput2'),
    swatch: document.getElementById('colorSwatch2'),
    hex: document.getElementById('colorHex2'),
    dot: document.getElementById('gcDot2'),
  },
};

const clearBtn = document.getElementById('clearBtn');
const presetBtns = document.querySelectorAll('.preset-btn');
const precisionBtns = document.querySelectorAll('.precision-btn');

// --- Coordinate Parsing ---
function parseCoord(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { status: 'empty' };
  }

  const cleaned = trimmed
    .replace(/^\(+|\)+$/g, '')
    .replace(/°/g, '')
    .trim();

  const parts = cleaned.includes(',')
    ? cleaned.split(',').map((s) => s.trim()).filter(Boolean)
    : cleaned.split(/\s+/).filter(Boolean);

  if (parts.length !== 2) {
    return { status: 'invalid', message: 'Expected two numbers: lat, lng' };
  }

  const lat = Number(parts[0]);
  const lng = Number(parts[1]);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { status: 'invalid', message: 'Coordinates must be valid numbers' };
  }

  if (lat < -90 || lat > 90) {
    return { status: 'invalid', message: 'Latitude must be between -90 and 90' };
  }

  if (lng < -180 || lng > 180) {
    return { status: 'invalid', message: 'Longitude must be between -180 and 180' };
  }

  return { status: 'valid', lat, lng };
}

// --- 3D Unit-Sphere Vector Math ---
function latLngToVec(lat, lng) {
  const phi = lat * DEG_TO_RAD;
  const lambda = lng * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  return {
    x: cosPhi * Math.cos(lambda),
    y: cosPhi * Math.sin(lambda),
    z: Math.sin(phi),
  };
}

function vecToLatLng(v) {
  const lat = Math.atan2(v.z, Math.hypot(v.x, v.y)) * RAD_TO_DEG;
  const lng = Math.atan2(v.y, v.x) * RAD_TO_DEG;
  return { lat, lng };
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function magnitude(v) {
  return Math.hypot(v.x, v.y, v.z);
}

function normalize(v) {
  const mag = magnitude(v);
  return { x: v.x / mag, y: v.y / mag, z: v.z / mag };
}

function angularDistance(u, v) {
  return Math.atan2(magnitude(cross(u, v)), dot(u, v));
}

function sphericalDistanceRad(p1, p2) {
  return angularDistance(latLngToVec(p1.lat, p1.lng), latLngToVec(p2.lat, p2.lng));
}

function isOnShorterArc(p, u, v) {
  const distUV = angularDistance(u, v);
  const distUP = angularDistance(u, p);
  const distPV = angularDistance(p, v);
  return distUP + distPV <= distUV + ARC_EPSILON;
}

function isUniqueGreatCircle(p1, p2) {
  const v1 = latLngToVec(p1.lat, p1.lng);
  const v2 = latLngToVec(p2.lat, p2.lng);
  return magnitude(cross(v1, v2)) >= EPSILON;
}

function calculateIntersections(p1, p2, p3, p4) {
  const v1 = latLngToVec(p1.lat, p1.lng);
  const v2 = latLngToVec(p2.lat, p2.lng);
  const v3 = latLngToVec(p3.lat, p3.lng);
  const v4 = latLngToVec(p4.lat, p4.lng);

  const n1 = cross(v1, v2);
  if (magnitude(n1) < EPSILON) {
    return { status: 'error', message: 'Great Circle 1 points are identical or antipodal.' };
  }

  const n2 = cross(v3, v4);
  if (magnitude(n2) < EPSILON) {
    return { status: 'error', message: 'Great Circle 2 points are identical or antipodal.' };
  }

  const n1u = normalize(n1);
  const n2u = normalize(n2);
  const iRaw = cross(n1u, n2u);

  if (magnitude(iRaw) < EPSILON) {
    return { status: 'error', message: 'Great Circle 1 and Great Circle 2 are coincident (identical planes).' };
  }

  const i1Vec = normalize(iRaw);
  const i2Vec = { x: -i1Vec.x, y: -i1Vec.y, z: -i1Vec.z };

  return {
    status: 'valid',
    points: [
      {
        ...vecToLatLng(i1Vec),
        onArc1: isOnShorterArc(i1Vec, v1, v2),
        onArc2: isOnShorterArc(i1Vec, v3, v4),
      },
      {
        ...vecToLatLng(i2Vec),
        onArc1: isOnShorterArc(i2Vec, v1, v2),
        onArc2: isOnShorterArc(i2Vec, v3, v4),
      },
    ],
  };
}

function calculateInitialAzimuth(p1, p2) {
  if (!isUniqueGreatCircle(p1, p2)) {
    return { status: 'undefined' };
  }

  if (Math.abs(p1.lat - 90) < EPSILON) {
    return { status: 'valid', azimuth: 180 };
  }
  if (Math.abs(p1.lat + 90) < EPSILON) {
    return { status: 'valid', azimuth: 0 };
  }

  const phi1 = p1.lat * DEG_TO_RAD;
  const phi2 = p2.lat * DEG_TO_RAD;
  const dLambda = (p2.lng - p1.lng) * DEG_TO_RAD;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);

  const azimuth = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
  return { status: 'valid', azimuth };
}

function getCompassDirection(deg) {
  const idx = Math.round(deg / 22.5) % 16;
  return COMPASS_16[idx];
}

function sampleGreatCircleArc(p1, p2, numSegments = 48) {
  const v1 = latLngToVec(p1.lat, p1.lng);
  const v2 = latLngToVec(p2.lat, p2.lng);
  const omega = angularDistance(v1, v2);

  if (omega < EPSILON) {
    return [[p1.lat, p1.lng], [p2.lat, p2.lng]];
  }

  const sinOmega = Math.sin(omega);
  const pts = [];
  for (let i = 0; i <= numSegments; i++) {
    const t = i / numSegments;
    const a = Math.sin((1 - t) * omega) / sinOmega;
    const b = Math.sin(t * omega) / sinOmega;
    const v = {
      x: a * v1.x + b * v2.x,
      y: a * v1.y + b * v2.y,
      z: a * v1.z + b * v2.z,
    };
    const ll = vecToLatLng(v);
    pts.push([ll.lat, ll.lng]);
  }
  return pts;
}

// --- Formatting Helpers ---
function roundCoord(value, decimals) {
  const rounded = Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatCoord(lat, lng, decimals) {
  const fLat = roundCoord(lat, decimals).toFixed(decimals);
  const fLng = roundCoord(lng, decimals).toFixed(decimals);
  return `${fLat}, ${fLng}`;
}

function formatAzimuth(deg, decimals) {
  const fixed = deg.toFixed(decimals);
  if (fixed === (360).toFixed(decimals)) {
    return `${(0).toFixed(decimals)}°`;
  }
  return `${fixed}°`;
}

// --- A) Strict Polygon Validation & C) Merging/Wrapping ---
function normalizeToFeatureCollection(rawJson, sourceName) {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error(`Invalid JSON object in ${sourceName}.`);
  }

  // Case 1: Standard FeatureCollection
  if (rawJson.type === 'FeatureCollection' && Array.isArray(rawJson.features)) {
    return rawJson;
  }

  // Case 2: Dict containing "features" without "type": "FeatureCollection"
  if (Array.isArray(rawJson.features)) {
    return {
      type: 'FeatureCollection',
      features: rawJson.features,
    };
  }

  // Case 3: Bare array of Features
  if (Array.isArray(rawJson)) {
    return {
      type: 'FeatureCollection',
      features: rawJson,
    };
  }

  // Case 4: Single Feature
  if (rawJson.type === 'Feature' && rawJson.geometry) {
    return {
      type: 'FeatureCollection',
      features: [rawJson],
    };
  }

  // Case 5: Raw Polygon geometry
  if (rawJson.type === 'Polygon' && Array.isArray(rawJson.coordinates)) {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: rawJson }],
    };
  }

  throw new Error(
    `Unrecognized GeoJSON structure in ${sourceName}. Expected FeatureCollection, { "features": [...] }, Feature, or Polygon.`
  );
}

function coordsEqual(a, b) {
  return Math.abs(a.lat - b.lat) < EPSILON && Math.abs(a.lng - b.lng) < EPSILON;
}

function segmentsIntersect2D(a, b, c, d) {
  const orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const onSegment = (p, q, r) =>
    Math.min(p.x, r.x) - EPSILON <= q.x &&
    q.x <= Math.max(p.x, r.x) + EPSILON &&
    Math.min(p.y, r.y) - EPSILON <= q.y &&
    q.y <= Math.max(p.y, r.y) + EPSILON;

  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (Math.abs(o1) < EPSILON && onSegment(a, c, b)) return true;
  if (Math.abs(o2) < EPSILON && onSegment(a, d, b)) return true;
  if (Math.abs(o3) < EPSILON && onSegment(c, a, d)) return true;
  if (Math.abs(o4) < EPSILON && onSegment(c, b, d)) return true;

  return false;
}

function isBowtieQuad(vertices) {
  // Project to local tangent plane around centroid
  const cLat = vertices.reduce((s, p) => s + p.lat, 0) / 4;
  const cLng = vertices.reduce((s, p) => s + p.lng, 0) / 4;
  const cosLat = Math.cos(cLat * DEG_TO_RAD);

  const pts = vertices.map((p) => ({
    x: (p.lng - cLng) * cosLat,
    y: p.lat - cLat,
  }));

  // Opposite edges (0-1 vs 2-3) or (1-2 vs 3-0) must not cross
  return (
    segmentsIntersect2D(pts[0], pts[1], pts[2], pts[3]) ||
    segmentsIntersect2D(pts[1], pts[2], pts[3], pts[0])
  );
}

function validateAndParsePolygonFeature(feature, index, sourceName) {
  const featureLabel =
    feature?.properties?.label ||
    feature?.properties?.name ||
    `Polygon #${index + 1}`;

  const fail = (reason) => {
    const snippet = JSON.stringify(feature, null, 2);
    const msg = `Invalid Polygon (${featureLabel} from ${sourceName}):\n${reason}\n\nOffending Polygon:\n${snippet}`;
    alert(msg);
    throw new Error(reason);
  };

  if (!feature || feature.type !== 'Feature' || !feature.geometry) {
    fail('Expected a valid GeoJSON Feature with a geometry.');
  }

  if (feature.geometry.type !== 'Polygon') {
    fail(`Expected geometry type "Polygon", got "${feature.geometry.type}".`);
  }

  const rings = feature.geometry.coordinates;
  if (!Array.isArray(rings) || !Array.isArray(rings[0])) {
    fail('Polygon is missing its outer coordinate ring.');
  }

  const rawRing = rings[0];
  const count = rawRing.length;

  if (count !== 4 && count !== 5) {
    fail(
      `Polygon must have 4 coordinates (open) or 5 coordinates (closed), but found ${count} coordinates.`
    );
  }

  const parsedRing = rawRing.map((coord, i) => {
    if (!Array.isArray(coord) || coord.length < 2) {
      fail(`Coordinate at index ${i} is not a valid [lng, lat] pair.`);
    }
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      fail(`Coordinate at index ${i} contains non-numeric values.`);
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      fail(`Coordinate at index ${i} (${lat}, ${lng}) is out of valid lat/lng bounds.`);
    }
    return { lat, lng };
  });

  let vertices;
  if (count === 5) {
    if (!coordsEqual(parsedRing[0], parsedRing[4])) {
      fail(
        'Polygon has 5 coordinates, which is only valid when the 5th coordinate repeats the 1st to close the shape.'
      );
    }
    vertices = parsedRing.slice(0, 4);
  } else {
    vertices = parsedRing;
  }

  // Check for duplicate vertices among the 4 corners
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      if (coordsEqual(vertices[i], vertices[j])) {
        fail(`Duplicate corner coordinates detected at vertices ${i} and ${j}.`);
      }
    }
  }

  // Check for crossed-order bowtie
  if (isBowtieQuad(vertices)) {
    fail(
      'Crossed-order "bowtie" polygon detected (opposite edges intersect). Please reorder the vertices around the perimeter.'
    );
  }

  return {
    id: index,
    label: featureLabel,
    vertices,
    properties: feature.properties || {},
  };
}

function analyzeBoxAxes(parsedBox) {
  const { vertices } = parsedBox;

  const d0 = sphericalDistanceRad(vertices[0], vertices[1]);
  const d1 = sphericalDistanceRad(vertices[1], vertices[2]);
  const d2 = sphericalDistanceRad(vertices[2], vertices[3]);
  const d3 = sphericalDistanceRad(vertices[3], vertices[0]);

  const pairA = d0 + d2; // (v0-v1) & (v2-v3)
  const pairB = d1 + d3; // (v1-v2) & (v3-v0)

  const longEdge1 = pairA >= pairB ? [vertices[0], vertices[1]] : [vertices[1], vertices[2]];
  const longEdge2 = pairA >= pairB ? [vertices[2], vertices[3]] : [vertices[3], vertices[0]];
  const longAvgMeters = (Math.max(pairA, pairB) / 2) * EARTH_RADIUS_KM * 1000;
  const shortAvgMeters = (Math.min(pairA, pairB) / 2) * EARTH_RADIUS_KM * 1000;

  const calc = calculateIntersections(longEdge1[0], longEdge1[1], longEdge2[0], longEdge2[1]);
  let nexus = null;
  let distanceKm = null;

  if (calc.status === 'valid') {
    const closer = getCloserIntersection(vertices, calc.points);
    nexus = closer.point;
    distanceKm = closer.distanceKm;
  }

  return {
    ...parsedBox,
    longEdge1,
    longEdge2,
    longAvgMeters,
    shortAvgMeters,
    nexus,
    distanceKm,
  };
}

function processGeoJsonSources(sources) {
  // sources: [{ name, text }]
  const mergedFeatures = [];

  for (const src of sources) {
    let parsedJson;
    try {
      parsedJson = JSON.parse(src.text);
    } catch (err) {
      alert(`JSON Parse Error in ${src.name}:\n${err.message}`);
      return;
    }

    let fc;
    try {
      fc = normalizeToFeatureCollection(parsedJson, src.name);
    } catch (err) {
      alert(err.message);
      return;
    }

    fc.features.forEach((f) => {
      mergedFeatures.push({ feature: f, sourceName: src.name });
    });
  }

  if (mergedFeatures.length === 0) {
    alert('No polygon features were found in the provided GeoJSON.');
    return;
  }

  // Validate all features before committing state
  const analyzedBoxes = [];
  for (let i = 0; i < mergedFeatures.length; i++) {
    const { feature, sourceName } = mergedFeatures[i];
    try {
      const validated = validateAndParsePolygonFeature(feature, i, sourceName);
      analyzedBoxes.push(analyzeBoxAxes(validated));
    } catch {
      // Alert was already shown by validateAndParsePolygonFeature
      return;
    }
  }

  state.loadedBoxes = analyzedBoxes;
  state.activeBoxIndex = 0;
  nexusMapPanel.classList.add('hidden');

  populateFeatureSelector();
  applyActiveBoxToInputs();
  updateUploadStatusUI(sources.length);
  updateNexusButtonState();
}

function populateFeatureSelector() {
  activeFeatureSelect.innerHTML = '';
  state.loadedBoxes.forEach((box, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `${box.label} (${box.longAvgMeters.toFixed(0)}m × ${box.shortAvgMeters.toFixed(0)}m)`;
    activeFeatureSelect.appendChild(opt);
  });

  if (state.loadedBoxes.length > 1) {
    featureSelectorWrap.classList.remove('hidden');
  } else {
    featureSelectorWrap.classList.add('hidden');
  }
}

function applyActiveBoxToInputs() {
  const box = state.loadedBoxes[state.activeBoxIndex];
  if (!box) return;

  inputs.a.value = `${box.longEdge1[0].lat}, ${box.longEdge1[0].lng}`;
  inputs.b.value = `${box.longEdge1[1].lat}, ${box.longEdge1[1].lng}`;
  inputs.c.value = `${box.longEdge2[0].lat}, ${box.longEdge2[0].lng}`;
  inputs.d.value = `${box.longEdge2[1].lat}, ${box.longEdge2[1].lng}`;

  updateAll();
}

function updateUploadStatusUI(sourceCount) {
  if (state.loadedBoxes.length === 0) {
    uploadStatusBar.classList.add('hidden');
    return;
  }

  const box = state.loadedBoxes[state.activeBoxIndex];
  const plural = state.loadedBoxes.length === 1 ? 'polygon' : 'polygons';
  const srcText = sourceCount > 1 ? ` merged from ${sourceCount} files` : '';

  uploadStatusText.textContent = `Loaded ${state.loadedBoxes.length} ${plural}${srcText} — Active: ${box.label} (long ~${box.longAvgMeters.toFixed(1)} m, short ~${box.shortAvgMeters.toFixed(1)} m).`;
  uploadStatusBar.classList.remove('hidden');
}

function clearLoadedBoxes() {
  state.loadedBoxes = [];
  state.activeBoxIndex = 0;
  uploadStatusBar.classList.add('hidden');
  featureSelectorWrap.classList.add('hidden');
  nexusMapPanel.classList.add('hidden');
  updateNexusButtonState();
}

// --- GeoJSON Export (RFC 7946 + Custom Color Properties) ---
function sampleGreatCircleSegments(p1, p2, stepDeg, decimals) {
  const u = latLngToVec(p1.lat, p1.lng);
  const v = latLngToVec(p2.lat, p2.lng);
  const n = normalize(cross(u, v));
  const w = cross(n, u);

  const rawPoints = [];
  for (let deg = 0; deg <= 360; deg += stepDeg) {
    const theta = deg * DEG_TO_RAD;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const ptVec = {
      x: u.x * cosT + w.x * sinT,
      y: u.y * cosT + w.y * sinT,
      z: u.z * cosT + w.z * sinT,
    };
    rawPoints.push(vecToLatLng(ptVec));
  }

  const segments = [];
  let currentSegment = [
    [roundCoord(rawPoints[0].lng, decimals), roundCoord(rawPoints[0].lat, decimals)],
  ];

  for (let i = 1; i < rawPoints.length; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    const dLng = curr.lng - prev.lng;

    if (Math.abs(dLng) > 180) {
      let crossLat;
      if (dLng > 180) {
        const t = (-180 - prev.lng) / (curr.lng - 360 - prev.lng);
        crossLat = prev.lat + t * (curr.lat - prev.lat);
        currentSegment.push([-180, roundCoord(crossLat, decimals)]);
        segments.push(currentSegment);
        currentSegment = [[180, roundCoord(crossLat, decimals)]];
      } else {
        const t = (180 - prev.lng) / (curr.lng + 360 - prev.lng);
        crossLat = prev.lat + t * (curr.lat - prev.lat);
        currentSegment.push([180, roundCoord(crossLat, decimals)]);
        segments.push(currentSegment);
        currentSegment = [[-180, roundCoord(crossLat, decimals)]];
      }
    }

    currentSegment.push([
      roundCoord(curr.lng, decimals),
      roundCoord(curr.lat, decimals),
    ]);
  }

  segments.push(currentSegment);
  return segments;
}

function buildGreatCircleFeature(label, p1, p2, colorHex, decimals) {
  const segments = sampleGreatCircleSegments(p1, p2, GEOJSON_STEP_DEG, decimals);
  const az = calculateInitialAzimuth(p1, p2);

  const geometry =
    segments.length === 1
      ? { type: 'LineString', coordinates: segments[0] }
      : { type: 'MultiLineString', coordinates: segments };

  return {
    type: 'Feature',
    properties: {
      label,
      color: colorHex,
      stroke: colorHex,
      labelColor: colorHex,
      stepDeg: GEOJSON_STEP_DEG,
      initialAzimuthDeg: az.status === 'valid' ? roundCoord(az.azimuth, decimals) : null,
    },
    geometry,
  };
}

function buildIntersectionPointFeature(label, point, decimals) {
  return {
    type: 'Feature',
    properties: {
      label,
      color: INTERSECTION_COLOR,
      radius: 10,
      fontSize: 24,
      labelColor: INTERSECTION_COLOR,
      onShorterArc1: point.onArc1,
      onShorterArc2: point.onArc2,
    },
    geometry: {
      type: 'Point',
      coordinates: [
        roundCoord(point.lng, decimals),
        roundCoord(point.lat, decimals),
      ],
    },
  };
}

// --- Multi-Box Nexus Map Rendering ---
function getCloserIntersection(boxVertices, intersectionPoints) {
  const sum = boxVertices.reduce(
    (acc, pt) => {
      const v = latLngToVec(pt.lat, pt.lng);
      return { x: acc.x + v.x, y: acc.y + v.y, z: acc.z + v.z };
    },
    { x: 0, y: 0, z: 0 }
  );
  const centroid = vecToLatLng(normalize(sum));

  const d0 = sphericalDistanceRad(centroid, intersectionPoints[0]);
  const d1 = sphericalDistanceRad(centroid, intersectionPoints[1]);

  return d0 <= d1
    ? { point: intersectionPoints[0], distanceKm: d0 * EARTH_RADIUS_KM }
    : { point: intersectionPoints[1], distanceKm: d1 * EARTH_RADIUS_KM };
}

function getCloserEndpoint(edge, target) {
  const d0 = sphericalDistanceRad(edge[0], target);
  const d1 = sphericalDistanceRad(edge[1], target);
  return d0 <= d1 ? edge[0] : edge[1];
}

function renderNexusMap() {
  if (state.loadedBoxes.length === 0) return;

  nexusMapPanel.classList.remove('hidden');

  /*if (!state.map) {
    const satelliteLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
    );
    const osmLayer = L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { attribution: '&copy; OpenStreetMap contributors', maxZoom: 19 }
    );

    state.map = L.map('nexusMap', {
      layers: [satelliteLayer],
    });

    L.control.layers({ Satellite: satelliteLayer, Street: osmLayer }).addTo(state.map);
    state.mapLayerGroup = L.layerGroup().addTo(state.map);
  }*/
  if (!state.map) {
    const combinedAttribution = 'Tiles &copy; Esri | &copy; OpenStreetMap contributors';

    const satelliteLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: combinedAttribution,
        maxZoom: 19,
        crossOrigin: true,
      }
    );
    const osmLayer = L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        attribution: combinedAttribution,
        maxZoom: 19,
        crossOrigin: true,
      }
    );

    state.map = L.map('nexusMap', {
      layers: [satelliteLayer],
      preferCanvas: true,
    });

    L.control.layers({ Satellite: satelliteLayer, Street: osmLayer }).addTo(state.map);
    state.mapLayerGroup = L.layerGroup().addTo(state.map);
  }

  state.mapLayerGroup.clearLayers();
  const allBoundsPoints = [];
  let plottedNexuses = 0;

  state.loadedBoxes.forEach((box) => {
    const boxLatLngs = box.vertices.map((v) => [v.lat, v.lng]);
    allBoundsPoints.push(...boxLatLngs);

    // 1. Original box in red
    L.polygon(boxLatLngs, {
      color: '#ef4444',
      weight: 2.5,
      fillColor: '#ef4444',
      fillOpacity: 0.18,
    })
      .bindPopup(`<strong>${box.label}</strong><br>Long ~${box.longAvgMeters.toFixed(1)} m`)
      .addTo(state.mapLayerGroup);

    // 2. Yellow extension lines & yellow nexus point (if valid intersection exists)
    if (box.nexus) {
      plottedNexuses++;
      const start1 = getCloserEndpoint(box.longEdge1, box.nexus);
      const start2 = getCloserEndpoint(box.longEdge2, box.nexus);

      L.polyline(sampleGreatCircleArc(start1, box.nexus, 64), {
        color: '#facc15',
        weight: 2.5,
        opacity: 0.95,
      }).addTo(state.mapLayerGroup);

      L.polyline(sampleGreatCircleArc(start2, box.nexus, 64), {
        color: '#facc15',
        weight: 2.5,
        opacity: 0.95,
      }).addTo(state.mapLayerGroup);

      const distLabel =
        box.distanceKm < 1
          ? `${(box.distanceKm * 1000).toFixed(1)} m`
          : `${box.distanceKm.toFixed(2)} km`;

      L.circleMarker([box.nexus.lat, box.nexus.lng], {
        radius: 7,
        color: '#854d0e',
        weight: 2,
        fillColor: '#facc15',
        fillOpacity: 1,
      })
        .bindPopup(
          `<strong>${box.label} Nexus</strong><br>${formatCoord(box.nexus.lat, box.nexus.lng, state.precision)}<br>${distLabel} from box center`
        )
        .addTo(state.mapLayerGroup);

      allBoundsPoints.push([box.nexus.lat, box.nexus.lng]);
    }
  });

  if (state.loadedBoxes.length === 1 && state.loadedBoxes[0].nexus) {
    const b = state.loadedBoxes[0];
    const distText =
      b.distanceKm < 1
        ? `${(b.distanceKm * 1000).toFixed(1)} m from box center`
        : `${b.distanceKm.toFixed(2)} km from box center`;
    nexusDistanceReadout.textContent = `Nexus: ${formatCoord(b.nexus.lat, b.nexus.lng, state.precision)} (${distText})`;
  } else {
    nexusDistanceReadout.textContent = `Plotted ${state.loadedBoxes.length} boxes & ${plottedNexuses} nexuses`;
  }

  state.map.invalidateSize();
  if (allBoundsPoints.length > 0) {
    state.map.fitBounds(L.latLngBounds(allBoundsPoints), { padding: [36, 36] });
  }
}

function updateNexusButtonState() {
  const hasAnyValidNexus = state.loadedBoxes.some((b) => b.nexus !== null);
  showNexusBtn.disabled = !hasAnyValidNexus;
  showNexusBtn.textContent =
    state.loadedBoxes.length > 1
      ? `Show All ${state.loadedBoxes.length} Boxes with Nexuses`
      : 'Show Box with Nexus';
}

// --- Clipboard Helper ---
async function copyTextWithFeedback(text, buttonEl, successLabel = 'Copied!') {
  const originalText = buttonEl.dataset.originalText || buttonEl.textContent;
  buttonEl.dataset.originalText = originalText;

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }

  buttonEl.textContent = successLabel;
  buttonEl.classList.add('copied');

  clearTimeout(buttonEl._copyTimer);
  buttonEl._copyTimer = setTimeout(() => {
    buttonEl.textContent = originalText;
    buttonEl.classList.remove('copied');
  }, 1600);
}

// --- Rendering ---
function updateFieldHint(inputEl, hintEl, parsed) {
  inputEl.classList.remove('is-valid', 'is-invalid');
  hintEl.classList.remove('valid', 'error');

  if (parsed.status === 'empty') {
    hintEl.textContent = '';
  } else if (parsed.status === 'invalid') {
    inputEl.classList.add('is-invalid');
    hintEl.classList.add('error');
    hintEl.textContent = parsed.message;
  } else {
    inputEl.classList.add('is-valid');
    hintEl.classList.add('valid');
    hintEl.textContent = `Parsed: ${formatCoord(parsed.lat, parsed.lng, state.precision)}`;
  }
}

function renderAzimuth(containerEl, label, p1, p2) {
  if (p1.status !== 'valid' || p2.status !== 'valid') {
    containerEl.innerHTML = `
      <span class="azimuth-label">Initial Azimuth (${label})</span>
      <span class="azimuth-empty">&mdash;</span>
    `;
    return;
  }

  const res = calculateInitialAzimuth(p1, p2);
  if (res.status !== 'valid') {
    containerEl.innerHTML = `
      <span class="azimuth-label">Initial Azimuth (${label})</span>
      <span class="azimuth-empty">Undefined</span>
    `;
    return;
  }

  const formatted = formatAzimuth(res.azimuth, state.precision);
  const compass = getCompassDirection(res.azimuth);

  containerEl.innerHTML = `
    <span class="azimuth-label">Initial Azimuth (${label})</span>
    <div class="azimuth-value-group">
      <span class="azimuth-arrow" style="transform: rotate(${res.azimuth.toFixed(2)}deg)" title="Bearing ${formatted}">&uarr;</span>
      <span class="azimuth-deg">${formatted}</span>
      <span class="compass-badge">${compass}</span>
      <button type="button" class="btn-copy">Copy</button>
    </div>
  `;

  const copyBtn = containerEl.querySelector('.btn-copy');
  copyBtn.addEventListener('click', () => {
    copyTextWithFeedback(formatted, copyBtn, 'Copied');
  });
}

function renderResults(parsed) {
  const allFilled = Object.values(parsed).every((p) => p.status === 'valid');
  if (!allFilled) {
    resultsContainer.innerHTML = `
      <div class="status-empty">
        Enter four valid <code>(lat, lng)</code> coordinates, pick a preset, or upload/paste GeoJSON box(es) above.
      </div>
    `;
    copyBothGeoJsonBtn.disabled = true;
    state.lastIntersectionResult = null;
    return null;
  }

  const calc = calculateIntersections(parsed.a, parsed.b, parsed.c, parsed.d);
  if (calc.status === 'error') {
    resultsContainer.innerHTML = `<div class="status-warning">${calc.message}</div>`;
    copyBothGeoJsonBtn.disabled = true;
    state.lastIntersectionResult = null;
    return null;
  }

  state.lastIntersectionResult = calc;
  copyBothGeoJsonBtn.disabled = false;
  resultsContainer.innerHTML = '';

  calc.points.forEach((pt, idx) => {
    const coordStr = formatCoord(pt.lat, pt.lng, state.precision);
    const card = document.createElement('div');
    card.className = 'intersection-card';
    card.innerHTML = `
      <div class="intersection-top">
        <span class="intersection-title">Intersection ${idx + 1}</span>
        <button type="button" class="btn-copy">Copy</button>
      </div>
      <div class="coord-readout">${coordStr}</div>
      <div class="arc-badges">
        <span class="arc-badge ${pt.onArc1 ? 'on-arc' : ''}">
          ${pt.onArc1 ? '✓' : '·'} Shorter Arc A&ndash;B
        </span>
        <span class="arc-badge ${pt.onArc2 ? 'on-arc' : ''}">
          ${pt.onArc2 ? '✓' : '·'} Shorter Arc C&ndash;D
        </span>
      </div>
    `;

    const copyBtn = card.querySelector('.btn-copy');
    copyBtn.addEventListener('click', () => {
      copyTextWithFeedback(coordStr, copyBtn, 'Copied');
    });

    resultsContainer.appendChild(card);
  });

  return calc;
}

function syncColorUI(key) {
  const hex = state.colors[key];
  const ctrl = colorControls[key];
  ctrl.input.value = hex;
  ctrl.swatch.style.backgroundColor = hex;
  ctrl.dot.style.backgroundColor = hex;
  ctrl.hex.textContent = hex;
}

function updateAll() {
  const parsed = {
    a: parseCoord(inputs.a.value),
    b: parseCoord(inputs.b.value),
    c: parseCoord(inputs.c.value),
    d: parseCoord(inputs.d.value),
  };

  updateFieldHint(inputs.a, hints.a, parsed.a);
  updateFieldHint(inputs.b, hints.b, parsed.b);
  updateFieldHint(inputs.c, hints.c, parsed.c);
  updateFieldHint(inputs.d, hints.d, parsed.d);

  renderAzimuth(azimuth1El, 'A → B', parsed.a, parsed.b);
  renderAzimuth(azimuth2El, 'C → D', parsed.c, parsed.d);

  const gc1Valid =
    parsed.a.status === 'valid' &&
    parsed.b.status === 'valid' &&
    isUniqueGreatCircle(parsed.a, parsed.b);

  const gc2Valid =
    parsed.c.status === 'valid' &&
    parsed.d.status === 'valid' &&
    isUniqueGreatCircle(parsed.c, parsed.d);

  copyGeoJson1Btn.disabled = !gc1Valid;
  copyGeoJson2Btn.disabled = !gc2Valid;

  renderResults(parsed);
}

// --- Event Listeners ---
Object.values(inputs).forEach((input) => {
  input.addEventListener('input', () => {
    if (state.loadedBoxes.length > 0) {
      clearLoadedBoxes();
    }
    updateAll();
  });
});

precisionBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    precisionBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.precision = Number(btn.dataset.precision);
    updateAll();
    if (!nexusMapPanel.classList.contains('hidden') && state.loadedBoxes.length > 0) {
      renderNexusMap();
    }
  });
});

presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = PRESETS[btn.dataset.preset];
    if (!preset) return;
    clearLoadedBoxes();
    inputs.a.value = preset.a;
    inputs.b.value = preset.b;
    inputs.c.value = preset.c;
    inputs.d.value = preset.d;
    updateAll();
  });
});

clearBtn.addEventListener('click', () => {
  clearLoadedBoxes();
  Object.values(inputs).forEach((input) => {
    input.value = '';
  });
  updateAll();
});

// File upload (single or multiple)
uploadBoxBtn.addEventListener('click', () => {
  geoJsonFileInput.value = '';
  geoJsonFileInput.click();
});

geoJsonFileInput.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;

  const sources = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      text: await file.text(),
    }))
  );

  processGeoJsonSources(sources);
});

// Copy-paste panel
togglePasteBtn.addEventListener('click', () => {
  pastePanel.classList.toggle('hidden');
  if (!pastePanel.classList.contains('hidden')) {
    pasteGeoJsonInput.focus();
  }
});

closePasteBtn.addEventListener('click', () => {
  pastePanel.classList.add('hidden');
});

clearPasteBtn.addEventListener('click', () => {
  pasteGeoJsonInput.value = '';
  pasteGeoJsonInput.focus();
});

loadPastedBtn.addEventListener('click', () => {
  const text = pasteGeoJsonInput.value.trim();
  if (!text) {
    alert('Please paste GeoJSON into the text area first.');
    return;
  }
  processGeoJsonSources([{ name: 'Pasted GeoJSON', text }]);
});

// Active polygon selector (when multiple polygons are loaded)
activeFeatureSelect.addEventListener('change', (e) => {
  state.activeBoxIndex = Number(e.target.value);
  applyActiveBoxToInputs();
  updateUploadStatusUI(1);
});

showNexusBtn.addEventListener('click', () => {
  renderNexusMap();
  nexusMapPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

['gc1', 'gc2'].forEach((key) => {
  colorControls[key].input.addEventListener('input', (e) => {
    state.colors[key] = e.target.value.toLowerCase();
    syncColorUI(key);
  });
});

copyGeoJson1Btn.addEventListener('click', () => {
  const a = parseCoord(inputs.a.value);
  const b = parseCoord(inputs.b.value);
  if (a.status !== 'valid' || b.status !== 'valid' || !isUniqueGreatCircle(a, b)) return;

  const feature = buildGreatCircleFeature(
    'Great Circle 1',
    a,
    b,
    state.colors.gc1,
    state.precision
  );
  copyTextWithFeedback(JSON.stringify(feature, null, 2), copyGeoJson1Btn, 'Copied GC1 GeoJSON!');
});

copyGeoJson2Btn.addEventListener('click', () => {
  const c = parseCoord(inputs.c.value);
  const d = parseCoord(inputs.d.value);
  if (c.status !== 'valid' || d.status !== 'valid' || !isUniqueGreatCircle(c, d)) return;

  const feature = buildGreatCircleFeature(
    'Great Circle 2',
    c,
    d,
    state.colors.gc2,
    state.precision
  );
  copyTextWithFeedback(JSON.stringify(feature, null, 2), copyGeoJson2Btn, 'Copied GC2 GeoJSON!');
});

copyBothGeoJsonBtn.addEventListener('click', () => {
  const parsed = {
    a: parseCoord(inputs.a.value),
    b: parseCoord(inputs.b.value),
    c: parseCoord(inputs.c.value),
    d: parseCoord(inputs.d.value),
  };

  if (!Object.values(parsed).every((p) => p.status === 'valid')) return;
  const calc = calculateIntersections(parsed.a, parsed.b, parsed.c, parsed.d);
  if (calc.status !== 'valid') return;

  const collection = {
    type: 'FeatureCollection',
    features: [
      buildGreatCircleFeature('Great Circle 1', parsed.a, parsed.b, state.colors.gc1, state.precision),
      buildGreatCircleFeature('Great Circle 2', parsed.c, parsed.d, state.colors.gc2, state.precision),
      buildIntersectionPointFeature('Intersection 1', calc.points[0], state.precision),
      buildIntersectionPointFeature('Intersection 2', calc.points[1], state.precision),
    ],
  };

  copyTextWithFeedback(
    JSON.stringify(collection, null, 2),
    copyBothGeoJsonBtn,
    'Copied FeatureCollection!'
  );
});


async function captureMapCanvas() {
  const mapEl = document.getElementById('nexusMap');
  return html2canvas(mapEl, {
    useCORS: true,
    allowTaint: false,
    backgroundColor: '#0b1220',
    scale: 2, // 2x resolution for crisp figures
    // Hide zoom & layer controls, keep the bottom-right attribution footer
    ignoreElements: (el) => el.classList && el.classList.contains('leaflet-top'),
  });
}

copyMapBtn.addEventListener('click', async () => {
  const originalText = copyMapBtn.textContent;
  copyMapBtn.disabled = true;
  copyMapBtn.textContent = 'Capturing...';

  try {
    const canvas = await captureMapCanvas();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    copyMapBtn.textContent = 'Copied PNG!';
  } catch (err) {
    alert(`Could not copy image to clipboard: ${err.message}\nTry "Save Map PNG" instead.`);
    copyMapBtn.textContent = originalText;
  } finally {
    copyMapBtn.disabled = false;
    setTimeout(() => {
      copyMapBtn.textContent = originalText;
    }, 1600);
  }
});

saveMapBtn.addEventListener('click', async () => {
  const originalText = saveMapBtn.textContent;
  saveMapBtn.disabled = true;
  saveMapBtn.textContent = 'Saving...';

  try {
    const canvas = await captureMapCanvas();
    const link = document.createElement('a');
    link.download = `nexus-map-${new Date().toISOString().slice(0, 10)}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    saveMapBtn.textContent = 'Saved!';
  } catch (err) {
    alert(`Could not save map image: ${err.message}`);
    saveMapBtn.textContent = originalText;
  } finally {
    saveMapBtn.disabled = false;
    setTimeout(() => {
      saveMapBtn.textContent = originalText;
    }, 1600);
  }
});


// --- Init ---
syncColorUI('gc1');
syncColorUI('gc2');
updateAll();
