/* =====================================================================
   Monitor Forestal SIV — Lógica principal (HTML/CSS/JS puro)
   Municipio de San Ignacio de Velasco, Bolivia
   Sin build steps — Listo para GitHub Pages y Telegram Mini App
   ===================================================================== */

(() => {
  "use strict";

  /* -------------------------------------------------------------------
     1. CONFIGURACIÓN GENERAL (Editar GEOJSON_PATH si cambia el nombre)
     ------------------------------------------------------------------- */
  const GEOJSON_PATH = "./data/municipio.geojson";

  const BBOX = {
    west: -62.142765,
    south: -16.753667,
    east: -59.531736,
    north: -13.450386,
  };

  // Punto de referencia inicial (centro urbano de San Ignacio de Velasco)
  const DEFAULT_POINT = {
    lat: -16.3736,
    lon: -60.96,
    label: "Ref.: SIV centro",
  };

  const BOT_OFFSET_MS = -4 * 60 * 60 * 1000; // UTC-4 fijo (Bolivia sin horario de verano)
  const DAY_MS = 24 * 60 * 60 * 1000;

  // Fuentes NRT de NASA FIRMS (se consultan en paralelo)
  const FIRMS_SOURCES = [
    "VIIRS_SNPP_NRT",
    "VIIRS_NOAA20_NRT",
    "VIIRS_NOAA21_NRT",
    "MODIS_NRT",
  ];
  const FIRMS_DAY_RANGE = 5; // Cubre holgadamente D-3 00:00 BOT hasta Hoy 23:59 BOT

  // Claves de localStorage (NO hay ninguna API key hardcodeada)
  const LS_KEYS = {
    firmsKey: "siv_firms_map_key",
    owmKey: "siv_owm_api_key",
    firmsCache: "siv_firms_cache_v1",
  };

  /* -------------------------------------------------------------------
     2. ESTADO GLOBAL
     ------------------------------------------------------------------- */
  const state = {
    scope: "ae",               // "ae" | "bbox"
    minConfidence: 0,          // 0 | 30 | 50 | 75 | 90
    colorMode: "temp",         // "temp" | "frp"
    showBuffers: true,
    radarOpacity: 0.6,
    showRainViewer: true,
    showOWM: false,

    pinMode: false,
    analysisPoint: { ...DEFAULT_POINT },

    geoJsonLoaded: false,
    aeRawGeoJson: null,
    aePolygons: [],            // Features Polygon/MultiPolygon para Turf

    allFires: [],              // Todos los focos cargados + caché (últimos 6 días)
    weatherData: null,
    airData: null,
    radarMeta: null,

    // Reproductor temporal
    playerMode: "all",         // "all" | "hourly"
    playerHour: 23,            // 0..23 BOT
    playTimer: null,

    // Objetos de Leaflet / Chart.js
    map: null,
    layers: {
      boundary: null,
      mask: null,
      bboxRect: null,
      rainViewer: null,
      owm: null,
      buffers: null,
      fires: null,
      userMarker: null,
    },
    chart: null,
    isRefreshing: false,
  };

  /* -------------------------------------------------------------------
     3. REFERENCIAS AL DOM
     ------------------------------------------------------------------- */
  const el = {
    btnRefresh: document.getElementById("btn-refresh"),
    btnSettings: document.getElementById("btn-settings"),
    settingsDot: document.getElementById("settings-dot"),

    curTemp: document.getElementById("cur-temp"),
    curPrecip: document.getElementById("cur-precip"),
    curWind: document.getElementById("cur-wind"),
    lastUpdated: document.getElementById("last-updated"),
    activePointBadge: document.getElementById("active-point-badge"),

    alertStack: document.getElementById("alert-stack"),

    scopeAe: document.getElementById("scope-ae"),
    scopeBbox: document.getElementById("scope-bbox"),
    kpiCount: document.getElementById("kpi-count"),
    kpiOutsideWrap: document.getElementById("kpi-outside-wrap"),
    kpiOutside: document.getElementById("kpi-outside"),

    confidenceSelect: document.getElementById("confidence-select"),
    colorTemp: document.getElementById("color-temp"),
    colorFrp: document.getElementById("color-frp"),
    btnLocate: document.getElementById("btn-locate"),
    btnPinMode: document.getElementById("btn-pin-mode"),
    btnBuffers: document.getElementById("btn-buffers"),

    toggleRainViewer: document.getElementById("toggle-rainviewer"),
    toggleOwm: document.getElementById("toggle-owm"),
    owmToggleWrap: document.getElementById("owm-toggle-wrap"),
    radarOpacity: document.getElementById("radar-opacity"),
    radarOpacityVal: document.getElementById("radar-opacity-val"),
    radarTimeLabel: document.getElementById("radar-time-label"),

    mapDiv: document.getElementById("map"),
    pinBanner: document.getElementById("pin-banner"),
    btnCancelPin: document.getElementById("btn-cancel-pin"),

    fireLegendTitle: document.getElementById("fire-legend-title"),
    fireLegendBar: document.getElementById("fire-legend-bar"),
    fireLegendLabels: document.getElementById("fire-legend-labels"),

    btnPlay: document.getElementById("btn-play"),
    iconPlay: document.getElementById("icon-play"),
    iconPause: document.getElementById("icon-pause"),
    timeSlider: document.getElementById("time-slider"),
    playerHourLabel: document.getElementById("player-hour-label"),
    btnPlayerAll: document.getElementById("btn-player-all"),

    tableHourlyBody: document.getElementById("table-hourly-body"),
    tableIntensityBody: document.getElementById("table-intensity-body"),

    weatherCoordsLabel: document.getElementById("weather-coords-label"),
    wxDew: document.getElementById("wx-dew"),
    wxPressure: document.getElementById("wx-pressure"),
    wxElev: document.getElementById("wx-elev"),
    wxUv: document.getElementById("wx-uv"),
    wxUvSub: document.getElementById("wx-uv-sub"),
    wxClouds: document.getElementById("wx-clouds"),
    wxVisibility: document.getElementById("wx-visibility"),
    wxSunrise: document.getElementById("wx-sunrise"),
    wxSunset: document.getElementById("wx-sunset"),
    wxAqi: document.getElementById("wx-aqi"),
    wxAqiBadge: document.getElementById("wx-aqi-badge"),
    wxAqiSub: document.getElementById("wx-aqi-sub"),

    settingsModal: document.getElementById("settings-modal"),
    settingsForm: document.getElementById("settings-form"),
    inputFirmsKey: document.getElementById("input-firms-key"),
    inputOwmKey: document.getElementById("input-owm-key"),
    btnCloseModal: document.getElementById("btn-close-modal"),
    btnCancelModal: document.getElementById("btn-cancel-modal"),
    btnClearKeys: document.getElementById("btn-clear-keys"),

    toast: document.getElementById("toast"),
  };

  /* -------------------------------------------------------------------
     4. UTILIDADES DE SEGURIDAD, ALMACENAMIENTO Y TIEMPO (BOT / UTC-4)
     ------------------------------------------------------------------- */
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Sin almacenamiento disponible (modo restringido)
    }
  }

  function safeStorageRemove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignorar
    }
  }

  function getKeys() {
    return {
      firmsKey: safeStorageGet(LS_KEYS.firmsKey).trim(),
      owmKey: safeStorageGet(LS_KEYS.owmKey).trim(),
    };
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  /** Convierte un timestamp epoch (ms) a componentes en hora BOT (UTC-4). */
  function toBotParts(utcMs) {
    const d = new Date(utcMs + BOT_OFFSET_MS);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const second = d.getUTCSeconds();
    const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
    const roundedHour = minute >= 30 ? (hour + 1) % 24 : hour;

    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
      dateKey,
      shortDate: `${pad2(day)}/${pad2(month)}`,
      hhmm: `${pad2(hour)}:${pad2(minute)}`,
      hhmmss: `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
      roundedHour,
      roundedLabel: `${pad2(roundedHour)}:00 BOT`,
    };
  }

  function getBotDayKeyOffset(daysOffset, baseUtcMs = Date.now()) {
    const p = toBotParts(baseUtcMs);
    const shifted = Date.UTC(p.year, p.month - 1, p.day + daysOffset, 12, 0, 0) - BOT_OFFSET_MS;
    return toBotParts(shifted);
  }

  function degToCardinalEs(deg) {
    if (typeof deg !== "number" || !Number.isFinite(deg)) return "--";
    const dirs = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
    const normalized = ((deg % 360) + 360) % 360;
    return dirs[Math.round(normalized / 45) % 8];
  }

  function formatNumber(val, decimals = 1) {
    if (typeof val !== "number" || !Number.isFinite(val)) return "--";
    return val.toFixed(decimals);
  }

  /* Toast y alertas */
  let toastTimer = null;
  function showToast(msg, duration = 3000) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), duration);
  }

  function renderAlerts(alerts) {
    el.alertStack.innerHTML = "";
    for (const a of alerts) {
      const box = document.createElement("div");
      box.className = `alert-box ${a.type || "info"}`;
      const text = document.createElement("div");
      text.innerHTML = a.html;
      box.appendChild(text);
      if (a.actionLabel && typeof a.onAction === "function") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "alert-action";
        btn.textContent = a.actionLabel;
        btn.addEventListener("click", a.onAction);
        box.appendChild(btn);
      }
      el.alertStack.appendChild(box);
    }
  }

  const runtimeAlerts = new Map();
  function setAlert(id, alertObj) {
    if (!alertObj) {
      runtimeAlerts.delete(id);
    } else {
      runtimeAlerts.set(id, alertObj);
    }
    renderAlerts(Array.from(runtimeAlerts.values()));
  }

  /* -------------------------------------------------------------------
     5. NORMALIZACIÓN DE CONFIABILIDAD, COLORES Y BUFFERS
     ------------------------------------------------------------------- */
  /**
   * Unifica confiabilidad de MODIS (0-100) y VIIRS ('l'/'n'/'h' o numérico)
   * a una escala porcentual comparable (0-100).
   */
  function normalizeConfidence(rawValue) {
    const rawStr = String(rawValue ?? "").trim();
    if (!rawStr) return { pct: 0, raw: "N/D" };

    const lower = rawStr.toLowerCase();
    if (lower === "l" || lower === "low") return { pct: 25, raw: rawStr };
    if (lower === "n" || lower === "nominal") return { pct: 60, raw: rawStr };
    if (lower === "h" || lower === "high") return { pct: 90, raw: rawStr };

    const num = Number(rawStr);
    if (Number.isFinite(num)) {
      const clamped = Math.max(0, Math.min(100, Math.round(num)));
      return { pct: clamped, raw: rawStr };
    }
    return { pct: 0, raw: rawStr };
  }

  function lerpColor(hexA, hexB, t) {
    const clamped = Math.max(0, Math.min(1, t));
    const a = parseInt(hexA.slice(1), 16);
    const b = parseInt(hexB.slice(1), 16);
    const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * clamped);
    const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * clamped);
    const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * clamped);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  function getTempColor(tempC) {
    if (tempC < 35) return lerpColor("#FDE047", "#FACC15", (tempC - 20) / 15);
    if (tempC < 50) return lerpColor("#FACC15", "#F97316", (tempC - 35) / 15);
    if (tempC < 70) return lerpColor("#F97316", "#EF4444", (tempC - 50) / 20);
    return lerpColor("#EF4444", "#E11D8C", (tempC - 70) / 30);
  }

  function getFrpColor(frpMw) {
    // Escala logarítmica para evitar saturación por pocos picos extremos
    const logVal = Math.log10(Math.max(0.5, frpMw || 0.5));
    const minLog = Math.log10(0.5);   // ~ -0.30
    const maxLog = Math.log10(150);   // ~ 2.18
    const t = Math.max(0, Math.min(1, (logVal - minLog) / (maxLog - minLog)));
    if (t < 0.35) return lerpColor("#FDE047", "#FB923C", t / 0.35);
    if (t < 0.68) return lerpColor("#FB923C", "#EF4444", (t - 0.35) / 0.33);
    return lerpColor("#EF4444", "#C026D3", (t - 0.68) / 0.32);
  }

  function getFireColor(fire) {
    return state.colorMode === "frp" ? getFrpColor(fire.frp) : getTempColor(fire.tempC);
  }

  function getBufferRadiusMeters(tempC) {
    if (tempC < 35) return 2000;
    if (tempC < 50) return 5000;
    if (tempC < 70) return 10000;
    return 15000;
  }

  function getTempCategory(tempC) {
    if (tempC < 35) return { label: "Bajo", cls: "lvl-low", km: 2 };
    if (tempC < 50) return { label: "Moderado", cls: "lvl-mod", km: 5 };
    if (tempC < 70) return { label: "Alto", cls: "lvl-high", km: 10 };
    return { label: "Extremo", cls: "lvl-ext", km: 15 };
  }

  function isInsideBbox(lon, lat) {
    return (
      lon >= BBOX.west &&
      lon <= BBOX.east &&
      lat >= BBOX.south &&
      lat <= BBOX.north
    );
  }

  function isInsideAE(lon, lat) {
    if (!state.aePolygons.length || typeof turf === "undefined") {
      return isInsideBbox(lon, lat);
    }
    const pt = turf.point([lon, lat]);
    for (const poly of state.aePolygons) {
      try {
        if (turf.booleanPointInPolygon(pt, poly)) return true;
      } catch {
        // Ignorar geometría puntual inválida
      }
    }
    return false;
  }

  function recomputeInsideAE() {
    for (const f of state.allFires) {
      f.insideAE = isInsideAE(f.lon, f.lat);
    }
  }

  /* -------------------------------------------------------------------
     6. INICIALIZACIÓN DE TELEGRAM WEBAPP
     ------------------------------------------------------------------- */
  function initTelegramWebApp() {
    try {
      const tg = window.Telegram && window.Telegram.WebApp;
      if (!tg) return;
      tg.ready();
      tg.expand();
      if (typeof tg.setHeaderColor === "function") tg.setHeaderColor("#0F1419");
      if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor("#0F1419");
    } catch {
      // Fuera de Telegram: continuar normalmente
    }
  }

  /* -------------------------------------------------------------------
     7. MAPA INTERACTIVO (LEAFLET) Y CAPAS BASE
     ------------------------------------------------------------------- */
  function initMap() {
    state.map = L.map("map", {
      zoomControl: true,
      preferCanvas: true,
      minZoom: 4,
      maxZoom: 18,
    });

    const baseDark = L.tileLayer(
      "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
      {
        attribution: "&copy; OpenStreetMap &copy; CARTO",
        subdomains: "abcd",
        maxZoom: 19,
      }
    );

    const baseGoogleHybrid = L.tileLayer(
      "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      {
        attribution: "&copy; Google Satellite",
        maxZoom: 20,
      }
    );

    const baseOsm = L.tileLayer(
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }
    );

    const baseGoogleTerrain = L.tileLayer(
      "https://mt1.google.com/vt/lyrs=p&x={x}&y={y}&z={z}",
      {
        attribution: "&copy; Google Terrain",
        maxZoom: 20,
      }
    );

    baseDark.addTo(state.map);

    const baseMaps = {
      "Oscuro (CartoDB)": baseDark,
      "Google Satélite + Vías": baseGoogleHybrid,
      "OpenStreetMap (OSM)": baseOsm,
      "Google Terreno": baseGoogleTerrain,
    };

    L.control.layers(baseMaps, null, { position: "topright", collapsed: true }).addTo(state.map);

    // Grupos de capas
    state.layers.buffers = L.layerGroup().addTo(state.map);
    state.layers.fires = L.layerGroup().addTo(state.map);

    // Rectángulo de Bounding Box (visible en modo caja)
    state.layers.bboxRect = L.rectangle(
      [
        [BBOX.south, BBOX.west],
        [BBOX.north, BBOX.east],
      ],
      {
        color: "#64748B",
        weight: 1.5,
        dashArray: "6 6",
        fill: false,
        interactive: false,
      }
    );

    state.map.fitBounds([
      [BBOX.south, BBOX.west],
      [BBOX.north, BBOX.east],
    ], { padding: [16, 16] });

    // Clic en el mapa para "Fijar Punto"
    state.map.on("click", (evt) => {
      if (!state.pinMode) return;
      const { lat, lng } = evt.latlng;
      setPinMode(false);
      setAnalysisPoint(lat, lng, "Punto fijado");
      showToast(`Punto fijado: ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      refreshWeatherAndAir();
    });

    renderUserWindMarker();
  }

  /* Carga del límite municipal GeoJSON */
  async function loadMunicipalGeoJson() {
    try {
      const resp = await fetch(GEOJSON_PATH, { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const raw = await resp.json();
      const features = extractPolygonFeatures(raw);
      if (!features.length) {
        throw new Error("El GeoJSON no contiene geometrías Polygon o MultiPolygon.");
      }

      state.aeRawGeoJson = raw;
      state.aePolygons = features;
      state.geoJsonLoaded = true;
      setAlert("geojson", null);

      buildBoundaryAndMaskLayers(features);
      recomputeInsideAE();
      updateScopeLayers();
      fitMapToScope();
    } catch (err) {
      state.geoJsonLoaded = false;
      state.aePolygons = [];
      setAlert("geojson", {
        type: "warn",
        html: `<strong>Límite municipal no encontrado:</strong> no se pudo cargar <code>${escapeHtml(GEOJSON_PATH)}</code> (${escapeHtml(err.message)}). Coloca el archivo GeoJSON en WGS84 (<code>EPSG:4326</code>) o edita <code>GEOJSON_PATH</code> en <code>app.js</code>. Mientras tanto, el modo AE usa el Bounding Box.`,
      });
      updateScopeLayers();
    }
  }

  function extractPolygonFeatures(geojson) {
    if (!geojson) return [];
    const list = [];
    const pushFeature = (geom, props = {}) => {
      if (!geom) return;
      if (geom.type === "Polygon" || geom.type === "MultiPolygon") {
        list.push({ type: "Feature", properties: props, geometry: geom });
      }
    };

    if (geojson.type === "FeatureCollection" && Array.isArray(geojson.features)) {
      for (const f of geojson.features) {
        pushFeature(f.geometry, f.properties || {});
      }
    } else if (geojson.type === "Feature") {
      pushFeature(geojson.geometry, geojson.properties || {});
    } else {
      pushFeature(geojson);
    }
    return list;
  }

  function buildBoundaryAndMaskLayers(features) {
    if (state.layers.boundary) state.map.removeLayer(state.layers.boundary);
    if (state.layers.mask) state.map.removeLayer(state.layers.mask);

    // Contorno municipal en ámbar/naranja
    state.layers.boundary = L.geoJSON(
      { type: "FeatureCollection", features },
      {
        interactive: false,
        style: {
          color: "#F59E0B",
          weight: 2.3,
          opacity: 0.95,
          fill: false,
        },
      }
    );

    // Máscara exterior semitransparente suave (polígono mundial con huecos en AE)
    const worldRing = [
      [90, -180],
      [90, 180],
      [-90, 180],
      [-90, -180],
    ];
    const holes = [];
    for (const f of features) {
      const g = f.geometry;
      if (g.type === "Polygon" && g.coordinates && g.coordinates[0]) {
        holes.push(g.coordinates[0].map(([lon, lat]) => [lat, lon]));
      } else if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
        for (const polyCoords of g.coordinates) {
          if (polyCoords && polyCoords[0]) {
            holes.push(polyCoords[0].map(([lon, lat]) => [lat, lon]));
          }
        }
      }
    }

    state.layers.mask = L.polygon([worldRing, ...holes], {
      stroke: false,
      fillColor: "#060A0E",
      fillOpacity: 0.56,
      interactive: false,
    });
  }

  function updateScopeLayers() {
    if (state.layers.boundary) {
      if (!state.map.hasLayer(state.layers.boundary)) {
        state.layers.boundary.addTo(state.map);
      }
    }

    if (state.scope === "ae") {
      if (state.layers.mask && !state.map.hasLayer(state.layers.mask)) {
        state.layers.mask.addTo(state.map);
      }
      if (state.map.hasLayer(state.layers.bboxRect)) {
        state.map.removeLayer(state.layers.bboxRect);
      }
    } else {
      if (state.layers.mask && state.map.hasLayer(state.layers.mask)) {
        state.map.removeLayer(state.layers.mask);
      }
      if (!state.map.hasLayer(state.layers.bboxRect)) {
        state.layers.bboxRect.addTo(state.map);
      }
    }
  }

  function fitMapToScope() {
    if (state.scope === "ae" && state.layers.boundary) {
      const b = state.layers.boundary.getBounds();
      if (b.isValid()) {
        state.map.fitBounds(b, { padding: [20, 20] });
        return;
      }
    }
    state.map.fitBounds(
      [
        [BBOX.south, BBOX.west],
        [BBOX.north, BBOX.east],
      ],
      { padding: [16, 16] }
    );
  }

  /* -------------------------------------------------------------------
     8. MARCADOR DE UBICACIÓN + INDICADOR DE VIENTO (ESTILO EXACTO)
     ------------------------------------------------------------------- */
  function renderUserWindMarker() {
    if (!state.map) return;
    if (state.layers.userMarker) {
      state.map.removeLayer(state.layers.userMarker);
    }

    const cur = state.weatherData && state.weatherData.current;
    const speed = cur && Number.isFinite(cur.wind_speed_10m) ? Math.round(cur.wind_speed_10m) : null;
    const dirFrom = cur && Number.isFinite(cur.wind_direction_10m) ? cur.wind_direction_10m : null;
    const cardinal = dirFrom !== null ? degToCardinalEs(dirFrom) : "--";
    const speedText = speed !== null ? `${speed} km/h ${cardinal}` : `-- km/h`;

    // Meteorológico: dirFrom = desde dónde viene el viento.
    // Flecha: apunta hacia dónde VA el viento (+180°).
    const arrowDeg = dirFrom !== null ? (dirFrom + 180) % 360 : null;
    const arrowHtml =
      arrowDeg !== null
        ? `<div class="wind-arrow-rotator" style="transform: rotate(${arrowDeg}deg);" aria-hidden="true">
             <svg class="wind-arrow-svg" viewBox="0 0 20 22" fill="none">
               <path d="M10 1L18.5 19L10 14.5L1.5 19L10 1Z" fill="#FACC15" stroke="#92400E" stroke-width="1.2" stroke-linejoin="round" />
             </svg>
           </div>`
        : "";

    const icon = L.divIcon({
      className: "wind-marker-div",
      iconSize: [112, 98],
      iconAnchor: [56, 29], // Anclado exactamente al centro del punto cian
      html: `
        <div class="wind-marker-root" title="${escapeHtml(state.analysisPoint.label)} — Viento ${escapeHtml(speedText)}">
          <div class="wind-halo-wrap">
            <div class="wind-halo"></div>
            ${arrowHtml}
            <div class="wind-dot"></div>
          </div>
          <div class="wind-pill">${escapeHtml(speedText)}</div>
        </div>
      `,
    });

    state.layers.userMarker = L.marker(
      [state.analysisPoint.lat, state.analysisPoint.lon],
      { icon, zIndexOffset: 800 }
    ).addTo(state.map);

    state.layers.userMarker.bindPopup(`
      <div class="fire-popup">
        <div class="fire-popup-head">
          <span class="fire-popup-title">${escapeHtml(state.analysisPoint.label)}</span>
          <span class="popup-badge" style="border-color:rgba(34,211,238,0.5);color:#67E8F9;background:rgba(34,211,238,0.12);">Análisis</span>
        </div>
        <dl class="fire-popup-grid">
          <dt>Coordenadas</dt><dd>${state.analysisPoint.lat.toFixed(4)}, ${state.analysisPoint.lon.toFixed(4)}</dd>
          <dt>Viento actual</dt><dd>${escapeHtml(speedText)}</dd>
          <dt>Dirección flecha</dt><dd>${arrowDeg !== null ? `${Math.round(arrowDeg)}° (hacia donde va)` : "N/D"}</dd>
        </dl>
      </div>
    `);
  }

  function setAnalysisPoint(lat, lon, label) {
    state.analysisPoint = { lat, lon, label };
    el.activePointBadge.textContent = label;
    el.weatherCoordsLabel.textContent = `Punto de análisis: ${lat.toFixed(4)}, ${lon.toFixed(4)} · Open-Meteo`;
    renderUserWindMarker();
  }

  function setPinMode(active) {
    state.pinMode = active;
    el.btnPinMode.classList.toggle("pin-active", active);
    el.pinBanner.classList.toggle("hidden", !active);
    el.mapDiv.classList.toggle("pin-cursor", active);
  }

  /* -------------------------------------------------------------------
     9. RADAR DE LLUVIA (RAINVIEWER + OPCIONAL OPENWEATHERMAP)
     ------------------------------------------------------------------- */
  async function loadRainViewer() {
    try {
      const resp = await fetch("https://api.rainviewer.com/public/weather-maps.json", {
        cache: "no-store",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const past = (data.radar && data.radar.past) || [];
      if (!past.length) {
        el.radarTimeLabel.textContent = "Radar: sin frames recientes";
        return;
      }

      const latest = past[past.length - 1];
      state.radarMeta = {
        host: data.host || "https://tilecache.rainviewer.com",
        path: latest.path,
        time: latest.time,
      };

      const p = toBotParts(latest.time * 1000);
      el.radarTimeLabel.textContent = `Radar: ${p.shortDate} ${p.hhmm} BOT`;

      applyPrecipitationLayers();
    } catch (err) {
      el.radarTimeLabel.textContent = "Radar: no disponible";
      console.warn("RainViewer error:", err);
    }
  }

  function applyPrecipitationLayers() {
    const { owmKey } = getKeys();

    // Actualizar estado del control OWM
    const hasOwm = Boolean(owmKey);
    el.toggleOwm.disabled = !hasOwm;
    el.owmToggleWrap.classList.toggle("disabled", !hasOwm);
    if (!hasOwm) {
      state.showOWM = false;
      el.toggleOwm.checked = false;
    }

    // RainViewer
    if (state.layers.rainViewer) {
      state.map.removeLayer(state.layers.rainViewer);
      state.layers.rainViewer = null;
    }
    if (state.showRainViewer && state.radarMeta) {
      // Esquema 2 (Universal Blue) con maxNativeZoom 7 y tiles 512px (zoomOffset -1)
      const tileUrl = `${state.radarMeta.host}${state.radarMeta.path}/512/{z}/{x}/{y}/2/1_1.png`;
      state.layers.rainViewer = L.tileLayer(tileUrl, {
        tileSize: 512,
        zoomOffset: -1,
        maxNativeZoom: 7,
        maxZoom: 18,
        opacity: state.radarOpacity,
        zIndex: 250,
        attribution: "RainViewer",
      }).addTo(state.map);
    }

    // OWM precipitación (opcional)
    if (state.layers.owm) {
      state.map.removeLayer(state.layers.owm);
      state.layers.owm = null;
    }
    if (state.showOWM && hasOwm) {
      const owmUrl = `https://tile.openweathermap.org/map/precipitation_new/{z}/{x}/{y}.png?appid=${encodeURIComponent(owmKey)}`;
      state.layers.owm = L.tileLayer(owmUrl, {
        opacity: state.radarOpacity,
        maxZoom: 18,
        zIndex: 260,
        attribution: "OpenWeatherMap",
      }).addTo(state.map);
    }
  }

  /* -------------------------------------------------------------------
     10. NASA FIRMS (MULTI-SENSOR NRT + CACHÉ LOCAL)
     ------------------------------------------------------------------- */
  function loadCachedFires() {
    try {
      const raw = safeStorageGet(LS_KEYS.firmsCache);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      const cutoff = Date.now() - 6 * DAY_MS;
      return arr.filter((f) => f && Number.isFinite(f.utcMs) && f.utcMs >= cutoff);
    } catch {
      return [];
    }
  }

  function saveCachedFires(fires) {
    const cutoff = Date.now() - 6 * DAY_MS;
    const trimmed = fires.filter((f) => f.utcMs >= cutoff).slice(-4000);
    safeStorageSet(LS_KEYS.firmsCache, JSON.stringify(trimmed));
  }

  function parseFirmsCsv(csvText, sourceName) {
    const lines = csvText.trim().split(/\r?\n/);
    if (lines.length < 2) return [];
    const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
    const idx = (name) => headers.indexOf(name);

    const iLat = idx("latitude");
    const iLon = idx("longitude");
    const iBrightTi4 = idx("bright_ti4");
    const iBright = idx("brightness");
    const iDate = idx("acq_date");
    const iTime = idx("acq_time");
    const iSat = idx("satellite");
    const iInst = idx("instrument");
    const iConf = idx("confidence");
    const iFrp = idx("frp");
    const iDn = idx("daynight");

    if (iLat === -1 || iLon === -1 || iDate === -1 || iTime === -1) return [];

    const results = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = line.split(",");
      const lat = Number(cols[iLat]);
      const lon = Number(cols[iLon]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (!isInsideBbox(lon, lat)) continue;

      const dateStr = (cols[iDate] || "").trim();
      const timeStr = (cols[iTime] || "").trim().padStart(4, "0");
      const hh = timeStr.slice(0, 2);
      const mm = timeStr.slice(2, 4);
      const utcMs = Date.parse(`${dateStr}T${hh}:${mm}:00Z`);
      if (!Number.isFinite(utcMs)) continue;

      const brightK = Number(
        iBrightTi4 !== -1 && cols[iBrightTi4] !== ""
          ? cols[iBrightTi4]
          : iBright !== -1
            ? cols[iBright]
            : NaN
      );
      const tempC = Number.isFinite(brightK) ? brightK - 273.15 : 30;
      const frp = iFrp !== -1 && Number.isFinite(Number(cols[iFrp])) ? Number(cols[iFrp]) : 0;
      const conf = normalizeConfidence(iConf !== -1 ? cols[iConf] : "");
      const satellite = iSat !== -1 ? (cols[iSat] || "").trim() : "";
      const instrument = iInst !== -1 ? (cols[iInst] || "").trim() : sourceName.split("_")[0];
      const daynight = iDn !== -1 ? (cols[iDn] || "").trim().toUpperCase() : "";

      const id = `${lat.toFixed(4)}|${lon.toFixed(4)}|${dateStr}|${timeStr}|${satellite}|${instrument}`;

      results.push({
        id,
        lat,
        lon,
        tempC: Math.round(tempC * 10) / 10,
        brightK: Number.isFinite(brightK) ? Math.round(brightK * 10) / 10 : null,
        frp: Math.round(frp * 10) / 10,
        confidencePct: conf.pct,
        confidenceRaw: conf.raw,
        satellite,
        instrument,
        source: sourceName,
        daynight,
        utcMs,
        insideAE: false,
      });
    }
    return results;
  }

  function mergeFires(existing, incoming) {
    const map = new Map();
    for (const f of existing) map.set(f.id, f);
    for (const f of incoming) map.set(f.id, f);
    const merged = Array.from(map.values());
    merged.sort((a, b) => a.utcMs - b.utcMs);
    return merged;
  }

  async function fetchFirmsData() {
    const { firmsKey } = getKeys();
    const cached = loadCachedFires();

    if (!firmsKey) {
      el.settingsDot.classList.remove("hidden");
      setAlert("firms-key", {
        type: "info",
        html: `<strong>Configura tu FIRMS MAP_KEY:</strong> la meteorología y el radar funcionan en vivo. Ingresa tu clave de NASA FIRMS para visualizar focos de calor.`,
        actionLabel: "Configurar",
        onAction: openSettingsModal,
      });
      state.allFires = cached;
      recomputeInsideAE();
      return;
    }

    el.settingsDot.classList.add("hidden");
    setAlert("firms-key", null);

    const bboxParam = `${BBOX.west},${BBOX.south},${BBOX.east},${BBOX.north}`;
    const requests = FIRMS_SOURCES.map(async (src) => {
      const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(firmsKey)}/${src}/${bboxParam}/${FIRMS_DAY_RANGE}`;
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) {
        if (resp.status === 401 || resp.status === 403) {
          throw new Error("AUTH_INVALID");
        }
        throw new Error(`${src}: HTTP ${resp.status}`);
      }
      const text = await resp.text();
      if (/invalid\s+map_key/i.test(text) || /exceeded.*limit/i.test(text)) {
        throw new Error(text.trim().slice(0, 120));
      }
      return parseFirmsCsv(text, src);
    });

    const settled = await Promise.allSettled(requests);
    const fresh = [];
    const errors = [];

    for (const res of settled) {
      if (res.status === "fulfilled") {
        fresh.push(...res.value);
      } else {
        errors.push(res.reason ? res.reason.message : "Error de red");
      }
    }

    if (errors.length === FIRMS_SOURCES.length) {
      const isAuth = errors.some((m) => m === "AUTH_INVALID" || /invalid\s+map_key/i.test(m));
      setAlert("firms-error", {
        type: "error",
        html: isAuth
          ? `<strong>FIRMS MAP_KEY inválida o rechazada.</strong> Verifica tu clave en la configuración.`
          : `<strong>No se pudieron consultar los focos de NASA FIRMS</strong> (${escapeHtml(errors[0])}). Posible error de red/CORS o límite de consultas.`,
        actionLabel: "Revisar clave",
        onAction: openSettingsModal,
      });
      state.allFires = cached;
    } else {
      if (errors.length > 0) {
        setAlert("firms-error", {
          type: "warn",
          html: `<strong>Carga parcial de FIRMS:</strong> algunas fuentes no respondieron (${escapeHtml(errors[0])}).`,
        });
      } else {
        setAlert("firms-error", null);
      }
      state.allFires = mergeFires(cached, fresh);
      saveCachedFires(state.allFires);
    }

    recomputeInsideAE();
  }

  /* -------------------------------------------------------------------
     11. OPEN-METEO (CLIMA ACTUAL, 7 DÍAS Y CALIDAD DEL AIRE)
     ------------------------------------------------------------------- */
  async function refreshWeatherAndAir() {
    const { lat, lon } = state.analysisPoint;
    const weatherUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&timezone=America%2FLa_Paz&wind_speed_unit=kmh&past_days=3&forecast_days=4` +
      `&current=temperature_2m,precipitation,rain,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,dew_point_2m,is_day` +
      `&hourly=visibility,uv_index,dew_point_2m` +
      `&daily=precipitation_sum,temperature_2m_max,temperature_2m_min,uv_index_max,sunrise,sunset,weather_code`;

    const airUrl =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
      `&timezone=America%2FLa_Paz&current=us_aqi,european_aqi,pm2_5,pm10`;

    const [wxRes, aqRes] = await Promise.allSettled([
      fetch(weatherUrl, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
      fetch(airUrl, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
    ]);

    if (wxRes.status === "fulfilled") {
      state.weatherData = wxRes.value;
      setAlert("weather-error", null);
    } else {
      setAlert("weather-error", {
        type: "error",
        html: `<strong>Error al consultar Open-Meteo:</strong> ${escapeHtml(wxRes.reason?.message || "red no disponible")}.`,
      });
    }

    if (aqRes.status === "fulfilled") {
      state.airData = aqRes.value;
    }

    renderStatusStrip();
    renderWeatherCards();
    renderUserWindMarker();
    renderChart();
  }

  function findCurrentHourlyIndex(wx) {
    if (!wx || !wx.hourly || !Array.isArray(wx.hourly.time)) return -1;
    const curTime = wx.current && wx.current.time;
    if (curTime) {
      const hourPrefix = curTime.slice(0, 13); // "YYYY-MM-DDTHH"
      const idx = wx.hourly.time.findIndex((t) => String(t).startsWith(hourPrefix));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function renderStatusStrip() {
    const cur = state.weatherData && state.weatherData.current;
    if (!cur) return;

    el.curTemp.textContent = Number.isFinite(cur.temperature_2m)
      ? `${cur.temperature_2m.toFixed(1)} °C`
      : "-- °C";
    el.curPrecip.textContent = Number.isFinite(cur.precipitation)
      ? `${cur.precipitation.toFixed(1)} mm`
      : "-- mm";

    const windSpeed = Number.isFinite(cur.wind_speed_10m) ? Math.round(cur.wind_speed_10m) : null;
    const windCard = Number.isFinite(cur.wind_direction_10m) ? degToCardinalEs(cur.wind_direction_10m) : "--";
    el.curWind.textContent = windSpeed !== null ? `${windSpeed} km/h ${windCard}` : "-- km/h --";
  }

  function getAqiInfo(aqi) {
    if (!Number.isFinite(aqi)) return { label: "--", cls: "lvl-neutral" };
    if (aqi <= 50) return { label: "Buena", cls: "lvl-good" };
    if (aqi <= 100) return { label: "Moderada", cls: "lvl-low" };
    if (aqi <= 150) return { label: "Sensibles", cls: "lvl-mod" };
    if (aqi <= 200) return { label: "Dañina", cls: "lvl-high" };
    return { label: "Muy dañina", cls: "lvl-ext" };
  }

  function renderWeatherCards() {
    const wx = state.weatherData;
    const aq = state.airData;

    el.weatherCoordsLabel.textContent = `Punto de análisis: ${state.analysisPoint.lat.toFixed(4)}, ${state.analysisPoint.lon.toFixed(4)} · Open-Meteo`;

    if (wx && wx.current) {
      const cur = wx.current;
      const hIdx = findCurrentHourlyIndex(wx);
      const todayKey = toBotParts(Date.now()).dateKey;
      const dIdx = wx.daily && Array.isArray(wx.daily.time)
        ? wx.daily.time.indexOf(todayKey)
        : -1;
      const safeDIdx = dIdx !== -1 ? dIdx : 3;

      const dew = Number.isFinite(cur.dew_point_2m)
        ? cur.dew_point_2m
        : hIdx !== -1
          ? wx.hourly.dew_point_2m[hIdx]
          : null;
      el.wxDew.textContent = Number.isFinite(dew) ? `${dew.toFixed(1)} °C` : "-- °C";

      el.wxPressure.textContent = Number.isFinite(cur.surface_pressure)
        ? `${Math.round(cur.surface_pressure)} hPa`
        : "-- hPa";

      el.wxElev.textContent = Number.isFinite(wx.elevation)
        ? `${Math.round(wx.elevation)} m s.n.m.`
        : "-- m s.n.m.";

      const uvNow = hIdx !== -1 && wx.hourly.uv_index ? wx.hourly.uv_index[hIdx] : null;
      const uvMax = wx.daily && wx.daily.uv_index_max ? wx.daily.uv_index_max[safeDIdx] : null;
      el.wxUv.textContent = Number.isFinite(uvNow) ? uvNow.toFixed(1) : Number.isFinite(uvMax) ? uvMax.toFixed(1) : "--";
      el.wxUvSub.textContent = Number.isFinite(uvMax) ? `Máx. hoy: ${uvMax.toFixed(1)}` : "Actual / máx. día";

      el.wxClouds.textContent = Number.isFinite(cur.cloud_cover) ? `${Math.round(cur.cloud_cover)} %` : "-- %";

      const visM = hIdx !== -1 && wx.hourly.visibility ? wx.hourly.visibility[hIdx] : null;
      el.wxVisibility.textContent = Number.isFinite(visM) ? `${(visM / 1000).toFixed(1)} km` : "-- km";

      const sr = wx.daily && wx.daily.sunrise ? wx.daily.sunrise[safeDIdx] : "";
      const ss = wx.daily && wx.daily.sunset ? wx.daily.sunset[safeDIdx] : "";
      el.wxSunrise.textContent = sr ? `${sr.slice(11, 16)} BOT` : "--:-- BOT";
      el.wxSunset.textContent = ss ? `${ss.slice(11, 16)} BOT` : "--:-- BOT";
    }

    if (aq && aq.current) {
      const usAqi = aq.current.us_aqi;
      const pm25 = aq.current.pm2_5;
      const info = getAqiInfo(usAqi);
      el.wxAqi.textContent = Number.isFinite(usAqi) ? `${Math.round(usAqi)}` : "--";
      el.wxAqiBadge.textContent = info.label;
      el.wxAqiBadge.className = `badge-level ${info.cls}`;
      el.wxAqiSub.textContent = Number.isFinite(pm25)
        ? `US AQI · PM2.5: ${pm25.toFixed(1)} µg/m³`
        : "Open-Meteo Air Quality (US AQI)";
    }
  }

  /* -------------------------------------------------------------------
     12. FILTRADO ESPACIAL / CONFIABILIDAD / TEMPORAL
     ------------------------------------------------------------------- */
  function getFilteredByScopeAndConf() {
    return state.allFires.filter((f) => {
      if (f.confidencePct < state.minConfidence) return false;
      if (state.scope === "ae") return f.insideAE;
      return isInsideBbox(f.lon, f.lat);
    });
  }

  function getLast24hFires(list) {
    const cutoff = Date.now() - DAY_MS;
    return list.filter((f) => f.utcMs >= cutoff && f.utcMs <= Date.now() + 30 * 60 * 1000);
  }

  function getMapVisibleFires() {
    const scoped = getFilteredByScopeAndConf();
    if (state.playerMode === "all") {
      return scoped;
    }
    // Modo reproductor por hora: últimas 24 h hasta la hora activa (redondeada)
    const last24 = getLast24hFires(scoped);
    return last24.filter((f) => {
      const p = toBotParts(f.utcMs);
      return p.roundedHour <= state.playerHour;
    });
  }

  /* -------------------------------------------------------------------
     13. RENDERIZADO DE FOCOS, BUFFERS Y LEYENDA
     ------------------------------------------------------------------- */
  function updateFireLegend() {
    if (state.colorMode === "frp") {
      el.fireLegendTitle.textContent = "POTENCIA FRP (MW, LOG)";
      el.fireLegendBar.className = "fire-gradient-frp";
      el.fireLegendLabels.innerHTML = "<span>0.5</span><span>5</span><span>25</span><span>&gt;150</span>";
    } else {
      el.fireLegendTitle.textContent = "TEMP. BRILLO (°C)";
      el.fireLegendBar.className = "fire-gradient-temp";
      el.fireLegendLabels.innerHTML = "<span>&lt;35°</span><span>50°</span><span>70°</span><span>&gt;90°</span>";
    }
  }

  function renderFiresOnMap() {
    state.layers.buffers.clearLayers();
    state.layers.fires.clearLayers();

    const visible = getMapVisibleFires();
    let outsideCount = 0;

    for (const f of visible) {
      const color = getFireColor(f);
      const isOuter = state.scope === "bbox" && !f.insideAE;
      if (isOuter) outsideCount++;

      // Buffers circulares orientativos por temperatura (zona de precaución referencial)
      if (state.showBuffers) {
        const radiusM = getBufferRadiusMeters(f.tempC);
        L.circle([f.lat, f.lon], {
          radius: radiusM,
          color,
          weight: isOuter ? 0.8 : 1,
          dashArray: "4 4",
          opacity: isOuter ? 0.25 : 0.42,
          fillColor: color,
          fillOpacity: isOuter ? 0.04 : 0.09,
          interactive: false,
        }).addTo(state.layers.buffers);
      }

      // Marcador del foco de calor
      const radiusPx = state.colorMode === "frp"
        ? Math.max(4.5, Math.min(11, 4.5 + Math.log10(Math.max(1, f.frp)) * 3.1))
        : Math.max(4.5, Math.min(9.5, 4.2 + Math.max(0, f.tempC - 25) * 0.07));

      const marker = L.circleMarker([f.lat, f.lon], {
        radius: radiusPx,
        fillColor: color,
        fillOpacity: isOuter ? 0.38 : 0.9,
        color: isOuter ? "#CBD5E1" : "#FFF7ED",
        weight: isOuter ? 1.2 : 1,
        dashArray: isOuter ? "3 2" : null,
        opacity: isOuter ? 0.65 : 0.85,
      });

      const p = toBotParts(f.utcMs);
      const cat = getTempCategory(f.tempC);
      const dnText = f.daynight === "D" ? "Día (D)" : f.daynight === "N" ? "Noche (N)" : f.daynight || "N/D";
      const scopeBadge = isOuter
        ? `<span class="popup-badge outside">Perimetral</span>`
        : `<span class="popup-badge">En AE</span>`;

      marker.bindPopup(`
        <div class="fire-popup">
          <div class="fire-popup-head">
            <span class="fire-popup-title">Foco de calor · ${escapeHtml(f.instrument)}</span>
            ${scopeBadge}
          </div>
          <dl class="fire-popup-grid">
            <dt>Satélite</dt><dd>${escapeHtml(f.satellite || "N/D")}</dd>
            <dt>Sensor / Fuente</dt><dd>${escapeHtml(f.source)}</dd>
            <dt>Día / Noche</dt><dd>${escapeHtml(dnText)}</dd>
            <dt>Confiabilidad</dt><dd>${f.confidencePct}% (${escapeHtml(f.confidenceRaw)})</dd>
            <dt>Temp. brillo</dt><dd>${formatNumber(f.tempC, 1)} °C (${cat.label})</dd>
            <dt>Potencia (FRP)</dt><dd>${formatNumber(f.frp, 1)} MW</dd>
            <dt>Detección</dt><dd>${p.shortDate} ${p.hhmm} BOT</dd>
            <dt>Franja reloj</dt><dd>${p.roundedLabel}</dd>
            <dt>Coordenadas</dt><dd>${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}</dd>
          </dl>
          <div class="fire-popup-note">
            Buffer referencial: <strong>${cat.km} km</strong> (<em>zona de precaución referencial</em>).
          </div>
        </div>
      `);

      marker.addTo(state.layers.fires);
    }

    el.kpiCount.textContent = String(visible.length);
    if (state.scope === "bbox" && outsideCount > 0) {
      el.kpiOutside.textContent = String(outsideCount);
      el.kpiOutsideWrap.style.display = "inline-flex";
    } else {
      el.kpiOutsideWrap.style.display = "none";
    }

    updateFireLegend();
  }

  /* -------------------------------------------------------------------
     14. TABLAS RESUMIDAS (ÚLTIMAS 24 H)
     ------------------------------------------------------------------- */
  function renderTables() {
    const scoped = getFilteredByScopeAndConf();
    const last24 = getLast24hFires(scoped);
    const total = last24.length;

    // 1. Distribución Horaria (BOT)
    const slots = [
      { label: "00:00–05:59", count: 0 },
      { label: "06:00–11:59", count: 0 },
      { label: "12:00–17:59", count: 0 },
      { label: "18:00–23:59", count: 0 },
    ];
    for (const f of last24) {
      const h = toBotParts(f.utcMs).hour;
      const idx = Math.floor(h / 6);
      if (slots[idx]) slots[idx].count++;
    }

    if (total === 0) {
      el.tableHourlyBody.innerHTML = slots
        .map(
          (s) => `
          <tr>
            <td>${s.label}</td>
            <td class="num">0</td>
            <td class="num">0.0%</td>
          </tr>`
        )
        .join("");
    } else {
      el.tableHourlyBody.innerHTML = slots
        .map((s) => {
          const pct = (s.count / total) * 100;
          return `
            <tr>
              <td>${s.label}</td>
              <td class="num"><strong>${s.count}</strong></td>
              <td class="num">
                <div class="pct-bar-wrap">
                  <span class="pct-bar"><span style="width:${pct.toFixed(1)}%"></span></span>
                  <span>${pct.toFixed(1)}%</span>
                </div>
              </td>
            </tr>`;
        })
        .join("");
    }

    // 2. Intensidad Térmica (°C)
    const bins = [
      { label: "< 35 °C", level: "Bajo", cls: "lvl-low", count: 0 },
      { label: "35–50 °C", level: "Moderado", cls: "lvl-mod", count: 0 },
      { label: "50–70 °C", level: "Alto", cls: "lvl-high", count: 0 },
      { label: "> 70 °C", level: "Extremo", cls: "lvl-ext", count: 0 },
    ];
    for (const f of last24) {
      if (f.tempC < 35) bins[0].count++;
      else if (f.tempC < 50) bins[1].count++;
      else if (f.tempC < 70) bins[2].count++;
      else bins[3].count++;
    }

    el.tableIntensityBody.innerHTML = bins
      .map(
        (b) => `
        <tr>
          <td>${b.label}</td>
          <td class="num"><strong>${b.count}</strong></td>
          <td><span class="badge-level ${b.cls}">${b.level}</span></td>
        </tr>`
      )
      .join("");
  }

  /* -------------------------------------------------------------------
     15. GRÁFICA XY DE 7 DÍAS (CHART.JS)
     ------------------------------------------------------------------- */
  function renderChart() {
    if (typeof Chart === "undefined") return;
    const canvas = document.getElementById("trend-chart");
    if (!canvas) return;

    const offsets = [-3, -2, -1, 0, 1, 2, 3];
    const days = offsets.map((off) => {
      const p = getBotDayKeyOffset(off);
      const tag = off === 0 ? "Hoy (parcial)" : off < 0 ? `D${off}` : `D+${off}`;
      return { off, dateKey: p.dateKey, shortDate: p.shortDate, label: [tag, p.shortDate] };
    });

    // Contar focos estrictamente de D-3 a Hoy (futuros = null)
    const scoped = getFilteredByScopeAndConf();
    const countsByKey = new Map();
    for (const f of scoped) {
      const dk = toBotParts(f.utcMs).dateKey;
      countsByKey.set(dk, (countsByKey.get(dk) || 0) + 1);
    }

    const fireSeries = days.map((d) => (d.off <= 0 ? countsByKey.get(d.dateKey) || 0 : null));

    // Precipitación diaria desde Open-Meteo (histórica/reciente + pronóstico)
    const precipByKey = new Map();
    const wxDaily = state.weatherData && state.weatherData.daily;
    if (wxDaily && Array.isArray(wxDaily.time) && Array.isArray(wxDaily.precipitation_sum)) {
      wxDaily.time.forEach((dateStr, i) => {
        const val = wxDaily.precipitation_sum[i];
        if (Number.isFinite(val)) precipByKey.set(dateStr, val);
      });
    }
    const precipSeries = days.map((d) =>
      precipByKey.has(d.dateKey) ? Number(precipByKey.get(d.dateKey).toFixed(1)) : null
    );

    const labels = days.map((d) => d.label);

    if (state.chart) {
      state.chart.data.labels = labels;
      state.chart.data.datasets[0].data = fireSeries;
      state.chart.data.datasets[1].data = precipSeries;
      state.chart.update();
      return;
    }

    state.chart = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            type: "bar",
            label: "Focos de calor (n°)",
            data: fireSeries,
            yAxisID: "yFires",
            backgroundColor: (ctx) =>
              ctx.dataIndex === 3 ? "rgba(249, 115, 22, 0.58)" : "rgba(249, 115, 22, 0.85)",
            borderColor: "#FDBA74",
            borderWidth: 1,
            borderRadius: 6,
            barPercentage: 0.62,
            order: 2,
          },
          {
            type: "line",
            label: "Precipitación (mm)",
            data: precipSeries,
            yAxisID: "yPrecip",
            borderColor: "#22D3EE",
            backgroundColor: "rgba(34, 211, 238, 0.14)",
            borderWidth: 2.5,
            tension: 0.36,
            fill: true,
            pointRadius: 4,
            pointHoverRadius: 6,
            pointBackgroundColor: (ctx) => (ctx.dataIndex >= 4 ? "#0F1419" : "#22D3EE"),
            pointBorderColor: "#22D3EE",
            pointBorderWidth: 2,
            segment: {
              borderDash: (ctx) => (ctx.p1DataIndex >= 4 ? [5, 4] : undefined),
            },
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "rgba(15, 20, 25, 0.96)",
            borderColor: "#394656",
            borderWidth: 1,
            titleColor: "#E6EDF3",
            bodyColor: "#CBD5E1",
            padding: 10,
            callbacks: {
              title: (items) => {
                if (!items.length) return "";
                const l = items[0].label;
                return Array.isArray(l) ? l.join(" · ") : String(l).replace(",", " · ");
              },
              label: (ctx) => {
                if (ctx.datasetIndex === 0) {
                  return ctx.raw === null
                    ? " Focos: no proyectados en días futuros"
                    : ` Focos de calor: ${ctx.raw}`;
                }
                const suffix = ctx.dataIndex >= 4 ? " (pronóstico)" : "";
                return ctx.raw === null
                  ? " Precipitación: N/D"
                  : ` Precipitación: ${ctx.raw} mm${suffix}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { color: "rgba(255,255,255,0.05)" },
            ticks: { color: "#9BA7B4", font: { size: 11 } },
          },
          yFires: {
            type: "linear",
            position: "left",
            beginAtZero: true,
            title: {
              display: true,
              text: "Focos (n°)",
              color: "#FDBA74",
              font: { size: 11, weight: "600" },
            },
            grid: { color: "rgba(255,255,255,0.06)" },
            ticks: {
              color: "#FDBA74",
              precision: 0,
            },
          },
          yPrecip: {
            type: "linear",
            position: "right",
            beginAtZero: true,
            suggestedMax: 10,
            title: {
              display: true,
              text: "Precipitación (mm)",
              color: "#67E8F9",
              font: { size: 11, weight: "600" },
            },
            grid: { drawOnChartArea: false },
            ticks: { color: "#67E8F9" },
          },
        },
      },
    });
  }

  /* -------------------------------------------------------------------
     16. REPRODUCTOR TEMPORAL POR HORA (BOT)
     ------------------------------------------------------------------- */
  function updatePlayerUI() {
    if (state.playerMode === "all") {
      el.playerHourLabel.textContent = "Todo (4 días)";
      el.btnPlayerAll.classList.add("active");
    } else {
      el.playerHourLabel.textContent = `Hasta ${pad2(state.playerHour)}:00 BOT`;
      el.btnPlayerAll.classList.remove("active");
    }
    el.timeSlider.value = String(state.playerHour);
    const playing = Boolean(state.playTimer);
    el.iconPlay.classList.toggle("hidden", playing);
    el.iconPause.classList.toggle("hidden", !playing);
  }

  function stopPlayer() {
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = null;
    }
    updatePlayerUI();
  }

  function togglePlay() {
    if (state.playTimer) {
      stopPlayer();
      return;
    }
    if (state.playerMode === "all" || state.playerHour >= 23) {
      state.playerHour = 0;
    }
    state.playerMode = "hourly";
    updatePlayerUI();
    renderFiresOnMap();

    state.playTimer = setInterval(() => {
      if (state.playerHour >= 23) {
        stopPlayer();
        return;
      }
      state.playerHour += 1;
      updatePlayerUI();
      renderFiresOnMap();
    }, 650);
    updatePlayerUI();
  }

  /* -------------------------------------------------------------------
     17. ACTUALIZACIÓN GLOBAL Y SINCRONIZACIÓN
     ------------------------------------------------------------------- */
  function refreshDerivedViews() {
    updateScopeLayers();
    renderFiresOnMap();
    renderTables();
    renderChart();
  }

  async function refreshAll() {
    if (state.isRefreshing) return;
    state.isRefreshing = true;
    el.btnRefresh.classList.add("loading");
    el.btnRefresh.disabled = true;

    try {
      await Promise.allSettled([
        fetchFirmsData(),
        refreshWeatherAndAir(),
        loadRainViewer(),
      ]);

      refreshDerivedViews();

      const nowBot = toBotParts(Date.now());
      el.lastUpdated.textContent = `Actualizado: ${nowBot.hhmmss} BOT`;
    } finally {
      state.isRefreshing = false;
      el.btnRefresh.classList.remove("loading");
      el.btnRefresh.disabled = false;
    }
  }

  /* -------------------------------------------------------------------
     18. MODAL DE CONFIGURACIÓN (CLAVES EN LOCALSTORAGE)
     ------------------------------------------------------------------- */
  function openSettingsModal() {
    const { firmsKey, owmKey } = getKeys();
    el.inputFirmsKey.value = firmsKey;
    el.inputOwmKey.value = owmKey;
    el.settingsModal.classList.remove("hidden");
  }

  function closeSettingsModal() {
    el.settingsModal.classList.add("hidden");
  }

  function bindSettingsModal() {
    el.btnSettings.addEventListener("click", openSettingsModal);
    el.btnCloseModal.addEventListener("click", closeSettingsModal);
    el.btnCancelModal.addEventListener("click", closeSettingsModal);

    el.settingsModal.addEventListener("click", (e) => {
      if (e.target === el.settingsModal) closeSettingsModal();
    });

    document.querySelectorAll("[data-toggle-pass]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-toggle-pass");
        const input = document.getElementById(targetId);
        if (!input) return;
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        btn.textContent = showing ? "Ver" : "Ocultar";
      });
    });

    el.settingsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const firmsKey = el.inputFirmsKey.value.trim();
      const owmKey = el.inputOwmKey.value.trim();

      if (firmsKey) safeStorageSet(LS_KEYS.firmsKey, firmsKey);
      else safeStorageRemove(LS_KEYS.firmsKey);

      if (owmKey) safeStorageSet(LS_KEYS.owmKey, owmKey);
      else safeStorageRemove(LS_KEYS.owmKey);

      closeSettingsModal();
      applyPrecipitationLayers();
      showToast("Claves guardadas en localStorage. Actualizando…");
      await refreshAll();
    });

    el.btnClearKeys.addEventListener("click", () => {
      safeStorageRemove(LS_KEYS.firmsKey);
      safeStorageRemove(LS_KEYS.owmKey);
      el.inputFirmsKey.value = "";
      el.inputOwmKey.value = "";
      applyPrecipitationLayers();
      el.settingsDot.classList.remove("hidden");
      setAlert("firms-error", null);
      setAlert("firms-key", {
        type: "info",
        html: `<strong>Configura tu FIRMS MAP_KEY:</strong> la meteorología y el radar funcionan en vivo. Ingresa tu clave de NASA FIRMS para visualizar focos de calor.`,
        actionLabel: "Configurar",
        onAction: openSettingsModal,
      });
      showToast("Claves eliminadas del navegador.");
    });
  }

  /* -------------------------------------------------------------------
     19. GEOLOCALIZACIÓN ("MI UBICACIÓN")
     ------------------------------------------------------------------- */
  function locateUser() {
    if (!navigator.geolocation) {
      showToast("Tu navegador no soporta geolocalización. Usa «Fijar Punto».");
      return;
    }

    showToast("Obteniendo tu ubicación…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setAnalysisPoint(latitude, longitude, "Mi ubicación");
        state.map.setView([latitude, longitude], Math.max(state.map.getZoom(), 10));
        refreshWeatherAndAir();
        showToast("Ubicación actualizada.");
      },
      (err) => {
        let msg = "No se pudo obtener tu ubicación.";
        if (err.code === 1) msg = "Permiso de ubicación denegado. Usa «Fijar Punto».";
        else if (err.code === 3) msg = "Tiempo de espera agotado al obtener ubicación.";
        showToast(msg, 3800);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }

  /* -------------------------------------------------------------------
     20. EVENTOS DE LA INTERFAZ
     ------------------------------------------------------------------- */
  function bindEvents() {
    el.btnRefresh.addEventListener("click", refreshAll);

    // Ámbito dual: AE vs Bounding Box
    const setScope = (scope) => {
      state.scope = scope;
      el.scopeAe.classList.toggle("active", scope === "ae");
      el.scopeBbox.classList.toggle("active", scope === "bbox");
      refreshDerivedViews();
      fitMapToScope();
    };
    el.scopeAe.addEventListener("click", () => setScope("ae"));
    el.scopeBbox.addEventListener("click", () => setScope("bbox"));

    // Filtro de confiabilidad
    el.confidenceSelect.addEventListener("change", () => {
      state.minConfidence = Number(el.confidenceSelect.value) || 0;
      refreshDerivedViews();
    });

    // Coloreado dual: Temp °C vs Potencia MW (sin recargar datos)
    const setColorMode = (mode) => {
      state.colorMode = mode;
      el.colorTemp.classList.toggle("active", mode === "temp");
      el.colorFrp.classList.toggle("active", mode === "frp");
      renderFiresOnMap();
    };
    el.colorTemp.addEventListener("click", () => setColorMode("temp"));
    el.colorFrp.addEventListener("click", () => setColorMode("frp"));

    // Buffers
    el.btnBuffers.addEventListener("click", () => {
      state.showBuffers = !state.showBuffers;
      el.btnBuffers.classList.toggle("active", state.showBuffers);
      renderFiresOnMap();
    });

    // Ubicación y fijar punto
    el.btnLocate.addEventListener("click", locateUser);
    el.btnPinMode.addEventListener("click", () => setPinMode(!state.pinMode));
    el.btnCancelPin.addEventListener("click", () => setPinMode(false));

    // Controles de lluvia/radar
    el.toggleRainViewer.addEventListener("change", () => {
      state.showRainViewer = el.toggleRainViewer.checked;
      applyPrecipitationLayers();
    });
    el.toggleOwm.addEventListener("change", () => {
      state.showOWM = el.toggleOwm.checked;
      applyPrecipitationLayers();
    });
    el.radarOpacity.addEventListener("input", () => {
      const pct = Number(el.radarOpacity.value);
      state.radarOpacity = pct / 100;
      el.radarOpacityVal.textContent = `${pct}%`;
      if (state.layers.rainViewer) state.layers.rainViewer.setOpacity(state.radarOpacity);
      if (state.layers.owm) state.layers.owm.setOpacity(state.radarOpacity);
    });

    // Reproductor temporal
    el.btnPlay.addEventListener("click", togglePlay);
    el.timeSlider.addEventListener("input", () => {
      stopPlayer();
      state.playerMode = "hourly";
      state.playerHour = Number(el.timeSlider.value);
      updatePlayerUI();
      renderFiresOnMap();
    });
    el.btnPlayerAll.addEventListener("click", () => {
      stopPlayer();
      state.playerMode = "all";
      state.playerHour = 23;
      updatePlayerUI();
      renderFiresOnMap();
    });

    bindSettingsModal();
  }

  /* -------------------------------------------------------------------
     21. ARRANQUE
     ------------------------------------------------------------------- */
  async function boot() {
    initTelegramWebApp();
    initMap();
    bindEvents();
    updatePlayerUI();
    updateFireLegend();

    // Indicador de clave faltante en el engranaje
    if (!getKeys().firmsKey) {
      el.settingsDot.classList.remove("hidden");
    }

    // Cargar límite municipal y luego datos en vivo
    await loadMunicipalGeoJson();
    await refreshAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
