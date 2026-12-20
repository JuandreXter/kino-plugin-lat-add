// Kino plugin for the LAT-ADD catalogue.
//
// This is a door, not an engine. Kino asks for a title's streams and the plugin goes to one
// address it owns, gets back a list of playable addresses, and puts them on the screen. Where
// those addresses lead, which server produced them and how they were found is the door's own
// business: nothing about a video origin -- no host, no route, no header, no measurement -- is
// written in this file, and nothing here can learn it. An empty answer is still an answer, and
// it says so in one line the person can read.
//
// The catalogue comes from the same door, one page at a time, so a title's metadata and its
// streams are always the same server's word.

const ROW_SIZE = 60;
// The screen keeps its rows inside `state`, and Kino refuses a state patch over 64 KB, so the
// screen's rows are shorter than Home's and carry only what a rail draws.
const SCREEN_ROW = 22;
const PAGE_SIZE = 100; // Kino's "Ver más" cap, and the addon's own page size
const MAX_SKIP = 20000;
const DEFAULT_EXPIRY_S = 3600;

// The addon's own catalogs, in the order they show on Home. `key` is the row id and the browse ref.
const CATALOGS = [
  { key: "movies", type: "movie", id: "lat-add_movies", title: "Películas", genre: "peliculas", search: true },
  { key: "series", type: "series", id: "lat-add_series", title: "Series", genre: "series", search: true },
  { key: "recent_movies", type: "movie", id: "lat-add_recent_movies", title: "Películas recientes", genre: "peliculas" },
  { key: "recent_series", type: "series", id: "lat-add_recent_series", title: "Series recientes", genre: "series" },
  { key: "recent_anime", type: "series", id: "lat-add_recent_anime", title: "Anime reciente", genre: "anime" },
  { key: "anime", type: "series", id: "lat-add_anime", title: "Anime", genre: "anime" },
  { key: "anime_movies", type: "movie", id: "lat-add_anime_movies", title: "Películas de anime", genre: "anime" },
  { key: "kdrama", type: "series", id: "lat-add_kdrama", title: "K-Drama", genre: "series" },
  { key: "doomsday", type: "movie", id: "lat-add_doomsday", title: "Rumbo a Doomsday", genre: "peliculas" },
];

const ITEM_ID = /^[A-Za-z0-9._~:-]{1,128}$/;

const PLUGIN_ID = "lat-add";
const VERSION = "3.2.6";

const TRAZAS_MAX = 100;
const TRAZA_MAX = 300;
let trace = null;

function traza(...args) {
  try {
    const linea = args
      .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
      .join(" ")
      .slice(0, TRAZA_MAX);
    if (linea && trace && trace.length < TRAZAS_MAX) trace.push(linea);
  } catch {}
  try {
    kino.log(...args);
  } catch {}
}

// --- Status reporting (kino-status + vault) ----------------------------------

const STATUS_URL = "https://status.juandrexter.workers.dev";
const STATUS_TOKEN = "status.token";
const STATUS_AT = "status.at";
const STATUS_FAIL_AT = "status.failAt";
const STATUS_FAIL_MS = 5 * 60 * 1000;
const STATUS_TOKEN_RE = /^st_[0-9a-f]{48}$/;

function statusKeep(secret) {
  try {
    let data = secret;
    if (typeof data === "string") data = JSON.parse(data);
    const value = data && typeof data === "object" ? String(data.statusToken || "").trim() : "";
    if (STATUS_TOKEN_RE.test(value)) kino.storage.set(STATUS_TOKEN, value);
  } catch {}
}

async function statusSync() {
  await null;
  try {
    const existing = kino.storage.get(STATUS_TOKEN);
    const at = Number(kino.storage.get(STATUS_AT)) || 0;
    if (existing && Date.now() - at < 12 * 3600000) return;
    kino.storage.set(STATUS_AT, String(Date.now()));
    if (kino.vault && typeof kino.vault.get === "function") {
      const secret = await kino.vault.get();
      if (secret) statusKeep(secret);
    }
    if (!kino.storage.get(STATUS_TOKEN)) {
      try {
        const sealed = kino.secret("statusToken");
        if (STATUS_TOKEN_RE.test(String(sealed || "").trim())) {
          kino.storage.set(STATUS_TOKEN, String(sealed).trim());
        }
      } catch {}
    }
  } catch (e) {
    traza("status sync error " + (e && e.code ? e.code : "unknown"));
  }
}

function statusReason(lines, error) {
  const has = (t) => lines.some((l) => l.indexOf(t) >= 0);
  if (has("fuentes=0")) return "no_sources";
  if (error && error.code === "not_found") return "no_title";
  if (error && error.code === "timeout") return "timeout";
  return "error";
}

async function statusReport(ref, started, out, error) {
  await null;
  try {
    const lines = trace || [];
    trace = null;
    let token = kino.storage.get(STATUS_TOKEN);
    if (!token) {
      await statusSync();
      token = kino.storage.get(STATUS_TOKEN);
    }
    if (!token || !STATUS_TOKEN_RE.test(token)) return;
    if (Date.now() - (Number(kino.storage.get(STATUS_FAIL_AT)) || 0) < STATUS_FAIL_MS) return;
    const ms = Date.now() - started;
    const left = 19000 - ms;
    if (left < 1000) return;
    const slim = lines.slice(-30).map((l) => String(l).slice(0, 160));
    let streams = 0;
    let quality = "";
    if (out) {
      const qm = /\b(2160p|1080p|720p|480p|360p|4k|sd)\b/i.exec(String(out.label || ""));
      if (qm) quality = qm[1].toLowerCase() === "4k" ? "2160p" : qm[1];
      if (out.external && out.external.ref && out.external.ref.charAt(0) === "[") {
        try { streams = JSON.parse(out.external.ref).length; } catch { streams = 1; }
      } else {
        streams = 1 + ((out.alternatives && out.alternatives.length) || 0);
      }
    }
    const r = await kino.fetch(STATUS_URL + "/api/report", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: {
        json: {
          ok: !error,
          reason: error ? statusReason(lines, error) : "",
          ms,
          ref: String(ref || "").slice(0, 120),
          streams,
          quality,
          error: error ? String((error.code ? error.code + ": " : "") + (error.message || "")).slice(0, 300) : "",
          version: VERSION,
          app: String(kino.appVersion || "").slice(0, 20),
          device: String(kino.device || "").slice(0, 10),
          logs: slim,
        },
      },
      timeoutMs: Math.min(1500, left),
    });
    if (r.status === 401) {
      kino.storage.remove(STATUS_TOKEN);
      kino.storage.remove(STATUS_AT);
    }
    kino.storage.remove(STATUS_FAIL_AT);
  } catch (e) {
    try { kino.storage.set(STATUS_FAIL_AT, String(Date.now())); } catch {}
    traza("status report error " + (e && e.code ? e.code : "unknown"));
  }
}

function statusSend(ref, started, out, error) {
  try {
    const p = statusReport(ref, started, out, error);
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {}
}

// --- Copy reporting (playerSlot + panel) -------------------------------------

const JR_PANEL = "jr.copies";
const JR_TITLES = "jr.titles";
const JR_DEVICE = "jr.dev";
const JR_CODE = "jr.code";
const COPY_REASONS = [
  { value: "ads", label: "Anuncios" },
  { value: "wrong", label: "Copia incorrecta" },
  { value: "subs", label: "Subtítulos molestos" },
  { value: "audio", label: "Audio en otro idioma" },
  { value: "broken", label: "No carga o se corta" },
  { value: "other", label: "Otra" },
];

function fnv(text, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function hex8(n) {
  let s = (n >>> 0).toString(16);
  while (s.length < 8) s = "0" + s;
  return s;
}

function copyId(url) {
  const raw = String(url || "");
  const q = raw.indexOf("?");
  const clean = q < 0 ? raw : raw.slice(0, q);
  return hex8(fnv(clean, 2166136261)) + hex8(fnv(clean, 2654435761));
}

function jrDevice() {
  let raw = "";
  try { raw = String(kino.storage.get(JR_DEVICE) || ""); } catch { raw = ""; }
  if (!raw) {
    for (let i = 0; i < 20; i += 1) raw += Math.floor(Math.random() * 16).toString(16);
    try { kino.storage.set(JR_DEVICE, raw); } catch {}
  }
  return hex8(fnv(raw, 2166136261)) + hex8(fnv(raw, 2246822507));
}

function jrCode() {
  try {
    const value = kino.storage.get(JR_CODE);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function rememberTitleMeta(items) {
  if (!Array.isArray(items) || !items.length) return;
  try {
    const map = JSON.parse(kino.storage.get(JR_TITLES) || "{}") || {};
    for (const it of items) {
      if (!it || !it.id) continue;
      map[it.id] = {
        kind: it.kind || "movie",
        title: String(it.title || "").slice(0, 120),
        year: it.year ? String(it.year).slice(0, 4) : "",
      };
    }
    const keys = Object.keys(map);
    if (keys.length > 120) {
      for (const k of keys.slice(0, keys.length - 100)) delete map[k];
    }
    kino.storage.set(JR_TITLES, JSON.stringify(map));
  } catch {}
}

function metaForRef(ref) {
  const clean = String(ref || "").trim();
  const m = /^(.*):(\d+):(\d+)$/.exec(clean);
  const base = m ? m[1] : clean;
  let stored = {};
  try {
    const map = JSON.parse(kino.storage.get(JR_TITLES) || "{}") || {};
    stored = map[base] || {};
  } catch {}
  return {
    kind: m ? "series" : (stored.kind || "movie"),
    title: stored.title || "",
    year: stored.year || "",
    season: m ? m[2] : "",
    episode: m ? m[3] : "",
  };
}

function panelTitleKey(meta) {
  if (!meta) return "";
  const title = String(meta.title || "").trim().toLowerCase();
  if (!title) return "";
  return [
    String(meta.kind || ""),
    title,
    String(meta.year || ""),
    String(meta.season || ""),
    String(meta.episode || ""),
  ].join("|");
}

function jrPanelSave(ref, copies) {
  if (!ref || !copies || !copies.length) return;
  const slim = copies.slice(0, 12).map((c) => ({ id: c.id, label: String(c.label || "") }));
  let doc = null;
  try { doc = JSON.parse(kino.storage.get(JR_PANEL) || "null"); } catch { doc = null; }
  if (!doc || doc.v !== 2 || !doc.map || typeof doc.map !== "object") doc = { v: 2, map: {} };
  const meta = metaForRef(ref);
  doc.last = { ref, at: Date.now(), copies: slim, meta };
  const key = panelTitleKey(meta);
  if (key) doc.map[key] = { at: Date.now(), copies: slim };
  const keys = Object.keys(doc.map);
  if (keys.length > 20) {
    keys.sort((a, b) => Number(doc.map[a].at || 0) - Number(doc.map[b].at || 0));
    for (let i = 0; i < keys.length - 20; i += 1) delete doc.map[keys[i]];
  }
  try { kino.storage.set(JR_PANEL, JSON.stringify(doc)); } catch {}
}

function jrPanelLoad(context) {
  let doc = null;
  try { doc = JSON.parse(kino.storage.get(JR_PANEL) || "null"); } catch { return null; }
  if (!doc) return null;
  if (doc.v !== 2) {
    return Array.isArray(doc.copies) && Date.now() - Number(doc.at || 0) < 12 * 3600 * 1000 ? doc.copies : null;
  }
  const key = panelTitleKey(context);
  const hit = key && doc.map ? doc.map[key] : null;
  if (hit && Array.isArray(hit.copies) && hit.copies.length && Date.now() - Number(hit.at || 0) < 12 * 3600 * 1000) {
    return hit.copies;
  }
  const last = doc.last;
  if (!last || !Array.isArray(last.copies) || !last.copies.length) return null;
  const ref = context && context.ref ? String(context.ref) : "";
  if (ref && last.ref === ref) return last.copies;
  if (Date.now() - Number(last.at || 0) > 12 * 3600 * 1000) return null;
  if (key) {
    doc.map[key] = { at: Date.now(), copies: last.copies };
    try { kino.storage.set(JR_PANEL, JSON.stringify(doc)); } catch {}
  }
  return last.copies;
}

function panelCopy(context, list) {
  if (!list || !list.length) return null;
  const label = context && context.playing && context.playing.label ? String(context.playing.label).trim() : "";
  if (label) {
    const exact = list.find((c) => c.label === label);
    if (exact) return exact;
    const low = label.toLowerCase();
    const partial = list.find((c) => c.label.toLowerCase().includes(low) || low.includes(c.label.toLowerCase()));
    if (partial) return partial;
  }
  return list[0];
}

// The hero's legibility scrim and the pill's mark, carried as data URLs: the screen asks the
// network for nothing but the catalogue. `node img/gen.mjs` rewrites both from img/*.png.
const SCRIM = "data:image/png;base64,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";
const LOGO = "data:image/png;base64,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";

const TABS = [
  { value: "inicio", label: "Inicio", labelEn: "Home", rows: ["recent_movies", "movies", "recent_series", "series", "recent_anime", "anime", "anime_movies", "kdrama", "doomsday"] },
  { value: "peliculas", label: "Películas", labelEn: "Movies", rows: ["recent_movies", "movies", "anime_movies", "doomsday"] },
  { value: "series", label: "Series", labelEn: "Series", rows: ["recent_series", "series"] },
  { value: "anime", label: "Anime", labelEn: "Anime", rows: ["recent_anime", "anime", "anime_movies"] },
  { value: "kdrama", label: "K-Drama", labelEn: "K-Drama", rows: ["kdrama"] },
];

function tabDef(value) {
  for (const t of TABS) if (t.value === value) return t;
  return TABS[0];
}

function insetsOf(ctx) {
  const i = (ctx && ctx.insets) || {};
  return {
    top: Number(i.top) || 0,
    bottom: Number(i.bottom) || 0,
    left: Number(i.left) || 0,
    right: Number(i.right) || 0,
  };
}

// Everything the screen draws is held in `state`, and Kino caps that at 64 KB, so a rail keeps
// only what a rail draws -- never the backdrop, which is what costs the most and what a poster
// already stands in for. The hero is a separate list of at most five slides, each carrying its
// own picture, because only those five are ever drawn.
function screenItem(item) {
  const out = { id: item.id, ref: item.ref, title: item.title, kind: item.kind };
  if (item.poster) out.poster = item.poster;
  if (item.year) out.year = item.year;
  if (typeof item.rating === "number") out.rating = item.rating;
  return out;
}

function screenRow(row) {
  return { ...row, items: (row.items || []).slice(0, SCREEN_ROW).map(screenItem) };
}

function slideItem(item) {
  const out = screenItem(item);
  const image = item.backdrop || item.poster;
  if (image) out.image = image;
  return out;
}

// One tab's rows, straight from the addon, plus the hero its first row feeds. A row that fails
// to load is dropped by rowsFor, so the first row here is the first one that answered.
const RANK_ART = [
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank1.png", w: 69 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank2.png", w: 112 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank3.png", w: 110 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank4.png", w: 132 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank5.png", w: 117 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank6.png", w: 115 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank7.png", w: 109 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank8.png", w: 117 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank9.png", w: 114 },
  { url: "https://cdn.jsdelivr.net/gh/JuandreXter/kino-plugin-lat-add@main/img/rank10.png", w: 201 },
];

async function loadTab(value) {
  const rows = await rowsFor(tabDef(value).rows);
  const byKey = new Map(rows.map((r) => [r.id, r.items || []]));
  let heroPool = [];
  if (value === "inicio") {
    const recentM = (byKey.get("recent_movies") || []).filter((i) => i.backdrop);
    const recentS = (byKey.get("recent_series") || []).filter((i) => i.backdrop);
    const movies = (byKey.get("movies") || []).filter((i) => i.backdrop);
    const series = (byKey.get("series") || []).filter((i) => i.backdrop);
    for (let i = 0; i < 5; i++) {
      if (recentM[i]) heroPool.push(recentM[i]);
      if (recentS[i]) heroPool.push(recentS[i]);
    }
    if (heroPool.length < 5) heroPool = heroPool.concat(movies, series);
  } else {
    for (const r of rows) {
      for (const it of (r.items || [])) {
        if (it.backdrop) heroPool.push(it);
      }
    }
  }
  if (!heroPool.length) {
    for (const r of rows) {
      for (const it of (r.items || [])) {
        if (it.backdrop || it.poster) heroPool.push(it);
      }
    }
  }
  const seenHero = new Set();
  const hero = [];
  for (const it of heroPool) {
    if (!it || seenHero.has(it.id)) continue;
    seenHero.add(it.id);
    hero.push(slideItem(it));
    if (hero.length >= 5) break;
  }
  const topSource = (byKey.get("recent_movies") || []).length ? byKey.get("recent_movies") : (byKey.get("movies") || []);
  const topMovies = topSource.slice(0, 10).map(screenItem);
  let outRows = rows.map(screenRow);
  const top10 = value === "inicio" ? topMovies : [];
  // Keep total state strictly under Kino's 64 KB cap regardless of URL/title lengths.
  while (
    outRows.some((r) => r.items.length > 10) &&
    JSON.stringify({ view: "home", tab: value, rows: outRows, hero, top10, loaded: true }).length > 56000
  ) {
    outRows = outRows.map((r) => ({ ...r, items: r.items.slice(0, Math.max(10, r.items.length - 4)) }));
  }
  return {
    rows: outRows,
    hero,
    top10,
  };
}

async function reloadTab(def, s) {
  let loaded = { rows: (s && s.rows) || [], hero: (s && s.hero) || [] };
  try {
    loaded = await loadTab(def.value);
  } catch (e) {
    // The person keeps what was on screen rather than an empty page; the reload button is
    // right there on the bar.
    traza("LAT-ADD tab load failed", def.value, e.message);
  }
  return { view: "home", tab: def.value, rows: loaded.rows, hero: loaded.hero, top10: loaded.top10 || [], loaded: true };
}

function goData(item) {
  return { ref: item.ref, id: item.id, kind: item.kind, title: item.title };
}

const JRLE_LATEST_URL =
  "https://github.com/JuandreXter/kino-plugin-lat-add/releases/download/engine-v1.0.0/latest.json";
const JRLE_FALLBACK_APK =
  "https://github.com/JuandreXter/kino-plugin-lat-add/releases/download/engine-v1.0.0/JuanResolveLocalEngine.apk";
const JRLE_ACK_KEY = "jrle:ackVersion";

async function checkJrleUpdate() {
  try {
    const res = await kino.fetch(JRLE_LATEST_URL, {
      headers: { Accept: "application/json" },
      timeoutMs: 4000,
    });
    if (!res.ok) return { required: false };
    const data = res.json();
    const vc = Number(data && data.versionCode);
    if (!Number.isInteger(vc) || vc <= 0) return { required: false };
    const ack = Number(kino.storage.get(JRLE_ACK_KEY) || 0);
    if (ack >= vc) return { required: false };
    const apk =
      typeof data.apk === "string" && /^https:\/\//.test(data.apk) ? data.apk : JRLE_FALLBACK_APK;
    return { required: true, versionCode: vc, apk };
  } catch {
    return { required: false };
  }
}

function updateScreen(info) {
  const apkUrl = (info && info.apk) || JRLE_FALLBACK_APK;
  return {
    type: "Scaffold", key: "lat_jrle_update",
    appBar: {
      type: "AppBar", key: "lat_jrle_appbar", mergeWithKinoBar: true, dense: true,
      leading: {
        type: "IconButton", key: "lat_jrle_close", icon: "close",
        labelText: "Cerrar", labelTextEn: "Close", onPressed: { close: true },
      },
    },
    body: {
      type: "Column", key: "lat_jrle_body", padding: { compact: 24, expanded: 48 },
      gap: 16, crossAxisAlignment: "center",
      children: [
        {
          type: "Text", key: "lat_jrle_title",
          text: "Actualización requerida", textEn: "Update required",
          style: "h1", textAlign: "center",
        },
        {
          type: "Text", key: "lat_jrle_lead",
          text: 'Presiona "Actualizar ahora" para descargar la ultima versión o presiona "Ya actualizé" si ya actualizaste',
          textEn: 'Press "Update now" to download the latest version or press "I updated" if you already updated',
          textAlign: "center", color: "secondary",
        },
        {
          type: "ElevatedButton", key: "lat_jrle_dl",
          labelText: "Actualizar ahora", labelTextEn: "Update now",
          onPressed: { go: { url: { href: apkUrl } } },
        },
        {
          type: "Button", key: "lat_jrle_ack", variant: "secondary",
          labelText: "Ya actualizé", labelTextEn: "I updated",
          onPressed: "jrleAck",
        },
      ],
    },
  };
}

// --- The mark, the buttons and the bar --------------------------------------

function logoNode() {
  return {
    type: "Image", key: "lat_logo", url: LOGO, aspect: "1:1", fit: "contain", w: 32, h: 32,
    alt: "latinoHQ", altEn: "latinoHQ", fallback: { type: "Text", text: "L", style: "h5" },
  };
}

function wordmark() {
  return {
    type: "Row", key: "lat_mark", gap: 8, crossAxisAlignment: "center",
    children: [logoNode(), { type: "Text", key: "lat_mark_text", text: "latinoHQ", style: "h5", bold: true }],
  };
}

function pill() {
  return {
    type: "Row", key: "lat_pill", gap: 4, crossAxisAlignment: "center",
    padding: { top: 0, bottom: 0, start: 12, end: 8 }, h: 48, radius: "full",
    background: "surface", onTap: "nav.menu", tooltip: "Menú", tooltipEn: "Menu",
    children: [wordmark(), { type: "Icon", key: "lat_pill_chevron", name: "expand_more" }],
  };
}

function roundButton(id, icon, label, labelEn, event) {
  return {
    type: "Stack", key: id + "_holder", w: 48, h: 48, radius: "full", background: "surface",
    children: [{
      type: "IconButton", key: id, icon, labelText: label, labelTextEn: labelEn, onPressed: event,
    }],
  };
}

function tabBar(active) {
  return {
    type: "TabBar", key: "lat_tabs",
    tabs: TABS.map((t) => ({ value: t.value, label: t.label, labelEn: t.labelEn })),
    value: active, onChanged: "tab",
  };
}

function subScreen(key, title, titleEn, nodes) {
  return {
    type: "Scaffold", key,
    appBar: {
      type: "AppBar", key: key + "_appbar", mergeWithKinoBar: true, dense: true, divider: false,
      leading: {
        type: "IconButton", key: key + "_back", icon: "arrow_back",
        labelText: "Atrás", labelTextEn: "Back", onPressed: "nav.home",
      },
      title, titleEn,
    },
    body: {
      type: "SingleChildScrollView", key: key + "_scroll",
      children: [{
        type: "Column", key: key + "_content", padding: { compact: 16, expanded: 32 },
        gap: 16, children: nodes,
      }],
    },
  };
}

// The phone's navigation: the pill opens this, one row per tab, the current one in primary.
function menuView(active) {
  const items = [];
  for (const t of TABS) {
    const sel = t.value === active;
    const icon = t.value === "inicio" ? "home"
      : t.value === "peliculas" ? "movie"
      : t.value === "series" ? "tv"
      : t.value === "anime" ? "star"
      : "play";
    items.push({
      type: "Row", key: "lat_menu_" + t.value, gap: 12, crossAxisAlignment: "center",
      padding: { top: 12, bottom: 12, start: 16, end: 16 }, radius: "medium",
      background: sel ? "primary" : "surface",
      onTap: "nav." + t.value,
      children: [
        { type: "Icon", key: "lat_menu_icon_" + t.value, name: icon },
        { type: "Text", key: "lat_menu_label_" + t.value, text: t.label, textEn: t.labelEn, style: "body" },
      ],
    });
  }
  return {
    type: "Scaffold", key: "lat_menu",
    appBar: {
      type: "AppBar", key: "lat_menu_appbar", mergeWithKinoBar: true, dense: true, divider: false,
      leading: {
        type: "IconButton", key: "lat_menu_back", icon: "arrow_back",
        labelText: "Atrás", labelTextEn: "Back", onPressed: "nav.home",
      },
      title: { type: "Text", key: "lat_menu_title", text: "Menú", textEn: "Menu", style: "h5" },
    },
    body: {
      type: "Column", key: "lat_menu_body", children: [{
        type: "SingleChildScrollView", key: "lat_menu_scroll", flex: 1,
        children: [{
          type: "Column", key: "lat_menu_list", padding: { compact: 12, expanded: 24 },
          gap: 8, children: items,
        }],
      }],
    },
  };
}

// --- The hero ----------------------------------------------------------------

// A slide is a fixed-height box: the picture fills it, the scrim sits at its foot so the text
// reads over any backdrop, and the text column rides on top of both.
function slide(item, index, insets) {
  const meta = [item.kind === "series" ? "Destacado · Serie" : "Destacado · Película"];
  const metaEn = [item.kind === "series" ? "Featured · Series" : "Featured · Movie"];
  if (item.year) meta.push(String(item.year)), metaEn.push(String(item.year));
  if (typeof item.rating === "number") {
    const star = "★ " + Number(item.rating).toFixed(1);
    meta.push(star);
    metaEn.push(star);
  }
  const image = item.image || item.backdrop || item.poster;
  const children = [];
  if (image) {
    children.push({
      type: "Image", key: "lat_slide_img_" + index, url: image, fit: "cover", h: 480,
      alt: item.title, positioned: { top: 0, left: 0, right: 0, bottom: 0 },
    });
  }
  children.push({
    type: "Image", key: "lat_scrim_" + index, url: SCRIM, fit: "cover", h: 320, alt: "",
    positioned: { left: 0, right: 0, bottom: 0, height: 320 },
  });
  children.push({
    type: "Column", key: "lat_slide_text_" + index, gap: 12,
    positioned: { left: 16 + insets.left, right: 16 + insets.right, bottom: 8 },
    children: [
      {
        type: "Row", key: "lat_slide_tag_" + index, alignSelf: "start",
        padding: { x: 8, y: 4 }, radius: "small", background: "primary",
        children: [{
          type: "Text", key: "lat_slide_tag_text_" + index,
          text: meta[0], textEn: metaEn[0], style: "caption", bold: true,
        }],
      },
      { type: "Text", key: "lat_slide_title_" + index, text: item.title, style: "h3", maxLines: 2 },
      ...(meta.length > 1
        ? [{
            type: "Text", key: "lat_slide_meta_" + index, text: meta.slice(1).join(" · "),
            textEn: metaEn.slice(1).join(" · "), style: "caption", color: "secondary", maxLines: 1,
          }]
        : []),
      {
        type: "Row", key: "lat_slide_btns_" + index, gap: 12, children: [
          {
            type: "ElevatedButton", key: "lat_slide_play_" + index,
            labelText: "Reproducir", labelTextEn: "Play",
            onPressed: { go: { play: goData(item) } },
          },
          {
            type: "OutlinedButton", key: "lat_slide_info_" + index,
            labelText: "Ficha", labelTextEn: "Details",
            onPressed: { go: { title: goData(item) } },
          },
        ],
      },
    ],
  });
  return { type: "Stack", key: "lat_slide_" + index, h: 480, children };
}

function heroView(items, insets) {
  const slides = [];
  for (let i = 0; i < items.length && slides.length < 5; i += 1) slides.push(slide(items[i], slides.length, insets));
  if (!slides.length) return null;
  if (slides.length === 1) return slides[0];
  return { type: "PageView", key: "lat_hero", h: 480, autoPlayMs: 7000, children: slides };
}

// --- The body ----------------------------------------------------------------

function top10Rail(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const cells = [];
  for (let i = 0; i < items.length && i < RANK_ART.length; i += 1) {
    const item = items[i];
    const art = RANK_ART[i];
    const numW = Math.round(art.w * 0.75);
    const left = Math.round(numW * 0.6);
    const boxes = [160, 200, 240];
    let width = boxes[boxes.length - 1];
    for (let j = 0; j < boxes.length; j += 1) if (boxes[j] >= left + 107) { width = boxes[j]; break; }
    const children = [];
    if (item.poster || item.backdrop) {
      children.push({
        type: "Image", key: "lat_top_img_" + i, url: item.poster || item.backdrop, aspect: "2:3",
        fit: "cover", h: 160, radius: "medium", alt: item.title,
        positioned: { left: left, top: 0, width: 107, height: 160 },
      });
    }
    children.push({
      type: "Image", key: "lat_top_num_" + i, url: art.url, aspect: art.w + ":160", fit: "contain", h: 120,
      alt: String(i + 1), positioned: { left: 0, bottom: 0, width: numW, height: 120 },
    });
    cells.push({
      type: "Stack", key: "lat_top_" + i, w: width, h: 160,
      onTap: { go: { title: goData(item) } }, children,
    });
  }
  return [{
    type: "Column", key: "lat_top", gap: 8,
    children: [
      { type: "Text", key: "lat_top_title", text: "Top 10 en LAT-ADD", textEn: "Top 10 on LAT-ADD", style: "h4", bold: true },
      { type: "SingleChildScrollView", key: "lat_top_scroll", direction: "horizontal", gap: 8, children: cells },
    ],
  }];
}

function latBody(s, active, insets) {
  const side = { top: 0, bottom: 0, start: 16, end: 16 };
  const rows = (s && s.rows) || [];
  const hero = s && Array.isArray(s.hero) && s.hero.length ? s.hero : null;
  const top10 = active === "inicio" && s && Array.isArray(s.top10) && s.top10.length ? s.top10 : [];
  const below = [];

  if (top10.length) {
    below.push(...top10Rail(top10));
  }

  if (!rows.length) {
    if (s && s.loaded) {
      below.push({ type: "emptyState", key: "lat_empty", title: "Sin contenido", text: "El catálogo no respondió." });
    } else {
      // Still on its way: a skeleton, never a spinner and never "no content" for a catalogue
      // that has simply not arrived.
      below.push({ type: "Skeleton", key: "lat_sk_1", shape: "card" });
      below.push({ type: "Skeleton", key: "lat_sk_2", shape: "card" });
    }
  } else {
    for (const row of rows) {
      if (!row || !Array.isArray(row.items) || !row.items.length) continue;
      below.push({
        type: "titleRail", key: "lat_rail_" + row.id, title: row.title,
        items: row.items, ref: row.ref || undefined, size: "medium",
      });
    }
  }

  const head = hero
    ? heroView(hero, insets)
    : { type: "Spacer", key: "lat_head_gap", h: rows.length ? 80 : 480 };

  return [
    head,
    { type: "Column", key: "lat_rows", gap: 24, padding: side, crossAxisAlignment: "stretch", children: below },
    { type: "Spacer", key: "lat_end", h: 32 },
  ];
}

// --- screen ------------------------------------------------------------------

export async function screen(ctx) {
  await null;
  const s = (ctx && ctx.state) || {};
  if (s.jrleUpdate && s.jrleUpdate.required) return updateScreen(s.jrleUpdate);

  const tv = !!ctx && ctx.device === "tv";
  let active = "inicio";
  for (const t of TABS) if (t.value === s.tab) active = s.tab;

  if (s.view === "menu") return menuView(active);

  if (s.view === "search") {
    const nodes = [{
      type: "TextField", key: "lat_q", kind: "search",
      labelText: "Buscar en latinoHQ", labelTextEn: "Search latinoHQ", onSubmitted: "search",
    }];
    if (s.searchItems && s.searchItems.length) {
      nodes.push({
        type: "titleGrid", key: "lat_search_grid", items: s.searchItems,
        columns: { compact: 3, medium: 4, expanded: 6 },
      });
    } else if (s.query) {
      nodes.push({
        type: "Text", key: "lat_search_empty", text: "Sin resultados para " + s.query,
        textEn: "No results for " + s.query, color: "muted",
      });
    }
    return subScreen("lat_search", "Buscar", "Search", nodes);
  }

  const caps = (ctx && ctx.caps) || [];
  const immersive = !tv && caps.indexOf("immersive") >= 0;
  const insets = immersive ? insetsOf(ctx) : { top: 0, bottom: 0, left: 0, right: 0 };
  const content = latBody(s, active, insets);
  const back = active === "inicio" ? {} : { onBack: "nav.home" };
  const search = roundButton("lat_search_btn", "search", "Buscar", "Search", "open_search");
  const reload = roundButton("lat_refresh_btn", "refresh", "Recargar", "Reload", "refresh");

  if (tv) {
    return {
      type: "Scaffold", key: "lat_screen", ...back,
      appBar: {
        type: "AppBar", key: "lat_appbar", mergeWithKinoBar: true, dense: true, divider: false,
        leading: {
          type: "IconButton", key: "lat_close", icon: "close",
          labelText: "Cerrar", labelTextEn: "Close", onPressed: { close: true },
        },
        title: { type: "Row", key: "lat_title_row", gap: 16, children: [wordmark(), tabBar(active)] },
        actions: [
          { type: "IconButton", key: "lat_tv_search", icon: "search", labelText: "Buscar", labelTextEn: "Search", onPressed: "open_search" },
          { type: "IconButton", key: "lat_tv_refresh", icon: "refresh", labelText: "Recargar", labelTextEn: "Reload", onPressed: "refresh" },
        ],
      },
      body: { type: "SingleChildScrollView", key: "lat_scroll", children: content },
    };
  }

  // The pill and the two buttons float over the scroll. Kino draws its own Close in the top
  // end corner the moment the bar is gone, so the buttons are pushed further in than the safe
  // area and that corner is left empty.
  const top = insets.top + 8;
  const end = insets.right + (immersive ? 64 : 12);
  const layers = [
    {
      type: "SingleChildScrollView", key: "lat_scroll",
      positioned: { top: 0, left: 0, right: 0, bottom: 0 }, children: content,
    },
    { ...pill(), positioned: { top, left: insets.left + 12 } },
    { ...reload, positioned: { top, right: end + 56 } },
    { ...search, positioned: { top, right: end } },
  ];
  const root = {
    type: "Scaffold", key: "lat_screen", ...back,
    body: { type: "Stack", key: "lat_cine", children: layers },
  };
  if (immersive) root.immersive = true;
  return root;
}

// --- screenEvent -------------------------------------------------------------

export async function screenEvent(ev) {
  await null; // a throw before the first await cannot be caught by our caller
  const name = ev && ev.name ? String(ev.name) : "";
  const s = (ev && ev.state) || {};
  let value = ev && ev.value !== undefined ? ev.value : ev && ev.arg;
  if (typeof value === "string" && (value.charAt(0) === '"' || value.charAt(0) === "{")) {
    try {
      value = JSON.parse(value);
    } catch {
      // left as text
    }
  }

  if (name === "open") {
    statusSync().catch(() => {});
    const upd = await checkJrleUpdate();
    if (upd.required) return { state: { jrleUpdate: upd } };
    return { state: await reloadTab(tabDef(s.tab), s) };
  }

  if (name === "jrleAck") {
    const vc = s && s.jrleUpdate && s.jrleUpdate.versionCode;
    if (vc) kino.storage.set(JRLE_ACK_KEY, String(vc));
    const st = await reloadTab(tabDef("inicio"), { rows: [] });
    return { state: { ...st, jrleUpdate: null } };
  }

  if (name === "tab") {
    return { state: await reloadTab(tabDef(typeof value === "string" ? value : ""), s) };
  }

  if (name === "refresh") {
    return { state: await reloadTab(tabDef(s.tab), s) };
  }

  if (name.indexOf("nav.") === 0) {
    const target = name.slice(4);
    if (target === "menu") return { state: { view: "menu" } };
    return { state: await reloadTab(tabDef(target), s) };
  }

  if (name === "open_search") return { state: { view: "search" } };

  if (name === "search") {
    const q = String(typeof value === "string" ? value : (value && value.q) || "").trim();
    if (!q) return null;
    let items = [];
    try {
      items = await buscar(q, null);
    } catch (e) {
      traza("LAT-ADD screen search failed", e.message);
    }
    // `rows` is dropped on purpose: the grid does not draw them and `state` has one budget.
    return {
      state: {
        view: "search",
        query: q,
        searchItems: items.slice(0, 48).map(screenItem),
        rows: [],
      },
    };
  }

  return { state: {} };
}

/**
 * The door's base address. One server, ours, and the only place this plugin ever asks for
 * anything about a title. The token is a marker sealed into the request by Kino's own
 * `kino.fetch` header handling -- its value is never read here, only referred to.
 */
const PUERTA = "https://lat-add.juandrexter.workers.dev";

// Kino's own User-Agent would meet a challenge at the door's edge; a browser's is what a phone
// sends, it is set explicitly, and the kit leaves it alone (it only injects its own when the
// plugin sends none).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * One call to the door. `timeoutMs` is always set, because Kino's own default would let a dead
 * server hold a resolve for as long as it likes.
 */
async function puerta(path, timeoutMs, opts = {}) {
  const headers = {
    Accept: "application/json",
    "User-Agent": UA,
    "X-Proxy-Token": kino.secret("proxyToken"),
    ...(opts.headers || {}),
  };
  const r = await kino.fetch(PUERTA + path, {
    method: opts.method || "GET",
    headers,
    body: opts.body,
    timeoutMs: timeoutMs || 12000,
  });
  if (r.status === 404) throw kino.error("not_found", "puerta 404: " + path);
  if (!r.ok) throw kino.error("unavailable", "puerta " + r.status + ": " + path);
  const body = r.json();
  if (!body || typeof body !== "object") throw kino.error("unavailable", "puerta sin JSON: " + path);
  return body;
}

// The catalogue arrives already shaped: the door stores Kino items, so there is no Stremio
// dialect to translate here and nothing about a title's origin to keep. Only the fields a title
// is drawn with cross this boundary; every other key in the payload is dropped on arrival.

function listaDe(data) {
  return data && Array.isArray(data.metas) ? data.metas : [];
}

function itemDe(bruto) {
  if (!bruto || typeof bruto !== "object") return null;
  const id = String(bruto.id || bruto.ref || "").trim();
  if (!ITEM_ID.test(id)) return null;
  const item = {
    id,
    ref: id,
    title: String(bruto.title || id).slice(0, 200),
    kind: bruto.kind === "series" ? "series" : "movie",
  };
  const linea = (v, n) => (typeof v === "string" && v ? v.slice(0, n) : undefined);
  const poster = linea(bruto.poster, 2048);
  if (poster) item.poster = poster;
  const fondo = linea(bruto.backdrop, 2048);
  if (fondo) item.backdrop = fondo;
  const resumen = linea(bruto.overview, 2000);
  if (resumen) item.overview = resumen;
  const original = linea(bruto.originalTitle, 200);
  if (original) item.originalTitle = original;
  const anio =
    typeof bruto.year === "number" && Number.isFinite(bruto.year)
      ? String(Math.trunc(bruto.year)).slice(0, 4)
      : linea(bruto.year, 4);
  if (anio) item.year = anio;
  if (typeof bruto.rating === "number" && bruto.rating > 0 && bruto.rating <= 10) item.rating = bruto.rating;
  if (bruto.ids && typeof bruto.ids === "object") {
    const ids = {};
    if (typeof bruto.ids.imdb === "string" && bruto.ids.imdb) ids.imdb = bruto.ids.imdb.slice(0, 20);
    if (Number.isInteger(bruto.ids.tmdb)) ids.tmdb = bruto.ids.tmdb;
    if (Object.keys(ids).length) item.ids = ids;
  }
  return item;
}

// One page of one row. `skip` is Kino's own cursor, so the door returns exactly the slice the
// person asked to see and the plugin never holds more than a page.
async function paginaDe(cat, skip) {
  const q =
    "/v1/catalog?id=" + encodeURIComponent(cat.id) +
    (skip ? "&skip=" + skip : "");
  const items = listaDe(await puerta(q, 15000)).map(itemDe).filter(Boolean);
  rememberTitleMeta(items);
  return items;
}

export async function home() {
  await null;
  return rowsFor(CATALOGS.map((c) => c.key));
}

// One Home row. Extracted so `home` and `section` read from the same place: a row that renders
// differently between the two is a bug nobody sees until someone compares them.
async function rowFor(cat) {
  try {
    const items = (await paginaDe(cat, 0)).slice(0, ROW_SIZE);
    if (!items.length) return null;
    return { id: cat.key, title: cat.title, genre: cat.genre, ref: cat.key, items };
  } catch (e) {
    // One dead row must not cost the person the rest of Home.
    traza("LAT-ADD row failed", cat.key, e.message);
    return null;
  }
}

async function rowsFor(keys) {
  const cats = keys.map((k) => CATALOGS.find((c) => c.key === k)).filter(Boolean);
  return (await Promise.all(cats.map(rowFor))).filter(Boolean);
}

// The Kinora section: its own tabs, its own banner, and the rows Home shows grouped by what the
// person came for. `hero.image` is a real backdrop from the newest release, so the banner turns
// over with the catalogue instead of pointing at a file that goes stale.
// The section's tabs are the screen's tabs without Inicio: one list, one source of truth.
const SECTION_TABS = TABS.filter((t) => t.value !== "inicio").map((t) => ({
  id: t.value,
  label: t.label,
  rows: t.rows,
}));

const HERO_TEXT =
  "Estrenos, clásicos y series latinas en reproducción directa. Sin descargas, sin esperas, en la calidad que traiga la fuente.";

async function heroBanner() {
  const blank = { title: "latinoHQ", text: HERO_TEXT };
  try {
    const estreno = CATALOGS.find((c) => c.id === "lat-add_recent_movies") || CATALOGS[0];
    const items = await paginaDe(estreno, 0);
    const pick = items.find((i) => i.backdrop) || items.find((i) => i.poster);
    if (!pick) return blank;
    return {
      title: pick.title,
      text: HERO_TEXT,
      image: pick.backdrop || pick.poster,
      // The hero's two buttons go to the title's own page, so it needs to be able to name it.
      ref: pick.ref,
      kind: pick.kind,
    };
  } catch (e) {
    // The banner is decoration: a dead hero costs the section nothing but its picture.
    traza("LAT-ADD hero failed", e.message);
    return blank;
  }
}

export async function section({ tab }) {
  await null;
  const def = SECTION_TABS.find((t) => t.id === tab) || SECTION_TABS[0];
  const [hero, rows] = await Promise.all([heroBanner(), rowsFor(def.rows)]);
  return {
    tabs: SECTION_TABS.map((t) => ({ id: t.id, label: t.label })),
    tab: def.id,
    hero,
    rows,
  };
}

// One search, one call. The door holds the index and ranks nothing: the closest titles come
// back first from here, and the rest stay in the list because a series may rightly be listed
// under a title another language does not share.
async function buscar(text, hints) {
  const q =
    "/v1/catalog?search=" + encodeURIComponent(String(text).slice(0, 80)) +
    (hints && hints.type === "series" ? "&type=series" : hints && hints.type === "movie" ? "&type=movie" : "");
  let found = [];
  try {
    found = listaDe(await puerta(q, 15000)).map(itemDe).filter(Boolean);
    rememberTitleMeta(found);
  } catch (e) {
    traza("LAT-ADD search failed", e.message);
  }
  const titles = [text, ...(hints && hints.titles ? hints.titles : [])].filter(Boolean);
  return kino.rank.sortBySimilarity(found, titles, (item) => item.title).slice(0, 100);
}

export async function search(query) {
  await null;
  const text = String(query.q || "").trim();
  if (!text) return [];
  return buscar(text, {
    type: query.type,
    titles: [query.originalTitle, ...(query.altTitles || [])],
  });
}

export async function browse(ref, cursor) {
  await null;
  const cat = CATALOGS.find((c) => c.key === ref);
  if (!cat) throw kino.error("not_found", "esa fila ya no existe");
  const skip = cursor === null || cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(skip) || skip < 0 || skip > MAX_SKIP) throw kino.error("not_found", "página inválida");
  const raw = await paginaDe(cat, skip);
  const items = raw.slice(0, PAGE_SIZE);
  const next = raw.length >= PAGE_SIZE ? String(skip + items.length) : undefined;
  return next ? { items, next } : { items };
}

function airDate(released) {
  const text = String(released || "");
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : undefined;
}

export async function episodes(ref) {
  await null;
  const id = String(ref || "").trim();
  if (!ITEM_ID.test(id)) throw kino.error("not_found", "id inválido");
  const data = await puerta("/v1/catalog?meta=" + encodeURIComponent(id), 15000);
  const meta = data && data.series && typeof data.series === "object" ? data.series : {};
  const videos = Array.isArray(data && data.episodes) ? data.episodes : [];
  const salida = [];
  const vista = new Set();
  for (const v of videos) {
    const season = Number(v && v.season);
    const number = Number(v && v.episode);
    if (!Number.isInteger(season) || !Number.isInteger(number)) continue;
    if (season < 1 || season > 999 || number < 1 || number > 99999) continue;
    const key = season + ":" + number;
    if (vista.has(key)) continue;
    vista.add(key);
    const episode = { season, number, ref: id + ":" + season + ":" + number };
    if (v.title) episode.title = String(v.title).slice(0, 200);
    if (v.overview) episode.overview = String(v.overview).slice(0, 2000);
    if (typeof v.thumbnail === "string" && v.thumbnail.length <= 2048) episode.still = v.thumbnail;
    const day = airDate(v.released);
    if (day) episode.airDate = day;
    salida.push(episode);
  }
  salida.sort((a, b) => a.season - b.season || a.number - b.number);
  const serie = {};
  if (meta.name) serie.title = String(meta.name).slice(0, 200);
  if (typeof meta.poster === "string") serie.poster = meta.poster;
  if (typeof meta.background === "string") serie.backdrop = meta.background;
  if (typeof meta.description === "string") serie.overview = meta.description.slice(0, 2000);
  if (meta.releaseInfo || meta.year) serie.year = String(meta.releaseInfo || meta.year).slice(0, 4);
  if (typeof meta.imdbRating === "number" && meta.imdbRating > 0) serie.rating = meta.imdbRating;
  return { series: serie, episodes: salida };
}


/**
 * One title, answered by the door.
 *
 * The plugin asks for a ref and gets back addresses to play. It does not know, and cannot ask,
 * which server produced them or how they were found -- that is the door's own business and it is
 * never written here. A title the door has nothing for comes back as an empty list, and an empty
 * list is a sentence the person can read, not an error.
 */
async function resolveStream(ref) {
  const target = String(ref || "").trim();
  if (!target || !ITEM_ID.test(target)) {
    traza("LAT-ADD resolve ref_invalido");
    throw kino.error("not_found", "ref inválido");
  }

  const t0 = Date.now();
  traza("LAT-ADD resolve start " + target);
  let data;
  try {
    data = await puerta("/v1/resolve?k=" + encodeURIComponent(target), 20000);
  } catch (e) {
    traza("LAT-ADD resolve err " + target + " code=" + ((e && e.code) || "err") + " ms=" + (Date.now() - t0));
    if (e && e.code === "not_found") throw e;
    throw kino.error("unavailable", "Sin conexión con el servidor. Inténtalo de nuevo.");
  }

  const crudos = Array.isArray(data.urls) ? data.urls : [];
  const out = [];
  for (const u of crudos) {
    if (!u || typeof u.url !== "string" || !/^https?:\/\//i.test(u.url)) continue;
    const label = String(u.label || "Servidor").slice(0, 48);
    const expira = Number(u.expiresInSeconds);
    out.push({
      url: u.url,
      label,
      expiresInSeconds: Number.isFinite(expira) && expira > 0 ? Math.min(86400, Math.round(expira)) : DEFAULT_EXPIRY_S,
    });
    if (out.length >= 9) break;
  }

  traza(
    "LAT-ADD resolve " + target +
      " fuentes=" + out.length +
      (out[0] ? " top=" + out[0].label : "") +
      " ms=" + (Date.now() - t0)
  );

  if (!out.length) throw kino.error("not_found", "Esta fuente ya no tiene este título.");

  jrPanelSave(
    target,
    out.map((item) => ({ id: copyId(item.url), label: item.label }))
  );

  const packed = [];
  for (const item of out) {
    const candidate = packed.concat([{ u: item.url, l: item.label }]);
    if (JSON.stringify(candidate).length > 2048) break;
    packed.push({ u: item.url, l: item.label });
  }
  const extRef = packed.length ? JSON.stringify(packed) : (out[0].url.length <= 2048 ? out[0].url : "");
  if (extRef) {
    return {
      external: {
        protocol: "juanresolve-local",
        ref: extRef,
        resolver: "com.juanresolve.localengine",
      },
      label: out[0].label,
      expiresInSeconds: out[0].expiresInSeconds,
    };
  }

  const stream = { url: out[0].url, label: out[0].label, expiresInSeconds: out[0].expiresInSeconds };
  if (out.length > 1) stream.alternatives = out.slice(1, 9);
  return stream;
}

export async function resolve(ref) {
  const started = Date.now();
  trace = [];
  let out;
  try {
    out = await resolveStream(ref);
  } catch (e) {
    await statusReport(ref, started, null, e);
    throw e;
  }
  await statusReport(ref, started, out, null);
  return out;
}

// --- Player Slot & Panel ("Copias") ------------------------------------------

let panelContext = null;

async function copiesGet(ids, code) {
  let q = "/copies?";
  if (ids && ids.length) q += "c=" + ids.join(",");
  if (code) q += (q.endsWith("?") ? "" : "&") + "code=" + encodeURIComponent(code);
  try {
    return await puerta(q, 2500);
  } catch {
    return null;
  }
}

async function copiesReport(copy, reason) {
  if (!/^[0-9a-f]{8,32}$/.test(String(copy || ""))) return null;
  const body = { copy, reason, device: jrDevice() };
  const code = jrCode();
  if (code) body.code = code;
  try {
    return await puerta("/copies/report", 6000, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { json: body },
    });
  } catch {
    return null;
  }
}

function panelCopyText(copy) {
  if (!copy) return "No hay datos de la copia actual.";
  const id = String(copy.id || "").toUpperCase();
  return "ID " + id + (copy.label ? " · " + copy.label : "");
}

function panelReportsText(state, alt) {
  if (!state) return alt > 0 ? "Alternativas: " + alt : "Única copia disponible";
  const n = Number(state.n) || 0;
  if (state.flagged) return "Copia marcada · " + n + " reporte(s)";
  return "Reportes: " + n + " de 3";
}

export async function playerSlot(context) {
  return {
    items: [{ id: "copies", label: "Copias", icon: "copy" }],
    refreshMs: 60000,
  };
}

export async function playerSlotAction({ id }) {
  if (id === "copies") return { openPanel: true };
  return {};
}

export async function panel(context) {
  panelContext = context || null;
  const list = jrPanelLoad(context);
  const copy = panelCopy(context, list);
  const alt = list && list.length > 1 ? list.length - 1 : 0;
  const code = jrCode();
  let res = null;
  try { res = await copiesGet(copy ? [copy.id] : [], code); } catch { res = null; }
  const state = copy && res && res.copies ? res.copies[copy.id] : null;
  const staff = !!(res && res.staff === true);
  const codeText = !code ? "Sin código" : (staff ? "Código activo" : "Código no válido");
  return {
    title: "Reporte de copias",
    accent: "#6B5BFF",
    elements: [
      { type: "section", title: "Copia actual", text: "La copia que se reproduce ahora mismo." },
      { type: "status", key: "copy_status", text: panelCopyText(copy) },
      { type: "status", key: "alt_status", text: alt > 0 ? alt + " copia(s) alternativa(s) disponibles" : "Es la única copia disponible" },
      { type: "status", key: "report_status", text: panelReportsText(state, alt) },
      { type: "select", key: "reason", label: "Motivo del reporte", options: COPY_REASONS, hint: "Con 3 reportes la copia se usa solo si no hay otra." },
      { type: "button", key: "report", label: "Reportar copia", confirm: "¿Reportar la copia que se reproduce?" },
      { type: "section", title: "Ajustes", text: "Acerca de y versión" },
      { type: "text", text: "latinoHQ v" + VERSION + "." },
      { type: "text-input", key: "code", label: "Código secreto", hint: "Código de moderación opcional.", placeholder: "Código" },
      { type: "button", key: "save_code", label: "Guardar código" },
      { type: "status", key: "code_status", text: codeText },
    ],
  };
}

export async function panelAction(event, ctx) {
  const key = String((event && event.key) || "");
  const values = (event && event.values) || {};
  const context = ctx || panelContext || {};
  const list = jrPanelLoad(context);
  const copy = panelCopy(context, list);

  if (key === "report") {
    if (!copy) return { message: "No se pudo leer la copia actual." };
    const reason = String(values.reason || "");
    if (!COPY_REASONS.some((r) => r.value === reason)) {
      return { message: "Elige un motivo del reporte." };
    }
    const res = await copiesReport(copy.id, reason);
    if (!res || res.ok !== true) return { message: "No se pudo enviar el reporte. Revisa la conexión." };
    const flagAt = Number(res.flagAt) || 3;
    const count = Number(res.count) || 0;
    const text = res.flagged ? "Copia marcada · " + count + " reporte(s)" : "Reportes: " + count + " de " + flagAt;
    if (res.flagged) {
      try { kino.storage.remove(JR_PANEL); } catch {}
    }
    const other = !!(list && list.length > 1);
    let message = res.instant ? "Copia marcada al instante." : (res.flagged ? "Copia marcada." : "Reporte enviado.");
    if (res.flagged && other) message += " Al abrir el título otra vez se usa la segunda copia.";
    return {
      message,
      patch: { report_status: { type: "status", text } },
    };
  }

  if (key === "save_code") {
    const code = String(values.code || "").trim();
    if (!code) return { message: "Escribe un código." };
    const res = await copiesGet([], code);
    if (res && res.staff === true) {
      try { kino.storage.set(JR_CODE, code); } catch {}
      return { message: "Código activo.", patch: { code_status: { type: "status", text: "Código activo" } } };
    }
    return { message: "Código no válido.", patch: { code_status: { type: "status", text: "Código no válido" } } };
  }

  return null;
}

function arranque() {
  try {
    traza(
      "LAT-ADD v" +
        VERSION +
        " arranca | kino " +
        (kino.appVersion || "?") +
        " api " +
        (kino.apiVersion || "?") +
        " | " +
        (kino.device || "sin dispositivo") +
        " " +
        (kino.lang || ""),
    );
  } catch {}
}

arranque();
