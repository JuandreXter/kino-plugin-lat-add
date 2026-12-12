// Kino plugin for the LAT-ADD Stremio addon.
//
// Why a plugin instead of pasting the addon's manifest.json into Kino's Stremio converter:
// the addon answers the same title with three copies of one file (a direct edge, a relay that
// reheats the direct edge, and a second node that only works through Stremio's streaming server).
// The converter keeps all three but renames them "Opción 1/2/3" and ranks them by the text of
// their `title`, so the relay can end up first and the dead node is never explained. Here each
// copy carries its own name in the player's Servidor menu, the direct edge is always first, and
// every link reports its own signature expiry so Kino re-resolves when it dies.
//
// The addon is a plain Stremio API under <server>/<token>/: /catalog, /meta and /stream.

const ROW_SIZE = 30;
// The screen keeps its rows inside `state`, and Kino refuses a state patch over 64 KB, so the
// screen's rows are shorter than Home's and carry only what a rail draws.
const SCREEN_ROW = 20;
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

const PLUGIN_ID = "lat-add";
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

/** Every capability calls this first. */
function requireBeta() {
  if (estaActivado()) return;
  throw kino.error("auth_required", "beta blocked", { userMessage: BLOCKED_MSG });
}

// --- The one network call ---------------------------------------------------

/**
 * Validate a code against the bot. Only ever called when the person types one: this is the single
 * moment a code can burn, and a second call with the same code returns `already_used`.
 */
async function validarCodigo(codigo) {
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

const MOTIVOS = {
  formato: "Código inválido.",
  vacio: "Código inválido.",
  not_found: "Código inválido.",
  already_used: "Este código ya fue usado.",
  otro_plugin: "Este código es para otro plugin.",
  red: "Sin conexión. Inténtalo de nuevo.",
  config: "Error de configuración del plugin. Avisa al autor.",
};

// --- The screen: the cinema view, and the wall ------------------------------
//
// The wall stopped being a settings form: it is now the first thing `screen()` draws while the
// plugin is still locked, and settings is gone from the manifest. `screen` is a pure view and
// does no network work, so the catalogue is loaded once by `open` -- the reserved first event --
// and held in `state`; the code is read from `state.inputs` when Continuar is pressed, and only
// then is the API called.

const WALL_TITULO = "Plugin en beta";
const WALL_TEXTO = "Este plugin requiere un código beta para usarse";
const WALL_ERROR = "Código inválido.";

// Kino snaps a node's width and height to its own scale and drops anything off it, so a spacer
// that asks for 56 dp is not a little off -- it is not drawn at all. A per-size value names size
// classes, not devices, and one invalid class drops the whole node.
const SIZE_SCALE = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const HERO_HEIGHT = { compact: 240, expanded: 400 };
const PILL_H = 48;

function escala(n) {
  for (const v of SIZE_SCALE) if (v >= n) return v;
  return SIZE_SCALE[SIZE_SCALE.length - 1];
}

// `immersive` is a phone and desktop feature. On a TV it would take away the bar that the remote
// needs to leave with, so the TV always draws the ordinary bar and never claims the edge.
function esTv(ctx) {
  return !!ctx && ctx.device === "tv";
}
function esInmersivo(ctx) {
  return !esTv(ctx) && Array.isArray(ctx && ctx.caps) && ctx.caps.indexOf("immersive") >= 0;
}
function insetsDe(ctx, inmersivo) {
  const i = inmersivo && ctx && ctx.insets ? ctx.insets : {};
  return {
    top: Number(i.top) || 0,
    bottom: Number(i.bottom) || 0,
    left: Number(i.left) || 0,
    right: Number(i.right) || 0,
  };
}

// A per-side padding is spelled `start`/`end`, never `left`/`right` -- those exist only inside
// `positioned`, and a `padding` object with unknown keys is dropped whole, which would leave the
// rails touching both edges of the screen.
const LATERAL = { start: 16, end: 16 };

// The canvas does not scroll by itself: a root `Column` taller than the window is cut, so every
// page wraps its Column in a SingleChildScrollView. That is the whole reason the rails below the
// fold are reachable at all.
function pagina(children, padding) {
  return {
    type: "SingleChildScrollView",
    key: "scroll",
    children: [{ type: "Column", key: "contenido", padding, gap: 16, children }],
  };
}

// Kino draws its own floating Close in the top end corner the moment the bar is gone, so the
// pill sits at the start edge and that corner stays empty.
function pildora() {
  return {
    type: "Row",
    key: "pildora",
    h: PILL_H,
    radius: "full",
    background: "surface",
    padding: { start: 16, end: 24 },
    gap: 8,
    crossAxisAlignment: "center",
    positioned: { top: 16, left: 16 },
    children: [
      { type: "Icon", key: "pildora_icon", name: "movie" },
      { type: "Text", key: "pildora_text", text: "LAT-ADD", style: "body" },
    ],
  };
}

// The TV has no floating Close and no phone strip, so it gets the compact bar every screen of a
// plugin uses: merged with Kino's own, dense, and with a leading that really exits.
function barraTv() {
  return {
    type: "AppBar",
    key: "barra",
    mergeWithKinoBar: true,
    dense: true,
    divider: false,
    leading: {
      type: "IconButton",
      key: "barra_salir",
      icon: "close",
      labelText: "Cerrar",
      labelTextEn: "Close",
      onPressed: { close: true },
    },
    title: "LAT-ADD",
    titleEn: "LAT-ADD",
  };
}

function armazon(key, hijos, padding, ctx) {
  const inmersivo = esInmersivo(ctx);
  const scaffold = { type: "Scaffold", key, body: pagina(hijos, padding) };
  if (inmersivo) scaffold.immersive = true;
  else scaffold.appBar = barraTv();
  return scaffold;
}

function wallScreen(ctx, aviso) {
  const inmersivo = esInmersivo(ctx);
  const banda = inmersivo ? escala(insetsDe(ctx, inmersivo).top + 56) : 0;
  const hijos = [
    ...(banda ? [{ type: "SizedBox", key: "banda", height: banda }] : []),
    { type: "Text", key: "muro_titulo", text: WALL_TITULO, textEn: "Plugin in beta", style: "h3", color: "primary" },
    { type: "Text", key: "muro_texto", text: WALL_TEXTO, textEn: "This plugin needs a beta code to be used", style: "body" },
    {
      type: "TextField",
      key: "betaCode",
      labelText: "Código de beta",
      labelTextEn: "Beta code",
      obscureText: true,
      onSubmitted: "betaContinue",
    },
    ...(aviso ? [{ type: "Text", key: "muro_aviso", text: aviso, style: "body", color: "error" }] : []),
    { type: "ElevatedButton", key: "muro_seguir", labelText: "Continuar", labelTextEn: "Continue", onPressed: "betaContinue" },
  ];
  return armazon("muro", hijos, 24, ctx);
}

// What the screen shows while `open` has not answered: a skeleton, not a spinner, and never an
// "empty catalogue" for a catalogue that has simply not arrived yet.
function loadingScreen(ctx) {
  const hijos = [
    { type: "Skeleton", key: "carga_hero", shape: "card" },
    { type: "Skeleton", key: "carga_1", shape: "line" },
    { type: "Skeleton", key: "carga_2", shape: "line" },
    { type: "Skeleton", key: "carga_3", shape: "block" },
  ];
  return armazon("carga", hijos, LATERAL, ctx);
}

function cinemaScreen(ctx, hero, rows) {
  const inmersivo = esInmersivo(ctx);
  const hijos = [];
  if (inmersivo) hijos.push({ type: "SizedBox", key: "banda", height: escala(insetsDe(ctx, true).top + 56) });

  if (hero) {
    const card = {
      type: "heroCard",
      key: "hero",
      h: HERO_HEIGHT,
      title: hero.title,
      text: hero.text,
      ...(hero.image ? { image: hero.image } : {}),
    };
    if (hero.ref) {
      card.buttons = [
        { type: "ElevatedButton", key: "hero_jugar", labelText: "Reproducir", labelTextEn: "Play", onPressed: "heroPlay" },
        { type: "OutlinedButton", key: "hero_ficha", labelText: "Ficha", labelTextEn: "Details", onPressed: "heroInfo" },
      ];
    }
    hijos.push(card);
  }

  for (const row of rows) {
    if (!row || !Array.isArray(row.items) || !row.items.length) continue;
    hijos.push({ type: "titleRail", key: "riel_" + row.id, title: row.title, items: row.items, ref: row.ref });
  }

  if (!hijos.length) {
    hijos.push({ type: "emptyState", key: "vacio", title: "Sin contenido", text: "El catálogo no respondió." });
  }

  const scroll = pagina(hijos, { ...LATERAL, top: 0, bottom: 24 });
  // The pill floats over the scroll, so it stays where it is while the rails move under it.
  const cuerpo = inmersivo ? { type: "Stack", key: "capas", children: [scroll, pildora()] } : scroll;
  const scaffold = { type: "Scaffold", key: "cine", body: cuerpo };
  if (inmersivo) scaffold.immersive = true;
  else scaffold.appBar = barraTv();
  return scaffold;
}

export async function screen(ctx) {
  await null; // a throw before the first await cannot be caught by our caller
  const state = (ctx && ctx.state) || {};

  if (!estaActivado()) return wallScreen(ctx, state.wall ? state.wall.error : "");

  // `open` has not answered yet: there is no hero and no rows to draw, and calling an empty
  // catalogue "no content" for a catalogue still on its way would be a lie the person can read.
  if (!Array.isArray(state.rows)) return loadingScreen(ctx);

  return cinemaScreen(ctx, state.hero || null, state.rows);
}

// The catalogue for one screen: the banner and the rows, both trimmed for `state`.
async function pantalla() {
  const [hero, rows] = await Promise.all([heroBanner(), rowsFor(CATALOGS.map((c) => c.key))]);
  return { hero, rows: rows.map(railRow) };
}

export async function screenEvent({ name, arg, state, lang }) {
  await null; // a throw before the first await cannot be caught by our caller

  // The reserved first event: everything the screen draws is loaded here, once, and then the
  // view is pure. A locked plugin loads nothing at all -- there is nothing to show.
  if (name === "open") {
    if (!estaActivado()) return { state: { hero: null, rows: [], wall: { error: "" } } };
    return { state: { ...(await pantalla()), wall: { error: "" } } };
  }

  if (name === "betaContinue") {
    if (estaActivado()) return { toast: "Ya está activado." };
    // The field's own value, not a stored config: the code is typed here and spent here.
    const codigo = (state && state.inputs && state.inputs.betaCode) || "";
    const r = await validarCodigo(codigo);
    if (!r.ok) return { state: { wall: { error: MOTIVOS[r.motivo] || WALL_ERROR } } };
    // The flag was written by validarCodigo on the way out, so this answer can already load it.
    return {
      state: { ...(await pantalla()), wall: { error: "" } },
      toast: lang === "en" ? "Beta activated." : "Beta activada.",
    };
  }

  if (name === "heroPlay" || name === "heroInfo") {
    const hero = (state && state.hero) || null;
    if (!hero || !hero.ref) return null;
    const kind = hero.kind === "series" ? "series" : "movie";
    return {
      go:
        name === "heroPlay"
          ? { type: "play", ref: hero.ref, kind }
          : { type: "title", ref: hero.ref, kind },
    };
  }

  return null;
}


// The addon's base address. The token is the account: every stream is signed for it, and it is
// what makes a link personal, so it ships sealed in the manifest rather than as a setting.
//
// The marker may only be substituted inside a URL's path or query -- never in the scheme, host,
// userinfo, port or fragment -- so the host stays literal here and only the token is sealed.
// The token is alphanumeric, so the path substitution is a byte-for-byte copy.
const HOST = "https://lat-add.lzid.me";

function addonBase() {
  return HOST + "/" + kino.secret("addonToken");
}

// The addon sits behind Cloudflare, and the WAF answers 403 to the User-Agent Kino sends by
// default ("Kino/<version> (plugin <id>)"), so every call would fail before reaching the addon.
// A browser UA is what the addon sees from a phone; it is set explicitly and the kit leaves it
// alone (it only injects its own when the plugin sends none).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function addon(path, timeoutMs) {
  const url = addonBase() + path;
  const r = await kino.fetch(url, {
    headers: { Accept: "application/json", "User-Agent": UA },
    timeoutMs: timeoutMs || 12000,
  });
  if (r.status === 404) throw kino.error("not_found", "addon 404: " + path);
  if (!r.ok) throw kino.error("unavailable", "addon " + r.status + ": " + path);
  const body = r.json();
  if (!body || typeof body !== "object") throw kino.error("unavailable", "addon answered no JSON: " + path);
  return body;
}

function metas(data) {
  return data && Array.isArray(data.metas) ? data.metas : [];
}

function toItem(meta) {
  const id = String((meta && meta.id) || "").trim();
  if (!ITEM_ID.test(id)) return null;
  const item = {
    id,
    ref: id,
    title: String(meta.name || meta.originalName || id).slice(0, 200),
    // The addon knows a title by its IMDb id only; there is no TMDB id in its answers.
    kind: meta.type === "series" ? "series" : "movie",
    ids: IMDB_ID.test(id) ? { imdb: id } : undefined,
  };
  if (meta.originalName && meta.originalName !== meta.name) item.originalTitle = String(meta.originalName).slice(0, 200);
  if (typeof meta.poster === "string" && meta.poster.length <= 2048) item.poster = meta.poster;
  if (typeof meta.background === "string" && meta.background.length <= 2048) item.backdrop = meta.background;
  if (typeof meta.description === "string") item.overview = meta.description.slice(0, 2000);
  const year = meta.releaseInfo || meta.year;
  if (year) item.year = String(year).slice(0, 4);
  if (typeof meta.imdbRating === "number" && meta.imdbRating > 0 && meta.imdbRating <= 10) item.rating = meta.imdbRating;
  return item;
}

function valid(items) {
  return items.filter(Boolean);
}

// A rail draws a poster, a name and a line of metadata and nothing else, and the whole screen is
// held in `state`, which Kino caps at 64 KB. The backdrop and the synopsis are what cost the most
// bytes and what the rail never shows, so they are left behind here.
function railItem(item) {
  const out = { id: item.id, ref: item.ref, title: item.title, kind: item.kind };
  if (item.ids) out.ids = item.ids;
  if (item.poster) out.poster = item.poster;
  if (item.year) out.year = item.year;
  if (typeof item.rating === "number") out.rating = item.rating;
  return out;
}

function railRow(row) {
  return { ...row, items: (row.items || []).slice(0, SCREEN_ROW).map(railItem) };
}

export async function home() {
  await null; // a throw before the first await cannot be caught by our caller
  requireBeta();
  return rowsFor(CATALOGS.map((c) => c.key));
}

// One Home row. Extracted so `home` and `section` read from the same place: a row that renders
// differently between the two is a bug nobody sees until someone compares them.
async function rowFor(cat) {
  try {
    const items = valid(metas(await addon("/catalog/" + cat.type + "/" + cat.id + ".json")).map(toItem)).slice(0, ROW_SIZE);
    if (!items.length) return null;
    return { id: cat.key, title: cat.title, genre: cat.genre, ref: cat.key, items };
  } catch (e) {
    // One dead catalog must not cost the person the rest of Home.
    kino.log("LAT-ADD row failed", cat.key, e.message);
    return null;
  }
}

async function rowsFor(keys) {
  const cats = keys.map((k) => CATALOGS.find((c) => c.key === k)).filter(Boolean);
  return (await Promise.all(cats.map(rowFor))).filter(Boolean);
}

// The Kinora section: its own tabs, its own banner, and the rows Home shows grouped by what the
// person came for. `hero.image` is a real backdrop from the addon's newest release, so the banner
// turns over with the catalogue instead of pointing at a file that goes stale.
const SECTION_TABS = [
  { id: "peliculas", label: "Películas", rows: ["movies", "recent_movies", "anime_movies", "doomsday"] },
  { id: "series", label: "Series", rows: ["series", "recent_series"] },
  { id: "anime", label: "Anime", rows: ["anime", "recent_anime", "anime_movies"] },
  { id: "kdrama", label: "K-Drama", rows: ["kdrama"] },
];

const HERO_TEXT =
  "Estrenos, clásicos y series latinas en reproducción directa. Sin descargas, sin esperas, en la calidad que traiga la fuente.";

async function heroBanner() {
  const blank = { title: "LAT-ADD", text: HERO_TEXT };
  try {
    const items = valid(metas(await addon("/catalog/movie/lat-add_recent_movies.json", 15000)).map(toItem));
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
    kino.log("LAT-ADD hero failed", e.message);
    return blank;
  }
}

export async function section({ tab }) {
  await null; // a throw before the first await cannot be caught by our caller
  requireBeta();
  const def = SECTION_TABS.find((t) => t.id === tab) || SECTION_TABS[0];
  const [hero, rows] = await Promise.all([heroBanner(), rowsFor(def.rows)]);
  return {
    tabs: SECTION_TABS.map((t) => ({ id: t.id, label: t.label })),
    tab: def.id,
    hero,
    rows,
  };
}

export async function search(query) {
  await null; // a throw before the first await cannot be caught by our caller
  requireBeta();
  const text = String(query.q || "").trim();
  if (!text) return [];
  const catalogs = CATALOGS.filter((c) => c.search);
  // `type` is only a hint in Kino, never a filter: order the addon's two searchable catalogs by it.
  if (query.type === "series") catalogs.reverse();
  const needle = encodeURIComponent(text);
  const seen = new Set();
  const found = [];
  for (const cat of catalogs) {
    try {
      const data = await addon("/catalog/" + cat.type + "/" + cat.id + "/search=" + needle + ".json", 15000);
      for (const item of valid(metas(data).map(toItem))) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        found.push(item);
      }
    } catch (e) {
      kino.log("LAT-ADD search failed", cat.key, e.message);
    }
  }
  const titles = [text, query.originalTitle, ...(query.altTitles || [])].filter(Boolean);
  // The addon matches a loose bag of words; put the closest titles first but keep the rest,
  // because a series may rightly be listed under a title another language does not share.
  return kino.rank.sortBySimilarity(found, titles, (item) => item.title).slice(0, 100);
}

export async function browse(ref, cursor) {
  await null;
  requireBeta();
  const cat = CATALOGS.find((c) => c.key === ref);
  if (!cat) throw kino.error("not_found", "esa fila ya no existe");
  const skip = cursor === null || cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(skip) || skip < 0 || skip > MAX_SKIP) throw kino.error("not_found", "página inválida");
  const page = skip > 0 ? "/skip=" + skip : "";
  const data = await addon("/catalog/" + cat.type + "/" + cat.id + page + ".json", 15000);
  const items = valid(metas(data).map(toItem)).slice(0, PAGE_SIZE);
  // The addon never says how many titles it holds: page until it answers empty.
  return { items, next: items.length ? String(skip + items.length) : undefined };
}

function airDate(released) {
  const text = String(released || "");
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : undefined;
}

export async function episodes(ref) {
  await null;
  requireBeta();
  const id = String(ref || "").trim();
  if (!IMDB_ID.test(id)) throw kino.error("not_found", "id inválido");
  const data = await addon("/meta/series/" + id + ".json");
  const meta = (data && data.meta) || {};
  const videos = Array.isArray(meta.videos) ? meta.videos : [];
  const episodes = [];
  const seen = new Set();
  for (const v of videos) {
    const season = Number(v && v.season);
    const number = Number(v && v.episode);
    if (!Number.isInteger(season) || !Number.isInteger(number)) continue;
    if (season < 1 || season > 999 || number < 1 || number > 99999) continue;
    const key = season + ":" + number;
    if (seen.has(key)) continue;
    seen.add(key);
    const episode = { season, number, ref: id + ":" + season + ":" + number };
    if (v.title) episode.title = String(v.title).slice(0, 200);
    if (v.overview) episode.overview = String(v.overview).slice(0, 2000);
    if (typeof v.thumbnail === "string" && v.thumbnail.length <= 2048) episode.still = v.thumbnail;
    const day = airDate(v.released);
    if (day) episode.airDate = day;
    episodes.push(episode);
  }
  episodes.sort((a, b) => a.season - b.season || a.number - b.number);
  const series = {};
  if (meta.name) series.title = String(meta.name).slice(0, 200);
  if (typeof meta.poster === "string") series.poster = meta.poster;
  if (typeof meta.background === "string") series.backdrop = meta.background;
  if (typeof meta.description === "string") series.overview = meta.description.slice(0, 2000);
  if (meta.releaseInfo || meta.year) series.year = String(meta.releaseInfo || meta.year).slice(0, 4);
  if (typeof meta.imdbRating === "number" && meta.imdbRating > 0) series.rating = meta.imdbRating;
  return { series, episodes };
}

// The addon's own name for a copy: "🔀" is the direct edge, "⚡" a relay of that same edge,
// a bare name is a node that only plays through Stremio's streaming server.
function copyLabel(stream, index) {
  const name = String(stream.name || "");
  const title = String(stream.title || "");
  let origin = "Servidor " + (index + 1);
  if (name.indexOf("🔀") !== -1) origin = "Directo";
  else if (name.indexOf("⚡") !== -1) origin = "Espejo";
  else if (stream.behaviorHints && stream.behaviorHints.notWebReady === true) origin = "Nodo " + (index + 1);
  const parts = [origin];
  const res = stream.is4k === true ? "4K" : (/(\d{3,4})p/.exec(title + " " + name) || [])[0];
  if (res) parts.push(res);
  if (/latino/i.test(title)) parts.push("Latino");
  else if (/castellano|español/i.test(title)) parts.push("Español");
  else if (/subtitulad/i.test(title)) parts.push("Sub");
  return parts.join(" · ").slice(0, 48);
}

// The link is signed with its own expiry (`exp`, epoch seconds). Handing Kino the time left means
// a playback that dies of an expired signature comes back as a fresh resolve instead of an error.
function expiryOf(url) {
  const m = /[?&]exp=(\d{9,12})(?:&|$)/.exec(url);
  if (!m) return DEFAULT_EXPIRY_S;
  const left = Number(m[1]) - Math.floor(Date.now() / 1000) - 60;
  if (!Number.isFinite(left)) return DEFAULT_EXPIRY_S;
  return Math.min(86400, Math.max(30, left));
}

// Several hosts serve the same /media path and they do not serve the same bytes.
// node8.lat-add.com is bait: every title, every signature and every header comes back as the same
// 0.17 GiB file -- a 3:33 YouTube rip -- instead of the movie, and it validates the signature
// first (403 without a matching uid), so the link looks entirely legitimate. The real bytes are on
// node1.lat-add.com, where the length matches the size the addon advertises in the stream title.
// So the primary link is measured with a one-byte HEAD before Kino ever sees it, and one that
// disagrees with its own advertised size is re-pointed at node1.
const REAL_MEDIA_HOST = "node1.lat-add.com";
const ADVERTISED_SIZE = /(\d+(?:\.\d+)?)\s*(GB|MB)\b/i;

function advertisedGiB(title) {
  const m = ADVERTISED_SIZE.exec(String(title || ""));
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return /MB/i.test(m[2]) ? n / 1024 : n;
}

// The relay form repeats the old host as the first path segment and node1 will not serve it, so
// the duplicate is dropped along with the host. Only nodeN hosts move: relay1 already works.
function realMediaUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const m = /^node(\d+)\.lat-add\.com$/i.exec(u.hostname);
  if (!m || Number(m[1]) === 1) return url;
  const old = u.hostname;
  u.hostname = REAL_MEDIA_HOST;
  if (u.pathname.slice(1).toLowerCase().startsWith(old.toLowerCase() + "/")) {
    u.pathname = u.pathname.slice(old.length + 1);
  }
  return u.toString();
}

// Content-Range carries the whole length in a one-byte answer, so the size costs a single byte of
// traffic and never a frame of video. A server that ignores Range answers with Content-Length,
// which is just as good here. A failed probe reads as 0 and leaves the link untouched.
async function mediaBytes(url) {
  try {
    const r = await kino.fetch(url, {
      method: "HEAD",
      headers: { Range: "bytes=0-0", "User-Agent": UA },
      timeoutMs: 8000,
    });
    const h = r.headers || {};
    const total = /\/(\d+)\s*$/.exec(String(h["content-range"] || h["Content-Range"] || ""));
    if (total) return Number(total[1]);
    const len = Number(h["content-length"] ?? h["Content-Length"]);
    return Number.isFinite(len) && len > 0 ? len : 0;
  } catch {
    return 0;
  }
}

// Only the primary is measured: it is the one that plays, and every extra HEAD is latency in front
// of the person waiting. The swap is taken only when it lands closer to the promised size.
async function honestUrl(url, stream) {
  const want = advertisedGiB(stream && stream.title);
  if (!want) return url;
  const got = await mediaBytes(url);
  if (!got) return url;
  const wantBytes = want * 1024 ** 3;
  if (Math.abs(got - wantBytes) / wantBytes <= 0.25) return url;
  const swapped = realMediaUrl(url);
  if (swapped === url) return url;
  const got2 = await mediaBytes(swapped);
  if (got2 && Math.abs(got2 - wantBytes) < Math.abs(got - wantBytes)) return swapped;
  return url;
}

export async function resolve(ref) {
  await null;
  requireBeta();
  const target = String(ref || "").trim();
  const episode = EPISODE_REF.exec(target);
  const movie = IMDB_ID.exec(target);
  if (!episode && !movie) throw kino.error("not_found", "ref inválido: " + target.slice(0, 40));
  const path = episode
    ? "/stream/series/" + episode[1] + ":" + Number(episode[2]) + ":" + Number(episode[3]) + ".json"
    : "/stream/movie/" + movie[0] + ".json";
  const data = await addon(path, 18000);
  const streams = Array.isArray(data && data.streams) ? data.streams : [];
  const copies = [];
  const seen = new Set();
  for (const s of streams) {
    // Only direct http(s) links play here: Kino has no torrent client and no streaming server,
    // so infoHash, nzbUrl, externalUrl and friends are dropped rather than offered and failed.
    const url = String((s && s.url) || "");
    if (!/^https?:\/\//i.test(url) || url.length > 2048) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    copies.push({ url, stream: s, label: copyLabel(s, copies.length), expiresInSeconds: expiryOf(url) });
  }
  if (!copies.length) {
    throw kino.error("not_found", "no direct stream for " + target, {
      userMessage: "Esta fuente ya no tiene este título.",
    });
  }
  copies[0].url = await honestUrl(copies[0].url, copies[0].stream);
  for (let i = 1; i < copies.length; i++) copies[i].url = realMediaUrl(copies[i].url);

  // The host rewrite can collapse two copies onto one link, so the list is closed again.
  const out = [];
  const used = new Set();
  for (const c of copies) {
    if (used.has(c.url)) continue;
    used.add(c.url);
    out.push({ url: c.url, label: c.label, expiresInSeconds: c.expiresInSeconds });
  }
  const stream = { url: out[0].url, label: out[0].label, expiresInSeconds: out[0].expiresInSeconds };
  if (out.length > 1) stream.alternatives = out.slice(1, 9);
  return stream;
}
