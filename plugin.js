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
const VERSION = "3.3.0";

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
const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAACcUlEQVR42u2dLU/EQBCG+xP6E+4n1dfUoGoQKASpIMFx2FMnzkJOERyXoBAkDQaBORIkIafADmmymzTkPnpcu7O7PJO8uun7tDs7u91OkhwQZS5pmUtW5lKVuSzKXOoyF4lYtbnPytx3mmiEufg8crO7qvEhc2n8EtPXajkYiDKXkXn1MHq3Gp9GfZpflLmsMHYvNX4VfZg/xsyDND7E/CkG9qIpT35Ib4IZ8zGtfxVdZzsk3OES82gXAKaaA09RdxVZmDS8sk0AqHAdVcw8/b69BSysuV/A+72kjCnulTL8+DAMmc0FDHGvirm/DzXBP9hG9HZ70wLADCUBAAAAAAAAAIAZAAAAAgAAvNHri8jZMQDUZOPxQeTkCABqAJr4/hK5vYkTRBAAbHx+iMwmAFADYOP9TeTqHABqAGw8P4WfqIMGYOP+Ltz8EAWAdqIGgBKAUBN1dABsNIVcCIk6WgDtQs7nRB09ABu+FnL/BoBN1NczAKgBaCfqySUA1AC0E/XFKQDUAPiQqAGgvOIKgDUgXBZyANiSqF0UcgAAAEMQAEjCTEMpxCjEWIpgMQ4ALEezIQMAtiTZlAcAn6XwYRYA+DSRj3MBwOfpHNDgiBJHlDikxzFVACAAAAABAAAIAABAAwDgv6E6qvlzrq4W/DtaVxV/T9dVRv8AXaV00NDTnB4yPgw/dFFS0ZI+Yr49/XTSczz3p5ekiladOm3TTXUwFfQT1tOYjtp6mtJTPqQnf0NOIDHvn3CLpK8wsyOmqB2nmp1mO38EkVExb65wtxZZA4BgAc8srDkzfg2I1MCozKsX+/Zmbe6zMvedJkTY8QOxOn7pOf2h1QAAAABJRU5ErkJggg==";
// Rendered glass assets for the phone bar and the top fade; `node img/gen.mjs` rewrites them.
const TOP_FADE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAACAAAAACACAYAAACf+ImPAAAGSklEQVR42u3ay6YWAACF0e630+me6qhUSikpJSlJUpIkSSJJEkkiiUQSiUQiEpGIREQiIiIiERERDSIieonsd2jQ/q3BeoFv/I0aGh75AwAAAAAAAAB0GzU0PPIbAAAAAAAAAOiWAeAXAAAAAAAAANAtA8BPAAAAAAAAAKBbBoAfAAAAAAAAAEC3DADfAQAAAAAAAIBuGQC+AQAAAAAAAADdMgB8BQAAAAAAAAC6ZQD4AgAAAAAAAAB0ywDwGQAAAAAAAADolgHgEwAAAAAAAADQLQPARwAAAAAAAACgWwaADwAAAAAAAABAtwwA7wEAAAAAAACAbhkA3gEAAAAAAAAA3TIAvAUAAAAAAAAAumUAeAMAAAAAAAAAdMsA8BoAAAAAAAAA6JYB4BUAAAAAAAAA0C0DwEsAAAAAAAAAoFsGgBcAAAAAAAAAQLcMAM8BAAAAAAAAgG4ZAJ4BAAAAAAAAAN0yADwFAAAAAAAAALplAHgCAAAAAAAAAHTLAPAYAAAAAAAAAOiWAeARAAAAAAAAANAtA8BDAAAAAAAAAKBbBoAHAAAAAAAAAEC3DAD3AQAAAAAAAIBuGQDuAQAAAAAAAADdMgDcBQAAAAAAAAC6ZQC4AwAAAAAAAAB0ywBwGwAAAAAAAADolgHgFgAAAAAAAADQLQPATQAAAAAAAACgWwaAGwAAAAAAAABAtwwA1wEAAAAAAACAbhkArgEAAAAAAAAA3TIAXAUAAAAAAAAAumUAuAIAAAAAAAAAdMsAcBkAAAAAAAAA6JYB4BIAAAAAAAAA0C0DwEUAAAAAAAAAoFsGgAsAAAAAAAAAQLcMAOcBAAAAAAAAgG4ZAM4BAAAAAAAAAN0yAJwFAAAAAAAAALplADgDAAAAAAAAAHTLAHAaAAAAAAAAAOiWAeAUAAAAAAAAANAtA8BJAAAAAAAAAKBbBoATAAAAAAAAAEC3DADHAQAAAAAAAIBuGQCOAQAAAAAAAADdMgAcBQAAAAAAAAC6ZQA4AgAAAAAAAAB0ywBwGAAAAAAAAADolgHgEAAAAAAAAADQLQPAQQAAAAAAAACgWwaAAwAAAAAAAABAtwwA+wEAAAAAAACAbhkA9gEAAAAAAAAA3TIA7AUAAAAAAAAAumUA2AMAAAAAAAAAdMsAsBsAAAAAAAAA6JYBYBcAAAAAAAAA0C0DwE4AAAAAAAAAoFsGgB0AAAAAAAAAQLcMANsBAAAAAAAAgG4ZALYBAAAAAAAAAN0yAGwFAAAAAAAAALplANgCAAAAAAAAAHTLALAZAAAAAAAAAOiWAWATAAAAAAAAANAtA8BGAAAAAAAAAKBbBoANAAAAAAAAAEC3DADrAQAAAAAAAIBuGQDWAQAAAAAAAADdMgCsBQAAAAAAAAC6ZQBYAwAAAAAAAAB0ywCwGgAAAAAAAADolgFgFQAAAAAAAADQLQPASgAAAAAAAACgWwaAFQAAAAAAAABAtwwAywEAAAAAAACAbhkAlgEAAAAAAAAA3TIALAUAAAAAAAAAumUAWAIAAAAAAAAAdMsAsBgAAAAAAAAA6JYBYBEAAAAAAAAA0C0DwEIAAAAAAAAAoFsGgBEAAAAAAAAAoFsGgAUAAAAAAAAAQLcMAPMBAAAAAAAAgG4ZAOYBAAAAAAAAAN0yAMwFAAAAAAAAALplAJgDAAAAAAAAAHTLADAbAAAAAAAAAOiWAWAWAAAAAAAAANAtA8BMAAAAAAAAAKBbBoAZAAAAAAAAAEC3DADTAQAAAAAAAIBuGQCmAQAAAAAAAADdMgAMAwAAAAAAAADdMgBMBQAAAAAAAAC6ZQAYAgAAAAAAAAC6ZQCYAgAAAAAAAAB0ywAwGQAAAAAAAADolgFgEgAAAAAAAADQzQAAAAAAAAAAAAMyAEwEAAAAAAAAALplAJgAAAAAAAAAAHQzAAAAAAAAAADAgAwA4wEAAAAAAACAbhkAxgEAAAAAAAAA3QwAAAAAAAAAADAgA8BYAAAAAAAAAKCbAQAAAAAAAAAABmQAGAMAAAAAAAAAdDMAAAAAAAAAAMCADACjAQAAAAAAAIBuBgAAAAAAAAAAMAAAAAAAAAAAAP/LAAAAAAAAAAAAlBMBAAAAAAAAAAwAAAAAAAAAAIABAAAAAAAAAAD4J/4CpH0oLGcxrosAAAAASUVORK5CYII=";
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
    type: "Stack", key: "lat_nav",
    positioned: { left: insets.left + 12, right: insets.right + 12, bottom: insets.bottom + 12, height: 80 },
    children: [
      {
        type: "Image", key: "lat_nav_glass", url: NAV_GLASS, fit: "cover", alt: "",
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

  // Direct playback: the first URL goes to Kino as the stream, the rest as alternatives.
  // No hand-off to JuanResolve Local Engine (JRLE); its release code stays above, unused.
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
