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
const VERSION = "3.3.11";

const TRAZAS_MAX = 100;
const TRAZA_MAX = 300;
let trace = null;

function pushTrace(lines, ...args) {
  try {
    const linea = args
      .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
      .join(" ")
      .slice(0, TRAZA_MAX);
    if (!linea) return;
    if (Array.isArray(lines) && lines.length < TRAZAS_MAX) {
      lines.push(linea);
    } else if (trace && trace.length < TRAZAS_MAX) {
      trace.push(linea);
    }
  } catch {}
  try {
    kino.log(...args);
  } catch {}
}

function traza(...args) {
  pushTrace(null, ...args);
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
  if (has("ref_invalido")) return "no_title";
  if (error && error.code === "not_found") return "no_title";
  if (error && error.code === "timeout") return "timeout";
  return "error";
}

function sanitizeTraceLine(line) {
  return String(line || "")
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1?***")
    .replace(/\b(st|jr)_[0-9a-f]{16,}\b/gi, "$1_***")
    .slice(0, TRAZA_MAX);
}

async function statusReport(ref, started, out, error, linesArg) {
  await null;
  try {
    const lines = Array.isArray(linesArg) ? linesArg : (trace || []);
    if (!Array.isArray(linesArg)) trace = null;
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
    const slim = lines.slice(-TRAZAS_MAX).map(sanitizeTraceLine).filter(Boolean);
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
      timeoutMs: Math.min(2500, left),
    });
    if (r.status === 401) {
      kino.storage.remove(STATUS_TOKEN);
      kino.storage.remove(STATUS_AT);
    }
    if (r.ok) {
      kino.storage.remove(STATUS_FAIL_AT);
    } else {
      try { kino.storage.set(STATUS_FAIL_AT, String(Date.now())); } catch {}
      traza("status report http " + r.status);
    }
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
const SCRIM = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAACAAAAACACAYAAACf+ImPAAAF9UlEQVR42u3aYWcQAABF0RGRKSLGiBkRMcZEREREImLEGDPGiBgZMUbEyIgYMSYiIsaYiIgYkRgRMTIiRozIaN7PeJwP5/6KOzB4engAAAAAAAAAAOiWnAAAAAAAAAAAumUAOAkAAAAAAAAAdMsAcAoAAAAAAAAA6JYBYBAAAAAAAAAA6JYB4AwAAAAAAAAA0C0DwFkAAAAAAAAAoFsGgHMAAAAAAAAAQLcMAEMAAAAAAAAAQLcMAMMAAAAAAAAAQLcMAOcBAAAAAAAAgG4ZAEYAAAAAAAAAgG4ZAEYBAAAAAAAAgG4ZAC4AAAAAAAAAAN0yAFwEAAAAAAAAALplALgEAAAAAAAAAHTLADAGAAAAAAAAAHTLADAOAAAAAAAAAHTLADABAAAAAAAAAHTLAHAZAAAAAAAAAOiWAeAKAAAAAAAAANAtA8BVAAAAAAAAAKBbBoBrAAAAAAAAAEC3DADXAQAAAAAAAIBuGQBuAAAAAAAAAADdMgDcBAAAAAAAAAC6ZQC4BQAAAAAAAAB0ywBwGwAAAAAAAADolgHgDgAAAAAAAADQLQPAXQAAAAAAAACgWwaASQAAAAAAAACgWwaAewAAAAAAAABAtwwAUwAAAAAAAABAtwwA0wAAAAAAAABAtwwAMwAAAAAAAABAtwwAswAAAAAAAABAtwwAcwAAAAAAAABAtwwA8wAAAAAAAABAtwwA9wEAAAAAAACAbhkAHgAAAAAAAAAA3TIALAAAAAAAAAAA3TIAPAQAAAAAAAAAumUAWAQAAAAAAAAAumUAeAQAAAAAAAAAdMsAsAQAAAAAAAAAdMsAsAwAAAAAAAAAdMsA8BgAAAAAAAAA6JYB4AkAAAAAAAAA0C0DwAoAAAAAAAAA0C0DwFMAAAAAAAAAoFsGgFUAAAAAAAAAoFsGgGcAAAAAAAAAQLcMAM8BAAAAAAAAgG4ZANYAAAAAAAAAgG4ZAF4AAAAAAAAAAN0yAKwDAAAAAAAAAN0yAGwAAAAAAAAAAN0yALwEAAAAAAAAALplAHgFAAAAAAAAAHTLAPAaAAAAAAAAAOiWAeANAAAAAAAAANAtA8BbAAAAAAAAAKBbBoBNAAAAAAAAAKBbBoAtAAAAAAAAAKBbBoBtAAAAAAAAAKBbBoB3AAAAAAAAAEC3DADvAQAAAAAAAIBuGQA+AAAAAAAAAADdMgB8BAAAAAAAAAC6ZQD4BAAAAAAAAAB0ywCwAwAAAAAAAAB0ywDwGQAAAAAAAADolgHgCwAAAAAAAADQLQPAVwAAAAAAAACgWwaAXQAAAAAAAACgWwaAbwAAAAAAAABAtwwA3wEAAAAAAACAbhkAfgAAAAAAAAAA3TIA7AEAAAAAAAAA3TIA/AQAAAAAAAAAumUA2AcAAAAAAAAAumUA+AUAAAAAAAAAdMsA8BsAAAAAAAAA6JYB4AAAAAAAAAAA6JYB4A8AAAAAAAAA0C0DwCEAAAAAAAAA0C0DwF8AAAAAAAAAoFsGgH8AAAAAAAAAQLcMAEcAAAAAAAAAQLcMAP8BAAAAAAAAgG4GAAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAMAAAAAAAAAAAAAYAAAAAAAAAAAAAwAAAAAAAAAAYAAAAAAAAAAAAAMAAAAAAAAAAGAAAAAAAAAAAAAMAAAAAAAAAACAAQAAAAAAAAAADAAAAAAAAAAAgAEAAAAAAAAAADAAAAAAAAAAAAAGAAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAMAAAAAAAAAAAAAYAAAAAAAAAAAAAwAAAAAAAAAAYAAAAAAAAAAAAAMAAAAAAAAAAGAAAAAAAAAAAAAMAAAAAAAAAACAAQAAAAAAAAAADAAAAAAAAAAAgAEAAAAAAAAAADAAAAAAAAAAAAAGAAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAwAAAAAAAAAAAABgAAAAAAAAAAMAAAAAAAAAAAAD0OgbiC/p0TuECPQAAAABJRU5ErkJggg==";
const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAACcUlEQVR42u2dLU/EQBCG+xP6E+4n1dfUoGoQKASpIMFx2FMnzkJOERyXoBAkDQaBORIkIafADmmymzTkPnpcu7O7PJO8uun7tDs7u91OkhwQZS5pmUtW5lKVuSzKXOoyF4lYtbnPytx3mmiEufg8crO7qvEhc2n8EtPXajkYiDKXkXn1MHq3Gp9GfZpflLmsMHYvNX4VfZg/xsyDND7E/CkG9qIpT35Ib4IZ8zGtfxVdZzsk3OES82gXAKaaA09RdxVZmDS8sk0AqHAdVcw8/b69BSysuV/A+72kjCnulTL8+DAMmc0FDHGvirm/DzXBP9hG9HZ70wLADCUBAAAAAAAAAIAZAAAAAgAAvNHri8jZMQDUZOPxQeTkCABqAJr4/hK5vYkTRBAAbHx+iMwmAFADYOP9TeTqHABqAGw8P4WfqIMGYOP+Ltz8EAWAdqIGgBKAUBN1dABsNIVcCIk6WgDtQs7nRB09ABu+FnL/BoBN1NczAKgBaCfqySUA1AC0E/XFKQDUAPiQqAGgvOIKgDUgXBZyANiSqF0UcgAAAEMQAEjCTEMpxCjEWIpgMQ4ALEezIQMAtiTZlAcAn6XwYRYA+DSRj3MBwOfpHNDgiBJHlDikxzFVACAAAAABAAAIAABAAwDgv6E6qvlzrq4W/DtaVxV/T9dVRv8AXaV00NDTnB4yPgw/dFFS0ZI+Yr49/XTSczz3p5ekiladOm3TTXUwFfQT1tOYjtp6mtJTPqQnf0NOIDHvn3CLpK8wsyOmqB2nmp1mO38EkVExb65wtxZZA4BgAc8srDkzfg2I1MCozKsX+/Zmbe6zMvedJkTY8QOxOn7pOf2h1QAAAABJRU5ErkJggg==";
// Rendered glass assets for the phone bar and the top fade; `node img/gen.mjs` rewrites them.
const TOP_FADE = "data:image/png;base64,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";
const NAV_GLASS = "data:image/png;base64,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";
const NAV_GLOW = "data:image/png;base64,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";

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

function screenRow(row, art) {
  const items = (row.items || []).slice(0, SCREEN_ROW).map((item) => {
    const out = screenItem(item);
    // A small backdrop budget lets the TV hero follow the focused card; the state stays
    // well under Kino's 64 KB cap because loadTab measures the whole tree before saving.
    const image = art && art.get(item.id);
    if (image) out.backdrop = image;
    return out;
  });
  return { ...row, items };
}

const ART_BUDGET = 9000;

function artMap(rows) {
  const map = new Map();
  let left = ART_BUDGET;
  for (const row of rows) {
    for (const item of (row && row.items) || []) {
      if (!item || !item.id || map.has(item.id)) continue;
      const image = item.backdrop;
      if (typeof image !== "string" || image.length > left) continue;
      map.set(item.id, image);
      left -= image.length;
    }
  }
  return map;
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
  const art = artMap(rows);
  const topSource = (byKey.get("recent_movies") || []).length ? byKey.get("recent_movies") : (byKey.get("movies") || []);
  const topMovies = topSource.slice(0, 10).map((item) => {
    const out = screenItem(item);
    const image = art.get(item.id);
    if (image) out.backdrop = image;
    return out;
  });
  let outRows = rows.map((row) => screenRow(row, art));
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
            type: "Button", variant: "secondary", key: "lat_slide_info_" + index,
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

function top10Rail(items, withFocus) {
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
      onTap: { go: { title: goData(item) } },
      ...(withFocus ? { focusData: focusDataOf(item) } : {}), children,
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

// --- Phone: own glass navigation bar -----------------------------------------

const NAV_ITEMS = TABS.map((t) => ({
  value: t.value,
  label: t.label,
  labelEn: t.labelEn,
  icon:
    t.value === "inicio" ? "home"
    : t.value === "peliculas" ? "movie"
    : t.value === "series" ? "tv"
    : t.value === "anime" ? "star"
    : "play",
}));

// A pill of rendered glass (NAV_GLASS) floats over the scroll, inside the safe area. The active
// tab carries a rendered violet halo (NAV_GLOW) behind its icon. Phone only: the TV keeps Kino's
// own bars and remote focus.
function phoneNav(active, insets) {
  const cells = [];
  for (const t of NAV_ITEMS) {
    const sel = t.value === active;
    const icon = sel
      ? { type: "Icon", key: "lat_nav_ico_" + t.value, name: t.icon }
      : { type: "Icon", key: "lat_nav_ico_" + t.value, name: t.icon, color: "muted" };
    const box = sel
      ? {
          type: "Stack", key: "lat_nav_box_" + t.value, w: 48, h: 32,
          children: [
            { type: "Image", key: "lat_nav_glow_" + t.value, url: NAV_GLOW, w: 48, h: 32, fit: "contain", alt: "" },
            {
              type: "Row", key: "lat_nav_ibox_" + t.value, w: 48, h: 32,
              mainAxisAlignment: "center", crossAxisAlignment: "center", children: [icon],
            },
          ],
        }
      : {
          type: "Row", key: "lat_nav_ibox_" + t.value, w: 48, h: 32,
          mainAxisAlignment: "center", crossAxisAlignment: "center", children: [icon],
        };
    cells.push({
      type: "Column", key: "lat_nav_" + t.value, flex: 1, gap: 4,
      crossAxisAlignment: "center", mainAxisAlignment: "center",
      padding: { top: 8, bottom: 8 }, onTap: "nav." + t.value,
      tooltip: t.label, tooltipEn: t.labelEn,
      children: [
        box,
        {
          type: "Text", key: "lat_nav_lbl_" + t.value, text: t.label, textEn: t.labelEn,
          style: "caption", bold: sel, color: sel ? undefined : "muted", maxLines: 1,
        },
      ],
    });
  }
  return {
    type: "Stack", key: "lat_nav", radius: "full", border: { width: 1 },
    positioned: { left: insets.left + 12, right: insets.right + 12, bottom: insets.bottom + 12, height: 80 },
    children: [
      {
        type: "Image", key: "lat_nav_glass", url: NAV_GLASS, fit: "cover", radius: "full", alt: "",
        positioned: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      {
        type: "Row", key: "lat_nav_row", positioned: { top: 0, left: 8, right: 8, bottom: 0 },
        crossAxisAlignment: "center", children: cells,
      },
    ],
  };
}

// --- TV: focus details -------------------------------------------------------

function tvSubtitle(item) {
  const meta = [];
  if (item.year) meta.push(String(item.year));
  if (typeof item.rating === "number") meta.push("★ " + Number(item.rating).toFixed(1));
  if (!meta.length) meta.push(item.kind === "series" ? "Serie" : "Película");
  return meta.join(" · ");
}

function focusDataOf(item) {
  const fd = { title: item.title, subtitle: tvSubtitle(item), ref: item.ref, kind: item.kind, id: item.id };
  if (item.backdrop) fd.backdrop = item.backdrop;
  return fd;
}

function tvBrand() {
  return {
    type: "Row", key: "lat_tv_brand", gap: 8, crossAxisAlignment: "center",
    padding: { top: 4, bottom: 4, start: 12, end: 16 }, radius: "full", background: "primary",
    children: [
      logoNode(),
      { type: "Text", key: "lat_tv_brand_text", text: "latinoHQ", style: "h5", bold: true },
    ],
  };
}

// On a TV that reports `focusDetails`, one hero follows the remote: its backdrop, title and
// subtitle are focus slots filled by the focused card, and the Play button plays it. No call
// to the plugin while focus moves.
function tvFocusHero(hero, firstRowItem, insets) {
  const first = (hero && hero[0]) || firstRowItem;
  if (!first) return { type: "Spacer", key: "lat_tv_head", h: 480 };
  const image = first.image || first.backdrop || first.poster;
  const children = [];
  if (image) {
    children.push({
      type: "Image", key: "lat_tv_back", focusSlot: "backdrop", url: image, fit: "cover", h: 480, alt: "",
      positioned: { top: 0, left: 0, right: 0, bottom: 0 },
    });
  } else {
    children.push({
      type: "Image", key: "lat_tv_back", focusSlot: "backdrop", fit: "cover", h: 480, alt: "",
      positioned: { top: 0, left: 0, right: 0, bottom: 0 },
      fallback: { type: "Stack", color: "surface", children: [{ type: "Icon", name: "movie" }] },
    });
  }
  children.push({
    type: "Image", key: "lat_tv_scrim", url: SCRIM, fit: "cover", h: 320, alt: "",
    positioned: { left: 0, right: 0, bottom: 0, height: 320 },
  });
  children.push({
    type: "Column", key: "lat_tv_hero_text", gap: 12,
    positioned: { left: 16 + insets.left, right: 16 + insets.right, bottom: 24 },
    children: [
      {
        type: "Row", key: "lat_tv_tag", alignSelf: "start",
        padding: { x: 8, y: 4 }, radius: "small", background: "primary",
        children: [{ type: "Text", key: "lat_tv_tag_text", text: "Destacado", textEn: "Featured", style: "caption", bold: true }],
      },
      { type: "Text", key: "lat_tv_title", focusSlot: "title", text: first.title, style: "h2", maxLines: 2 },
      { type: "Text", key: "lat_tv_sub", focusSlot: "subtitle", text: tvSubtitle(first), textEn: tvSubtitle(first), style: "caption", color: "secondary", maxLines: 1 },
      {
        type: "Row", key: "lat_tv_btns", gap: 12,
        children: [{
          type: "ElevatedButton", key: "lat_tv_play", focusSlot: "play", icon: "play",
          labelText: "Reproducir", labelTextEn: "Play",
          onPressed: { go: { play: goData(first) } },
        }],
      },
    ],
  });
  return { type: "Stack", key: "lat_tv_hero", h: 480, children };
}

// Rows of titleCard nodes with focusData, so every card on the remote feeds the hero above.
function tvRows(rows) {
  const out = [];
  for (const row of rows) {
    if (!row || !Array.isArray(row.items) || !row.items.length) continue;
    const cards = [];
    for (let i = 0; i < row.items.length; i += 1) {
      const item = row.items[i];
      const kino = { id: item.id, ref: item.ref, title: item.title, kind: item.kind };
      if (item.poster) kino.poster = item.poster;
      if (item.backdrop) kino.backdrop = item.backdrop;
      if (item.year && /^\d{4}$/.test(String(item.year))) kino.year = Number(item.year);
      if (typeof item.rating === "number") kino.rating = item.rating;
      cards.push({
        type: "titleCard", key: "lat_tvc_" + row.id + "_" + i, size: "medium",
        item: kino, focusData: focusDataOf(item),
      });
    }
    out.push({
      type: "Column", key: "lat_tvrow_" + row.id, gap: 8,
      children: [
        { type: "Text", key: "lat_tvrow_t_" + row.id, text: row.title, style: "h4", bold: true },
        { type: "SingleChildScrollView", key: "lat_tvscroll_" + row.id, direction: "horizontal", gap: 8, children: cards },
      ],
    });
  }
  return out;
}

function latBody(s, active, insets, mode) {
  const tvFocus = !!(mode && mode.tvFocus);
  const navPad = !!(mode && mode.navPad);
  const side = { top: 0, bottom: 0, start: 16, end: 16 };
  const rows = (s && s.rows) || [];
  const hero = s && Array.isArray(s.hero) && s.hero.length ? s.hero : null;
  const top10 = active === "inicio" && s && Array.isArray(s.top10) && s.top10.length ? s.top10 : [];
  const below = [];

  if (top10.length) {
    below.push(...top10Rail(top10, tvFocus));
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
  } else if (tvFocus) {
    below.push(...tvRows(rows));
  } else {
    for (const row of rows) {
      if (!row || !Array.isArray(row.items) || !row.items.length) continue;
      below.push({
        type: "titleRail", key: "lat_rail_" + row.id, title: row.title,
        items: row.items, ref: row.ref || undefined, size: "medium",
      });
    }
  }

  const head = tvFocus
    ? ((hero && hero.length) || (rows[0] && rows[0].items && rows[0].items[0])
        ? tvFocusHero(hero, rows[0] && rows[0].items && rows[0].items[0], insets)
        : { type: "Spacer", key: "lat_head_gap", h: rows.length ? 80 : 480 })
    : (hero
        ? heroView(hero, insets)
        : { type: "Spacer", key: "lat_head_gap", h: rows.length ? 80 : 480 });

  return [
    head,
    { type: "Column", key: "lat_rows", gap: 24, padding: side, crossAxisAlignment: "stretch", children: below },
    { type: "Spacer", key: "lat_end", h: navPad ? 120 : 32 },
  ];
}

// --- screen ------------------------------------------------------------------

export async function screen(ctx) {
  await null;
  const s = (ctx && ctx.state) || {};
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
  const tvFocus = tv && caps.indexOf("focusDetails") >= 0;
  const content = latBody(s, active, insets, { tvFocus, navPad: !tv });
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
        title: { type: "Row", key: "lat_title_row", gap: 16, children: [tvBrand(), tabBar(active)] },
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
    {
      type: "Image", key: "lat_top_fade", url: TOP_FADE, fit: "cover", h: 160, alt: "",
      positioned: { top: 0, left: 0, right: 0, height: 160 },
    },
    { ...pill(), positioned: { top, left: insets.left + 12 } },
    { ...reload, positioned: { top, right: end + 56 } },
    { ...search, positioned: { top, right: end } },
    phoneNav(active, insets),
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
    // JRLE release update flow is kept in this file but no longer connected.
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

export async function details(ref) {
  await null;
  const id = String(ref || "").trim();
  if (!ITEM_ID.test(id)) return null;
  try {
    const d = await puerta("/v1/catalog?detail=" + encodeURIComponent(id), 8000);
    if (!d || typeof d !== "object" || !d.title) return null;
    const out = { title: String(d.title).slice(0, 200) };
    if (d.overview) out.overview = String(d.overview).slice(0, 2000);
    if (typeof d.poster === "string" && /^https?:\/\//i.test(d.poster)) out.poster = d.poster;
    if (typeof d.backdrop === "string" && /^https?:\/\//i.test(d.backdrop)) out.backdrop = d.backdrop;
    if (d.year) out.year = String(d.year).slice(0, 4);
    if (typeof d.rating === "number" && d.rating > 0) out.rating = d.rating;
    if (Array.isArray(d.genres) && d.genres.length) out.genres = d.genres.slice(0, 6);
    if (Number.isInteger(d.runtimeMinutes) && d.runtimeMinutes > 0) out.runtimeMinutes = d.runtimeMinutes;
    return out;
  } catch {
    return null;
  }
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
async function resolveStream(ref, lines) {
  const target = String(ref || "").trim();
  const note = (...args) => pushTrace(lines, ...args);
  if (!target || !ITEM_ID.test(target)) {
    note("LAT-ADD resolve ref_invalido");
    throw kino.error("not_found", "ref inválido");
  }

  const jcvMatch = /^(.*)~jcv(\d+)$/.exec(target);
  const cleanTarget = jcvMatch ? jcvMatch[1] : target;
  const jcvIndex = jcvMatch ? Number(jcvMatch[2]) : 0;

  const t0 = Date.now();
  note("LAT-ADD resolve start " + target);
  let data;
  try {
    data = await puerta("/v1/resolve?k=" + encodeURIComponent(cleanTarget), 20000);
  } catch (e) {
    const code = (e && e.code) || "err";
    const msg = String((e && e.message) || "").replace(/\s+/g, " ").slice(0, 140);
    note("LAT-ADD resolve err " + target + " code=" + code + (msg ? " msg=" + msg : "") + " ms=" + (Date.now() - t0));
    if (e && e.code === "not_found") throw e;
    throw kino.error("unavailable", "Sin conexión con el servidor. Inténtalo de nuevo.");
  }

  const crudos = Array.isArray(data.urls) ? data.urls : [];
  const cryptItems = crudos.filter(
    (u) =>
      u &&
      u.crypt === true &&
      typeof u.url === "string" &&
      /^https:\/\//i.test(u.url) &&
      Number.isSafeInteger(Number(u.size)) &&
      Number(u.size) > 0 &&
      /^[0-9a-f]{16}0000000000000000$/i.test(String(u.iv || ""))
  );
  const out = [];
  for (const u of crudos) {
    if (!u || u.crypt === true || typeof u.url !== "string" || !/^https?:\/\//i.test(u.url)) continue;
    const label = String(u.label || "Servidor").slice(0, 48);
    const expira = Number(u.expiresInSeconds);
    out.push({
      url: u.url,
      label,
      expiresInSeconds: Number.isFinite(expira) && expira > 0 ? Math.min(86400, Math.round(expira)) : DEFAULT_EXPIRY_S,
    });
    if (out.length >= 9) break;
  }

  if (cryptItems.length && hasJcvKey()) {
    const pickedIdx = jcvIndex >= 0 && jcvIndex < cryptItems.length ? jcvIndex : 0;
    const cryptItem = cryptItems[pickedIdx];
    const handle = jcvSaveHandle(cleanTarget + "~" + pickedIdx, {
      url: cryptItem.url,
      size: Math.trunc(Number(cryptItem.size)),
      iv: String(cryptItem.iv).toLowerCase(),
      mime: String(cryptItem.mime || "video/mp4").slice(0, 48),
    });
    const cryptLabel = String(cryptItem.label || "JuanCryptVideo").slice(0, 48);
    note(
      "LAT-ADD resolve " +
        target +
        " fuentes=" +
        (out.length + cryptItems.length) +
        " route=crypt idx=" +
        pickedIdx +
        " top=" +
        cryptLabel +
        " ms=" +
        (Date.now() - t0)
    );
    jrPanelSave(
      cleanTarget,
      [
        ...cryptItems.map((c, idx) => ({
          id: copyId(cleanTarget + "~" + idx),
          label: String(c.label || "JuanCryptVideo").slice(0, 48),
        })),
        ...out.map((item) => ({ id: copyId(item.url), label: item.label })),
      ]
    );
    const stream = {
      source: "plugin",
      handle,
      size: Math.trunc(Number(cryptItem.size)),
      mime: String(cryptItem.mime || "video/mp4").slice(0, 48),
      label: cryptLabel,
      expiresInSeconds: 86400,
    };
    const alts = [];
    for (let idx = 0; idx < cryptItems.length; idx++) {
      if (idx === pickedIdx) continue;
      alts.push({
        ref: cleanTarget + "~jcv" + idx,
        label: String(cryptItems[idx].label || "JuanCryptVideo").slice(0, 48),
      });
    }
    const isPhoneOnly = (url) => /\/stream\/(?:movie|series)\/[^/?#]+\.json(?:$|[?#])/i.test(String(url || ""));
    for (const item of out) {
      if (!isPhoneOnly(item.url)) alts.push(item);
    }
    if (alts.length) stream.alternatives = alts.slice(0, 8);
    return stream;
  }

  const isPhoneResolveUrl = (url) =>
    /\/stream\/(?:movie|series)\/[^/?#]+\.json(?:$|[?#])/i.test(String(url || ""));
  const direct = out.filter((item) => !isPhoneResolveUrl(item.url));
  const phone = out.filter((item) => isPhoneResolveUrl(item.url));
  const route = direct.length ? "direct" : (phone.length ? "jrle" : "none");

  note(
    "LAT-ADD resolve " + target +
      " crudos=" + crudos.length +
      " fuentes=" + out.length +
      " direct=" + direct.length +
      " phone=" + phone.length +
      " route=" + route +
      (out[0] ? " top=" + out[0].label : "") +
      " ms=" + (Date.now() - t0)
  );

  if (!out.length) {
    if (/^tt\d{5,12}(?::\d{1,3}:\d{1,5})?$/i.test(target)) {
      note("LAT-ADD resolve " + target + " route=jrle_ref ms=" + (Date.now() - t0));
      return {
        external: {
          protocol: "juanresolve-local",
          ref: JSON.stringify({ r: target, l: "JuanResolve | 1080p" }),
          resolver: "com.juanresolve.localengine",
        },
        label: "JuanResolve | 1080p",
        expiresInSeconds: DEFAULT_EXPIRY_S,
      };
    }
    throw kino.error("not_found", "Esta fuente ya no tiene este título.");
  }

  jrPanelSave(
    target,
    out.map((item) => ({ id: copyId(item.url), label: item.label }))
  );

  if (direct.length) {
    const stream = { url: direct[0].url, label: direct[0].label, expiresInSeconds: direct[0].expiresInSeconds };
    if (direct.length > 1) stream.alternatives = direct.slice(1, 9);
    return stream;
  }

  // Phone-side resolution only when no direct stream URL was returned.
  const extRef = JSON.stringify(phone.map((item) => ({ u: item.url, l: item.label })));
  return {
    external: {
      protocol: "juanresolve-local",
      ref: extRef,
      resolver: "com.juanresolve.localengine",
    },
    label: phone[0].label,
    expiresInSeconds: phone[0].expiresInSeconds,
  };
}

// --- Encrypted byteSource (JuanCryptVideo) -----------------------------------

const JCV_STORAGE = "jcv.handles";
const jcvMem = new Map();

function hasJcvKey() {
  try {
    return !!kino.secret("jcvKey");
  } catch {
    return false;
  }
}

function jcvSaveHandle(ref, entry) {
  const handle = "jcv:" + String(ref || "").slice(0, 120);
  jcvMem.set(handle, entry);
  try {
    const map = JSON.parse(kino.storage.get(JCV_STORAGE) || "{}") || {};
    map[handle] = entry;
    const keys = Object.keys(map);
    if (keys.length > 24) {
      for (const k of keys.slice(0, keys.length - 20)) delete map[k];
    }
    kino.storage.set(JCV_STORAGE, JSON.stringify(map));
  } catch {}
  return handle;
}

function jcvGetHandle(handle) {
  const h = String(handle || "");
  if (jcvMem.has(h)) return jcvMem.get(h);
  try {
    const map = JSON.parse(kino.storage.get(JCV_STORAGE) || "{}") || {};
    const entry = map[h] || null;
    if (entry) jcvMem.set(h, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function read({ handle, offset, length }) {
  const entry = jcvGetHandle(handle);
  if (!entry || !entry.url || !entry.iv) throw kino.error("not_found", "Fuente no disponible.");
  const start = Number(offset);
  const len = Number(length);
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(len) || len <= 0) {
    throw kino.error("bad_request", "Rango inválido.");
  }
  const end = Math.min(entry.size - 1, start + len - 1);
  if (end < start) return { bytes: "" };

  const r = await kino.fetch(entry.url, {
    headers: { Range: "bytes=" + start + "-" + end },
    maxBytes: (end - start + 1) + 16,
    timeoutMs: 18000,
  });
  if (r.status !== 206) throw kino.error("unavailable", "El servidor no aceptó Range.");

  const block = BigInt(start) / 16n;
  const iv = entry.iv.slice(0, 16) + block.toString(16).padStart(16, "0");
  const bytes = kino.crypto.decrypt("aes-256-ctr", {
    key: kino.secret("jcvKey"),
    iv,
    ivEncoding: "hex",
    data: r.base64(),
    inputEncoding: "base64",
    outputEncoding: "base64",
  });
  return { bytes };
}

export async function resolve(ref) {
  const started = Date.now();
  const lines = [];
  let out;
  try {
    out = await resolveStream(ref, lines);
  } catch (e) {
    await statusReport(ref, started, null, e, lines);
    throw e;
  }
  await statusReport(ref, started, out, null, lines);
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
