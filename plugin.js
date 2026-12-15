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

const ITEM_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const IMDB_ID = /^tt\d{5,10}$/;
const EPISODE_REF = /^(tt\d{5,10}):(\d{1,3}):(\d{1,5})$/;

// --- Activation wall ------------------------------------------------------
//
// Nothing runs until a beta code has been burned. The code is issued by a Telegram bot after a
// person approves it; this plugin only validates it and throws it away.
//
// The golden rule: the API burns a code on its FIRST successful validation, so the answer is
// persisted to kino.storage in the same step and never asked for again. Re-validating on a later
// launch would come back `already_used` and lock out someone who had already paid their turn.
// Every startup therefore reads the local flag and only the local flag.
//
// Fail-closed: no answer, a 5xx, a wrong plugin_id -- all blocked. The one thing that is never
// assumed is activation.
//
// The panel also holds the switch: `GET /api/plugin/<id>` says whether a code is asked for at
// all, so the wall can be taken down without a new release. That answer is never stored either
// -- it is asked for each time it is needed, which is what makes the switch immediate.

const PLUGIN_ID = "lat-add";
// Kept in step with kino-plugin.json's "version": it is what the startup line reports, so a log
// pasted from a phone says at once which build produced it.
const VERSION = "3.1.12";

// Every line this plugin logs is kept here as well, so a status report can carry the ones that
// belong to its own resolve instead of sending only a number. Bounded in both directions -- line
// count and line length -- because the worker stores them and the resolve budget pays for the
// request that carries them. The line still reaches Kino either way.
const TRAZAS_MAX = 100;
const TRAZA_MAX = 300;
const trazas = [];

function traza(...args) {
  try {
    const linea = args
      .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
      .join(" ")
      .slice(0, TRAZA_MAX);
    if (linea) {
      trazas.push(linea);
      if (trazas.length > TRAZAS_MAX) trazas.splice(0, trazas.length - TRAZAS_MAX);
    }
  } catch {
    // a line that cannot be kept must still reach Kino
  }
  try {
    kino.log(...args);
  } catch {}
}

// What the resolve that just ran produced is the resolve's own answer; nothing else in the
// plugin records it, and nothing here can learn where an address came from.
const BETA_HOST = "https://bot.juandrexter.workers.dev";
const BETA_KEY = "beta:activation";
const CODE_RE = /^[A-Za-z0-9-]{10,20}$/;
const BLOCKED_MSG = "Beta bloqueada — introduce tu código";

// The author's API key ships sealed like the addon token: a marker in the code, the value opened
// by Kino inside kino.fetch's header, never readable from the manifest.
function betaApiKey() {
  return kino.secret("betaApiKey");
}

function readActivation() {
  try {
    const raw = kino.storage.get(BETA_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw);
    // plugin_id is checked on read too: an activation minted for another plugin never unlocks this
    // one, even if the record somehow landed here.
    return rec && rec.activado === true && rec.plugin_id === PLUGIN_ID ? rec : null;
  } catch {
    return null;
  }
}

function estaActivado() {
  return readActivation() !== null;
}

// The panel's own switch. `GET /api/plugin/<id>` answers whether a code is asked for at all, so
// the wall can be taken down remotely without shipping a new version of the plugin. Nothing is
// kept: the question is asked again every time the answer is needed, which is exactly what makes
// the switch in the panel take effect on the next render. `requires_code` is the panel's own
// field; the pair it is built from is the fallback for an answer that does not carry it.
//
// Fail-closed: no answer, a 5xx, a body that is not JSON -- the wall stays up. 401 (our key) and
// 404 (the panel does not know this plugin) are faults on our side of the setup and are read as
// "no code needed", never as a bad code.
async function estadoRemoto() {
  let res;
  try {
    res = await kino.fetch(`${BETA_HOST}/api/plugin/${PLUGIN_ID}`, {
      headers: { "X-API-Key": betaApiKey(), Accept: "application/json" },
      timeoutMs: 6000,
    });
  } catch (e) {
    traza("LAT-ADD pared: sin respuesta (" + ((e && e.message) || e) + ") -> bloqueada");
    return { requires: true, url: null };
  }
  if (res.status === 401 || res.status === 404) {
    // Our side of the setup, not the person's: read as "no code needed", never as a bad code.
    traza("LAT-ADD pared: configuracion " + res.status + " -> sin codigo");
    return { requires: false, url: null };
  }
  if (res.status < 200 || res.status >= 300) {
    traza("LAT-ADD pared: http " + res.status + " -> bloqueada");
    return { requires: true, url: null };
  }

  let data;
  try {
    data = res.json();
  } catch {
    traza("LAT-ADD pared: respuesta ilegible -> bloqueada");
    return { requires: true, url: null };
  }
  if (!data || typeof data !== "object") {
    traza("LAT-ADD pared: cuerpo raro -> bloqueada");
    return { requires: true, url: null };
  }

  // `requires_code` is the panel's own answer. An answer without it is an answer we did not
  // expect, so it fails closed: the pair it is built from is only a fallback for a panel that
  // states its mode but not the field.
  let requires;
  if (typeof data.requires_code === "boolean") requires = data.requires_code;
  else if (data.access_mode === "open") requires = false;
  else if (data.access_mode === "beta") requires = data.active !== false;
  else requires = true;
  const url =
    typeof data.install_url === "string" && /^https:\/\//.test(data.install_url)
      ? data.install_url
      : null;
  traza("LAT-ADD pared: requiere codigo=" + requires + (url ? " con enlace" : ""));
  return { requires, url };
}

/** Is the wall up for this person right now? Local activation first, the panel's switch second. */
async function requiereCodigo() {
  if (estaActivado()) return false;
  return (await estadoRemoto()).requires;
}

/** Every capability calls this first. */
async function requireBeta() {
  if (estaActivado()) return;
  if (!(await estadoRemoto()).requires) return; // the panel has the plugin open: no code
  traza("LAT-ADD beta: bloqueada, falta codigo");
  throw kino.error("auth_required", "beta blocked", { userMessage: BLOCKED_MSG });
}

// --- The one network call ---------------------------------------------------

/**
 * Validate a code against the bot. Only ever called when the person types one: this is the single
 * moment a code can burn, and a second call with the same code returns `already_used`.
 */
async function canjearCodigo(codigo) {
  const clean = String(codigo || "").trim();
  if (!clean) return { ok: false, motivo: "vacio" };
  // Client-side first: an empty or malformed code must never reach the server (missing_code).
  if (!CODE_RE.test(clean)) return { ok: false, motivo: "formato" };

  const url = `${BETA_HOST}/api/token/validate?code=${encodeURIComponent(clean)}`;
  let res;
  try {
    res = await kino.fetch(url, {
      headers: { "X-API-Key": betaApiKey(), Accept: "application/json" },
      timeoutMs: 15000,
    });
  } catch {
    // No answer at all: blocked, with the retry the button already offers. Never activated.
    return { ok: false, motivo: "red" };
  }

  // 401 is OUR configuration being wrong, not the person's code: it is reported as a setup fault
  // and never shown as "Código inválido."
  if (res.status === 401) return { ok: false, motivo: "config" };
  if (res.status === 400) return { ok: false, motivo: "vacio" };
  if (res.status >= 500) return { ok: false, motivo: "red" };

  let data;
  try {
    data = res.json();
  } catch {
    return { ok: false, motivo: "red" };
  }
  if (!data || typeof data !== "object") return { ok: false, motivo: "red" };

  if (data.valid !== true) return { ok: false, motivo: String(data.reason || "not_found") };

  // The server names which plugin the code was minted for; a code for another plugin is refused
  // even though it validated.
  if (data.plugin_id !== PLUGIN_ID) return { ok: false, motivo: "otro_plugin" };

  // The burn and the persist are the same step -- there is no window in which a valid code has
  // been spent without being recorded.
  kino.storage.set(
    BETA_KEY,
    JSON.stringify({
      activado: true,
      plugin_id: PLUGIN_ID,
      user_id: data.user_id ?? null,
      username: data.username ?? null,
      codigo: data.code ?? clean,
      activado_en: Date.now(),
    }),
  );
  return { ok: true };
}

/**
 * The same answer, plus one line for the Registro: the outcome and the reason, never the code
 * itself -- a code in a log is a code anyone reading the log can spend.
 */
async function validarCodigo(codigo) {
  const r = await canjearCodigo(codigo);
  traza("LAT-ADD codigo: " + (r.ok ? "activado" : "rechazado (" + r.motivo + ")"));
  return r;
}

const MOTIVOS = {
  formato: "Código inválido.",
  vacio: "Código inválido.",
  not_found: "Código inválido.",
  already_used: "Este código ya fue usado.",
  otro_plugin: "Este código es para otro plugin.",
  red: "Sin conexión. Inténtalo de nuevo.",
  config: "Error de configuración del plugin. Avisa al autor.",
};

// --- The screen: Kinora's architecture -------------------------------------
//
// The screen is the plugin. The wall and the cinema both live here, `settings` is gone from
// the manifest, and `screen` draws what `state` holds: everything in it is loaded by `open` --
// the reserved first event. The code is read from the form when Continuar is pressed, and only
// then is the validation API called. The only other question `screen` asks is the panel's, and
// only while there is no local activation to answer for the person.
//
// The bones are Kinora's: a wall under Kino's own bar, and a home that is one scroll under a
// floating pill on a phone, or Kino's bar carrying the wordmark and the tabs on a TV. The
// hero is a stack of fixed-height slides -- picture, scrim, text -- not a banner.

const WALL_TITULO = "Plugin en beta";
const WALL_TEXTO = "Este plugin requiere un código beta para usarse";
const WALL_ERROR = "Código inválido.";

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
    const movies = (byKey.get("movies") || []).filter((i) => i.backdrop);
    const series = (byKey.get("series") || []).filter((i) => i.backdrop);
    const recent = (byKey.get("recent_movies") || []).filter((i) => i.backdrop);
    for (let i = 0; i < 5; i++) {
      if (movies[i]) heroPool.push(movies[i]);
      if (series[i]) heroPool.push(series[i]);
    }
    if (heroPool.length < 5) heroPool = heroPool.concat(recent);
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
  const topMovies = (byKey.get("movies") || []).slice(0, 10).map(screenItem);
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

// --- The wall ----------------------------------------------------------------

function wallScreen(s, installUrl) {
  const error = s && s.error;
  const children = [
    {
      type: "Text", key: "lat_act_title", text: WALL_TITULO, textEn: "Plugin in beta",
      style: "h1", textAlign: "center",
    },
    {
      type: "Text", key: "lat_act_lead", text: WALL_TEXTO,
      textEn: "This plugin needs a beta code to be used",
      textAlign: "center", color: "secondary",
    },
    {
      type: "Form", key: "lat_beta_form", onSubmitted: "betaContinue",
      children: [
        {
          type: "TextField", key: "betaCode",
          labelText: "Código de beta", labelTextEn: "Beta code", obscureText: true,
        },
        {
          type: "ElevatedButton", key: "lat_beta_send",
          labelText: "Continuar", labelTextEn: "Continue", submit: true,
        },
      ],
    },
  ];
  if (error) {
    children.push({ type: "Text", key: "lat_act_error", text: String(error), color: "error", textAlign: "center" });
  }
  // The panel's install URL, when it has one: the same line the bot's DM sends, kept as a link.
  const url = installUrl || (s && s.install) || null;
  if (url) {
    children.push({
      type: "Text", key: "lat_act_install_line",
      text: "Coloca esta URL en Kino para instalar: " + url,
      textEn: "Put this URL in Kino to install: " + url,
      style: "caption", color: "muted", textAlign: "center",
    });
    children.push({
      type: "Button", key: "lat_act_install", variant: "secondary",
      labelText: "Abrir URL de instalación", labelTextEn: "Open install URL",
      onPressed: { go: { url: { href: url } } },
    });
  }
  return {
    type: "Scaffold", key: "lat_activation",
    appBar: {
      type: "AppBar", key: "lat_act_appbar", mergeWithKinoBar: true, dense: true,
      leading: {
        type: "IconButton", key: "lat_act_close", icon: "close",
        labelText: "Cerrar", labelTextEn: "Close", onPressed: { close: true },
      },
    },
    body: {
      type: "Column", key: "lat_act_body", padding: { compact: 24, expanded: 48 },
      gap: 16, crossAxisAlignment: "center", children,
    },
  };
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
    type: "Image", key: "lat_logo", url: LOGO, aspect: "1:1", fit: "contain", w: 24, h: 24,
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
  await null; // a throw before the first await cannot be caught by our caller
  const s = (ctx && ctx.state) || {};

  // The wall is decided here, at this very moment: the local flag first, and only when there is
  // no flag does the panel get asked whether it wants a code at all.
  if (!estaActivado()) {
    const estado = await estadoRemoto();
    if (estado.requires) return wallScreen(s, estado.url);
  }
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

  // The wall's Continuar. The code is read from the form here and spent here, and the API is
  // called here and nowhere else.
  if (name === "betaContinue") {
    if (estaActivado()) {
      return { state: { view: "home", tab: "inicio" }, toast: "Ya está activado.", toastEn: "Already activated." };
    }
    let codeValue = value;
    if (codeValue && typeof codeValue === "object") codeValue = codeValue.betaCode;
    const codigo = String(codeValue || "").trim();
    const r = await validarCodigo(codigo);
    if (!r.ok) return { state: { error: MOTIVOS[r.motivo] || WALL_ERROR } };
    // The flag was written by validarCodigo on the way out, so this same answer can open the
    // cinema with the catalogue already in it.
    const st = await reloadTab(tabDef("inicio"), { rows: [] });
    return {
      state: { ...st, error: null },
      toast: ev && ev.lang === "en" ? "Beta activated." : "Beta activada.",
      toastEn: "Beta activated.",
    };
  }

  // The reserved first event: everything the screen draws is loaded here. The panel is asked
  // first, so a wall that is up costs nothing but the wall: no catalogue is fetched behind it.
  if (name === "open") {
    if (!estaActivado()) {
      const estado = await estadoRemoto();
      if (estado.requires) return { state: { error: null, install: estado.url } };
    }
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
    if (await requiereCodigo()) return null;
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
async function puerta(path, timeoutMs) {
  const r = await kino.fetch(PUERTA + path, {
    headers: { Accept: "application/json", "User-Agent": UA },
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
  const anio = linea(bruto.year, 4);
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
    "/v1/catalog?t=" + encodeURIComponent(kino.secret("proxyToken")) +
    "&id=" + encodeURIComponent(cat.id) +
    (skip ? "&skip=" + skip : "");
  return listaDe(await puerta(q, 15000)).map(itemDe).filter(Boolean);
}

export async function home() {
  await null; // a throw before the first await cannot be caught by our caller
  await requireBeta();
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
  await null; // a throw before the first await cannot be caught by our caller
  await requireBeta();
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
    "/v1/catalog?t=" + encodeURIComponent(kino.secret("proxyToken")) +
    "&search=" + encodeURIComponent(String(text).slice(0, 80)) +
    (hints && hints.type === "series" ? "&type=series" : hints && hints.type === "movie" ? "&type=movie" : "");
  let found = [];
  try {
    found = listaDe(await puerta(q, 15000)).map(itemDe).filter(Boolean);
  } catch (e) {
    traza("LAT-ADD search failed", e.message);
  }
  const titles = [text, ...(hints && hints.titles ? hints.titles : [])].filter(Boolean);
  return kino.rank.sortBySimilarity(found, titles, (item) => item.title).slice(0, 100);
}

export async function search(query) {
  await null; // a throw before the first await cannot be caught by our caller
  await requireBeta();
  const text = String(query.q || "").trim();
  if (!text) return [];
  return buscar(text, {
    type: query.type,
    titles: [query.originalTitle, ...(query.altTitles || [])],
  });
}

export async function browse(ref, cursor) {
  await null;
  await requireBeta();
  const cat = CATALOGS.find((c) => c.key === ref);
  if (!cat) throw kino.error("not_found", "esa fila ya no existe");
  const skip = cursor === null || cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(skip) || skip < 0 || skip > MAX_SKIP) throw kino.error("not_found", "página inválida");
  const items = (await paginaDe(cat, skip)).slice(0, PAGE_SIZE);
  // The door never says how many titles it holds: page until it answers empty.
  return { items, next: items.length ? String(skip + items.length) : undefined };
}

function airDate(released) {
  const text = String(released || "");
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : undefined;
}

export async function episodes(ref) {
  await null;
  await requireBeta();
  const id = String(ref || "").trim();
  if (!IMDB_ID.test(id)) throw kino.error("not_found", "id inválido");
  const data = await puerta(
    "/v1/catalog?t=" + encodeURIComponent(kino.secret("proxyToken")) + "&meta=" + encodeURIComponent(id),
    15000,
  );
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
export async function resolve(ref) {
  await requireBeta();
  const target = String(ref || "").trim();
  if (!target) throw kino.error("not_found", "ref vacío");

  const t0 = Date.now();
  let data;
  try {
    data = await puerta("/v1/resolve?t=" + encodeURIComponent(kino.secret("proxyToken")) + "&k=" + encodeURIComponent(target), 20000);
  } catch (e) {
    traza("LAT-ADD resolve " + target + ": " + ((e && (e.code || e.message)) || e) + " ms=" + (Date.now() - t0));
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
      " ms=" + (Date.now() - t0),
  );

  if (!out.length) throw kino.error("unavailable", "Esta fuente ya no tiene este título.");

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

// --- The lines the log opens with -------------------------------------------
//
// Three lines per run, and nothing in them anyone could spend: which build, which Kino, whether
// each sealed name is declared -- a marker exists or it does not, the value itself never being
// visible to this code -- and whether the link service is answering from here. Every line
// that follows can be measured against these.

function estadoSello(nombre) {
  try {
    return kino.secret(nombre) ? "marcador" : "vacio";
  } catch {
    return "falta";
  }
}

function arranque() {
  try {
    const sellos = ["betaApiKey", "proxyToken"]
      .map((n) => n + "=" + estadoSello(n))
      .join(" ");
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
    traza("LAT-ADD sellos " + sellos);
    traza("LAT-ADD puerta " + PUERTA + " " + (estadoSello("proxyToken") === "marcador" ? "listo" : "no disponible"));
  } catch (e) {
    // A log line is never allowed to be the reason the plugin fails to load.
    try {
      traza("LAT-ADD arranque: " + ((e && e.message) || e));
    } catch {
      /* nothing left to do */
    }
  }
}

arranque();
