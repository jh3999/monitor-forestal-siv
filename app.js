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
    west: -62.414028,
    south: -17.016754,
    east: -59.26837,
    north: -13.184882,
  };

  // Punto de referencia inicial (centro urbano de San Ignacio de Velasco)
  const DEFAULT_POINT = {
    lat: -16.3736,
    lon: -60.96,
    label: "SIV centro",
  };

  const BOT_OFFSET_MS = -4 * 60 * 60 * 1000; // UTC-4 fijo (Bolivia sin horario de verano)
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;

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

  const ALL_SEVERITIES = ["low", "mod", "high", "ext"];
  const ALL_SAT_FAMILIES = ["MODIS", "VIIRS", "Landsat"];
  const OVERPASS_RADII_M = [2000, 5000, 15000, 30000];
  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];

  const DAY_LABELS = {
    0: "Hoy",
    "-1": "Ayer (D-1)",
    "-2": "D-2",
    "-3": "D-3",
  };

  /* -------------------------------------------------------------------
     2. ESTADO GLOBAL
     ------------------------------------------------------------------- */
  const state = {
    scope: "ae",                     // "ae" | "bbox"
    minConfidence: 0,                // 0 | 30 | 50 | 75 | 90
    colorMode: "temp",               // "temp" | "frp"
    severityTableMetric: "temp",     // "temp" | "frp"
    precipChartMode: "sum",          // "sum" (acumulada mm/día) | "mean" (media mm/h)
    showBuffers: true,
    showWindVectors: false,          // Apagado por defecto para rendimiento
    radarOpacity: 0.6,
    showRainViewer: true,
    showOWM: false,

    // Filtros de severidad, familia satelital, persistencia y días acumulativos
    activeSeverities: new Set(ALL_SEVERITIES),
    activeSatFamilies: new Set(ALL_SAT_FAMILIES),
    onlyPersistent: false,
    activeDays: new Set([0]),
    activeTodaySlots: new Set([0, 1, 2, 3]), // 0: 00-06, 1: 06-12, 2: 12-18, 3: 18-00 (BOT)

    // Punto A (ubicación GPS o punto fijado) y Punto B (foco destino)
    pinMode: false,
    analysisPoint: { ...DEFAULT_POINT },
    selectedFire: null,

    // Ajuste a vía cercana vía Overpass API (2 km -> 5 km -> 15 km -> 30 km)
    routeSnap: {
      status: "idle", // "idle" | "loading" | "done" | "error"
      a: null,
      b: null,
      errorMsg: "",
    },
    snapCache: new Map(),
    snapAbort: null,

    geoJsonLoaded: false,
    aeRawGeoJson: null,
    aePolygons: [],                  // Features Polygon/MultiPolygon para Turf

    allFires: [],                    // Todos los focos cargados + caché (últimos 6 días)
    weatherData: null,
    airData: null,
    radarMeta: null,

    // Reproductor temporal 24 h (ceil en BOT, intervalo (anterior, actual])
    playerMode: "all",               // "all" | "hourly"
    playerWindow: null,              // { startUtcMs, endUtcMs, steps[25], ... }
    playerStep: 24,                  // 0..24 (0 = H ayer, 24 = H hoy)
    playTimer: null,

    // Objetos de Leaflet / Chart.js
    map: null,
    buffersRenderer: null,
    layers: {
      baseDarkGroup: null,
      boundary: null,
      mask: null,
      bboxRect: null,
      rainViewer: null,
      owm: null,
      buffers: null,
      windVectors: null,
      windCone: null,
      fires: null,
      routeLine: null,
      snapHelpers: null,
      selectedFireRing: null,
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
    btnTopbarLocate: document.getElementById("btn-topbar-locate"),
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
    kpiSummaryPill: document.getElementById("kpi-summary-pill"),
    kpiAeCount: document.getElementById("kpi-ae-count"),
    kpiBboxBufCount: document.getElementById("kpi-bbox-buf-count"),

    confidenceSelect: document.getElementById("confidence-select"),
    colorTemp: document.getElementById("color-temp"),
    colorFrp: document.getElementById("color-frp"),
    btnLocate: document.getElementById("btn-locate"),
    btnPinMode: document.getElementById("btn-pin-mode"),
    btnBuffers: document.getElementById("btn-buffers"),
    btnWindVectors: document.getElementById("btn-wind-vectors"),
    windConeNote: document.getElementById("wind-cone-note"),
    windSpeedLegend: document.getElementById("wind-speed-legend"),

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

    // Ruta Google Maps
    routeALabel: document.getElementById("route-a-label"),
    routeBLabel: document.getElementById("route-b-label"),
    routeDistanceVal: document.getElementById("route-distance-val"),
    routeSnapStatus: document.getElementById("route-snap-status"),
    btnRouteGps: document.getElementById("btn-route-gps"),
    btnRoutePin: document.getElementById("btn-route-pin"),
    btnRouteClearB: document.getElementById("btn-route-clear-b"),
    btnCopyFireCoords: document.getElementById("btn-copy-fire-coords"),
    btnShareFire: document.getElementById("btn-share-fire"),
    btnOpenGmaps: document.getElementById("btn-open-gmaps"),

    // Reproductor 24 h + arco solar
    btnPlay: document.getElementById("btn-play"),
    iconPlay: document.getElementById("icon-play"),
    iconPause: document.getElementById("icon-pause"),
    playerBadgesTrack: document.getElementById("player-badges-track"),
    timeSlider: document.getElementById("time-slider"),
    playerWindowLabel: document.getElementById("player-window-label"),
    playerHourLabel: document.getElementById("player-hour-label"),
    btnPlayerAll: document.getElementById("btn-player-all"),
    tick0: document.getElementById("tick-0"),
    tick6: document.getElementById("tick-6"),
    tick12: document.getElementById("tick-12"),
    tick18: document.getElementById("tick-18"),
    tick24: document.getElementById("tick-24"),
    solarPhaseWrap: document.querySelector(".solar-phase-wrap"),
    solarPhaseIcon: document.getElementById("solar-phase-icon"),
    solarPhaseLabel: document.getElementById("solar-phase-label"),
    solarSourceLabel: document.getElementById("solar-source-label"),
    solarArcSvg: document.getElementById("solar-arc-svg"),

    // Filtros de severidad, familia satelital, persistencia y días
    sevPills: Array.from(document.querySelectorAll(".sev-pill[data-sev]")),
    btnSevAll: document.getElementById("btn-sev-all"),
    satPills: Array.from(document.querySelectorAll(".sat-pill[data-sat]")),
    satCountModis: document.getElementById("sat-count-modis"),
    satCountViirs: document.getElementById("sat-count-viirs"),
    satCountLandsat: document.getElementById("sat-count-landsat"),
    btnPersistToggle: document.getElementById("btn-persist-toggle"),
    persistCount: document.getElementById("persist-count"),
    dayPills: Array.from(document.querySelectorAll(".day-pill[data-day]")),
    todaySlotsWrap: document.getElementById("today-slots-wrap"),
    slotPills: Array.from(document.querySelectorAll(".slot-pill[data-slot]")),

    // Tablas analíticas y gráfica de 7 días
    tableHourlyBody: document.getElementById("table-hourly-body"),
    severityTableTitle: document.getElementById("severity-table-title"),
    severityColRange: document.getElementById("severity-col-range"),
    sevTableTemp: document.getElementById("sev-table-temp"),
    sevTableFrp: document.getElementById("sev-table-frp"),
    tableIntensityBody: document.getElementById("table-intensity-body"),
    precipModeSum: document.getElementById("precip-mode-sum"),
    precipModeMean: document.getElementById("precip-mode-mean"),
    chartPrecipLegend: document.getElementById("chart-precip-legend"),
    globeClockHand: document.getElementById("globe-clock-hand"),
    globeClockNowLabel: document.getElementById("globe-clock-now-label"),

    // Índices de Riesgo de Incendio
    riskCoordsLabel: document.getElementById("risk-coords-label"),
    riskR30Val: document.getElementById("risk-r30-val"),
    riskR30Sub: document.getElementById("risk-r30-sub"),
    riskHainesVal: document.getElementById("risk-haines-val"),
    riskHainesBadge: document.getElementById("risk-haines-badge"),
    riskHainesSub: document.getElementById("risk-haines-sub"),
    riskNesterovVal: document.getElementById("risk-nesterov-val"),
    riskNesterovBadge: document.getElementById("risk-nesterov-badge"),
    riskNesterovSub: document.getElementById("risk-nesterov-sub"),
    riskFfwiVal: document.getElementById("risk-ffwi-val"),
    riskFfwiBadge: document.getElementById("risk-ffwi-badge"),
    riskFfwiSub: document.getElementById("risk-ffwi-sub"),
    riskVpdVal: document.getElementById("risk-vpd-val"),
    riskVpdBadge: document.getElementById("risk-vpd-badge"),
    riskVpdSub: document.getElementById("risk-vpd-sub"),
    riskDryDaysVal: document.getElementById("risk-drydays-val"),
    riskDryDaysBadge: document.getElementById("risk-drydays-badge"),
    riskDryDaysSub: document.getElementById("risk-drydays-sub"),

    // Panel meteorológico + Regla 30-30-30
    weatherCoordsLabel: document.getElementById("weather-coords-label"),
    wxGusts: document.getElementById("wx-gusts"),
    wxGustsSub: document.getElementById("wx-gusts-sub"),
    wxHumidity: document.getElementById("wx-humidity"),
    wxTempRange: document.getElementById("wx-temp-range"),
    wxPressure: document.getElementById("wx-pressure"),
    wxVisibility: document.getElementById("wx-visibility"),
    wxPrecipProb: document.getElementById("wx-precip-prob"),
    wxPrecipProbSub: document.getElementById("wx-precip-prob-sub"),
    wxElev: document.getElementById("wx-elev"),
    wxUv: document.getElementById("wx-uv"),
    wxUvSub: document.getElementById("wx-uv-sub"),
    wxClouds: document.getElementById("wx-clouds"),
    wxSunrise: document.getElementById("wx-sunrise"),
    wxSunset: document.getElementById("wx-sunset"),
    wxAqi: document.getElementById("wx-aqi"),
    wxAqiBadge: document.getElementById("wx-aqi-badge"),
    wxAqiSub: document.getElementById("wx-aqi-sub"),

    rule30Badge: document.getElementById("rule30-badge"),
    rule30Temp: document.getElementById("rule30-temp"),
    rule30TempVal: document.getElementById("rule30-temp-val"),
    rule30TempState: document.getElementById("rule30-temp-state"),
    rule30Rh: document.getElementById("rule30-rh"),
    rule30RhVal: document.getElementById("rule30-rh-val"),
    rule30RhState: document.getElementById("rule30-rh-state"),
    rule30Wind: document.getElementById("rule30-wind"),
    rule30WindVal: document.getElementById("rule30-wind-val"),
    rule30WindState: document.getElementById("rule30-wind-state"),
    rule30Summary: document.getElementById("rule30-summary"),

    // Modal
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
      // Sin almacenamiento disponible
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
    return String(Math.floor(Math.max(0, n))).padStart(2, "0");
  }

  function formatMinutesHHMM(totalMin) {
    const wrapped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
    const h = Math.floor(wrapped / 60);
    const m = wrapped % 60;
    return `${pad2(h)}:${pad2(m)}`;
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
    const ms = d.getUTCMilliseconds();
    const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
    const ceilHour = minute > 0 || second > 0 || ms > 0 ? (hour + 1) % 24 : hour;

    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
      ms,
      minutesOfDay: hour * 60 + minute + second / 60,
      dateKey,
      shortDate: `${pad2(day)}/${pad2(month)}`,
      hhmm: `${pad2(hour)}:${pad2(minute)}`,
      hhmmss: `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
      ceilHour,
      ceilLabel: `${pad2(ceilHour)}:00 BOT`,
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

  /** Distancia Haversine en kilómetros entre dos coordenadas WGS84. */
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  function formatDistanceSi(km) {
    if (!Number.isFinite(km)) return "-- km";
    if (km < 1) return `${Math.round(km * 1000)} m`;
    return `${km.toFixed(1)} km`;
  }

  /** Conversión exacta WGS84 (lat, lon) a UTM / código EPSG. */
  function latLonToUtm(lat, lon) {
    const a = 6378137.0;
    const f = 1 / 298.257223563;
    const e2 = 2 * f - f * f;
    const ePrime2 = e2 / (1 - e2);
    const k0 = 0.9996;

    const zone = Math.floor((lon + 180) / 6) + 1;
    const lon0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
    const phi = (lat * Math.PI) / 180;
    const lam = (lon * Math.PI) / 180;

    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const tanPhi = Math.tan(phi);

    const N = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
    const T = tanPhi * tanPhi;
    const C = ePrime2 * cosPhi * cosPhi;
    const A = cosPhi * (lam - lon0);

    const M =
      a *
      ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * phi -
        ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * phi) +
        ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * phi) -
        ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * phi));

    const easting =
      k0 *
        N *
        (A +
          ((1 - T + C) * Math.pow(A, 3)) / 6 +
          ((5 - 18 * T + T * T + 72 * C - 58 * ePrime2) * Math.pow(A, 5)) / 120) +
      500000.0;

    let northing =
      k0 *
      (M +
        N *
          tanPhi *
          ((A * A) / 2 +
            ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
            ((61 - 58 * T + T * T + 600 * C - 330 * ePrime2) * Math.pow(A, 6)) / 720));

    const isSouth = lat < 0;
    if (isSouth) northing += 10000000.0;

    const hemi = isSouth ? "S" : "N";
    const epsg = (isSouth ? 32700 : 32600) + zone;

    return {
      zone,
      hemi,
      epsg,
      easting: Math.round(easting),
      northing: Math.round(northing),
      text: `${Math.round(easting)} E, ${Math.round(northing)} N (UTM ${zone}${hemi} · EPSG:${epsg})`,
    };
  }

  /** Punto destino desde (lat, lon) dado rumbo en grados y distancia en km. */
  function destinationPoint(lat, lon, bearingDeg, distKm) {
    const R = 6371.0;
    const brng = (bearingDeg * Math.PI) / 180;
    const lat1 = (lat * Math.PI) / 180;
    const lon1 = (lon * Math.PI) / 180;
    const dR = distKm / R;

    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(dR) + Math.cos(lat1) * Math.sin(dR) * Math.cos(brng)
    );
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(brng) * Math.sin(dR) * Math.cos(lat1),
        Math.cos(dR) - Math.sin(lat1) * Math.sin(lat2)
      );
    return [(lat2 * 180) / Math.PI, (lon2 * 180) / Math.PI];
  }

  /** Punto más cercano sobre un segmento [a, b] en proyección equirectangular local. */
  function nearestPointOnSegment(pLat, pLon, aLat, aLon, bLat, bLon) {
    const cosLat = Math.cos((pLat * Math.PI) / 180);
    const mPerDegLat = 111320;
    const mPerDegLon = 111320 * cosLat;

    const ax = (aLon - pLon) * mPerDegLon;
    const ay = (aLat - pLat) * mPerDegLat;
    const bx = (bLon - pLon) * mPerDegLon;
    const by = (bLat - pLat) * mPerDegLat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 0) {
      t = -(ax * dx + ay * dy) / lenSq;
      t = Math.max(0, Math.min(1, t));
    }

    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const distM = Math.hypot(cx, cy);
    return {
      lat: pLat + cy / mPerDegLat,
      lon: pLon + cx / mPerDegLon,
      distKm: distM / 1000,
    };
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback textarea
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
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
     5. NORMALIZACIÓN DE CONFIABILIDAD, SEVERIDAD, COLORES Y BUFFERS
     ------------------------------------------------------------------- */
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

  function normalizeTempC(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 30;
    // Conversión defensiva si algún registro en caché viniera en Kelvin
    return n > 200 ? Math.round((n - 273.15) * 10) / 10 : n;
  }

  function getSatelliteFamily(fire) {
    const combined = `${fire.source || ""} ${fire.instrument || ""} ${fire.satellite || ""}`.toLowerCase();
    if (/landsat|\boli\b|\bl[89]\b/.test(combined)) return "Landsat";
    if (/viirs|snpp|\bnpp\b|noaa|n20|n21/.test(combined)) return "VIIRS";
    if (/modis|terra|aqua|\b[ta]\b/.test(combined)) return "MODIS";
    return "VIIRS";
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
    const t = normalizeTempC(tempC);
    if (t < 35) return lerpColor("#FDE047", "#FACC15", (t - 20) / 15);
    if (t < 50) return lerpColor("#FACC15", "#F97316", (t - 35) / 15);
    if (t < 70) return lerpColor("#F97316", "#EF4444", (t - 50) / 20);
    return lerpColor("#EF4444", "#E11D8C", Math.min(1, (t - 70) / 30));
  }

  function getFrpColor(frpMw) {
    const logVal = Math.log10(Math.max(0.5, Number(frpMw) || 0.5));
    const minLog = Math.log10(0.5);
    const maxLog = Math.log10(150);
    const t = Math.max(0, Math.min(1, (logVal - minLog) / (maxLog - minLog)));
    if (t < 0.35) return lerpColor("#FDE047", "#FB923C", t / 0.35);
    if (t < 0.68) return lerpColor("#FB923C", "#EF4444", (t - 0.35) / 0.33);
    return lerpColor("#EF4444", "#C026D3", (t - 0.68) / 0.32);
  }

  function getFireColor(fire) {
    return state.colorMode === "frp" ? getFrpColor(fire.frp) : getTempColor(fire.tempC);
  }

  /**
   * Buffers crecientes monótonos por temperatura (°C):
   * Bajo <35 °C: 2 km | Moderado 35–50 °C: 5 km | Alto 50–70 °C: 10 km | Extremo >70 °C: 15 km
   * Garantiza que todo foco (incluido Extremo) reciba siempre un radio positivo válido.
   */
  function getBufferRadiusMeters(tempC) {
    const t = normalizeTempC(tempC);
    if (t < 35) return 2000;
    if (t < 50) return 5000;
    if (t < 70) return 10000;
    return 15000;
  }

  function getTempCategory(tempC) {
    const t = normalizeTempC(tempC);
    if (t < 35) return { key: "low", label: "Bajo", cls: "lvl-low", km: 2 };
    if (t < 50) return { key: "mod", label: "Moderado", cls: "lvl-mod", km: 5 };
    if (t < 70) return { key: "high", label: "Alto", cls: "lvl-high", km: 10 };
    return { key: "ext", label: "Extremo", cls: "lvl-ext", km: 15 };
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
      f.satFamily = getSatelliteFamily(f);
    }
    recomputePersistence();
  }

  /**
   * Agrupa detecciones dentro de ~1 km entre Hoy (0), D-1 (-1), D-2 (-2) y D-3 (-3)
   * (máximo 4 días). Asigna _persistDays (1..4) y _persistClusterCount a cada foco.
   */
  function recomputePersistence() {
    const validDayKeys = new Set([0, -1, -2, -3].map((off) => getBotDayKeyOffset(off).dateKey));
    const windowFires = [];

    for (const f of state.allFires) {
      f._persistDays = 1;
      f._persistClusterCount = 1;
      f._persistClusterId = -1;
      const dk = toBotParts(f.utcMs).dateKey;
      if (validDayKeys.has(dk)) {
        f._dayKey = dk;
        windowFires.push(f);
      }
    }

    const n = windowFires.length;
    if (!n) return;

    // Union-Find ligero con filtro previo por caja (~0.011 deg ≈ 1.1 km)
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x) => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      while (parent[x] !== r) {
        const next = parent[x];
        parent[x] = r;
        x = next;
      }
      return r;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    for (let i = 0; i < n; i++) {
      const fi = windowFires[i];
      for (let j = i + 1; j < n; j++) {
        const fj = windowFires[j];
        if (Math.abs(fi.lat - fj.lat) > 0.011 || Math.abs(fi.lon - fj.lon) > 0.012) continue;
        if (haversineKm(fi.lat, fi.lon, fj.lat, fj.lon) <= 1.0) {
          union(i, j);
        }
      }
    }

    const clusters = new Map();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      let c = clusters.get(root);
      if (!c) {
        c = { days: new Set(), members: [] };
        clusters.set(root, c);
      }
      c.days.add(windowFires[i]._dayKey);
      c.members.push(windowFires[i]);
    }

    for (const [root, c] of clusters.entries()) {
      const daysCount = Math.min(4, c.days.size);
      const memCount = c.members.length;
      for (const m of c.members) {
        m._persistDays = daysCount;
        m._persistClusterCount = memCount;
        m._persistClusterId = root;
      }
    }
  }

  /* -------------------------------------------------------------------
     6. CÁLCULO SOLAR LOCAL (RESPALDO REAL SIN HARDCODEAR 08:00 / 18:00)
     ------------------------------------------------------------------- */
  function computeLocalSunTimes(dateParts, lat, lon) {
    // Algoritmo astronómico NOAA simplificado (precisión ~1-2 min)
    const { year, month, day } = dateParts;
    const utcMidnight = Date.UTC(year, month - 1, day, 0, 0, 0);
    const startOfYear = Date.UTC(year, 0, 0, 0, 0, 0);
    const dayOfYear = Math.floor((utcMidnight - startOfYear) / DAY_MS);

    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
    const eqTime =
      229.18 *
      (0.000075 +
        0.001868 * Math.cos(gamma) -
        0.032077 * Math.sin(gamma) -
        0.014615 * Math.cos(2 * gamma) -
        0.040849 * Math.sin(2 * gamma));

    const decl =
      0.006918 -
      0.399912 * Math.cos(gamma) +
      0.070257 * Math.sin(gamma) -
      0.006758 * Math.cos(2 * gamma) +
      0.000907 * Math.sin(2 * gamma) -
      0.002697 * Math.cos(3 * gamma) +
      0.00148 * Math.sin(3 * gamma);

    const latRad = (lat * Math.PI) / 180;
    const zenithRad = (90.833 * Math.PI) / 180;
    const cosHa =
      Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(decl)) -
      Math.tan(latRad) * Math.tan(decl);

    // Zona horaria fija BOT = -4 h (-240 min)
    const tzMinutes = -240;
    const clampedCos = Math.max(-1, Math.min(1, cosHa));
    const haDeg = (Math.acos(clampedCos) * 180) / Math.PI;

    const solarNoonMin = 720 - 4 * lon - eqTime + tzMinutes;
    const sunriseMin = solarNoonMin - 4 * haDeg;
    const sunsetMin = solarNoonMin + 4 * haDeg;

    return {
      sunriseMin: Math.max(0, Math.min(1439, sunriseMin)),
      sunsetMin: Math.max(0, Math.min(1439, sunsetMin)),
      solarNoonMin: Math.max(0, Math.min(1439, solarNoonMin)),
      source: "Cálculo solar local",
    };
  }

  function parseIsoLocalMinutes(isoStr) {
    if (typeof isoStr !== "string" || isoStr.length < 16) return null;
    const hh = Number(isoStr.slice(11, 13));
    const mm = Number(isoStr.slice(14, 16));
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return hh * 60 + mm;
  }

  function getSunTimesForUtc(utcMs) {
    const p = toBotParts(utcMs);
    const wxDaily = state.weatherData && state.weatherData.daily;

    if (wxDaily && Array.isArray(wxDaily.time)) {
      const idx = wxDaily.time.indexOf(p.dateKey);
      if (idx !== -1) {
        const srMin = parseIsoLocalMinutes(wxDaily.sunrise && wxDaily.sunrise[idx]);
        const ssMin = parseIsoLocalMinutes(wxDaily.sunset && wxDaily.sunset[idx]);
        if (srMin !== null && ssMin !== null && ssMin > srMin) {
          return {
            sunriseMin: srMin,
            sunsetMin: ssMin,
            solarNoonMin: (srMin + ssMin) / 2,
            source: "Open-Meteo",
          };
        }
      }
    }

    return computeLocalSunTimes(p, state.analysisPoint.lat, state.analysisPoint.lon);
  }

  /* -------------------------------------------------------------------
     7. INICIALIZACIÓN DE TELEGRAM WEBAPP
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
     8. MAPA INTERACTIVO (LEAFLET) Y CAPAS BASE (SIN API KEY EN OSCURO)
     ------------------------------------------------------------------- */
  function createDarkBaseLayerGroup() {
    const group = L.layerGroup();

    const esriDarkBase = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ",
        maxNativeZoom: 16,
        maxZoom: 18,
      }
    );

    const esriDarkRef = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      {
        maxNativeZoom: 16,
        maxZoom: 18,
        opacity: 0.9,
      }
    );

    let errorCount = 0;
    let fallbackActivated = false;

    const activateFallback = () => {
      if (fallbackActivated) return;
      fallbackActivated = true;
      group.clearLayers();
      const osmDarkFallback = L.tileLayer(
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          attribution: "&copy; OpenStreetMap contributors (respaldo oscuro)",
          maxZoom: 19,
          className: "tile-dark-osm",
        }
      );
      group.addLayer(osmDarkFallback);
      showToast("Capa Esri Oscuro no disponible; usando respaldo OSM oscuro.", 3600);
    };

    esriDarkBase.on("tileerror", () => {
      errorCount += 1;
      if (errorCount >= 4) activateFallback();
    });

    esriDarkBase.on("tileload", () => {
      if (errorCount > 0) errorCount -= 1;
    });

    group.addLayer(esriDarkBase);
    group.addLayer(esriDarkRef);
    return group;
  }

  function initMap() {
    state.map = L.map("map", {
      zoomControl: true,
      preferCanvas: true,
      minZoom: 4,
      maxZoom: 18,
    });

    // Panes explícitos para orden visual y renderizado fiable de buffers
    state.map.createPane("maskPane").style.zIndex = "320";
    state.map.createPane("boundaryPane").style.zIndex = "360";
    state.map.createPane("routePane").style.zIndex = "410";
    state.map.createPane("buffersPane").style.zIndex = "420";
    const windPane = state.map.createPane("windVectorsPane");
    windPane.style.zIndex = "445";
    windPane.style.pointerEvents = "none";
    state.map.createPane("firesPane").style.zIndex = "460";

    // Renderizador SVG dedicado para buffers: garantiza que ningún círculo grande (15 km) se recorte ni desaparezca
    state.buffersRenderer = L.svg({ pane: "buffersPane", padding: 0.6 });

    const baseDark = createDarkBaseLayerGroup();
    state.layers.baseDarkGroup = baseDark;

    const baseGoogleHybrid = L.tileLayer(
      "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      {
        attribution: "&copy; Google Satellite",
        maxZoom: 20,
      }
    );

    const baseGooglePendientes = L.tileLayer(
      "https://mt1.google.com/vt/lyrs=p&x={x}&y={y}&z={z}",
      {
        attribution: "&copy; Google Terrain",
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

    baseDark.addTo(state.map);

    const baseMaps = {
      "Oscuro (Esri Sin clave)": baseDark,
      "Google Satélite + Vías": baseGoogleHybrid,
      "Google Pendientes": baseGooglePendientes,
      "OpenStreetMap (OSM)": baseOsm,
    };

    L.control.layers(baseMaps, null, { position: "topright", collapsed: true }).addTo(state.map);

    // Grupos de capas
    state.layers.buffers = L.layerGroup().addTo(state.map);
    state.layers.windCone = L.layerGroup().addTo(state.map);
    state.layers.windVectors = L.layerGroup().addTo(state.map);
    state.layers.snapHelpers = L.layerGroup().addTo(state.map);
    state.layers.fires = L.layerGroup().addTo(state.map);

    // Rectángulo de Bounding Box (visible en modo BBOX)
    state.layers.bboxRect = L.rectangle(
      [
        [BBOX.south, BBOX.west],
        [BBOX.north, BBOX.east],
      ],
      {
        pane: "boundaryPane",
        color: "#64748B",
        weight: 1.5,
        dashArray: "6 6",
        fill: false,
        interactive: false,
      }
    );

    state.map.fitBounds(
      [
        [BBOX.south, BBOX.west],
        [BBOX.north, BBOX.east],
      ],
      { padding: [16, 16] }
    );

    // Clic en el mapa para "Fijar Punto" (Punto A)
    state.map.on("click", (evt) => {
      if (!state.pinMode) return;
      const { lat, lng } = evt.latlng;
      setPinMode(false);
      setAnalysisPoint(lat, lng, "Punto fijado");
      showToast(`Punto A fijado: ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      refreshWeatherAndAir();
    });

    renderUserWindMarker();
    updateRouteUI();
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

    state.layers.boundary = L.geoJSON(
      { type: "FeatureCollection", features },
      {
        pane: "boundaryPane",
        interactive: false,
        style: {
          color: "#F59E0B",
          weight: 2.3,
          opacity: 0.95,
          fill: false,
        },
      }
    );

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
      pane: "maskPane",
      stroke: false,
      fillColor: "#060A0E",
      fillOpacity: 0.56,
      interactive: false,
    });
  }

  function updateScopeLayers() {
    if (state.layers.boundary && !state.map.hasLayer(state.layers.boundary)) {
      state.layers.boundary.addTo(state.map);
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
     9. MARCADOR DE UBICACIÓN + INDICADOR DE VIENTO + RUTA GOOGLE MAPS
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
      iconAnchor: [56, 29],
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
          <span class="popup-badge" style="border-color:rgba(34,211,238,0.5);color:#67E8F9;background:rgba(34,211,238,0.12);">Punto A</span>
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
    el.activePointBadge.textContent = `Ref.: ${label}`;
    el.weatherCoordsLabel.textContent = `Punto de análisis: ${lat.toFixed(4)}, ${lon.toFixed(4)} · Open-Meteo`;
    if (el.riskCoordsLabel) {
      el.riskCoordsLabel.textContent = `Punto de análisis: ${lat.toFixed(4)}, ${lon.toFixed(4)} · Open-Meteo (past_days=30)`;
    }
    resetSnapState();
    renderUserWindMarker();
    updateRouteUI();
    renderWindVectorsAndCone();
    renderSolarArc(getActiveSolarUtcMs());
    if (state.selectedFire) triggerRouteRoadSnap();
  }

  function setPinMode(active) {
    state.pinMode = active;
    el.btnPinMode.classList.toggle("pin-active", active);
    el.pinBanner.classList.toggle("hidden", !active);
    el.mapDiv.classList.toggle("pin-cursor", active);
  }

  function selectRouteDestination(fire) {
    state.selectedFire = fire || null;
    resetSnapState();
    updateRouteUI();
    renderWindVectorsAndCone();
    if (fire) {
      triggerRouteRoadSnap();
    }
  }

  function resetSnapState() {
    if (state.snapAbort) {
      state.snapAbort.abort();
      state.snapAbort = null;
    }
    state.routeSnap = { status: "idle", a: null, b: null, errorMsg: "" };
  }

  function getActiveRouteEndpoints() {
    const origA = { lat: state.analysisPoint.lat, lon: state.analysisPoint.lon };
    const snapA = state.routeSnap.a;
    const ptA = snapA ? { lat: snapA.snapLat, lon: snapA.snapLon } : origA;

    if (!state.selectedFire) return { a: ptA, b: null, origA, origB: null };
    const origB = { lat: state.selectedFire.lat, lon: state.selectedFire.lon };
    const snapB = state.routeSnap.b;
    const ptB = snapB ? { lat: snapB.snapLat, lon: snapB.snapLon } : origB;
    return { a: ptA, b: ptB, origA, origB };
  }

  const INDEXABLE_ROAD_TYPES = new Set([
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link",
  ]);

  const MAX_SNAP_FALLBACK_KM = 10;

  function isRouteFallbackActive() {
    if (!state.selectedFire) return false;
    const rs = state.routeSnap;
    if (rs.status === "error") return true;
    if (rs.status === "done") {
      return !rs.b || rs.b.distKm >= MAX_SNAP_FALLBACK_KM;
    }
    return false;
  }

  function getGoogleMapsMarkerUrl(fire) {
    if (!fire) return "";
    return `https://www.google.com/maps/search/?api=1&query=${fire.lat.toFixed(6)},${fire.lon.toFixed(6)}`;
  }

  function getGoogleMapsRouteUrl(fireOverride = null) {
    const fire = fireOverride || state.selectedFire;
    if (!fire) return "";
    if (!fireOverride && state.selectedFire) {
      if (isRouteFallbackActive()) {
        return getGoogleMapsMarkerUrl(fire);
      }
      const { a, b } = getActiveRouteEndpoints();
      return `https://www.google.com/maps/dir/?api=1&origin=${a.lat.toFixed(6)},${a.lon.toFixed(6)}&destination=${b.lat.toFixed(6)},${b.lon.toFixed(6)}&travelmode=driving`;
    }
    const latA = state.analysisPoint.lat.toFixed(6);
    const lonA = state.analysisPoint.lon.toFixed(6);
    const latB = fire.lat.toFixed(6);
    const lonB = fire.lon.toFixed(6);
    return `https://www.google.com/maps/dir/?api=1&origin=${latA},${lonA}&destination=${latB},${lonB}&travelmode=driving`;
  }

  async function queryOverpassNearestRoad(lat, lon, signal) {
    const cacheKey = `idx_v2:${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (state.snapCache.has(cacheKey)) {
      return state.snapCache.get(cacheKey);
    }

    // Prioriza vías indexables por Google Maps (evita track/path cuando exista alternativa)
    const highwayRegex =
      "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|track|path|service|living_street|road)$";

    let bestIndexable = null;
    let bestFallback = null;

    for (const radiusM of OVERPASS_RADII_M) {
      const query = `[out:json][timeout:14];way(around:${radiusM},${lat.toFixed(6)},${lon.toFixed(6)})["highway"~"${highwayRegex}"];out geom;`;
      let data = null;

      for (const endpoint of OVERPASS_ENDPOINTS) {
        if (signal && signal.aborted) throw new Error("ABORTED");
        try {
          const resp = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
            body: `data=${encodeURIComponent(query)}`,
            signal,
          });
          if (!resp.ok) continue;
          const json = await resp.json();
          if (json && Array.isArray(json.elements)) {
            data = json;
            break;
          }
        } catch (err) {
          if (err && err.name === "AbortError") throw new Error("ABORTED");
          // Intentar siguiente mirror
        }
      }

      if (!data) continue;

      for (const elWay of data.elements) {
        if (!elWay || elWay.type !== "way" || !Array.isArray(elWay.geometry) || elWay.geometry.length < 2) {
          continue;
        }
        const roadType = (elWay.tags && elWay.tags.highway) || "road";
        const isIndexable = INDEXABLE_ROAD_TYPES.has(roadType);
        const geom = elWay.geometry;

        for (let i = 0; i < geom.length - 1; i++) {
          const p1 = geom[i];
          const p2 = geom[i + 1];
          const candidate = nearestPointOnSegment(lat, lon, p1.lat, p1.lon, p2.lat, p2.lon);
          const snapObj = {
            origLat: lat,
            origLon: lon,
            snapLat: candidate.lat,
            snapLon: candidate.lon,
            distKm: candidate.distKm,
            radiusUsedM: radiusM,
            roadName: (elWay.tags && (elWay.tags.name || elWay.tags.ref)) || "",
            roadType,
            isIndexable,
          };

          if (isIndexable) {
            if (!bestIndexable || snapObj.distKm < bestIndexable.distKm) {
              bestIndexable = snapObj;
            }
          } else {
            if (!bestFallback || snapObj.distKm < bestFallback.distKm) {
              bestFallback = snapObj;
            }
          }
        }
      }

      // Si ya encontramos una vía indexable dentro del radio consultado, detener barrido radial
      if (bestIndexable) {
        state.snapCache.set(cacheKey, bestIndexable);
        return bestIndexable;
      }
      // Si no hay vía indexable aún pero el radio ya cubrió 15 km+, evitar seguir creciendo innecesariamente
      if (bestFallback && radiusM >= 15000) {
        break;
      }
    }

    const chosen = bestIndexable || bestFallback || null;
    state.snapCache.set(cacheKey, chosen);
    return chosen;
  }

  async function triggerRouteRoadSnap() {
    if (!state.selectedFire) return;
    if (state.snapAbort) state.snapAbort.abort();
    const controller = new AbortController();
    state.snapAbort = controller;

    const ptA = { lat: state.analysisPoint.lat, lon: state.analysisPoint.lon };
    const ptB = { lat: state.selectedFire.lat, lon: state.selectedFire.lon };

    state.routeSnap = { status: "loading", a: null, b: null, errorMsg: "" };
    updateRouteUI();

    try {
      const [resA, resB] = await Promise.all([
        queryOverpassNearestRoad(ptA.lat, ptA.lon, controller.signal),
        queryOverpassNearestRoad(ptB.lat, ptB.lon, controller.signal),
      ]);
      if (controller.signal.aborted) return;
      state.routeSnap = { status: "done", a: resA, b: resB, errorMsg: "" };
      updateRouteUI();
    } catch (err) {
      if (err && (err.message === "ABORTED" || err.name === "AbortError")) return;
      state.routeSnap = {
        status: "error",
        a: null,
        b: null,
        errorMsg: "Overpass no disponible; usando coords exactas",
      };
      updateRouteUI();
    }
  }

  function buildFireShareSummary(fire) {
    const p = toBotParts(fire.utcMs);
    const cat = getTempCategory(fire.tempC);
    const utm = latLonToUtm(fire.lat, fire.lon);
    const fam = fire.satFamily || getSatelliteFamily(fire);
    const persistStr = fire._persistDays >= 2 ? `\nPersistencia: ${fire._persistDays} días (~1 km)` : "";
    const mapsUrl =
      state.selectedFire && state.selectedFire.id === fire.id
        ? getGoogleMapsRouteUrl()
        : getGoogleMapsRouteUrl(fire);
    return [
      `Foco de calor — Monitor Forestal SIV`,
      `Severidad: ${cat.label} (${formatNumber(fire.tempC, 1)} °C) · FRP: ${formatNumber(fire.frp, 1)} MW`,
      `Fecha/Hora: ${p.shortDate} ${p.hhmm} BOT · Confianza: ${fire.confidencePct}%`,
      `Sensor: ${fam} (${fire.satellite || fire.instrument || "N/D"})`,
      `Ámbito: ${fire.insideAE ? "Dentro de AE" : "Amortiguamiento BBOX"}${persistStr}`,
      `Coords: ${fire.lat.toFixed(5)}, ${fire.lon.toFixed(5)}`,
      `UTM: ${utm.text}`,
      `Ruta: ${mapsUrl}`,
    ].join("\n");
  }

  async function copyFireCoords(fire) {
    if (!fire) return;
    const utm = latLonToUtm(fire.lat, fire.lon);
    const text = `WGS84: ${fire.lat.toFixed(6)}, ${fire.lon.toFixed(6)} | ${utm.text}`;
    const ok = await copyTextToClipboard(text);
    showToast(ok ? "Coordenadas (decimal y UTM/EPSG) copiadas." : "No se pudo copiar al portapapeles.");
  }

  async function shareFireToChat(fire) {
    if (!fire) return;
    const summary = buildFireShareSummary(fire);
    const mapsUrl =
      state.selectedFire && state.selectedFire.id === fire.id
        ? getGoogleMapsRouteUrl()
        : getGoogleMapsRouteUrl(fire);

    try {
      const tg = window.Telegram && window.Telegram.WebApp;
      if (tg && typeof tg.openTelegramLink === "function") {
        const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(mapsUrl)}&text=${encodeURIComponent(summary)}`;
        tg.openTelegramLink(shareUrl);
        return;
      }
    } catch {
      // Fallback
    }

    if (navigator.share) {
      try {
        await navigator.share({ title: "Foco de calor — SIV", text: summary });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }

    const ok = await copyTextToClipboard(summary);
    showToast(
      ok
        ? "Resumen copiado listo para pegar en Telegram."
        : "No se pudo compartir automáticamente.",
      3400
    );
  }

  function updateRouteUI() {
    const a = state.analysisPoint;
    const b = state.selectedFire;

    el.routeALabel.textContent = `${a.label} (${a.lat.toFixed(4)}, ${a.lon.toFixed(4)})`;

    if (state.layers.routeLine && state.map) {
      state.map.removeLayer(state.layers.routeLine);
      state.layers.routeLine = null;
    }
    if (state.layers.selectedFireRing && state.map) {
      state.map.removeLayer(state.layers.selectedFireRing);
      state.layers.selectedFireRing = null;
    }
    if (state.layers.snapHelpers && state.map) {
      state.layers.snapHelpers.clearLayers();
    }

    const setGmapsBtnState = (text, isFallback) => {
      const span = el.btnOpenGmaps.querySelector("span");
      if (span) span.textContent = text;
      el.btnOpenGmaps.classList.toggle("is-fallback", Boolean(isFallback));
    };

    if (!b) {
      el.routeBLabel.textContent = "Toca un foco en el mapa";
      el.routeBLabel.classList.add("route-empty");
      el.routeDistanceVal.textContent = "-- km";
      el.routeSnapStatus.textContent = "Sin ajuste a vía";
      el.routeSnapStatus.className = "route-snap-status";
      el.btnOpenGmaps.disabled = true;
      setGmapsBtnState("Abrir en Google Maps", false);
      el.btnCopyFireCoords.disabled = true;
      el.btnShareFire.disabled = true;
      el.btnRouteClearB.classList.add("hidden");
      return;
    }

    const cat = getTempCategory(b.tempC);
    const { a: routeA, b: routeB } = getActiveRouteEndpoints();
    const distKm = haversineKm(routeA.lat, routeA.lon, routeB.lat, routeB.lon);
    el.routeBLabel.textContent = `${cat.label} ${formatNumber(b.tempC, 1)} °C (${b.lat.toFixed(4)}, ${b.lon.toFixed(4)})`;
    el.routeBLabel.classList.remove("route-empty");
    el.routeDistanceVal.textContent = formatDistanceSi(distKm);
    el.btnOpenGmaps.disabled = false;
    el.btnCopyFireCoords.disabled = false;
    el.btnShareFire.disabled = false;
    el.btnRouteClearB.classList.remove("hidden");

    // Estado del snapping Overpass API + fallback a marcador exacto si no hay vía cercana (<10 km) o falla Overpass
    const rs = state.routeSnap;
    const fallbackActive = isRouteFallbackActive();
    if (rs.status === "loading") {
      el.routeSnapStatus.textContent = "Buscando vía indexable cercana (2→5→15→30 km)…";
      el.routeSnapStatus.className = "route-snap-status snapping";
      setGmapsBtnState("Buscando vía…", false);
    } else if (fallbackActive) {
      if (rs.status === "error") {
        el.routeSnapStatus.textContent = "Sin vía registrada / Overpass no disponible: se abrirá marcador exacto";
      } else {
        el.routeSnapStatus.textContent = "No hay vía registrada cercana (<10 km): se abrirá marcador exacto";
      }
      el.routeSnapStatus.className = "route-snap-status warn";
      setGmapsBtnState("Ver foco en Maps (sin vía)", true);
    } else if (rs.status === "done") {
      const tagTipo = (snap) =>
        snap ? (snap.isIndexable ? snap.roadType : `${snap.roadType}, sin vía indexable`) : "";
      const partA = rs.a
        ? `A: +${formatDistanceSi(rs.a.distKm)}${rs.a.roadName ? ` (${rs.a.roadName})` : ` (${tagTipo(rs.a)})`}`
        : "A: coord. directa";
      const partB = rs.b
        ? `B: +${formatDistanceSi(rs.b.distKm)}${rs.b.roadName ? ` (${rs.b.roadName})` : ` (${tagTipo(rs.b)})`}`
        : "B: sin vía ≤10 km";
      el.routeSnapStatus.textContent = `Vía ajustada · ${partA} · ${partB}`;
      el.routeSnapStatus.className = rs.b && rs.b.isIndexable ? "route-snap-status snapped" : "route-snap-status warn";
      setGmapsBtnState("Abrir en Google Maps", false);
    } else {
      el.routeSnapStatus.textContent = "Coordenadas directas";
      el.routeSnapStatus.className = "route-snap-status";
      setGmapsBtnState("Abrir en Google Maps", false);
    }

    if (state.map) {
      state.layers.routeLine = L.polyline(
        [
          [routeA.lat, routeA.lon],
          [routeB.lat, routeB.lon],
        ],
        {
          pane: "routePane",
          color: "#22D3EE",
          weight: 2.2,
          dashArray: "6 6",
          opacity: 0.85,
          interactive: false,
        }
      ).addTo(state.map);

      // Conectores visuales si Overpass reubicó A o B > 30 m
      if (state.layers.snapHelpers && rs.status === "done") {
        const drawSnapHint = (snapObj, origLat, origLon, label) => {
          if (!snapObj || snapObj.distKm < 0.03) return;
          L.polyline(
            [
              [origLat, origLon],
              [snapObj.snapLat, snapObj.snapLon],
            ],
            {
              pane: "routePane",
              color: "#FACC15",
              weight: 1.6,
              dashArray: "3 4",
              opacity: 0.9,
              interactive: false,
            }
          ).addTo(state.layers.snapHelpers);
          L.circleMarker([snapObj.snapLat, snapObj.snapLon], {
            pane: "routePane",
            radius: 4.5,
            color: "#0F1419",
            weight: 1.5,
            fillColor: "#FACC15",
            fillOpacity: 1,
            interactive: false,
          })
            .bindTooltip(`Vía más cercana (${label}): ${formatDistanceSi(snapObj.distKm)}`, {
              direction: "top",
            })
            .addTo(state.layers.snapHelpers);
        };
        drawSnapHint(rs.a, a.lat, a.lon, "A");
        drawSnapHint(rs.b, b.lat, b.lon, "B");
      }

      state.layers.selectedFireRing = L.circleMarker([b.lat, b.lon], {
        pane: "firesPane",
        radius: 14,
        color: "#22D3EE",
        weight: 2.4,
        fill: false,
        opacity: 0.95,
        interactive: false,
      }).addTo(state.map);
    }
  }

  function openGoogleMapsRoute() {
    const url = getGoogleMapsRouteUrl();
    if (!url) return;
    try {
      const tg = window.Telegram && window.Telegram.WebApp;
      if (tg && typeof tg.openLink === "function") {
        tg.openLink(url);
        return;
      }
    } catch {
      // Fallback a window.open
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  /* -------------------------------------------------------------------
     10. RADAR DE LLUVIA (RAINVIEWER + OPCIONAL OPENWEATHERMAP)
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

    const hasOwm = Boolean(owmKey);
    el.toggleOwm.disabled = !hasOwm;
    el.owmToggleWrap.classList.toggle("disabled", !hasOwm);
    if (!hasOwm) {
      state.showOWM = false;
      el.toggleOwm.checked = false;
    }

    if (state.layers.rainViewer) {
      state.map.removeLayer(state.layers.rainViewer);
      state.layers.rainViewer = null;
    }
    if (state.showRainViewer && state.radarMeta) {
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
     11. NASA FIRMS (MULTI-SENSOR NRT + CACHÉ LOCAL)
     ------------------------------------------------------------------- */
  function loadCachedFires() {
    try {
      const raw = safeStorageGet(LS_KEYS.firmsCache);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      const cutoff = Date.now() - 6 * DAY_MS;
      return arr
        .filter((f) => f && Number.isFinite(f.utcMs) && f.utcMs >= cutoff)
        .map((f) => ({
          ...f,
          tempC: normalizeTempC(f.tempC),
          frp: Number.isFinite(Number(f.frp)) ? Number(f.frp) : 0,
        }));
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
    const iBrightTi5 = idx("bright_ti5");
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

      const rawBrightStr =
        iBrightTi4 !== -1 && cols[iBrightTi4] !== ""
          ? cols[iBrightTi4]
          : iBright !== -1 && cols[iBright] !== ""
            ? cols[iBright]
            : iBrightTi5 !== -1 && cols[iBrightTi5] !== ""
              ? cols[iBrightTi5]
              : "";
      const brightK = rawBrightStr !== "" ? Number(rawBrightStr) : NaN;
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
     12. OPEN-METEO (past_days=30, NIVELES 950/850 hPa, ÍNDICES DE RIESGO Y AQI)
     ------------------------------------------------------------------- */
  async function refreshWeatherAndAir() {
    const { lat, lon } = state.analysisPoint;
    const weatherUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&timezone=America%2FLa_Paz&wind_speed_unit=kmh&past_days=30&forecast_days=4` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,dew_point_2m,is_day` +
      `&hourly=temperature_2m,precipitation,visibility,uv_index,dew_point_2m,precipitation_probability,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,temperature_950hPa,temperature_850hPa,relative_humidity_850hPa` +
      `&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset,weather_code`;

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
    renderWindVectorsAndCone();
    renderSolarArc(getActiveSolarUtcMs());
    renderChart();
  }

  function findCurrentHourlyIndex(wx) {
    if (!wx || !wx.hourly || !Array.isArray(wx.hourly.time)) return -1;
    const curTime = wx.current && wx.current.time;
    if (curTime) {
      const hourPrefix = curTime.slice(0, 13);
      const idx = wx.hourly.time.findIndex((t) => String(t).startsWith(hourPrefix));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function getTodayDailyIndex(wx) {
    if (!wx || !wx.daily || !Array.isArray(wx.daily.time)) return -1;
    const todayKey = toBotParts(Date.now()).dateKey;
    const dIdx = wx.daily.time.indexOf(todayKey);
    return dIdx !== -1 ? dIdx : Math.max(0, wx.daily.time.length - 4);
  }

  /* ---- Helpers matemáticos para Índices de Riesgo de Incendio ---- */
  function computeDewPointC(tempC, rhPct) {
    if (!Number.isFinite(tempC) || !Number.isFinite(rhPct) || rhPct <= 0) return NaN;
    const a = 17.27;
    const b = 237.3;
    const alpha = Math.log(Math.max(1, Math.min(100, rhPct)) / 100) + (a * tempC) / (b + tempC);
    return (b * alpha) / (a - alpha);
  }

  function computeVpdKpa(tempC, rhPct) {
    if (!Number.isFinite(tempC) || !Number.isFinite(rhPct)) return NaN;
    const es = 0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3));
    const ea = es * (Math.max(0, Math.min(100, rhPct)) / 100);
    return Math.max(0, es - ea);
  }

  function computeFosbergFFWI(tempC, rhPct, windKmh) {
    if (!Number.isFinite(tempC) || !Number.isFinite(rhPct) || !Number.isFinite(windKmh)) return null;
    const rh = Math.max(0, Math.min(100, rhPct));
    const tf = tempC * (9 / 5) + 32;
    const uMph = Math.max(0, windKmh) * 0.621371;

    let m;
    if (rh <= 10) {
      m = 0.03229 + 0.281073 * rh - 0.000578 * rh * tf;
    } else if (rh <= 50) {
      m = 2.22749 + 0.160107 * rh - 0.01478 * tf;
    } else {
      m = 21.0606 + 0.005565 * rh * rh - 0.00035 * rh * tf - 0.483199 * rh;
    }
    m = Math.max(0, Math.min(30, m));
    const r = m / 30;
    const eta = Math.max(0, Math.min(1, 1 - 2 * r + 1.5 * r * r - 0.5 * r * r * r));
    const ffwi = (eta * Math.sqrt(1 + uMph * uMph)) / 0.3002;
    return { ffwi: Math.max(0, Math.min(100, ffwi)), emc: m };
  }

  function computeHainesLow(wx, hIdx) {
    if (!wx || !wx.hourly || hIdx === -1) return null;
    const t950 = wx.hourly.temperature_950hPa ? wx.hourly.temperature_950hPa[hIdx] : NaN;
    const t850 = wx.hourly.temperature_850hPa ? wx.hourly.temperature_850hPa[hIdx] : NaN;
    const rh850 = wx.hourly.relative_humidity_850hPa ? wx.hourly.relative_humidity_850hPa[hIdx] : NaN;
    if (!Number.isFinite(t950) || !Number.isFinite(t850) || !Number.isFinite(rh850)) return null;

    const td850 = computeDewPointC(t850, rh850);
    if (!Number.isFinite(td850)) return null;

    const deltaT = t950 - t850;
    const spread = t850 - td850;

    // Índice de Haines Low (950–850 hPa)
    const A = deltaT <= 3 ? 1 : deltaT < 8 ? 2 : 3;
    const B = spread <= 5 ? 1 : spread < 10 ? 2 : 3;
    const total = A + B;

    let label = "Bajo";
    let cls = "lvl-good";
    if (total === 4) {
      label = "Moderado";
      cls = "lvl-low";
    } else if (total === 5) {
      label = "Alto";
      cls = "lvl-high";
    } else if (total >= 6) {
      label = "Extremo";
      cls = "lvl-ext";
    }

    return { total, A, B, deltaT, spread, label, cls };
  }

  function computeNesterov30(wx) {
    if (!wx || !wx.daily || !Array.isArray(wx.daily.time)) return null;
    const dIdxToday = getTodayDailyIndex(wx);
    if (dIdxToday < 0) return null;

    const hourlyTimes = (wx.hourly && wx.hourly.time) || [];
    const hTemp = (wx.hourly && wx.hourly.temperature_2m) || [];
    const hRh = (wx.hourly && wx.hourly.relative_humidity_2m) || [];
    const hDew = (wx.hourly && wx.hourly.dew_point_2m) || [];
    const hourlyIdxByKey = new Map();
    for (let i = 0; i < hourlyTimes.length; i++) {
      hourlyIdxByKey.set(String(hourlyTimes[i]).slice(0, 13), i);
    }

    let nesterov = 0;
    let lastResetDate = "";
    const startIdx = Math.max(0, dIdxToday - 30);

    for (let i = startIdx; i <= dIdxToday; i++) {
      const dateStr = wx.daily.time[i];
      const precip = wx.daily.precipitation_sum ? wx.daily.precipitation_sum[i] : 0;
      if (Number.isFinite(precip) && precip >= 3.0) {
        nesterov = 0;
        lastResetDate = dateStr;
        continue;
      }

      // Usar 14:00 BOT como referencia vespertina de secado; respaldo a máx. diaria
      const idx14 = hourlyIdxByKey.get(`${dateStr}T14`);
      let t = idx14 !== undefined ? hTemp[idx14] : NaN;
      let td = idx14 !== undefined ? hDew[idx14] : NaN;
      const rh = idx14 !== undefined ? hRh[idx14] : NaN;
      if (!Number.isFinite(t) && wx.daily.temperature_2m_max) {
        t = wx.daily.temperature_2m_max[i];
      }
      if (!Number.isFinite(td) && Number.isFinite(t) && Number.isFinite(rh)) {
        td = computeDewPointC(t, rh);
      }

      if (Number.isFinite(t) && Number.isFinite(td) && t > 0) {
        nesterov += t * Math.max(0, t - td);
      }
    }

    const val = Math.round(nesterov);
    let label = "Bajo";
    let cls = "lvl-good";
    if (val > 10000) {
      label = "Crítico";
      cls = "lvl-ext";
    } else if (val > 4000) {
      label = "Extremo";
      cls = "lvl-high";
    } else if (val > 1000) {
      label = "Alto";
      cls = "lvl-mod";
    } else if (val > 300) {
      label = "Moderado";
      cls = "lvl-low";
    }

    return { value: val, label, cls, lastResetDate };
  }

  function computeDryDays(wx) {
    if (!wx || !wx.daily || !Array.isArray(wx.daily.time) || !Array.isArray(wx.daily.precipitation_sum)) {
      return null;
    }
    const dIdxToday = getTodayDailyIndex(wx);
    if (dIdxToday < 0) return null;

    let dryDays = 0;
    let lastRainDate = null;
    let lastRainMm = null;
    let found = false;

    for (let i = dIdxToday; i >= 0; i--) {
      const p = wx.daily.precipitation_sum[i];
      if (Number.isFinite(p) && p >= 3.0) {
        lastRainDate = wx.daily.time[i];
        lastRainMm = p;
        found = true;
        break;
      }
      dryDays++;
    }

    let label = "Bajo";
    let cls = "lvl-good";
    if (dryDays >= 21) {
      label = "Crítico";
      cls = "lvl-ext";
    } else if (dryDays >= 14) {
      label = "Alto";
      cls = "lvl-high";
    } else if (dryDays >= 7) {
      label = "Seco";
      cls = "lvl-mod";
    } else if (dryDays >= 3) {
      label = "Moderado";
      cls = "lvl-low";
    }

    return { dryDays, found, lastRainDate, lastRainMm, label, cls };
  }

  function setRiskBadge(elNode, text, cls) {
    if (!elNode) return;
    elNode.textContent = text;
    elNode.className = `badge-level ${cls}`;
  }

  function renderFireRiskIndices(wx, hIdx, curTemp, rhNow, windSpeed, windGusts) {
    if (el.riskCoordsLabel) {
      el.riskCoordsLabel.textContent = `Punto de análisis: ${state.analysisPoint.lat.toFixed(4)}, ${state.analysisPoint.lon.toFixed(4)} · Open-Meteo (past_days=30)`;
    }

    // 1. Regla 30-30-30
    const met = renderRule30(curTemp, rhNow, windSpeed, windGusts);
    if (met === null) {
      el.riskR30Val.textContent = "-- / 3";
      el.riskR30Sub.textContent = "Sin datos suficientes";
    } else {
      el.riskR30Val.textContent = `${met} / 3`;
      el.riskR30Sub.textContent = met === 3 ? "Propagación rápida simultánea" : "T > 30 °C · HR < 30 % · V > 30 km/h";
    }

    // 2. Índice de Haines (Low, 950–850 hPa)
    const haines = computeHainesLow(wx, hIdx);
    if (haines) {
      el.riskHainesVal.textContent = `${haines.total} / 6`;
      setRiskBadge(el.riskHainesBadge, haines.label, haines.cls);
      el.riskHainesSub.textContent = `ΔT 950–850: ${haines.deltaT.toFixed(1)} °C · T−Td: ${haines.spread.toFixed(1)} °C`;
    } else {
      el.riskHainesVal.textContent = "-- / 6";
      setRiskBadge(el.riskHainesBadge, "--", "lvl-neutral");
      el.riskHainesSub.textContent = "Sin niveles 950/850 hPa";
    }

    // 3. Índice de Nesterov (past_days=30, reinicio ≥ 3 mm)
    const nest = computeNesterov30(wx);
    if (nest) {
      el.riskNesterovVal.textContent = nest.value.toLocaleString("es-BO");
      setRiskBadge(el.riskNesterovBadge, nest.label, nest.cls);
      const resetFmt = nest.lastResetDate ? `${nest.lastResetDate.slice(8, 10)}/${nest.lastResetDate.slice(5, 7)}` : "sin reinicio en 30 d";
      el.riskNesterovSub.textContent = nest.lastResetDate ? `Reinicio ≥3 mm: ${resetFmt}` : "Acumulado 30 d sin lluvia ≥3 mm";
    } else {
      el.riskNesterovVal.textContent = "--";
      setRiskBadge(el.riskNesterovBadge, "--", "lvl-neutral");
      el.riskNesterovSub.textContent = "Acumulado 30 d (reinicio ≥ 3 mm)";
    }

    // 4. Índice de Fosberg (FFWI)
    const effWind = Number.isFinite(windSpeed) ? windSpeed : windGusts;
    const fos = computeFosbergFFWI(curTemp, rhNow, effWind);
    if (fos) {
      const fVal = Math.round(fos.ffwi);
      let fLabel = "Bajo";
      let fCls = "lvl-good";
      if (fVal >= 80) {
        fLabel = "Extremo";
        fCls = "lvl-ext";
      } else if (fVal >= 60) {
        fLabel = "Muy alto";
        fCls = "lvl-high";
      } else if (fVal >= 40) {
        fLabel = "Alto";
        fCls = "lvl-mod";
      } else if (fVal >= 20) {
        fLabel = "Moderado";
        fCls = "lvl-low";
      }
      el.riskFfwiVal.textContent = String(fVal);
      setRiskBadge(el.riskFfwiBadge, fLabel, fCls);
      el.riskFfwiSub.textContent = `Viento: ${Math.round(effWind)} km/h · m eq.: ${fos.emc.toFixed(1)}%`;
    } else {
      el.riskFfwiVal.textContent = "--";
      setRiskBadge(el.riskFfwiBadge, "--", "lvl-neutral");
      el.riskFfwiSub.textContent = "T, HR y viento superficial";
    }

    // 5. VPD (kPa) y Punto de Rocío (°C)
    const vpd = computeVpdKpa(curTemp, rhNow);
    const dewFromApi = wx && wx.current && Number.isFinite(wx.current.dew_point_2m) ? wx.current.dew_point_2m : NaN;
    const td = Number.isFinite(dewFromApi) ? dewFromApi : computeDewPointC(curTemp, rhNow);
    if (Number.isFinite(vpd)) {
      let vLabel = "Húmedo";
      let vCls = "lvl-good";
      if (vpd > 3.5) {
        vLabel = "Crítico";
        vCls = "lvl-ext";
      } else if (vpd > 2.5) {
        vLabel = "Muy seco";
        vCls = "lvl-high";
      } else if (vpd > 1.5) {
        vLabel = "Seco";
        vCls = "lvl-mod";
      } else if (vpd >= 0.8) {
        vLabel = "Moderado";
        vCls = "lvl-low";
      }
      el.riskVpdVal.textContent = `${vpd.toFixed(2)} kPa`;
      setRiskBadge(el.riskVpdBadge, vLabel, vCls);
      el.riskVpdSub.textContent = Number.isFinite(td)
        ? `Punto de rocío: ${td.toFixed(1)} °C · secado`
        : "Déficit de presión de vapor";
    } else {
      el.riskVpdVal.textContent = "-- kPa";
      setRiskBadge(el.riskVpdBadge, "--", "lvl-neutral");
      el.riskVpdSub.textContent = "Td: -- °C · secado de combustible";
    }

    // 6. Días sin lluvia efectiva (>= 3 mm en past_days=30)
    const dry = computeDryDays(wx);
    if (dry) {
      el.riskDryDaysVal.textContent = dry.found ? `${dry.dryDays} d` : `≥${dry.dryDays} d`;
      setRiskBadge(el.riskDryDaysBadge, dry.label, dry.cls);
      if (dry.found && dry.lastRainDate) {
        const dFmt = `${dry.lastRainDate.slice(8, 10)}/${dry.lastRainDate.slice(5, 7)}`;
        el.riskDryDaysSub.textContent = `Última ≥3 mm: ${dFmt} (${dry.lastRainMm.toFixed(1)} mm)`;
      } else {
        el.riskDryDaysSub.textContent = "Sin lluvia ≥ 3 mm en últimos 30 d";
      }
    } else {
      el.riskDryDaysVal.textContent = "-- d";
      setRiskBadge(el.riskDryDaysBadge, "--", "lvl-neutral");
      el.riskDryDaysSub.textContent = "Umbral ≥ 3 mm en past_days=30";
    }
  }

  function getLast24hPrecipSum(wx, hIdx, dIdx) {
    if (wx && wx.hourly && Array.isArray(wx.hourly.precipitation) && hIdx !== -1) {
      let sum = 0;
      let count = 0;
      const start = Math.max(0, hIdx - 23);
      for (let i = start; i <= hIdx; i++) {
        const v = wx.hourly.precipitation[i];
        if (Number.isFinite(v)) {
          sum += v;
          count++;
        }
      }
      if (count > 0) return sum;
    }
    if (wx && wx.daily && Array.isArray(wx.daily.precipitation_sum) && dIdx !== -1) {
      const dVal = wx.daily.precipitation_sum[dIdx];
      if (Number.isFinite(dVal)) return dVal;
    }
    return null;
  }

  function getTodayMaxWindSpeed(wx, todayKey, dIdx) {
    if (wx && wx.daily && Array.isArray(wx.daily.wind_speed_10m_max) && dIdx !== -1) {
      const v = wx.daily.wind_speed_10m_max[dIdx];
      if (Number.isFinite(v)) return v;
    }
    if (wx && wx.hourly && Array.isArray(wx.hourly.time) && Array.isArray(wx.hourly.wind_speed_10m)) {
      let maxVal = -Infinity;
      for (let i = 0; i < wx.hourly.time.length; i++) {
        if (String(wx.hourly.time[i]).startsWith(todayKey)) {
          const v = wx.hourly.wind_speed_10m[i];
          if (Number.isFinite(v) && v > maxVal) maxVal = v;
        }
      }
      if (Number.isFinite(maxVal)) return maxVal;
    }
    return null;
  }

  function getTodayMaxGust(wx, todayKey, dIdx = -1) {
    if (wx && wx.daily && Array.isArray(wx.daily.wind_gusts_10m_max) && dIdx !== -1) {
      const v = wx.daily.wind_gusts_10m_max[dIdx];
      if (Number.isFinite(v)) return v;
    }
    if (!wx || !wx.hourly || !Array.isArray(wx.hourly.time) || !Array.isArray(wx.hourly.wind_gusts_10m)) {
      return null;
    }
    let maxVal = -Infinity;
    for (let i = 0; i < wx.hourly.time.length; i++) {
      if (String(wx.hourly.time[i]).startsWith(todayKey)) {
        const v = wx.hourly.wind_gusts_10m[i];
        if (Number.isFinite(v) && v > maxVal) maxVal = v;
      }
    }
    return Number.isFinite(maxVal) ? maxVal : null;
  }

  function renderStatusStrip() {
    const wx = state.weatherData;
    const cur = wx && wx.current;
    if (!cur) return;

    const dIdx = getTodayDailyIndex(wx);
    const hIdx = findCurrentHourlyIndex(wx);
    const todayKey = toBotParts(Date.now()).dateKey;

    const tMax = dIdx !== -1 && wx.daily.temperature_2m_max ? wx.daily.temperature_2m_max[dIdx] : null;
    const tMin = dIdx !== -1 && wx.daily.temperature_2m_min ? wx.daily.temperature_2m_min[dIdx] : null;

    if (Number.isFinite(cur.temperature_2m)) {
      const rangeStr =
        Number.isFinite(tMax) && Number.isFinite(tMin)
          ? ` (${Math.round(tMax)}° / ${Math.round(tMin)}°)`
          : "";
      el.curTemp.textContent = `${cur.temperature_2m.toFixed(1)} °C${rangeStr}`;
    } else {
      el.curTemp.textContent = "-- °C (--° / --°)";
    }

    const precipNow = Number.isFinite(cur.precipitation) ? cur.precipitation : null;
    const precip24 = getLast24hPrecipSum(wx, hIdx, dIdx);
    if (precipNow !== null) {
      const p24Text = precip24 !== null ? ` (24h: ${precip24.toFixed(1)} mm)` : "";
      el.curPrecip.textContent = `${precipNow.toFixed(1)} mm${p24Text}`;
    } else {
      el.curPrecip.textContent = "-- mm (24h: -- mm)";
    }

    const windSpeed = Number.isFinite(cur.wind_speed_10m) ? Math.round(cur.wind_speed_10m) : null;
    const windCard = Number.isFinite(cur.wind_direction_10m) ? degToCardinalEs(cur.wind_direction_10m) : "--";
    const windMaxDay = getTodayMaxWindSpeed(wx, todayKey, dIdx);
    const gustMaxDay = getTodayMaxGust(wx, todayKey, dIdx);
    if (windSpeed !== null) {
      const ctxParts = [];
      if (Number.isFinite(windMaxDay)) ctxParts.push(`Máx ${Math.round(windMaxDay)}`);
      if (Number.isFinite(gustMaxDay)) ctxParts.push(`Ráf. ${Math.round(gustMaxDay)}`);
      const ctxStr = ctxParts.length ? ` (${ctxParts.join(" · ")})` : "";
      el.curWind.textContent = `${windSpeed} km/h ${windCard}${ctxStr}`;
    } else {
      el.curWind.textContent = "-- km/h -- (Máx -- · Ráf. --)";
    }
  }

  function getAqiInfo(aqi) {
    if (!Number.isFinite(aqi)) return { label: "--", cls: "lvl-neutral" };
    if (aqi <= 50) return { label: "Buena", cls: "lvl-good" };
    if (aqi <= 100) return { label: "Moderada", cls: "lvl-low" };
    if (aqi <= 150) return { label: "Sensibles", cls: "lvl-mod" };
    if (aqi <= 200) return { label: "Dañina", cls: "lvl-high" };
    return { label: "Muy dañina", cls: "lvl-ext" };
  }

  function renderRule30(tempC, rhPct, windSpeed, windGusts) {
    const hasTemp = Number.isFinite(tempC);
    const hasRh = Number.isFinite(rhPct);
    const hasWind = Number.isFinite(windSpeed) || Number.isFinite(windGusts);

    const effWind = hasWind
      ? Math.max(Number.isFinite(windSpeed) ? windSpeed : 0, Number.isFinite(windGusts) ? windGusts : 0)
      : null;

    const cTemp = hasTemp && tempC > 30;
    const cRh = hasRh && rhPct < 30;
    const cWind = effWind !== null && effWind > 30;

    const updateCond = (card, valEl, stateEl, hasData, valueText, triggered) => {
      card.classList.toggle("triggered", Boolean(hasData && triggered));
      card.classList.toggle("ok", Boolean(hasData && !triggered));
      valEl.textContent = valueText;
      stateEl.textContent = !hasData ? "Sin datos" : triggered ? "Cumple riesgo" : "Bajo umbral";
    };

    updateCond(el.rule30Temp, el.rule30TempVal, el.rule30TempState, hasTemp, hasTemp ? `${tempC.toFixed(1)} °C` : "-- °C", cTemp);
    updateCond(el.rule30Rh, el.rule30RhVal, el.rule30RhState, hasRh, hasRh ? `${Math.round(rhPct)} %` : "-- %", cRh);

    const windText =
      Number.isFinite(windSpeed) && Number.isFinite(windGusts)
        ? `${Math.round(windSpeed)} / ráf. ${Math.round(windGusts)} km/h`
        : effWind !== null
          ? `${Math.round(effWind)} km/h`
          : "-- km/h";
    updateCond(el.rule30Wind, el.rule30WindVal, el.rule30WindState, hasWind, windText, cWind);

    if (!hasTemp && !hasRh && !hasWind) {
      el.rule30Badge.textContent = "--";
      el.rule30Badge.className = "badge-level lvl-neutral";
      el.rule30Summary.textContent = "Sin datos meteorológicos suficientes para evaluar la Regla 30-30-30.";
      return null;
    }

    const met = [cTemp, cRh, cWind].filter(Boolean).length;
    if (met === 0) {
      el.rule30Badge.textContent = "Bajo";
      el.rule30Badge.className = "badge-level lvl-good";
      el.rule30Summary.textContent = "No se supera ninguno de los tres umbrales críticos (Temp > 30 °C, Humedad < 30 %, Viento/Ráfagas > 30 km/h).";
    } else if (met === 1) {
      el.rule30Badge.textContent = "Moderado";
      el.rule30Badge.className = "badge-level lvl-low";
      el.rule30Summary.textContent = "Se cumple 1 de las 3 condiciones. Mantener vigilancia ante posibles cambios vespertinos.";
    } else if (met === 2) {
      el.rule30Badge.textContent = "Alto";
      el.rule30Badge.className = "badge-level lvl-high";
      el.rule30Summary.textContent = "Se cumplen 2 de las 3 condiciones de la Regla 30-30-30. Riesgo elevado de propagación si inicia fuego.";
    } else {
      el.rule30Badge.textContent = "Extremo";
      el.rule30Badge.className = "badge-level lvl-ext";
      el.rule30Summary.textContent = "ALERTA: Se cumplen las 3 condiciones simultáneas (Temp > 30 °C, Humedad < 30 % y Viento/Ráfagas > 30 km/h). Condición favorable para incendios de rápida propagación.";
    }
    return met;
  }

  function renderWeatherCards() {
    const wx = state.weatherData;
    const aq = state.airData;

    el.weatherCoordsLabel.textContent = `Punto de análisis: ${state.analysisPoint.lat.toFixed(4)}, ${state.analysisPoint.lon.toFixed(4)} · Open-Meteo`;

    if (wx && wx.current) {
      const cur = wx.current;
      const hIdx = findCurrentHourlyIndex(wx);
      const todayKey = toBotParts(Date.now()).dateKey;
      const dIdx = getTodayDailyIndex(wx);

      const gustNow = Number.isFinite(cur.wind_gusts_10m)
        ? cur.wind_gusts_10m
        : hIdx !== -1 && wx.hourly.wind_gusts_10m
          ? wx.hourly.wind_gusts_10m[hIdx]
          : null;
      const gustMaxDay = getTodayMaxGust(wx, todayKey, dIdx);
      el.wxGusts.textContent = Number.isFinite(gustNow)
        ? `${Math.round(gustNow)} km/h`
        : Number.isFinite(gustMaxDay)
          ? `${Math.round(gustMaxDay)} km/h`
          : "-- km/h";
      el.wxGustsSub.textContent = Number.isFinite(gustMaxDay)
        ? `Máx. hoy: ${Math.round(gustMaxDay)} km/h`
        : "wind_gusts_10m";

      const rhNow = Number.isFinite(cur.relative_humidity_2m)
        ? cur.relative_humidity_2m
        : hIdx !== -1 && wx.hourly.relative_humidity_2m
          ? wx.hourly.relative_humidity_2m[hIdx]
          : null;
      el.wxHumidity.textContent = Number.isFinite(rhNow) ? `${Math.round(rhNow)} %` : "-- %";

      const tMax = dIdx !== -1 && wx.daily.temperature_2m_max ? wx.daily.temperature_2m_max[dIdx] : null;
      const tMin = dIdx !== -1 && wx.daily.temperature_2m_min ? wx.daily.temperature_2m_min[dIdx] : null;
      el.wxTempRange.textContent =
        Number.isFinite(tMax) && Number.isFinite(tMin)
          ? `${Math.round(tMax)}° / ${Math.round(tMin)}°`
          : "--° / --°";

      el.wxPressure.textContent = Number.isFinite(cur.surface_pressure)
        ? `${Math.round(cur.surface_pressure)} hPa`
        : "-- hPa";

      const visM = hIdx !== -1 && wx.hourly.visibility ? wx.hourly.visibility[hIdx] : null;
      el.wxVisibility.textContent = Number.isFinite(visM) ? `${(visM / 1000).toFixed(1)} km` : "-- km";

      const precipProbNow =
        hIdx !== -1 && wx.hourly.precipitation_probability
          ? wx.hourly.precipitation_probability[hIdx]
          : null;
      const precipProbMax =
        dIdx !== -1 && wx.daily.precipitation_probability_max
          ? wx.daily.precipitation_probability_max[dIdx]
          : null;
      el.wxPrecipProb.textContent = Number.isFinite(precipProbNow)
        ? `${Math.round(precipProbNow)} %`
        : Number.isFinite(precipProbMax)
          ? `${Math.round(precipProbMax)} %`
          : "-- %";
      el.wxPrecipProbSub.textContent = Number.isFinite(precipProbMax)
        ? `Máx. hoy: ${Math.round(precipProbMax)} %`
        : "Probabilidad horaria";

      el.wxElev.textContent = Number.isFinite(wx.elevation)
        ? `${Math.round(wx.elevation)} m s.n.m.`
        : "-- m s.n.m.";

      const uvNow = hIdx !== -1 && wx.hourly.uv_index ? wx.hourly.uv_index[hIdx] : null;
      const uvMax = dIdx !== -1 && wx.daily.uv_index_max ? wx.daily.uv_index_max[dIdx] : null;
      el.wxUv.textContent = Number.isFinite(uvNow) ? uvNow.toFixed(1) : Number.isFinite(uvMax) ? uvMax.toFixed(1) : "--";
      el.wxUvSub.textContent = Number.isFinite(uvMax) ? `Máx. hoy: ${uvMax.toFixed(1)}` : "Actual / máx. día";

      el.wxClouds.textContent = Number.isFinite(cur.cloud_cover) ? `${Math.round(cur.cloud_cover)} %` : "-- %";

      const sunToday = getSunTimesForUtc(Date.now());
      el.wxSunrise.textContent = `${formatMinutesHHMM(sunToday.sunriseMin)} BOT`;
      el.wxSunset.textContent = `${formatMinutesHHMM(sunToday.sunsetMin)} BOT`;

      renderFireRiskIndices(wx, hIdx, cur.temperature_2m, rhNow, cur.wind_speed_10m, gustNow);
    } else {
      const sunToday = getSunTimesForUtc(Date.now());
      el.wxSunrise.textContent = `${formatMinutesHHMM(sunToday.sunriseMin)} BOT`;
      el.wxSunset.textContent = `${formatMinutesHHMM(sunToday.sunsetMin)} BOT`;
      renderFireRiskIndices(null, -1, NaN, NaN, NaN, NaN);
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
     13. REPRODUCTOR 24 H (CEIL EN BOT) + ARCO SOLAR DINÁMICO
     ------------------------------------------------------------------- */
  function buildPlayerWindow(nowUtcMs = Date.now()) {
    const bot = new Date(nowUtcMs + BOT_OFFSET_MS);
    const hasFraction = bot.getUTCMinutes() > 0 || bot.getUTCSeconds() > 0 || bot.getUTCMilliseconds() > 0;
    const endBotMs = Date.UTC(
      bot.getUTCFullYear(),
      bot.getUTCMonth(),
      bot.getUTCDate(),
      bot.getUTCHours() + (hasFraction ? 1 : 0),
      0,
      0,
      0
    );
    const endUtcMs = endBotMs - BOT_OFFSET_MS;
    const startUtcMs = endUtcMs - DAY_MS;

    const steps = [];
    for (let i = 0; i <= 24; i++) {
      steps.push(startUtcMs + i * HOUR_MS);
    }

    return {
      startUtcMs,
      endUtcMs,
      steps,
      startParts: toBotParts(startUtcMs),
      endParts: toBotParts(endUtcMs),
    };
  }

  function ensurePlayerWindow() {
    const now = Date.now();
    if (!state.playerWindow || Math.abs(now - state.playerWindow.endUtcMs) > HOUR_MS + 5 * 60 * 1000) {
      state.playerWindow = buildPlayerWindow(now);
    }
    return state.playerWindow;
  }

  /**
   * Asigna un foco al paso horario 0..24:
   * - Paso 0 (H ayer): excepción del primer paso, captura el borde exacto startUtcMs.
   * - Pasos 1..24: intervalo semiabierto (horaAnterior, horaActual].
   */
  function getFirePlayerStep(utcMs, win) {
    if (utcMs < win.startUtcMs || utcMs > win.endUtcMs) return -1;
    if (utcMs === win.startUtcMs) return 0;
    const idx = Math.ceil((utcMs - win.startUtcMs) / HOUR_MS);
    return Math.max(1, Math.min(24, idx));
  }

  function getActiveSolarUtcMs() {
    const win = ensurePlayerWindow();
    if (state.playerMode === "hourly") {
      return win.steps[Math.max(0, Math.min(24, state.playerStep))];
    }
    return Date.now();
  }

  function updatePlayerTicks() {
    const win = ensurePlayerWindow();
    el.tick0.textContent = `${win.startParts.hhmm} ayer`;
    el.tick6.textContent = toBotParts(win.steps[6]).hhmm;
    el.tick12.textContent = toBotParts(win.steps[12]).hhmm;
    el.tick18.textContent = toBotParts(win.steps[18]).hhmm;
    el.tick24.textContent = `${win.endParts.hhmm} hoy`;
    el.playerWindowLabel.textContent = `Ventana 24 h: ${win.startParts.hhmm} ayer → ${win.endParts.hhmm} hoy (BOT)`;
  }

  function renderSolarArc(activeUtcMs) {
    const svg = el.solarArcSvg;
    if (!svg) return;

    const p = toBotParts(activeUtcMs);
    const sun = getSunTimesForUtc(activeUtcMs);
    const { sunriseMin, sunsetMin, solarNoonMin, source } = sun;
    const curMin = p.minutesOfDay;

    const xLeft = 20;
    const xRight = 340;
    const width = xRight - xLeft;
    const yHorizon = 48;
    const arcHeight = 32;

    const minToX = (m) => xLeft + (Math.max(0, Math.min(1440, m)) / 1440) * width;
    const xRise = minToX(sunriseMin);
    const xNoon = minToX(solarNoonMin);
    const xSet = minToX(sunsetMin);
    const xCur = minToX(curMin);

    const isDay = curMin >= sunriseMin && curMin <= sunsetMin;
    const daylightSpan = Math.max(1, sunsetMin - sunriseMin);

    const dayPoint = (m) => {
      const frac = Math.max(0, Math.min(1, (m - sunriseMin) / daylightSpan));
      const x = minToX(m);
      const y = yHorizon - Math.sin(frac * Math.PI) * arcHeight;
      return { x, y };
    };

    // Trayectoria solar completa entre salida y puesta
    const samples = 28;
    let arcPath = "";
    let progPath = "";
    for (let i = 0; i <= samples; i++) {
      const m = sunriseMin + (daylightSpan * i) / samples;
      const pt = dayPoint(m);
      arcPath += `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
    }

    let areaPath = "";
    if (isDay) {
      const progSamples = 20;
      const curSpan = Math.max(0, curMin - sunriseMin);
      for (let i = 0; i <= progSamples; i++) {
        const m = sunriseMin + (curSpan * i) / progSamples;
        const pt = dayPoint(m);
        progPath += `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)} `;
      }
      areaPath = `${progPath} L${xCur.toFixed(1)},${yHorizon} L${xRise.toFixed(1)},${yHorizon} Z`;
    }

    const activePos = isDay ? dayPoint(curMin) : { x: xCur, y: yHorizon };

    const nearRise = Math.abs(curMin - sunriseMin) <= 28;
    const nearSet = Math.abs(curMin - sunsetMin) <= 28;
    const phaseName = nearRise ? "Amanecer" : nearSet ? "Atardecer" : isDay ? "Día" : "Noche";

    el.solarPhaseWrap.classList.toggle("is-night", !isDay && !nearRise && !nearSet);
    el.solarPhaseLabel.textContent = `${phaseName} · ${p.hhmm} BOT`;
    el.solarSourceLabel.textContent = source;

    el.solarPhaseIcon.innerHTML = isDay || nearRise || nearSet
      ? `<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2" />`
      : `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />`;

    const sunColor = isDay ? "#FBBF24" : "#93C5FD";
    const glowColor = isDay ? "rgba(251, 191, 36, 0.35)" : "rgba(147, 197, 253, 0.25)";

    svg.innerHTML = `
      <defs>
        <linearGradient id="solarFillGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.38" />
          <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <line x1="${xLeft}" y1="${yHorizon}" x2="${xRight}" y2="${yHorizon}" stroke="#334155" stroke-width="1.2" stroke-dasharray="3 3" />
      <path d="${arcPath}" fill="none" stroke="rgba(250, 204, 21, 0.32)" stroke-width="1.8" stroke-dasharray="4 3" />
      ${areaPath ? `<path d="${areaPath}" fill="url(#solarFillGrad)" />` : ""}
      ${progPath ? `<path d="${progPath}" fill="none" stroke="#FBBF24" stroke-width="2.3" stroke-linecap="round" />` : ""}
      <line x1="${xCur.toFixed(1)}" y1="${activePos.y.toFixed(1)}" x2="${xCur.toFixed(1)}" y2="${yHorizon + 4}" stroke="${sunColor}" stroke-width="1" stroke-opacity="0.55" />
      <circle cx="${xRise.toFixed(1)}" cy="${yHorizon}" r="2.6" fill="#FCD34D" />
      <circle cx="${xNoon.toFixed(1)}" cy="${(yHorizon - arcHeight).toFixed(1)}" r="2.2" fill="#FDE68A" fill-opacity="0.8" />
      <circle cx="${xSet.toFixed(1)}" cy="${yHorizon}" r="2.6" fill="#FB923C" />
      <circle cx="${activePos.x.toFixed(1)}" cy="${activePos.y.toFixed(1)}" r="7.5" fill="${glowColor}" />
      <circle cx="${activePos.x.toFixed(1)}" cy="${activePos.y.toFixed(1)}" r="4.2" fill="${sunColor}" stroke="#0F1419" stroke-width="1.4" />
      <text x="${xRise.toFixed(1)}" y="64" text-anchor="middle" fill="#9BA7B4" font-size="9" font-family="Inter, sans-serif">Salida ${formatMinutesHHMM(sunriseMin)}</text>
      <text x="${xNoon.toFixed(1)}" y="11" text-anchor="middle" fill="#FDE68A" font-size="8.8" font-family="Inter, sans-serif">Cúspide ${formatMinutesHHMM(solarNoonMin)}</text>
      <text x="${xSet.toFixed(1)}" y="64" text-anchor="middle" fill="#9BA7B4" font-size="9" font-family="Inter, sans-serif">Puesta ${formatMinutesHHMM(sunsetMin)}</text>
    `;
  }

  function renderPlayerBadges() {
    const track = el.playerBadgesTrack;
    if (!track) return;
    const win = ensurePlayerWindow();

    // Contar focos por paso horario respetando ámbito, confianza, severidad, familia y persistencia
    const baseList = getFilteredForPlayerBadges();
    const counts = new Int32Array(25);
    for (const f of baseList) {
      const step = getFirePlayerStep(f.utcMs, win);
      if (step >= 0 && step <= 24) counts[step]++;
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i <= 24; i++) {
      if (counts[i] <= 0) continue;
      const pct = (i / 24) * 100;
      const sp = toBotParts(win.steps[i]);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hour-badge";
      if (state.playerMode === "hourly") {
        if (i === state.playerStep) btn.classList.add("active");
        else if (i < state.playerStep) btn.classList.add("past");
      }
      btn.style.left = `${pct}%`;
      btn.textContent = String(counts[i]);
      btn.title = `${sp.hhmm} BOT: ${counts[i]} ${counts[i] === 1 ? "foco" : "focos"} (tocar para saltar)`;
      btn.setAttribute("aria-label", `${sp.hhmm} BOT, ${counts[i]} focos`);
      btn.addEventListener("click", () => {
        stopPlayer();
        ensurePlayerWindow();
        state.playerMode = "hourly";
        state.playerStep = i;
        updatePlayerUI();
        renderFiresOnMap();
      });
      frag.appendChild(btn);
    }

    track.innerHTML = "";
    track.appendChild(frag);
  }

  function updatePlayerUI() {
    const win = ensurePlayerWindow();
    updatePlayerTicks();

    if (state.playerMode === "all") {
      el.playerHourLabel.textContent = `Días activos (${formatActiveDaysLabel()})`;
      el.btnPlayerAll.classList.add("active");
      el.btnPlayerAll.textContent = "Ver días";
      el.timeSlider.value = "24";
    } else {
      const stepUtc = win.steps[state.playerStep];
      const sp = toBotParts(stepUtc);
      const todayKey = toBotParts(Date.now()).dateKey;
      const dayTag = sp.dateKey === todayKey ? "Hoy" : "Ayer";
      el.playerHourLabel.textContent = `Hasta ${sp.hhmm} ${dayTag} BOT`;
      el.btnPlayerAll.classList.remove("active");
      el.btnPlayerAll.textContent = "Salir 24 h";
      el.timeSlider.value = String(state.playerStep);
    }

    const playing = Boolean(state.playTimer);
    el.iconPlay.classList.toggle("hidden", playing);
    el.iconPause.classList.toggle("hidden", !playing);

    renderPlayerBadges();
    renderSolarArc(getActiveSolarUtcMs());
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
    state.playerWindow = buildPlayerWindow(Date.now());
    if (state.playerMode === "all" || state.playerStep >= 24) {
      state.playerStep = 0;
    }
    state.playerMode = "hourly";
    updatePlayerUI();
    renderFiresOnMap();

    state.playTimer = setInterval(() => {
      if (state.playerStep >= 24) {
        stopPlayer();
        return;
      }
      state.playerStep += 1;
      updatePlayerUI();
      renderFiresOnMap();
    }, 650);
    updatePlayerUI();
  }

  /* -------------------------------------------------------------------
     14. FILTRADO ESPACIAL / CONFIABILIDAD / SEVERIDAD / SATÉLITE / PERSISTENCIA / DÍAS / 24 H
     ------------------------------------------------------------------- */
  function getActiveDayKeys() {
    const keys = new Set();
    for (const offset of state.activeDays) {
      keys.add(getBotDayKeyOffset(offset).dateKey);
    }
    return keys;
  }

  function isTodaySlotEnabled(slotIdx) {
    const curHourBot = toBotParts(Date.now()).hour;
    return slotIdx * 6 <= curHourBot;
  }

  function formatActiveDaysLabel() {
    if (state.activeDays.size === 0) return "0 días";
    if (state.activeDays.size === 4) return "4 días (D-3 a Hoy)";
    const ordered = [0, -1, -2, -3].filter((d) => state.activeDays.has(d));
    if (ordered.length <= 2) {
      return ordered.map((d) => (d === -1 ? "Ayer" : DAY_LABELS[String(d)])).join(" + ");
    }
    return `${ordered.length} días`;
  }

  function passesNonSpatialFilters(f, ignoreSatFamily = false, ignorePersist = false) {
    if (f.confidencePct < state.minConfidence) return false;
    if (state.activeSeverities.size === 0) return false;
    if (
      state.activeSeverities.size < ALL_SEVERITIES.length &&
      !state.activeSeverities.has(getTempCategory(f.tempC).key)
    ) {
      return false;
    }
    if (!ignoreSatFamily) {
      const fam = f.satFamily || getSatelliteFamily(f);
      if (!state.activeSatFamilies.has(fam)) return false;
    }
    if (!ignorePersist && state.onlyPersistent && (f._persistDays || 1) < 2) {
      return false;
    }
    return true;
  }

  function passesTimeFilter(f) {
    if (state.playerMode === "hourly") {
      const win = ensurePlayerWindow();
      const step = getFirePlayerStep(f.utcMs, win);
      return step !== -1 && step <= state.playerStep;
    }
    const dayKeys = getActiveDayKeys();
    if (dayKeys.size === 0) return false;
    const p = toBotParts(f.utcMs);
    if (!dayKeys.has(p.dateKey)) return false;

    // Si el foco es de Hoy, aplicar subbotones horarios activos
    const todayKey = getBotDayKeyOffset(0).dateKey;
    if (p.dateKey === todayKey && state.activeDays.has(0)) {
      const slot = Math.floor(p.hour / 6);
      if (!state.activeTodaySlots.has(slot)) return false;
    }
    return true;
  }

  function getFilteredByScopeAndConf() {
    return state.allFires.filter((f) => {
      if (f.confidencePct < state.minConfidence) return false;
      const fam = f.satFamily || getSatelliteFamily(f);
      if (!state.activeSatFamilies.has(fam)) return false;
      if (state.onlyPersistent && (f._persistDays || 1) < 2) return false;
      if (state.scope === "ae") return f.insideAE;
      return isInsideBbox(f.lon, f.lat);
    });
  }

  function getFilteredBySeverity(list) {
    if (state.activeSeverities.size === 0) return [];
    if (state.activeSeverities.size === ALL_SEVERITIES.length) return list;
    return list.filter((f) => state.activeSeverities.has(getTempCategory(f.tempC).key));
  }

  function getFilteredForPlayerBadges() {
    return state.allFires.filter((f) => {
      const inScope = state.scope === "ae" ? f.insideAE : isInsideBbox(f.lon, f.lat);
      return inScope && passesNonSpatialFilters(f);
    });
  }

  function getLast24hFires(list) {
    const win = ensurePlayerWindow();
    return list.filter((f) => f.utcMs >= win.startUtcMs && f.utcMs <= win.endUtcMs);
  }

  function getMapVisibleFires() {
    return state.allFires.filter((f) => {
      const inScope = state.scope === "ae" ? f.insideAE : isInsideBbox(f.lon, f.lat);
      return inScope && passesNonSpatialFilters(f) && passesTimeFilter(f);
    });
  }

  function computeScopeComparisonCounts() {
    let inAe = 0;
    let inBboxBuffer = 0;
    for (const f of state.allFires) {
      if (!isInsideBbox(f.lon, f.lat)) continue;
      if (!passesNonSpatialFilters(f)) continue;
      if (!passesTimeFilter(f)) continue;
      if (f.insideAE) inAe++;
      else inBboxBuffer++;
    }
    return { inAe, inBboxBuffer };
  }

  function updateKpiSummary(visibleCount) {
    el.kpiCount.textContent = String(visibleCount);

    const { inAe, inBboxBuffer } = computeScopeComparisonCounts();
    if (el.kpiAeCount) el.kpiAeCount.textContent = String(inAe);
    if (el.kpiBboxBufCount) el.kpiBboxBufCount.textContent = String(inBboxBuffer);

    const scopeStr = state.scope === "ae" ? "AE" : "BBOX";
    const confStr = `Conf. ≥${state.minConfidence}%`;
    const sevStr =
      state.activeSeverities.size === ALL_SEVERITIES.length
        ? "Todas sev."
        : `${state.activeSeverities.size}/4 sev.`;
    const persistStr = state.onlyPersistent ? " · Persistentes" : "";
    const timeStr = state.playerMode === "hourly" ? "Reproductor 24 h" : formatActiveDaysLabel();

    el.kpiSummaryPill.textContent = `${scopeStr} · ${confStr} · ${sevStr}${persistStr} · ${timeStr}`;
  }

  function syncSatFamilyAndPersistCounts() {
    const counts = { MODIS: 0, VIIRS: 0, Landsat: 0 };
    let persistTotal = 0;

    for (const f of state.allFires) {
      // Estrictamente vinculado al conjunto filtrado por ámbito (AE/BBOX), confiabilidad, severidad y días/tiempo activos
      const inScope = state.scope === "ae" ? f.insideAE : isInsideBbox(f.lon, f.lat);
      if (!inScope) continue;
      if (!passesNonSpatialFilters(f, true, true)) continue;
      if (!passesTimeFilter(f)) continue;

      const fam = f.satFamily || getSatelliteFamily(f);
      counts[fam] = (counts[fam] || 0) + 1;
      if (state.activeSatFamilies.has(fam) && (f._persistDays || 1) >= 2) {
        persistTotal++;
      }
    }

    if (el.satCountModis) el.satCountModis.textContent = String(counts.MODIS || 0);
    if (el.satCountViirs) el.satCountViirs.textContent = String(counts.VIIRS || 0);
    if (el.satCountLandsat) el.satCountLandsat.textContent = String(counts.Landsat || 0);
    if (el.persistCount) el.persistCount.textContent = String(persistTotal);

    for (const btn of el.satPills) {
      const fam = btn.getAttribute("data-sat");
      const hasRecords = (counts[fam] || 0) > 0;
      btn.disabled = !hasRecords;
      btn.classList.toggle("is-disabled", !hasRecords);
      btn.classList.toggle("active", hasRecords && state.activeSatFamilies.has(fam));
      btn.setAttribute("aria-pressed", String(hasRecords && state.activeSatFamilies.has(fam)));
      if (!hasRecords) {
        btn.title =
          fam === "Landsat"
            ? "Sin registros Landsat en el filtro activo (NRT activo solo en EE. UU./Canadá)"
            : `Sin registros ${fam} en los días y filtros activos`;
      } else {
        btn.title = `Filtrar detecciones de familia ${fam}`;
      }
    }

    if (el.btnPersistToggle) {
      el.btnPersistToggle.classList.toggle("active", state.onlyPersistent);
      el.btnPersistToggle.setAttribute("aria-pressed", String(state.onlyPersistent));
    }
  }

  /* -------------------------------------------------------------------
     15. RENDERIZADO DE FOCOS, BUFFERS, LLAMAS PERSISTENTES, VECTORES DE VIENTO Y LEYENDA
     ------------------------------------------------------------------- */
  function createPersistentFlameIcon(days, color, isOuter) {
    const clamped = Math.max(2, Math.min(4, days));
    const count = clamped - 1; // 2d -> 1 llama, 3d -> 2 llamas, 4d -> 3 llamas
    const flamePath = (cx, h, w) => {
      const yBase = 18;
      const yTop = yBase - h;
      return `<path d="M${cx} ${yTop}c${w * 0.35} ${h * 0.35}-${w * 0.85} ${h * 0.55}-${w * 0.85} ${h * 0.78}a${w * 0.85} ${w * 0.85} 0 0 0 ${w * 1.7} 0c0-${h * 0.28}-${w * 0.55}-${h * 0.45}-${w * 0.85}-${h * 0.78}Z" fill="${color}" stroke="#0F1419" stroke-width="1.2" stroke-linejoin="round"/>`;
    };

    let width = 22;
    let svgInner = "";
    if (count === 1) {
      width = 22;
      svgInner = flamePath(11, 14, 5.2);
    } else if (count === 2) {
      width = 28;
      svgInner = flamePath(9, 13, 4.6) + flamePath(19, 15, 4.8);
    } else {
      width = 34;
      svgInner = flamePath(8, 12, 4.2) + flamePath(17, 16, 5.0) + flamePath(26, 12, 4.2);
    }

    return L.divIcon({
      className: "persist-flame-div",
      iconSize: [width, 22],
      iconAnchor: [width / 2, 16],
      html: `<div class="persist-flame-marker${isOuter ? " is-outer" : ""}" title="Foco persistente: ${clamped} días (~1 km)">
        <svg viewBox="0 0 ${width} 22" width="${width}" height="22" aria-hidden="true">${svgInner}</svg>
      </div>`,
    });
  }

  function getWindSpeedColor(speedKmh) {
    const s = Number.isFinite(speedKmh) ? speedKmh : 0;
    if (s < 10) return "#38BDF8"; // Celeste
    if (s < 20) return s < 15 ? "#A3E635" : "#FACC15"; // Verde/amarillo
    if (s <= 30) return "#FB923C"; // Naranja
    return "#EF4444"; // Rojo
  }

  function renderWindVectorsAndCone(visibleFiresOverride = null) {
    if (!state.map || !state.layers.windVectors || !state.layers.windCone) return;
    state.layers.windVectors.clearLayers();
    state.layers.windCone.clearLayers();

    if (el.windConeNote) {
      el.windConeNote.classList.toggle("hidden", !state.showWindVectors);
      const span = el.windConeNote.querySelector("span");
      if (span) {
        span.textContent = state.selectedFire
          ? "Vectores y cono de viento: dirección orientativa"
          : "Vectores orientativos (toca un foco para el cono)";
      }
    }
    if (el.windSpeedLegend) {
      el.windSpeedLegend.classList.toggle("hidden", !state.showWindVectors);
    }
    if (!state.showWindVectors) return;

    const cur = state.weatherData && state.weatherData.current;
    const dirFrom = cur && Number.isFinite(cur.wind_direction_10m) ? cur.wind_direction_10m : null;
    if (dirFrom === null) return;

    const windSpeed = cur && Number.isFinite(cur.wind_speed_10m) ? cur.wind_speed_10m : 0;
    const vecColor = getWindSpeedColor(windSpeed);
    const toBearing = (dirFrom + 180) % 360;
    const visible = visibleFiresOverride || getMapVisibleFires();

    // Dibujar flecha SVG direccional en cada foco visible apuntando hacia donde sopla el viento
    const maxVectors = 450;
    const step = visible.length > maxVectors ? Math.ceil(visible.length / maxVectors) : 1;
    for (let i = 0; i < visible.length; i += step) {
      const f = visible[i];
      const arrowIcon = L.divIcon({
        className: "fire-wind-div",
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        html: `<div class="fire-wind-arrow" style="transform:rotate(${toBearing}deg);">
          <svg viewBox="0 0 16 20" fill="none" aria-hidden="true">
            <line x1="8" y1="16" x2="8" y2="3.5" stroke="${vecColor}" stroke-width="2" stroke-linecap="round"/>
            <polyline points="4,7.5 8,2.5 12,7.5" fill="none" stroke="${vecColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>`,
      });
      L.marker([f.lat, f.lon], {
        icon: arrowIcon,
        pane: "windVectorsPane",
        interactive: false,
      }).addTo(state.layers.windVectors);
    }

    // Cono orientativo más marcado en el foco seleccionado
    if (state.selectedFire) {
      const sf = state.selectedFire;
      const coneSpeed = Number.isFinite(windSpeed) && windSpeed > 0 ? windSpeed : 15;
      const coneDistKm = Math.max(4, Math.min(18, 4 + coneSpeed * 0.25));
      const spreadDeg = 22;
      const pts = [[sf.lat, sf.lon]];
      const samples = 10;
      for (let k = 0; k <= samples; k++) {
        const ang = toBearing - spreadDeg + (2 * spreadDeg * k) / samples;
        pts.push(destinationPoint(sf.lat, sf.lon, ang, coneDistKm));
      }
      pts.push([sf.lat, sf.lon]);

      L.polygon(pts, {
        pane: "windVectorsPane",
        color: vecColor,
        weight: 1.7,
        dashArray: "5 4",
        opacity: 0.9,
        fillColor: vecColor,
        fillOpacity: 0.2,
        interactive: false,
      }).addTo(state.layers.windCone);

      const tip = destinationPoint(sf.lat, sf.lon, toBearing, coneDistKm);
      L.polyline(
        [
          [sf.lat, sf.lon],
          tip,
        ],
        {
          pane: "windVectorsPane",
          color: vecColor,
          weight: 2.3,
          opacity: 0.94,
          interactive: false,
        }
      ).addTo(state.layers.windCone);
    }
  }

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

    // Dibujar primero buffers de menor a mayor o normal (todos con SVG renderer dedicado)
    for (const f of visible) {
      const tempC = normalizeTempC(f.tempC);
      const color = getFireColor(f);
      const cat = getTempCategory(tempC);
      const isOuter = state.scope === "bbox" && !f.insideAE;
      const isExtreme = cat.key === "ext";
      const persistDays = f._persistDays || 1;

      // Buffer monótono garantizado por temperatura en °C
      if (state.showBuffers) {
        const radiusM = getBufferRadiusMeters(tempC);
        L.circle([f.lat, f.lon], {
          renderer: state.buffersRenderer,
          pane: "buffersPane",
          radius: radiusM,
          color: isExtreme ? "#E11D8C" : color,
          weight: isExtreme ? (isOuter ? 1.1 : 1.5) : isOuter ? 0.8 : 1.05,
          dashArray: isExtreme ? "5 3" : "4 4",
          opacity: isExtreme ? (isOuter ? 0.45 : 0.68) : isOuter ? 0.28 : 0.45,
          fillColor: isExtreme ? "#E11D8C" : color,
          fillOpacity: isExtreme ? (isOuter ? 0.08 : 0.14) : isOuter ? 0.04 : 0.09,
          interactive: false,
        }).addTo(state.layers.buffers);
      }

      let marker;
      if (persistDays >= 2) {
        // Icono SVG de llama escalado según días persistentes (2d: 1, 3d: 2, 4d: 3)
        marker = L.marker([f.lat, f.lon], {
          pane: "firesPane",
          icon: createPersistentFlameIcon(persistDays, color, isOuter),
          zIndexOffset: 100 + persistDays * 20,
        });
      } else {
        const radiusPx =
          state.colorMode === "frp"
            ? Math.max(4.5, Math.min(11, 4.5 + Math.log10(Math.max(1, f.frp)) * 3.1))
            : Math.max(4.5, Math.min(10, 4.2 + Math.max(0, tempC - 25) * 0.075));

        marker = L.circleMarker([f.lat, f.lon], {
          pane: "firesPane",
          radius: radiusPx,
          fillColor: color,
          fillOpacity: isOuter ? 0.42 : 0.92,
          color: isOuter ? "#CBD5E1" : "#FFF7ED",
          weight: isOuter ? 1.2 : 1,
          dashArray: isOuter ? "3 2" : null,
          opacity: isOuter ? 0.7 : 0.88,
        });
      }

      const p = toBotParts(f.utcMs);
      const utm = latLonToUtm(f.lat, f.lon);
      const fam = f.satFamily || getSatelliteFamily(f);
      const dnText = f.daynight === "D" ? "Día (D)" : f.daynight === "N" ? "Noche (N)" : f.daynight || "N/D";
      const scopeBadge = isOuter
        ? `<span class="popup-badge outside">Perimetral</span>`
        : `<span class="popup-badge">En AE</span>`;
      const persistRow =
        persistDays >= 2
          ? `<dt>Persistencia</dt><dd>${persistDays} días (${f._persistClusterCount || persistDays} detec. ~1 km)</dd>`
          : "";

      const popupEl = document.createElement("div");
      popupEl.className = "fire-popup";
      popupEl.innerHTML = `
        <div class="fire-popup-head">
          <span class="fire-popup-title">Foco · ${escapeHtml(fam)}</span>
          ${scopeBadge}
        </div>
        <dl class="fire-popup-grid">
          <dt>Satélite</dt><dd>${escapeHtml(f.satellite || "N/D")}</dd>
          <dt>Sensor / Fuente</dt><dd>${escapeHtml(f.source)}</dd>
          <dt>Día / Noche</dt><dd>${escapeHtml(dnText)}</dd>
          <dt>Confiabilidad</dt><dd>${f.confidencePct}% (${escapeHtml(f.confidenceRaw)})</dd>
          <dt>Temp. brillo</dt><dd>${formatNumber(tempC, 1)} °C (${cat.label})</dd>
          <dt>Potencia (FRP)</dt><dd>${formatNumber(f.frp, 1)} MW</dd>
          ${persistRow}
          <dt>Detección</dt><dd>${p.shortDate} ${p.hhmm} BOT</dd>
          <dt>Coords (WGS84)</dt><dd>${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}</dd>
          <dt>UTM / EPSG</dt><dd>${utm.easting} E, ${utm.northing} N (${utm.zone}${utm.hemi})</dd>
        </dl>
        <div class="fire-popup-note">
          Buffer referencial: <strong>${cat.km} km</strong> (<em>zona de precaución referencial</em>).
        </div>
      `;

      const routeBtn = document.createElement("button");
      routeBtn.type = "button";
      routeBtn.className = "popup-route-btn";
      routeBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="3 11 22 2 13 21 11 13 3 11" />
        </svg>
        Fijar como destino (Punto B)
      `;
      routeBtn.addEventListener("click", () => {
        selectRouteDestination(f);
        showToast("Destino Punto B actualizado. Ajustando a vía cercana…");
      });
      popupEl.appendChild(routeBtn);

      const secRow = document.createElement("div");
      secRow.className = "popup-actions-row";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "popup-sec-btn";
      copyBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        Copiar coords
      `;
      copyBtn.addEventListener("click", () => copyFireCoords(f));

      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "popup-sec-btn";
      shareBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M22 2 11 13" />
          <path d="M22 2 15 22 11 13 2 9 22 2z" />
        </svg>
        Compartir al chat
      `;
      shareBtn.addEventListener("click", () => shareFireToChat(f));

      secRow.appendChild(copyBtn);
      secRow.appendChild(shareBtn);
      popupEl.appendChild(secRow);

      marker.bindPopup(popupEl);

      marker.on("click", () => {
        if (!state.pinMode) {
          selectRouteDestination(f);
        }
      });

      marker.addTo(state.layers.fires);
    }

    syncSatFamilyAndPersistCounts();
    updateKpiSummary(visible.length);
    updateFireLegend();
    updateRouteUI();
    renderWindVectorsAndCone(visible);
    renderPlayerBadges();
  }

  /* -------------------------------------------------------------------
     16. TABLAS ANALÍTICAS (ROTACIÓN 24 H + TOGGLE °C / FRP)
     ------------------------------------------------------------------- */
  function getTimeSlotSvg(slotIdx) {
    // 0: Madrugada, 1: Mañana, 2: Tarde, 3: Noche
    if (slotIdx === 0) {
      return {
        cls: "slot-icon-night",
        title: "Madrugada",
        svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>`,
      };
    }
    if (slotIdx === 1) {
      return {
        cls: "slot-icon-dawn",
        title: "Mañana",
        svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v6M4.93 10.93l1.41 1.41M2 18h2M20 18h2M19.07 10.93l-1.41 1.41M22 22H2M16 18a4 4 0 0 0-8 0" /></svg>`,
      };
    }
    if (slotIdx === 2) {
      return {
        cls: "slot-icon-day",
        title: "Tarde",
        svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></svg>`,
      };
    }
    return {
      cls: "slot-icon-dusk",
      title: "Noche",
      svg: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 10V2M4.93 10.93l1.41 1.41M2 18h2M20 18h2M19.07 10.93l-1.41 1.41M22 22H2M16 18a4 4 0 0 0-8 0" /></svg>`,
    };
  }

  function getPctClasses(pct) {
    if (pct <= 0) return { badge: "pct-zero", bar: "bar-zero" };
    if (pct < 20) return { badge: "pct-low", bar: "bar-low" };
    if (pct < 40) return { badge: "pct-mod", bar: "bar-mod" };
    if (pct < 60) return { badge: "pct-high", bar: "bar-high" };
    return { badge: "pct-ext", bar: "bar-ext" };
  }

  function renderTables() {
    const scoped = getFilteredByScopeAndConf();
    const last24 = getLast24hFires(scoped);
    const total = last24.length;

    // 1. Distribución Horaria (Últimas 24h) rotada con la hora actual AL FINAL
    const baseSlots = [
      { idx: 0, label: "00:00–05:59", count: 0 },
      { idx: 1, label: "06:00–11:59", count: 0 },
      { idx: 2, label: "12:00–17:59", count: 0 },
      { idx: 3, label: "18:00–23:59", count: 0 },
    ];
    for (const f of last24) {
      const h = toBotParts(f.utcMs).hour;
      const bIdx = Math.floor(h / 6);
      if (baseSlots[bIdx]) baseSlots[bIdx].count++;
    }

    const curHourBot = toBotParts(Date.now()).hour;
    const curBlock = Math.floor(curHourBot / 6);
    const rotatedOrder = [
      (curBlock + 1) % 4,
      (curBlock + 2) % 4,
      (curBlock + 3) % 4,
      curBlock,
    ];

    el.tableHourlyBody.innerHTML = rotatedOrder
      .map((slotIdx) => {
        const s = baseSlots[slotIdx];
        const isToday = slotIdx <= curBlock;
        const isCurrent = slotIdx === curBlock;
        const dayText = isToday ? "Hoy" : "Ayer";
        const icon = getTimeSlotSvg(slotIdx);
        const pct = total > 0 ? (s.count / total) * 100 : 0;
        const pc = getPctClasses(pct);

        return `
          <tr class="${isCurrent ? "slot-current-row" : ""}">
            <td>
              <div class="slot-cell">
                <span class="slot-icon ${icon.cls}" title="${icon.title}">${icon.svg}</span>
                <div class="slot-text">
                  <span class="slot-range">${s.label}</span>
                  <span class="slot-day ${isToday ? "is-today" : ""}">${dayText}${isCurrent ? " · actual" : ""}</span>
                </div>
              </div>
            </td>
            <td class="num"><strong>${s.count}</strong></td>
            <td class="num">
              <div class="pct-bar-wrap">
                <span class="pct-bar"><span class="${pc.bar}" style="width:${pct.toFixed(1)}%"></span></span>
                <span class="pct-badge ${pc.badge}">${pct.toFixed(1)}%</span>
              </div>
            </td>
          </tr>`;
      })
      .join("");

    // 2. Tabla de severidad con interruptor (°C / Potencia FRP MW)
    if (state.severityTableMetric === "frp") {
      el.severityTableTitle.textContent = "Potencia FRP (MW) (Últimas 24h)";
      el.severityColRange.textContent = "Rango (MW)";

      const bins = [
        { label: "< 10 MW", level: "Bajo", cls: "lvl-low", count: 0 },
        { label: "10–30 MW", level: "Moderado", cls: "lvl-mod", count: 0 },
        { label: "30–100 MW", level: "Alto", cls: "lvl-high", count: 0 },
        { label: "> 100 MW", level: "Extremo", cls: "lvl-ext", count: 0 },
      ];
      for (const f of last24) {
        const frp = Number(f.frp) || 0;
        if (frp < 10) bins[0].count++;
        else if (frp < 30) bins[1].count++;
        else if (frp < 100) bins[2].count++;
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
    } else {
      el.severityTableTitle.textContent = "Intensidad Térmica (°C) (Últimas 24h)";
      el.severityColRange.textContent = "Rango (°C)";

      const bins = [
        { label: "< 35 °C", level: "Bajo", cls: "lvl-low", count: 0 },
        { label: "35–50 °C", level: "Moderado", cls: "lvl-mod", count: 0 },
        { label: "50–70 °C", level: "Alto", cls: "lvl-high", count: 0 },
        { label: "> 70 °C", level: "Extremo", cls: "lvl-ext", count: 0 },
      ];
      for (const f of last24) {
        const t = normalizeTempC(f.tempC);
        if (t < 35) bins[0].count++;
        else if (t < 50) bins[1].count++;
        else if (t < 70) bins[2].count++;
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
  }

  /* -------------------------------------------------------------------
     17. GRÁFICA XY DE 7 DÍAS (CHART.JS)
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

    const scoped = getFilteredBySeverity(getFilteredByScopeAndConf());
    const countsByKey = new Map();
    for (const f of scoped) {
      const dk = toBotParts(f.utcMs).dateKey;
      countsByKey.set(dk, (countsByKey.get(dk) || 0) + 1);
    }

    const fireSeries = days.map((d) => (d.off <= 0 ? countsByKey.get(d.dateKey) || 0 : null));

    const precipByKey = new Map();
    const wxDaily = state.weatherData && state.weatherData.daily;
    const isMeanMode = state.precipChartMode === "mean";

    if (isMeanMode) {
      // Precipitación media horaria (mm/h) por día desde hourly.precipitation (fallback: sum / 24)
      const wxHourly = state.weatherData && state.weatherData.hourly;
      if (wxHourly && Array.isArray(wxHourly.time) && Array.isArray(wxHourly.precipitation)) {
        const sums = new Map();
        const cnts = new Map();
        wxHourly.time.forEach((tStr, i) => {
          const val = wxHourly.precipitation[i];
          if (!Number.isFinite(val)) return;
          const dk = String(tStr).slice(0, 10);
          sums.set(dk, (sums.get(dk) || 0) + val);
          cnts.set(dk, (cnts.get(dk) || 0) + 1);
        });
        for (const [dk, s] of sums.entries()) {
          const c = cnts.get(dk) || 1;
          precipByKey.set(dk, s / c);
        }
      } else if (wxDaily && Array.isArray(wxDaily.time) && Array.isArray(wxDaily.precipitation_sum)) {
        wxDaily.time.forEach((dateStr, i) => {
          const val = wxDaily.precipitation_sum[i];
          if (Number.isFinite(val)) precipByKey.set(dateStr, val / 24);
        });
      }
    } else if (wxDaily && Array.isArray(wxDaily.time) && Array.isArray(wxDaily.precipitation_sum)) {
      wxDaily.time.forEach((dateStr, i) => {
        const val = wxDaily.precipitation_sum[i];
        if (Number.isFinite(val)) precipByKey.set(dateStr, val);
      });
    }

    const decimals = isMeanMode ? 2 : 1;
    const precipSeries = days.map((d) =>
      precipByKey.has(d.dateKey) ? Number(precipByKey.get(d.dateKey).toFixed(decimals)) : null
    );
    const precipAxisTitle = isMeanMode ? "Precip. media (mm/h)" : "Precip. acumulada (mm/día)";
    const precipUnitLabel = isMeanMode ? "mm/h" : "mm/día";

    if (el.chartPrecipLegend) {
      el.chartPrecipLegend.innerHTML = `<i class="swatch swatch-cyan"></i> ${precipAxisTitle}`;
    }

    const labels = days.map((d) => d.label);

    if (state.chart) {
      state.chart.data.labels = labels;
      state.chart.data.datasets[0].data = fireSeries;
      state.chart.data.datasets[1].data = precipSeries;
      state.chart.data.datasets[1].label = precipAxisTitle;
      state.chart.options.scales.yPrecip.title.text = precipAxisTitle;
      state.chart.options.scales.yPrecip.suggestedMax = isMeanMode ? 1 : 10;
      state.chart.options.plugins.tooltip.callbacks.label = (ctx) => {
        if (ctx.datasetIndex === 0) {
          return ctx.raw === null
            ? " Focos: no proyectados en días futuros"
            : ` Focos de calor: ${ctx.raw}`;
        }
        const suffix = ctx.dataIndex >= 4 ? " (pronóstico)" : "";
        return ctx.raw === null
          ? " Precipitación: N/D"
          : ` ${isMeanMode ? "Precip. media" : "Precip. acumulada"}: ${ctx.raw} ${precipUnitLabel}${suffix}`;
      };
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
            label: precipAxisTitle,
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
                  : ` ${isMeanMode ? "Precip. media" : "Precip. acumulada"}: ${ctx.raw} ${precipUnitLabel}${suffix}`;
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
            suggestedMax: isMeanMode ? 1 : 10,
            title: {
              display: true,
              text: precipAxisTitle,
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
     18. ACTUALIZACIÓN GLOBAL Y SINCRONIZACIÓN
     ------------------------------------------------------------------- */
  function updateSatelliteClockHand() {
    if (!el.globeClockHand) return;
    const p = toBotParts(Date.now());
    const hourFrac = p.hour + p.minute / 60;
    // 12:00 arriba (0°), 18:00 derecha (90°), 00:00 abajo (180°), 06:00 izquierda (270°)
    const deg = ((hourFrac - 12) * 15 + 360) % 360;
    el.globeClockHand.setAttribute("transform", `rotate(${deg.toFixed(1)} 160 160)`);
    if (el.globeClockNowLabel) {
      el.globeClockNowLabel.textContent = `Hora actual BOT: ${p.hhmm}`;
    }
  }

  function refreshDerivedViews() {
    updateScopeLayers();
    syncTodaySlotsUI();
    renderFiresOnMap();
    renderTables();
    renderChart();
    updatePlayerUI();
    updateSatelliteClockHand();
  }

  async function refreshAll() {
    if (state.isRefreshing) return;
    state.isRefreshing = true;
    el.btnRefresh.classList.add("loading");
    el.btnRefresh.disabled = true;

    try {
      state.playerWindow = buildPlayerWindow(Date.now());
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
     19. MODAL DE CONFIGURACIÓN (CLAVES EN LOCALSTORAGE)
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
     20. GEOLOCALIZACIÓN ("MI UBICACIÓN")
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
        setAnalysisPoint(latitude, longitude, "Mi ubicación GPS");
        state.map.setView([latitude, longitude], Math.max(state.map.getZoom(), 10));
        refreshWeatherAndAir();
        showToast("Ubicación GPS fijada como Punto A.");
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
     21. SINCRONIZACIÓN DE BOTONES DE FILTRO (SEVERIDAD Y DÍAS)
     ------------------------------------------------------------------- */
  function syncSeverityButtonsUI() {
    for (const btn of el.sevPills) {
      const sev = btn.getAttribute("data-sev");
      const active = state.activeSeverities.has(sev);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    const allActive = state.activeSeverities.size === ALL_SEVERITIES.length;
    el.btnSevAll.classList.toggle("active", allActive);
    el.btnSevAll.setAttribute("aria-pressed", String(allActive));
  }

  function syncDayButtonsUI() {
    for (const btn of el.dayPills) {
      const d = Number(btn.getAttribute("data-day"));
      const active = state.activeDays.has(d);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    syncTodaySlotsUI();
  }

  function syncTodaySlotsUI() {
    const showToday = state.activeDays.has(0);
    if (el.todaySlotsWrap) {
      el.todaySlotsWrap.classList.toggle("hidden", !showToday);
    }
    for (const btn of el.slotPills) {
      const slotIdx = Number(btn.getAttribute("data-slot"));
      const enabled = isTodaySlotEnabled(slotIdx);
      btn.disabled = !enabled;
      const active = enabled && state.activeTodaySlots.has(slotIdx);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
      btn.title = enabled
        ? `Mostrar/ocultar detecciones de Hoy entre ${pad2(slotIdx * 6)}:00 y ${pad2(slotIdx * 6 + 6)}:00 BOT`
        : "Este tramo horario aún no ha comenzado en BOT";
    }
  }

  /* -------------------------------------------------------------------
     22. EVENTOS DE LA INTERFAZ
     ------------------------------------------------------------------- */
  function bindEvents() {
    el.btnRefresh.addEventListener("click", refreshAll);
    el.btnTopbarLocate.addEventListener("click", locateUser);

    // Ámbito dual: AE vs Bounding Box (BBOX)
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

    // Coloreado dual: Temp °C vs Potencia MW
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

    // Vectores de viento ON/OFF (apagado por defecto)
    el.btnWindVectors.addEventListener("click", () => {
      state.showWindVectors = !state.showWindVectors;
      el.btnWindVectors.classList.toggle("active", state.showWindVectors);
      el.btnWindVectors.setAttribute("aria-pressed", String(state.showWindVectors));
      renderWindVectorsAndCone();
      if (state.showWindVectors && !(state.weatherData && state.weatherData.current)) {
        showToast("Sin datos de viento aún; actualiza meteorología.", 2800);
      }
    });

    // Ubicación y fijar punto
    el.btnLocate.addEventListener("click", locateUser);
    el.btnPinMode.addEventListener("click", () => setPinMode(!state.pinMode));
    el.btnCancelPin.addEventListener("click", () => setPinMode(false));

    // Ruta Google Maps y acciones de un toque del foco seleccionado
    el.btnRouteGps.addEventListener("click", locateUser);
    el.btnRoutePin.addEventListener("click", () => {
      setPinMode(true);
      showToast("Toca el mapa para fijar Punto A (origen).");
    });
    el.btnRouteClearB.addEventListener("click", () => selectRouteDestination(null));
    el.btnCopyFireCoords.addEventListener("click", () => copyFireCoords(state.selectedFire));
    el.btnShareFire.addEventListener("click", () => shareFireToChat(state.selectedFire));
    el.btnOpenGmaps.addEventListener("click", openGoogleMapsRoute);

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

    // Reproductor temporal 24 h
    el.btnPlay.addEventListener("click", togglePlay);
    el.timeSlider.addEventListener("input", () => {
      stopPlayer();
      ensurePlayerWindow();
      state.playerMode = "hourly";
      state.playerStep = Number(el.timeSlider.value);
      updatePlayerUI();
      renderFiresOnMap();
    });
    el.btnPlayerAll.addEventListener("click", () => {
      stopPlayer();
      state.playerMode = "all";
      state.playerStep = 24;
      updatePlayerUI();
      renderFiresOnMap();
    });

    // Filtros de severidad independientes + botón Todos (NO incluye "Solo Extremos")
    for (const btn of el.sevPills) {
      btn.addEventListener("click", () => {
        const sev = btn.getAttribute("data-sev");
        if (state.activeSeverities.has(sev)) {
          state.activeSeverities.delete(sev);
        } else {
          state.activeSeverities.add(sev);
        }
        syncSeverityButtonsUI();
        renderFiresOnMap();
        renderChart();
      });
    }
    el.btnSevAll.addEventListener("click", () => {
      state.activeSeverities = new Set(ALL_SEVERITIES);
      syncSeverityButtonsUI();
      renderFiresOnMap();
      renderChart();
    });

    // Familia satelital (MODIS, VIIRS, Landsat)
    for (const btn of el.satPills) {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        const fam = btn.getAttribute("data-sat");
        if (state.activeSatFamilies.has(fam)) {
          state.activeSatFamilies.delete(fam);
        } else {
          state.activeSatFamilies.add(fam);
        }
        syncSatFamilyAndPersistCounts();
        renderFiresOnMap();
        renderTables();
        renderChart();
      });
    }

    // Toggle ON/OFF Focos persistentes (~1 km entre Hoy, D-1, D-2 y D-3)
    el.btnPersistToggle.addEventListener("click", () => {
      state.onlyPersistent = !state.onlyPersistent;
      syncSatFamilyAndPersistCounts();
      renderFiresOnMap();
      renderTables();
      renderChart();
    });

    // Filtros acumulativos por día (Hoy, Ayer D-1, D-2, D-3)
    for (const btn of el.dayPills) {
      btn.addEventListener("click", () => {
        const d = Number(btn.getAttribute("data-day"));
        if (state.activeDays.has(d)) {
          state.activeDays.delete(d);
        } else {
          state.activeDays.add(d);
        }
        if (state.playerMode === "hourly") {
          stopPlayer();
          state.playerMode = "all";
          state.playerStep = 24;
        }
        syncDayButtonsUI();
        updatePlayerUI();
        renderFiresOnMap();
      });
    }

    // Subbotones horarios de Hoy (BOT)
    for (const btn of el.slotPills) {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        const slotIdx = Number(btn.getAttribute("data-slot"));
        if (state.activeTodaySlots.has(slotIdx)) {
          state.activeTodaySlots.delete(slotIdx);
        } else {
          state.activeTodaySlots.add(slotIdx);
        }
        syncTodaySlotsUI();
        renderFiresOnMap();
      });
    }

    // Interruptor de la tabla de severidad (°C / MW)
    const setSeverityTableMetric = (metric) => {
      state.severityTableMetric = metric;
      el.sevTableTemp.classList.toggle("active", metric === "temp");
      el.sevTableFrp.classList.toggle("active", metric === "frp");
      renderTables();
    };
    el.sevTableTemp.addEventListener("click", () => setSeverityTableMetric("temp"));
    el.sevTableFrp.addEventListener("click", () => setSeverityTableMetric("frp"));

    // Interruptor de precipitación en gráfica de 7 días (Acumulada mm/día / Media mm/h)
    const setPrecipChartMode = (mode) => {
      state.precipChartMode = mode;
      if (el.precipModeSum) el.precipModeSum.classList.toggle("active", mode === "sum");
      if (el.precipModeMean) el.precipModeMean.classList.toggle("active", mode === "mean");
      renderChart();
    };
    if (el.precipModeSum) el.precipModeSum.addEventListener("click", () => setPrecipChartMode("sum"));
    if (el.precipModeMean) el.precipModeMean.addEventListener("click", () => setPrecipChartMode("mean"));

    bindSettingsModal();
  }

  /* -------------------------------------------------------------------
     23. ARRANQUE
     ------------------------------------------------------------------- */
  async function boot() {
    initTelegramWebApp();
    state.playerWindow = buildPlayerWindow(Date.now());
    initMap();
    bindEvents();
    syncSeverityButtonsUI();
    syncDayButtonsUI();
    syncSatFamilyAndPersistCounts();
    updatePlayerUI();
    updateFireLegend();
    renderTables();
    updateSatelliteClockHand();
    setInterval(updateSatelliteClockHand, 60000);

    if (!getKeys().firmsKey) {
      el.settingsDot.classList.remove("hidden");
    }

    await loadMunicipalGeoJson();
    await refreshAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
