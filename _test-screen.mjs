// Prueba la pantalla real de plugin.js con un kino de mentira: el muro, el cine con la
// estructura de Kinora (píldora, pestañas, hero en capas), los tres dispositivos y que el
// state cabe en los 64 KB.
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
const { checkScreenTree } = await import('./sdk/screen.mjs');

const STORAGE = '.kino-storage.json';
const SECRETS = JSON.parse(readFileSync('.kino-secrets.json', 'utf8'));
const FLAG = JSON.stringify({
  activado: true, plugin_id: 'lat-add', user_id: 1, username: 'tester',
  codigo: 'TEST-TEST-TEST', activado_en: 1797049108914,
});

function leer() { if (!existsSync(STORAGE)) return {}; try { return JSON.parse(readFileSync(STORAGE, 'utf8')); } catch { return {}; } }
function escribir(o) { if (!Object.keys(o).length) { if (existsSync(STORAGE)) unlinkSync(STORAGE); return; } writeFileSync(STORAGE, JSON.stringify(o), 'utf8'); }

// La respuesta real del panel hoy: pide código. `panel` la sustituye en cada prueba del muro
// remoto; `null` la deja tal cual.
const PANEL_REAL = { status: 200, body: { ok: true, id: 'lat-add', name: 'LAT-ADD', active: true, access_mode: 'beta', requires_code: true, install_url: null } };
let panel = null;
let panelLlamadas = 0;

globalThis.kino = {
  secret: (k) => SECRETS[k],
  config: { get: () => undefined },
  log: () => {},
  error(code, message, options) { return Object.assign(new Error(message), { code, ...(options || {}) }); },
  storage: {
    // The real kino.storage converts every value to text (docs/kino-api.md: "values are converted
    // to strings"). Mirroring that here is what catches a plugin storing an object and reading it
    // back as "[object Object]" -- a bug that stays invisible while the mock keeps objects whole.
    get: (k) => (k in leer() ? leer()[k] : undefined),
    set: (k, v) => { const s = leer(); s[k] = String(v); escribir(s); },
    remove: (k) => { const s = leer(); delete s[k]; escribir(s); },
  },
  rank: { sortBySimilarity: (list) => list },
  // `kino.fetch` responde con json() sincrónico, como Kino: el cuerpo se lee aquí y se devuelve
  // ya parseado. `panel` deja fingir la respuesta de /api/plugin/<id>, que es la que decide si
  // el muro está o no; null es la del worker de verdad.
  async fetch(url, opts) {
    if (String(url).indexOf('/api/plugin/') >= 0) {
      panelLlamadas++;
      if (panel === 'sin_red') throw new Error('sin red');
      const r = panel || PANEL_REAL;
      const text = JSON.stringify(r.body === undefined ? null : r.body);
      return {
        status: r.status, ok: r.status >= 200 && r.status < 300, headers: {},
        json: () => JSON.parse(text), text: () => text,
      };
    }
    // Las tres rutas del canal con cliente: fingidas, para que la pared de contribución no
    // dependa de la red ni de ningún enlace real.
    const responde = (status, body) => {
      const text = JSON.stringify(body);
      return { status, ok: status >= 200 && status < 300, headers: {}, json: () => JSON.parse(text), text: () => text };
    };
    if (String(url).indexOf('/v1/registro') >= 0) return responde(200, { ok: true, id: 'a'.repeat(32), links: 0 });
    if (String(url).indexOf('/v1/estado') >= 0) return responde(200, { ok: true, links: 1, ilimitado: true, limite: 10, resueltos: 0, quedan: -1 });
    if (String(url).indexOf('/v1/contribuir') >= 0) {
      let link = '';
      try { link = new URL(String(url)).searchParams.get('link') || ''; } catch { /* no link */ }
      const valido = link.indexOf('link-bueno') >= 0;
      // Como el worker: un link que desbloquea 4K lo dice en la respuesta, y solo ese.
      const cuatrok = valido && link.indexOf('4k') >= 0;
      return responde(valido ? 200 : 400, valido ? { ok: true, links: 1, cuatrok } : { ok: false, error: 'link' });
    }
    const r = await fetch(url, { method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {}, redirect: 'follow' });
    const headers = {};
    for (const [k, v] of r.headers) headers[k.toLowerCase()] = v;
    const text = await r.text();
    return { status: r.status, ok: r.ok, headers, json: () => JSON.parse(text), text: () => text };
  },
};

const plugin = await import('./plugin.js');

const SIZE_SCALE = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACING_SCALE = [0, 4, 8, 12, 16, 24, 32, 48];
const PADDING_KEYS = ['x', 'y', 'top', 'end', 'bottom', 'start'];

const phone = { device: 'phone', caps: [], insets: { top: 0, bottom: 0, left: 0, right: 0 }, lang: 'es' };
const inmersivo = { device: 'phone', caps: ['immersive'], insets: { top: 37, bottom: 24, left: 0, right: 0 }, lang: 'es' };
const tv = { device: 'tv', caps: ['immersive'], insets: { top: 0, bottom: 0, left: 0, right: 0 }, lang: 'es' };

let fallos = 0;
function chk(label, ok, extra) {
  if (!ok) fallos++;
  console.log(`${ok ? 'ok  ' : 'FALLO'}  ${label}${extra !== undefined ? `\\n        ${extra}` : ''}`);
}
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  // Además del cuerpo: la barra, su título, su cierre y sus acciones, que es donde viven el
  // logotipo y las pestañas de la TV.
  for (const k of ['body', 'child', 'children', 'appBar', 'title', 'leading', 'actions', 'floatingActionButton', 'bottomNavigationBar']) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => walk(c, fn));
    else walk(v, fn);
  }
}
function contar(tree, tipo) {
  let n = 0;
  walk(tree, (x) => { if (String(x.type).toLowerCase() === tipo.toLowerCase()) n++; });
  return n;
}
function contarKey(tree, clave) {
  let n = 0;
  walk(tree, (x) => { if (String(x.key || '') === clave) n++; });
  return n;
}
function primero(tree, tipo) {
  let out = null;
  walk(tree, (x) => { if (!out && String(x.type).toLowerCase() === tipo.toLowerCase()) out = x; });
  return out;
}
function offScale(tree) {
  const malos = [];
  const okSize = (v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v).every(([k, x]) => ['compact', 'medium', 'expanded'].includes(k) && SIZE_SCALE.includes(x))
      : typeof v === 'number' && SIZE_SCALE.includes(v);
  walk(tree, (n) => {
    const h = n.height ?? n.h;
    if (h !== undefined && !okSize(h)) malos.push(`h=${JSON.stringify(h)} (${n.type})`);
    const w = n.width ?? n.w;
    if (w !== undefined && !okSize(w)) malos.push(`w=${JSON.stringify(w)} (${n.type})`);
    const p = n.padding;
    if (p && typeof p === 'object') {
      const keys = Object.entries(p);
      // `padding` también acepta un mapa por tamaño ({ compact, medium, expanded }).
      const porTamano = keys.length > 0 && keys.every(([k]) => ['compact', 'medium', 'expanded'].includes(k));
      for (const [k, v] of keys) {
        if (porTamano) {
          if (typeof v !== 'number' || !SPACING_SCALE.includes(v)) malos.push(`padding.${k}=${JSON.stringify(v)} (${n.type})`);
        } else if (!PADDING_KEYS.includes(k)) malos.push(`padding.${k} (${n.type})`);
        else if (typeof v === 'number' && !SPACING_SCALE.includes(v)) malos.push(`padding.${k}=${v} (${n.type})`);
      }
    }
  });
  return malos;
}
function sinKey(tree) {
  const malos = [];
  walk(tree, (n) => { if (!n.key && n.type) malos.push(n.type); });
  return malos;
}

// --- 1. el muro (de fábrica) ------------------------------------------------
panel = PANEL_REAL; // el panel pide código: la prueba no depende del worker
escribir({});
const muro = await plugin.screen({ ...phone });
chk('muro: es un Scaffold con barra', muro.type === 'Scaffold' && muro.appBar?.type === 'AppBar', JSON.stringify({ type: muro.type, appBar: !!muro.appBar }));
chk('muro: la barra se funde y es compacta', muro.appBar?.mergeWithKinoBar === true && muro.appBar?.dense === true);
chk('muro: la barra cierra', muro.appBar?.leading?.onPressed?.close === true);
chk('muro: nunca inmersivo', !muro.immersive);
chk('muro: título exacto', JSON.stringify(muro).includes('Plugin en beta'));
chk('muro: texto exacto', JSON.stringify(muro).includes('Este plugin requiere un código beta para usarse'));
chk('muro: Form con su envío', contar(muro, 'form') === 1 && JSON.stringify(muro).includes('"onSubmitted":"betaContinue"'));
chk('muro: un solo campo', contar(muro, 'textfield') === 1);
chk('muro: botón de envío Continuar', JSON.stringify(muro).includes('"submit"') && JSON.stringify(muro).includes('Continuar'));
chk('muro: sin rieles', contar(muro, 'titlerail') === 0);
chk('muro: sin píldora', contarKey(muro, 'lat_pill') === 0);
const m1 = offScale(muro);
chk('muro: sin valor fuera de escala', m1.length === 0, m1.join(', '));
const k1 = sinKey(muro);
chk('muro: todo nodo lleva key', k1.length === 0, k1.join(', '));

const abierto0 = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...phone });
chk('muro: open no carga catálogo', abierto0.state.error === null && !abierto0.state.rows);

// --- 2. el código malo se queda en el muro ----------------------------------
const malo = await plugin.screenEvent({ name: 'betaContinue', value: { betaCode: 'AAAA-BBBB-CCCC' }, state: {}, lang: 'es' });
chk('código inventado → aviso en el muro', typeof malo.state?.error === 'string' && malo.state.error.length > 0, JSON.stringify(malo.state));
const muroError = await plugin.screen({ state: malo.state, ...phone });
chk('el aviso llega a la vista', JSON.stringify(muroError).includes(String(malo.state.error)));

const vacio = await plugin.screenEvent({ name: 'betaContinue', state: {}, lang: 'es' });
chk('sin código → aviso sin gastarlo', typeof vacio.state?.error === 'string');

// --- 2b. el interruptor del panel, sin caché ---------------------------------
// El panel dice si el muro existe (`requires_code`). Nada se guarda: cada pantalla vuelve a
// preguntar, que es lo que hace que el interruptor del panel surta efecto al momento.
const panelAbierto = { status: 200, body: { ok: true, id: 'lat-add', active: true, access_mode: 'open', requires_code: false, install_url: null } };

panel = panelAbierto;
escribir({});
const sinMuro = await plugin.screen({ ...phone });
chk('panel abierto: el muro no aparece', !JSON.stringify(sinMuro).includes('Plugin en beta'));
chk('panel abierto: se dibuja el cine', contarKey(sinMuro, 'lat_pill') === 1, `pildora=${contarKey(sinMuro, 'lat_pill')}`);
chk('panel abierto: home pasa sin código', (await plugin.home()).length > 0);
chk('panel abierto: section pasa sin código', (await plugin.section({})).rows.length > 0);
const openAbierto = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...phone });
chk('panel abierto: open carga el catálogo', Array.isArray(openAbierto.state.rows) && openAbierto.state.rows.length > 0, `filas=${openAbierto.state.rows?.length}`);

const llamadas = panelLlamadas;
await plugin.screen({ ...phone });
chk('sin caché: cada pantalla vuelve a preguntar', panelLlamadas === llamadas + 1, `${llamadas} → ${panelLlamadas}`);

panel = PANEL_REAL;
escribir({});
const conMuro = await plugin.screen({ ...phone });
chk('panel cerrado: el muro vuelve', JSON.stringify(conMuro).includes('Plugin en beta'));
let bloqueadoPanel = null;
try { await plugin.home(); } catch (e) { bloqueadoPanel = e; }
chk('panel cerrado: home bloqueado', bloqueadoPanel?.code === 'auth_required', `${bloqueadoPanel?.code}`);

// 401 y 404 son falta de configuración del panel, nunca un código malo: sin muro.
panel = { status: 401 };
chk('401: sin muro', !JSON.stringify(await plugin.screen({ ...phone })).includes('Plugin en beta'));
panel = { status: 404 };
chk('404: sin muro', !JSON.stringify(await plugin.screen({ ...phone })).includes('Plugin en beta'));

// Todo lo demás falla cerrado: el muro se queda.
panel = { status: 500 };
chk('500: el muro se queda', JSON.stringify(await plugin.screen({ ...phone })).includes('Plugin en beta'));
panel = { status: 200, body: { ok: true } };
chk('sin requires_code: el muro se queda', JSON.stringify(await plugin.screen({ ...phone })).includes('Plugin en beta'));
panel = 'sin_red';
chk('sin red: el muro se queda', JSON.stringify(await plugin.screen({ ...phone })).includes('Plugin en beta'));

// Con la bandera local el panel ni se pregunta: la validación ya se hizo una vez.
panel = PANEL_REAL;
escribir({ 'beta:activation': FLAG });
const antes = panelLlamadas;
await plugin.screen({ ...phone });
await plugin.home();
chk('con bandera local: el panel no se pregunta', panelLlamadas === antes, `${antes} → ${panelLlamadas}`);

// La URL de instalación del panel, cuando la trae, sale en el muro.
panel = { status: 200, body: { ok: true, requires_code: true, active: true, access_mode: 'beta', install_url: 'https://lat-add.lzid.me/xw30q9PEUpWNNLaOM5NeUpcMFdyXuGKx/manifest.json' } };
escribir({});
const conUrl = await plugin.screen({ ...phone });
chk('muro: muestra la URL de instalación', JSON.stringify(conUrl).includes('Coloca esta URL en Kino para instalar:'));
chk('muro: la URL es un enlace', JSON.stringify(conUrl).includes('https://lat-add.lzid.me/xw30q9PEUpWNNLaOM5NeUpcMFdyXuGKx/manifest.json'));

panel = PANEL_REAL;

// --- 3. el cine (con marca) --------------------------------------------------
escribir({ 'beta:activation': FLAG });
const abierto = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...phone });
const st = abierto.state;
const bytes = JSON.stringify(st).length;
chk('state cabe en 64 KB', bytes <= 65536, `${bytes} / 65536 bytes`);
chk('state trae rieles', Array.isArray(st.rows) && st.rows.length >= 4, `filas=${st.rows?.length}`);
chk('state trae el héroe como lista', Array.isArray(st.hero) && st.hero.length >= 1, `slides=${st.hero?.length} (máx 5)`);
chk('el héroe lleva imagen', typeof st.hero?.[0]?.image === 'string');
chk('ningún riel lleva backdrop', st.rows.every((r) => r.items.every((i) => !i.backdrop)));
chk('cada riel ≤ 60 elementos', st.rows.every((r) => r.items.length <= 60), `máx=${Math.max(...st.rows.map((r) => r.items.length))}`);

// --- 3b. el muro de contribución ---------------------------------------------
// Aparece una vez, dentro de la pantalla, después del código beta: cuatro estados con la copia
// exacta, y solo Continuar la despide para siempre.
const pared0 = await plugin.screen({ state: st, ...phone });
chk('contribución: aparece tras activar', JSON.stringify(pared0).includes('Primero que todo...'));
chk(
  'contribución: texto exacto',
  JSON.stringify(pared0).includes(
    'Este plugin usa un servidor para resolver y autenticar con los nodos de LAT-ADD. Pero este servidor será limitado por mucho uso, causando fallos. Tú puedes ayudar, y a cambio recibir más uso.',
  ),
);
chk('contribución: Ayudar y Cancelar', JSON.stringify(pared0).includes('Ayudar') && JSON.stringify(pared0).includes('Cancelar'));
chk('contribución: Scaffold con cierre', pared0.type === 'Scaffold' && pared0.appBar?.leading?.onPressed?.close === true);
chk('contribución: sin píldora ni rieles', contarKey(pared0, 'lat_pill') === 0 && contar(pared0, 'titleRail') === 0);
const cp1 = offScale(pared0);
chk('contribución: sin valor fuera de escala', cp1.length === 0, cp1.join(', '));
const ck1 = sinKey(pared0);
chk('contribución: todo nodo lleva key', ck1.length === 0, ck1.join(', '));

// Ayudar abre el formulario del link, con su copia y su envío.
const stLink = (await plugin.screenEvent({ name: 'contribAyudar', state: st, lang: 'es' })).state;
chk('contribución: Ayudar pasa al link', stLink.pared === 'link');
const vistaLink = await plugin.screen({ state: stLink, ...phone });
chk('link: título exacto', JSON.stringify(vistaLink).includes('Ayuda con tu link'));
chk(
  'link: texto exacto',
  JSON.stringify(vistaLink).includes(
    'Pega aquí abajo tu link de acceso de LAT-ADD. Se guardará de manera segura en los servidores y solo se usará para autenticación con los nodos, mejorando velocidad y reproducción.',
  ),
);
chk('link: un campo', contar(vistaLink, 'textfield') === 1);
chk('link: botón Guardar link', JSON.stringify(vistaLink).includes('Guardar link'));
chk('link: el envío es contribGuardar', JSON.stringify(vistaLink).includes('"onSubmitted":"contribGuardar"'));

// El servidor rechaza el link → el estado de inválido, con su copia y sus dos salidas.
const stMalo = (
  await plugin.screenEvent({ name: 'contribGuardar', value: { contribLink: 'https://ejemplo.com/manifest.json' }, state: stLink, lang: 'es' })
).state;
chk('link malo → inválido', stMalo.pared === 'invalido', stMalo.pared);
const vistaMalo = await plugin.screen({ state: stMalo, ...phone });
chk('inválido: título exacto', JSON.stringify(vistaMalo).includes('Link inválido'));
chk(
  'inválido: texto exacto',
  JSON.stringify(vistaMalo).includes(
    'Tu link no es válido, está desactivado o baneado. Puedes reintentar y colocar otro link o continuar sin contribuir.',
  ),
);
chk('inválido: Reintentar y Continuar', JSON.stringify(vistaMalo).includes('Reintentar') && JSON.stringify(vistaMalo).includes('Continuar'));

// Reintentar vuelve al formulario.
const stReintento = (await plugin.screenEvent({ name: 'contribReintentar', state: stMalo, lang: 'es' })).state;
chk('inválido: Reintentar vuelve al link', stReintento.pared === 'link');

// Un link bueno → las gracias.
const stGracias = (
  await plugin.screenEvent({ name: 'contribGuardar', value: { contribLink: 'https://lat-add.lzid.me/link-bueno-prueba' }, state: stReintento, lang: 'es' })
).state;
chk('link bueno → gracias', stGracias.pared === 'gracias', stGracias.pared);
const vistaGracias = await plugin.screen({ state: stGracias, ...phone });
chk('gracias: título exacto', JSON.stringify(vistaGracias).includes('GRACIAS!'));
chk(
  'gracias: texto exacto',
  JSON.stringify(vistaGracias).includes(
    'Con esta contribución ayudarás al desarrollo y mantendrás todo funcional. Ahora has desbloqueado uso ilimitado mientras tu link sea valido',
  ),
);
chk('gracias: Continuar', JSON.stringify(vistaGracias).includes('Continuar'));

// Un link con 4K → la pantalla de agradecimiento grande, con su copia exacta.
const stGracias4k = (
  await plugin.screenEvent({ name: 'contribGuardar', value: { contribLink: 'https://lat-add.lzid.me/link-bueno-prueba-4k' }, state: stReintento, lang: 'es' })
).state;
chk('link 4K → gracias4k', stGracias4k.pared === 'gracias4k', stGracias4k.pared);
const vistaGracias4k = await plugin.screen({ state: stGracias4k, ...phone });
chk('gracias4k: título exacto', JSON.stringify(vistaGracias4k).includes('MUCHAAS GRACIAAS!'));
chk(
  'gracias4k: texto exacto',
  JSON.stringify(vistaGracias4k).includes(
    'Has donado un link 4K! GRACIAS POR TU CONTRIBUCIÓN! Ayudarás mucho a la comunidad, y tendrás acceso ilimitado!',
  ),
);
chk('gracias4k: Continuar', JSON.stringify(vistaGracias4k).includes('Continuar'));
chk('gracias4k: no dice las gracias normales', !JSON.stringify(vistaGracias4k).includes('Con esta contribución ayudarás al desarrollo'));
const errGracias4k = checkScreenTree(JSON.parse(JSON.stringify(vistaGracias4k)), 'es', undefined, { settings: false, apiVersion: 35 });
const listaG4k = Array.isArray(errGracias4k) ? errGracias4k : errGracias4k?.errors || errGracias4k?.issues || [];
chk('gracias4k: checkScreenTree sin errores', !listaG4k || listaG4k.length === 0, JSON.stringify(errGracias4k)?.slice(0, 400));

// Cancelar → uso normal, con sus dos botones.
const stLimite = (await plugin.screenEvent({ name: 'contribCancelar', state: st, lang: 'es' })).state;
chk('contribución: Cancelar pasa a uso normal', stLimite.pared === 'limite');
const vistaLimite = await plugin.screen({ state: stLimite, ...phone });
chk('uso normal: título exacto', JSON.stringify(vistaLimite).includes('Uso normal'));
chk(
  'uso normal: texto exacto',
  JSON.stringify(vistaLimite).includes(
    'Las contribuciones mantienen todo funcionando. Si has elegido no contribuir, para mantener todo funcional, se te pondrá un límite de uso. Tu dispositivo podrá llamar solo 10 veces al servidor durante este día.',
  ),
);
chk('uso normal: Contribuir y Continuar', JSON.stringify(vistaLimite).includes('Contribuir') && JSON.stringify(vistaLimite).includes('Continuar'));

// Continuar despide la muro para siempre: marca la vista y devuelve el catálogo.
const tras = await plugin.screenEvent({ name: 'contribContinuar', state: st, lang: 'es', ...phone });
chk('contribución: Continuar deja la marca', leer()['lat:contrib'] === '1', JSON.stringify(leer()['lat:contrib']));
chk('contribución: Continuar devuelve el catálogo', Array.isArray(tras.state.rows) && tras.state.rows.length > 0 && !tras.state.pared, `filas=${tras.state.rows?.length}`);
const trasVista = await plugin.screen({ state: tras.state, ...phone });
chk('contribución: ya no vuelve a aparecer', !JSON.stringify(trasVista).includes('Primero que todo...'));
Object.assign(st, { pared: null });

// --- 4. teléfono -------------------------------------------------------------
const cine = await plugin.screen({ state: st, ...phone });
chk('phone: es una pila con scroll', (() => { const b = primero(cine, 'SingleChildScrollView'); return !!b; })());
chk('phone: tiene la píldora', contarKey(cine, 'lat_pill') === 1, `n=${contarKey(cine, 'lat_pill')}`);
chk('phone: sin barra', !cine.appBar);
chk('phone: no inmersiva', !cine.immersive);
chk('phone: rieles', contar(cine, 'titleRail') >= 4, `n=${contar(cine, 'titleRail')}`);
const c1 = offScale(cine);
chk('phone: sin valor fuera de escala', c1.length === 0, c1.join(', '));
const k2 = sinKey(cine);
chk('phone: todo nodo lleva key', k2.length === 0, k2.slice(0, 8).join(', '));

const hero = primero(cine, 'heroCard') || primero(cine, 'pageView') || primero(cine, 'box');
chk('phone: el héroe se dibuja', !!hero, `tipo=${hero?.type}`);
const slides = [];
walk(cine, (n) => { if (String(n.key || '').indexOf('lat_slide_') === 0 && n.type === 'Stack') slides.push(n); });
chk('phone: hasta 5 diapositivas', slides.length >= 1 && slides.length <= 5, `n=${slides.length}`);
chk('phone: cada diapositiva mide 480', slides.every((s) => s.h === 480), `h=${slides.map((s) => s.h).join(',')}`);
chk('phone: la diapositiva lleva scrim', slides.every((s) => JSON.stringify(s).includes('lat_scrim_')));
  // El scrim solo funciona si `cover` no lo recorta el alto: con un hueco de pantalla x 320 la
  // imagen se ve entera de arriba a abajo solo si su relacion ancho/alto es MENOR o igual que la
  // del hueco. Un telefono da 1.22:1 y una TV 6:1; a 2048x128 (16:1) cover recortaba el alto y
  // lo que quedaba era una lavada plana de un 31 % sin fundido ni pie en #0B0D1A. Se pide que
  // la imagen no sea mas ancha que 1.3:1, con margen, para que el fundido llegue al pie.
(() => {
  let nodo = null;
  walk(cine, (n) => { if (!nodo && String(n.key || '').indexOf('lat_scrim_') === 0) nodo = n; });
  chk('phone: el scrim existe como nodo', !!nodo, '');
  if (!nodo) return;
  const ihdr = (u) => {
    const b = Buffer.from(String(u).slice(String(u).indexOf(',') + 1), 'base64');
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), tipo: b.subarray(12, 16).toString('ascii') };
  };
  const g = ihdr(nodo.url);
  chk('scrim: es un PNG con alfa', g.tipo === 'IHDR', g.tipo);
  chk('scrim: el hueco es 320 de alto', nodo.h === 320 && nodo.positioned?.height === 320, `h=${nodo.h} pos=${nodo.positioned?.height}`);
  chk('scrim: no es más ancha que el hueco, que es lo que cover recorta', g.w / g.h <= 1.3, `${g.w}x${g.h} = ${(g.w / g.h).toFixed(1)}:1`);
  chk('scrim: cabe en los 200000 caracteres que Kino deja', String(nodo.url).length <= 200000, `${String(nodo.url).length}`);
  chk('scrim: el pie es #0B0D1A a opacidad total', (() => {
    const b = Buffer.from(String(nodo.url).slice(String(nodo.url).indexOf(',') + 1), 'base64');
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    // colorType 6 = RGBA y el generador escribe filtro None, así que las filas van de corrido y
    // el último píxel son los cuatro últimos bytes del IDAT.
    let off = 8;
    let idat = null;
    while (off < b.length) {
      const len = b.readUInt32BE(off);
      const tipo = b.subarray(off + 4, off + 8).toString('ascii');
      if (tipo === 'IDAT') idat = b.subarray(off + 8, off + 8 + len);
      if (tipo === 'IEND') break;
      off += 12 + len;
    }
    if (!idat) return false;
    const raw = inflateSync(idat);
    const px = Buffer.from([11, 13, 26, 255]); // #0B0D1A opaco
    return Buffer.compare(raw.subarray(raw.length - 4), px) === 0 && w * h > 0 && h >= 128;
  })(), `alto=${nodo.h}`);
})();
chk('phone: la diapositiva lleva imagen', slides.every((s) => JSON.stringify(s).includes('lat_slide_img_')));
chk('phone: con Reproducir y Ficha', JSON.stringify(cine).includes('Reproducir') && JSON.stringify(cine).includes('Ficha'));
chk('phone: sin el muro', !JSON.stringify(cine).includes('Plugin en beta'));

// --- 5. inmersivo ------------------------------------------------------------
const inm = await plugin.screen({ state: st, ...inmersivo });
chk('inmersivo: marcado', inm.immersive === true);
chk('inmersivo: sin barra', !inm.appBar);
chk('inmersivo: con píldora', contarKey(inm, 'lat_pill') === 1);
chk('inmersivo: con las dos esquinas libres', (() => {
  // Los botones flotantes están dentro de la pila y el Close de Kino no tiene nada encima.
  const buscado = [];
  walk(inm, (n) => { if (String(n.key || '').indexOf('_holder') > 0) buscado.push(n); });
  return buscado.length === 2 && buscado.every((n) => n.positioned && typeof n.positioned.right === 'number');
})(), '');
const i1 = offScale(inm);
chk('inmersivo: sin valor fuera de escala', i1.length === 0, i1.join(', '));

// --- 6. TV -------------------------------------------------------------------
const pantallaTv = await plugin.screen({ state: st, ...tv });
chk('tv: tiene barra', pantallaTv.appBar?.type === 'AppBar');
chk('tv: la barra lleva el logotipo y las pestañas', JSON.stringify(pantallaTv.appBar?.title || {}).includes('lat_mark') && contar(pantallaTv, 'tabBar') === 1);
chk('tv: la barra cierra', pantallaTv.appBar?.leading?.onPressed?.close === true);
chk('tv: la barra busca y recarga', (pantallaTv.appBar?.actions || []).length === 2);
chk('tv: nunca inmersiva', !pantallaTv.immersive);
chk('tv: sin píldora', contarKey(pantallaTv, 'lat_pill') === 0);
chk('tv: la página scrollea', contar(pantallaTv, 'SingleChildScrollView') >= 1);
chk('tv: rieles', contar(pantallaTv, 'titleRail') >= 4, `n=${contar(pantallaTv, 'titleRail')}`);
const t1 = offScale(pantallaTv);
chk('tv: sin valor fuera de escala', t1.length === 0, t1.join(', '));

// --- 7. carga y vacío --------------------------------------------------------
const cargando = await plugin.screen({ ...phone });
chk('carga: son esqueletos, no un spinner', contar(cargando, 'Skeleton') === 2, `n=${contar(cargando, 'Skeleton')}`);
chk('carga: no dice "Sin contenido"', !JSON.stringify(cargando).includes('Sin contenido'));
const vacia = await plugin.screen({ state: { rows: [], hero: [], loaded: true }, ...phone });
chk('vacío: emptyState con la marca puesta', contar(vacia, 'emptyState') === 1 && JSON.stringify(vacia).includes('Sin contenido'));

// --- 8. navegación -----------------------------------------------------------
const menu = await plugin.screenEvent({ name: 'nav.menu', state: st, lang: 'es' });
chk('nav.menu → vista de menú', menu.state.view === 'menu');
const menuVista = await plugin.screen({ state: menu.state, ...phone });
chk('el menú se dibuja', contarKey(menuVista, 'lat_menu_inicio') === 1 && JSON.stringify(menuVista).includes('Inicio'));
const alMenu = await plugin.screenEvent({ name: 'nav.peliculas', state: st, lang: 'es' });
chk('nav.peliculas → recarga esa pestaña', alMenu.state.tab === 'peliculas' && alMenu.state.loaded === true, `tab=${alMenu.state.tab} filas=${alMenu.state.rows?.length}`);
const enPeliculas = await plugin.screen({ state: alMenu.state, ...phone });
chk('en Películas: sigue en home', !!enPeliculas.body);
const buscarVista = await plugin.screenEvent({ name: 'open_search', state: st, lang: 'es' });
chk('open_search → vista de búsqueda', buscarVista.state.view === 'search');
const buscador = await plugin.screen({ state: buscarVista.state, ...phone });
chk('el buscador se dibuja', contar(buscador, 'textfield') === 1 && JSON.stringify(buscador).includes('Buscar en LAT-ADD'));

const resultado = await plugin.screenEvent({ name: 'search', value: 'avengers', state: st, lang: 'es' });
chk('search devuelve resultados', Array.isArray(resultado.state.searchItems) && resultado.state.searchItems.length > 0, `n=${resultado.state.searchItems?.length}`);
chk('search deja el state sin rieles', Array.isArray(resultado.state.rows) && resultado.state.rows.length === 0);
if (resultado.state.searchItems?.length) {
  const conGrid = await plugin.screen({ state: resultado.state, ...phone });
  chk('la rejilla se dibuja', contar(conGrid, 'titleGrid') === 1, `n=${contar(conGrid, 'titleGrid')}`);
}

// --- 9. las acciones del héroe ya no son suyas -------------------------------
// Cada diapositiva lleva sus botones como `go`, como Kinora: sin eventos, sin estado que
// perder al cambiar de pestaña.
const primerSlide = slides[0];
const botones = [];
walk(primerSlide, (n) => { if (n.onPressed && n.onPressed.go) botones.push(n.onPressed.go); });
chk('los botones del héroe abren la ficha y la reproducción', botones.length === 2 && botones.some((g) => g.play) && botones.some((g) => g.title), JSON.stringify(botones));
chk('los `go` llevan ref, id, kind y title', botones.every((g) => {
  const d = g.play || g.title;
  return d && d.ref && d.id && d.kind && d.title;
}));

// --- 10. el resto del plugin sigue igual -------------------------------------
chk('home abierto con la marca', (await plugin.home()).length > 0);
escribir({});
let bloqueado = null;
try { await plugin.home(); } catch (e) { bloqueado = e; }
chk('home bloqueado sin marca', bloqueado?.code === 'auth_required', `${bloqueado?.code}: ${bloqueado?.userMessage}`);
chk('section bloqueado sin marca', await (async () => { try { await plugin.section({}); return false; } catch (e) { return e.code === 'auth_required'; } })());

const settings = JSON.parse(readFileSync('kino-plugin.json', 'utf8'));
chk('manifest sin settings', settings.settings === undefined);
chk('manifest sin appThemes', settings.appThemes === undefined);
chk('manifest con screen', typeof settings.screen?.label === 'string');
chk('manifest menuOpens screen', settings.screen?.menuOpens === 'screen');
chk('manifest opensFrom settings', Array.isArray(settings.screen?.opensFrom) && settings.screen.opensFrom.includes('settings'));
chk('manifest capability screen', settings.capabilities.includes('screen'));
chk('manifest apiVersion 35', settings.apiVersion === 35);

if (existsSync(STORAGE)) unlinkSync(STORAGE);
console.log(`\\n${fallos === 0 ? 'TODO EN VERDE' : fallos + ' FALLOS'}`);
process.exit(fallos === 0 ? 0 : 1);
