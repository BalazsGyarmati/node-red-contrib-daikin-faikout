"use strict";
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const http = require("node:http");
const MODES = [
  { key: "auto", icon: "autorenew", i18n: "mode_auto" },
  { key: "cool", icon: "snowflake", i18n: "mode_cool" },
  { key: "heat", icon: "sun", i18n: "mode_heat" },
  { key: "dry", icon: "water", i18n: "mode_dry" },
  { key: "fan", icon: "fan", i18n: "mode_fan" }
];
const SPECIAL_MODES = [
  { key: "econo", i18n: "m_econo" },
  { key: "powerful", i18n: "m_powerful" },
  { key: "streamer", i18n: "m_streamer" },
  { key: "comfort", i18n: "m_comfort" },
  { key: "quiet", i18n: "m_quiet" },
  { key: "sensor", i18n: "m_sensor" },
  { key: "led", i18n: "m_led" }
];
const DEMAND_STEP = 5;
const DEMAND_MAX = 100;
const HUM_LEVELS = [0, 40, 45, 50, "auto"];
const TELEMETRY_METRICS = [
  { key: "roomTemp", unit: "°C", digits: 1, icon: "home", i18n: "t_room" },
  { key: "outdoorTemp", unit: "°C", digits: 1, icon: "sun", i18n: "t_outdoor" },
  { key: "humidity", unit: "%", digits: 0, icon: "water", i18n: "t_humidity" },
  { key: "compHz", unit: "Hz", digits: 0, icon: "gauge", i18n: "t_comp" },
  { key: "powerW", unit: "W", digits: 0, icon: "bolt", i18n: "t_power" },
  { key: "fanRpm", unit: "rpm", digits: 0, icon: "fan", i18n: "t_rpm" },
  { key: "liquidTemp", unit: "°C", digits: 1, icon: "drop", i18n: "t_liquid" },
  { key: "inletTemp", unit: "°C", digits: 1, icon: "wind", i18n: "t_inlet" },
  // --- cumulative / historical: OFF by default ---
  { key: "energyTotalKwh", unit: "kWh", digits: 1, icon: "leaf", i18n: "t_energy_total", cumulative: true },
  { key: "energyHeatKwh", unit: "kWh", digits: 1, icon: "leaf", i18n: "t_energy_heat", cumulative: true },
  { key: "energyCoolKwh", unit: "kWh", digits: 1, icon: "leaf", i18n: "t_energy_cool", cumulative: true },
  { key: "energyTodayKwh", unit: "kWh", digits: 1, icon: "leaf", i18n: "t_energy_today", cumulative: true },
  { key: "runtimeTodayMin", unit: "min", digits: 0, icon: "gauge", i18n: "t_runtime_today", cumulative: true }
];
function defaultMetricKeys() {
  return TELEMETRY_METRICS.filter((m) => !m.cumulative).map((m) => m.key);
}
const BACKENDS = {
  stock: {
    label: "Stock (BRP069Bxx)",
    controls: {
      power: true,
      mode: true,
      setpoint: true,
      fan: true,
      swingV: true,
      swingH: true,
      econo: true,
      powerful: true,
      streamer: true,
      comfort: false,
      quiet: false,
      sensor: false,
      led: false,
      demand: true,
      targetHum: false
      // only Ururu Sarara units; enable it on the unit config node
    },
    demandMin: 40,
    telemetry: {
      roomTemp: true,
      outdoorTemp: "coarse",
      humidity: "maybe",
      compHz: true,
      powerW: false,
      // the stock adapter reports NO instantaneous wattage
      fanRpm: false,
      liquidTemp: false,
      inletTemp: false,
      energyTotalKwh: false,
      energyHeatKwh: false,
      energyCoolKwh: false,
      energyTodayKwh: "poll",
      runtimeTodayMin: "poll"
    }
  },
  faikout: {
    label: "Faikout (ESP32)",
    controls: {
      power: true,
      mode: true,
      setpoint: true,
      fan: true,
      swingV: true,
      swingH: true,
      econo: true,
      powerful: true,
      streamer: true,
      comfort: true,
      quiet: true,
      sensor: true,
      led: true,
      demand: true,
      targetHum: false
      // the firmware exposes no humidity CONTROL, only the `hum` sensor
    },
    demandMin: 30,
    telemetry: {
      roomTemp: true,
      outdoorTemp: true,
      humidity: true,
      compHz: true,
      powerW: true,
      fanRpm: true,
      liquidTemp: true,
      inletTemp: true,
      energyTotalKwh: true,
      energyHeatKwh: true,
      energyCoolKwh: true,
      energyTodayKwh: false,
      runtimeTodayMin: false
    }
  }
};
function capabilitiesFromModel() {
  return null;
}
function resolveCaps(backend, config = {}, detected = null) {
  const base = BACKENDS[backend] || BACKENDS.faikout;
  const controls = { ...base.controls };
  const telemetry = { ...base.telemetry };
  capabilitiesFromModel(config.modelIndoor, config.modelOutdoor);
  if (config.targetHum !== void 0) controls.targetHum = !!config.targetHum && backend === "stock";
  switch (config.swingModes) {
    case "none":
      controls.swingV = false;
      controls.swingH = false;
      break;
    case "vertical":
      controls.swingV = true;
      controls.swingH = false;
      break;
    case "horizontal":
      controls.swingV = false;
      controls.swingH = true;
      break;
    case "both":
      controls.swingV = true;
      controls.swingH = true;
      break;
  }
  if (detected) {
    if (detected.controls) Object.assign(controls, detected.controls);
    if (detected.telemetry) Object.assign(telemetry, detected.telemetry);
  }
  const fanSteps = Number(
    (detected && detected.fanSteps) != null ? detected.fanSteps : config.fanSteps != null && config.fanSteps !== "" ? config.fanSteps : 5
  ) || 5;
  const fanQuiet = detected && typeof detected.fanQuiet === "boolean" ? detected.fanQuiet : config.fanQuiet !== false;
  return { label: base.label, controls, telemetry, fanSteps, fanQuiet, demandMin: base.demandMin || 30 };
}
function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function deepMerge(target, source) {
  const out = isPlainObject(target) ? { ...target } : {};
  if (!isPlainObject(source)) return out;
  for (const k of Object.keys(source)) {
    const sv = source[k];
    if (sv === void 0) continue;
    if (isPlainObject(sv) && isPlainObject(out[k])) out[k] = deepMerge(out[k], sv);
    else out[k] = sv;
  }
  return out;
}
const CONTROL_KEYS = [
  "power",
  "mode",
  "setpoint",
  "fan",
  "swingV",
  "swingH",
  "econo",
  "powerful",
  "streamer",
  "comfort",
  "quiet",
  "sensor",
  "led",
  "demand",
  "targetHum"
];
function hasError(e) {
  return e !== void 0 && e !== null && e !== 0 && e !== "" && e !== "0";
}
function splitState(state = {}) {
  const control = {};
  const telemetry = {};
  const meta = {};
  const telKeys = new Set(TELEMETRY_METRICS.map((m) => m.key));
  for (const [k, v] of Object.entries(state)) {
    if (CONTROL_KEYS.includes(k)) control[k] = v;
    else if (telKeys.has(k)) telemetry[k] = v;
    else meta[k] = v;
  }
  return { control, telemetry, meta };
}
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}
function roundHalf(n) {
  return Math.round(n * 2) / 2;
}
function isNum$2(v) {
  return typeof v === "number" && !Number.isNaN(v);
}
function fmtTemp(v, digits = 1) {
  return isNum$2(v) ? v.toFixed(digits) : "—";
}
const I18N = {
  en: {
    on: "ON",
    off: "OFF",
    power: "Power",
    state_on: "On",
    state_off: "Off",
    mode_auto: "Auto",
    mode_cool: "Cool",
    mode_heat: "Heat",
    mode_dry: "Dry",
    mode_fan: "Fan",
    fan: "Fan",
    fan_auto: "Auto",
    fan_quiet: "Quiet",
    swing: "Swing",
    swing_v: "Vert.",
    swing_h: "Horiz.",
    special: "Extra",
    m_econo: "Eco",
    m_powerful: "Turbo",
    m_streamer: "Streamer",
    m_comfort: "Comfort",
    m_quiet: "Quiet",
    m_sensor: "Motion",
    m_led: "LED",
    demand: "Power limit",
    demand_title: "Power limit — caps the outdoor unit at a % of its maximum",
    demand_off: "None",
    setpoint: "Target",
    room: "room",
    outdoor: "outdoor",
    hum: "Humidity",
    hum_off: "Off",
    hum_auto: "Cont.",
    hum_title: "Target humidity — humidifying (Ururu Sarara) units only",
    offline: "Offline",
    defrosting: "Defrosting",
    waiting: "No data yet",
    error: "Fault",
    error_title: "The unit reports a fault code",
    t_room: "Room",
    t_outdoor: "Outdoor",
    t_humidity: "Humidity",
    t_comp: "Compressor",
    t_power: "Power",
    t_rpm: "Fan",
    t_liquid: "Coolant",
    t_inlet: "Inlet",
    t_energy_total: "Energy total",
    t_energy_heat: "Energy heat",
    t_energy_cool: "Energy cool",
    t_energy_today: "Energy today",
    t_runtime_today: "Runtime today",
    na: "n/a"
  },
  hu: {
    on: "BE",
    off: "KI",
    power: "Áram",
    state_on: "Be",
    state_off: "Ki",
    mode_auto: "Auto",
    mode_cool: "Hűtés",
    mode_heat: "Fűtés",
    mode_dry: "Párátl.",
    mode_fan: "Ventilátor",
    fan: "Ventilátor",
    fan_auto: "Auto",
    fan_quiet: "Csendes",
    swing: "Legyezés",
    swing_v: "Függ.",
    swing_h: "Vízsz.",
    special: "Extra",
    m_econo: "Eco",
    m_powerful: "Turbo",
    m_streamer: "Streamer",
    m_comfort: "Komfort",
    m_quiet: "Halk",
    m_sensor: "Mozgásérzékelés",
    m_led: "LED",
    demand: "Korlátozás",
    demand_title: "Teljesítménykorlát — a kültéri egység a maximuma adott %-át használhatja",
    demand_off: "Nincs",
    setpoint: "Cél",
    room: "szoba",
    outdoor: "kint",
    hum: "Páratart.",
    hum_off: "Ki",
    hum_auto: "Foly.",
    hum_title: "Cél-páratartalom — csak párásítós (Ururu Sarara) egységeknél",
    offline: "Nincs kapcsolat",
    defrosting: "Leolvasztás",
    waiting: "Nincs még adat",
    error: "Hiba",
    error_title: "Az egység hibakódot jelez",
    t_room: "Szoba",
    t_outdoor: "Kültéri",
    t_humidity: "Páratartalom",
    t_comp: "Kompresszor",
    t_power: "Fogyasztás",
    t_rpm: "Ventilátor",
    t_liquid: "Klímafolyadék",
    t_inlet: "Visszatérő",
    t_energy_total: "Energia összesen",
    t_energy_heat: "Energia fűtés",
    t_energy_cool: "Energia hűtés",
    t_energy_today: "Mai energia",
    t_runtime_today: "Mai üzemidő",
    na: "n/a"
  }
};
function t(key, lang = "en") {
  const d = I18N[lang] || I18N.en;
  return d[key] || (I18N.en[key] || key);
}
const UA = "DaikinOnlineController/2.4.2 CFNetwork/978.0.7 Darwin/18.6.0";
const MODE_TO_DAIKIN = { auto: "0", dry: "2", cool: "3", heat: "4", fan: "6" };
const DAIKIN_TO_MODE = { 0: "auto", 1: "auto", 7: "auto", 2: "dry", 3: "cool", 4: "heat", 6: "fan" };
const FAN_TO_DAIKIN = { auto: "A", quiet: "B", 1: "3", 2: "4", 3: "5", 4: "6", 5: "7" };
const DAIKIN_TO_FAN = { A: "auto", B: "quiet", 3: 1, 4: 2, 5: 3, 6: 4, 7: 5 };
const dirToDaikin = (v, h) => String((v ? 1 : 0) + (h ? 2 : 0));
function decodeAdv(adv) {
  const parts = String(adv || "").split("/").filter(Boolean);
  return {
    powerful: parts.includes("2"),
    econo: parts.includes("12"),
    streamer: parts.includes("13")
  };
}
function parseKV(text) {
  const out = {};
  for (const pair of String(text || "").trim().split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) out[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return out;
}
const num = (v) => {
  if (v === void 0 || v === null || v === "" || v === "-" || v === "--") return void 0;
  const n = parseFloat(v);
  return Number.isNaN(n) ? void 0 : n;
};
function request(host, path, { timeout = 5e3 } = {}) {
  const i = String(host).lastIndexOf(":");
  const hostname = i > 0 ? String(host).slice(0, i) : String(host);
  const port = i > 0 ? Number(String(host).slice(i + 1)) || 80 : 80;
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: hostname, port, path, headers: { "User-Agent": UA }, timeout },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => {
          const kv = parseKV(body);
          if (kv.ret && kv.ret !== "OK") {
            return reject(new Error(`Daikin returned ${kv.ret} for ${path}`));
          }
          resolve(kv);
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Timeout after ${timeout}ms for ${path}`));
    });
    req.on("error", reject);
  });
}
function decodeControl$1(kv) {
  const adv = decodeAdv(kv.adv);
  const fDir = parseInt(kv.f_dir, 10) || 0;
  return {
    power: kv.pow === "1",
    mode: DAIKIN_TO_MODE[parseInt(kv.mode, 10)] || "auto",
    setpoint: num(kv.stemp),
    // shum: target humidity — 'AUTO' (continuous) on humidifying units, otherwise 0/40/45/50
    targetHum: kv.shum === "AUTO" ? "auto" : num(kv.shum),
    fan: DAIKIN_TO_FAN[kv.f_rate] !== void 0 ? DAIKIN_TO_FAN[kv.f_rate] : "auto",
    swingV: (fDir & 1) === 1,
    swingH: (fDir & 2) === 2,
    econo: adv.econo,
    powerful: adv.powerful,
    streamer: adv.streamer
  };
}
function decodeSensor(kv) {
  const err = num(kv.err);
  return {
    roomTemp: num(kv.htemp),
    outdoorTemp: num(kv.otemp),
    humidity: num(kv.hhum),
    compHz: num(kv.cmpfreq),
    error: err ? err : null
    // 0 = no fault
  };
}
function decodeDemand(kv) {
  const supported = parseInt(kv.type, 10) === 1;
  const on = kv.en_demand === "1";
  const max = num(kv.max_pow);
  return {
    control: { demand: supported && on && max !== void 0 ? max : 100 },
    caps: { controls: { demand: supported } }
  };
}
function encodeDemand(value) {
  const q = new URLSearchParams();
  q.set("lpw", "");
  if (!isNum$1(value) || value >= 100) {
    q.set("en_demand", "0");
    return q.toString();
  }
  q.set("en_demand", "1");
  q.set("type", "1");
  q.set("mode", "0");
  q.set("max_pow", String(clampDemand(value)));
  return q.toString();
}
const isNum$1 = (v) => typeof v === "number" && !Number.isNaN(v);
const clampDemand = (v) => Math.min(100, Math.max(40, Math.round(v / 5) * 5));
function decodeModel(kv) {
  const controls = {};
  if (kv.s_fdir !== void 0) {
    const s = parseInt(kv.s_fdir, 10) || 0;
    controls.swingV = (s & 1) === 1;
    controls.swingH = (s & 2) === 2;
  }
  if (kv.en_spmode !== void 0) {
    const on = kv.en_spmode === "1";
    controls.powerful = on;
    controls.econo = on;
  }
  return {
    controls,
    model: kv.model && kv.model !== "NOTSUPPORT" ? kv.model : void 0
    // NOTE: the physical fan-step count (3 vs 5) is NOT exposed by this API
    // (f_rate is a fixed enum) -> must be set in the node config (fanSteps).
  };
}
function decodeEnergy(weekEx, week) {
  const out = {};
  const firstOf = (s) => {
    if (!s) return void 0;
    const v = parseFloat(String(s).split("/")[0]);
    return Number.isNaN(v) ? void 0 : v;
  };
  const heat = firstOf(weekEx && weekEx.week_heat);
  const cool = firstOf(weekEx && weekEx.week_cool);
  if (heat !== void 0 || cool !== void 0) {
    out.energyTodayKwh = Math.round(((heat || 0) + (cool || 0)) / 10 * 100) / 100;
  }
  const rt = num(week && week.today_runtime);
  if (rt !== void 0) out.runtimeTodayMin = rt;
  return out;
}
function encodeControl(current, delta) {
  const s = { ...current, ...delta };
  const mode = MODE_TO_DAIKIN[s.mode] || "3";
  const q = new URLSearchParams();
  q.set("pow", s.power ? "1" : "0");
  q.set("mode", mode);
  q.set("stemp", s.mode === "fan" ? "--" : String(Math.round((s.setpoint ?? 22) * 2) / 2));
  q.set("shum", s.targetHum === "auto" ? "AUTO" : String(s.targetHum ?? 0));
  if (s.fan !== void 0) q.set("f_rate", FAN_TO_DAIKIN[s.fan] ?? "A");
  q.set("f_dir", dirToDaikin(s.swingV, s.swingH));
  return q.toString();
}
function encodeSpecialModes(current, delta) {
  const out = [];
  const kinds = { streamer: 0, powerful: 1, econo: 2 };
  for (const [key, kind] of Object.entries(kinds)) {
    if (delta[key] === void 0 || delta[key] === current[key]) continue;
    const state = delta[key] ? "1" : "0";
    if (key === "streamer") out.push(`en_streamer=${state}`);
    else out.push(`set_spmode=${state}&spmode_kind=${kind}`);
  }
  return out;
}
function createStockClient({ host, timeout = 5e3 }) {
  const get = (path) => request(host, path, { timeout });
  let demandSupported = null;
  return {
    /** Read everything the device offers. Returns { control, telemetry, caps, meta }. */
    async readAll({ withEnergy = false, withDemand = false } = {}) {
      const [control, sensor] = await Promise.all([
        get("/aircon/get_control_info"),
        get("/aircon/get_sensor_info")
      ]);
      const result = {
        control: decodeControl$1(control),
        telemetry: decodeSensor(sensor),
        raw: { control, sensor }
      };
      if (demandSupported !== false && (withDemand || demandSupported === null)) {
        try {
          const d = decodeDemand(await get("/aircon/get_demand_control"));
          demandSupported = !!d.caps.controls.demand;
          Object.assign(result.control, d.control);
          result.caps = d.caps;
        } catch (_) {
          demandSupported = false;
          result.caps = { controls: { demand: false } };
        }
      }
      if (withEnergy) {
        try {
          const [weekEx, week] = await Promise.all([
            get("/aircon/get_week_power_ex"),
            get("/aircon/get_week_power")
          ]);
          Object.assign(result.telemetry, decodeEnergy(weekEx, week));
        } catch (_) {
        }
      }
      return result;
    },
    /** Read model info once at startup for capability auto-detection. */
    async readModel() {
      try {
        const [model, basic] = await Promise.all([
          get("/aircon/get_model_info"),
          get("/common/basic_info")
        ]);
        const m = decodeModel(model);
        return { ...m, deviceName: basic.name ? decodeURIComponent(basic.name) : void 0 };
      } catch (_) {
        return null;
      }
    },
    /** Apply a canonical delta. Reads current state first (required by the protocol). */
    async applyCommand(delta) {
      const cur = decodeControl$1(await get("/aircon/get_control_info"));
      const specials = encodeSpecialModes(cur, delta);
      for (const q of specials) await get(`/aircon/set_special_mode?${q}`);
      if (delta.demand !== void 0) {
        await get(`/aircon/set_demand_control?${encodeDemand(delta.demand)}`);
      }
      const controlKeys = ["power", "mode", "setpoint", "fan", "swingV", "swingH", "targetHum"];
      if (controlKeys.some((k) => delta[k] !== void 0)) {
        await get(`/aircon/set_control_info?${encodeControl(cur, delta)}`);
      }
    }
  };
}
const stock = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.defineProperty({
  __proto__: null,
  createStockClient,
  decodeControl: decodeControl$1,
  decodeDemand,
  decodeEnergy,
  decodeModel,
  decodeSensor,
  encodeControl,
  encodeDemand,
  encodeSpecialModes,
  parseKV,
  request
}, Symbol.toStringTag, { value: "Module" }));
const MODE_TO_FAIKOUT = { fan: "F", heat: "H", cool: "C", auto: "A", dry: "D" };
const FAIKOUT_TO_MODE = { F: "fan", H: "heat", C: "cool", A: "auto", D: "dry" };
const FAN_TO_FAIKOUT = { auto: "A", quiet: "Q", 1: "1", 2: "2", 3: "3", 4: "4", 5: "5" };
const FAIKOUT_TO_FAN = { A: "auto", Q: "quiet", 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 };
const BOOL_CONTROLS = ["econo", "powerful", "comfort", "streamer", "sensor", "led", "quiet"];
const isNum = (v) => typeof v === "number" && !Number.isNaN(v);
function topics(hostname) {
  const h = String(hostname || "").trim();
  return {
    status: `state/${h}/status`,
    // retained; published on change (livestatus) + periodically
    command: `command/${h}/control`,
    // JSON control object
    forceStatus: `command/${h}/status`,
    // empty payload -> device reports immediately
    error: `error/${h}/control`
    // {"field":"<tag>","error":"<msg>"} when a command is rejected
  };
}
function decodeError(payload) {
  if (payload === null || payload === void 0 || payload === "") return null;
  let p = payload;
  if (typeof p === "string") {
    try {
      p = JSON.parse(p);
    } catch (_) {
      return p;
    }
  }
  if (p && typeof p === "object") {
    const field = p.field ? `${p.field}: ` : "";
    return p.error ? `${field}${p.error}` : field || null;
  }
  return String(p);
}
function decodeControl(s = {}) {
  const out = {};
  if (s.power !== void 0) out.power = !!s.power;
  if (s.mode !== void 0) out.mode = FAIKOUT_TO_MODE[s.mode] || "auto";
  if (s.temp !== void 0) out.setpoint = s.temp;
  if (s.fan !== void 0) out.fan = FAIKOUT_TO_FAN[s.fan] !== void 0 ? FAIKOUT_TO_FAN[s.fan] : "auto";
  if (s.swingv !== void 0) out.swingV = !!s.swingv;
  if (s.swingh !== void 0) out.swingH = !!s.swingh;
  if (s.demand !== void 0) out.demand = s.demand;
  for (const k of BOOL_CONTROLS) if (s[k] !== void 0) out[k] = !!s[k];
  return out;
}
function decodeTelemetry(s = {}) {
  const out = {};
  const wh2kwh = (v) => isNum(v) ? Math.round(v / 1e3 * 100) / 100 : void 0;
  if (s.home !== void 0) out.roomTemp = s.home;
  if (s.outside !== void 0) out.outdoorTemp = s.outside;
  if (s.hum !== void 0) out.humidity = s.hum;
  if (s.comp !== void 0) out.compHz = s.comp;
  if (s.consumption !== void 0) out.powerW = s.consumption;
  if (s.fanrpm !== void 0) out.fanRpm = s.fanrpm;
  if (s.liquid !== void 0) out.liquidTemp = s.liquid;
  if (s.inlet !== void 0) out.inletTemp = s.inlet;
  if (s.Whoutside !== void 0) out.energyTotalKwh = wh2kwh(s.Whoutside);
  if (s.Whheating !== void 0) out.energyHeatKwh = wh2kwh(s.Whheating);
  if (s.Whcooling !== void 0) out.energyCoolKwh = wh2kwh(s.Whcooling);
  return out;
}
function decodeMeta(s = {}) {
  const out = {};
  if (s.online !== void 0) out.online = !!s.online;
  if (s.model !== void 0) out.model = s.model;
  if (s.antifreeze !== void 0) out.defrosting = !!s.antifreeze;
  if (s.heat !== void 0) out.heating = !!s.heat;
  if (s.fault !== void 0) out.error = s.fault || null;
  return out;
}
function detectCaps(s = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(s, k);
  const controls = {};
  if (has("swingv") || has("swingh")) {
    controls.swingV = has("swingv");
    controls.swingH = has("swingh");
  }
  for (const k of BOOL_CONTROLS) {
    if (has(k)) controls[k] = true;
  }
  const telemetry = {
    powerW: has("consumption"),
    fanRpm: has("fanrpm"),
    liquidTemp: has("liquid"),
    inletTemp: has("inlet"),
    humidity: has("hum"),
    outdoorTemp: has("outside"),
    compHz: has("comp"),
    roomTemp: has("home"),
    energyTotalKwh: has("Whoutside"),
    energyHeatKwh: has("Whheating"),
    energyCoolKwh: has("Whcooling")
  };
  return { controls, telemetry };
}
function decodeStatus(s = {}) {
  return {
    control: decodeControl(s),
    telemetry: decodeTelemetry(s),
    meta: decodeMeta(s),
    caps: detectCaps(s)
  };
}
function encodeCommand(delta = {}) {
  const out = {};
  if (delta.power !== void 0) out.power = !!delta.power;
  if (delta.mode !== void 0) out.mode = MODE_TO_FAIKOUT[delta.mode] || "A";
  if (delta.setpoint !== void 0) out.temp = delta.setpoint;
  if (delta.fan !== void 0) out.fan = FAN_TO_FAIKOUT[delta.fan] ?? "A";
  if (delta.swingV !== void 0) out.swingv = !!delta.swingV;
  if (delta.swingH !== void 0) out.swingh = !!delta.swingH;
  if (delta.demand !== void 0) out.demand = delta.demand;
  for (const k of BOOL_CONTROLS) if (delta[k] !== void 0) out[k] = !!delta[k];
  return out;
}
function createWsClient({ host, onStatus, onError, onOpen }) {
  let WebSocketImpl;
  try {
    WebSocketImpl = require("ws");
  } catch (e) {
    throw new Error('The "ws" package is required for the Faikout WebSocket transport');
  }
  let sock = null;
  let closed = false;
  let retry = 0;
  let timer = null;
  const connect = () => {
    if (closed) return;
    sock = new WebSocketImpl(`ws://${host}/status`);
    sock.on("open", () => {
      retry = 0;
      try {
        sock.send("");
      } catch (_) {
      }
      if (onOpen) onOpen();
    });
    sock.on("message", (data) => {
      try {
        onStatus(JSON.parse(String(data)));
      } catch (_) {
      }
    });
    sock.on("error", (err) => {
      if (onError) onError(err);
    });
    sock.on("close", () => {
      if (closed) return;
      const wait = Math.min(3e4, 1e3 * Math.pow(2, retry++));
      timer = setTimeout(connect, wait);
    });
  };
  connect();
  return {
    send(obj) {
      if (sock && sock.readyState === 1) sock.send(JSON.stringify(obj));
    },
    close() {
      closed = true;
      clearTimeout(timer);
      if (sock) {
        try {
          sock.close();
        } catch (_) {
        }
      }
    }
  };
}
const faikout = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.defineProperty({
  __proto__: null,
  createWsClient,
  decodeControl,
  decodeError,
  decodeMeta,
  decodeStatus,
  decodeTelemetry,
  detectCaps,
  encodeCommand,
  topics
}, Symbol.toStringTag, { value: "Module" }));
const rnd = (a, b) => a + Math.random() * (b - a);
const r1 = (n) => Math.round(n * 10) / 10;
function createMockDevice({ backend = "faikout", name = "Mock", intervalMs = 5e3, onStatus }) {
  const faikout2 = backend === "faikout";
  const state = {
    power: false,
    mode: "cool",
    setpoint: 22,
    fan: "auto",
    swingV: false,
    swingH: false,
    econo: false,
    powerful: false,
    streamer: false,
    demand: 100,
    // 100 = no limit
    ...faikout2 ? { comfort: false, quiet: false, sensor: false, led: true } : { targetHum: 0 }
  };
  const telemetry = {
    roomTemp: 24.5,
    outdoorTemp: faikout2 ? 30.2 : 29,
    humidity: 52,
    compHz: 0,
    ...faikout2 ? { powerW: 0, fanRpm: 0, liquidTemp: 18, inletTemp: 24, energyTotalKwh: 12.3, energyHeatKwh: 4.1, energyCoolKwh: 8.2 } : { energyTodayKwh: 1.4, runtimeTodayMin: 95 }
  };
  let timer = null;
  let fault = null;
  const simulate = () => {
    const running = state.power && state.mode !== "fan";
    if (running) {
      const dir = state.mode === "heat" ? 1 : state.mode === "cool" ? -1 : telemetry.roomTemp > state.setpoint ? -1 : 1;
      const gap = Math.abs(telemetry.roomTemp - state.setpoint);
      telemetry.roomTemp = r1(telemetry.roomTemp + dir * Math.min(0.2, gap));
    } else {
      telemetry.roomTemp = r1(telemetry.roomTemp + (telemetry.outdoorTemp - telemetry.roomTemp) * 0.01);
    }
    telemetry.outdoorTemp = r1(telemetry.outdoorTemp + rnd(-0.2, 0.2));
    telemetry.humidity = Math.round(Math.max(35, Math.min(70, telemetry.humidity + rnd(-1, 1))));
    const load = running ? Math.min(1, Math.abs(telemetry.roomTemp - state.setpoint) / 3 + 0.25) : 0;
    telemetry.compHz = Math.round(load * 60);
    if (faikout2) {
      const fanBase = state.fan === "auto" ? running ? 2 + load * 3 : 1 : state.fan === "quiet" ? 1 : Number(state.fan) || 2;
      telemetry.fanRpm = state.power ? Math.round(300 + fanBase * 130 + rnd(-20, 20)) : 0;
      telemetry.powerW = running ? Math.round(80 + load * 900 + rnd(-30, 30)) : state.power ? 25 : 0;
      telemetry.liquidTemp = r1(state.mode === "heat" ? 42 - load * 8 : 12 + load * 6);
      telemetry.inletTemp = r1(telemetry.roomTemp + rnd(-0.5, 0.8));
      const kwh = telemetry.powerW / 1e3 * (intervalMs / 36e5);
      telemetry.energyTotalKwh = Math.round((telemetry.energyTotalKwh + kwh) * 1e3) / 1e3;
      if (state.mode === "heat") telemetry.energyHeatKwh = Math.round((telemetry.energyHeatKwh + kwh) * 1e3) / 1e3;
      else telemetry.energyCoolKwh = Math.round((telemetry.energyCoolKwh + kwh) * 1e3) / 1e3;
    }
    emit();
  };
  const emit = () => {
    if (!onStatus) return;
    onStatus({
      control: { ...state },
      telemetry: { ...telemetry },
      meta: { online: true, model: faikout2 ? "MOCK-FAIKOUT" : "MOCK-BRP", name, error: fault }
    });
  };
  return {
    start() {
      if (timer) return;
      emit();
      timer = setInterval(simulate, intervalMs);
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    /** Apply a canonical delta; the simulated unit confirms it immediately. */
    applyCommand(delta) {
      const { fault: f, ...rest } = delta;
      if ("fault" in delta) fault = f || null;
      Object.assign(state, rest);
      emit();
    },
    refresh() {
      emit();
    }
  };
}
exports.BACKENDS = BACKENDS;
exports.CONTROL_KEYS = CONTROL_KEYS;
exports.DEMAND_MAX = DEMAND_MAX;
exports.DEMAND_STEP = DEMAND_STEP;
exports.HUM_LEVELS = HUM_LEVELS;
exports.I18N = I18N;
exports.MODES = MODES;
exports.SPECIAL_MODES = SPECIAL_MODES;
exports.TELEMETRY_METRICS = TELEMETRY_METRICS;
exports.capabilitiesFromModel = capabilitiesFromModel;
exports.clamp = clamp;
exports.createMockDevice = createMockDevice;
exports.deepMerge = deepMerge;
exports.defaultMetricKeys = defaultMetricKeys;
exports.faikout = faikout;
exports.fmtTemp = fmtTemp;
exports.hasError = hasError;
exports.isNum = isNum$2;
exports.isPlainObject = isPlainObject;
exports.resolveCaps = resolveCaps;
exports.roundHalf = roundHalf;
exports.splitState = splitState;
exports.stock = stock;
exports.t = t;
