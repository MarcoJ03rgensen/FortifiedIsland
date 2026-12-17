/**
 * BORNHOLM GRAVES EXPLORER - APPLICATION CORE
 * Features:
 * - MapLibre satellite map of Bornholm
 * - Hierarchical period filter (main periods vs. specific sub-phases)
 * - Live reload when bornholm_graves_master.csv changes
 * - Site detail drawer
 * - Data export (CSV, JSON, GeoJSON, Shapefile)
 */

// Global State
const state = {
  allSites: [],
  filteredSites: [],
  selectedSite: null,
  activeEra: 'ALL', // ALL, one era, or a joined subset; kept for export labels
  selectedEras: new Set(['PRKZ', 'ARKZ', 'JRKZ', 'AEGJ', 'YGJ']),
  selectedSubPhases: new Set(),
  selectedYgjPhases: new Set(),
  selectedGraveTypes: new Set(), // empty = show all sites; selected types filter inclusively
  graveTypeMode: 'any', // 'any' (OR) or 'all' (AND)
  weaponsOnly: false,
  monumentsOnly: false,
  selectedParish: 'ALL',
  searchQuery: '',
  tableQuery: '',
  siteSort: 'graves', // 'graves' (most matching graves first) or 'name' (Danish A–Å)
  activeMapLayer: 'satellite', // 'satellite', 'hillshade', 'map-hd'
  showLabels: true,
  showBlackSoil: true,
  lastModifiedHeader: null,
  pollTimer: null,
  desktopApps: {
    geolibre: { installed: false, name: 'GeoLibre Desktop' },
    rustgis: { installed: false, name: 'RustGIS Desktop' }
  }
};

// Parish Code mapping for Bornholm
const PARISH_NAMES = {
  '060101': 'Allinge-Sandvig',
  '060102': 'Hasle',
  '060103': 'Rutsker',
  '060104': 'Klemensker',
  '060105': 'Olsker',
  '060106': 'Nyker',
  '060107': 'Rø',
  '060201': 'Bodilsker',
  '060202': 'Nexø',
  '060203': 'Bodilsker / Povlsker',
  '060204': 'Poulsker (Povlsker)',
  '060205': 'Vestermarie / Åker',
  '060206': 'Pedersker',
  '060301': 'Knudsker',
  '060302': 'Rønne Landdistrikt',
  '060303': 'Nylarsker',
  '060304': 'Vestermarie Syd',
  '060305': 'Aaker (Åker)',
  '060402': 'Ibsker (Gudhjem)',
  '060403': 'Svaneke',
  '060404': 'Svaneke By',
  '060405': 'Østerlarsker',
  '060406': 'Østermarie'
};

// Safe HTML sanitizer
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Sub-phase definitions
const SUB_PHASE_KEYS = [
  { key: 'B2/C1a', dates: 'c. 160–175 CE' },
  { key: 'C1a', dates: '175–215 CE' },
  { key: 'C1b', dates: '215–255 CE' },
  { key: 'C1a/b', dates: 'c. 200–225 CE' },
  { key: 'C1b/C2a', dates: 'c. 245–265 CE' },
  { key: 'C1', dates: '175–255 CE' },
  { key: 'C1-C2', dates: '175–310/320 CE' },
  { key: 'C2a', dates: '255–275 CE' },
  { key: 'C2b', dates: '275–310/320 CE' },
  { key: 'C2', dates: '255–310/320 CE' },
  { key: 'C2/C3', dates: 'c. 300–325/335 CE' },
  { key: 'C3', dates: '310/320–350/375 CE' }
];

const YGJ_PHASES = [
  {
    key: 'Phase 1 A-B',
    label: 'Phase 1 A–B',
    dates: '530/540–600 CE',
    columns: [
      'Graves_urn_late_germanic_iron_age Phase 1 A-B',
      'Graves_inhumation_late_germanic_iron_age Phase 1 A-B',
      'Graves_cremation_late_germanic_iron_age Phase 1 A-B'
    ]
  },
  {
    key: 'Phase 1 C-D',
    label: 'Phase 1 C–D',
    dates: '600–680/700 CE',
    columns: [
      'Graves_urn_late_germanic_iron_age Phase 1 C-D',
      'Graves_inhumation_late_germanic_iron_age Phase 1 C-D',
      'Graves_cremation_late_germanic_iron_age Phase 1 C-D'
    ]
  },
  {
    key: 'Phase 2 A-C',
    label: 'Phase 2 A–C',
    dates: '680/700–775/800 CE',
    columns: [
      'Graves_urn_late_germanic_iron_age Phase 2 A-C',
      'Graves_inhumation_late_germanic_iron_age Phase 2 A-C',
      'Graves_cremation_late_germanic_iron_age Phase 2 A-C'
    ]
  },
  {
    key: 'Viking Age',
    label: 'Viking Age',
    dates: '775/800–1050/1066 CE',
    columns: [
      'Graves_urn_viking_age',
      'Graves_inhumation_viking_age',
      'Graves_cremation_viking_age'
    ]
  }
];

let map;
let hoverPopup;

// ==========================================================================
// PHONE & TOUCH DETECTION + LITE RASTER ROUTING
// ==========================================================================
const FortisMobile = (() => {
  let cachedMaxTex = null;
  const LITE_RASTERS = {
    'hillshade.webp': 'hillshade-mobile.webp',
    'hillshade-viridis.webp': 'hillshade-viridis-mobile.webp',
    'map-hd-kopi.jpg': 'map-hd-mobile.jpg'
  };

  function isPhone() {
    return window.matchMedia('(max-width: 900px)').matches;
  }

  function isTouch() {
    return window.matchMedia('(pointer: coarse)').matches || ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  }

  function maxTextureSize() {
    if (cachedMaxTex !== null) return cachedMaxTex;
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
      cachedMaxTex = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 4096;
      const lose = gl && gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch (e) {
      cachedMaxTex = 4096;
    }
    return cachedMaxTex;
  }

  function useLiteRasters() {
    return isPhone() || maxTextureSize() < 8192;
  }

  function rasterUrl(name) {
    if (useLiteRasters() && LITE_RASTERS[name]) {
      return LITE_RASTERS[name];
    }
    return name;
  }

  function syncRootClasses() {
    const root = document.documentElement;
    root.classList.toggle('is-phone', isPhone());
    root.classList.toggle('is-touch', isTouch());
  }

  return { isPhone, isTouch, maxTextureSize, useLiteRasters, rasterUrl, syncRootClasses };
})();
window.FortisMobile = FortisMobile;

const RASTER_OVERLAYS = {
  hillshade: {
    sourceId: 'hillshade-source',
    layerId: 'hillshade-layer',
    file: 'hillshade.webp',
    coordinates: [
      [14.641174, 55.361384],
      [15.220291, 55.361384],
      [15.220291, 54.970052],
      [14.641174, 54.970052]
    ]
  },
  viridis: {
    sourceId: 'viridis-source',
    layerId: 'viridis-layer',
    file: 'hillshade-viridis.webp',
    coordinates: [
      [14.641174, 55.361384],
      [15.220291, 55.361384],
      [15.220291, 54.970052],
      [14.641174, 54.970052]
    ]
  },
  'map-hd': {
    sourceId: 'map-hd-source',
    layerId: 'map-hd-layer',
    file: 'map-hd-kopi.jpg',
    coordinates: [
      [14.6225, 55.3510],
      [15.2140, 55.3510],
      [15.2190, 54.9515],
      [14.6275, 54.9515]
    ]
  }
};

function ensureRasterLayer(layerKey) {
  const spec = RASTER_OVERLAYS[layerKey];
  if (!spec || !map || !map.isStyleLoaded()) return;
  if (!map.getSource(spec.sourceId)) {
    map.addSource(spec.sourceId, {
      type: 'image',
      url: FortisMobile.rasterUrl(spec.file),
      coordinates: spec.coordinates
    });
  }
  if (!map.getLayer(spec.layerId)) {
    const beforeId = map.getLayer('esri-labels-layer') ? 'esri-labels-layer' : undefined;
    map.addLayer({
      id: spec.layerId,
      type: 'raster',
      source: spec.sourceId,
      paint: { 'raster-opacity': 1.0, 'raster-fade-duration': 0 },
      layout: { visibility: 'none' }
    }, beforeId);
  }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  FortisMobile.syncRootClasses();
  if (FortisMobile.isPhone()) {
    const legend = document.querySelector('.map-floating-legend');
    if (legend) legend.classList.add('collapsed');
  }
  initMap();
  initSubPhaseChips();
  initYgjPhaseChips();
  initEventListeners();
  initMobileControls();
  loadMasterData();
  detectDesktopApps();
  startLiveSyncWatcher();
  fitPeriodNames();
});

// ==========================================================================
// MAP INITIALIZATION (MAPLIBRE GL + ESRI SATELLITE)
// ==========================================================================
function initMap() {
  hoverPopup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    offset: 12
  });

  // Heavy raster overlays (hillshade, viridis, 1805 map) are lazy-loaded on demand
  // via ensureRasterLayer() to keep initial load and mobile GPU memory minimal.
  const mapStyle = {
    version: 8,
    sources: {
      'esri-satellite': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
        ],
        tileSize: 256,
        attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics'
      },
      'esri-labels': {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'
        ],
        tileSize: 256
      }
    },
    layers: [
      {
        id: 'esri-satellite-layer',
        type: 'raster',
        source: 'esri-satellite',
        paint: { 'raster-opacity': 1.0 }
      },
      {
        id: 'esri-labels-layer',
        type: 'raster',
        source: 'esri-labels',
        paint: { 'raster-opacity': 0.85 },
        layout: { visibility: 'visible' }
      }
    ]
  };

  const phone = FortisMobile.isPhone();
  // Default: Local Bornholm true north planar cartographic view
  map = new maplibregl.Map({
    container: 'map',
    style: mapStyle,
    center: phone ? [14.92, 55.14] : [14.92, 55.13],
    zoom: phone ? 9.3 : 10.4,
    pitch: 0,
    bearing: 0,
    maxZoom: 18,
    minZoom: 6,
    touchPitch: false,
    attributionControl: false
  });

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: !phone }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

  map.on('load', () => {
    addMapDataLayers();
    if (state.activeMapLayer !== 'satellite') {
      ensureRasterLayer(state.activeMapLayer);
      const spec = RASTER_OVERLAYS[state.activeMapLayer];
      if (spec && map.getLayer(spec.layerId)) {
        map.setLayoutProperty(spec.layerId, 'visibility', 'visible');
      }
    }
    updateMapData();
    map.resize();
  });

  window.addEventListener('resize', () => {
    const wasPhone = document.documentElement.classList.contains('is-phone');
    FortisMobile.syncRootClasses();
    if (wasPhone && !FortisMobile.isPhone()) {
      closeAllMobileSheets();
    }
    if (map) map.resize();
    fitPeriodNames();
  });

  map.on('zoom', () => {
    const zb = document.getElementById('zoomLevelBadge');
    if (zb) zb.textContent = `Zoom ${map.getZoom().toFixed(1)}`;
  });
}

function addMapDataLayers() {
  // Empty GeoJSON Source
  map.addSource('bornholm-sites', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: false
  });


  // Glowing Outer Ping Rings
  map.addLayer({
    id: 'sites-glow',
    type: 'circle',
    source: 'bornholm-sites',
    paint: {
      'circle-radius': [
        'interpolate', ['linear'], ['get', 'totalGraves'],
        0, 10,
        10, 14,
        50, 20,
        200, 28,
        1500, 36
      ],
      'circle-color': [
        'case',
        ['==', ['get', 'hasWeapons'], true], 'rgba(56, 189, 248, 0.3)',
        ['==', ['get', 'hasMonuments'], true], 'rgba(52, 211, 153, 0.25)',
        'rgba(251, 191, 36, 0.25)'
      ],
      'circle-blur': 0.8
    }
  });

  // Solid Inner Point Marker Circles
  map.addLayer({
    id: 'sites-points',
    type: 'circle',
    source: 'bornholm-sites',
    paint: {
      'circle-radius': [
        'interpolate', ['linear'], ['get', 'totalGraves'],
        0, 6,
        10, 8,
        50, 12,
        200, 17,
        1500, 23
      ],
      'circle-color': [
        'case',
        ['==', ['get', 'hasWeapons'], true], '#38bdf8',
        ['==', ['get', 'hasMonuments'], true], '#34d399',
        '#fbbf24'
      ],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff'
    }
  });

  // Site Marker Click & Hover Events
  function selectSiteFeature(feature) {
    if (!feature || !feature.properties) return;
    const siteId = feature.properties.systemnr || feature.properties.stednavn;
    const site = state.allSites.find(s => s.systemnr === siteId || s.stednavn === siteId);
    if (site) {
      openSiteDossier(site);
      flyToSite(site);
    }
  }

  if (FortisMobile.isTouch()) {
    // Generous finger tap target (16px radius) on touchscreens so small markers are easy to tap
    map.on('click', (e) => {
      const pad = 16;
      const bbox = [
        [e.point.x - pad, e.point.y - pad],
        [e.point.x + pad, e.point.y + pad]
      ];
      const activeLayers = [];
      if (map.getLayer('black-soil-stars') && state.showBlackSoil) activeLayers.push('black-soil-stars');
      if (map.getLayer('sites-points')) activeLayers.push('sites-points');
      const hits = map.queryRenderedFeatures(bbox, { layers: activeLayers });
      if (!hits.length) return;

      // Pick the hit closest to the finger tap
      let best = hits[0];
      let bestDist = Infinity;
      hits.forEach(f => {
        if (!f.geometry || !f.geometry.coordinates) return;
        const p = map.project(f.geometry.coordinates);
        const d = Math.hypot(p.x - e.point.x, p.y - e.point.y);
        if (d < bestDist) {
          bestDist = d;
          best = f;
        }
      });

      if (best.layer.id === 'black-soil-stars') {
        showBlackSoilPopup(best);
      } else {
        selectSiteFeature(best);
      }
    });
  } else {
    map.on('click', 'sites-points', (e) => {
      if (!e.features || !e.features.length) return;
      selectSiteFeature(e.features[0]);
    });

    map.on('mouseenter', 'sites-points', (e) => {
      map.getCanvas().style.cursor = 'pointer';
      if (!e.features || !e.features.length) return;
      const p = e.features[0].properties;
      const coords = e.features[0].geometry.coordinates.slice();

      const gravesText = p.totalGraves > 0
        ? (p.isGraveFiltered && p.siteTotalGraves > p.totalGraves
          ? `${p.totalGraves} matching (${p.siteTotalGraves} total)`
          : `${p.totalGraves} graves`)
        : 'Number of graves unknown';
      const weaponBadge = p.hasWeapons ? '<span style="color:#38bdf8;"><i class="fa-solid fa-shield"></i> Weapon graves</span>' : '';
      const monumentBadge = p.hasMonuments ? '<span style="color:#34d399;"><i class="fa-solid fa-monument"></i> Monument</span>' : '';

      const html = `
        <div class="popup-site-title">${p.stednavn}</div>
        <div class="popup-site-graves">${gravesText} &bull; ${p.parishName || ''}</div>
        <div class="popup-badges">
          ${weaponBadge} ${monumentBadge}
        </div>
      `;

      hoverPopup.setLngLat(coords).setHTML(html).addTo(map);
    });

    map.on('mouseleave', 'sites-points', () => {
      map.getCanvas().style.cursor = '';
      hoverPopup.remove();
    });
  }

  addBlackSoilLayer();
}

function blackSoilStarImage() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = 32;
  const cy = 33;
  const outer = 26;
  const inner = 11;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + i * Math.PI / 5;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = '#e11d48';
  ctx.strokeStyle = '#3f0714';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.fill();
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

function blackSoilDate(props) {
  const fromYear = String(props.from || '').trim();
  const toYear = String(props.to || '').trim();
  if (!fromYear && !toYear) return 'Date not recorded';
  return `${fromYear || '?'} – ${toYear || '?'}`;
}

let blackSoilPopup = null;

function showBlackSoilPopup(feature) {
  if (!feature || !map) return;
  if (!blackSoilPopup) {
    blackSoilPopup = new maplibregl.Popup({ closeButton: true, offset: 16 });
  }
  const props = feature.properties || {};
  const kind = props.siteType ? `<div>${props.siteType}</div>` : '';
  const link = props.url
    ? `<div style="margin-top:6px;"><a href="${props.url}" target="_blank" rel="noopener noreferrer">Fund og Fortidsminder</a></div>`
    : '';
  blackSoilPopup.setLngLat(feature.geometry.coordinates.slice())
    .setHTML(`
      <div class="popup-site-title">${props.name || 'Black soil site'}</div>
      <div class="popup-site-graves">${props.period || 'Black soil site'} · ${blackSoilDate(props)}</div>
      ${kind}
      ${link}
    `)
    .addTo(map);
}

function addBlackSoilLayer() {
  if (!map || map.getSource('black-soil')) return;
  if (!map.hasImage('black-soil-star')) {
    map.addImage('black-soil-star', blackSoilStarImage(), { pixelRatio: 2 });
  }
  map.addSource('black-soil', {
    type: 'geojson',
    data: 'black-soil-sites.geojson'
  });
  map.addLayer({
    id: 'black-soil-stars',
    type: 'symbol',
    source: 'black-soil',
    layout: {
      'icon-image': 'black-soil-star',
      'icon-size': FortisMobile.isTouch() ? 1.4 : 1.25,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      visibility: state.showBlackSoil ? 'visible' : 'none'
    }
  });

  if (!FortisMobile.isTouch()) {
    map.on('click', 'black-soil-stars', (e) => {
      const feature = e.features && e.features[0];
      if (feature) showBlackSoilPopup(feature);
    });
    map.on('mouseenter', 'black-soil-stars', () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'black-soil-stars', () => {
      map.getCanvas().style.cursor = '';
    });
  }
  syncBlackSoilLegend();
}

function setBlackSoilVisible(on) {
  state.showBlackSoil = on;
  const button = document.getElementById('btnToggleBlackSoil');
  if (button) button.classList.toggle('active', on);
  const mobileBtn = document.getElementById('mobileToggleBlackSoil');
  if (mobileBtn) mobileBtn.classList.toggle('active', on);
  if (map && map.getLayer('black-soil-stars')) {
    map.setLayoutProperty('black-soil-stars', 'visibility', on ? 'visible' : 'none');
  }
  syncBlackSoilLegend();
}

function syncBlackSoilLegend() {
  const item = document.getElementById('legendBlackSoil');
  if (item) item.classList.toggle('is-off', !state.showBlackSoil);
}

function updateMapData() {
  if (!map || !map.getSource('bornholm-sites')) return;

  const features = [];
  state.filteredSites.forEach(site => {
    const lat = parseFloat(site.wgs84_latitude);
    const lon = parseFloat(site.wgs84_longitude);
    if (!isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0) {
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [lon, lat]
        },
        properties: {
          systemnr: site.systemnr,
          stednavn: site.stednavn,
          alt_stednavm: site.alt_stednavm,
          stednr: site.stednr,
          loknr: site.loknr,
          parishName: getParishName(site.stednr),
          totalGraves: getDisplayGraveCount(site),
          siteTotalGraves: parseInt(site.Total_graves) || 0,
          isGraveFiltered: state.selectedGraveTypes.size > 0,
          hasWeapons: site.Weapons_yes_or_no === 'Yes',
          hasMonuments: site.Monuments_yes_or_no === 'Yes'
        }
      });
    }
  });

  map.getSource('bornholm-sites').setData({
    type: 'FeatureCollection',
    features: features
  });
}

function flyToSite(site) {
  const lat = parseFloat(site.wgs84_latitude);
  const lon = parseFloat(site.wgs84_longitude);
  if (!isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0) {
    const phone = FortisMobile.isPhone();
    const opts = {
      center: [lon, lat],
      zoom: Math.max(map.getZoom(), phone ? 12.6 : 13.5),
      pitch: 0,
      bearing: 0,
      duration: phone ? 850 : 1500
    };
    if (phone) {
      opts.padding = {
        top: 64,
        bottom: Math.round(window.innerHeight * 0.45),
        left: 20,
        right: 20
      };
    }
    map.flyTo(opts);
  } else {
    showNotification(`${site.stednavn} has no recorded coordinates.`);
  }
}

// ==========================================================================
// DATA LOADING & LIVE SYNCHRONIZATION
// ==========================================================================
async function loadMasterData() {
  const statusPill = document.getElementById('syncStatusPill');
  const syncText = document.getElementById('syncText');
  if (syncText) syncText.textContent = 'Loading…';

  try {
    // Add cache-busting timestamp to guarantee freshness from disk
    const url = `bornholm_graves_master.geojson?t=${Date.now()}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch master GeoJSON: ${response.statusText}`);
    }

    // Save etag/last-modified for live sync checking
    state.lastModifiedHeader = response.headers.get('Last-Modified') || response.headers.get('ETag');

    const geoData = await response.json();
    const features = Array.isArray(geoData.features) ? geoData.features : [];
    const records = features.map(f => {
      const props = { ...(f.properties || {}) };
      if (f.geometry && f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates)) {
        const [lon, lat] = f.geometry.coordinates;
        if (lon !== undefined && lon !== null && (!props.wgs84_longitude || props.wgs84_longitude === 'N/A')) {
          props.wgs84_longitude = String(lon);
        }
        if (lat !== undefined && lat !== null && (!props.wgs84_latitude || props.wgs84_latitude === 'N/A')) {
          props.wgs84_latitude = String(lat);
        }
      }
      return props;
    });

    processParsedData(records);
    if (syncText) syncText.textContent = `Live · ${records.length} sites`;
  } catch (error) {
    console.warn('Network fetch error for GeoJSON, attempting fallback to local json/csv:', error);
    try {
      const jRes = await fetch(`bornholm_graves_master.json?t=${Date.now()}`);
      const jData = await jRes.json();
      processParsedData(jData);
      if (syncText) syncText.textContent = `Live · ${jData.length} sites`;
    } catch (e) {
      if (syncText) syncText.textContent = 'Offline';
    }
  }
}

function positiveCount(val) {
  if (val === undefined || val === null) return 0;
  const text = String(val).trim();
  if (!text || text.toUpperCase() === 'N/A') return 0;
  const n = parseInt(text, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Period columns repeat the same graves in a phase column and in the period total.
// Use the phase columns when they exist, otherwise the period total.
function periodRiteCount(record, rite) {
  const prefix = `Graves_${rite}_`;
  let lateRomanPhases = 0;
  let lateRomanTotal = 0;
  let lateGermPhases = 0;
  let lateGermTotal = 0;
  let other = 0;
  Object.keys(record).forEach(key => {
    if (!key.startsWith(prefix)) return;
    const n = positiveCount(record[key]);
    if (!n) return;
    const tail = key.slice(prefix.length);
    if (tail === 'late_roman_iron_age') lateRomanTotal += n;
    else if (tail.startsWith('late_roman_iron_age')) lateRomanPhases += n;
    else if (tail === 'late_germanic_iron_age') lateGermTotal += n;
    else if (tail.startsWith('late_germanic_iron_age')) lateGermPhases += n;
    else other += n;
  });
  return (lateRomanPhases || lateRomanTotal) + (lateGermPhases || lateGermTotal) + other;
}

function riteCount(record, field, rite) {
  const summary = positiveCount(record[field]);
  if (summary > 0 || !rite) return summary;
  return periodRiteCount(record, rite);
}

function processParsedData(data) {
  state.allSites = data.map(r => ({
    ...r,
    Total_graves: parseInt(r.Total_graves) || parseInt(r.Total_graves_min) || 0,
    Total_graves_min: parseInt(r.Total_graves_min) || parseInt(r.Total_graves) || 0,
    alt_stednavm: r.alt_stednavm || r.alt_stednavn || '',
    alt_stednavn: r.alt_stednavn || r.alt_stednavm || '',
    Notes: r.Notes || r.notes || '',
    notes: r.notes || r.Notes || '',
    source: r.source || r['Source(s)'] || '',
    'Source(s)': r['Source(s)'] || r.source || '',
    excavation_state: r.excavation_state || r.status || '',
    status: r.status || r.excavation_state || '',
    Analytical_potential: r.Analytical_potential || '',
    urn_count: riteCount(r, 'Graves per type: Urn', 'urn'),
    crem_count: riteCount(r, 'Graves per type: Cremation grave', 'cremation'),
    inh_count: riteCount(r, 'Graves per type: Inhumation', 'inhumation'),
    boat_count: riteCount(r, 'Graves per type: Boat grave'),
    chamber_count: riteCount(r, 'Graves per type: Chamber grave'),
    cist_count: riteCount(r, 'Graves per type: Stone cist'),
    unspecified_count: riteCount(r, 'Graves per type: Not specified'),
    has_period_rite_data: (
      periodRiteCount(r, 'urn') > 0 ||
      periodRiteCount(r, 'cremation') > 0 ||
      periodRiteCount(r, 'inhumation') > 0
    )
  }));

  populateParishDropdown();
  applyFilters();
}

function startLiveSyncWatcher() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  const host = location.hostname;
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\.|\.local$/.test(host);
  // Skip background HEAD polling on public static hosts to save mobile battery & cellular data
  if (!isLocalHost) return;

  const intervalMs = FortisMobile.isPhone() ? 10000 : 3500;
  state.pollTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(`bornholm_graves_master.geojson?check=${Date.now()}`, { method: 'HEAD' });
      const curHeader = res.headers.get('Last-Modified') || res.headers.get('ETag');
      if (curHeader && state.lastModifiedHeader && curHeader !== state.lastModifiedHeader) {
        console.log('Detected change in bornholm_graves_master.geojson on disk! Live reloading...');
        state.lastModifiedHeader = curHeader;
        loadMasterData();
        showNotification('Data updated from GeoJSON');
      }
    } catch (e) {
      // Ignore network polling blips
    }
  }, intervalMs);
}

// ==========================================================================
// SMART FILTER ENGINE (HIERARCHICAL PERIODS & MULTI-FACETS)
// ==========================================================================
const GRAVE_TYPE_SPECS = [
  { key: 'Cremation', rite: 'cremation', field: 'crem_count', btnId: 'typeCrem', sitesId: 'sitesTypeCrem', gravesId: 'countTypeCrem' },
  { key: 'Inhumation', rite: 'inhumation', field: 'inh_count', btnId: 'typeInh', sitesId: 'sitesTypeInh', gravesId: 'countTypeInh' },
  { key: 'Urn', rite: 'urn', field: 'urn_count', btnId: 'typeUrn', sitesId: 'sitesTypeUrn', gravesId: 'countTypeUrn' },
  { key: 'Cist', rite: null, field: 'cist_count', btnId: 'typeCist', sitesId: 'sitesTypeCist', gravesId: 'countTypeCist' },
  { key: 'Boat', rite: null, field: 'boat_count', btnId: 'typeBoat', sitesId: 'sitesTypeBoat', gravesId: 'countTypeBoat' }
];

const GRAVE_TYPE_BY_KEY = Object.fromEntries(GRAVE_TYPE_SPECS.map(s => [s.key, s]));

function isPeriodFilterActive() {
  return state.selectedSubPhases.size > 0 || state.selectedYgjPhases.size > 0 || state.selectedEras.size < 5;
}

function siteRiteCountInActivePeriods(site, rite) {
  let total = 0;

  if (state.selectedSubPhases.size > 0 || state.selectedYgjPhases.size > 0) {
    state.selectedSubPhases.forEach(phase => {
      total += positiveCount(site[`Graves_${rite}_late_roman_iron_age ${phase}`]);
    });
    state.selectedYgjPhases.forEach(phase => {
      if (phase === 'Viking Age') {
        total += positiveCount(site[`Graves_${rite}_viking_age`]);
      } else {
        total += positiveCount(site[`Graves_${rite}_late_germanic_iron_age ${phase}`]);
      }
    });
    return total;
  }

  if (state.selectedEras.has('PRKZ')) {
    total += positiveCount(site[`Graves_${rite}_pre-roman_iron_age`]);
  }
  if (state.selectedEras.has('ARKZ')) {
    total += positiveCount(site[`Graves_${rite}_early_roman_iron_age`]);
  }
  if (state.selectedEras.has('JRKZ')) {
    let lrPhases = 0;
    SUB_PHASE_KEYS.forEach(({ key }) => {
      lrPhases += positiveCount(site[`Graves_${rite}_late_roman_iron_age ${key}`]);
    });
    const lrTotal = positiveCount(site[`Graves_${rite}_late_roman_iron_age`]);
    total += (lrPhases || lrTotal);
  }
  if (state.selectedEras.has('AEGJ')) {
    total += positiveCount(site[`Graves_${rite}_early_germanic_iron_age`]);
  }
  if (state.selectedEras.has('YGJ')) {
    let lgPhases = 0;
    ['Phase 1 A-B', 'Phase 1 C-D', 'Phase 2 A-C'].forEach(p => {
      lgPhases += positiveCount(site[`Graves_${rite}_late_germanic_iron_age ${p}`]);
    });
    const lgTotal = positiveCount(site[`Graves_${rite}_late_germanic_iron_age`]);
    const vaTotal = positiveCount(site[`Graves_${rite}_viking_age`]);
    total += (lgPhases || lgTotal) + vaTotal;
  }
  return total;
}

function getSiteGraveCountForType(site, typeKey) {
  const spec = GRAVE_TYPE_BY_KEY[typeKey];
  if (!spec) return 0;
  // When filtering by a specific period/sub-phase, use period-scoped rite counts for
  // Urn / Cremation / Inhumation on sites that have period-level breakdown data.
  if (spec.rite && isPeriodFilterActive() && site.has_period_rite_data) {
    return siteRiteCountInActivePeriods(site, spec.rite);
  }
  return site[spec.field] || 0;
}

function getDisplayGraveCount(site) {
  if (state.selectedGraveTypes.size > 0) {
    let sum = 0;
    state.selectedGraveTypes.forEach(key => {
      sum += getSiteGraveCountForType(site, key);
    });
    return sum;
  }
  return parseInt(site.Total_graves) || 0;
}

function compareSites(a, b) {
  if (state.siteSort === 'name') {
    return (a.stednavn || '').localeCompare(b.stednavn || '', 'da', { numeric: true, sensitivity: 'base' });
  }
  const diff = getDisplayGraveCount(b) - getDisplayGraveCount(a);
  if (diff !== 0) return diff;
  const totalDiff = (parseInt(b.Total_graves) || 0) - (parseInt(a.Total_graves) || 0);
  if (totalDiff !== 0) return totalDiff;
  return (a.stednavn || '').localeCompare(b.stednavn || '', 'da', { numeric: true, sensitivity: 'base' });
}

function siteMatchesNonGraveFilters(site, q) {
  // 1. Text Search across key fields
  if (q) {
    const matchName = site.stednavn && site.stednavn.toLowerCase().includes(q);
    const matchAlt = site.alt_stednavm && site.alt_stednavm.toLowerCase().includes(q);
    const matchNotes = site.Notes && site.Notes.toLowerCase().includes(q);
    const matchWep = site.Weapons_notes && site.Weapons_notes.toLowerCase().includes(q);
    const matchMon = site.Monuments_notes && site.Monuments_notes.toLowerCase().includes(q);
    const matchMuseum = site.NM_and_BMR && site.NM_and_BMR.toLowerCase().includes(q);
    const matchParish = getParishName(site.stednr).toLowerCase().includes(q);
    const matchSys = site.systemnr && site.systemnr.toString().includes(q);

    if (!matchName && !matchAlt && !matchNotes && !matchWep && !matchMon && !matchMuseum && !matchParish && !matchSys) {
      return false;
    }
  }

  // 2. Parish Filter
  if (state.selectedParish !== 'ALL') {
    const normSiteParish = normalizeStednr(site.stednr);
    if (normSiteParish !== state.selectedParish) {
      return false;
    }
  }

  // 3. Special Context Toggles
  if (state.weaponsOnly && site.Weapons_yes_or_no !== 'Yes') {
    return false;
  }
  if (state.monumentsOnly && site.Monuments_yes_or_no !== 'Yes') {
    return false;
  }

  // 4. Smart Chronological Periods (Dateringer)
  // A chosen sub-phase replaces the main period filter. Phases from either menu match together.
  if (state.selectedSubPhases.size > 0 || state.selectedYgjPhases.size > 0) {
    const matchesRoman = [...state.selectedSubPhases].some(phase => siteHasSubPhase(site, phase));
    const matchesYgj = [...state.selectedYgjPhases].some(phase => siteHasYgjPhase(site, phase));
    if (!matchesRoman && !matchesYgj) return false;
  } else if (state.selectedEras.size < 5) {
    const matchesEra = [...state.selectedEras].some(era => siteMatchesEra(site, era));
    if (!matchesEra) return false;
  }

  return true;
}

function applyFilters() {
  const q = state.searchQuery.toLowerCase().trim();

  state.filteredSites = state.allSites.filter(site => {
    if (!siteMatchesNonGraveFilters(site, q)) return false;

    // 5. Grave Types Filter (inclusive: empty = all sites; Any = OR; All = AND)
    if (state.selectedGraveTypes.size > 0) {
      const selected = [...state.selectedGraveTypes];
      const matches = state.graveTypeMode === 'all'
        ? selected.every(key => getSiteGraveCountForType(site, key) > 0)
        : selected.some(key => getSiteGraveCountForType(site, key) > 0);
      if (!matches) return false;
    }

    return true;
  });

  state.filteredSites.sort(compareSites);

  updateUI();
  updateMapData();
}

function parseYear(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = parseInt(val.toString().trim());
  return isNaN(n) ? null : n;
}

function siteMatchesEra(site, era) {
  if (era === 'ALL') return true;

  const f = parseYear(site.fra_aar);
  const t = parseYear(site.til_aar);
  const notes = (site.Notes || '') + ' ' + (site.alt_stednavm || '');

  if (era === 'PRKZ') {
    // Pre-Roman Iron Age (~500 BCE – 1 CE)
    const yearMatch = (f !== null && t !== null && Math.max(f, -500) <= Math.min(t, 1));
    const colMatch = (
      hasCount(site['Graves_urn_PRKZ']) ||
      hasCount(site['Graves_inhumation_PRKZ']) ||
      hasCount(site['Graves_cremation_PRKZ']) ||
      hasCount(site['Graves_urn_pre-roman_iron_age']) ||
      hasCount(site['Graves_inhumation_pre-roman_iron_age']) ||
      hasCount(site['Graves_cremation_pre-roman_iron_age'])
    );
    const textMatch = /pre-roman|førromersk|prkz/i.test(notes);
    return yearMatch || colMatch || textMatch;
  }

  if (era === 'ARKZ') {
    // Early Roman Iron Age (~1–160 CE)
    const yearMatch = (f !== null && t !== null && Math.max(f, 1) <= Math.min(t, 160));
    const colMatch = (
      hasCount(site['Graves_urn_ÄRKZ']) ||
      hasCount(site['Graves_inhumation_ÄRKZ']) ||
      hasCount(site['Graves_cremation_ÄRKZ']) ||
      hasCount(site['Graves_urn_early_roman_iron_age']) ||
      hasCount(site['Graves_inhumation_early_roman_iron_age']) ||
      hasCount(site['Graves_cremation_early_roman_iron_age']) ||
      hasCount(site['Graves_urn_late_roman_iron_age B2/C1a']) ||
      hasCount(site['Graves_inhumation_late_roman_iron_age B2/C1a']) ||
      hasCount(site['Graves_cremation_late_roman_iron_age B2/C1a'])
    );
    const textMatch = /early roman|ældre romersk|ärkz|\bb1\b|\bb2\b/i.test(notes);
    return yearMatch || colMatch || textMatch;
  }

  if (era === 'JRKZ') {
    // Late Roman Iron Age (Phases C1, C2, C3, ~160–375/400 CE)
    const yearMatch = (f !== null && t !== null && Math.max(f, 160) <= Math.min(t, 400));
    const jrkzKeys = [
      'Graves_urn_JRKZ', 'Graves_inhumation_JRKZ', 'Graves_cremation_JRKZ',
      'Graves_urn_late_roman_iron_age', 'Graves_inhumation_late_roman_iron_age', 'Graves_cremation_late_roman_iron_age',
      'Graves_urn_late_roman_iron_age C1a', 'Graves_inhumation_late_roman_iron_age C1a', 'Graves_cremation_late_roman_iron_age C1a',
      'Graves_urn_late_roman_iron_age C1b', 'Graves_inhumation_late_roman_iron_age C1b', 'Graves_cremation_late_roman_iron_age C1b',
      'Graves_urn_late_roman_iron_age C1a/b', 'Graves_inhumation_late_roman_iron_age C1a/b', 'Graves_cremation_late_roman_iron_age C1a/b',
      'Graves_urn_late_roman_iron_age C1b/C2a', 'Graves_inhumation_late_roman_iron_age C1b/C2a', 'Graves_cremation_late_roman_iron_age C1b/C2a',
      'Graves_urn_late_roman_iron_age C2a', 'Graves_inhumation_late_roman_iron_age C2a', 'Graves_cremation_late_roman_iron_age C2a',
      'Graves_urn_late_roman_iron_age C2b', 'Graves_inhumation_late_roman_iron_age C2b', 'Graves_cremation_late_roman_iron_age C2b',
      'Graves_urn_late_roman_iron_age C2', 'Graves_inhumation_late_roman_iron_age C2', 'Graves_cremation_late_roman_iron_age C2',
      'Graves_urn_late_roman_iron_age C2/C3', 'Graves_inhumation_late_roman_iron_age C2/C3', 'Graves_cremation_late_roman_iron_age C2/C3',
      'Graves_urn_late_roman_iron_age C3', 'Graves_inhumation_late_roman_iron_age C3', 'Graves_cremation_late_roman_iron_age C3',
      'Graves_urn_late_roman_iron_age C1', 'Graves_inhumation_late_roman_iron_age C1', 'Graves_cremation_late_roman_iron_age C1',
      'Graves_urn_late_roman_iron_age C1-C2', 'Graves_inhumation_late_roman_iron_age C1-C2', 'Graves_cremation_late_roman_iron_age C1-C2'
    ];
    const colMatch = jrkzKeys.some(k => hasCount(site[k]));
    const textMatch = /late roman|yngre romersk|jrkz|\bc1\b|\bc2\b|\bc3\b/i.test(notes);
    return yearMatch || colMatch || textMatch;
  }

  if (era === 'AEGJ') {
    // Early Germanic Iron Age / Migration Period (~375/400–550 CE)
    const yearMatch = (f !== null && t !== null && Math.max(f, 375) <= Math.min(t, 550));
    const colMatch = (
      hasCount(site['Graves_urn_ÆGJ']) ||
      hasCount(site['Graves_inhumation_ÆGJ']) ||
      hasCount(site['Graves_cremation_ÆGJ']) ||
      hasCount(site['Graves_urn_early_germanic_iron_age']) ||
      hasCount(site['Graves_inhumation_early_germanic_iron_age']) ||
      hasCount(site['Graves_cremation_early_germanic_iron_age'])
    );
    const textMatch = /early germanic|ægj|egj|ældre germansk|folkevandringstid|migration period/i.test(notes);
    return yearMatch || colMatch || textMatch;
  }

  if (era === 'YGJ') {
    // Late Germanic & Viking Age (~550–1050 CE)
    const yearMatch = (f !== null && t !== null && Math.max(f, 550) <= Math.min(t, 1066));
    const ygjKeys = [
      'Graves_urn_late_germanic_iron_age', 'Graves_inhumation_late_germanic_iron_age', 'Graves_cremation_late_germanic_iron_age',
      'Graves_urn_late_germanic_iron_age Phase 1 A-B', 'Graves_inhumation_late_germanic_iron_age Phase 1 A-B', 'Graves_cremation_late_germanic_iron_age Phase 1 A-B',
      'Graves_urn_late_germanic_iron_age Phase 1 C-D', 'Graves_inhumation_late_germanic_iron_age Phase 1 C-D', 'Graves_cremation_late_germanic_iron_age Phase 1 C-D',
      'Graves_urn_late_germanic_iron_age Phase 2 A-C', 'Graves_inhumation_late_germanic_iron_age Phase 2 A-C', 'Graves_cremation_late_germanic_iron_age Phase 2 A-C',
      'Graves_urn_viking_age', 'Graves_inhumation_viking_age', 'Graves_cremation_viking_age'
    ];
    const colMatch = ygjKeys.some(k => hasCount(site[k]));
    const textMatch = /late germanic|ygj|yngre germansk|viking|vendel|merovingertid/i.test(notes);
    return yearMatch || colMatch || textMatch;
  }

  return true;
}

function siteHasSubPhase(site, phase) {
  const urnKey = `Graves_urn_late_roman_iron_age ${phase}`;
  const inhKey = `Graves_inhumation_late_roman_iron_age ${phase}`;
  const cremKey = `Graves_cremation_late_roman_iron_age ${phase}`;
  const colMatch = hasCount(site[urnKey]) || hasCount(site[inhKey]) || hasCount(site[cremKey]);
  if (colMatch) return true;

  const notes = (site.Notes || '') + ' ' + (site.alt_stednavm || '');
  const escaped = phase.replace('/', '\\/');
  const regex = new RegExp(`\\b${escaped}\\b`, 'i');
  return regex.test(notes);
}

function siteHasYgjPhase(site, phase) {
  const def = YGJ_PHASES.find(item => item.key === phase);
  if (!def) return false;
  return def.columns.some(column => hasCount(site[column]));
}

function hasCount(val) {
  if (val === undefined || val === null || val === '') return false;
  const n = parseInt(val);
  return !isNaN(n) && n > 0;
}

// ==========================================================================
// UI & CONTROLS UPDATES
// ==========================================================================
function updateUI() {
  syncEraPillAppearance();
  // Update Header Badges
  const countBadge = document.getElementById('exportCountBadge');
  if (countBadge) countBadge.textContent = `${state.filteredSites.length} sites`;

  const exportDropdownCount = document.getElementById('exportDropdownCount');
  if (exportDropdownCount) exportDropdownCount.textContent = `${state.filteredSites.length} sites`;

  const sidebarDownloadBadge = document.getElementById('sidebarDownloadBadge');
  if (sidebarDownloadBadge) sidebarDownloadBadge.textContent = `${state.filteredSites.length} sites`;

  const resultsListCount = document.getElementById('resultsListCount');
  if (resultsListCount) resultsListCount.textContent = state.filteredSites.length;

  const mobileFilterCount = document.getElementById('mobileFilterCount');
  if (mobileFilterCount) mobileFilterCount.textContent = state.filteredSites.length;

  const mobileSidebarCount = document.getElementById('mobileSidebarCount');
  if (mobileSidebarCount) mobileSidebarCount.textContent = `${state.filteredSites.length} sites`;

  const masterBadge = document.querySelector('#exportFullMasterCSV .ext-master');
  if (masterBadge) masterBadge.textContent = `${state.allSites.length} SITES`;

  // Update Metric Summary Cards
  const totalGraves = state.filteredSites.reduce((sum, s) => sum + getDisplayGraveCount(s), 0);
  const weaponSites = state.filteredSites.filter(s => s.Weapons_yes_or_no === 'Yes').length;
  const monumentSites = state.filteredSites.filter(s => s.Monuments_yes_or_no === 'Yes').length;

  document.getElementById('metricSites').textContent = state.filteredSites.length;
  document.getElementById('metricGraves').textContent = totalGraves.toLocaleString();
  document.getElementById('metricWeapons').textContent = weaponSites;
  document.getElementById('metricMonuments').textContent = monumentSites;

  // Update Aggregate Era Counts
  updateEraCounts();
  updateGraveTypeCounts();

  // Update Mini List in Sidebar
  renderMiniList();

  // Update Bottom Table if open
  renderTableData();

  // Update External GIS Tools Badges & Descriptions
  const geoLibreTitle = document.getElementById('titleGeoLibre');
  const geoLibreBadge = document.getElementById('badgeGeoLibreCount');
  const geoLibreDesc = document.getElementById('descGeoLibre');

  if (geoLibreTitle) {
    geoLibreTitle.textContent = 'Open in GeoLibre';
  }
  if (geoLibreBadge) {
    geoLibreBadge.textContent = 'FULL LAYER ↗';
    geoLibreBadge.className = 'file-ext-badge ext-webgis';
  }
  if (geoLibreDesc) {
    geoLibreDesc.textContent = 'Opens the published Bornholm layer in GeoLibre';
  }
}

function updateGraveTypeCounts() {
  const q = state.searchQuery.toLowerCase().trim();
  const baseSites = state.allSites.filter(site => siteMatchesNonGraveFilters(site, q));

  GRAVE_TYPE_SPECS.forEach(({ key, btnId, sitesId, gravesId }) => {
    const btn = document.getElementById(btnId);
    const sitesEl = document.getElementById(sitesId);
    const gravesEl = document.getElementById(gravesId);

    let graves = 0;
    let sites = 0;
    baseSites.forEach(site => {
      const n = getSiteGraveCountForType(site, key);
      if (n > 0) {
        graves += n;
        sites += 1;
      }
    });

    if (sitesEl) sitesEl.textContent = sites.toLocaleString();
    if (gravesEl) gravesEl.textContent = `${graves.toLocaleString()} ${graves === 1 ? 'grave' : 'graves'}`;
    if (btn) {
      const isSelected = state.selectedGraveTypes.has(key);
      btn.classList.toggle('active', isSelected);
      btn.classList.toggle('is-empty', sites === 0);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      btn.title = `${sites} ${sites === 1 ? 'site' : 'sites'} (${graves.toLocaleString()} ${graves === 1 ? 'grave' : 'graves'})`;
    }
  });

  const resetBtn = document.getElementById('btnResetGraveTypes');
  if (resetBtn) {
    resetBtn.style.opacity = state.selectedGraveTypes.size > 0 ? '1' : '0.45';
  }

  const note = document.getElementById('graveTypeNote');
  if (note) {
    if (state.selectedGraveTypes.size === 0) {
      note.textContent = 'Click one or more types to filter sites. Badge = matching sites.';
    } else if (state.selectedGraveTypes.size === 1) {
      const only = [...state.selectedGraveTypes][0];
      note.textContent = `Showing sites with ${only === 'Cist' ? 'stone cist' : only.toLowerCase()} graves.`;
    } else {
      note.textContent = state.graveTypeMode === 'all'
        ? `Showing sites that have all ${state.selectedGraveTypes.size} selected grave types.`
        : `Showing sites with any of the ${state.selectedGraveTypes.size} selected grave types.`;
    }
  }
}

const PERIOD_ERAS = ['PRKZ', 'ARKZ', 'JRKZ', 'AEGJ', 'YGJ'];

function fitPeriodNames() {
  const names = [...document.querySelectorAll('.period-timeline .era-name')];
  if (!names.length) return;
  if (FortisMobile.isPhone()) {
    names.forEach(name => { name.style.fontSize = ''; });
    return;
  }
  names.forEach(name => { name.style.fontSize = '12px'; });
  let scale = 1;
  names.forEach(name => {
    const available = name.clientWidth;
    const needed = name.scrollWidth;
    if (available > 0 && needed > available - 1) {
      scale = Math.min(scale, (available - 1) / needed);
    }
  });
  const size = Math.max(7, Math.floor(12 * scale * 100) / 100);
  names.forEach(name => { name.style.fontSize = `${size}px`; });
}

function eraPillIsOn(era) {
  const subPhaseActive = state.selectedSubPhases.size > 0 || state.selectedYgjPhases.size > 0;
  if (!subPhaseActive) return state.selectedEras.has(era);
  if (era === 'JRKZ') return state.selectedSubPhases.size > 0;
  if (era === 'YGJ') return state.selectedYgjPhases.size > 0;
  return false;
}

function syncEraPillAppearance() {
  document.querySelectorAll('.period-timeline .era-pill').forEach(pill => {
    pill.classList.toggle('active', eraPillIsOn(pill.getAttribute('data-era')));
  });
}

function selectAllPeriods() {
  state.selectedEras = new Set(PERIOD_ERAS);
  state.activeEra = 'ALL';
  syncEraPillAppearance();
}

function syncActiveEra() {
  if (state.selectedEras.size === PERIOD_ERAS.length) state.activeEra = 'ALL';
  else if (state.selectedEras.size === 1) state.activeEra = [...state.selectedEras][0];
  else if (state.selectedEras.size === 0) state.activeEra = 'NONE';
  else state.activeEra = PERIOD_ERAS.filter(era => state.selectedEras.has(era)).join('+');
}

function periodSelectionLabel() {
  if (state.selectedEras.size === PERIOD_ERAS.length) return 'all periods';
  if (state.selectedEras.size === 0) return 'no periods';
  return PERIOD_ERAS.filter(era => state.selectedEras.has(era)).join(', ');
}

function periodSelectionSlug() {
  return periodSelectionLabel().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function updateEraCounts() {
  const prkz = state.allSites.filter(s => siteMatchesEra(s, 'PRKZ')).length;
  const arkz = state.allSites.filter(s => siteMatchesEra(s, 'ARKZ')).length;
  const aegj = state.allSites.filter(s => siteMatchesEra(s, 'AEGJ')).length;
  let ygj = state.allSites.filter(s => siteMatchesEra(s, 'YGJ')).length;
  const jrkzCount = document.getElementById('countEraJRKZ');
  let jrkz = state.allSites.filter(s => siteMatchesEra(s, 'JRKZ')).length;
  if (state.selectedSubPhases.size > 0) {
    jrkz = state.allSites.filter(site =>
      [...state.selectedSubPhases].some(phase => siteHasSubPhase(site, phase))
    ).length;
    const chosen = SUB_PHASE_KEYS
      .filter(phase => state.selectedSubPhases.has(phase.key))
      .map(phase => phase.key)
      .join(', ');
    jrkzCount.title = `${chosen}: ${jrkz} sites`;
  } else {
    jrkzCount.title = `${jrkz} sites`;
  }

  const ygjCount = document.getElementById('countEraYGJ');
  if (state.selectedYgjPhases.size > 0) {
    ygj = state.allSites.filter(site =>
      [...state.selectedYgjPhases].some(phase => siteHasYgjPhase(site, phase))
    ).length;
    const chosen = YGJ_PHASES
      .filter(phase => state.selectedYgjPhases.has(phase.key))
      .map(phase => phase.label)
      .join(', ');
    ygjCount.title = `${chosen}: ${ygj} sites`;
  } else {
    ygjCount.title = `${ygj} sites`;
  }

  document.getElementById('countEraPRKZ').textContent = prkz;
  document.getElementById('countEraARKZ').textContent = arkz;
  jrkzCount.textContent = jrkz;
  document.getElementById('countEraAEGJ').textContent = aegj;
  ygjCount.textContent = ygj;
}

function renderMiniList() {
  const listContainer = document.getElementById('sitesMiniList');
  if (!listContainer) return;

  if (state.filteredSites.length === 0) {
    listContainer.innerHTML = '<div style="color:var(--text-dim);font-size:11.5px;padding:12px;text-align:center;">No sites match current filters.</div>';
    return;
  }

  let html = '';
  state.filteredSites.forEach(site => {
    const isAct = state.selectedSite && (state.selectedSite.systemnr === site.systemnr && state.selectedSite.stednavn === site.stednavn);
    const wepIcon = site.Weapons_yes_or_no === 'Yes' ? '<i class="fa-solid fa-shield text-cyan" title="Weapon graves"></i>' : '';
    const monIcon = site.Monuments_yes_or_no === 'Yes' ? '<i class="fa-solid fa-monument text-emerald" title="Monument"></i>' : '';
    const displayCount = getDisplayGraveCount(site);
    const graves = displayCount > 0 ? `${displayCount}g` : '-';
    const gravesTitle = state.selectedGraveTypes.size > 0 && site.Total_graves > displayCount
      ? `${displayCount} matching graves (${site.Total_graves} total at site)`
      : `${displayCount} graves`;

    html += `
      <div class="mini-site-item ${isAct ? 'active' : ''}" data-id="${site.systemnr || site.stednavn}">
        <span class="mini-site-name" title="${site.stednavn} (${site.alt_stednavm || ''})">${site.stednavn}</span>
        <div class="mini-site-meta">
          ${wepIcon} ${monIcon}
          <span title="${gravesTitle}">${graves}</span>
        </div>
      </div>
    `;
  });

  listContainer.innerHTML = html;

  // Add click handlers
  listContainer.querySelectorAll('.mini-site-item').forEach(item => {
    item.addEventListener('click', () => {
      const id = item.getAttribute('data-id');
      const site = state.filteredSites.find(s => s.systemnr === id || s.stednavn === id);
      if (site) {
        if (FortisMobile.isPhone()) setMobileSidebarOpen(false);
        openSiteDossier(site);
        flyToSite(site);
      }
    });
  });
}

function initSubPhaseChips() {
  const container = document.getElementById('phaseChipsContainer');
  if (!container) return;

  container.innerHTML = SUB_PHASE_KEYS.map(phase => `
    <button type="button" class="phase-row" data-phase="${phase.key}">
      <span class="phase-key">${phase.key}</span>
      <span class="phase-dates">${phase.dates}</span>
      <i class="fa-solid fa-check phase-check" aria-hidden="true"></i>
    </button>
  `).join('');

  container.querySelectorAll('.phase-row').forEach(row => {
    row.addEventListener('click', () => {
      const phase = row.getAttribute('data-phase');
      if (state.selectedSubPhases.has(phase)) {
        state.selectedSubPhases.delete(phase);
        row.classList.remove('selected');
      } else {
        state.selectedSubPhases.add(phase);
        row.classList.add('selected');
      }
      syncSubPhaseToggle();
      applyFilters();
    });
  });
}

function initYgjPhaseChips() {
  const container = document.getElementById('ygjPhaseChipsContainer');
  if (!container) return;

  container.innerHTML = YGJ_PHASES.map(phase => `
    <button type="button" class="phase-row" data-phase="${phase.key}">
      <span class="phase-key">${phase.label}</span>
      <span class="phase-dates">${phase.dates}</span>
      <i class="fa-solid fa-check phase-check" aria-hidden="true"></i>
    </button>
  `).join('');

  container.querySelectorAll('.phase-row').forEach(row => {
    row.addEventListener('click', () => {
      const phase = row.getAttribute('data-phase');
      if (state.selectedYgjPhases.has(phase)) {
        state.selectedYgjPhases.delete(phase);
        row.classList.remove('selected');
      } else {
        state.selectedYgjPhases.add(phase);
        row.classList.add('selected');
      }
      syncYgjPhaseToggle();
      applyFilters();
    });
  });
}

function syncSubPhaseToggle() {
  const toggle = document.getElementById('btnLateRomanPhases');
  if (!toggle) return;
  toggle.classList.toggle('has-phases', state.selectedSubPhases.size > 0);
}

function syncYgjPhaseToggle() {
  const toggle = document.getElementById('btnYgjPhases');
  if (!toggle) return;
  toggle.classList.toggle('has-phases', state.selectedYgjPhases.size > 0);
}

function positionPhaseMenu(era, menu, maxWidth) {
  const pill = document.querySelector(`.era-pill[data-era="${era}"]`);
  const timeline = document.querySelector('.period-timeline');
  if (!pill || !menu || !timeline) return;
  const pillRect = pill.getBoundingClientRect();
  const timelineRect = timeline.getBoundingClientRect();
  const width = Math.min(maxWidth, timelineRect.width - 16);
  let left = pillRect.left - timelineRect.left;
  if (left + width > timelineRect.width - 8) left = timelineRect.width - width - 8;
  if (left < 8) left = 8;
  menu.style.width = `${width}px`;
  menu.style.left = `${left}px`;
  menu.style.top = `${pillRect.bottom - timelineRect.top + 6}px`;
}

function setPhaseMenuOpen(menuId, toggleId, era, maxWidth, open) {
  const menu = document.getElementById(menuId);
  const toggle = document.getElementById(toggleId);
  if (!menu) return;
  if (open) {
    const otherId = menuId === 'phaseDropdown' ? 'ygjPhaseDropdown' : 'phaseDropdown';
    const otherToggleId = menuId === 'phaseDropdown' ? 'btnYgjPhases' : 'btnLateRomanPhases';
    const other = document.getElementById(otherId);
    const otherToggle = document.getElementById(otherToggleId);
    if (other) other.hidden = true;
    if (otherToggle) otherToggle.classList.remove('is-open');
    positionPhaseMenu(era, menu, maxWidth);
  }
  menu.hidden = !open;
  if (toggle) toggle.classList.toggle('is-open', open);
}

function setPhaseDropdownOpen(open) {
  setPhaseMenuOpen('phaseDropdown', 'btnLateRomanPhases', 'JRKZ', 340, open);
}

function setYgjDropdownOpen(open) {
  setPhaseMenuOpen('ygjPhaseDropdown', 'btnYgjPhases', 'YGJ', 390, open);
}

function populateParishDropdown() {
  const sel = document.getElementById('parishSelect');
  if (!sel) return;

  const parishes = new Set();
  state.allSites.forEach(s => {
    const p = normalizeStednr(s.stednr);
    if (p) parishes.add(p);
  });

  const sorted = Array.from(parishes).sort();
  let html = '<option value="ALL">All parishes</option>';
  sorted.forEach(pCode => {
    const pName = PARISH_NAMES[pCode] || `Parish ${pCode}`;
    const count = state.allSites.filter(s => normalizeStednr(s.stednr) === pCode).length;
    html += `<option value="${pCode}">${pName} (${count})</option>`;
  });
  sel.innerHTML = html;
}

function normalizeStednr(val) {
  if (!val) return '';
  let s = val.toString().trim();
  if (s.length === 5) s = '0' + s;
  return s;
}

function getParishName(stednr) {
  const code = normalizeStednr(stednr);
  return PARISH_NAMES[code] || `Parish ${code}`;
}

// ==========================================================================
// ARCHAEOLOGICAL DOSSIER INSPECTOR
// ==========================================================================
function openSiteDossier(site) {
  state.selectedSite = site;
  if (FortisMobile.isPhone()) {
    setMobileSidebarOpen(false);
    setMobileLayersOpen(false);
    const tableOverlay = document.getElementById('tableOverlay');
    if (tableOverlay) tableOverlay.style.display = 'none';
  }
  const drawer = document.getElementById('dossierDrawer');
  const title = document.getElementById('dossierTitle');
  const subtitle = document.getElementById('dossierSubtitle');
  const tagsContainer = document.getElementById('dossierTags');
  const body = document.getElementById('dossierBody');

  drawer.classList.add('open');

  title.textContent = site.stednavn;
  const altText = site.alt_stednavm ? `Also: ${site.alt_stednavm} &bull; ` : '';
  subtitle.innerHTML = `${altText}${getParishName(site.stednr)} parish (${normalizeStednr(site.stednr)})`;

  // Badges
  let tagsHtml = '';
  if (site.Weapons_yes_or_no === 'Yes') {
    tagsHtml += '<span class="dossier-badge badge-weapon"><i class="fa-solid fa-shield"></i> Weapon graves</span>';
  }
  if (site.Monuments_yes_or_no === 'Yes') {
    tagsHtml += '<span class="dossier-badge badge-monument"><i class="fa-solid fa-monument"></i> Monument</span>';
  }
  tagsContainer.innerHTML = tagsHtml;

  // Build Dossier Sections
  const latNum = parseFloat(site.wgs84_latitude);
  const lonNum = parseFloat(site.wgs84_longitude);
  const hasCoords = !isNaN(latNum) && !isNaN(lonNum) && latNum > 54.0 && lonNum > 14.0;
  const lat = site.wgs84_latitude || '';
  const lon = site.wgs84_longitude || '';
  const easting = site.utm32n_x_easting || '';
  const northing = site.utm32n_y_northing || '';

  const heritageUrl = site.url || (site.systemnr && !site.systemnr.toString().startsWith('FON-') ? `http://www.kulturarv.dk/fundogfortidsminder/Lokalitet/${site.systemnr}/` : null);

  const coordSectionHtml = hasCoords ? `
    <div class="coord-pill">
      <span>WGS84: ${lat}, ${lon}</span>
      <button class="btn-copy-coord" title="Copy" onclick="navigator.clipboard.writeText('${lat}, ${lon}')">
        <i class="fa-regular fa-copy"></i>
      </button>
    </div>
    <div class="coord-pill" style="margin-top:4px;">
      <span>UTM32N: ${easting} E, ${northing} N</span>
      <button class="btn-copy-coord" title="Copy" onclick="navigator.clipboard.writeText('${easting}, ${northing}')">
        <i class="fa-regular fa-copy"></i>
      </button>
    </div>
  ` : `
    <div class="coord-pill" style="color:var(--text-muted);background:rgba(255,255,255,0.05);border-color:rgba(255,255,255,0.12);padding:7px 10px;">
      <span><i class="fa-solid fa-location-dot" style="margin-right:6px;color:#f59e0b;"></i>No coordinates recorded</span>
    </div>
  `;

  let bodyHtml = `
    <!-- Location -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-map-location-dot"></i> Location</div>
      <div class="dossier-card-content">
        <div><strong>System no.:</strong> ${site.systemnr || 'Literature only'}</div>
        <div><strong>Parish / locality no.:</strong> ${normalizeStednr(site.stednr)} / ${site.loknr || '-'}</div>
        ${coordSectionHtml}
        ${heritageUrl ? `
          <div style="margin-top:12px;">
            <a href="${heritageUrl}" target="_blank" rel="noopener noreferrer" class="btn-external-heritage">
              <i class="fa-solid fa-arrow-up-right-from-square"></i> Open in Fund og Fortidsminder
            </a>
          </div>
        ` : ''}
      </div>
    </div>

    <!-- Dedicated Site GIS & Data Download -->
    <div class="dossier-card dossier-download-card">
      <div class="dossier-card-title"><i class="fa-solid fa-cloud-arrow-down text-gold"></i> Download Site Data</div>
      <div class="dossier-card-content">
        <div class="dossier-dl-site-badge">
          <i class="fa-solid fa-circle-check"></i>
          <span><strong>Site ${escapeHtml(site.systemnr || 'Record')}:</strong> ${escapeHtml(site.stednavn || 'Selected Site')}</span>
        </div>
        <p class="dossier-dl-intro">
          Download geospatial coordinates and full archaeological attributes for this burial site:
        </p>
        <div class="dossier-dl-grid">
          ${hasCoords ? `
            <button class="dossier-dl-card-btn dl-btn-shp" id="btnExportSiteSHP" title="Download Shapefile (.zip) for ${escapeHtml(site.stednavn || 'site')}">
              <div class="dossier-dl-icon shp-icon"><i class="fa-solid fa-file-zipper"></i></div>
              <div class="dossier-dl-text">
                <div class="dossier-dl-head">Shapefile Package (.zip)</div>
                <div class="dossier-dl-sub">Point layer for QGIS, ArcGIS &amp; CAD</div>
              </div>
            </button>
            <button class="dossier-dl-card-btn dl-btn-geojson" id="btnExportSiteGeoJSON" title="Download GeoJSON for ${escapeHtml(site.stednavn || 'site')}">
              <div class="dossier-dl-icon geo-icon"><i class="fa-solid fa-map-location-dot"></i></div>
              <div class="dossier-dl-text">
                <div class="dossier-dl-head">GeoJSON Feature (.geojson)</div>
                <div class="dossier-dl-sub">WGS84 point with all 28 attributes</div>
              </div>
            </button>
          ` : `
            <div class="dossier-dl-warning">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <div>
                <strong>No GPS Coordinates Recorded</strong>
                <span>GIS shapefile and GeoJSON require coordinates. Tabular CSV is available below.</span>
              </div>
            </div>
          `}
          <button class="dossier-dl-card-btn dl-btn-csv" id="btnExportSiteCSV" title="Download CSV record for ${escapeHtml(site.stednavn || 'site')}">
            <div class="dossier-dl-icon csv-icon"><i class="fa-solid fa-file-csv"></i></div>
            <div class="dossier-dl-text">
              <div class="dossier-dl-head">Single Site CSV (.csv)</div>
              <div class="dossier-dl-sub">Spreadsheet row for Excel &amp; data analysis</div>
            </div>
          </button>
        </div>
      </div>
    </div>

    <!-- Graves -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-monument"></i> Graves</div>
      <div class="dossier-card-content">
        <div style="font-size:14px;margin-bottom:6px;">
          Total: <strong style="color:var(--primary-cyan);font-size:18px;">${site.Total_graves || 'Unknown'}</strong>
        </div>
        <div class="grave-breakdown-grid">
          <div class="breakdown-box">
            <div class="val">${site.urn_count || 0}</div>
            <div class="lbl">Urn</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.crem_count || 0}</div>
            <div class="lbl">Cremation</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.inh_count || 0}</div>
            <div class="lbl">Inhumation</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.chamber_count || 0}</div>
            <div class="lbl">Chamber</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.boat_count || 0}</div>
            <div class="lbl">Boat</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.cist_count || 0}</div>
            <div class="lbl">Stone Cist</div>
          </div>
          <div class="breakdown-box">
            <div class="val">${site.unspecified_count || 0}</div>
            <div class="lbl">Not specified</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Weapon graves -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-shield-halved"></i> Weapon graves</div>
      <div class="dossier-card-content">
        <div style="margin-bottom:6px;">
          Found: <strong style="color:${site.Weapons_yes_or_no === 'Yes' ? 'var(--primary-cyan)' : 'var(--text-muted)'};">${site.Weapons_yes_or_no || 'No'}</strong>
        </div>
        <p>${site.Weapons_notes || 'No weapon graves recorded.'}</p>
      </div>
    </div>

    <!-- Monuments -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-mountain"></i> Monuments</div>
      <div class="dossier-card-content">
        <div style="margin-bottom:6px;">
          Present: <strong style="color:${site.Monuments_yes_or_no === 'Yes' ? 'var(--accent-emerald)' : 'var(--text-muted)'};">${site.Monuments_yes_or_no || 'No'}</strong>
        </div>
        <p>${site.Monuments_notes || 'No monuments recorded.'}</p>
      </div>
    </div>

    <!-- Excavation -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-person-digging"></i> Excavation</div>
      <div class="dossier-card-content">
        <p>${site.excavation_state || 'No excavation history recorded.'}</p>
        <div style="margin-top:8px;">
          <strong>Museum no.:</strong> <span style="font-family:var(--font-mono);">${site.NM_and_BMR || '–'}</span>
        </div>
      </div>
    </div>

    <!-- Sources & notes -->
    <div class="dossier-card">
      <div class="dossier-card-title"><i class="fa-solid fa-book-bookmark"></i> Sources &amp; notes</div>
      <div class="dossier-card-content">
        <div style="margin-bottom:10px;">
          <strong>Sources:</strong><br>
          <span style="font-size:11.5px;color:var(--text-muted);">${site['Source(s)'] || 'Fund og Fortidsminder'}</span>
        </div>
        <div>
          <strong>Notes:</strong><br>
          <p style="margin-top:4px;font-size:12px;">${site.Notes || '–'}</p>
        </div>
      </div>
    </div>
  `;

  body.innerHTML = bodyHtml;

  // Single-site export listeners
  const btnSiteSHP = document.getElementById('btnExportSiteSHP');
  if (btnSiteSHP) {
    btnSiteSHP.addEventListener('click', () => {
      exportShapefile([site], `bornholm_site_${site.systemnr || (site.stednavn || 'site').replace(/[^a-zA-Z0-9]/g, '_')}`);
    });
  }
  const btnSiteGeoJSON = document.getElementById('btnExportSiteGeoJSON');
  if (btnSiteGeoJSON) {
    btnSiteGeoJSON.addEventListener('click', () => {
      const latNum = parseFloat(site.wgs84_latitude);
      const lonNum = parseFloat(site.wgs84_longitude);
      if (isNaN(latNum) || isNaN(lonNum) || latNum <= 54.0 || lonNum <= 14.0) {
        showNotification(`${site.stednavn} has no recorded coordinates.`);
        return;
      }
      const singleGeo = {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [lonNum, latNum]
          },
          properties: site
        }]
      };
      downloadBlob(new Blob([JSON.stringify(singleGeo, null, 2)], { type: 'application/geo+json;charset=utf-8;' }), `bornholm_site_${site.systemnr || 'site'}.geojson`);
    });
  }
  const btnSiteCSV = document.getElementById('btnExportSiteCSV');
  if (btnSiteCSV) {
    btnSiteCSV.addEventListener('click', () => {
      const csvStr = Papa.unparse([site]);
      downloadBlob(new Blob(["\ufeff" + csvStr], { type: 'text/csv;charset=utf-8;' }), `bornholm_site_${site.systemnr || (site.stednavn || 'site').replace(/[^a-zA-Z0-9]/g, '_')}.csv`);
    });
  }

  renderMiniList(); // Re-render to highlight active item
}

function closeSiteDossier() {
  state.selectedSite = null;
  const drawer = document.getElementById('dossierDrawer');
  drawer.classList.remove('open');
  renderMiniList();
}

// ==========================================================================
// EXPORT EXTRACT CAPABILITIES
// ==========================================================================
const DERIVED_FIELDS = new Set(['urn_count', 'crem_count', 'inh_count', 'boat_count', 'chamber_count', 'cist_count', 'unspecified_count', 'Total_graves', 'alt_stednavm', 'Notes', 'Source(s)', 'excavation_state', 'Analytical_potential']);
function metaCtx(rows, format, names) {
  const fields = Object.keys(rows[0] || {}).filter(k => !DERIVED_FIELDS.has(k));
  const bits = [`era ${periodSelectionLabel()}`];
  if (state.selectedParish !== 'ALL') bits.push(`parish ${state.selectedParish}`);
  if (state.searchQuery) bits.push(`search "${state.searchQuery}"`);
  return { rows, fields: names || fields, format, scope: 'current map filters (' + bits.join(', ') + ')' };
}

function exportData(format) {
  const dataToExport = state.filteredSites.length > 0 ? state.filteredSites : state.allSites;
  const timestamp = new Date().toISOString().slice(0, 10);
  const filename = `bornholm_graves_extract_${periodSelectionSlug()}_${timestamp}`;

  if (format === 'csv') {
    const csvStr = Papa.unparse(dataToExport);
    ExportMeta.download(new Blob(["\ufeff" + csvStr], { type: 'text/csv;charset=utf-8;' }), `${filename}.csv`, metaCtx(dataToExport, 'CSV'));
  } else if (format === 'json') {
    const jsonStr = JSON.stringify(dataToExport, null, 2);
    ExportMeta.download(new Blob([jsonStr], { type: 'application/json;charset=utf-8;' }), `${filename}.json`, metaCtx(dataToExport, 'JSON'));
  } else if (format === 'geojson') {
    const geojson = {
      type: 'FeatureCollection',
      features: dataToExport
        .filter(s => {
          const lat = parseFloat(s.wgs84_latitude);
          const lon = parseFloat(s.wgs84_longitude);
          return !isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0;
        })
        .map(s => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [parseFloat(s.wgs84_longitude), parseFloat(s.wgs84_latitude)]
          },
          properties: s
        }))
    };
    ExportMeta.download(new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/geo+json;charset=utf-8;' }), `${filename}.geojson`, metaCtx(dataToExport, 'GeoJSON'));
  } else if (format === 'shp') {
    exportShapefile(dataToExport, filename);
  }
}

async function detectDesktopApps() {
  try {
    const res = await fetch('/api/detect_desktop_apps');
    if (res.ok) {
      state.desktopApps = await res.json();
      updateUI();
    }
  } catch (e) {
    // Backend endpoint unavailable (e.g. static hosting)
  }
}

const PUBLISHED_GEOJSON = 'https://fortis.marcojorgensen.com/bornholm_graves_master.geojson';

function geoLibreWebUrl() {
  const host = location.hostname;
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const dataUrl = location.protocol === 'https:' && !local
    ? `${location.origin}/bornholm_graves_master.geojson`
    : PUBLISHED_GEOJSON;
  return `https://web.geolibre.app/?data=${encodeURIComponent(dataUrl)}&welcome=0`;
}

function openGeoLibreWeb() {
  const opened = window.open(geoLibreWebUrl(), '_blank', 'noopener');
  if (!opened) {
    showNotification('Allow pop-ups to open GeoLibre.');
    return;
  }
  showNotification('Opening the Bornholm layer in GeoLibre…');
}

async function openInWebGIS(platform) {
  if (platform === 'geolibre') {
    openGeoLibreWeb();
    return;
  }

  const hasDesktop = Boolean(state.desktopApps?.[platform]?.installed);

  const dataToExport = state.filteredSites.length > 0 ? state.filteredSites : state.allSites;
  const isFiltered = dataToExport.length < state.allSites.length;
  const siteCount = dataToExport.length;
  const appName = state.desktopApps?.[platform]?.name || (platform === 'geolibre' ? 'GeoLibre Desktop' : 'RustGIS Desktop');
  const platformWebName = platform === 'geolibre' ? 'GeoLibre' : 'RustGIS';

  // Build GeoJSON FeatureCollection
  const geojson = {
    type: 'FeatureCollection',
    name: isFiltered ? `bornholm_graves_${periodSelectionSlug()}_selection` : 'bornholm_graves_master',
    features: dataToExport
      .filter(s => {
        const lat = parseFloat(s.wgs84_latitude);
        const lon = parseFloat(s.wgs84_longitude);
        return !isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0;
      })
      .map(s => ({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [parseFloat(s.wgs84_longitude), parseFloat(s.wgs84_latitude)]
        },
        properties: s
      }))
  };

  // If the desktop app is installed, open that instead!
  if (hasDesktop) {
    showNotification(`Opening ${siteCount} sites in ${appName}...`);
    try {
      const res = await fetch('/api/open_desktop_app', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, geojson })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.opened) {
          showNotification(`Launched ${appName} with ${siteCount} sites!`, 4000);
          return;
        }
      }
    } catch (e) {
      console.warn('Failed to launch desktop app, falling back to Web GIS:', e);
    }
  }

  // Fallback or Web GIS: Open in a new browser tab
  const newTab = window.open('about:blank', '_blank');
  if (newTab) {
    try {
      newTab.document.write(`
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="utf-8">
          <title>Opening ${platformWebName}...</title>
          <style>
            body {
              background: #0d121d;
              color: #f1f5f9;
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: center;
              height: 100vh;
              margin: 0;
            }
            .spinner {
              width: 38px;
              height: 38px;
              border: 3px solid rgba(255,255,255,0.12);
              border-top-color: #38bdf8;
              border-radius: 50%;
              animation: spin 0.8s linear infinite;
              margin-bottom: 16px;
            }
            @keyframes spin { to { transform: rotate(360deg); } }
            h2 { font-size: 17px; margin: 0 0 6px; font-weight: 600; color: #f8fafc; }
            p { font-size: 13px; color: #94a3b8; margin: 0; }
          </style>
        </head>
        <body>
          <div class="spinner"></div>
          <h2>Loading ${isFiltered ? 'selection' : 'dataset'} into ${platformWebName}...</h2>
          <p>Exporting ${siteCount} sites with full archaeological attributes</p>
        </body>
        </html>
      `);
      newTab.document.close();
    } catch (e) {
      // Document manipulation may be ignored if restricted
    }
  }

  showNotification(`Exporting ${siteCount} sites to ${platformWebName}...`);

  try {
    const res = await fetch('/api/save_geojson', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(geojson)
    });

    if (res.ok) {
      const data = await res.json();
      const filename = data.filename || 'bornholm_temp_export.geojson';
      const dataUrl = `${window.location.origin}/${filename}?t=${Date.now()}`;
      const libertyStyle = 'https://tiles.openfreemap.org/styles/liberty';
      const targetUrl = platform === 'geolibre'
        ? `https://web.geolibre.app/?data=${encodeURIComponent(dataUrl)}`
        : `https://web.rustgis.app/?data=${encodeURIComponent(dataUrl)}&style=${encodeURIComponent(libertyStyle)}`;

      if (newTab && !newTab.closed) {
        newTab.location.href = targetUrl;
      } else {
        window.open(targetUrl, '_blank');
      }
      return;
    }
    throw new Error('API returned status ' + res.status);
  } catch (err) {
    console.warn('Backend GeoJSON export endpoint unavailable, falling back:', err);
    const libertyStyle = 'https://tiles.openfreemap.org/styles/liberty';
    if (!isFiltered) {
      const masterUrl = 'https://raw.githubusercontent.com/MarcoJ03rgensen/FortifiedIsland/main/bornholm_graves_master.geojson';
      const targetUrl = platform === 'geolibre'
        ? `https://web.geolibre.app/?data=${encodeURIComponent(masterUrl)}`
        : `https://web.rustgis.app/?data=${encodeURIComponent(masterUrl)}&style=${encodeURIComponent(libertyStyle)}`;
      if (newTab && !newTab.closed) {
        newTab.location.href = targetUrl;
      } else {
        window.open(targetUrl, '_blank');
      }
    } else {
      const targetUrl = platform === 'geolibre'
        ? 'https://web.geolibre.app/'
        : `https://web.rustgis.app/?style=${encodeURIComponent(libertyStyle)}`;
      if (newTab && !newTab.closed) {
        newTab.location.href = targetUrl;
      }
      exportData('geojson');
      showNotification(`Selection exported as GeoJSON. Drag and drop file into ${platformWebName} to view.`, 6000);
    }
  }
}

function exportShapefile(dataToExport, filename) {
  if (typeof shpwrite === 'undefined') {
    showNotification('Shapefile export is still loading – try again in a moment.');
    return;
  }

  // Filter features with valid spatial coordinates
  const validSites = dataToExport.filter(s => {
    const lat = parseFloat(s.wgs84_latitude);
    const lon = parseFloat(s.wgs84_longitude);
    return !isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0;
  });

  if (validSites.length === 0) {
    showNotification('None of the current sites have coordinates.');
    return;
  }

  // Build clean GeoJSON with DBF-compliant attribute names (max 10 chars)
  const geojson = {
    type: 'FeatureCollection',
    features: validSites.map(s => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [parseFloat(s.wgs84_longitude), parseFloat(s.wgs84_latitude)]
      },
      properties: {
        systemnr: s.systemnr ? parseInt(s.systemnr) || 0 : 0,
        stednr: s.stednr ? s.stednr.toString().slice(0, 10) : '',
        loknr: s.loknr ? parseInt(s.loknr) || 0 : 0,
        stednavn: (s.stednavn || '').slice(0, 70),
        alt_navn: (s.alt_stednavm || '').slice(0, 70),
        sogn: (getParishName(s.stednr) || '').slice(0, 40),
        tot_graves: parseInt(s.Total_graves) || 0,
        urn_graves: parseInt(s.urn_count) || 0,
        crem_grave: parseInt(s.crem_count) || 0,
        inh_graves: parseInt(s.inh_count) || 0,
        chamber_gr: parseInt(s.chamber_count) || 0,
        boat_grave: parseInt(s.boat_count) || 0,
        cist_grave: parseInt(s.cist_count) || 0,
        unspec_gr: parseInt(s.unspecified_count) || 0,
        weapons: (s.Weapons_yes_or_no || 'No').slice(0, 3),
        monuments: (s.Monuments_yes_or_no || 'No').slice(0, 3),
        fra_aar: (s.fra_aar || '').slice(0, 10),
        til_aar: (s.til_aar || '').slice(0, 10),
        heritage_u: (s.url || '').slice(0, 120),
        sources: (s['Source(s)'] || '').slice(0, 200),
        museum_no: (s.NM_and_BMR || '').slice(0, 100),
        notes: (s.Notes || '').slice(0, 250)
      }
    }))
  };

  showNotification('Preparing shapefile…');
  try {
    shpwrite.zip(geojson, {
      folder: filename,
      filename: filename,
      outputType: 'blob',
      types: {
        point: filename
      }
    }).then(blob => {
      ExportMeta.download(blob, `${filename}.zip`, metaCtx(validSites, 'Shapefile (point)', Object.keys(geojson.features[0].properties)));
      showNotification(`Shapefile downloaded (${validSites.length} sites)`);
    }).catch(err => {
      console.error('Error generating Shapefile zip:', err);
      showNotification('Error generating Shapefile: ' + (err.message || err));
    });
  } catch (err) {
    console.error('Error exporting Shapefile:', err);
    showNotification('Error generating Shapefile: ' + err.message);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  // Delay removing and revoking URL to avoid aborting download in Chromium / Safari
  setTimeout(() => {
    if (a.parentNode) document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 10000);
  showNotification(`Downloaded ${filename}`);
}

// ==========================================================================
// BOTTOM TABLE MODAL
// ==========================================================================
function renderTableData() {
  const overlay = document.getElementById('tableOverlay');
  if (overlay.style.display === 'none') return;

  const countBadge = document.getElementById('tableCountBadge');

  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tableBody');

  const headers = ['System no.', 'Name', 'Other name', 'Parish no.', 'Locality no.', 'Graves', 'Weapon graves', 'Monuments'];
  thead.innerHTML = `<tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>`;

  const tq = state.tableQuery.toLowerCase().trim();
  const rows = tq
    ? state.filteredSites.filter(s => [s.systemnr, s.stednavn, s.alt_stednavm, getParishName(s.stednr)]
      .some(v => v && v.toString().toLowerCase().includes(tq)))
    : state.filteredSites;
  if (countBadge) countBadge.textContent = rows.length;

  let rowsHtml = '';
  rows.slice(0, 150).forEach(s => {
    rowsHtml += `
      <tr onclick="window.selectSiteFromTable('${s.systemnr || s.stednavn}')">
        <td>${s.systemnr || '-'}</td>
        <td><strong>${s.stednavn}</strong></td>
        <td>${s.alt_stednavm || '-'}</td>
        <td>${normalizeStednr(s.stednr)}</td>
        <td>${s.loknr || '-'}</td>
        <td><strong>${s.Total_graves || 0}</strong></td>
        <td>${s.Weapons_yes_or_no || 'No'}</td>
        <td>${s.Monuments_yes_or_no || 'No'}</td>
      </tr>
    `;
  });
  tbody.innerHTML = rowsHtml;
}

window.selectSiteFromTable = function (id) {
  const site = state.allSites.find(s => s.systemnr === id || s.stednavn === id);
  if (site) {
    if (FortisMobile.isPhone()) {
      const tableOverlay = document.getElementById('tableOverlay');
      if (tableOverlay) tableOverlay.style.display = 'none';
    }
    openSiteDossier(site);
    flyToSite(site);
  }
};

const LAYER_LABELS = {
  satellite: 'Satellite',
  hillshade: 'Hillshade',
  viridis: 'Viridis',
  'map-hd': '1805 Map'
};

function setMapLayer(layer) {
  if (layer !== 'satellite' && state.activeMapLayer === layer) {
    layer = 'satellite';
  }
  state.activeMapLayer = layer;

  const btnSatellite = document.getElementById('btnLayerSatellite');
  const btnHillshade = document.getElementById('btnLayerHillshade');
  const btnViridis = document.getElementById('btnLayerViridis');
  const btnMapHD = document.getElementById('btnLayerMapHD');
  if (btnSatellite) btnSatellite.classList.toggle('active', layer === 'satellite');
  if (btnHillshade) btnHillshade.classList.toggle('active', layer === 'hillshade');
  if (btnViridis) btnViridis.classList.toggle('active', layer === 'viridis');
  if (btnMapHD) btnMapHD.classList.toggle('active', layer === 'map-hd');

  document.querySelectorAll('[data-mobile-layer]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-mobile-layer') === layer);
  });
  const mobileLabel = document.getElementById('mobileLayerLabel');
  if (mobileLabel) mobileLabel.textContent = LAYER_LABELS[layer] || 'Layers';

  if (layer !== 'satellite') {
    ensureRasterLayer(layer);
  }
  Object.entries(RASTER_OVERLAYS).forEach(([key, spec]) => {
    if (map && map.getLayer(spec.layerId)) {
      map.setLayoutProperty(spec.layerId, 'visibility', layer === key ? 'visible' : 'none');
    }
  });
}

function setLabelsVisible(on) {
  state.showLabels = on;
  const btnLabels = document.getElementById('btnToggleLabels');
  if (btnLabels) btnLabels.classList.toggle('active', on);
  const mobileBtn = document.getElementById('mobileToggleLabels');
  if (mobileBtn) mobileBtn.classList.toggle('active', on);
  if (map && map.getLayer('esri-labels-layer')) {
    map.setLayoutProperty('esri-labels-layer', 'visibility', on ? 'visible' : 'none');
  }
}

// ==========================================================================
// MOBILE DRAWER, LAYERS SHEET & TOUCH GESTURES
// ==========================================================================
function syncMobileBackdrop() {
  const backdrop = document.getElementById('mobileBackdrop');
  if (!backdrop) return;
  const sidebarOpen = document.getElementById('sidebarPanel')?.classList.contains('mobile-open');
  const layersOpen = document.getElementById('mobileLayersSheet')?.classList.contains('open');
  backdrop.classList.toggle('active', Boolean(sidebarOpen || layersOpen));
}

function setMobileSidebarOpen(open) {
  const sidebar = document.getElementById('sidebarPanel');
  if (!sidebar) return;
  if (open) {
    setMobileLayersOpen(false);
    closeSiteDossier();
    const tableOverlay = document.getElementById('tableOverlay');
    if (tableOverlay) tableOverlay.style.display = 'none';
    const exportBtn = document.getElementById('btnExportMenu');
    if (exportBtn && exportBtn.parentElement) exportBtn.parentElement.classList.remove('open');
  }
  sidebar.classList.toggle('mobile-open', open);
  const btn = document.getElementById('btnMobileFilters');
  if (btn) btn.classList.toggle('active', open);
  syncMobileBackdrop();
}

function setMobileLayersOpen(open) {
  const sheet = document.getElementById('mobileLayersSheet');
  if (!sheet) return;
  if (open) {
    setMobileSidebarOpen(false);
    closeSiteDossier();
    const tableOverlay = document.getElementById('tableOverlay');
    if (tableOverlay) tableOverlay.style.display = 'none';
    const exportBtn = document.getElementById('btnExportMenu');
    if (exportBtn && exportBtn.parentElement) exportBtn.parentElement.classList.remove('open');
  }
  sheet.classList.toggle('open', open);
  sheet.setAttribute('aria-hidden', open ? 'false' : 'true');
  const btn = document.getElementById('btnMobileLayers');
  if (btn) btn.classList.toggle('active', open);
  syncMobileBackdrop();
}

function closeAllMobileSheets() {
  const sidebar = document.getElementById('sidebarPanel');
  if (sidebar) sidebar.classList.remove('mobile-open');
  const sheet = document.getElementById('mobileLayersSheet');
  if (sheet) {
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
  }
  const btnF = document.getElementById('btnMobileFilters');
  if (btnF) btnF.classList.remove('active');
  const btnL = document.getElementById('btnMobileLayers');
  if (btnL) btnL.classList.remove('active');
  syncMobileBackdrop();
}

function initMobileControls() {
  const btnFilters = document.getElementById('btnMobileFilters');
  const btnCloseSidebar = document.getElementById('btnCloseMobileSidebar');
  const btnLayers = document.getElementById('btnMobileLayers');
  const btnCloseLayers = document.getElementById('btnCloseMobileLayers');
  const btnFit = document.getElementById('btnMobileFit');
  const backdrop = document.getElementById('mobileBackdrop');

  if (btnFilters) {
    btnFilters.addEventListener('click', () => {
      const isOpen = document.getElementById('sidebarPanel')?.classList.contains('mobile-open');
      setMobileSidebarOpen(!isOpen);
    });
  }
  if (btnCloseSidebar) {
    btnCloseSidebar.addEventListener('click', () => setMobileSidebarOpen(false));
  }
  if (btnLayers) {
    btnLayers.addEventListener('click', () => {
      const isOpen = document.getElementById('mobileLayersSheet')?.classList.contains('open');
      setMobileLayersOpen(!isOpen);
    });
  }
  if (btnCloseLayers) {
    btnCloseLayers.addEventListener('click', () => setMobileLayersOpen(false));
  }
  if (btnFit) {
    btnFit.addEventListener('click', () => {
      closeAllMobileSheets();
      fitMapToFilteredSites();
    });
  }
  if (backdrop) {
    backdrop.addEventListener('click', () => closeAllMobileSheets());
  }

  document.querySelectorAll('[data-mobile-layer]').forEach(btn => {
    btn.addEventListener('click', () => {
      setMapLayer(btn.getAttribute('data-mobile-layer'));
    });
  });

  const mobileLabels = document.getElementById('mobileToggleLabels');
  if (mobileLabels) {
    mobileLabels.addEventListener('click', () => setLabelsVisible(!state.showLabels));
  }
  const mobileBlackSoil = document.getElementById('mobileToggleBlackSoil');
  if (mobileBlackSoil) {
    mobileBlackSoil.addEventListener('click', () => setBlackSoilVisible(!state.showBlackSoil));
  }

  // Swipe-down to dismiss dossier bottom sheet on phones
  const dossier = document.getElementById('dossierDrawer');
  const dossierHandle = document.getElementById('dossierSheetHandle');
  const dossierHeader = dossier?.querySelector('.dossier-header');
  let touchStartY = 0;
  let touchDeltaY = 0;
  let draggingSheet = false;

  [dossierHandle, dossierHeader].forEach(el => {
    if (!el || !dossier) return;
    el.addEventListener('touchstart', (e) => {
      if (!FortisMobile.isPhone() || !dossier.classList.contains('open')) return;
      if (e.target.closest('button')) return;
      touchStartY = e.touches[0].clientY;
      touchDeltaY = 0;
      draggingSheet = true;
      dossier.style.transition = 'none';
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (!draggingSheet) return;
      touchDeltaY = Math.max(0, e.touches[0].clientY - touchStartY);
      dossier.style.transform = `translateY(${touchDeltaY}px)`;
    }, { passive: true });

    el.addEventListener('touchend', () => {
      if (!draggingSheet) return;
      draggingSheet = false;
      dossier.style.transition = '';
      dossier.style.transform = '';
      if (touchDeltaY > 75) {
        closeSiteDossier();
      }
    }, { passive: true });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllMobileSheets();
      closeSiteDossier();
      const infoModal = document.getElementById('infoModalBackdrop');
      if (infoModal) infoModal.style.display = 'none';
      const qrModal = document.getElementById('qrModalBackdrop');
      if (qrModal) qrModal.style.display = 'none';
    }
  });
}

// ==========================================================================
// EVENT LISTENERS
// ==========================================================================
function initEventListeners() {
  // Legend collapse
  const btnToggleLegend = document.getElementById('btnToggleLegend');
  if (btnToggleLegend) {
    btnToggleLegend.addEventListener('click', () => {
      btnToggleLegend.closest('.map-floating-legend').classList.toggle('collapsed');
    });
  }

  // Table row filter
  const tableQuickFilter = document.getElementById('tableQuickFilter');
  if (tableQuickFilter) {
    tableQuickFilter.addEventListener('input', (e) => {
      state.tableQuery = e.target.value;
      renderTableData();
    });
  }

  // Layer Toggles
  const btnSatellite = document.getElementById('btnLayerSatellite');
  const btnHillshade = document.getElementById('btnLayerHillshade');
  const btnViridis = document.getElementById('btnLayerViridis');
  const btnMapHD = document.getElementById('btnLayerMapHD');

  if (btnSatellite) btnSatellite.addEventListener('click', () => setMapLayer('satellite'));
  if (btnHillshade) btnHillshade.addEventListener('click', () => setMapLayer('hillshade'));
  if (btnViridis) btnViridis.addEventListener('click', () => setMapLayer('viridis'));
  if (btnMapHD) btnMapHD.addEventListener('click', () => setMapLayer('map-hd'));

  const btnLabels = document.getElementById('btnToggleLabels');
  if (btnLabels) {
    btnLabels.addEventListener('click', () => setLabelsVisible(!state.showLabels));
  }

  const btnBlackSoil = document.getElementById('btnToggleBlackSoil');
  if (btnBlackSoil) {
    btnBlackSoil.addEventListener('click', () => {
      setBlackSoilVisible(!state.showBlackSoil);
    });
  }


  // Global Search Input
  const searchInput = document.getElementById('globalSearchInput');
  const btnClearSearch = document.getElementById('btnClearSearch');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    btnClearSearch.style.display = state.searchQuery ? 'block' : 'none';
    applyFilters();
  });
  btnClearSearch.addEventListener('click', () => {
    searchInput.value = '';
    state.searchQuery = '';
    btnClearSearch.style.display = 'none';
    applyFilters();
  });

  // Period blocks. All five start selected. Click one to turn it off or on.
  document.querySelectorAll('.era-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const era = pill.getAttribute('data-era');
      if (state.selectedEras.has(era)) state.selectedEras.delete(era);
      else state.selectedEras.add(era);
      pill.classList.toggle('active', state.selectedEras.has(era));
      state.selectedSubPhases.clear();
      state.selectedYgjPhases.clear();
      document.querySelectorAll('.phase-row').forEach(row => row.classList.remove('selected'));
      syncSubPhaseToggle();
      syncYgjPhaseToggle();
      syncActiveEra();
      applyFilters();
    });
  });

  const phaseToggle = document.getElementById('btnLateRomanPhases');
  if (phaseToggle) {
    phaseToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const menu = document.getElementById('phaseDropdown');
      setPhaseDropdownOpen(menu.hidden);
    });
  }

  const clearPhases = document.getElementById('btnClearSubPhases');
  if (clearPhases) {
    clearPhases.addEventListener('click', () => {
      state.selectedSubPhases.clear();
      document.querySelectorAll('#phaseChipsContainer .phase-row').forEach(row => row.classList.remove('selected'));
      syncSubPhaseToggle();
      applyFilters();
    });
  }

  const ygjToggle = document.getElementById('btnYgjPhases');
  if (ygjToggle) {
    ygjToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const menu = document.getElementById('ygjPhaseDropdown');
      setYgjDropdownOpen(menu.hidden);
    });
  }

  const clearYgjPhases = document.getElementById('btnClearYgjPhases');
  if (clearYgjPhases) {
    clearYgjPhases.addEventListener('click', () => {
      state.selectedYgjPhases.clear();
      document.querySelectorAll('#ygjPhaseChipsContainer .phase-row').forEach(row => row.classList.remove('selected'));
      syncYgjPhaseToggle();
      applyFilters();
    });
  }

  document.addEventListener('click', (event) => {
    [
      ['phaseDropdown', 'btnLateRomanPhases', setPhaseDropdownOpen],
      ['ygjPhaseDropdown', 'btnYgjPhases', setYgjDropdownOpen]
    ].forEach(([menuId, toggleId, close]) => {
      const menu = document.getElementById(menuId);
      const toggle = document.getElementById(toggleId);
      if (!menu || menu.hidden) return;
      if (menu.contains(event.target) || (toggle && toggle.contains(event.target))) return;
      close(false);
    });
  });

  window.addEventListener('resize', () => {
    const menu = document.getElementById('phaseDropdown');
    if (menu && !menu.hidden) positionPhaseMenu('JRKZ', menu, 340);
    const ygjMenu = document.getElementById('ygjPhaseDropdown');
    if (ygjMenu && !ygjMenu.hidden) positionPhaseMenu('YGJ', ygjMenu, 390);
  });

  // Grave Types Toggle Chips (inclusive multi-select)
  document.querySelectorAll('#graveTypeChips .grave-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-grave-type');
      if (!val) return;
      if (state.selectedGraveTypes.has(val)) state.selectedGraveTypes.delete(val);
      else state.selectedGraveTypes.add(val);
      applyFilters();
    });
  });

  // Grave Type Match Mode (Any / All)
  document.querySelectorAll('#graveModeToggle .mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-mode');
      if (!mode || state.graveTypeMode === mode) return;
      state.graveTypeMode = mode;
      document.querySelectorAll('#graveModeToggle .mode-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-mode') === mode);
      });
      if (state.selectedGraveTypes.size > 1) applyFilters();
      else updateGraveTypeCounts();
    });
  });

  document.getElementById('btnResetGraveTypes').addEventListener('click', () => {
    if (state.selectedGraveTypes.size === 0) return;
    state.selectedGraveTypes.clear();
    applyFilters();
  });

  // Special Attributes Switches
  document.getElementById('filterWeaponsOnly').addEventListener('change', (e) => {
    state.weaponsOnly = e.target.checked;
    applyFilters();
  });
  document.getElementById('filterMonumentsOnly').addEventListener('change', (e) => {
    state.monumentsOnly = e.target.checked;
    applyFilters();
  });

  // Parish Select
  const parishSel = document.getElementById('parishSelect');
  parishSel.addEventListener('change', (e) => {
    state.selectedParish = e.target.value;
    applyFilters();
  });
  document.getElementById('btnResetParish').addEventListener('click', () => {
    parishSel.value = 'ALL';
    state.selectedParish = 'ALL';
    applyFilters();
  });

  // Sort Sites Button (Graves ↓ vs A–Å)
  const btnSortSites = document.getElementById('btnSortSites');
  if (btnSortSites) {
    btnSortSites.addEventListener('click', () => {
      state.siteSort = state.siteSort === 'graves' ? 'name' : 'graves';
      btnSortSites.textContent = state.siteSort === 'graves' ? 'Graves ↓' : 'A–Å';
      state.filteredSites.sort(compareSites);
      renderMiniList();
      renderTableData();
    });
  }

  // Fit Map Button
  document.getElementById('btnFitMapToBounds').addEventListener('click', () => {
    if (FortisMobile.isPhone()) setMobileSidebarOpen(false);
    fitMapToFilteredSites();
  });

  // Export Menu Dropdown
  const exportBtn = document.getElementById('btnExportMenu');
  const exportDropdown = document.getElementById('exportDropdown');
  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    exportBtn.parentElement.classList.toggle('open');
  });
  document.addEventListener('click', () => {
    exportBtn.parentElement.classList.remove('open');
  });

  document.getElementById('exportFilteredCSV').addEventListener('click', (e) => {
    e.preventDefault();
    exportData('csv');
  });
  document.getElementById('exportFilteredJSON').addEventListener('click', (e) => {
    e.preventDefault();
    exportData('json');
  });
  document.getElementById('exportFilteredGeoJSON').addEventListener('click', (e) => {
    e.preventDefault();
    exportData('geojson');
  });
  document.getElementById('exportFilteredSHP').addEventListener('click', (e) => {
    e.preventDefault();
    exportData('shp');
  });
  document.getElementById('exportFullMasterCSV').addEventListener('click', (e) => {
    e.preventDefault();
    const csvStr = Papa.unparse(state.allSites);
    downloadBlob(new Blob(["\ufeff" + csvStr], { type: 'text/csv;charset=utf-8;' }), 'bornholm_graves_master.csv');
  });
  const btnOpenGeoLibreMenu = document.getElementById('btnOpenGeoLibreMenu');
  if (btnOpenGeoLibreMenu) {
    btnOpenGeoLibreMenu.addEventListener('click', (e) => {
      e.preventDefault();
      openInWebGIS('geolibre');
    });
  }

  // Dedicated Sidebar Download Section
  const sbSHP = document.getElementById('sidebarDownloadSHP');
  if (sbSHP) sbSHP.addEventListener('click', () => exportData('shp'));
  const sbGeoJSON = document.getElementById('sidebarDownloadGeoJSON');
  if (sbGeoJSON) sbGeoJSON.addEventListener('click', () => exportData('geojson'));
  const sbCSV = document.getElementById('sidebarDownloadCSV');
  if (sbCSV) sbCSV.addEventListener('click', () => exportData('csv'));
  const sbJSON = document.getElementById('sidebarDownloadJSON');
  if (sbJSON) sbJSON.addEventListener('click', () => exportData('json'));

  // Table Overlay SHP & CSV Exports
  const btnExportTableSHP = document.getElementById('btnExportTableSHP');
  if (btnExportTableSHP) btnExportTableSHP.addEventListener('click', () => exportData('shp'));
  const btnExportTableCSV = document.getElementById('btnExportTableCSV');
  if (btnExportTableCSV) btnExportTableCSV.addEventListener('click', () => exportData('csv'));

  // Manual Reload Button
  document.getElementById('btnManualReload').addEventListener('click', () => {
    loadMasterData();
    showNotification('Data reloaded');
  });

  // Dossier Close Button
  document.getElementById('btnCloseDossier').addEventListener('click', closeSiteDossier);

  // Table Overlay Toggles
  const btnToggleTable = document.getElementById('btnToggleTable');
  const tableOverlay = document.getElementById('tableOverlay');
  const btnCloseTable = document.getElementById('btnCloseTable');
  btnToggleTable.addEventListener('click', () => {
    const isVis = tableOverlay.style.display !== 'none';
    if (!isVis && FortisMobile.isPhone()) {
      closeAllMobileSheets();
      closeSiteDossier();
    }
    tableOverlay.style.display = isVis ? 'none' : 'flex';
    if (!isVis) renderTableData();
  });
  btnCloseTable.addEventListener('click', () => {
    tableOverlay.style.display = 'none';
  });

  // Info Modal
  const infoModal = document.getElementById('infoModalBackdrop');
  document.getElementById('btnInfoModal').addEventListener('click', () => {
    infoModal.style.display = 'flex';
  });
  document.getElementById('btnCloseInfoModal').addEventListener('click', () => {
    infoModal.style.display = 'none';
  });
  infoModal.addEventListener('click', (e) => {
    if (e.target === infoModal) infoModal.style.display = 'none';
  });

  // Share & Download QR Codes Modal
  const qrModal = document.getElementById('qrModalBackdrop');
  const openQrModal = () => {
    if (!qrModal) return;
    closeAllMobileSheets();
    const exportBtnEl = document.getElementById('btnExportMenu');
    if (exportBtnEl && exportBtnEl.parentElement) exportBtnEl.parentElement.classList.remove('open');
    qrModal.style.display = 'flex';
  };
  const btnQrModal = document.getElementById('btnQrModal');
  if (btnQrModal) btnQrModal.addEventListener('click', openQrModal);
  const btnOpenQrFromExport = document.getElementById('btnOpenQrFromExport');
  if (btnOpenQrFromExport) {
    btnOpenQrFromExport.addEventListener('click', (e) => {
      e.preventDefault();
      openQrModal();
    });
  }
  const btnCloseQrModal = document.getElementById('btnCloseQrModal');
  if (btnCloseQrModal && qrModal) {
    btnCloseQrModal.addEventListener('click', () => {
      qrModal.style.display = 'none';
    });
  }
  if (qrModal) {
    qrModal.addEventListener('click', (e) => {
      if (e.target === qrModal) qrModal.style.display = 'none';
    });
  }

  const btnCopySiteUrl = document.getElementById('btnCopySiteUrl');
  if (btnCopySiteUrl) {
    btnCopySiteUrl.addEventListener('click', async () => {
      const urlText = document.getElementById('qrShareUrlText')?.textContent?.trim() || 'https://fortis.marcojorgensen.com';
      try {
        await navigator.clipboard.writeText(urlText);
        showNotification('Site link copied to clipboard');
      } catch (err) {
        showNotification(urlText);
      }
    });
  }

  document.querySelectorAll('[data-qr-png]').forEach(btn => {
    btn.addEventListener('click', () => {
      const svgPath = btn.getAttribute('data-qr-png');
      const pngName = btn.getAttribute('data-qr-name') || 'fortis-cemeteries-qr.png';
      downloadQrAsPng(svgPath, pngName);
    });
  });
}

function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function injectPngDpi(pngBuffer, dpi) {
  const src = new Uint8Array(pngBuffer);
  // Insert a 21-byte pHYs chunk immediately after the 8-byte PNG signature + 25-byte IHDR chunk
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9); // payload length
  chunk[4] = 0x70; chunk[5] = 0x48; chunk[6] = 0x59; chunk[7] = 0x73; // "pHYs"
  view.setUint32(8, ppm);  // pixels per meter X
  view.setUint32(12, ppm); // pixels per meter Y
  chunk[16] = 1;           // unit = meters
  view.setUint32(17, crc32Bytes(chunk.subarray(4, 17)));

  const out = new Uint8Array(src.length + chunk.length);
  out.set(src.subarray(0, 33), 0);
  out.set(chunk, 33);
  out.set(src.subarray(33), 33 + chunk.length);
  return new Blob([out], { type: 'image/png' });
}

async function downloadQrAsPng(svgPath, filename) {
  try {
    const dpi = 600;
    const size = 2400; // 4 in × 600 DPI (double the 300 DPI print standard)
    showNotification(`Rendering ${dpi} DPI PNG…`);
    const res = await fetch(svgPath);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const svgText = await res.text();
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const blobUrl = URL.createObjectURL(svgBlob);

    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = blobUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, size, size);
    URL.revokeObjectURL(blobUrl);

    canvas.toBlob(async (pngBlob) => {
      if (!pngBlob) {
        showNotification('Could not render PNG — try the SVG download.');
        return;
      }
      const buf = await pngBlob.arrayBuffer();
      const dpiBlob = injectPngDpi(buf, dpi);
      downloadBlob(dpiBlob, filename);
    }, 'image/png');
  } catch (err) {
    console.error('QR PNG render error:', err);
    showNotification('Could not render PNG — try the SVG download.');
  }
}

function fitMapToFilteredSites() {
  if (!map || state.filteredSites.length === 0) return;
  const bounds = new maplibregl.LngLatBounds();
  let count = 0;
  state.filteredSites.forEach(s => {
    const lat = parseFloat(s.wgs84_latitude);
    const lon = parseFloat(s.wgs84_longitude);
    if (!isNaN(lat) && !isNaN(lon) && lat > 54.0 && lon > 14.0) {
      bounds.extend([lon, lat]);
      count++;
    }
  });
  if (count > 0) {
    if (FortisMobile.isPhone()) {
      map.fitBounds(bounds, {
        padding: { top: 72, bottom: 96, left: 28, right: 28 },
        duration: 900
      });
    } else {
      map.fitBounds(bounds, { padding: 80, duration: 1500 });
    }
  }
}

function showNotification(msg) {
  let toast = document.getElementById('appToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'appToast';
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: linear-gradient(135deg, rgba(20, 60, 44, 0.94), rgba(12, 36, 26, 0.96));
      backdrop-filter: blur(20px);
      border: 1px solid rgba(52, 211, 153, 0.35);
      box-shadow: 0 10px 30px rgba(4, 20, 14, 0.5);
      color: #f0fdf4;
      padding: 12px 18px;
      border-radius: 12px;
      font-size: 13px;
      font-weight: 500;
      z-index: 9999;
      display: flex;
      align-items: center;
      gap: 10px;
      transition: opacity 0.3s ease, transform 0.3s ease;
    `;
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<i class="fa-solid fa-circle-check text-emerald"></i> ${msg}`;
  toast.style.opacity = '1';
  toast.style.transform = 'translateY(0)';
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
  }, 3500);
}
