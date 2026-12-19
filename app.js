'use strict';
/* Météo croisée — PWA qui compare plusieurs modèles météo et en tire une moyenne.
   Sources (gratuites, sans clé) :
   - Open-Meteo : Météo-France AROME et ARPEGE, ECMWF, DWD ICON, NOAA GFS, UK Met Office
   - MET Norway (api.met.no)
   - Open-Meteo Marine : vagues (Météo-France, ECMWF, NOAA, DWD) et température de l'eau
   - RainViewer (radar des 2 dernières heures)                                        */

// ---------- Configuration ----------
const OM_MODELS = [
  { id: 'meteofrance_arome_france', name: 'AROME', color: '#5aa2ff' },
  { id: 'meteofrance_arpege_europe', name: 'ARPEGE', color: '#9bc4ff' },
  { id: 'ecmwf_ifs025', name: 'ECMWF', color: '#ff9f43' },
  { id: 'icon_seamless', name: 'DWD ICON', color: '#3ddc97' },
  { id: 'gfs_seamless', name: 'NOAA GFS', color: '#ff6b81' },
  { id: 'ukmo_seamless', name: 'UK Met Office', color: '#b197fc' },
];
const METNO = { id: 'metno', name: 'MET Norway', color: '#22d3ee' };
const SOURCES = [...OM_MODELS, METNO];
// Modèles pour la pluie au quart d'heure (AROME HD et ICON-D2 sont natifs à 15 min)
const NOW_MODELS = [
  { id: 'meteofrance_arome_france_hd', name: 'AROME HD', color: '#5aa2ff', native: true },
  { id: 'icon_d2', name: 'ICON-D2', color: '#3ddc97', native: true },
  { id: 'meteofrance_arpege_europe', name: 'ARPEGE', color: '#9bc4ff' },
  { id: 'ukmo_seamless', name: 'UK Met', color: '#b197fc' },
  { id: 'ecmwf_ifs025', name: 'ECMWF', color: '#ff9f43' },
  { id: 'gfs_seamless', name: 'GFS', color: '#ff6b81' },
];
// Modèles de vagues (API marine Open-Meteo) ; la température de l'eau vient de Météo-France (courants)
const MARINE_MODELS = [
  { id: 'meteofrance_wave', name: 'Météo-France', color: '#5aa2ff' },
  { id: 'ecmwf_wam025', name: 'ECMWF', color: '#ff9f43' },
  { id: 'ncep_gfswave025', name: 'NOAA', color: '#ff6b81' },
  { id: 'dwd_ewam', name: 'DWD', color: '#3ddc97' },
];
// Seuils du conseil de sortie (petite embarcation de plaisance) : vert < s1 ≤ jaune < s2 ≤ orange < s3 ≤ rouge
const SEA_TH = { wave: [0.6, 1.0, 1.5], wind: [20, 30, 40], gust: [30, 40, 55] };
const FLAGS = [
  { c: '#3ddc97', t: 'Sortie favorable', d: 'Conditions calmes pour une petite embarcation.' },
  { c: '#ffc857', t: 'Prudence', d: 'Sortie possible pour un plaisancier expérimenté, restez près des côtes.' },
  { c: '#ff9f43', t: 'Sortie déconseillée', d: 'Mer ou vent trop forts pour une petite embarcation.' },
  { c: '#ff4d4d', t: 'Sortie fortement déconseillée', d: 'Conditions dangereuses : restez au port.' },
];
const DATA_TTL = 10 * 60 * 1000;
const BULLETINS_URL = 'bulletins.json'; // publié par le relais (relais/bulletins_marine.py)
const BULL_TTL = 15 * 60 * 1000;
const NOW_TTL = 5 * 60 * 1000;

const KIND_LABEL = {
  clear: 'Ciel dégagé', partly: 'Partiellement nuageux', cloudy: 'Couvert', fog: 'Brouillard',
  drizzle: 'Bruine', rain: 'Pluie', heavyrain: 'Forte pluie', snow: 'Neige', sleet: 'Pluie et neige', thunder: 'Orages',
};
const WET = new Set(['drizzle', 'rain', 'heavyrain', 'snow', 'sleet', 'thunder']);

// ---------- Utilitaires ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf1 = v => v == null ? '–' : v.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const r0 = v => v == null ? '–' : Math.round(v);
const deg = v => v == null ? '–' : Math.round(v) + '°';
const ok = v => v != null && !Number.isNaN(v);

function stats(arr) {
  const v = arr.filter(ok).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return { med: v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, min: v[0], max: v[v.length - 1], n: v.length };
}
function circMean(arr) {
  const v = arr.filter(ok);
  if (!v.length) return null;
  let x = 0, y = 0;
  for (const d of v) { x += Math.cos(d * Math.PI / 180); y += Math.sin(d * Math.PI / 180); }
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
function mostCommon(arr) {
  const c = {};
  let best = null, bn = 0;
  for (const k of arr) if (k) { c[k] = (c[k] || 0) + 1; if (c[k] > bn) { bn = c[k]; best = k; } }
  return best;
}
const localDate = (t, off) => new Date((t + off) * 1000); // à lire avec getUTC*
const dayKey = (t, off) => localDate(t, off).toISOString().slice(0, 10);
const hh = (t, off) => String(localDate(t, off).getUTCHours()).padStart(2, '0') + 'h';
const hm = (t, off) => { const d = localDate(t, off); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
function dayName(key, i) {
  if (i === 0) return "Auj.";
  if (i === 1) return 'Demain';
  const s = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const dirName = d => d == null ? '' : DIRS[Math.round(d / 22.5) % 16];
const arrow = (d, size = 14) => d == null ? '' :
  `<svg class="arrow" width="${size}" height="${size}" viewBox="0 0 24 24" style="transform:rotate(${(d + 180) % 360}deg)"><path d="M12 2l6.5 18-6.5-4.5L5.5 20z" fill="currentColor"/></svg>`;

const BF = [[1, 'Calme'], [6, 'Très légère brise'], [12, 'Légère brise'], [20, 'Petite brise'], [29, 'Jolie brise'], [39, 'Bonne brise'],
  [50, 'Vent frais'], [62, 'Grand frais'], [75, 'Coup de vent'], [89, 'Fort coup de vent'], [103, 'Tempête'], [118, 'Violente tempête'], [Infinity, 'Ouragan']];
function beaufort(kmh) { const i = BF.findIndex(b => kmh < b[0]); return { n: i, label: BF[i][1] }; }
function windColor(kmh) {
  if (kmh == null) return '#2c3b5e';
  const stops = [[0, '#3ddc97'], [20, '#a3e635'], [35, '#ffc857'], [50, '#ff9f43'], [70, '#ff6b6b'], [90, '#d946ef']];
  for (let i = stops.length - 1; i >= 0; i--) if (kmh >= stops[i][0]) return stops[i][1];
  return stops[0][1];
}
function rainColor(mmh) {
  if (!mmh || mmh < 0.1) return 'transparent';
  if (mmh < 0.5) return '#9cc9ff';
  if (mmh < 2) return '#4aa8ff';
  if (mmh < 5) return '#2563eb';
  if (mmh < 10) return '#7c3aed';
  return '#d946ef';
}
function rainLabel(mmh) {
  if (mmh < 0.5) return 'faible'; if (mmh < 2) return 'modérée'; if (mmh < 8) return 'forte'; return 'très forte';
}
function confClass(c) { return c >= 70 ? 'c-ok' : c >= 45 ? 'c-mid' : 'c-bad'; }
function confLabel(c) { return c >= 70 ? 'Fiabilité élevée' : c >= 45 ? 'Fiabilité moyenne' : 'Fiabilité faible'; }

// ---------- Icônes ----------
function icon(kind, day = true, cls = 'ico') {
  const rays = [0, 45, 90, 135, 180, 225, 270, 315].map(a => {
    const r = a * Math.PI / 180;
    return `<line x1="${(32 + 16 * Math.cos(r)).toFixed(1)}" y1="${(32 + 16 * Math.sin(r)).toFixed(1)}" x2="${(32 + 22 * Math.cos(r)).toFixed(1)}" y2="${(32 + 22 * Math.sin(r)).toFixed(1)}"/>`;
  }).join('');
  const sun = `<circle cx="32" cy="32" r="10.5" fill="#ffc857"/><g stroke="#ffc857" stroke-width="3" stroke-linecap="round">${rays}</g>`;
  const moon = `<path d="M37 12a20 20 0 1 0 15 32A16 16 0 0 1 37 12z" fill="#dfe6fb"/>`;
  const celestial = day === false ? moon : sun;
  const cloud = (c = '#cdd7ee', t = '') => `<path transform="${t}" d="M19 50h28a11 11 0 0 0 0-22 15 15 0 0 0-28.5-3.5A12.5 12.5 0 0 0 19 50z" fill="${c}"/>`;
  const drops = (n, c = '#4aa8ff') => [...Array(n)].map((_, i) => {
    const x = 22 + i * (22 / Math.max(1, n - 1)); return `<line x1="${x}" y1="53" x2="${x - 3}" y2="61" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`;
  }).join('');
  const flakes = n => [...Array(n)].map((_, i) => `<circle cx="${22 + i * (22 / Math.max(1, n - 1))}" cy="${56 + (i % 2) * 4}" r="2.6" fill="#fff"/>`).join('');
  let g;
  switch (kind) {
    case 'clear': g = celestial; break;
    case 'partly': g = `<g transform="translate(-9 -9) scale(.8)">${celestial}</g>` + cloud('#dfe6fb', 'translate(4 4) scale(.92)'); break;
    case 'cloudy': g = cloud('#8d9bbd', 'translate(10 -8) scale(.8)') + cloud('#cdd7ee', 'translate(0 2)'); break;
    case 'fog': g = cloud('#a7b3cf', 'translate(0 -6)') + '<g stroke="#a7b3cf" stroke-width="3" stroke-linecap="round"><line x1="12" y1="50" x2="52" y2="50"/><line x1="16" y1="57" x2="48" y2="57"/></g>'; break;
    case 'drizzle': g = cloud('#b8c3dd', 'translate(0 -4)') + drops(3, '#9cc9ff'); break;
    case 'rain': g = cloud('#a7b3cf', 'translate(0 -4)') + drops(4); break;
    case 'heavyrain': g = cloud('#76839f', 'translate(0 -4)') + drops(5, '#2f8cff'); break;
    case 'snow': g = cloud('#cdd7ee', 'translate(0 -4)') + flakes(4); break;
    case 'sleet': g = cloud('#a7b3cf', 'translate(0 -4)') + drops(2) + `<circle cx="33" cy="58" r="2.6" fill="#fff"/><circle cx="44" cy="57" r="2.6" fill="#fff"/>`; break;
    case 'thunder': g = cloud('#6b7895', 'translate(0 -6)') + '<path d="M34 42l-8 12h6l-3 9 10-13h-6l4-8z" fill="#ffc857"/>'; break;
    default: g = cloud('#3a4a70');
  }
  return `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true">${g}</svg>`;
}
function wmoKind(c) {
  if (c == null) return null;
  if (c === 0) return 'clear';
  if (c <= 2) return 'partly';
  if (c === 3) return 'cloudy';
  if (c === 45 || c === 48) return 'fog';
  if (c >= 51 && c <= 57) return 'drizzle';
  if (c === 66 || c === 67) return 'sleet';
  if (c === 65 || c === 82) return 'heavyrain';
  if ((c >= 61 && c <= 64) || c === 80 || c === 81) return 'rain';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
  if (c >= 95) return 'thunder';
  return 'cloudy';
}
function symKind(s) {
  if (!s) return null;
  if (s.includes('thunder')) return 'thunder';
  if (s.includes('sleet')) return 'sleet';
  if (s.includes('snow')) return 'snow';
  if (s.includes('heavyrain')) return 'heavyrain';
  if (s.includes('lightrain')) return 'drizzle';
  if (s.includes('rain')) return 'rain';
  if (s.startsWith('fog')) return 'fog';
  if (s.startsWith('cloudy')) return 'cloudy';
  if (s.startsWith('partlycloudy') || s.startsWith('fair')) return 'partly';
  if (s.startsWith('clearsky')) return 'clear';
  return 'cloudy';
}
function cloudKind(c) { return c == null ? null : c < 25 ? 'clear' : c < 70 ? 'partly' : 'cloudy'; }

// ---------- État ----------
const S = {
  tab: 'prev',
  cities: JSON.parse(localStorage.getItem('cities') || '[]'),
  sel: localStorage.getItem('sel') || 'gps',
  gps: JSON.parse(localStorage.getItem('gps') || 'null'),
  tmp: JSON.parse(localStorage.getItem('tmp') || 'null'), // lieu choisi sur la carte, non enregistré
  gpsError: null,
  data: {}, // clé -> { ts, ...résultat }
  now: {},
  pending: {},
};
const keyOf = l => l.lat.toFixed(3) + ',' + l.lon.toFixed(3);
function saveCities() { localStorage.setItem('cities', JSON.stringify(S.cities)); }
function curLoc() {
  if (S.sel === 'gps') return S.gps;
  if (S.sel === 'tmp' && S.tmp) return S.tmp;
  return S.cities.find(c => c.id === S.sel) || S.gps;
}

// ---------- Récupération des données ----------
async function getJSON(url, timeout = 12000) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(tm); }
}

function fetchOM(l) {
  const H = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,is_day';
  const D = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${l.lat.toFixed(4)}&longitude=${l.lon.toFixed(4)}&hourly=${H}&daily=${D}` +
    `&models=${OM_MODELS.map(m => m.id).join(',')}&timezone=auto&timeformat=unixtime&forecast_days=7&past_hours=2&wind_speed_unit=kmh`;
  return getJSON(url).then(parseOM);
}
function parseOM(j) {
  const off = j.utc_offset_seconds, H = j.hourly, D = j.daily;
  const out = { offset: off, tz: j.timezone, src: {} };
  for (const m of OM_MODELS) {
    const g = (o, v) => o[`${v}_${m.id}`] || [];
    const at = (a, i) => a[i] ?? null;
    const temp = g(H, 'temperature_2m');
    if (!temp.some(ok)) continue;
    const app = g(H, 'apparent_temperature'), hum = g(H, 'relative_humidity_2m'), pr = g(H, 'precipitation'), wc = g(H, 'weather_code'),
      cl = g(H, 'cloud_cover'), ws = g(H, 'wind_speed_10m'), wg = g(H, 'wind_gusts_10m'), wd = g(H, 'wind_direction_10m'), isd = g(H, 'is_day');
    const hours = H.time.map((t, i) => ({
      t, temp: at(temp, i), app: at(app, i), hum: at(hum, i), precip: at(pr, i), kind: wmoKind(at(wc, i)), cloud: at(cl, i),
      wind: at(ws, i), gust: at(wg, i), dir: at(wd, i), day: isd[i] == null ? null : !!isd[i],
    }));
    const dc = g(D, 'weather_code'), tx = g(D, 'temperature_2m_max'), tn = g(D, 'temperature_2m_min'), ps = g(D, 'precipitation_sum'),
      wx = g(D, 'wind_speed_10m_max'), gx = g(D, 'wind_gusts_10m_max'), dd = g(D, 'wind_direction_10m_dominant');
    const days = D.time.map((t, i) => ({
      key: dayKey(t, off), tmax: at(tx, i), tmin: at(tn, i), precip: at(ps, i), wind: at(wx, i), gust: at(gx, i), dir: at(dd, i), kind: wmoKind(at(dc, i)),
    }));
    out.src[m.id] = { hours, days };
  }
  return out;
}

function fetchMetno(l) {
  return getJSON(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${l.lat.toFixed(4)}&lon=${l.lon.toFixed(4)}`);
}
function parseMetno(j, off) {
  const hours = j.properties.timeseries.map(e => {
    const d = e.data.instant.details, n1 = e.data.next_1_hours, n6 = e.data.next_6_hours, n12 = e.data.next_12_hours;
    const sym = (n1 || n6 || n12)?.summary?.symbol_code;
    return {
      t: Date.parse(e.time) / 1000, temp: d.air_temperature ?? null, hum: d.relative_humidity ?? null, cloud: d.cloud_area_fraction ?? null,
      wind: d.wind_speed != null ? d.wind_speed * 3.6 : null, gust: d.wind_speed_of_gust != null ? d.wind_speed_of_gust * 3.6 : null,
      dir: d.wind_from_direction ?? null, precip: n1 ? n1.details.precipitation_amount : null,
      pAcc: n1 ? n1.details.precipitation_amount : n6 ? n6.details.precipitation_amount : null, step: n1 ? 1 : n6 ? 6 : 12,
      kind: symKind(sym), day: sym ? !sym.includes('_night') : null, app: null,
    };
  });
  // agrégation journalière (heure locale du lieu)
  const groups = new Map();
  for (const h of hours) { const k = dayKey(h.t, off); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(h); }
  const days = [];
  for (const [key, hs] of groups) {
    const cover = hs.reduce((s, h) => s + h.step, 0);
    const temps = hs.map(h => h.temp).filter(ok);
    const precip = hs.reduce((s, h) => s + (h.pAcc || 0), 0);
    const wet = hs.map(h => h.kind).filter(k => WET.has(k));
    const dayCl = stats(hs.filter(h => { const H = localDate(h.t, off).getUTCHours(); return H >= 8 && H <= 18; }).map(h => h.cloud));
    days.push({
      key, tmax: cover >= 18 && temps.length ? Math.max(...temps) : null, tmin: cover >= 18 && temps.length ? Math.min(...temps) : null,
      precip: cover >= 18 ? precip : null, wind: stats(hs.map(h => h.wind))?.max ?? null, gust: stats(hs.map(h => h.gust))?.max ?? null,
      dir: circMean(hs.map(h => h.dir)), kind: precip >= 1 && wet.length ? mostCommon(wet) : cloudKind(dayCl?.med ?? stats(hs.map(h => h.cloud))?.med),
    });
  }
  return { hours, days };
}

function consensusKind(kinds, cloudMed) {
  const k = kinds.filter(Boolean);
  if (!k.length) return cloudKind(cloudMed) || 'cloudy';
  const wet = k.filter(x => WET.has(x));
  if (wet.length / k.length >= 0.5) {
    if (k.filter(x => x === 'thunder').length >= 2) return 'thunder';
    return mostCommon(wet.filter(x => x !== 'thunder')) || 'rain';
  }
  if (k.filter(x => x === 'fog').length / k.length >= 0.5) return 'fog';
  return cloudKind(cloudMed) || mostCommon(k.filter(x => !WET.has(x))) || 'cloudy';
}
function confidence(tSpread, prob, wSpread) {
  const a = 1 - Math.min(tSpread ?? 0, 6) / 6;
  const b = prob == null ? 0.5 : Math.abs(prob - 0.5) * 2;
  const c = 1 - Math.min(wSpread ?? 0, 25) / 25;
  return Math.round(100 * (0.45 * a + 0.35 * b + 0.2 * c));
}
function consHour(per) {
  const list = Object.values(per).filter(Boolean);
  const st = k => stats(list.map(h => h[k]));
  const temp = st('temp'), wind = st('wind'), gust = st('gust'), precip = st('precip'), cloud = st('cloud'), app = st('app'), hum = st('hum');
  const pl = list.filter(h => ok(h.precip));
  const rainN = pl.filter(h => h.precip >= 0.1).length;
  const rainProb = pl.length ? rainN / pl.length : null;
  const days = list.map(h => h.day).filter(v => v != null);
  return {
    temp, wind, gust, precip, cloud, app, hum, rainN, rainProb, pl: pl.length, n: list.length, per,
    dir: circMean(list.map(h => h.dir)), kind: consensusKind(list.map(h => h.kind), cloud?.med),
    day: days.length ? days.filter(Boolean).length >= days.length / 2 : true,
    conf: confidence(temp && temp.max - temp.min, rainProb, wind && wind.max - wind.min),
  };
}
function consDay(per) {
  const list = Object.values(per).filter(Boolean);
  const st = k => stats(list.map(h => h[k]));
  const tmax = st('tmax'), tmin = st('tmin'), precip = st('precip'), wind = st('wind'), gust = st('gust');
  const pl = list.filter(d => ok(d.precip));
  const rainN = pl.filter(d => d.precip >= 1).length;
  const rainProb = pl.length ? rainN / pl.length : null;
  return {
    tmax, tmin, precip, wind, gust, rainN, rainProb, pl: pl.length, per, dir: circMean(list.map(d => d.dir)),
    kind: consensusKind(list.map(d => d.kind), null),
    conf: confidence(tmax && tmin ? Math.max(tmax.max - tmax.min, tmin.max - tmin.min) : null, rainProb, gust && (gust.max - gust.min) * 0.6),
  };
}

function buildResult(om, metno) {
  const off = om?.offset ?? 0;
  const src = { ...(om?.src || {}) };
  if (metno) src.metno = metno;
  const ids = Object.keys(src);
  if (!ids.length) throw new Error('Aucune source disponible');
  const base = (om && Object.values(om.src)[0]?.hours) || metno.hours;
  const nowT = Date.now() / 1000;
  const start = Math.max(0, base.findIndex(h => h.t + 3600 > nowT));
  const maps = {};
  for (const id of ids) maps[id] = new Map(src[id].hours.map(h => [h.t, h]));
  const hours = base.slice(start, start + 48).map(b => {
    const per = {};
    for (const id of ids) per[id] = maps[id].get(b.t) || null;
    return { t: b.t, ...consHour(per) };
  });
  const baseDays = (om && Object.values(om.src)[0]?.days) || metno.days;
  const dmaps = {};
  for (const id of ids) dmaps[id] = new Map(src[id].days.map(d => [d.key, d]));
  const days = baseDays.slice(0, 7).map(b => {
    const per = {};
    for (const id of ids) per[id] = dmaps[id].get(b.key) || null;
    return { key: b.key, ...consDay(per) };
  });
  return { offset: off, ids, hours, days };
}

async function loadData(l, force = false) {
  const k = keyOf(l);
  const c = S.data[k];
  if (!force && c && Date.now() - c.ts < DATA_TTL) return c;
  if (S.pending[k]) return S.pending[k];
  S.pending[k] = (async () => {
    const [om, mn, mar] = await Promise.allSettled([fetchOM(l), fetchMetno(l), fetchMarine(l)]);
    const omv = om.status === 'fulfilled' ? om.value : null;
    const off = omv?.offset ?? -new Date().getTimezoneOffset() * 60;
    const mnv = mn.status === 'fulfilled' ? parseMetno(mn.value, off) : null;
    const res = buildResult(omv, mnv);
    res.ts = Date.now();
    res.marine = mar.status === 'fulfilled' ? mar.value : null;
    if (res.marine && mfZone(l.lat, l.lon)) await loadBulletins(force).catch(() => { S.bull = S.bull || null; });
    res.errors = [om.status === 'rejected' ? 'Open-Meteo' : null, mn.status === 'rejected' ? 'MET Norway' : null].filter(Boolean);
    S.data[k] = res;
    return res;
  })().finally(() => delete S.pending[k]);
  return S.pending[k];
}

async function loadNow(l, force = false) {
  const k = keyOf(l);
  const c = S.now[k];
  if (!force && c && Date.now() - c.ts < NOW_TTL) return c;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${l.lat.toFixed(4)}&longitude=${l.lon.toFixed(4)}&minutely_15=precipitation` +
    `&models=${NOW_MODELS.map(m => m.id).join(',')}&timezone=auto&timeformat=unixtime&forecast_minutely_15=9`;
  const j = await getJSON(url);
  const M = j.minutely_15;
  const rows = NOW_MODELS.map(m => ({ ...m, vals: (M[`precipitation_${m.id}`] || []).map(v => v ?? null) }))
    .filter(r => r.vals.some(ok));
  const res = { ts: Date.now(), offset: j.utc_offset_seconds, times: M.time, rows };
  S.now[k] = res;
  return res;
}

// ---------- Mer ----------
function fetchMarine(l) {
  const H = 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,wind_wave_height,sea_surface_temperature';
  const models = [...MARINE_MODELS.map(m => m.id), 'meteofrance_currents'].join(',');
  return getJSON(`https://marine-api.open-meteo.com/v1/marine?latitude=${l.lat.toFixed(4)}&longitude=${l.lon.toFixed(4)}&hourly=${H}` +
    `&models=${models}&timezone=auto&timeformat=unixtime&forecast_days=7&past_hours=1`).then(parseMarine);
}
function parseMarine(j) {
  const H = j.hourly, off = j.utc_offset_seconds;
  const g = (v, m) => H[`${v}_${m}`] || [];
  const models = MARINE_MODELS.filter(m => g('wave_height', m.id).some(ok));
  if (!models.length) return null; // point dans les terres : pas de données marines
  const sst = g('sea_surface_temperature', 'meteofrance_currents');
  const hours = H.time.map((t, i) => {
    const per = {};
    for (const m of models) {
      const wave = g('wave_height', m.id)[i] ?? null;
      per[m.id] = wave == null ? null : {
        wave, wdir: g('wave_direction', m.id)[i] ?? null, wper: g('wave_period', m.id)[i] ?? null,
        swell: g('swell_wave_height', m.id)[i] ?? null, sdir: g('swell_wave_direction', m.id)[i] ?? null, sper: g('swell_wave_period', m.id)[i] ?? null,
      };
    }
    const L = Object.values(per).filter(Boolean);
    const st = k => stats(L.map(x => x[k]));
    return { t, per, wave: st('wave'), swell: st('swell'), sper: st('sper'), wper: st('wper'), dir: circMean(L.map(x => x.sdir ?? x.wdir)), sst: sst[i] ?? null };
  });
  const groups = new Map();
  for (const h of hours) { const k = dayKey(h.t, off); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(h); }
  const maxOf = a => { const v = a.filter(ok); return v.length ? Math.max(...v) : null; };
  const days = [...groups].slice(0, 7).map(([key, hs]) => {
    const day = hs.filter(h => { const x = localDate(h.t, off).getUTCHours(); return x >= 8 && x <= 19; });
    const per = {};
    for (const m of models) {
      const v = hs.map(h => h.per[m.id]).filter(Boolean);
      const vd = day.map(h => h.per[m.id]).filter(Boolean);
      per[m.id] = v.length >= hs.length * 0.75 ? { wave: maxOf(v.map(x => x.wave)), swell: maxOf(v.map(x => x.swell)), waveDay: maxOf(vd.map(x => x.wave)) } : null;
    }
    const L = Object.values(per).filter(Boolean);
    return {
      key, per, wave: stats(L.map(x => x.wave)), swell: stats(L.map(x => x.swell)), waveDay: stats(L.map(x => x.waveDay)),
      sper: stats(day.map(h => h.sper?.med)), sst: stats(hs.map(h => h.sst)), dir: circMean(hs.map(h => h.dir)),
    };
  });
  const nowT = Date.now() / 1000;
  const start = Math.max(0, hours.findIndex(h => h.t + 3600 > nowT));
  return { offset: off, models, hours: hours.slice(start, start + 48), days, at: { lat: j.latitude, lon: j.longitude } };
}
const DOUGLAS = [[0.1, 'Mer ridée'], [0.5, 'Belle'], [1.25, 'Peu agitée'], [2.5, 'Agitée'], [4, 'Forte'], [6, 'Très forte'], [9, 'Grosse'], [14, 'Très grosse'], [Infinity, 'Énorme']];
// Zones officielles du bulletin côte Météo-France (bande des 20 milles), d'après la position
const MF_ZONES = {
  '01-01': ['Frontière belge / Baie de Somme', 'frontiere-belge-baie-de-somme'],
  '01-02': ['Baie de Somme / Cap de la Hague', 'baie-de-somme-cap-de-la-hague'],
  '01-03': ["Cap de la Hague / Penmarc'h", 'cap-de-la-hague-penmarc-h'],
  '01-04': ["Penmarc'h / Anse de l'Aiguillon", 'penmarc-h-anse-de-l-aiguillon'],
  '01-05': ["Anse de l'Aiguillon / Frontière espagnole", 'anse-de-l-aiguillon-frontiere-espagnole'],
  '02-01': ['Frontière espagnole / Port-Camargue', 'frontiere-espagnole-port-camargue'],
  '02-02': ['Port-Camargue / Saint-Raphaël', 'port-camargue-saint-raphael'],
  '02-03': ['Saint-Raphaël / Menton', 'saint-raphael-menton'],
  '02-04': ['Corse', 'corse-corse'],
};
function mfZone(lat, lon) {
  let z = null;
  if (lat > 41.2 && lat < 43.2 && lon > 8.4 && lon < 9.8) z = '02-04';
  else if (lat > 42.3 && lat < 43.9 && lon > 2.9 && lon < 7.6) z = lon < 4.13 ? '02-01' : lon < 6.77 ? '02-02' : '02-03';
  else if (lat >= 50.2 && lat < 51.2 && lon > 1.4 && lon < 2.6) z = '01-01';
  else if (lat >= 49.2 && lat < 50.2 && lon > -1.95 && lon < 1.8 && (lon > -1.45 || lat >= 49.6)) z = '01-02';
  else if (lat >= 47.98 && lat < 49.75 && lon > -5.3 && lon < -1.3) z = '01-03';
  else if (lat >= 47.98 && lon <= -4.37 && lon > -5.3 && lat < 48.2) z = '01-03';
  else if (lat >= 46.27 && lat < 47.98 && lon > -4.8 && lon < -0.9) z = '01-04';
  else if (lat >= 43.3 && lat < 46.27 && lon > -2.0 && lon < -0.9) z = '01-05';
  if (!z) return null;
  const [name, slug] = MF_ZONES[z];
  return { id: z, name, url: `https://meteofrance.com/meteo-marine/${slug}/BMSCOTE-${z}` };
}
// Bulletin officiel (texte) publié par le relais
async function loadBulletins(force = false) {
  if (!force && S.bull && Date.now() - S.bull.ts < BULL_TTL) return S.bull.data;
  const data = await getJSON(BULLETINS_URL + '?t=' + Math.floor(Date.now() / BULL_TTL));
  S.bull = { ts: Date.now(), data };
  return data;
}
const fmtLine = l => esc(l).replace(/^([A-ZÉÈ]{3,}(?: [A-ZÉÈ]+)?) ?:/, '<b>$1 :</b>');
function bulletinHTML(zone) {
  const B = S.bull?.data?.zones?.[zone.id];
  if (!B) return S.bull === undefined ? '' : `<p class="note">Texte du bulletin indisponible pour le moment.</p>`;
  let h = '';
  if (B.bms) {
    const head = B.bms.blocs[0]?.lines || [];
    const kind = head.filter(l => /^avis/i.test(l.trim())).pop() || 'Avis de vent fort';
    h += `<div class="card bms"><div class="bms-t">⚠️ ${esc(kind)} (BMS)</div>` +
      B.bms.blocs.slice(1).map(bl => `<div class="bms-b">${bl.title ? `<b>${esc(bl.title)}</b>` : ''}${bl.lines.map(l => `<p>${fmtLine(l.trim())}</p>`).join('')}</div>`).join('') +
      `<div class="small">${esc(head.filter(l => /numéro|Emis/i.test(l)).map(l => l.trim()).join(' · '))}</div></div>`;
  }
  const b = B.bmr7j || B.bmr;
  if (b) {
    const prod = b.produced ? Date.parse(b.produced.replace(' ', 'T') + 'Z') : null;
    const old = prod && Date.now() - prod > 18 * 3600 * 1000;
    h += `<div class="card bull"><div class="of-t">${esc(b.title.replace(/ à 7 jours/, ''))}</div>
      <div class="small">${esc(b.header.filter(l => /Emis|légales/i.test(l)).join(' '))}</div>
      ${old ? '<div class="bull-sp">⚠️ Bulletin ancien : le relais n\'a peut-être pas pu le mettre à jour.</div>' : ''}
      ${b.special && !B.bms ? `<div class="bull-sp">${esc(b.special)}</div>` : ''}` +
      b.sections.map(sec => `<details ${sec.id === 'n0' || sec.id === 'j1' ? 'open' : ''}><summary>${esc(sec.title)}</summary>${sec.lines.map(l => `<p>${fmtLine(l)}</p>`).join('')}</details>`).join('') +
      `<p class="small" style="margin-top:10px">${esc(b.foot)}</p><p class="note">${esc(b.units.join(' '))}</p></div>`;
  }
  return h;
}
const seaState = h => h == null ? '' : DOUGLAS.find(x => h < x[0])[1];
const lvlOf = (v, th) => { if (v == null) return 0; const i = th.findIndex(x => v < x); return i < 0 ? 3 : i; };
/* Conseil de sortie : niveau max des critères (vagues, vent, rafales), +1 si mer courte et creuse,
   +1 si au moins un modèle passe le seuil supérieur (désaccord), au moins orange en cas d'orage. */
function seaFlag(o) {
  const crit = [['Vagues', o.wave, o.waveMax, SEA_TH.wave, 'm'], ['Vent', o.wind, o.windMax, SEA_TH.wind, 'km/h'], ['Rafales', o.gust, o.gustMax, SEA_TH.gust, 'km/h']];
  let lvl = 0, disagree = false;
  const why = [];
  for (const [n, v, vmax, th, u] of crit) {
    const l = lvlOf(v, th);
    lvl = Math.max(lvl, l);
    if (l > 0) why.push(`${n} ${u === 'm' ? nf1(v) : r0(v)} ${u}`);
    if (lvlOf(vmax, th) > l) disagree = true;
  }
  if (o.wave >= 0.5 && o.period != null && o.period < 5 && lvl < 3) { lvl++; why.push(`mer courte (période ${r0(o.period)} s)`); }
  if (disagree && lvl < 3) { lvl++; why.push('modèles en désaccord'); }
  if (o.thunder && lvl < 2) { lvl = 2; why.push('risque d\'orage'); }
  if (o.thunder && !why.includes('risque d\'orage')) why.push('risque d\'orage');
  return { lvl, why };
}
const flagSvg = (lvl, size = 22) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="2" width="2" height="20" rx="1" fill="#94a3c4"/><path d="M6 3h13l-3 4.5 3 4.5H6z" fill="${FLAGS[lvl].c}"/></svg>`;

// Fenêtres de validité des avis BMS de la zone (secondes), pour forcer le drapeau rouge
function bmsWindows(zone) {
  const B = zone && S.bull?.data?.zones?.[zone.id]?.bms;
  if (!B) return [];
  return B.blocs.filter(b => b.title).map(b => ({
    b: b.begin ? Date.parse(b.begin) / 1000 : -Infinity,
    e: b.end ? Date.parse(b.end) / 1000 : (B.end_validity_time || Infinity),
  }));
}
function withBms(f, a, b, wins) {
  if (wins && wins.some(w => a < w.e && b > w.b)) { f.lvl = 3; f.why.push('avis officiel de vent fort (BMS)'); }
  return f;
}
function hourFlag(mh, wh, wins) {
  return withBms(seaFlag({
    wave: mh.wave?.med, waveMax: mh.wave?.max, period: mh.wper?.med ?? mh.sper?.med,
    wind: wh?.wind?.med, windMax: wh?.wind?.max, gust: wh?.gust?.med, gustMax: wh?.gust?.max, thunder: wh?.kind === 'thunder',
  }), mh.t, mh.t + 3600, wins);
}
function dayFlag(md, wd, wins, off) {
  const d0 = Date.parse(md.key + 'T08:00:00Z') / 1000 - (off || 0);
  return withBms(seaFlag({
    wave: md.waveDay?.med ?? md.wave?.med, waveMax: md.waveDay?.max ?? md.wave?.max, period: md.sper?.med,
    wind: wd?.wind?.med, windMax: wd?.wind?.max, gust: wd?.gust?.med, gustMax: wd?.gust?.max, thunder: wd?.kind === 'thunder',
  }), d0, d0 + 11 * 3600, wins);
}

function weekHTML(d, wins) {
  const m = d.marine, off = m.offset;
  const wdays = new Map(d.days.map(x => [x.key, x]));
  const nMod = m.models.length;
  const cells = m.days.map((x, i) => {
    if (!x.wave) return '';
    const wd = wdays.get(x.key);
    const fl = dayFlag(x, wd, wins, off);
    const F = FLAGS[fl.lvl];
    const n = x.wave.n, weak = i >= 3 || n < Math.min(2, nMod);
    return `<div class="wk${weak ? ' weak' : ''}" title="${F.t}${fl.why.length ? ' — ' + esc(fl.why.join(', ')) : ''}">
      <div class="wk-d">${dayName(x.key, i)}</div>
      <div class="wk-f">${flagSvg(fl.lvl, 26)}</div>
      <div class="wk-t" style="color:${F.c}">${F.t.replace('Sortie ', '').replace('fortement déconseillée', 'à éviter')}</div>
      <div class="wk-v">🌊 ${nf1(x.waveDay?.med ?? x.wave.med)} m</div>
      <div class="wk-v">💨 ${wd?.gust ? r0(wd.gust.med) : '–'} km/h</div>
      <div class="wk-r">${weak ? 'fiabilité réduite' : n + ' modèles'}</div>
    </div>`;
  }).join('');
  return `<h2>Avis pour la semaine</h2><div class="card"><div class="week">${cells}</div>
    <p class="small" style="margin:8px 0 0">Drapeau du jour : vagues de 8 h à 19 h, vent et rafales de la journée (rafales = valeur moyenne des sources). Les avis de grand frais officiels en cours sont pris en compte.</p>
    <p class="note" style="margin:6px 0 0">À partir du 4<sup>e</sup> jour, moins de modèles de vagues sont disponibles et le bulletin officiel s'arrête : prenez ces avis comme une tendance, et revérifiez la veille de sortir.</p></div>`;
}
function marineHTML(d, loc) {
  const m = d.marine, off = m.offset, c = m.hours[0];
  const zone = loc ? mfZone(loc.lat, loc.lon) : null;
  const wins = bmsWindows(zone);
  const wmap = new Map(d.hours.map(h => [h.t, h]));
  const f = hourFlag(c, wmap.get(c.t), wins);
  const F = FLAGS[f.lvl];
  let html = `<h2>🌊 Mer</h2>
  <div class="card sea-flag" style="border-left:6px solid ${F.c}">
    <div class="sf-head">${flagSvg(f.lvl, 34)}<div><div class="sf-title" style="color:${F.c}">${F.t}</div><div class="small">${F.d}</div></div></div>
    ${f.why.length ? `<div class="small" style="margin-top:8px">Facteurs : ${esc(f.why.join(' · '))}</div>` : ''}
    <div class="sf-strip">` + m.hours.slice(0, 24).map(h => {
      const fl = hourFlag(h, wmap.get(h.t), wins);
      return `<div title="${hh(h.t, off)} : ${FLAGS[fl.lvl].t}${fl.why.length ? ' — ' + esc(fl.why.join(', ')) : ''}"><i style="background:${FLAGS[fl.lvl].c}"></i><span>${localDate(h.t, off).getUTCHours() % 3 === 0 ? hh(h.t, off) : ''}</span></div>`;
    }).join('') + `</div>
    <p class="note" style="margin:8px 0 0">Indicatif, pour une petite embarcation de plaisance. Ne remplace pas le bulletin météo marine officiel.</p>
  </div>
  ${weekHTML(d, wins)}
  <a class="card official" href="${zone ? zone.url : 'https://meteofrance.com/meteo-marine'}" target="_blank" rel="noopener">
    <div class="of-ico">📻</div>
    <div><div class="of-t">Bulletin officiel Météo-France</div>
      <div class="small">${zone ? `Zone côte « ${esc(zone.name)} » : avis de grand frais / coup de vent (BMS) en cours et bulletin côte des 20 milles` : 'Bulletins côte, large et avis de vent fort (BMS)'}</div></div>
    <div class="of-go">↗</div>
  </a>${zone ? bulletinHTML(zone) : ''}
  <div class="card">
    <div class="hero-stats" style="margin-top:0">
      <div class="stat"><span>Vagues</span><b>${nf1(c.wave?.med)} m</b><span>${seaState(c.wave?.med)}</span></div>
      <div class="stat"><span>Houle</span><b>${c.swell ? nf1(c.swell.med) + ' m' : '–'}</b><span>${r0(c.sper?.med)} s · ${arrow(c.dir, 11)} ${dirName(c.dir)}</span></div>
      <div class="stat"><span>Eau</span><b>${ok(c.sst) ? nf1(c.sst) + ' °C' : '–'}</b><span>Météo-France</span></div>
    </div>
    <details class="srcdet" style="margin-top:12px"><summary>Détail des ${m.models.length} modèles de vagues</summary>
    <table class="src-table" style="margin-top:10px"><tr><th>Modèle</th><th class="num">Vagues</th><th class="num">Houle</th><th class="num">Période</th><th class="num">Dir.</th></tr>`;
  for (const md of m.models) {
    const p = c.per[md.id];
    html += `<tr><td><span class="dot" style="background:${md.color}"></span>${md.name}</td><td class="num">${p ? nf1(p.wave) + ' m' : '–'}</td>
      <td class="num">${p && ok(p.swell) ? nf1(p.swell) + ' m' : '–'}</td><td class="num">${p && ok(p.wper ?? p.sper) ? r0(p.wper ?? p.sper) + ' s' : '–'}</td>
      <td class="num">${p ? arrow(p.sdir ?? p.wdir) + ' ' + dirName(p.sdir ?? p.wdir) : '–'}</td></tr>`;
  }
  html += `<tr class="cons"><td>Moyenne</td><td class="num">${nf1(c.wave?.med)} m</td><td class="num">${c.swell ? nf1(c.swell.med) + ' m' : '–'}</td>
    <td class="num">${r0(c.wper?.med)} s</td><td class="num">${arrow(c.dir)} ${dirName(c.dir)}</td></tr></table>`;
  const h24 = m.hours.slice(0, 25);
  html += `<h3 class="sub">Hauteur des vagues sur 24 h (m)</h3>` + chart({
    n: h24.length, zero: true, h: 160,
    band: { lo: h24.map(h => h.wave?.min), hi: h24.map(h => h.wave?.max), color: 'rgba(74,168,255,.18)' },
    series: [
      ...m.models.map(md => ({ vals: h24.map(h => h.per[md.id]?.wave), color: md.color, width: 1.4, opacity: 0.75 })),
      { vals: h24.map(h => h.swell?.med), color: '#22d3ee', width: 2, dash: '5 4' },
      { vals: h24.map(h => h.wave?.med), color: '#ffffff', width: 3 },
    ],
    labels: h24.map((h, i) => i % 3 === 0 ? hh(h.t, off) : ''),
  }) + `<div class="legend"><span><span class="dot" style="background:#fff"></span>Vagues (médiane)</span><span><span class="dot" style="background:#22d3ee"></span>Houle</span>` +
    m.models.map(md => `<span><span class="dot" style="background:${md.color}"></span>${md.name}</span>`).join('') + `</div></details></div>`;
  return html;
}

// ---------- Graphique SVG ----------
function chart({ n, series, band, labels, h = 170, unit = '', zero = false }) {
  const W = 700, pad = { l: 34, r: 8, t: 10, b: 22 };
  const all = [];
  series.forEach(s => s.vals.forEach(v => ok(v) && all.push(v)));
  if (band) band.lo.concat(band.hi).forEach(v => ok(v) && all.push(v));
  if (!all.length) return '';
  let lo = Math.min(...all), hi = Math.max(...all);
  if (zero) lo = Math.min(0, lo);
  const span = Math.max(hi - lo, 2);
  lo -= span * 0.1; hi += span * 0.1;
  if (zero && lo < 0 && Math.min(...all) >= 0) lo = 0;
  const x = i => pad.l + i * (W - pad.l - pad.r) / Math.max(1, n - 1);
  const y = v => pad.t + (hi - v) * (h - pad.t - pad.b) / (hi - lo);
  const path = vals => {
    let d = '', pen = false;
    vals.forEach((v, i) => { if (ok(v)) { d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); pen = true; } else pen = false; });
    return d;
  };
  let g = '';
  const step = (hi - lo) / 4;
  for (let i = 0; i <= 4; i++) {
    const v = lo + step * i;
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="#2c3b5e" stroke-width="1"/>` +
      `<text x="${pad.l - 5}" y="${y(v) + 3}" text-anchor="end">${hi - lo < 6 ? nf1(Math.round(v * 10) / 10) : Math.round(v)}${unit}</text>`;
  }
  labels.forEach((t, i) => { if (t) g += `<text x="${x(i)}" y="${h - 6}" text-anchor="middle">${t}</text>`; });
  if (band) {
    const top = [], bot = [];
    band.hi.forEach((v, i) => { if (ok(v) && ok(band.lo[i])) { top.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); bot.unshift(`${x(i).toFixed(1)},${y(band.lo[i]).toFixed(1)}`); } });
    if (top.length) g += `<polygon points="${top.concat(bot).join(' ')}" fill="${band.color}" />`;
  }
  for (const s of series) g += `<path d="${path(s.vals)}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linejoin="round" stroke-linecap="round" opacity="${s.opacity ?? 1}"/>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none">${g}</svg>`;
}

// ---------- Rendu : en-tête ----------
function renderChips() {
  const chips = [{ id: 'gps', name: '📍 Ma position' }, ...S.cities.map(c => ({ id: c.id, name: c.name }))];
  if (S.tmp) chips.push({ id: 'tmp', name: '🗺️ ' + S.tmp.name });
  $('#loc-chips').innerHTML = chips.map(c => `<button class="chip ${S.sel === c.id ? 'active' : ''}" data-id="${esc(c.id)}">${esc(c.name)}</button>`).join('') +
    (S.tmp ? `<button class="chip add" data-save="1" title="Ajouter ${esc(S.tmp.name)} à mes villes">＋ Ajouter</button>` : '');
  const l = curLoc();
  $('#loc-title').textContent = l ? (S.sel === 'gps' ? (l.name || 'Ma position') : l.name) : 'Météo croisée';
}
function setStatus(txt, err = false) { const s = $('#status'); s.textContent = txt; s.classList.toggle('err', err); }
function statusFor(d) {
  if (!d) return;
  const t = new Date(d.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const n = d.ids.length;
  setStatus(`Mis à jour à ${t} · ${n} source${n > 1 ? 's' : ''} croisées` + (d.errors.length ? ` · indisponible : ${d.errors.join(', ')}` : ''), false);
}

// ---------- Rendu : Prévisions ----------
const srcName = id => SOURCES.find(s => s.id === id);

function renderPrev(d) {
  const el = $('#tab-prev');
  if (!d) { el.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; return; }
  const off = d.offset, c = d.hours[0];
  const tr = c.temp ? `${nf1(c.temp.min)} à ${nf1(c.temp.max)} °C selon ${c.temp.n} sources` : '';
  let html = `
  <div class="card hero">
    ${icon(c.kind, c.day)}
    <div><div class="temp">${r0(c.temp?.med)}<sup>°C</sup></div></div>
    <div><div>${KIND_LABEL[c.kind] || ''}</div><div class="desc small">${tr}</div>
      <span class="badge" style="margin-top:6px"><i class="${confClass(c.conf)}"></i>${confLabel(c.conf)} · ${c.conf}%</span></div>
    <div class="hero-stats">
      <div class="stat"><span>Ressenti</span><b>${c.app ? r0(c.app.med) + '°' : '–'}</b></div>
      <div class="stat"><span>Pluie</span><b>${c.rainProb == null ? '–' : Math.round(c.rainProb * 100) + '%'}</b><span>${c.pl ? `${c.rainN}/${c.pl} sources` : ''}</span></div>
      <div class="stat"><span>Vent</span><b>${r0(c.wind?.med)} <small>km/h</small></b><span>${arrow(c.dir, 11)} ${dirName(c.dir)} · raf. ${r0(c.gust?.med)}</span></div>
    </div>
  </div>`;

  const h24 = d.hours.slice(0, 25);
  const lbl = h24.map((h, i) => i % 3 === 0 ? hh(h.t, off) : '');

  // Température 24 h
  html += `<h2>Prochaines 24 heures</h2><div class="card"><div class="hours">` + h24.map((h, i) => `
    <div class="hour"><div class="h">${i === 0 ? 'Maint.' : hh(h.t, off)}</div>${icon(h.kind, h.day)}
      <div class="t">${r0(h.temp?.med)}°</div><div class="p">${h.rainProb ? Math.round(h.rainProb * 100) + '%' : ''}</div>
      <div class="w">${arrow(h.dir, 10)} ${r0(h.wind?.med)}</div></div>`).join('') + `</div>`;
  html += chart({ n: h24.length, unit: '°', series: [{ vals: h24.map(h => h.temp?.med), color: '#ffc857', width: 2.5 }], labels: lbl });
  html += `<div class="legend"><span><span class="dot" style="background:#ffc857"></span>Température moyenne des sources</span></div></div>`;

  // Pluie 24 h
  const rmax = Math.max(1, ...h24.map(h => h.precip?.med || 0));
  const totRain = h24.slice(1).reduce((t, h) => t + (h.precip?.med || 0), 0);
  const rainyH = h24.filter(h => (h.rainProb || 0) >= 0.5).length;
  html += `<h2>Pluie</h2><div class="card">
    <div class="sum-line"><b>${totRain < 0.1 ? 'Pas de pluie attendue' : nf1(totRain) + ' mm'}</b> <span class="small">sur les 24 prochaines heures${rainyH ? ` · pluie probable pendant ${rainyH} h` : ''}</span></div>
    <div class="rbars">` + h24.map((h, i) => {
      const v = h.precip?.med || 0, pr = h.rainProb || 0;
      return `<div class="rbar" title="${hh(h.t, off)} : ${nf1(v)} mm, ${Math.round(pr * 100)} % des sources"><i style="height:${v > 0 ? Math.max(6, v / rmax * 100) : 0}%;background:${rainColor(v)};opacity:${0.45 + pr * 0.55}"></i><span>${i % 3 === 0 ? hh(h.t, off) : ''}</span></div>`;
    }).join('') + `</div>
    <p class="small" style="margin:6px 0 0">Hauteur = quantité moyenne (mm/h) · couleur plus franche = plus de sources d'accord. Pour l'heure qui vient, voyez l'onglet <b>Pluie 1 h</b>.</p></div>`;

  // Vent
  const bf = beaufort(c.wind?.med ?? 0);
  html += `<h2>Vent</h2><div class="card"><div class="wind-hero"><div>${compass(c.dir, c.wind?.med, c.gust?.med)}</div><div>
    <div class="big">${r0(c.wind?.med)} <small>km/h</small></div>
    <div style="margin:6px 0">Rafales <b>${r0(c.gust?.med)} km/h</b></div>
    <div>Vient du <b>${dirName(c.dir)}</b> <span class="small">${deg(c.dir)}</span></div>
    <div style="margin-top:8px"><span class="beaufort" style="background:${windColor(c.wind?.med)}">Force ${bf.n} · ${bf.label}</span></div></div></div>`;
  html += chart({ n: h24.length, zero: true, h: 150,
    series: [{ vals: h24.map(h => h.gust?.med), color: '#ffc857', width: 2, dash: '5 4' }, { vals: h24.map(h => h.wind?.med), color: '#ffffff', width: 3 }],
    labels: lbl }) + `<div class="legend"><span><span class="dot" style="background:#fff"></span>Vent moyen</span><span><span class="dot" style="background:#ffc857"></span>Rafales</span></div>`;
  html += `<div class="wind-strip" style="margin-top:12px">` + h24.map((h, i) => `<div class="wind-h"><div class="small">${i === 0 ? 'Maint.' : hh(h.t, off)}</div>
    <div style="color:${windColor(h.wind?.med)}">${arrow(h.dir, 24)}</div><b>${r0(h.wind?.med)}</b><span class="small">${r0(h.gust?.med)}</span></div>`).join('') +
    `</div><p class="small" style="margin:6px 0 0">Flèche = sens vers lequel souffle le vent · chiffre du bas = rafales (km/h)</p></div>`;

  // 7 jours
  const allT = d.days.flatMap(x => [x.tmin?.med, x.tmax?.med]).filter(ok);
  const gmin = Math.min(...allT), gmax = Math.max(...allT), gs = Math.max(1, gmax - gmin);
  html += `<h2>7 jours</h2><div class="card">` + d.days.map((x, i) => {
    const lo = x.tmin?.med, hi = x.tmax?.med;
    const bar = ok(lo) && ok(hi) ? `<i style="left:${(lo - gmin) / gs * 100}%;right:${100 - (hi - gmin) / gs * 100}%"></i>` : '';
    const rows = d.ids.map(id => {
      const p = x.per[id], s = srcName(id);
      return `<tr><td><span class="dot" style="background:${s.color}"></span>${s.name}</td><td>${p ? icon(p.kind, true, 'mini-ico') : ''}</td>
        <td class="num">${p ? `${r0(p.tmin)}° / ${r0(p.tmax)}°` : '–'}</td><td class="num">${p && ok(p.precip) ? nf1(p.precip) + ' mm' : '–'}</td>
        <td class="num">${p ? r0(p.gust) : '–'}</td></tr>`;
    }).join('');
    return `<details class="day"><summary>
      <span class="dn">${dayName(x.key, i)}</span>${icon(x.kind, true, 'mini-ico" style="width:32px;height:32px')}
      <span class="dp">${x.rainProb ? Math.round(x.rainProb * 100) + '%<br>' + nf1(x.precip?.med) + ' mm' : ''}</span>
      <span class="range"><span>${r0(lo)}°</span><span class="bar">${bar}</span><span>${r0(hi)}°</span></span>
      <span class="dw" title="Vent moyen / rafales, km/h">${arrow(x.dir, 11)} ${r0(x.wind?.med)}<br><b style="color:${windColor(x.gust?.med)}">${r0(x.gust?.med)}</b></span>
      <i class="dot ${confClass(x.conf)}" title="${confLabel(x.conf)}"></i></summary>
      <div class="det"><table class="src-table"><tr><th>Source</th><th></th><th class="num">Min / max</th><th class="num">Pluie</th><th class="num">Rafales</th></tr>${rows}</table>
      <p class="small" style="margin:8px 0 0">${confLabel(x.conf)} (${x.conf}%) · pluie ≥ 1 mm pour ${x.rainN}/${x.pl} sources</p></div></details>`;
  }).join('') + `<p class="small" style="margin:8px 0 0">Touchez un jour pour voir le détail par source. Colonne de droite : vent moyen et rafales (km/h).</p></div>`;

  // Détail des sources, replié
  html += `<details class="card srcdet"><summary>Détail des ${d.ids.length} sources maintenant (${hh(c.t, off)})</summary><table class="src-table" style="margin-top:10px">
    <tr><th>Source</th><th></th><th class="num">Temp.</th><th class="num">Pluie</th><th class="num">Vent / raf.</th></tr>`;
  for (const s of SOURCES) {
    const h = c.per[s.id];
    if (!d.ids.includes(s.id)) { html += `<tr class="off"><td><span class="dot" style="background:${s.color}"></span>${s.name}</td><td colspan="4" class="small">indisponible ici</td></tr>`; continue; }
    html += `<tr><td><span class="dot" style="background:${s.color}"></span>${s.name}</td><td>${h ? icon(h.kind, h.day, 'mini-ico') : ''}</td>
      <td class="num">${h ? nf1(h.temp) + '°' : '–'}</td><td class="num">${h && ok(h.precip) ? nf1(h.precip) + ' mm' : '–'}</td>
      <td class="num">${h ? `${r0(h.wind)} / ${r0(h.gust)} ${arrow(h.dir)}` : '–'}</td></tr>`;
  }
  html += `<tr class="cons"><td>Moyenne</td><td>${icon(c.kind, c.day, 'mini-ico')}</td><td class="num">${nf1(c.temp?.med)}°</td>
    <td class="num">${nf1(c.precip?.med)} mm</td><td class="num">${r0(c.wind?.med)} / ${r0(c.gust?.med)} ${arrow(c.dir)}</td></tr></table>`;
  html += `<h3 class="sub">Température sur 24 h, toutes sources</h3>` + chart({
    n: h24.length, unit: '°', band: { lo: h24.map(h => h.temp?.min), hi: h24.map(h => h.temp?.max), color: 'rgba(90,162,255,.22)' },
    series: [...d.ids.map(id => ({ vals: h24.map(h => h.per[id]?.temp), color: srcName(id).color, width: 1.3, opacity: 0.8 })), { vals: h24.map(h => h.temp?.med), color: '#ffc857', width: 2.5 }],
    labels: lbl });
  html += `<h3 class="sub">Vent sur 24 h, toutes sources</h3>` + chart({
    n: h24.length, zero: true, series: [...d.ids.map(id => ({ vals: h24.map(h => h.per[id]?.wind), color: srcName(id).color, width: 1.3, opacity: 0.8 })), { vals: h24.map(h => h.wind?.med), color: '#ffffff', width: 2.5 }],
    labels: lbl }) + `<div class="legend">` + d.ids.map(id => `<span><span class="dot" style="background:${srcName(id).color}"></span>${srcName(id).name}</span>`).join('') + `</div>
    <p class="note" style="margin:10px 0 0">Les valeurs affichées partout ailleurs sont la valeur médiane des sources (la « moyenne » qui écarte les extrêmes). La fiabilité mesure l'accord entre elles (écart de température, de vent et désaccord sur la pluie).</p></details>`;

  html += `<p class="note">Sources : Météo-France (AROME, ARPEGE), ECMWF, DWD ICON, NOAA GFS et UK Met Office via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>, et <a href="https://api.met.no" target="_blank" rel="noopener">MET Norway</a>. AROME (haute résolution, France) ne prévoit qu'à 2 jours. Les pourcentages de pluie indiquent la part des modèles qui prévoient de la pluie.</p>
    <p class="note app-ver">Météo croisée · version ${APP_VERSION}</p>`;
  el.innerHTML = html;
}

// ---------- Rendu : Mer ----------
S.coast = {};
/* Ville côtière la plus proche : on avance du point de mer des modèles vers le lieu choisi
   et on garde la première commune rencontrée (geo.api.gouv.fr, France uniquement). */
async function coastTown(l, at, km) {
  const n = Math.min(14, Math.ceil(km / 1.5));
  const pts = [...Array(n + 1)].map((_, i) => { const f = (i + 1) / (n + 1); return [at.lat + (l.lat - at.lat) * f, at.lon + (l.lon - at.lon) * f]; });
  const res = await Promise.all(pts.map(([la, lo]) => getJSON(`https://geo.api.gouv.fr/communes?lat=${la.toFixed(4)}&lon=${lo.toFixed(4)}&fields=nom&format=json`).catch(() => [])));
  const hit = res.find(r => r.length);
  return hit ? hit[0].nom : null;
}
function renderMer(d) {
  const el = $('#tab-mer');
  if (!d) { el.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; return; }
  if (!d.marine) {
    el.innerHTML = `<div class="card empty">🏞️ Pas de mer ici : ce lieu est à l'intérieur des terres.<br><br>Choisissez une ville du bord de mer en haut, ou ajoutez-en une dans l'onglet <b>Villes</b>.</div>`;
    return;
  }
  const l = curLoc(), at = d.marine.at;
  let far = '';
  if (l && at) {
    const R = Math.PI / 180, km = 6371 * Math.acos(Math.min(1, Math.sin(l.lat * R) * Math.sin(at.lat * R) + Math.cos(l.lat * R) * Math.cos(at.lat * R) * Math.cos((l.lon - at.lon) * R)));
    if (km > 8) {
      const ck = at.lat.toFixed(3) + ',' + at.lon.toFixed(3) + '>' + keyOf(l);
      const town = S.coast[ck];
      if (town === undefined) coastTown(l, at, km).then(t => { S.coast[ck] = t; if (S.tab === 'mer' && keyOf(curLoc()) === keyOf(l)) renderMer(d); });
      const same = town && l.name && town.toLowerCase() === l.name.toLowerCase();
      if (!same && !(town === null && km < 20)) far = `<div class="card coast">📍 ${town ? `Lieu choisi pour la mer : <b>${esc(town)}</b>, la côte la plus proche de ${esc(l.name || 'votre position')}` : town === null ? 'Données marines du point de mer le plus proche des modèles' : 'Recherche de la ville côtière la plus proche…'} <span class="small">(point de calcul à ${Math.round(km)} km)</span></div>`;
    }
  }
  el.innerHTML = far + marineHTML(d, curLoc()) + `<p class="note">Vagues : Météo-France, ECMWF, NOAA et DWD ; température de l'eau : Météo-France, via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo Marine</a>. Bulletin côtier et avis de grand frais : <a href="https://meteofrance.com" target="_blank" rel="noopener">Météo-France</a>.</p>`;
}

// ---------- Rendu : Pluie dans l'heure ----------
function renderPluie(nw, d) {
  const el = $('#tab-pluie');
  if (!$('#pluie-data', el)) {
    el.innerHTML = `<div id="pluie-data"><div class="skeleton"></div></div>
      <h2>Pluie prévue dans l'heure</h2>
      <div class="card"><div id="radar"></div>
        <div class="radar-ctl"><button class="btn sec" id="radar-play">⏸</button><input type="range" id="radar-slider" min="0" max="0" value="0"><span id="radar-time" class="small">–</span></div>
        <div class="scale rscale"></div>
        <div class="small rscale-l"><span>0,1</span><span>0,5</span><span>2</span><span>5</span><span>10 mm/h</span></div>
        <p class="note">Carte calculée, pas une image radar : pluie prévue tous les quarts d'heure sur 121 points dans un rayon de 30 km, avec un déplacement estimé entre deux quarts d'heure pour une animation continue (cadre en pointillés), par le modèle le plus précis disponible ici (AROME haute résolution en France, ICON-D2 en Europe centrale). Données <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>.<br><b>Touchez la carte</b> pour afficher la météo de la commune touchée.</p>
      </div>`;
    initRainMap();
  }
  const box = $('#pluie-data', el);
  if (!nw) { box.innerHTML = '<div class="skeleton"></div>'; return; }
  const off = nw.offset, T = nw.times, n = T.length;
  const TH = 0.03; // mm par 15 min ≈ 0,1 mm/h
  const cons = T.map((_, i) => {
    const v = nw.rows.map(r => r.vals[i]).filter(ok);
    return { st: stats(v), wet: v.filter(x => x >= TH).length, n: v.length };
  });
  // Résumé
  const hour = cons.slice(0, 5);
  const firstMaj = hour.findIndex(c => c.n && c.wet / c.n >= 0.5);
  const firstAny = hour.findIndex(c => c.wet > 0);
  let sum, sub = '';
  if (firstMaj >= 0) {
    const mmh = (cons[firstMaj].st?.med || 0) * 4;
    const end = cons.findIndex((c, i) => i > firstMaj && c.wet / c.n < 0.5);
    sum = firstMaj === 0 ? `🌧️ Pluie ${rainLabel(mmh)} en cours ou imminente` : `🌧️ Pluie ${rainLabel(mmh)} probable vers ${hm(T[firstMaj], off)}`;
    sub = end > 0 ? `Accalmie attendue vers ${hm(T[end], off)}` : 'Pas d\'accalmie prévue dans les 2 h';
  } else if (firstAny >= 0) {
    sum = '🌦️ Risque faible de quelques gouttes';
    sub = `${hour[firstAny].wet} modèle(s) sur ${hour[firstAny].n} prévoient un peu de pluie vers ${hm(T[firstAny], off)}`;
  } else {
    sum = '☀️ Pas de pluie prévue dans l\'heure';
    const later = cons.findIndex(c => c.n && c.wet / c.n >= 0.5);
    sub = later >= 0 ? `Mais pluie probable vers ${hm(T[later], off)}` : `Aucun des ${nw.rows.length} modèles ne prévoit de pluie d'ici 2 h`;
  }
  const h0 = d?.hours?.[0];
  if (h0?.pl) sub += ` · Sur l'heure : ${h0.rainN}/${h0.pl} sources (dont MET Norway) annoncent de la pluie`;

  const cols = `grid-template-columns: 96px repeat(${n}, 1fr)`;
  let grid = `<div class="rain-grid" style="${cols}"><div></div>` + T.map((t, i) => `<div class="tm">${i === 0 ? 'Maint.' : hm(t, off)}</div>`).join('');
  grid += `<div class="lbl"><b>Moyenne</b></div>` + cons.map(c => {
    const mmh = (c.st?.med || 0) * 4;
    const hpct = Math.min(100, mmh / 6 * 100);
    return `<div class="cons-cell" title="${nf1(mmh)} mm/h"><i style="height:${mmh >= 0.1 ? Math.max(12, hpct) : 0}%;background:${rainColor(Math.max(mmh, 0.11))}"></i><span>${c.n ? c.wet + '/' + c.n : ''}</span></div>`;
  }).join('');
  for (const r of nw.rows) {
    grid += `<div class="lbl" title="${r.native ? 'données natives au quart d\'heure' : 'interpolé depuis l\'horaire'}"><span class="dot" style="background:${r.color}"></span>${r.name}${r.native ? ' ★' : ''}</div>` +
      r.vals.map(v => `<div class="cell" title="${ok(v) ? nf1(v * 4) + ' mm/h' : 'n/d'}" style="background:${ok(v) && v * 4 >= 0.1 ? rainColor(v * 4) : ok(v) ? 'var(--card2)' : 'repeating-linear-gradient(45deg,#1a2540 0 4px,#22304f 4px 8px)'}"></div>`).join('');
  }
  grid += '</div>';
  box.innerHTML = `<div class="card"><p class="rain-sum">${sum}</p><p class="small" style="margin:0 0 14px">${esc(sub)}</p>${grid}
    <p class="note" style="margin:12px 0 0">Chaque case = 15 min. La ligne Moyenne indique combien de modèles prévoient de la pluie. ★ = modèle haute résolution natif au quart d'heure (France / Europe centrale), les autres sont interpolés.</p></div>`;
  updateRainMap();
}

// Carte de pluie prévue (Leaflet + grille de points Open-Meteo au quart d'heure)
const RM = { map: null, marker: null, box: null, overlay: null, frames: [], fine: [], vec: [], p: 0, hold: 0, last: 0, drawn: -1, playing: true, key: null, force: false };
const RM_N = 11, RM_STEP = 6;   // 11 × 11 points espacés de 6 km (rayon 30 km) : chaque point compte comme un appel Open-Meteo
const RM_TTL = 10 * 60 * 1000;
const RM_K = 4;                 // sur-échantillonnage de la grille pour le calcul du déplacement
const RM_R = 140;               // résolution de l'image affichée
const RM_SPEED = 1.6;           // secondes par quart d'heure dans l'animation
S.rainmap = {};
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((res, rej) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    s.onload = res; s.onerror = () => rej(new Error('Leaflet'));
    document.head.appendChild(s);
  });
}
async function initRainMap() {
  try {
    await loadLeaflet();
    const l = curLoc() || { lat: 46.6, lon: 2.4 };
    RM.map = L.map('radar', { zoomControl: true, attributionControl: true }).setView([l.lat, l.lon], 9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 13, className: 'basemap', attribution: '© OpenStreetMap' }).addTo(RM.map);
    RM.marker = L.circleMarker([l.lat, l.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#5aa2ff', fillOpacity: 1, pane: 'markerPane' }).addTo(RM.map);
    RM.map.on('click', e => pickOnMap(e.latlng.lat, e.latlng.lng));
    $('#radar-play').onclick = () => { RM.playing = !RM.playing; $('#radar-play').textContent = RM.playing ? '⏸' : '▶'; };
    $('#radar-slider').oninput = e => { RM.playing = false; $('#radar-play').textContent = '▶'; RM.p = +e.target.value; drawRain(); };
    requestAnimationFrame(rainLoop);
    updateRainMap();
  } catch (e) {
    const r = $('#radar'); if (r) r.innerHTML = '<p class="empty">Carte indisponible (hors ligne ?)</p>';
  }
}
// Toucher la carte : bascule sur la commune la plus proche du point touché
async function pickOnMap(lat, lon) {
  const pop = L.popup({ closeButton: false, autoPan: false }).setLatLng([lat, lon]).setContent('Recherche du lieu…').openOn(RM.map);
  let place = null;
  try {
    const c = await getJSON(`https://geo.api.gouv.fr/communes?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&fields=nom,centre&format=json`);
    if (c.length) {
      const [clon, clat] = c[0].centre?.coordinates || [lon, lat];
      place = { name: c[0].nom, lat: clat, lon: clon };
    }
  } catch { /* hors ligne */ }
  if (!place) {
    try {
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&localityLanguage=fr`);
      const nm = j.city || j.locality;
      if (nm) place = { name: nm, lat, lon };
    } catch { /* hors ligne */ }
  }
  if (!place) { pop.setContent('Aucune commune ici (en mer ?)'); setTimeout(() => RM.map.closePopup(pop), 1800); return; }
  RM.map.closePopup(pop);
  const near = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180)) < 0.03;
  const fav = S.cities.find(c => c.name.toLowerCase() === place.name.toLowerCase() || near(c, place));
  if (fav) S.sel = fav.id;
  else { S.tmp = { id: 'tmp', ...place }; localStorage.setItem('tmp', JSON.stringify(S.tmp)); S.sel = 'tmp'; }
  localStorage.setItem('sel', S.sel);
  restoreLast();
  refresh();
}
function rainGrid(l) {
  const pts = [], h = (RM_N - 1) / 2, dLat = RM_STEP / 111, dLon = RM_STEP / (111 * Math.cos(l.lat * Math.PI / 180));
  for (let i = 0; i < RM_N; i++) for (let j = 0; j < RM_N; j++) pts.push([l.lat + (h - i) * dLat, l.lon + (j - h) * dLon]);
  return { pts, dLat, dLon, h };
}
async function loadRainMap(l, force) {
  const k = keyOf(l), c = S.rainmap[k];
  if (!force && c && Date.now() - c.ts < RM_TTL) return c;
  const g = rainGrid(l);
  const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${g.pts.map(p => p[0].toFixed(3)).join(',')}&longitude=${g.pts.map(p => p[1].toFixed(3)).join(',')}` +
    `&minutely_15=precipitation&forecast_minutely_15=7&timeformat=unixtime&timezone=auto`);
  const arr = Array.isArray(j) ? j : [j];
  const T = arr[0].minutely_15.time, now = Date.now() / 1000;
  const first = Math.max(0, T.findIndex(t => t + 900 > now));
  const idx = [0, 1, 2, 3, 4].map(n => first + n).filter(i => i < T.length);
  const res = { ts: Date.now(), g, off: arr[0].utc_offset_seconds, frames: idx.map(i => ({ t: T[i], v: arr.map(p => p.minutely_15.precipitation[i]) })) };
  S.rainmap[k] = res;
  return res;
}
/* Animation fluide : la grille est sur-échantillonnée, puis on estime pour chaque quart d'heure
   le déplacement d'ensemble de la pluie (corrélation entre deux échéances). Une position
   intermédiaire mélange l'échéance A avancée de t·v et l'échéance B reculée de (1−t)·v. */
function upsample(v) {
  const N = RM_N, F = (N - 1) * RM_K + 1, out = new Float32Array(F * F);
  for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
    const gx = x / RM_K, gy = y / RM_K, x0 = Math.min(N - 2, Math.floor(gx)), y0 = Math.min(N - 2, Math.floor(gy)), fx = gx - x0, fy = gy - y0;
    const a = v[y0 * N + x0], b = v[y0 * N + x0 + 1], c = v[(y0 + 1) * N + x0], d = v[(y0 + 1) * N + x0 + 1];
    out[y * F + x] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
  return out;
}
// Lissage léger (deux passes de flou en boîte, rayon 2 cellules fines ≈ 2,5 km)
function smoothF(G) {
  const F = (RM_N - 1) * RM_K + 1, r = 2, tmp = new Float32Array(G.length);
  let src = G, dst = tmp;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
      let sum = 0, n = 0;
      for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < F) { sum += src[y * F + xx]; n++; } }
      dst[y * F + x] = sum / n;
    }
    for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
      let sum = 0, n = 0;
      for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < F) { sum += dst[yy * F + x]; n++; } }
      src[y * F + x] = sum / n;
    }
  }
  return G;
}
function motion(A, B) {
  const F = (RM_N - 1) * RM_K + 1, M = 7;
  let tot = 0; for (let i = 0; i < A.length; i++) tot += A[i] + B[i];
  if (tot < 0.5) return [0, 0];
  let best = [0, 0], bestC = Infinity;
  for (let dy = -M; dy <= M; dy++) for (let dx = -M; dx <= M; dx++) {
    let c = 0, n = 0;
    for (let y = Math.max(0, -dy); y < Math.min(F, F - dy); y += 2) for (let x = Math.max(0, -dx); x < Math.min(F, F - dx); x += 2) {
      const a = A[y * F + x], b = B[(y + dy) * F + x + dx];
      if (a > 0.05 || b > 0.05) { const e = a - b; c += e * e; n++; }
    }
    if (!n) continue;
    c = c / n * (1 + 0.004 * (dx * dx + dy * dy)); // légère préférence pour l'immobilité
    if (c < bestC) { bestC = c; best = [dx, dy]; }
  }
  return best;
}
function sampleF(G, x, y) {
  const F = (RM_N - 1) * RM_K + 1;
  if (x < 0 || y < 0 || x > F - 1 || y > F - 1) return 0;
  const x0 = Math.min(F - 2, Math.floor(x)), y0 = Math.min(F - 2, Math.floor(y)), fx = x - x0, fy = y - y0;
  return (G[y0 * F + x0] * (1 - fx) + G[y0 * F + x0 + 1] * fx) * (1 - fy) + (G[(y0 + 1) * F + x0] * (1 - fx) + G[(y0 + 1) * F + x0 + 1] * fx) * fy;
}
// Couleurs continues (mm/h) : du bleu clair au magenta, opacité franche dès 0,2 mm/h
const RAIN_STOPS = [[0.1, [156, 201, 255]], [0.5, [74, 168, 255]], [2, [37, 99, 235]], [5, [124, 58, 237]], [10, [217, 70, 239]], [30, [255, 120, 200]]];
function rainRGBA(v) {
  if (v < 0.06) return null;
  let c = RAIN_STOPS[0][1];
  for (let i = 1; i < RAIN_STOPS.length; i++) {
    const [v1, c1] = RAIN_STOPS[i - 1], [v2, c2] = RAIN_STOPS[i];
    if (v <= v1) break;
    const t = Math.min(1, Math.log(v / v1) / Math.log(v2 / v1));
    c = c1.map((x, k) => x + (c2[k] - x) * t);
    if (v <= v2) break;
  }
  const a = v < 0.2 ? (v - 0.06) / 0.14 * 0.8 : Math.min(0.95, 0.8 + v / 50);
  return [c[0], c[1], c[2], a * 255];
}
const RM_CV = document.createElement('canvas');
RM_CV.width = RM_CV.height = RM_R;
function drawRain() {
  if (!RM.overlay || !RM.fine.length) return;
  const n = RM.fine.length, p = Math.max(0, Math.min(n - 1, RM.p));
  const i = Math.min(n - 2, Math.floor(p)), t = n > 1 ? p - i : 0;
  const A = RM.fine[Math.max(0, i)], B = RM.fine[Math.min(n - 1, i + 1)], [vx, vy] = RM.vec[i] || [0, 0];
  const F = (RM_N - 1) * RM_K + 1, ctx = RM_CV.getContext('2d'), img = ctx.createImageData(RM_R, RM_R), D = img.data;
  for (let py = 0; py < RM_R; py++) for (let px = 0; px < RM_R; px++) {
    const fx = px / (RM_R - 1) * (F - 1), fy = py / (RM_R - 1) * (F - 1);
    const edge = Math.min(1, Math.min(px, py, RM_R - 1 - px, RM_R - 1 - py) / (RM_R * 0.05)); // fondu au bord du cadre
    const v = edge * ((1 - t) * sampleF(A, fx - t * vx, fy - t * vy) + t * sampleF(B, fx + (1 - t) * vx, fy + (1 - t) * vy));
    const c = rainRGBA(v);
    if (!c) continue;
    const o = (py * RM_R + px) * 4;
    D[o] = c[0]; D[o + 1] = c[1]; D[o + 2] = c[2]; D[o + 3] = c[3];
  }
  ctx.putImageData(img, 0, 0);
  RM.overlay.setUrl(RM_CV.toDataURL());
  $('#radar-slider').value = p;
  const f0 = RM.frames[0], ft = RM.frames[i].t + t * 900;
  const mins = Math.round((ft - f0.t) / 300) * 5;
  const wet = (RM.frames[Math.round(p)]?.wet ?? 0) > 0;
  $('#radar-time').textContent = (mins === 0 ? 'Maintenant' : `${hm(Math.round(ft / 300) * 300, f0.off)} (+${mins} min)`) + (wet ? '' : ' · pas de pluie');
}
function rainLoop(ts) {
  requestAnimationFrame(rainLoop);
  if (!RM.playing || RM.frames.length < 2 || S.tab !== 'pluie' || document.hidden) { RM.last = ts; return; }
  const dt = Math.min(0.1, (ts - (RM.last || ts)) / 1000);
  RM.last = ts;
  if (RM.hold > 0) { RM.hold -= dt; if (RM.hold <= 0) RM.p = 0; else return; }
  RM.p += dt / RM_SPEED;
  if (RM.p >= RM.frames.length - 1) { RM.p = RM.frames.length - 1; RM.hold = 1.4; }
  if (ts - RM.drawn > 33) { RM.drawn = ts; drawRain(); }
}
async function updateRainMap() {
  const l = curLoc();
  if (!RM.map || !l) return;
  RM.map.invalidateSize();
  RM.marker.setLatLng([l.lat, l.lon]);
  const k = keyOf(l), force = RM.force; RM.force = false;
  if (RM.key !== k) RM.map.setView([l.lat, l.lon], 9);
  try {
    const r = await loadRainMap(l, force);
    if (keyOf(curLoc()) !== k) return;
    const { g } = r, hb = g.h + 0.5;
    const bounds = [[l.lat - hb * g.dLat, l.lon - hb * g.dLon], [l.lat + hb * g.dLat, l.lon + hb * g.dLon]];
    if (RM.box) RM.map.removeLayer(RM.box);
    RM.box = L.rectangle(bounds, { color: '#94a3c4', weight: 1, dashArray: '4 4', fill: false, interactive: false }).addTo(RM.map);
    RM.frames = r.frames.map(f => ({ t: f.t, off: r.off, wet: f.v.filter(v => (v ?? 0) * 4 >= 0.1).length }));
    RM.fine = r.frames.map(f => smoothF(upsample(f.v.map(v => (v ?? 0) * 4))));
    RM.vec = RM.fine.slice(1).map((B, i) => motion(RM.fine[i], B));
    if (RM.overlay) RM.map.removeLayer(RM.overlay);
    RM.overlay = L.imageOverlay(RM_CV.toDataURL(), bounds, { opacity: 1, className: 'rainimg', interactive: false }).addTo(RM.map);
    RM.key = k;
    const sl = $('#radar-slider'); sl.max = RM.frames.length - 1; sl.step = 0.01;
    RM.p = Math.min(RM.p, RM.frames.length - 1);
    drawRain();
  } catch (e) {
    $('#radar-time').textContent = /429/.test(e.message) ? 'trop de demandes, réessayez dans 1 min' : 'carte indisponible';
  }
}
// ---------- Rendu : Vent ----------
function compass(dir, speed, gust) {
  const ticks = [...Array(36)].map((_, i) => {
    const a = i * 10 * Math.PI / 180, r1 = i % 9 === 0 ? 70 : 74;
    return `<line x1="${90 + r1 * Math.sin(a)}" y1="${90 - r1 * Math.cos(a)}" x2="${90 + 80 * Math.sin(a)}" y2="${90 - 80 * Math.cos(a)}" stroke="#3d4f78" stroke-width="${i % 9 === 0 ? 2.5 : 1.2}"/>`;
  }).join('');
  const lbl = [['N', 0], ['E', 90], ['S', 180], ['O', 270]].map(([t, a]) => {
    const r = a * Math.PI / 180;
    return `<text x="${90 + 58 * Math.sin(r)}" y="${94 - 58 * Math.cos(r)}" text-anchor="middle" fill="#94a3c4" font-size="13" font-weight="600">${t}</text>`;
  }).join('');
  const col = windColor(speed);
  const arr = dir == null ? '' : `<g transform="rotate(${(dir + 180) % 360} 90 90)"><path d="M90 14 L101 40 L90 34 L79 40 Z" fill="${col}"/><line x1="90" y1="34" x2="90" y2="62" stroke="${col}" stroke-width="4" stroke-linecap="round"/><circle cx="90" cy="160" r="5" fill="${col}" opacity=".5"/></g>`;
  return `<svg viewBox="0 0 180 180" width="100%"><circle cx="90" cy="90" r="82" fill="#151f35"/>${ticks}${lbl}${arr}
    <circle cx="90" cy="90" r="30" fill="#22304f"/><text x="90" y="92" text-anchor="middle" fill="#e8eefc" font-size="22" font-weight="600">${r0(speed)}</text>
    <text x="90" y="106" text-anchor="middle" fill="#94a3c4" font-size="10">km/h</text></svg>`;
}
// ---------- Allergies (pollens) ----------
/* Sources : indice pollen officiel Atmo France par commune (licence ODbL, J0 à J+2)
   et modèle européen Copernicus CAMS via Open-Meteo (concentrations horaires, 4 jours). */
const TAXA = [
  { k: 'aul', om: 'alder_pollen', name: 'Aulne', season: 'janvier à avril', emoji: '🌳' },
  { k: 'boul', om: 'birch_pollen', name: 'Bouleau', season: 'mars à mai', emoji: '🌳' },
  { k: 'oliv', om: 'olive_pollen', name: 'Olivier', season: 'avril à juin', emoji: '🫒' },
  { k: 'gram', om: 'grass_pollen', name: 'Graminées', season: 'avril à septembre', emoji: '🌾' },
  { k: 'arm', om: 'mugwort_pollen', name: 'Armoise', season: 'juillet à septembre', emoji: '🌿' },
  { k: 'ambr', om: 'ragweed_pollen', name: 'Ambroisie', season: 'août à octobre', emoji: '🌿' },
];
// Échelle officielle de l'indice pollen (notice Atmo Data, avril 2025)
const POL_LVL = [
  { t: 'Indisponible', c: '#dddddd' }, { t: 'Très faible', c: '#50f0e6' }, { t: 'Faible', c: '#50ccaa' }, { t: 'Modéré', c: '#f0e641' },
  { t: 'Élevé', c: '#ff5050' }, { t: 'Très élevé', c: '#960032' }, { t: 'Extrêmement élevé', c: '#872181' },
];
// Niveau indicatif à partir des concentrations CAMS (grains/m³), seuils génériques
const camsLevel = v => v == null ? 0 : v < 1 ? 1 : v < 10 ? 2 : v < 30 ? 3 : v < 80 ? 4 : v < 200 ? 5 : 6;
const ALL_TTL = 30 * 60 * 1000;
// Cyprès : niveau officiel AtmoSud (données CartoPollen INRAE), communes de PACA uniquement
const PACA = ['04', '05', '06', '13', '83', '84'];
const CYPR = { k: 'cypr', name: 'Cyprès', season: 'janvier à avril', emoji: '🌲' };
const PLAT = { k: 'plat', name: 'Platane', season: 'mars à mai', emoji: '🍁' };
/* Platane : plus aucun organisme ne publie de niveau depuis avril 2025 (fin du RNSA).
   Calendrier tiré de l'historique RNSA par département (AtmoSud, saisons 2022 à 2025),
   lissé sur 7 jours : niveau habituel (1 à 4) pour chaque jour du 1er mars au 31 mai. */
const PLAT_CAL = {"04": "11111111111111111111111111111222222222222223333333344444444333333333332222222111111111111111", "05": "11111111111111111111111111111222222222222223333333344444444333333333332222222111111111111111", "06": "11111111111111111122222333333333333333333333334443333333333322222211111111111111111111111111", "13": "11111111111111111122222222223333333333333333333333333333333322222211111111111111111111111111", "83": "11111111111111111222223333333333333333333333334433333333333322222211111111111111111111111111", "84": "11111111111111111122222223333333333333333333344444333333333322222211111111111111111111111111"};
const PLAT_ALIAS = { '30': '13', '34': '13', '11': '13', '66': '13', '2A': '06', '2B': '06' };
function platEstimate(dep, key, wx) {
  const cal = PLAT_CAL[dep] || PLAT_CAL[PLAT_ALIAS[dep]];
  if (!cal) return null;
  const [y, m, d] = key.split('-').map(Number);
  const i = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 2, 1)) / 864e5);
  let lvl = i >= 0 && i < cal.length ? +cal[i] : 1, why = lvl > 1 ? 'niveau habituel à cette date' : 'hors saison';
  if (lvl > 1 && wx) {
    if ((wx.precip?.med ?? 0) >= 2) { lvl = Math.max(1, lvl - 2); why = 'pluie prévue, le pollen retombe'; }
    else if ((wx.gust?.med ?? 0) >= 40 && (wx.precip?.med ?? 0) < 0.5) { lvl = Math.min(5, lvl + 1); why = 'temps sec et venté, le pollen se disperse'; }
  }
  return { lvl, why };
}
S.allergy = {};

async function loadAllergy(l, force = false) {
  const k = keyOf(l);
  const c = S.allergy[k];
  if (!force && c && Date.now() - c.ts < ALL_TTL) return c;
  const lat = l.lat.toFixed(4), lon = l.lon.toFixed(4);
  const camsP = getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&hourly=${TAXA.map(t => t.om).join(',')}&timezone=auto&timeformat=unixtime&forecast_days=4`);
  const atmoP = (async () => {
    const com = await getJSON(`https://geo.api.gouv.fr/communes?lat=${lat}&lon=${lon}&fields=nom,code&format=json`);
    if (!com.length) return null; // hors de France
    const today = new Date().toLocaleDateString('sv-SE');
    const code = com[0].code, dep = code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2);
    const asP = PACA.includes(dep) ? Promise.allSettled([0, 1, 2].map(n => {
      const dt = new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE');
      return getJSON(`https://api.atmosud.org/pollens/commune?code_insee=${code}&date=${dt}`)
        .then(j => ({ key: dt, p: j.features?.[0]?.properties || null }));
    })) : Promise.resolve([]);
    const cql = encodeURIComponent(`code_zone='${com[0].code}' AND date_ech>='${today}'`);
    const j = await getJSON(`https://data.atmo-france.org/geoserver/ind_pol/ows?service=WFS&version=2.0.0&request=GetFeature` +
      `&typeNames=ind_pol:ind_pol&outputFormat=application/json&sortBy=date_ech&CQL_FILTER=${cql}`);
    const as = (await asP).filter(r => r.status === 'fulfilled' && r.value.p).map(r => r.value);
    return { commune: com[0].nom, code, dep, days: j.features.map(f => f.properties),
      cypr: PACA.includes(dep) ? as.map(r => ({ key: r.key, lvl: r.p.code_cypr ?? 0, maj: r.p.date_maj || r.p.date_dif })) : null };
  })();
  const wxP = loadData(l).catch(() => null);
  const [cams, atmo, wx] = await Promise.allSettled([camsP, atmoP, wxP]);
  let camsDays = null;
  if (cams.status === 'fulfilled') {
    const j = cams.value, off = j.utc_offset_seconds, g = new Map();
    j.hourly.time.forEach((t, i) => {
      const key = dayKey(t, off);
      if (!g.has(key)) g.set(key, {});
      const d = g.get(key);
      for (const tx of TAXA) { const v = j.hourly[tx.om]?.[i]; if (ok(v)) d[tx.k] = Math.max(d[tx.k] ?? 0, v); }
    });
    camsDays = [...g].map(([key, v]) => ({ key, v })).filter(d => Object.keys(d.v).length);
  }
  const res = {
    ts: Date.now(),
    atmo: atmo.status === 'fulfilled' ? atmo.value : null,
    atmoErr: atmo.status === 'rejected',
    cams: camsDays,
    wx: wx.status === 'fulfilled' && wx.value ? new Map(wx.value.days.map(x => [x.key, x])) : null,
  };
  S.allergy[k] = res;
  return res;
}

const polChip = (lvl, small = false) => `<span class="pchip${small ? ' sm' : ''}" style="background:${POL_LVL[lvl].c};color:${lvl >= 5 ? '#fff' : '#0e1525'}">${POL_LVL[lvl].t}</span>`;

function renderAllergies(a) {
  const el = $('#tab-allergies');
  if (!a) { el.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; return; }
  const today = new Date().toLocaleDateString('sv-SE');
  const rel = key => Math.round((Date.parse(key) - Date.parse(today)) / 864e5);
  const ad = a.atmo?.days || [];
  const a0 = ad.find(d => d.date_ech === today) || ad[0];
  const cams = a.cams || [];
  const c0 = cams.find(d => d.key === today) || cams[0];
  let html = '';
  // Cyprès (officiel AtmoSud) et platane (estimation)
  const dep = a.atmo?.dep;
  const cyprDays = a.atmo?.cypr || null;
  const inCyprSeason = key => { const m = +key.slice(5, 7); return m <= 4 || m === 12; };
  const cyprLvl = c => c.lvl > 0 ? c.lvl : inCyprSeason(c.key) && +c.key.slice(5, 7) !== 12 ? 0 : 1;
  const cyprToday = cyprDays?.find(c => c.key === today) || cyprDays?.[0];
  const platKeys = (ad.length ? ad.map(d => d.date_ech) : [0, 1, 2].map(n => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE')));
  const plat = dep ? platKeys.map(key => ({ key, ...(platEstimate(dep, key, a.wx?.get(key)) || {}) })).filter(p => p.lvl) : [];
  const offLvl = a0 ? Math.max(a0.code_qual || 0, cyprToday ? cyprLvl(cyprToday) : 0) : 0;

  // Résumé
  if (a0) {
    const lvl = offLvl;
    const peak = a0.alerte || lvl >= 4;
    const resp = TAXA.filter(t => (a0['code_' + t.k] || 0) === lvl).map(t => t.name);
    if (cyprToday && cyprLvl(cyprToday) === lvl) resp.unshift('Cyprès');
    html += `<div class="card hero-pol" style="border-left:6px solid ${POL_LVL[lvl].c}">
      <div class="small">Indice pollen officiel aujourd'hui · ${esc(a.atmo.commune)}</div>
      <div class="pol-big">${polChip(lvl)}</div>
      ${peak ? '<div class="bull-sp">🤧 Pic pollinique : risque allergique élevé.</div>' : ''}
      <div class="small">${lvl <= 1 ? 'Aucun pollen allergisant suivi n\'est significatif en ce moment.' : `Principal responsable : ${esc(resp.join(', '))}`}</div>
      ${plat[0]?.lvl >= 3 ? `<div class="small" style="margin-top:4px">🍁 Platane : ${POL_LVL[plat[0].lvl].t.toLowerCase()} selon l'estimation saisonnière.</div>` : ''}
      <div class="note" style="margin-top:6px">Source : ${esc(a0.source || 'Atmo')} · Atmo France, mis à jour le ${new Date(a0.date_maj).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</div>
    </div>`;
  } else {
    html += `<div class="card"><div class="of-t">Indice officiel indisponible</div><div class="small">${a.atmoErr ? 'Le service Atmo France ne répond pas pour le moment.' : 'L\'indice pollen officiel Atmo ne couvre que la France métropolitaine et la Corse.'} Seul le modèle européen CAMS est affiché, à titre indicatif.</div></div>`;
  }

  // Liste des pollens, du plus élevé au plus faible
  const rows = TAXA.map(t => {
    const lv = a0 ? (a0['code_' + t.k] || 0) : null;
    const cv = c0?.v[t.k] ?? null;
    return { t, lv, cv, cl: camsLevel(cv), sort: (lv ?? camsLevel(cv)) * 1000 + (cv || 0) };
  }).sort((x, y) => y.sort - x.sort);
  // Cyprès
  if (cyprDays) {
    const lv = cyprToday ? cyprLvl(cyprToday) : 0;
    rows.push({ t: CYPR, lv, cv: null, cl: lv, sort: lv * 1000 + 1, special: 'cypr',
      days: cyprDays.map(c => ({ key: c.key, lvl: cyprLvl(c) })),
      note: lv === 0 ? 'Saison en cours mais niveau pas encore publié.' : cyprToday && cyprToday.lvl === 0 ? 'Hors saison : AtmoSud ne publie le cyprès qu\'en période de pollinisation.' : 'Niveau officiel AtmoSud (prévision CartoPollen, INRAE).' });
  } else {
    rows.push({ t: CYPR, lv: null, cv: null, cl: 0, sort: -1, special: 'none', note: 'Non suivi ici : le cyprès n\'est publié que pour les communes de PACA (AtmoSud).' });
  }
  // Platane
  if (plat.length) {
    rows.push({ t: PLAT, lv: plat[0].lvl, cv: null, cl: plat[0].lvl, sort: plat[0].lvl * 1000, special: 'plat',
      days: plat.map(p => ({ key: p.key, lvl: p.lvl })),
      note: `Estimation, pas un relevé : ${plat[0].why}. Plus aucun organisme ne publie le platane depuis 2025 ; calendrier tiré de l'historique RNSA du département (2022 à 2025), corrigé par la météo prévue.` });
  } else {
    rows.push({ t: PLAT, lv: null, cv: null, cl: 0, sort: -1, special: 'none', note: 'Pas d\'estimation possible ici : le calendrier du platane n\'existe que pour le Sud-Est.' });
  }
  rows.sort((x, y) => y.sort - x.sort);

  const active = rows.filter(r => r.special === 'none' ? false : (r.lv ?? r.cl) >= 2 || (r.cv ?? 0) >= 1 ||
    (r.days ? r.days.some(d => d.lvl >= 2) : ad.some(d => (d['code_' + r.t.k] || 0) >= 2)));
  const quiet = rows.filter(r => !active.includes(r));
  html += `<h2>Pollens présents</h2><div class="card">`;
  if (!active.length) html += `<p class="small" style="margin:0">Aucun des pollens suivis n'est présent en quantité notable ici, aujourd'hui comme dans les prochains jours.</p>`;
  for (const r of active) {
    const dl = r.days || ad.map(d => ({ key: d.date_ech, lvl: d['code_' + r.t.k] || 0 }));
    const days = dl.map(d => `<div class="pday"><span class="small">${dayName(d.key, rel(d.key))}</span>${polChip(d.lvl, true)}</div>`).join('');
    const camsBars = cams.map(d => {
      const v = d.v[r.t.k] ?? 0, lvl = camsLevel(v);
      return `<div class="cbar" title="${dayName(d.key, rel(d.key))} : ${nf1(v)} grains/m³"><i style="height:${Math.max(4, Math.min(100, lvl / 6 * 100))}%;background:${POL_LVL[lvl].c}"></i><span>${r0(v)}</span></div>`;
    }).join('');
    let agree = '';
    if (r.lv != null && r.cv != null) {
      const diff = Math.abs(r.lv - r.cl);
      agree = diff <= 1 ? '<span class="small ok-t">✓ CAMS concorde</span>' : `<span class="small warn-t">≠ CAMS indique « ${POL_LVL[r.cl].t.toLowerCase()} »</span>`;
    }
    html += `<div class="prow">
      <div class="pname"><span>${r.t.emoji}</span><div><b>${r.t.name}</b><div class="small">Saison : ${r.t.season}</div></div>
        <div class="pnow">${r.lv != null ? polChip(r.lv) + (r.special === 'plat' ? '<div class="small">estimation</div>' : '') : polChip(r.cl) + '<div class="small">indicatif</div>'}</div></div>
      <div class="pdetail">
        ${dl.length ? `<div class="pdays">${days}</div>` : ''}
        ${cams.length && !r.special ? `<div class="pcams"><div class="small">CAMS, grains/m³ (max du jour, 4 jours)</div><div class="cbars">${camsBars}</div></div>` : ''}
      </div>
      ${agree}${r.note ? `<div class="small pnote">${esc(r.note)}</div>` : ''}
    </div>`;
  }
  html += `</div>`;
  if (quiet.length) {
    html += `<h2>${active.length ? 'Autres pollens' : 'Pollens suivis'} (très faible)</h2><div class="card">` + quiet.map(r =>
      `<div class="pq"><span>${r.t.emoji}</span><b>${r.t.name}</b><span class="small">${r.special === 'none' ? esc(r.note) : r.special === 'cypr' && cyprToday?.lvl === 0 ? 'hors saison (' + r.t.season + ')' : r.special === 'plat' ? 'estimation · saison : ' + r.t.season : 'saison : ' + r.t.season}</span>${r.special === 'none' ? '<span class="small">—</span>' : polChip(r.lv ?? r.cl, true)}</div>`).join('') +
      `${quiet.filter(r => !r.special).every(r => r.lv != null && r.cv != null) ? '<div class="small ok-t" style="margin:6px 0 0">✓ Atmo et CAMS concordent pour les 6 pollens de l\'indice</div>' : ''}</div>`;
  }

  html += `<div class="card"><div class="of-t">Conseils en période de pollens élevés</div>
    <p class="small">Aérez tôt le matin ou tard le soir, évitez le séchage du linge dehors et l'activité sportive en extérieur, rincez-vous les cheveux le soir, gardez les vitres fermées en voiture. Ces conseils ne remplacent pas l'avis d'un médecin.</p></div>
    <p class="note">Indice officiel : <a href="https://www.atmo-france.org" target="_blank" rel="noopener">Atmo France</a> et les associations régionales (licence ODbL). Il couvre 6 pollens : aulne, bouleau, olivier, graminées, armoise et ambroisie. <b>Cyprès</b> : niveau officiel d'<a href="https://api.atmosud.org/pollens/" target="_blank" rel="noopener">AtmoSud</a> à partir des prévisions CartoPollen de l'INRAE, en PACA uniquement. <b>Platane</b> : aucun relevé n'est publié depuis la fin du RNSA en 2024 ; l'appli affiche une estimation tirée de son historique, à prendre comme un ordre de grandeur.
    Second avis : modèle européen <a href="https://atmosphere.copernicus.eu" target="_blank" rel="noopener">Copernicus CAMS</a> via Open-Meteo. Son niveau est indicatif (seuils génériques), et l'indice Atmo s'appuie en partie sur ce même modèle.</p>`;
  el.innerHTML = html;
}

async function refreshAllergies(l, force) {
  const k = keyOf(l);
  renderAllergies(S.allergy[k]);
  $('#refresh').classList.add('spin');
  setStatus('Chargement des pollens…');
  try {
    const a = await loadAllergy(l, force);
    if (keyOf(curLoc()) !== k || S.tab !== 'allergies') return;
    renderAllergies(a);
    const srcs = [a.atmo?.days?.length ? 'Atmo France' : null, a.atmo?.cypr?.length ? 'AtmoSud' : null, a.cams?.length ? 'Copernicus CAMS' : null].filter(Boolean);
    setStatus(`Mis à jour à ${new Date(a.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} · ${srcs.join(' + ') || 'aucune source'}`, !srcs.length);
  } catch (e) {
    setStatus('Impossible de charger les pollens (' + e.message + ')', true);
  } finally { $('#refresh').classList.remove('spin'); }
}

// ---------- Neige : stations de ski ----------
const NEIGE_URL = 'neige.json'; // publié par le relais (relais/neige.py)
const NEIGE_TTL = 30 * 60 * 1000;
const NREG = { 'alpes-nord': 'Alpes du Nord', 'alpes-sud': 'Alpes du Sud', pyrenees: 'Pyrénées' };
const NSEG = { best: '★ Près de moi', 'alpes-nord': 'Alpes Nord', 'alpes-sud': 'Alpes Sud', pyrenees: 'Pyrénées' };
const RISK = ['', ['Faible', '#c8e64b'], ['Limité', '#ffe14d'], ['Marqué', '#ff9f43'], ['Fort', '#ff4d4d'], ['Très fort', '#b5174a']];
S.nreg = localStorage.getItem('nreg') || 'best';
S.nfrom = JSON.parse(localStorage.getItem('nfrom') || 'null'); // ville de départ choisie (sinon position GPS)
S.nrad = +(localStorage.getItem('nrad') || 250);
S.nday = 0;
S.neige = null; S.nfc = {};

async function loadNeige(force) {
  if (!force && S.neige && Date.now() - S.neige.ts < NEIGE_TTL) return S.neige.data;
  const data = await getJSON(NEIGE_URL + '?t=' + Math.floor(Date.now() / NEIGE_TTL));
  S.neige = { ts: Date.now(), data };
  return data;
}
// Prévisions à l'altitude du haut des pistes : rafales en journée (8 h-17 h), neige, températures
async function loadNeigeFc(reg, list, force) {
  const c = S.nfc[reg];
  if (!force && c && Date.now() - c.ts < NEIGE_TTL) return c.data;
  const st = list.filter(s => ok(s.lat) && ok(s.lon));
  const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + st.map(s => s.lat.toFixed(3)).join(',') +
    '&longitude=' + st.map(s => s.lon.toFixed(3)).join(',') + '&elevation=' + st.map(s => s.top || s.base || 2000).join(',') +
    '&hourly=wind_gusts_10m,snowfall&daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_gusts_10m_max' +
    '&timezone=Europe%2FParis&forecast_days=4';
  let r = await getJSON(u, 15000);
  if (!Array.isArray(r)) r = [r];
  const data = {};
  st.forEach((s, i) => {
    const o = r[i]; if (!o?.daily) return;
    const days = o.daily.time.map((key, d) => {
      let gust = null;
      o.hourly.time.forEach((t, h) => {
        if (t.slice(0, 10) !== key) return;
        const hr = +t.slice(11, 13);
        if (hr >= 8 && hr <= 17 && ok(o.hourly.wind_gusts_10m[h])) gust = Math.max(gust ?? 0, o.hourly.wind_gusts_10m[h]);
      });
      return { key, kind: wmoKind(o.daily.weather_code[d]), tmax: o.daily.temperature_2m_max[d], tmin: o.daily.temperature_2m_min[d],
        snow: o.daily.snowfall_sum[d], gust: gust ?? o.daily.wind_gusts_10m_max[d] };
    });
    data[s.id] = days;
  });
  S.nfc[reg] = { ts: Date.now(), data };
  return data;
}
// Hauteur de neige du bulletin Météo-France à une altitude donnée (moyenne nord / sud, interpolée)
function braAt(m, alt) {
  const L = m?.levels; if (!L?.length || !ok(alt)) return null;
  const v = L.map(([a, n, s]) => [a, (n + s) / 2]);
  if (alt <= v[0][0]) return alt < v[0][0] - 300 ? 0 : v[0][1];
  for (let i = 1; i < v.length; i++) if (alt <= v[i][0]) {
    const [a0, h0] = v[i - 1], [a1, h1] = v[i];
    return h0 + (h1 - h0) * (alt - a0) / (a1 - a0);
  }
  return v[v.length - 1][1];
}
function openState(s) {
  const lo = s.lifts?.[0];
  if (lo > 0 || s.flag === 1) return ['Ouverte', 'ok'];
  if (s.flag == null && lo == null) {
    const today = new Date().toISOString().slice(0, 10);
    if (s.open && today < s.open) return ['Ouverture le ' + new Date(s.open + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }), 'wait'];
    return ['État inconnu', 'off'];
  }
  const today = new Date().toISOString().slice(0, 10);
  if (s.open && today < s.open) return ['Ouverture le ' + new Date(s.open + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }), 'wait'];
  if (s.close && today > s.close) return ['Saison terminée', 'off'];
  return ['Fermée', 'off'];
}
// Prévision d'ouverture des remontées pour un jour
function liftOutlook(s, d) {
  if (s.open && d.key < s.open) return { c: 'off', t: 'pas encore ouverte' };
  if (s.close && d.key > s.close) return { c: 'off', t: 'saison terminée' };
  const g = d.gust ?? 0, sn = d.snow ?? 0;
  if (g >= 90) return { c: 'bad', t: `fermetures probables en altitude (rafales ${r0(g)} km/h)` };
  if (g >= 65) return { c: 'mid', t: `remontées d'altitude perturbées possibles (rafales ${r0(g)} km/h)` };
  if (sn >= 30) return { c: 'mid', t: `fortes chutes (${r0(sn)} cm) : ouvertures retardées possibles` };
  return { c: 'ok', t: sn >= 5 ? `ouverture normale, ${r0(sn)} cm de neige fraîche` : 'ouverture normale attendue' };
}
const cm = v => ok(v) ? Math.round(v) + ' cm' : '–';
const alt = v => ok(v) ? v.toLocaleString('fr-FR') + ' m' : '';

function massifHTML(m) {
  if (!m) return '';
  const rk = RISK[+m.risk?.max] || null;
  const lv = (m.levels || []).map(([a, n, s]) => `<div class="nlv"><span>${alt(a)}</span><b>${n}</b><b>${s}</b></div>`).join('');
  const today = new Date().toISOString().slice(0, 10);
  const fr = (m.fresh || []).filter(f => f[0] >= today && (f[1] !== '' || f[2] !== '')).slice(0, 3)
    .map(f => `${dayName(f[0], Math.round((new Date(f[0]) - new Date(today)) / 864e5))} : ${f[1] === f[2] ? f[1] : f[1] + '-' + f[2]} cm`).join(' · ');
  return `<div class="card nmassif">
    <div class="nm-h"><span class="small">Bulletin Météo-France</span>${rk ? `<span class="nrisk" style="background:${rk[1]}">Avalanche ${m.risk.max}/5 · ${rk[0]}</span>` : ''}</div>
    <div class="nlvs"><div class="nlv h"><span>Altitude</span><b>Nord</b><b>Sud</b></div>${lv}</div>
    <div class="small">Neige au sol (cm) le ${new Date(m.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} · skiable dès ${alt(+m.limN)} au nord, ${alt(+m.limS)} au sud${fr ? `<br>Neige fraîche prévue vers ${alt(+m.freshAlt)} : ${fr}` : ''}</div>
    ${m.quality ? `<details class="srcdet"><summary>Qualité de la neige (Météo-France)</summary><p class="small" style="white-space:pre-line">${esc(m.quality)}</p></details>` : ''}
  </div>`;
}
// Un relevé de station de plus de 5 jours (souvent celui de la saison passée) n'est pas affiché
const freshSt = s => s.updated && Date.now() - new Date(s.updated) < 5 * 864e5;
function stationHTML(s0, m, fc) {
  const recent = freshSt(s0);
  const s = recent ? s0 : { ...s0, snow: null, lifts: s0.lifts ? [null, s0.lifts[1]] : null, runs: s0.runs ? [null, s0.runs[1]] : null, flag: null };
  const [st, sc] = openState(s);
  const eb = braAt(m, s.base), et = braAt(m, s.top);
  const sb = ok(s.snow?.base) ? cm(s.snow.base) : ok(eb) ? '≈ ' + cm(eb) : '–';
  const stp = ok(s.snow?.summit) ? cm(s.snow.summit) : ok(et) ? '≈ ' + cm(et) : '–';
  const [lo, lt] = s.lifts || [];
  const pct = ok(lo) && lt ? Math.round(100 * lo / lt) : null;
  const n24 = s.snow?.last24, n72 = s.snow?.last72;
  const fresh = n72 > 0 ? `<span class="nfresh">❄ +${n24 > 0 ? n24 + ' cm en 24 h' : n72 + ' cm en 3 j'}</span>` : '';
  const days = (fc || []).map((d, i) => {
    const o = liftOutlook(s, d);
    return `<div class="nday ${o.c}" title="${esc(o.t)}"><span>${dayName(d.key, i)}</span>${icon(d.kind, true, 'ico sm')}<i></i><em>${ok(d.snow) && d.snow >= 1 ? r0(d.snow) + ' cm' : deg(d.tmax)}</em><em>${r0(d.gust)} km/h</em></div>`;
  }).join('');
  const notes = (fc || []).map((d, i) => [i, liftOutlook(s, d)]).filter(([, o]) => o.c === 'bad' || o.c === 'mid');
  const upd = s.updated ? new Date(s.updated) : null;
  return `<div class="card nst" id="st-${esc(s.id)}">
    <div class="nst-h"><div><b>${esc(s.name)}</b><div class="small">${alt(s.base)} – ${alt(s.top)}</div></div><span class="nstate ${sc}">${st}</span></div>
    <div class="nsnow"><div><span>Bas des pistes</span><b>${sb}</b></div><div><span>Haut des pistes</span><b>${stp}</b></div>${fresh}</div>
    ${lt ? `<div class="nlift"><span>Remontées ${ok(lo) ? lo : '?'} / ${lt}</span><div class="nbar"><i style="width:${pct ?? 0}%"></i></div>${s.runs?.[1] ? `<span class="small">pistes ${s.runs[0] ?? '?'} / ${s.runs[1]}</span>` : ''}</div>` : ''}
    ${days ? `<div class="ndays">${days}</div>` : ''}
    ${notes.length ? `<div class="small nwarn">${notes.map(([i, o]) => `<b>${dayName(fc[i].key, i)}</b> : ${esc(o.t)}`).join('<br>')}</div>` : ''}
    <div class="small nupd">${upd && !recent ? 'Pas de relevé récent de la station (dernier : ' + upd.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) + ')' : upd ? 'Relevé station du ' + upd.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' à ' + upd.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : 'Pas de relevé de la station'}${!ok(s.snow?.base) && ok(eb) ? ' · ≈ : estimation d\'après le bulletin Météo-France' : ''}</div>
  </div>`;
}
function renderNeige() {
  const el = $('#tab-neige');
  const seg = `<div class="nseg">${Object.entries(NSEG).map(([k, v]) => `<button data-nreg="${k}" class="${k === S.nreg ? 'active' : ''}">${v}</button>`).join('')}</div>`;
  const N = S.neige?.data;
  if (!N) { el.innerHTML = seg + '<div class="skeleton"></div>'; return; }
  if (S.nreg === 'best') { el.innerHTML = seg + bestHTML(N); return; }
  const list = N.regions?.[S.nreg] || [];
  const fc = S.nfc[S.nreg]?.data || {};
  const groups = [];
  for (const s of list) {
    let g = groups.find(g => g.m === s.massif);
    if (!g) groups.push(g = { m: s.massif, st: [] });
    g.st.push(s);
  }
  let html = seg;
  for (const g of groups) {
    const m = N.massifs?.[String(g.m)];
    html += `<h2>${esc(m?.name || 'Massif ' + g.m)}</h2>` + massifHTML(m) + g.st.map(s => stationHTML(s, m, fc[s.id])).join('');
  }
  html += `<div class="card small nlegend"><b>Prévision d'ouverture des remontées</b> (pastille sous chaque jour) :
    <span class="nk ok"></span> normale · <span class="nk mid"></span> perturbations possibles (rafales ≥ 65 km/h ou plus de 30 cm de neige) · <span class="nk bad"></span> fermetures probables en altitude (rafales ≥ 90 km/h) · <span class="nk off"></span> hors saison.
    Sous chaque jour : neige prévue (ou température maxi) et rafales en journée, au sommet du domaine.</div>
  <p class="note">Hauteurs de neige en station, remontées ouvertes et dates de saison : <a href="https://www.skiinfo.fr" target="_blank" rel="noopener">Skiinfo</a>, déclarées par les stations. Enneigement par altitude, neige fraîche et risque d'avalanche : bulletins neige et avalanches de <a href="https://meteofrance.com/meteo-montagne" target="_blank" rel="noopener">Météo-France</a>. Prévisions au sommet : Open-Meteo. La prévision d'ouverture est une estimation d'après le vent et la neige annoncés, pas une annonce des stations. Données relevées toutes les 3 heures en journée.</p>
  <p class="note app-ver">Météo croisée · version ${APP_VERSION}</p>`;
  el.innerHTML = html;
}

// ---------- Neige : meilleures stations autour d'une ville ----------
const nFrom = () => S.nfrom || (S.gps ? { name: 'Ma position', lat: S.gps.lat, lon: S.gps.lon, gps: true } : null);
function distKm(a, b) {
  const R = 6371, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Temps de route estimé : distance à vol d'oiseau × 1,4, à 60 km/h de moyenne (routes de montagne)
const driveTxt = km => { const m = Math.round(km * 1.4 / 60 * 60 / 5) * 5; return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
const SKY = { clear: [10, 'grand soleil'], partly: [8, 'éclaircies'], cloudy: [4, 'nuageux'], fog: [1, 'brouillard'], snow: [4, 'chutes de neige'],
  drizzle: [0, 'bruine'], rain: [0, 'pluie'], heavyrain: [0, 'forte pluie'], sleet: [0, 'pluie et neige'], thunder: [0, 'orages'] };
// Note sur 100 : neige au sol (40), domaine ouvert (20), neige fraîche (10), météo du jour (30)
function scoreStation(s0, m, fc, di) {
  const recent = freshSt(s0);
  const today = new Date().toISOString().slice(0, 10);
  const d = fc?.[di];
  const key = d?.key || today;
  const isOpen = recent && (s0.lifts?.[0] > 0 || s0.flag === 1);
  const opensBy = s0.open && s0.open > today && s0.open <= key;
  if (s0.close && key > s0.close) return { out: 'saison terminée' };
  if (!isOpen && !opensBy) return { out: recent ? 'fermée' : 'sans relevé récent' };
  const top = recent && ok(s0.snow?.summit) ? s0.snow.summit : braAt(m, s0.top);
  const base = recent && ok(s0.snow?.base) ? s0.snow.base : braAt(m, s0.base);
  const why = [];
  let sc = 25 * Math.min(top ?? 0, 150) / 150 + 15 * Math.min(base ?? 0, 80) / 80;
  if (ok(top)) why.push(`${Math.round(top)} cm en haut`);
  const [lo, lt] = s0.lifts || [];
  const pct = isOpen && ok(lo) && lt ? lo / lt : null;
  sc += pct != null ? 20 * pct : 8;
  if (pct != null) why.push(`${Math.round(pct * 100)} % des remontées`); else if (opensBy) why.push('ouverture prévue ce jour-là');
  let fresh = (recent ? s0.snow?.last72 || 0 : 0) + (fc || []).slice(0, di).reduce((a, x) => a + (x.snow || 0), 0);
  sc += 10 * Math.min(fresh, 30) / 30;
  if (fresh >= 5) why.push(`${Math.round(fresh)} cm de fraîche`);
  let o = null;
  if (d) {
    o = liftOutlook(s0, d);
    sc += { ok: 20, mid: 8, bad: 0, off: 0 }[o.c];
    const sky = SKY[d.kind] || [3, ''];
    sc += sky[0];
    if (sky[1]) why.push(sky[1]);
    if (ok(d.tmax) && d.tmax > 6) { sc -= 5; why.push('neige lourde (redoux)'); }
    if (o.c === 'bad' || o.c === 'mid') why.push(o.t);
  } else sc += 12;
  return { sc: Math.max(0, Math.min(100, Math.round(sc))), why, o, d, top, base };
}
function bestHTML(N) {
  const from = nFrom();
  let h = `<div class="card nfrom">
    <div class="search"><input id="nfrom-search" type="search" placeholder="Ville de départ…" autocomplete="off" value=""></div>
    <div id="nfrom-results" class="results"></div>
    <div class="small" style="margin-top:8px">Départ : <b>${from ? esc(from.name) : '—'}</b>${S.nfrom && S.gps ? ' · <a href="#" data-ngps>utiliser ma position</a>' : ''}</div>
    <div class="nopts"><span class="small">Rayon</span>${[150, 250, 400, 2000].map(r => `<button data-nrad="${r}" class="${S.nrad === r ? 'active' : ''}">${r >= 2000 ? 'Tout' : r + ' km'}</button>`).join('')}</div>
    <div class="nopts"><span class="small">Jour</span>${[0, 1, 2, 3].map(i => {
      const k = new Date(Date.now() + i * 864e5).toISOString().slice(0, 10);
      return `<button data-nday="${i}" class="${S.nday === i ? 'active' : ''}">${dayName(k, i)}</button>`;
    }).join('')}</div>
  </div>`;
  if (!from) return h + '<div class="card empty">Tapez une ville de départ ci-dessus (ou autorisez la localisation) pour classer les stations autour de vous.</div>';
  const all = [];
  for (const [reg, list] of Object.entries(N.regions || {})) for (const s of list) {
    if (!ok(s.lat)) continue;
    const km = distKm(from, s);
    if (km > S.nrad) continue;
    const m = N.massifs?.[String(s.massif)];
    all.push({ s, reg, km, m, r: scoreStation(s, m, S.nfc[reg]?.data?.[s.id], S.nday) });
  }
  const ranked = all.filter(x => !x.r.out).sort((a, b) => b.r.sc - a.r.sc || a.km - b.km);
  const out = all.filter(x => x.r.out).sort((a, b) => a.km - b.km);
  if (!all.length) return h + `<div class="card empty">Aucune station suivie à moins de ${S.nrad} km de ${esc(from.name)}. Élargissez le rayon.</div>`;
  const loading = Object.keys(N.regions || {}).some(reg => !S.nfc[reg] && all.some(x => x.reg === reg));
  h += `<h2>Meilleures conditions ${S.nday === 0 ? "aujourd'hui" : S.nday === 1 ? 'demain' : dayName(new Date(Date.now() + S.nday * 864e5).toISOString().slice(0, 10), S.nday).toLowerCase()}${loading ? ' <span class="small">(prévisions en cours…)</span>' : ''}</h2>`;
  if (!ranked.length) h += '<div class="card empty">Aucune station ouverte dans ce rayon ce jour-là.</div>';
  h += ranked.slice(0, 10).map((x, i) => {
    const { s, r } = x;
    const col = r.sc >= 70 ? '#3ddc97' : r.sc >= 50 ? '#a3e635' : r.sc >= 35 ? '#ffc857' : '#ff9f43';
    return `<button class="card nbest" data-goto="${esc(s.id)}" data-reg="${x.reg}">
      <span class="nrank">${i + 1}</span>
      <div class="nb-main"><b>${esc(s.name)}</b> <span class="small">${esc(NREG[x.reg])}</span>
        <div class="small">${Math.round(x.km)} km · ≈ ${driveTxt(x.km)} de route</div>
        <div class="nb-why">${esc(r.why.join(' · '))}</div></div>
      <div class="nb-side"><span class="nscore" style="color:${col};border-color:${col}">${r.sc}</span>${r.d ? icon(r.d.kind, true, 'ico sm') : ''}</div>
    </button>`;
  }).join('');
  if (out.length) h += `<p class="note">Non classées : ${out.map(x => `${esc(x.s.name)} (${x.r.out})`).join(', ')}.</p>`;
  h += `<p class="note">Note sur 100 : neige au sol en haut et en bas des pistes (40 points), part des remontées ouvertes (20), neige fraîche récente et prévue (10), météo du jour au sommet : vent, ciel, redoux (30). Distances à vol d'oiseau, temps de route estimé. Touchez une station pour voir sa fiche.</p>`;
  return h;
}
async function searchFrom(q) {
  const box = $('#nfrom-results');
  try {
    const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=fr&format=json`);
    const res = j.results || [];
    box.innerHTML = res.length ? res.map((r, i) => `<button data-i="${i}">${esc(r.name)} <span class="small">${esc([r.admin1, r.country].filter(Boolean).join(', '))}</span></button>`).join('') : '<div class="small" style="padding:10px">Aucun résultat</div>';
    box.querySelectorAll('button').forEach(b => b.onclick = () => {
      const r = res[+b.dataset.i];
      S.nfrom = { name: r.name, lat: r.latitude, lon: r.longitude };
      localStorage.setItem('nfrom', JSON.stringify(S.nfrom));
      refreshNeige();
    });
  } catch { box.innerHTML = '<div class="small" style="padding:10px">Recherche impossible (hors ligne ?)</div>'; }
}
let nfromTimer;
$('#tab-neige').addEventListener('input', e => {
  if (e.target.id !== 'nfrom-search') return;
  clearTimeout(nfromTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $('#nfrom-results').innerHTML = ''; return; }
  nfromTimer = setTimeout(() => searchFrom(q), 300);
});
async function refreshNeige(force) {
  $('#loc-title').textContent = S.nreg === 'best' ? 'Neige · Meilleures stations' : 'Neige · ' + NREG[S.nreg];
  renderNeige();
  $('#refresh').classList.add('spin');
  setStatus('Chargement de l\'enneigement…');
  try {
    const N = await loadNeige(force);
    if (S.tab !== 'neige') return;
    renderNeige();
    const reg = S.nreg;
    const regs = reg === 'best' ? Object.keys(N.regions || {}) : [reg];
    await Promise.all(regs.map(r => loadNeigeFc(r, N.regions?.[r] || [], force).catch(() => {})));
    if (S.tab !== 'neige' || S.nreg !== reg) return;
    renderNeige();
    const u = new Date(N.updated);
    setStatus(`Stations relevées le ${u.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${u.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`);
  } catch (e) {
    setStatus('Impossible de charger l\'enneigement (' + e.message + ')', true);
  } finally { $('#refresh').classList.remove('spin'); }
}
$('#tab-neige').addEventListener('click', e => {
  const t = e.target.closest('[data-nrad],[data-nday],[data-ngps],[data-goto]');
  if (t?.dataset.nrad) { S.nrad = +t.dataset.nrad; localStorage.setItem('nrad', S.nrad); return renderNeige(); }
  if (t?.dataset.nday) { S.nday = +t.dataset.nday; return renderNeige(); }
  if (t && 'ngps' in t.dataset) { e.preventDefault(); S.nfrom = null; localStorage.removeItem('nfrom'); return renderNeige(); }
  if (t?.dataset.goto) {
    S.nreg = t.dataset.reg; localStorage.setItem('nreg', S.nreg);
    refreshNeige().then(() => $('#st-' + t.dataset.goto)?.scrollIntoView({ block: 'start' }));
    setTimeout(() => $('#st-' + t.dataset.goto)?.scrollIntoView({ block: 'start' }), 50);
    return;
  }
  const b = e.target.closest('button[data-nreg]');
  if (!b) return;
  S.nreg = b.dataset.nreg; localStorage.setItem('nreg', S.nreg);
  window.scrollTo(0, 0);
  refreshNeige();
});

const APP_VERSION = 18;
// ---------- Rendu : Villes ----------
let searchTimer = null;
function renderVilles() {
  const el = $('#tab-villes');
  if (!$('#city-search', el)) {
    el.innerHTML = `<div class="search"><input id="city-search" type="search" placeholder="Ajouter une ville…" autocomplete="off"></div>
      <div id="city-results" class="results"></div><h2>Mes villes</h2><div id="city-list"></div>
      <p class="note app-ver" id="app-version">Météo croisée · version ${APP_VERSION}</p>`;
    $('#city-search').addEventListener('input', e => {
      clearTimeout(searchTimer);
      const q = e.target.value.trim();
      if (q.length < 2) { $('#city-results').innerHTML = ''; return; }
      searchTimer = setTimeout(() => searchCity(q), 300);
    });
  }
  const list = $('#city-list');
  if (!S.cities.length) { list.innerHTML = '<div class="empty">Aucune ville pour l\'instant.<br>Recherchez-en une ci-dessus.</div>'; return; }
  list.innerHTML = S.cities.map((c, i) => {
    const d = S.data[keyOf(c)], h = d?.hours[0];
    return `<div class="card city" data-id="${esc(c.id)}">
      ${h ? icon(h.kind, h.day) : icon(null)}
      <div><div class="nm">${esc(c.name)}</div><div class="small">${esc([c.admin, c.country].filter(Boolean).join(', '))}</div>
        ${h ? `<div class="small">${KIND_LABEL[h.kind]} · pluie ${Math.round((h.rainProb || 0) * 100)}% · ${arrow(h.dir, 11)} ${r0(h.wind?.med)} km/h${d.marine ? ` · 🌊 ${nf1(d.marine.hours[0]?.wave?.med)} m${ok(d.marine.hours[0]?.sst) ? ', eau ' + nf1(d.marine.hours[0].sst) + '°' : ''} ${flagSvg(hourFlag(d.marine.hours[0], h, bmsWindows(mfZone(c.lat, c.lon))).lvl, 13)}` : ''} <i class="dot ${confClass(h.conf)}" style="width:7px;height:7px;margin:0 0 0 4px"></i></div>` : '<div class="small">Chargement…</div>'}</div>
      <div class="tp">${h ? r0(h.temp?.med) + '°' : ''}</div>
      <div class="acts"><button data-act="up" data-i="${i}" aria-label="Monter" ${i === 0 ? 'disabled style="opacity:.3"' : ''}>▲</button><button data-act="del" data-i="${i}" aria-label="Supprimer">✕</button></div>
    </div>`;
  }).join('');
  S.cities.forEach(c => { if (!S.data[keyOf(c)]) loadData(c).then(() => S.tab === 'villes' && renderVilles()).catch(() => {}); });
}
async function searchCity(q) {
  const box = $('#city-results');
  try {
    const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=fr&format=json`);
    const res = j.results || [];
    box.innerHTML = res.length ? res.map((r, i) => `<button data-i="${i}">${esc(r.name)} <span class="small">${esc([r.admin1, r.country].filter(Boolean).join(', '))}</span></button>`).join('') : '<div class="small" style="padding:10px">Aucun résultat</div>';
    box.querySelectorAll('button').forEach(b => b.onclick = () => {
      const r = res[+b.dataset.i];
      S.cities.push({ id: 'c' + Date.now().toString(36), name: r.name, admin: r.admin1 || '', country: r.country || '', lat: r.latitude, lon: r.longitude });
      saveCities(); box.innerHTML = ''; $('#city-search').value = '';
      renderChips(); renderVilles();
    });
  } catch { box.innerHTML = '<div class="small" style="padding:10px">Recherche impossible (hors ligne ?)</div>'; }
}

// ---------- Orchestration ----------
async function refresh(force = false) {
  renderChips();
  if (S.tab === 'neige') return refreshNeige(force);
  const l = curLoc();
  if (S.tab === 'villes') { renderVilles(); if (force) S.cities.forEach(c => loadData(c, true).then(() => S.tab === 'villes' && renderVilles()).catch(() => {})); }
  if (!l) {
    const msg = S.gpsError ? `<div class="card empty">📍 Position indisponible : ${esc(S.gpsError)}<br><br>Autorisez la localisation ou ajoutez une ville dans l'onglet <b>Villes</b>.</div>` : '<div class="skeleton"></div>';
    ['#tab-prev', '#tab-mer', '#tab-allergies'].forEach(s => $(s).innerHTML = msg);
    if (S.tab === 'pluie') $('#tab-pluie').innerHTML = msg;
    if (S.gpsError) setStatus('');
    return;
  }
  const k = keyOf(l);
  const cached = S.data[k];
  if (S.tab === 'prev') renderPrev(cached);
  if (S.tab === 'mer') renderMer(cached);
  if (S.tab === 'pluie') renderPluie(S.now[k], cached);
  if (S.tab === 'villes') return;
  if (S.tab === 'allergies') return refreshAllergies(l, force);
  $('#refresh').classList.add('spin');
  setStatus('Chargement des sources…');
  try {
    const jobs = [loadData(l, force)];
    if (S.tab === 'pluie') { jobs.push(loadNow(l, force)); if (force) RM.force = true; }
    const [d, nw] = await Promise.all(jobs);
    if (keyOf(curLoc()) !== k) return; // l'utilisateur a changé de lieu entre-temps
    statusFor(d);
    if (S.tab === 'prev') renderPrev(d);
    if (S.tab === 'mer') renderMer(d);
    if (S.tab === 'pluie') renderPluie(nw, d);
    try { localStorage.setItem('last:' + k, JSON.stringify({ d, nw: S.now[k] || null })); } catch { /* quota */ }
  } catch (e) {
    console.error(e);
    setStatus('Impossible de charger les données' + (cached ? ' — affichage des dernières connues' : '') + ` (${e.message})`, true);
  } finally { $('#refresh').classList.remove('spin'); }
}

function locate() {
  if (!navigator.geolocation) { S.gpsError = 'non prise en charge'; return refresh(); }
  navigator.geolocation.getCurrentPosition(async p => {
    const prev = S.gps;
    const lat = p.coords.latitude, lon = p.coords.longitude;
    const moved = !prev || Math.hypot(prev.lat - lat, prev.lon - lon) > 0.01;
    S.gps = { lat, lon, name: moved ? 'Ma position' : prev.name };
    S.gpsError = null;
    localStorage.setItem('gps', JSON.stringify(S.gps));
    if (S.sel === 'gps') refresh();
    if (moved || S.gps.name === 'Ma position') {
      try {
        const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&localityLanguage=fr`);
        const nm = j.city || j.locality;
        if (nm) { S.gps.name = '📍 ' + nm; localStorage.setItem('gps', JSON.stringify(S.gps)); renderChips(); }
      } catch { /* nom facultatif */ }
    }
  }, err => {
    S.gpsError = err.code === 1 ? 'autorisation refusée' : 'introuvable';
    if (!S.gps && S.sel === 'gps' && S.cities.length) S.sel = S.cities[0].id;
    refresh();
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60 * 1000 });
}

function restoreLast() {
  const l = curLoc();
  if (!l) return;
  try {
    const v = JSON.parse(localStorage.getItem('last:' + keyOf(l)) || 'null');
    if (v?.d) {
      // les données sauvegardées restent affichables mais seront rafraîchies
      v.d.ts = v.d.ts - DATA_TTL; S.data[keyOf(l)] = v.d;
      if (v.nw) { v.nw.ts -= NOW_TTL; S.now[keyOf(l)] = v.nw; }
    }
  } catch { /* ignore */ }
}

// Événements
document.querySelector('.tabbar').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  S.tab = b.dataset.tab;
  document.querySelectorAll('.tabbar button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + S.tab));
  document.body.classList.toggle('t-neige', S.tab === 'neige');
  window.scrollTo(0, 0);
  refresh();
});
$('#loc-chips').addEventListener('click', e => {
  const b = e.target.closest('.chip');
  if (!b) return;
  if (b.dataset.save) {
    const c = { ...S.tmp, id: 'c' + Date.now().toString(36) };
    S.cities.push(c); saveCities();
    const wasSel = S.sel === 'tmp';
    S.tmp = null; localStorage.removeItem('tmp');
    if (wasSel) { S.sel = c.id; localStorage.setItem('sel', S.sel); }
    renderChips();
    return;
  }
  S.sel = b.dataset.id;
  localStorage.setItem('sel', S.sel);
  if (S.sel === 'gps') locate();
  if (S.tab === 'villes') { S.tab = 'prev'; document.querySelector('.tabbar [data-tab="prev"]').click(); return; }
  restoreLast();
  refresh();
});
$('#tab-villes').addEventListener('click', e => {
  const act = e.target.closest('button[data-act]');
  if (act) {
    e.stopPropagation();
    const i = +act.dataset.i;
    if (act.dataset.act === 'del') {
      if (!confirm(`Retirer ${S.cities[i].name} ?`)) return;
      if (S.sel === S.cities[i].id) { S.sel = 'gps'; localStorage.setItem('sel', 'gps'); }
      S.cities.splice(i, 1);
    } else if (i > 0) [S.cities[i - 1], S.cities[i]] = [S.cities[i], S.cities[i - 1]];
    saveCities(); renderChips(); renderVilles();
    return;
  }
  const card = e.target.closest('.city');
  if (card) {
    S.sel = card.dataset.id; localStorage.setItem('sel', S.sel);
    document.querySelector('.tabbar [data-tab="prev"]').click();
  }
});
$('#refresh').addEventListener('click', () => { if (S.sel === 'gps') locate(); refresh(true); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const l = curLoc();
  if (l && (!S.data[keyOf(l)] || Date.now() - S.data[keyOf(l)].ts > DATA_TTL)) refresh();
});

// Démarrage
/* Mises à jour : à chaque retour sur l'appli (iPhone : appli de l'écran d'accueil restée en mémoire),
   on vérifie s'il existe une nouvelle version ; dès qu'elle prend la main, la page se recharge. */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadCtl = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtl || reloading) return;
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
}
restoreLast();
refresh();
locate();
