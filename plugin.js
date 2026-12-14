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
const SCREEN_ROW = 24;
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
const VERSION = "2.8.2";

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

// What the resolve that just ran produced, for the status report: how many copies came back, the
// quality the addon claims for the first one, and which path actually answered. Kept beside the
// run rather than returned, because resolve() hands Kino a stream list and nothing else. Cleared
// at the start of every resolve, so a report never describes the run before it.
let detalle = { copias: 0, calidad: "", reintento: "" };

function detalleDe(out) {
  const lista = Array.isArray(out) ? out : [];
  detalle.copias = lista.length;
  detalle.calidad = lista.length ? calidadDe(lista[0]) : "";
}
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

// The contribution wall: shown once, inside the screen, right after the beta code when one was
// needed -- for new installs and for the ones already running. Every string here is the copy
// the wall ships with, verbatim; the states are the wall's own and nothing else reads them.
const CONTRIB_VISTO = "lat:contrib";
const LIMITE_TEXTO =
  "Límite diario alcanzado: hoy tu dispositivo ya llamó 10 veces al servidor. " +
  "Ayuda con tu link de LAT-ADD para usarlo sin límite.";

// Where a resolve reports itself, after the fact: one POST, its own token, never in the way of
// the answer. The worker's own URL, confirmed live before this shipped.
const STATUS_URL = "https://status.juandrexter.workers.dev";
const STATUS_RUTA = "/api/report";
const STATUS_PAUSA = "lat:status";

// The hero's legibility scrim and the pill's mark, carried as data URLs: the screen asks the
// network for nothing but the catalogue. `node img/gen.mjs` rewrites both from img/*.png.
const SCRIM = "data:image/png;base64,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";
const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAACcUlEQVR42u2dLU/EQBCG+xP6E+4n1dfUoGoQKASpIMFx2FMnzkJOERyXoBAkDQaBORIkIafADmmymzTkPnpcu7O7PJO8uun7tDs7u91OkhwQZS5pmUtW5lKVuSzKXOoyF4lYtbnPytx3mmiEufg8crO7qvEhc2n8EtPXajkYiDKXkXn1MHq3Gp9GfZpflLmsMHYvNX4VfZg/xsyDND7E/CkG9qIpT35Ib4IZ8zGtfxVdZzsk3OES82gXAKaaA09RdxVZmDS8sk0AqHAdVcw8/b69BSysuV/A+72kjCnulTL8+DAMmc0FDHGvirm/DzXBP9hG9HZ70wLADCUBAAAAAAAAAIAZAAAAAgAAvNHri8jZMQDUZOPxQeTkCABqAJr4/hK5vYkTRBAAbHx+iMwmAFADYOP9TeTqHABqAGw8P4WfqIMGYOP+Ltz8EAWAdqIGgBKAUBN1dABsNIVcCIk6WgDtQs7nRB09ABu+FnL/BoBN1NczAKgBaCfqySUA1AC0E/XFKQDUAPiQqAGgvOIKgDUgXBZyANiSqF0UcgAAAEMQAEjCTEMpxCjEWIpgMQ4ALEezIQMAtiTZlAcAn6XwYRYA+DSRj3MBwOfpHNDgiBJHlDikxzFVACAAAAABAAAIAABAAwDgv6E6qvlzrq4W/DtaVxV/T9dVRv8AXaV00NDTnB4yPgw/dFFS0ZI+Yr49/XTSczz3p5ekiladOm3TTXUwFfQT1tOYjtp6mtJTPqQnf0NOIDHvn3CLpK8wsyOmqB2nmp1mO38EkVExb65wtxZZA4BgAc8srDkzfg2I1MCozKsX+/Zmbe6zMvedJkTY8QOxOn7pOf2h1QAAAABJRU5ErkJggg==";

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
  if (item.ids) out.ids = item.ids;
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
async function loadTab(value) {
  const rows = await rowsFor(tabDef(value).rows);
  const first = rows.length && Array.isArray(rows[0].items) ? rows[0].items : [];
  return {
    rows: rows.map(screenRow),
    hero: first.slice(0, 5).map(slideItem),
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
  return { view: "home", tab: def.value, rows: loaded.rows, hero: loaded.hero, loaded: true };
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

// --- The contribution wall ---------------------------------------------------
//
// Four states, one screen: the ask, the link form, the thanks, the refusal, and the plain-use
// notice for whoever declines. It sits over the home the plugin already loaded, so Continuar
// always lands on a catalogue that is ready.

function contribuidaVista() {
  try {
    const v = kino.storage.get(CONTRIB_VISTO);
    // kino.storage turns whatever it is given into text, so this mark has landed here as "1", as
    // the object that came back stringified, and as the object itself. Nothing else writes this
    // key, so any value at all means the wall was already walked past -- including the stringified
    // one, which is what every install that contributed before this read was written stored.
    return !(v === null || v === undefined || v === "");
  } catch {
    return false;
  }
}

function marcarContribuida() {
  try {
    // a bare string: storage converts values to text, so an object would come back unreadable
    kino.storage.set(CONTRIB_VISTO, "1");
  } catch {
    // a wall that cannot remember itself shows itself again; nothing breaks
  }
}

function paredTexto(texto, textoEn, key) {
  return { type: "Text", key, text: texto, textEn: textoEn, textAlign: "center", color: "secondary" };
}

function paredAccion(label, labelEn, event, primario) {
  return primario
    ? { type: "ElevatedButton", key: "lat_cb_" + event, labelText: label, labelTextEn: labelEn, onPressed: event }
    : { type: "Button", key: "lat_cb_" + event, variant: "secondary", labelText: label, labelTextEn: labelEn, onPressed: event };
}

function paredContribScreen(s) {
  const estado = s.pared;
  const children = [];

  if (estado === "link") {
    children.push({
      type: "Text", key: "lat_cb_title", text: "Ayuda con tu link", textEn: "Help with your link",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Pega aquí abajo tu link de acceso de LAT-ADD. Se guardará de manera segura en los servidores y solo se usará para autenticación con los nodos, mejorando velocidad y reproducción.",
        "Paste your LAT-ADD access link below. It will be stored securely on the servers and only used to authenticate with the nodes, improving speed and playback.",
        "lat_cb_lead",
      ),
    );
    children.push({
      type: "Form", key: "lat_cb_form", onSubmitted: "contribGuardar",
      children: [
        {
          type: "TextField", key: "contribLink",
          labelText: "Link de acceso", labelTextEn: "Access link",
        },
        {
          type: "ElevatedButton", key: "lat_cb_send",
          labelText: "Guardar link", labelTextEn: "Save link", submit: true,
        },
      ],
    });
    if (s.linkError) {
      children.push({ type: "Text", key: "lat_cb_error", text: String(s.linkError), color: "error", textAlign: "center" });
    }
  } else if (estado === "gracias") {
    children.push({
      type: "Text", key: "lat_cb_title", text: "GRACIAS!", textEn: "THANK YOU!",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Con esta contribución ayudarás al desarrollo y mantendrás todo funcional. Ahora has desbloqueado uso ilimitado mientras tu link sea valido",
        "With this contribution you will help development and keep everything working. You have now unlocked unlimited use while your link is valid",
        "lat_cb_lead",
      ),
    );
    children.push(paredAccion("Continuar", "Continue", "contribContinuar", true));
  } else if (estado === "gracias4k") {
    children.push({
      type: "Text", key: "lat_cb_title", text: "MUCHAAS GRACIAAS!", textEn: "THAAANK YOU SO MUCH!",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Has donado un link 4K! GRACIAS POR TU CONTRIBUCIÓN! Ayudarás mucho a la comunidad, y tendrás acceso ilimitado!",
        "You have donated a 4K link! THANK YOU FOR YOUR CONTRIBUTION! You will help the community a lot, and you will have unlimited access!",
        "lat_cb_lead",
      ),
    );
    children.push(paredAccion("Continuar", "Continue", "contribContinuar", true));
  } else if (estado === "invalido") {
    children.push({
      type: "Text", key: "lat_cb_title", text: "Link inválido", textEn: "Invalid link",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Tu link no es válido, está desactivado o baneado. Puedes reintentar y colocar otro link o continuar sin contribuir.",
        "Your link is not valid, it is deactivated or banned. You can retry and place another link or continue without contributing.",
        "lat_cb_lead",
      ),
    );
    children.push(paredAccion("Reintentar", "Retry", "contribReintentar", true));
    children.push(paredAccion("Continuar", "Continue", "contribContinuar", false));
  } else if (estado === "limite") {
    children.push({
      type: "Text", key: "lat_cb_title", text: "Uso normal", textEn: "Normal use",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Las contribuciones mantienen todo funcionando. Si has elegido no contribuir, para mantener todo funcional, se te pondrá un límite de uso. Tu dispositivo podrá llamar solo 10 veces al servidor durante este día.",
        "Contributions keep everything running. If you have chosen not to contribute, to keep everything working a usage limit will be set. Your device will be able to call the server only 10 times during this day.",
        "lat_cb_lead",
      ),
    );
    children.push(paredAccion("Contribuir", "Contribute", "contribContribuir", true));
    children.push(paredAccion("Continuar", "Continue", "contribContinuar", false));
  } else {
    children.push({
      type: "Text", key: "lat_cb_title", text: "Primero que todo...", textEn: "First of all...",
      style: "h1", textAlign: "center",
    });
    children.push(
      paredTexto(
        "Este plugin usa un servidor para resolver y autenticar con los nodos de LAT-ADD. Pero este servidor será limitado por mucho uso, causando fallos. Tú puedes ayudar, y a cambio recibir más uso.",
        "This plugin uses a server to resolve and authenticate with the LAT-ADD nodes. But this server will be limited by heavy use, causing failures. You can help, and in return get more use.",
        "lat_cb_lead",
      ),
    );
    children.push(paredAccion("Ayudar", "Help", "contribAyudar", true));
    children.push(paredAccion("Cancelar", "Cancel", "contribCancelar", false));
  }

  return {
    type: "Scaffold", key: "lat_contrib",
    appBar: {
      type: "AppBar", key: "lat_cb_appbar", mergeWithKinoBar: true, dense: true,
      leading: {
        type: "IconButton", key: "lat_cb_close", icon: "close",
        labelText: "Cerrar", labelTextEn: "Close", onPressed: { close: true },
      },
    },
    body: {
      type: "Column", key: "lat_cb_body", padding: { compact: 24, expanded: 48 },
      gap: 16, crossAxisAlignment: "center", children,
    },
  };
}

// --- The mark, the buttons and the bar --------------------------------------

function logoNode() {
  return {
    type: "Image", key: "lat_logo", url: LOGO, aspect: "1:1", fit: "contain", w: 24, h: 24,
    alt: "LAT-ADD", altEn: "LAT-ADD", fallback: { type: "Text", text: "L", style: "h5" },
  };
}

function wordmark() {
  return {
    type: "Row", key: "lat_mark", gap: 8, crossAxisAlignment: "center",
    children: [logoNode(), { type: "Text", key: "lat_mark_text", text: "LAT-ADD", style: "h5", bold: true }],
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
  items.push({
    type: "Row", key: "lat_menu_contrib", gap: 12, crossAxisAlignment: "center",
    padding: { top: 12, bottom: 12, start: 16, end: 16 }, radius: "medium",
    background: "surface",
    onTap: "nav.contribuciones",
    children: [
      { type: "Icon", key: "lat_menu_icon_contrib", name: "favorite" },
      { type: "Text", key: "lat_menu_label_contrib", text: "Contribuciones", textEn: "Contributions", style: "body" },
    ],
  });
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
  const meta = [item.kind === "series" ? "Serie" : "Película"];
  const metaEn = [item.kind === "series" ? "Series" : "Movie"];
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

function latBody(s, active, insets) {
  const side = { top: 0, bottom: 0, start: 16, end: 16 };
  const rows = (s && s.rows) || [];
  const hero = active === "inicio" && s && Array.isArray(s.hero) && s.hero.length ? s.hero : null;
  const below = [];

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

// The Contribuciones panel, reached from the logo pill's menu: what the person has given, what
// it buys them, and the door to give more. The count comes from the server, never from memory,
// so two devices of the same person read the same number.
function contribucionesView(s) {
  const e = (s && s.contrib) || {};
  const nodes = [];

  if (e.error) {
    nodes.push({
      type: "Text", key: "lat_cv_err",
      text: "No se pudo consultar tu estado. Revisa tu conexión.",
      textEn: "Could not check your status. Check your connection.",
      color: "muted", textAlign: "center",
    });
    nodes.push({
      type: "ElevatedButton", key: "lat_cv_retry",
      labelText: "Reintentar", labelTextEn: "Retry", onPressed: "contribEstado",
    });
    return subScreen("lat_contribuciones", "Contribuciones", "Contributions", nodes);
  }

  const links = Number(e.links) || 0;
  nodes.push({
    type: "Text", key: "lat_cv_n",
    text: links === 1 ? "1 link donado" : links + " links donados",
    textEn: links === 1 ? "1 donated link" : links + " donated links",
    style: "h5", textAlign: "center",
  });

  if (e.ilimitado) {
    nodes.push({
      type: "Text", key: "lat_cv_mode",
      text: "Uso ilimitado mientras tu link siga válido.",
      textEn: "Unlimited use while your link stays valid.",
      color: "muted", textAlign: "center",
    });
  } else {
    const limite = Number(e.limite) || 10;
    const usados = Number(e.resueltos) || 0;
    nodes.push({
      type: "Text", key: "lat_cv_mode",
      text: "Uso con límite: hoy llevas " + usados + " de " + limite + " títulos.",
      textEn: "Limited use: today you have used " + usados + " of " + limite + " titles.",
      color: "muted", textAlign: "center",
    });
    nodes.push({
      type: "Text", key: "lat_cv_hint",
      text: "Con un link de acceso donado el límite desaparece mientras el link esté activo.",
      textEn: "Donating an access link removes the limit while the link stays active.",
      color: "muted", textAlign: "center",
    });
  }

  nodes.push({
    type: "ElevatedButton", key: "lat_cv_add",
    labelText: links ? "Contribuir otro link" : "Contribuir un link",
    labelTextEn: links ? "Contribute another link" : "Contribute a link",
    onPressed: "contribOtro",
  });
  nodes.push({
    type: "Button", key: "lat_cv_refresh", variant: "secondary",
    labelText: "Actualizar", labelTextEn: "Refresh", onPressed: "contribEstado",
  });

  return subScreen("lat_contribuciones", "Contribuciones", "Contributions", nodes);
}

export async function screen(ctx) {
  await null; // a throw before the first await cannot be caught by our caller
  const s = (ctx && ctx.state) || {};

  // The wall is decided here, at this very moment: the local flag first, and only when there is
  // no flag does the panel get asked whether it wants a code at all.
  if (!estaActivado()) {
    const estado = await estadoRemoto();
    if (estado.requires) return wallScreen(s, estado.url);
  }

  // The contribution wall rides over everything, once, until Continuar dismisses it for good.
  if (s.pared) return paredContribScreen(s);

  const tv = !!ctx && ctx.device === "tv";
  let active = "inicio";
  for (const t of TABS) if (t.value === s.tab) active = s.tab;

  if (s.view === "menu") return menuView(active);
  if (s.view === "contribuciones") return contribucionesView(s);

  if (s.view === "search") {
    const nodes = [{
      type: "TextField", key: "lat_q", kind: "search",
      labelText: "Buscar en LAT-ADD", labelTextEn: "Search LAT-ADD", onSubmitted: "search",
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
    // cinema with the catalogue already in it. The contribution wall follows the code, once.
    // First activation is also when the server hands out this device's id -- asked here so the
    // first resolve does not have to wait for it; if this flight is cut, resolve asks again.
    try {
      pedirCliente();
    } catch {}
    const st = await reloadTab(tabDef("inicio"), { rows: [] });
    if (!contribuidaVista()) st.pared = "inicio";
    return {
      state: { ...st, error: null },
      toast: ev && ev.lang === "en" ? "Beta activated." : "Beta activada.",
      toastEn: "Beta activated.",
    };
  }

  // --- the contribution wall --------------------------------------------------
  // Each button moves the wall to its next state; only Continuar ever leaves it, and it leaves
  // it dismissed for good. The link is spent here, against the server, and nowhere else.
  if (name === "contribAyudar") return { state: { pared: "link", linkError: null } };
  if (name === "contribCancelar") return { state: { pared: "limite" } };
  if (name === "contribReintentar") return { state: { pared: "link", linkError: null } };
  if (name === "contribContribuir") return { state: { pared: "link", linkError: null } };
  if (name === "contribOtro") return { state: { pared: "link", linkError: null } };

  if (name === "contribContinuar") {
    marcarContribuida();
    const st = await reloadTab(tabDef(s.tab), s);
    return { state: { ...st, view: "home", pared: null, linkError: null } };
  }

  if (name === "contribEstado") {
    return { state: { view: "contribuciones", contrib: await estadoContrib() } };
  }

  if (name === "contribGuardar") {
    const campo = value && typeof value === "object" ? value.contribLink || value.link : value;
    const link = String(campo || "").trim();
    if (!link) return { state: { pared: "link", linkError: "Pega tu link de acceso." } };
    const cliente = await pedirCliente();
    if (!cliente) {
      return { state: { pared: "link", linkError: "No se pudo conectar con el servidor. Inténtalo de nuevo." } };
    }
    try {
      const r = await kino.fetch(
        PUERTA +
          "/v1/contribuir?t=" + encodeURIComponent(kino.secret("proxyToken")) +
          "&c=" + encodeURIComponent(cliente) +
          "&link=" + encodeURIComponent(link.slice(0, 400)),
        { timeoutMs: 15000 },
      );
      const d = r.json();
      if (r.ok && d && d.ok) {
        marcarContribuida();
        // A link that unlocked 4K earns the louder screen; anything else gets the plain one.
        return { state: { pared: d.cuatrok ? "gracias4k" : "gracias", linkError: null } };
      }
      if (r.status === 400 || r.status === 403 || r.status === 404) {
        return { state: { pared: "invalido", linkError: null } };
      }
      return { state: { pared: "link", linkError: "No se pudo validar el link. Inténtalo de nuevo." } };
    } catch (e) {
      traza("LAT-ADD contribuir: " + ((e && e.message) || e));
      return { state: { pared: "link", linkError: "No se pudo validar el link. Inténtalo de nuevo." } };
    }
  }

  // The reserved first event: everything the screen draws is loaded here. The panel is asked
  // first, so a wall that is up costs nothing but the wall: no catalogue is fetched behind it.
  if (name === "open") {
    if (!estaActivado()) {
      const estado = await estadoRemoto();
      if (estado.requires) return { state: { error: null, install: estado.url } };
    }
    const st = await reloadTab(tabDef(s.tab), s);
    if (!estaActivado() || !contribuidaVista()) st.pared = "inicio";
    // Normal access is an activation too: take the id now, silently -- resolve asks again if
    // this flight never lands.
    try {
      pedirCliente();
    } catch {}
    return { state: st };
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
    if (target === "contribuciones") return { state: { view: "contribuciones", contrib: await estadoContrib() } };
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
 * The addon's base address. The token is the account: every stream is signed for it, and that
 * signature is where the connection limit lives, which is why the link service can hold more than
 * one of them.
 * `cuenta` is one of those other accounts -- already a full <host>/<token>, no marker to seal.
 *
 * The marker may only be substituted inside a URL's path or query -- never in the scheme, host,
 * userinfo, port or fragment -- so the host stays literal here and only the token is sealed.
 * The token is alphanumeric, so the path substitution is a byte-for-byte copy.
 */
const HOST = "https://lat-add.lzid.me";

function addonBase(cuenta) {
  if (cuenta) return String(cuenta).replace(/\/+$/, "");
  return HOST + "/" + kino.secret("addonToken");
}

// The addon sits behind Cloudflare, and the WAF answers 403 to the User-Agent Kino sends by
// default ("Kino/<version> (plugin <id>)"), so every call would fail before reaching the addon.
// A browser UA is what the addon sees from a phone; it is set explicitly and the kit leaves it
// alone (it only injects its own when the plugin sends none).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function addon(path, timeoutMs, cuenta) {
  const url = addonBase(cuenta) + path;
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

export async function home() {
  await null; // a throw before the first await cannot be caught by our caller
  await requireBeta();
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
    traza("LAT-ADD row failed", cat.key, e.message);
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
// The section's tabs are the screen's tabs without Inicio: one list, one source of truth.
const SECTION_TABS = TABS.filter((t) => t.value !== "inicio").map((t) => ({
  id: t.value,
  label: t.label,
  rows: t.rows,
}));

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

// The addon's loose bag-of-words search over its two searchable catalogs. Kino's search
// capability and the screen's own search box share it: same needle, same ranking.
async function buscar(text, hints) {
  const catalogs = CATALOGS.filter((c) => c.search);
  // `type` is only a hint in Kino, never a filter: order the addon's two searchable catalogs by it.
  if (hints && hints.type === "series") catalogs.reverse();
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
      traza("LAT-ADD search failed", cat.key, e.message);
    }
  }
  const titles = [text, ...(hints && hints.titles ? hints.titles : [])].filter(Boolean);
  // The addon matches a loose bag of words; put the closest titles first but keep the rest,
  // because a series may rightly be listed under a title another language does not share.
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
  await requireBeta();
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

// The resolution the addon claims for one copy: "4K" when it says so, else the NNNp written in
// its own name or title, else nothing -- which a report then simply omits rather than guessing.
function calidadDe(stream) {
  if (stream && stream.is4k === true) return "4K";
  const m = /(\d{3,4})p/.exec(String((stream && stream.title) || "") + " " + String((stream && stream.name) || ""));
  return m ? m[0] : "";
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
  const res = calidadDe(stream);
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

const PUERTA = "https://lat-add.juandrexter.workers.dev";
const CANAL_MAX = 4;

// The addon lists its donation-locked copy first, and that is the one that does not play.
const bloqueado = (s) => (s && s.behaviorHints && s.behaviorHints.notWebReady === true ? 1 : 0);

// "node8.lat-add.com/node8.lat-add.com/media/..." -- the addon's own alternate route, offered with
// the note "úsala si el directo se traba". It exists only on that host, so it stays where it is.
function esRutaAlterna(url) {
  try {
    const u = new URL(url);
    return u.pathname.slice(1).toLowerCase().startsWith(u.hostname.toLowerCase() + "/");
  } catch {
    return false;
  }
}

// --- who is asking -----------------------------------------------------------
//
// First activation asks the server for an id and keeps it; every resolve sends it back, and the
// server refuses a resolve that does not carry a known one. The id is not a secret -- it only
// says which device is counting its day.

const CLIENTE_KEY = "lat:cliente";
const ID_CLIENTE_RE = /^[0-9a-f]{32}$/;

function clienteGuardado() {
  try {
    const v = kino.storage.get(CLIENTE_KEY);
    const id = v && typeof v === "object" ? v.id : v;
    return typeof id === "string" && ID_CLIENTE_RE.test(id) ? id : "";
  } catch {
    return "";
  }
}

async function pedirCliente() {
  const guardado = clienteGuardado();
  if (guardado) return guardado;
  try {
    const r = await kino.fetch(PUERTA + "/v1/registro?t=" + encodeURIComponent(kino.secret("proxyToken")), {
      timeoutMs: 8000,
    });
    const d = r.json();
    if (r.ok && d && typeof d.id === "string" && ID_CLIENTE_RE.test(d.id)) {
      try {
        // the id alone, as text: storage converts values to strings, so an object would come back
        // as something this plugin could never recognise, and the device would register again
        kino.storage.set(CLIENTE_KEY, d.id);
      } catch {
        // an id that will not persist costs one extra registration per run; nothing else
      }
      traza("LAT-ADD cliente: registrado");
      return d.id;
    }
    traza("LAT-ADD cliente: registro http " + r.status);
  } catch (e) {
    traza("LAT-ADD cliente: " + ((e && e.message) || e));
  }
  return "";
}

/** What the Contribuciones panel draws: the server's count, never a local guess. */
async function estadoContrib() {
  const c = await pedirCliente();
  if (!c) return { error: true };
  try {
    const r = await kino.fetch(
      PUERTA + "/v1/estado?t=" + encodeURIComponent(kino.secret("proxyToken")) + "&c=" + encodeURIComponent(c),
      { timeoutMs: 8000 },
    );
    const d = r.json();
    if (r.ok && d && d.ok) return d;
    return { error: true };
  } catch {
    return { error: true };
  }
}

/**
 * Ask the link service for the addresses it will serve, and hand those to the player.
 *
 * A sealed secret only becomes its value inside kino.fetch: passed straight into a URL the player
 * fetches, the marker travels as text and is refused. So the marker is spent here, in a request
 * this plugin makes itself, and what comes back is an address that carries no secret at all.
 *
 * Null when there is no seal or the service will not answer: the caller then offers the origin
 * link itself, which is how the plugin behaved before, rather than a title that cannot start.
 * The one answer that is never a plain null is the day's limit: `{limite:true}` means the server
 * counted this device out, and the caller must stop instead of falling back to the origin.
 */
async function pedirEnlaces(ref, enlaces, bytes) {
  let t;
  try {
    t = kino.secret("proxyToken");
  } catch (e) {
    traza("LAT-ADD canal: sin sello (" + ((e && e.message) || e) + ")");
    return null;
  }
  if (!t) {
    traza("LAT-ADD canal: sin sello");
    return null;
  }

  let cliente = await pedirCliente();
  for (let intento = 0; intento < 2; intento++) {
    const res = await pedirUnaVez(cliente, t, ref, enlaces, bytes);
    if (res && res.reintentar && intento === 0) {
      // The worker does not know this id -- its records went away. Drop it, take a new one,
      // and ask exactly once more; a second refusal is a real failure, not a stale id.
      try {
        kino.storage.set(CLIENTE_KEY, "");
      } catch {}
      cliente = await pedirCliente();
      continue;
    }
    return res && res.reintentar ? null : res;
  }
  return null;
}

async function pedirUnaVez(cliente, t, ref, enlaces, bytes) {
  const q = ["k=" + encodeURIComponent(ref), "want=" + String(Math.max(0, Math.round(bytes || 0)))];
  for (const u of enlaces.slice(0, CANAL_MAX)) q.push("u=" + encodeURIComponent(u));
  q.push("t=" + encodeURIComponent(t));
  if (cliente) q.push("c=" + encodeURIComponent(cliente));

  const t0 = Date.now();
  try {
    const r = await kino.fetch(PUERTA + "/v1/link?" + q.join("&"), { timeoutMs: 15000 });
    const ms = Date.now() - t0;
    if (!r.ok) {
      let d = null;
      try {
        d = r.json();
      } catch {
        // a refusal with no body is still a refusal
      }
      if (r.status === 429 && d && d.error === "limite_dia") {
        traza("LAT-ADD canal: limite_dia ms=" + ms);
        return { urls: null, motivo: "limite", limite: true };
      }
      if (r.status === 401 && d && d.error === "cliente") {
        traza("LAT-ADD canal: cliente desconocido, se vuelve a registrar");
        return { reintentar: true };
      }
      traza("LAT-ADD canal: http " + r.status + " ms=" + ms);
      return null;
    }
    const data = r.json();
    const urls = data && Array.isArray(data.urls) ? data.urls.filter((x) => typeof x === "string" && x) : [];
    if (!urls.length) {
      // The service answered and holds nothing playable for this title: it measured every copy it
      // was given and none of them was the film. That is a real answer, not a fault, so it comes
      // back as an empty list rather than as null -- null means the service did not answer, and
      // the two have to be told apart because only one of them deserves a fallback link.
      traza("LAT-ADD canal: nada jugable (" + motivoCorto(data.motivo) + ") ms=" + ms);
      return { urls: [], motivo: data.motivo || "sin_fuente", vacio: true };
    }
    traza(
      "LAT-ADD canal: " +
        (data.verificado === true ? "listo" : "descartado (" + motivoCorto(data.motivo) + ")") +
        medirTexto(data) +
        " copias=" +
        urls.length +
        " ms=" +
        ms,
    );
    return { urls, motivo: data.motivo };
  } catch (e) {
    traza("LAT-ADD canal: " + ((e && (e.code || e.message)) || e) + " ms=" + (Date.now() - t0));
    return null;
  }
}

/**
 * The other addon accounts the link service holds, in the order they should be asked, for this
 * title. Empty when nothing else is configured or when the service is out of reach -- either way
 * the plugin keeps going with what it already holds.
 */
async function cuentasAlternas(ref) {
  try {
    const r = await kino.fetch(PUERTA + "/v1/accesos?t=" + encodeURIComponent(kino.secret("proxyToken")) + "&k=" + encodeURIComponent(String(ref || "").slice(0, 64)), {
      timeoutMs: 6000,
    });
    if (!r.ok) return [];
    const data = r.json();
    const lista = data && Array.isArray(data.accesos) ? data.accesos : [];
    return lista.filter((x) => typeof x === "string" && /^https:\/\//i.test(x) && x.length <= 300).slice(0, 3);
  } catch {
    return [];
  }
}

const MOTIVOS_CANAL = {
  bueno: "bueno",
  incompleto: "el servidor aún no tiene el archivo entero",
  corto: "dura menos de lo que dura una película",
  tamano: "el peso no coincide con lo anunciado",
  pequeno: "demasiado pequeño",
  sin_tamano: "sin peso declarado",
  tipo: "no es un archivo de vídeo",
  contenido: "no es un archivo de vídeo",
  red: "sin respuesta de la red",
  lenta: "sin respuesta a tiempo",
  destino: "destino no permitido",
  sin_medir: "sin medir",
  ritmo: "el peso no alcanza para la duración que dice",
  rango: "el servidor no deja leer el archivo por trozos",
  identidad: "es el mismo archivo que en otra obra",
  sin_fuente: "sin fuentes jugables",
};

// The verdicts that mean the file behind a copy is not the film the catalogue announced. They are
// the link service's own words, so a copy it refused with one of these is never handed to the
// player directly: that would put the rejected link on screen, which is exactly how a clip sold
// as a feature reaches somebody's evening.
const NO_ES_PELICULA = new Set(["tipo", "contenido", "corto", "ritmo", "rango", "identidad", "tamano", "pequeno"]);

/**
 * The service names its refusals in short words; a log line has to say what a person can act on.
 * Anything unrecognised is passed through untouched rather than hidden behind a generic label.
 */
function motivoCorto(m) {
  const s = String(m || "?");
  if (MOTIVOS_CANAL[s]) return MOTIVOS_CANAL[s];
  // "estado:" is seven characters: slicing at six leaves the colon in front of the number and the
  // log reads "respuesta :403".
  if (s.indexOf("estado:") === 0) return "respuesta " + s.slice(7);
  return s;
}

/** Size and length when the service measured them: 6.8 announced against 3.18 on disk, 131 min. */
function medirTexto(data) {
  const partes = [];
  if (Number.isFinite(data.gb)) partes.push(" gb=" + data.gb);
  if (Number.isFinite(data.min)) partes.push(" min=" + data.min);
  return partes.join("");
}

// --- the status report -------------------------------------------------------
//
// After every resolve, one small POST: what happened, how long it took, and the title when it
// has one. It can never change the answer -- a report that fails is swallowed, and a worker
// that keeps refusing buys the plugin ten minutes of silence instead of a retry loop. The
// token lives sealed in the manifest and is spent inside kino.fetch like every other one.

function motivoEstado(e) {
  const code = e && e.code ? String(e.code) : "";
  // The taxonomy the worker reads: only no_sources, timeout and error are counted as failures;
  // a beta wall or a spent day is the person's situation, not the service's health.
  if (code === "timeout") return "timeout";
  if (code === "auth_required" || code === "rate_limited") return "unsupported";
  if (code === "not_found") {
    return String((e && e.message) || "").indexOf("ref inválido") >= 0 ? "unsupported" : "no_sources";
  }
  return "error";
}

/**
 * When the status reports stop until. Storage converts every value it is given to text, so this
 * is kept as the epoch number itself and read back through one tolerant parse: the number, the
 * string it became, or the object an older build wrote. Anything unparseable reads as "no pause",
 * which only ever costs one extra report, never a stuck one.
 */
function statusPausaHasta() {
  try {
    const v = kino.storage.get(STATUS_PAUSA);
    if (v === null || v === undefined || v === "") return 0;
    if (typeof v === "object") return Number(v.hasta) || 0;
    const n = Number(String(v).replace(/[^0-9]/g, ""));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

async function reportar(ok, ms, e, ref) {
  try {
    let marca;
    try {
      marca = kino.secret("statusToken");
    } catch {
      return; // not declared in the manifest: reporting stays off, silently
    }
    if (!marca) return;

    const pausa = statusPausaHasta();
    if (pausa > Date.now()) return;

    const izquierda = 19000 - ms; // Kino's own resolve window: report only inside what is left
    if (izquierda < 1000) return;

    const cuerpo = { ok: !!ok, ms: ms };
    if (!ok) cuerpo.reason = motivoEstado(e);

    // Everything the status page draws besides ok/ms/reason. A field left out reads as "—" over
    // there, so each is sent only when this plugin actually knows it -- never as an empty string,
    // which would show up as a dash anyway and only cost bytes in a timed request.
    const id = String(ref || "");
    if (id) cuerpo.ref = id.slice(0, 120);
    const lenguaje = typeof kino.lang === "string" ? kino.lang : "";
    if (lenguaje) cuerpo.lang = lenguaje.slice(0, 12);
    const copias = Number(detalle.copias);
    if (Number.isFinite(copias) && copias > 0) cuerpo.streams = Math.min(99, Math.round(copias));
    const calidad = String(detalle.calidad || "");
    if (calidad) cuerpo.quality = calidad.slice(0, 12);
    const reintento = String(detalle.reintento || "");
    if (reintento) cuerpo.retry = reintento.slice(0, 60);
    const app = typeof kino.appVersion === "string" ? kino.appVersion : "";
    if (app) cuerpo.app = app.slice(0, 20);
    const version = typeof VERSION === "string" ? VERSION : "";
    if (version) cuerpo.version = version.slice(0, 20);
    const aparato = typeof kino.device === "string" ? kino.device : "";
    if (aparato) cuerpo.device = aparato.slice(0, 10);

    // The lines this plugin wrote during the run, newest first, as the worker reads them: an
    // array of strings, each already at the length the worker keeps. A single joined string is
    // silently discarded on the other end, which is how a report arrives with a number and
    // nothing anyone can act on. The worker trims again to 100 x 300.
    if (trazas.length) cuerpo.logs = trazas.slice(-100);

    const r = await kino.fetch(STATUS_URL + STATUS_RUTA, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + marca },
      body: JSON.stringify(cuerpo),
      timeoutMs: Math.min(2500, izquierda),
    });
    if (r.status === 401 || r.status === 403) {
      // The sealed value went stale: nothing here can rotate it, so the reports stop until the
      // plugin is republished. No retry, no log line with anything spendable in it.
      try {
        kino.storage.set(STATUS_PAUSA, String(Date.now() + 12 * 3600 * 1000));
        traza("LAT-ADD status: token rechazado, reportes en pausa");
      } catch {}
      return;
    }
    if (!r.ok) throw new Error("http " + r.status);
    try {
      kino.storage.set(STATUS_PAUSA, "0");
    } catch {}
  } catch (err) {
    try {
      kino.storage.set(STATUS_PAUSA, String(Date.now() + 10 * 60 * 1000));
      traza("LAT-ADD status: reporte no enviado, pausa de 10 min");
    } catch {
      // a status worker that cannot be reached is never the reason this plugin fails
    }
  }
}

async function resolveInterno(ref) {
  await null;
  const t0 = Date.now();
  // A report describes this resolve and no other: the lines and counts gathered for the run
  // before are dropped the moment a new one starts.
  trazas.length = 0;
  detalle = { copias: 0, calidad: "", reintento: "" };
  await requireBeta();
  const target = String(ref || "").trim();
  const episode = EPISODE_REF.exec(target);
  const movie = IMDB_ID.exec(target);
  if (!episode && !movie) throw kino.error("not_found", "ref inválido: " + target.slice(0, 40));
  const path = episode
    ? "/stream/series/" + episode[1] + ":" + Number(episode[2]) + ":" + Number(episode[3]) + ".json"
    : "/stream/movie/" + movie[0] + ".json";
  // One account's worth of playable copies, or a throw when that account has nothing for this
  // title. The account the plugin was installed with is asked first; the other accounts the link
  // service holds are asked only when this one has run out of connections.
  async function copiasDe(cuenta) {
    const data = await addon(path, 18000, cuenta);
    const streams = Array.isArray(data && data.streams) ? data.streams : [];
    const entradas = [];
    const seen = new Set();
    for (const s of streams) {
      // Only direct http(s) links play here: Kino has no torrent client and no streaming server,
      // so infoHash, nzbUrl, externalUrl and friends are dropped rather than offered and failed.
      const url = String((s && s.url) || "");
      if (!/^https?:\/\//i.test(url) || url.length > 2048) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      entradas.push({ url, stream: s });
    }
    if (!entradas.length) {
      throw kino.error("not_found", "no direct stream for " + target, {
        userMessage: "Esta fuente ya no tiene este título.",
      });
    }
    // The addon puts its donation-locked copy at the top of the list, and that one does not play;
    // the copy that does plays first here. Everything else keeps the addon's own order.
    entradas.sort((a, b) => bloqueado(a.stream) - bloqueado(b.stream));
    const copies = entradas.map((e, i) => ({
      url: e.url,
      stream: e.stream,
      label: copyLabel(e.stream, i),
      expiresInSeconds: expiryOf(e.url),
    }));

    copies[0].url = await honestUrl(copies[0].url, copies[0].stream);
    // The addon's own address for that copy, taken after the measurement: what the player gets
    // when the link service is out of reach is the link that was checked, never the one it
    // replaced -- a copy gets re-pointed precisely because the first host did not have the film.
    const crudo = copies[0].url;
    for (let i = 1; i < copies.length; i++) {
      if (!esRutaAlterna(copies[i].url)) copies[i].url = realMediaUrl(copies[i].url);
    }

    // The host rewrite can collapse two copies onto one link, so the list is closed again.
    const out = [];
    const used = new Set();
    for (const c of copies) {
      if (used.has(c.url)) continue;
      used.add(c.url);
      out.push({
        url: c.url,
        want: Math.round(advertisedGiB(c.stream && c.stream.title) * 1024 ** 3),
        label: c.label,
        expiresInSeconds: c.expiresInSeconds,
      });
    }
    // The size the addon advertises for the copy that goes out first: the log line says it, so it
    // travels back with the list instead of being looked up from a variable that lived outside.
    return { out, crudo, anuncio: entradas[0].stream ? advertisedGiB(entradas[0].stream.title) : 0 };
  }

  let elegido = null;
  let ultimo = null;
  try {
    elegido = await copiasDe(null);
  } catch (e) {
    ultimo = e;
  }
  if (!elegido) {
    for (const cuenta of await cuentasAlternas(target)) {
      try {
        elegido = await copiasDe(cuenta);
        break;
      } catch (e) {
        ultimo = e;
      }
    }
  }
  if (!elegido) throw ultimo;

  let out = elegido.out;
  let crudo = elegido.crudo;
  let anuncio0 = elegido.anuncio;

  // One call swaps the sealed marker for addresses on the link service; a copy it does not
  // answer for keeps its own link, so a fault there costs that copy and not the title.
  let dir = await pedirEnlaces(target, out.map((o) => o.url), out[0].want);

  // The day's ten titles are spent: no fallback, no rotation, no origin link. The person is
  // told the limit in the same words the wall used, and the report below says "unsupported".
  if (dir && dir.limite) {
    detalle.reintento = "limite_dia";
    throw kino.error("rate_limited", "daily limit reached", { userMessage: LIMITE_TEXTO });
  }

  // The account's links came back refused -- throttled (429) or dead (403: the signature expired
  // with it) -- or the service did not answer at all, or it answered with nothing playable because
  // every copy it was given measured as something other than the film. Either way the other
  // accounts the link service holds are asked for the same title, and the first one that is not
  // refused takes over: a new address signs fresh links, and that signature is where the quota
  // lives. The empty list goes through the same walk, because a different account can put a
  // different copy of the title on the table.
  const vacio = !!dir && Array.isArray(dir.urls) && !dir.urls.length;
  if (!dir || vacio || /^estado:4\d\d/.test(String(dir.motivo || ""))) {
    for (const cuenta of await cuentasAlternas(target)) {
      let otra;
      try {
        otra = await copiasDe(cuenta);
      } catch {
        continue;
      }
      const d2 = await pedirEnlaces(target, otra.out.map((o) => o.url), otra.out[0].want);
      if (d2 && d2.limite) {
        detalle.reintento = "limite_dia";
        throw kino.error("rate_limited", "daily limit reached", { userMessage: LIMITE_TEXTO });
      }
      if (!d2 || /^estado:4\d\d/.test(String(d2.motivo || ""))) continue;
      traza("LAT-ADD canal: cuenta alterna copias=" + d2.urls.length);
      detalle.reintento = "cuenta_alterna";
      out = otra.out;
      crudo = otra.crudo;
      anuncio0 = otra.anuncio;
      dir = d2;
      break;
    }
  }

  const direcciones = dir ? dir.urls : null;
  if (direcciones) {
    for (let i = 0; i < out.length && i < direcciones.length; i++) out[i].url = direcciones[i];
  }

  // Nothing playable under this title: the service measured every copy it was given and refused
  // all of them, and the other accounts it holds had nothing else to offer. This is the answer
  // that stops the player on a title instead of handing it the link that was just refused -- the
  // list of copies is empty because there are no copies, not because something broke.
  if (vacio && (!dir || !Array.isArray(dir.urls) || !dir.urls.length)) {
    traza("LAT-ADD resolve " + target + " sin jugables (" + motivoCorto(dir && dir.motivo) + ")");
    throw kino.error("not_found", "no playable source", {
      userMessage: "Esta fuente ya no tiene este título.",
    });
  }

  // The address the Stremio addon itself hands over, as the last copy -- unless the link service
  // already measured it and refused it, in which case the service's verdict stands and the player
  // stops on a copy it could not play rather than on the link that was rejected. When the service
  // did not answer at all there is no verdict to respect, and the origin link is what keeps the
  // title from becoming an error.
  const rechazado = !!dir && NO_ES_PELICULA.has(String((dir && dir.motivo) || ""));
  if (crudo && !rechazado && !out.some((o) => o.url === crudo)) {
    out.push({
      url: crudo,
      want: out[0].want,
      label: "Enlace original",
      expiresInSeconds: expiryOf(crudo),
    });
  }

  // What the report below sends: every copy Kino was handed, and the quality the addon claims
  // for the first of them.
  detalleDe(out);

  const stream = { url: out[0].url, label: out[0].label, expiresInSeconds: out[0].expiresInSeconds };
  if (out.length > 1) stream.alternatives = out.slice(1, 9);
  traza(
    "LAT-ADD resolve " +
      target +
      (anuncio0 > 0 ? " anuncio=" + anuncio0 + "GB" : "") +
      " copias=" +
      out.length +
      " canal=" +
      (direcciones ? "si" : "no") +
      " ms=" +
      (Date.now() - t0),
  );
  return stream;
}

/**
 * The export Kino calls: the resolve itself, then the report of how it went -- in that order,
 * with the report's own failures unable to reach the caller. The result that leaves here is
 * byte for byte what resolveInterno produced, or the same error it threw.
 */
export async function resolve(ref) {
  const t0 = Date.now();
  try {
    const r = await resolveInterno(ref);
    await reportar(true, Date.now() - t0, null, ref);
    return r;
  } catch (e) {
    await reportar(false, Date.now() - t0, e, ref);
    throw e;
  }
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
    const sellos = ["addonToken", "betaApiKey", "proxyToken", "statusToken"]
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
    traza(
      "LAT-ADD canal " +
        PUERTA +
        " " +
        (estadoSello("proxyToken") === "marcador" ? "listo" : "no disponible"),
    );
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
