// Prueba la pantalla real de plugin.js con un kino de mentira que lee y escribe
// .kino-storage.json igual que el kit: muro cerrado, muro inmersivo, cine con héroe y rieles,
// escalas de Kino, y que el state cabe en los 64 KB.
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const STORAGE = '.kino-storage.json';
const SECRETS = JSON.parse(readFileSync('.kino-secrets.json', 'utf8'));
const FLAG = JSON.stringify({
  activado: true,
  plugin_id: 'lat-add',
  user_id: 1,
  username: 'tester',
  codigo: 'TEST-TEST-TEST',
  activado_en: 1797049108914,
});

function leerStore() {
  if (!existsSync(STORAGE)) return {};
  try { return JSON.parse(readFileSync(STORAGE, 'utf8')); } catch { return {}; }
}
function escribirStore(obj) {
  if (!Object.keys(obj).length) { if (existsSync(STORAGE)) unlinkSync(STORAGE); return; }
  writeFileSync(STORAGE, JSON.stringify(obj), 'utf8');
}

globalThis.kino = {
  secret: (k) => SECRETS[k],
  config: { get: () => undefined },
  log: () => {},
  error(code, message, options) {
    return Object.assign(new Error(message), { code, ...(options || {}) });
  },
  storage: {
    get: (k) => (k in leerStore() ? leerStore()[k] : undefined),
    set: (k, v) => { const s = leerStore(); s[k] = v; escribirStore(s); },
    remove: (k) => { const s = leerStore(); delete s[k]; escribirStore(s); },
  },
  // The kit's answer shape: lowercase header names, .ok, .json(), .text().
  async fetch(url, opts) {
    const r = await fetch(url, {
      method: (opts && opts.method) || 'GET',
      headers: (opts && opts.headers) || {},
      redirect: 'follow',
    });
    const headers = {};
    for (const [k, v] of r.headers) headers[k.toLowerCase()] = v;
    let body = null;
    return {
      status: r.status,
      ok: r.ok,
      headers,
      json: async () => (body ??= await r.json()),
      text: async () => (body ??= await r.text()),
    };
  },
};

const plugin = await import('./plugin.js');

const SIZE_SCALE = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACING_SCALE = [0, 4, 8, 12, 16, 24, 32, 48];
const ctx = { caps: ['immersive'], insets: { top: 37, bottom: 24, left: 0, right: 0 } };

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
  const claseOk = (v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v).every(([k, x]) =>
          ['compact', 'medium', 'expanded'].includes(k) && typeof x === 'number' && SIZE_SCALE.includes(x),
        )
      : typeof v === 'number' && SIZE_SCALE.includes(v);
  walk(tree, (n) => {
    const h = n.height ?? n.h;
    if (h !== undefined && !claseOk(h)) malos.push(`h=${JSON.stringify(h)} (${n.type})`);
    const w = n.width ?? n.w;
    if (w !== undefined && !claseOk(w)) malos.push(`w=${JSON.stringify(w)} (${n.type})`);
    const p = n.padding;
    const nums = typeof p === 'number' ? [p] : p && typeof p === 'object' ? Object.values(p) : [];
    for (const v of nums) if (typeof v === 'number' && !SPACING_SCALE.includes(v)) malos.push(`padding=${v} (${n.type})`);
  });
  return malos;
}
function contar(tree, tipo) {
  let n = 0;
  walk(tree, (x) => { if (String(x.type).toLowerCase() === tipo.toLowerCase()) n++; });
  return n;
}
function primero(tree, tipo) {
  let out = null;
  walk(tree, (x) => { if (!out && String(x.type).toLowerCase() === tipo.toLowerCase()) out = x; });
  return out;
}

// --- 1. muro cerrado (de fábrica) ------------------------------------------
escribirStore({});
const cerrado = await plugin.screen({ ...ctx });
const malos1 = offScale(cerrado);
chk('muro: sin valor fuera de escala', malos1.length === 0, malos1.join(', '));
chk('muro: inmersivo con caps', cerrado.immersive === true);
chk('muro: título exacto', JSON.stringify(cerrado).includes('Plugin en beta'));
chk('muro: texto exacto', JSON.stringify(cerrado).includes('Este plugin requiere un código beta para usarse'));
chk('muro: un solo campo', contar(cerrado, 'textfield') === 1);
chk('muro: botón Continuar', JSON.stringify(cerrado).includes('Continuar'));
chk('muro: sin rieles', contar(cerrado, 'titlerail') === 0);

const open0 = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx });
chk('muro: open no carga catálogo', Array.isArray(open0.state.rows) && open0.state.rows.length === 0);
chk('muro: el state no lleva catálogo', JSON.stringify(open0.state).length < 200, `${JSON.stringify(open0.state).length} bytes`);

// --- 2. sin caps: el Kino viejo no es inmersivo -----------------------------
const plano = await plugin.screen({ caps: undefined, insets: undefined });
chk('sin caps: no inmersivo', !plano.immersive);
chk('sin caps: sin banda superior', offScale(plano).length === 0, offScale(plano).join(', '));

// --- 3. el código malo se queda en el muro ---------------------------------
const malo = await plugin.screenEvent({ name: 'betaContinue', state: { inputs: { betaCode: 'AAAA-BBBB-CCCC' } }, lang: 'es' });
chk('código inventado → aviso en el muro', typeof malo.state?.wall?.error === 'string' && malo.state.wall.error.length > 0, JSON.stringify(malo.state?.wall));
chk('código inventado: no abre el catálogo', !malo.state?.hero);

const vacio = await plugin.screenEvent({ name: 'betaContinue', state: { inputs: {} }, lang: 'es' });
chk('sin código → aviso sin gastarlo', typeof vacio.state?.wall?.error === 'string');

const muroTrasError = await plugin.screen({ state: { wall: malo.state.wall }, ...ctx });
chk('el aviso llega a la vista', JSON.stringify(muroTrasError).includes(String(malo.state.wall.error)));

// --- 4. cine ---------------------------------------------------------------
escribirStore({ 'beta:activation': FLAG });
const cargado = await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx });
const st = cargado.state;
const bytes = JSON.stringify(st).length;
chk('state cabe en 64 KB', bytes <= 65536, `${bytes} / 65536 bytes`);
chk('state trae héroe', !!st.hero && typeof st.hero.title === 'string');
chk('héroe apunta a un título', typeof st.hero?.ref === 'string');
chk('state trae rieles', Array.isArray(st.rows) && st.rows.length >= 4, `filas=${st.rows?.length}`);
chk('cada riel ≤ 60 elementos', st.rows.every((r) => r.items.length <= 60));

const cine = await plugin.screen({ state: st, ...ctx });
const malos2 = offScale(cine);
chk('cine: sin valor fuera de escala', malos2.length === 0, malos2.join(', '));
chk('cine: inmersivo', cine.immersive === true);
chk('cine: heroCard presente', contar(cine, 'herocard') === 1);
const hero = primero(cine, 'herocard');
const hHero = hero?.h ?? hero?.height;
const hOk =
  hHero !== undefined &&
  (typeof hHero === 'number'
    ? SIZE_SCALE.includes(hHero)
    : hHero && typeof hHero === 'object' && Object.entries(hHero).every(([k, v]) => ['compact', 'medium', 'expanded'].includes(k) && SIZE_SCALE.includes(v)));
chk('cine: heroCard con h válido (por tamaño)', hOk, `h=${JSON.stringify(hHero)}`);
chk('cine: heroCard con 2 botones', (hero?.buttons || []).length === 2, `${(hero?.buttons || []).length}`);
chk('cine: rieles', contar(cine, 'titlerail') >= 4, `n=${contar(cine, 'titlerail')}`);
chk('cine: sin emptyState', contar(cine, 'emptystate') === 0);
chk('cine: el muro no aparece', !JSON.stringify(cine).includes('Plugin en beta'));

const sinCaps = await plugin.screen({ state: st, caps: undefined });
chk('sin caps: el cine se dibuja igual', contar(sinCaps, 'titlerail') >= 4);
chk('sin caps: sin banda superior', offScale(sinCaps).length === 0, offScale(sinCaps).join(', '));

const tv = await plugin.screen({ state: st, device: 'tv', ...ctx });
chk('tv: se dibuja', contar(tv, 'titlerail') >= 4);

// --- 5. las acciones del héroe --------------------------------------------
const jugar = await plugin.screenEvent({ name: 'heroPlay', state: st, lang: 'es' });
chk('heroPlay → go play', jugar?.go?.type === 'play' && typeof jugar.go.ref === 'string', JSON.stringify(jugar?.go));
const ficha = await plugin.screenEvent({ name: 'heroInfo', state: st, lang: 'es' });
chk('heroInfo → go title', ficha?.go?.type === 'title' && ficha.go.ref === jugar.go.ref);
chk('heroPlay sin héroe → null', (await plugin.screenEvent({ name: 'heroPlay', state: {}, lang: 'es' })) === null);
chk('evento desconocido → null', (await plugin.screenEvent({ name: 'nada', state: st, lang: 'es' })) === null);
chk('ya activo: Continuar no gasta nada', (await plugin.screenEvent({ name: 'betaContinue', state: st, lang: 'es' }))?.toast != null);

// --- 6. el resto del plugin sigue funcionando con la marca -----------------
chk('home abierto con la marca', (await plugin.home()).length > 0);
escribirStore({});
let bloqueado = null;
try { await plugin.home(); } catch (e) { bloqueado = e; }
chk('home bloqueado sin marca', bloqueado?.code === 'auth_required', `${bloqueado?.code}: ${bloqueado?.userMessage}`);
const settings = JSON.parse(readFileSync('kino-plugin.json', 'utf8'));
chk('manifest sin settings', settings.settings === undefined);
chk('manifest sin appThemes', settings.appThemes === undefined);
chk('manifest con screen', typeof settings.screen?.label === 'string');
chk('manifest con capability screen', settings.capabilities.includes('screen'));
chk('manifest apiVersion 35', settings.apiVersion === 35);

if (existsSync(STORAGE)) unlinkSync(STORAGE);
console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : fallos + ' FALLOS'}`);
process.exit(fallos === 0 ? 0 : 1);
