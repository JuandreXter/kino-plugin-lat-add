// Prueba la pantalla real de plugin.js con un kino de mentira que lee y escribe
// .kino-storage.json igual que el kit. Compara además contra lo que Kino exige de verdad:
// la página larga tiene que scrollear, el padding por lado es start/end, la TV no es
// inmersiva, y cada nodo lleva key.
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const STORAGE = '.kino-storage.json';
const SECRETS = JSON.parse(readFileSync('.kino-secrets.json', 'utf8'));
const FLAG = JSON.stringify({
  activado: true, plugin_id: 'lat-add', user_id: 1, username: 'tester',
  codigo: 'TEST-TEST-TEST', activado_en: 1797049108914,
});

function leer() { if (!existsSync(STORAGE)) return {}; try { return JSON.parse(readFileSync(STORAGE, 'utf8')); } catch { return {}; } }
function escribir(o) { if (!Object.keys(o).length) { if (existsSync(STORAGE)) unlinkSync(STORAGE); return; } writeFileSync(STORAGE, JSON.stringify(o), 'utf8'); }

globalThis.kino = {
  secret: (k) => SECRETS[k],
  config: { get: () => undefined },
  log: () => {},
  error(code, message, options) { return Object.assign(new Error(message), { code, ...(options || {}) }); },
  storage: {
    get: (k) => (k in leer() ? leer()[k] : undefined),
    set: (k, v) => { const s = leer(); s[k] = v; escribir(s); },
    remove: (k) => { const s = leer(); delete s[k]; escribir(s); },
  },
  async fetch(url, opts) {
    const r = await fetch(url, { method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {}, redirect: 'follow' });
    const headers = {};
    for (const [k, v] of r.headers) headers[k.toLowerCase()] = v;
    let body = null;
    return { status: r.status, ok: r.ok, headers, json: async () => (body ??= await r.json()), text: async () => (body ??= await r.text()) };
  },
};

const plugin = await import('./plugin.js');

const SIZE_SCALE = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACING_SCALE = [0, 4, 8, 12, 16, 24, 32, 48];
const PADDING_KEYS = ['x', 'y', 'top', 'end', 'bottom', 'start'];
const ctx = { caps: ['immersive'], insets: { top: 37, bottom: 24, left: 0, right: 0 }, device: 'phone' };
const tv = { ...ctx, device: 'tv' };

let fallos = 0;
function chk(label, ok, extra) {
  if (!ok) fallos++;
  console.log(`${ok ? 'ok  ' : 'FALLO'}  ${label}${extra !== undefined ? `\n        ${extra}` : ''}`);
}
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const k of ['body', 'child', 'children']) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => walk(c, fn));
    else walk(v, fn);
  }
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
      for (const [k, v] of Object.entries(p)) {
        if (!PADDING_KEYS.includes(k)) malos.push(`padding.${k} (${n.type})`);
        else if (typeof v === 'number' && !SPACING_SCALE.includes(v)) malos.push(`padding.${k}=${v} (${n.type})`);
      }
    }
  });
  return malos;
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
function sinKey(tree) {
  const malos = [];
  walk(tree, (n) => { if (!n.key && n.type) malos.push(n.type); });
  return malos;
}

// --- 1. muro cerrado (de fábrica) ------------------------------------------
escribir({});
const muro = await plugin.screen({ ...ctx });
const m1 = offScale(muro);
chk('muro: sin valor fuera de escala', m1.length === 0, m1.join(', '));
chk('muro: la página scrollea', contar(muro, 'SingleChildScrollView') === 1, `n=${contar(muro, 'SingleChildScrollView')}`);
chk('muro: inmersivo en el teléfono', muro.immersive === true);
chk('muro: sin AppBar inmersivo', !muro.appBar);
chk('muro: título exacto', JSON.stringify(muro).includes('Plugin en beta'));
chk('muro: texto exacto', JSON.stringify(muro).includes('Este plugin requiere un código beta para usarse'));
chk('muro: un solo campo', contar(muro, 'textfield') === 1);
chk('muro: botón Continuar', JSON.stringify(muro).includes('Continuar'));
chk('muro: sin rieles', contar(muro, 'titlerail') === 0);
const k1 = sinKey(muro);
chk('muro: todo nodo lleva key', k1.length === 0, k1.join(', '));

const open0 = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx });
chk('muro: open no carga catálogo', Array.isArray(open0.state.rows) && open0.state.rows.length === 0);
chk('muro: el state no lleva catálogo', JSON.stringify(open0.state).length < 200, `${JSON.stringify(open0.state).length} bytes`);

// --- 2. sin caps: el Kino viejo no es inmersivo -----------------------------
const plano = await plugin.screen({ caps: undefined, insets: undefined });
chk('sin caps: no inmensivo', !plano.immersive);
chk('sin caps: dibuja el AppBar', !!plano.appBar);
chk('sin caps: la página scrollea', contar(plano, 'SingleChildScrollView') === 1);
const m2 = offScale(plano);
chk('sin caps: sin valor fuera de escala', m2.length === 0, m2.join(', '));

// --- 3. la TV nunca es inmersiva -------------------------------------------
const pantallaTv = await plugin.screen({ ...tv, state: { hero: null, rows: [] } });
chk('tv: no inmersiva', !pantallaTv.immersive);
chk('tv: tiene AppBar', !!pantallaTv.appBar);
chk('tv: AppBar compacto y con salida', pantallaTv.appBar?.mergeWithKinoBar === true && pantallaTv.appBar?.dense === true && pantallaTv.appBar?.leading != null);
const m3 = offScale(pantallaTv);
chk('tv: sin valor fuera de escala', m3.length === 0, m3.join(', '));

// --- 4. estado de carga -----------------------------------------------------
escribir({ 'beta:activation': FLAG });
const cargando = await plugin.screen({ ...ctx });
chk('carga: es un skeleton, no un spinner', contar(cargando, 'skeleton') > 0, `n=${contar(cargando, 'skeleton')}`);
chk('carga: la página scrollea', contar(cargando, 'SingleChildScrollView') === 1);
chk('carga: no dice "Sin contenido"', !JSON.stringify(cargando).includes('Sin contenido'));
chk('carga: inmersiva', cargando.immersive === true);
const m4 = offScale(cargando);
chk('carga: sin valor fuera de escala', m4.length === 0, m4.join(', '));

// --- 5. el código malo se queda en el muro ---------------------------------
// El muro solo deja validar con el plugin cerrado, así que se borra la marca primero.
escribir({});
const malo = await plugin.screenEvent({ name: 'betaContinue', state: { inputs: { betaCode: 'AAAA-BBBB-CCCC' } }, lang: 'es' });
chk('código inventado → aviso en el muro', typeof malo.state?.wall?.error === 'string' && malo.state.wall.error.length > 0, JSON.stringify(malo.state?.wall));
chk('código inventado: no abre el catálogo', !malo.state?.hero);
const vacio = await plugin.screenEvent({ name: 'betaContinue', state: { inputs: {} }, lang: 'es' });
chk('sin código → aviso sin gastarlo', typeof vacio.state?.wall?.error === 'string');
const muroTrasError = await plugin.screen({ state: { wall: malo.state.wall }, ...ctx });
chk('el aviso llega a la vista', JSON.stringify(muroTrasError).includes(String(malo.state.wall.error)));

// --- 6. cine ---------------------------------------------------------------
escribir({ 'beta:activation': FLAG });
const cargado = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx });
const st = cargado.state;
const bytes = JSON.stringify(st).length;
chk('state cabe en 64 KB', bytes <= 65536, `${bytes} / 65536 bytes`);
chk('state trae héroe', !!st.hero && typeof st.hero.title === 'string');
chk('state trae rieles', Array.isArray(st.rows) && st.rows.length >= 4, `filas=${st.rows?.length}`);
chk('cada riel ≤ 60 elementos', st.rows.every((r) => r.items.length <= 60));

const cine = await plugin.screen({ state: st, ...ctx });
const m5 = offScale(cine);
chk('cine: sin valor fuera de escala', m5.length === 0, m5.join(', '));
chk('cine: la página scrollea (lo esencial)', contar(cine, 'SingleChildScrollView') === 1, `n=${contar(cine, 'SingleChildScrollView')}`);
chk('cine: el Column va dentro del scroll', (() => {
  const s = primero(cine, 'SingleChildScrollView');
  return !!s && Array.isArray(s.children) && s.children.some((c) => String(c.type).toLowerCase() === 'column');
})());
chk('cine: inmersivo', cine.immersive === true);
chk('cine: heroCard presente', contar(cine, 'herocard') === 1);
const hero = primero(cine, 'herocard');
const hHero = hero?.h ?? hero?.height;
chk('cine: heroCard con h por tamaño', hHero && typeof hHero === 'object' && Object.entries(hHero).every(([k, v]) => ['compact', 'medium', 'expanded'].includes(k) && SIZE_SCALE.includes(v)), JSON.stringify(hHero));
chk('cine: heroCard con 2 botones', (hero?.buttons || []).length === 2, `${(hero?.buttons || []).length}`);
chk('cine: rieles', contar(cine, 'titlerail') >= 4, `n=${contar(cine, 'titlerail')}`);
chk('cine: la píldora solo en inmersivo', contarKey(cine, 'pildora') === 1, `n=${contarKey(cine, 'pildora')}`);
chk('cine: el muro no aparece', !JSON.stringify(cine).includes('Plugin en beta'));
const k2 = sinKey(cine);
chk('cine: todo nodo lleva key', k2.length === 0, k2.slice(0, 6).join(', '));

// La TV: barra, sin píldora, sin inmersivo, y sigue scrolleando.
const cineTv = await plugin.screen({ state: st, ...tv });
chk('tv: no inmersiva', !cineTv.immersive);
chk('tv: tiene AppBar', !!cineTv.appBar);
chk('tv: sin píldora', contarKey(cineTv, 'pildora') === 0, `n=${contarKey(cineTv, 'pildora')}`);
chk('tv: la página scrollea', contar(cineTv, 'SingleChildScrollView') === 1);
chk('tv: heroCard presente', contar(cineTv, 'herocard') === 1);
const m6 = offScale(cineTv);
chk('tv: sin valor fuera de escala', m6.length === 0, m6.join(', '));

// --- 7. las acciones del héroe --------------------------------------------
const jugar = await plugin.screenEvent({ name: 'heroPlay', state: st, lang: 'es' });
chk('heroPlay → go play', jugar?.go?.type === 'play' && typeof jugar.go.ref === 'string', JSON.stringify(jugar?.go));
const ficha = await plugin.screenEvent({ name: 'heroInfo', state: st, lang: 'es' });
chk('heroInfo → go title', ficha?.go?.type === 'title' && ficha.go.ref === jugar.go.ref);
chk('heroPlay sin héroe → null', (await plugin.screenEvent({ name: 'heroPlay', state: {}, lang: 'es' })) === null);
chk('evento desconocido → null', (await plugin.screenEvent({ name: 'nada', state: st, lang: 'es' })) === null);
chk('ya activo: Continuar no gasta nada', (await plugin.screenEvent({ name: 'betaContinue', state: st, lang: 'es' }))?.toast != null);

// --- 8. el resto del plugin sigue igual ------------------------------------
chk('home abierto con la marca', (await plugin.home()).length > 0);
escribir({});
let bloqueado = null;
try { await plugin.home(); } catch (e) { bloqueado = e; }
chk('home bloqueado sin marca', bloqueado?.code === 'auth_required', `${bloqueado?.code}: ${bloqueado?.userMessage}`);

const settings = JSON.parse(readFileSync('kino-plugin.json', 'utf8'));
chk('manifest sin settings', settings.settings === undefined);
chk('manifest sin appThemes', settings.appThemes === undefined);
chk('manifest con screen', typeof settings.screen?.label === 'string');
chk('manifest menuOpens screen', settings.screen?.menuOpens === 'screen');
chk('manifest opensFrom settings', Array.isArray(settings.screen?.opensFrom) && settings.screen.opensFrom.includes('settings'));
chk('manifest settingsIn screen', settings.screen?.settingsIn === 'screen');
chk('manifest capability screen', settings.capabilities.includes('screen'));
chk('manifest apiVersion 35', settings.apiVersion === 35);

if (existsSync(STORAGE)) unlinkSync(STORAGE);
console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : fallos + ' FALLOS'}`);
process.exit(fallos === 0 ? 0 : 1);
