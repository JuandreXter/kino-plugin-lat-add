// Pasa el árbol que dibuja plugin.js por el propio normalizador y el validador de Kino, para ver
// si Kino lo dibuja o se lo come. Pasa las dos vistas: el muro y el cine.
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const STORAGE = '.kino-storage.json';
const SECRETS = JSON.parse(readFileSync('.kino-secrets.json', 'utf8'));
const FLAG = JSON.stringify({
  activado: true, plugin_id: 'lat-add', user_id: 1, username: 'tester',
  codigo: 'TEST-TEST-TEST', activado_en: 1797049108914,
});

function leer() { if (!existsSync(STORAGE)) return {}; try { return JSON.parse(readFileSync(STORAGE, 'utf8')); } catch { return {}; } }
function escribir(o) { if (!Object.keys(o).length) { if (existsSync(STORAGE)) unlinkSync(STORAGE); return; } writeFileSync(STORAGE, JSON.stringify(o), 'utf8'); }

// El panel, respondiendo que pide código: la prueba no depende de la red del worker.
const PANEL = JSON.stringify({ ok: true, id: 'lat-add', active: true, access_mode: 'beta', requires_code: true, install_url: null });

globalThis.kino = {
  secret: (k) => SECRETS[k],
  config: { get: () => undefined },
  log: () => {},
  error(code, message, options) { return Object.assign(new Error(message), { code, ...(options || {}) }); },
  storage: {
    // The real kino.storage converts every value to text (docs/kino-api.md: "values are converted
    // to strings"). Keeping objects whole here would hide a plugin that stores an object and reads
    // back "[object Object]" -- which is exactly how the contribution wall forgot it had been seen.
    get: (k) => (k in leer() ? leer()[k] : undefined),
    set: (k, v) => { const s = leer(); s[k] = String(v); escribir(s); },
    remove: (k) => { const s = leer(); delete s[k]; escribir(s); },
  },
  // Como Kino: json() sincrónico, el cuerpo leído de una vez.
  async fetch(url, opts) {
    if (String(url).indexOf('/api/plugin/') >= 0) {
      return { status: 200, ok: true, headers: {}, json: () => JSON.parse(PANEL), text: () => PANEL };
    }
    // El registro de cliente, fingido: la prueba no escribe en el servidor.
    if (String(url).indexOf('/v1/registro') >= 0) {
      const body = JSON.stringify({ ok: true, id: 'a'.repeat(32), links: 0 });
      return { status: 200, ok: true, headers: {}, json: () => JSON.parse(body), text: () => body };
    }
    const r = await fetch(url, { method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {}, redirect: 'follow' });
    const headers = {};
    for (const [k, v] of r.headers) headers[k.toLowerCase()] = v;
    const text = await r.text();
    return { status: r.status, ok: r.ok, headers, json: () => JSON.parse(text), text: () => text };
  },
};

const plugin = await import('./plugin.js');
const { normalizeNode, checkScreenTree } = await import('./sdk/screen.mjs');

const avisos = [];
const log = (...a) => avisos.push(a.join(' '));
const ctx = { caps: ['immersive'], insets: { top: 37, bottom: 24, left: 0, right: 0 } };
let fallos = 0;
function chk(label, ok, extra) {
  if (!ok) fallos++;
  console.log(`${ok ? 'ok  ' : 'FALLO'}  ${label}${extra !== undefined ? `\n        ${extra}` : ''}`);
}

// --- muro ------------------------------------------------------------------
escribir({});
const muro = await plugin.screen({ ...ctx });
const normMuro = normalizeNode(JSON.parse(JSON.stringify(muro)), log);
const avisosMuro = avisos.slice();
chk('muro: Kino no se lo come', JSON.stringify(normMuro).length > 100, `${JSON.stringify(normMuro).length} bytes`);
chk('muro: sin avisos del normalizador', avisosMuro.length === 0, avisosMuro.join(' | '));
const errMuro = checkScreenTree(JSON.parse(JSON.stringify(muro)), 'es', undefined, { settings: true, apiVersion: 35 });
const listaMuro = Array.isArray(errMuro) ? errMuro : errMuro?.errors || errMuro?.issues || [];
chk('muro: checkScreenTree sin errores', !listaMuro || listaMuro.length === 0, JSON.stringify(errMuro)?.slice(0, 400));

// --- muro de contribución ---------------------------------------------------
escribir({ 'beta:activation': FLAG });
avisos.length = 0;
const pared = await plugin.screen({ state: { pared: 'inicio' }, ...ctx });
const normPared = normalizeNode(JSON.parse(JSON.stringify(pared)), log);
const avisosPared = avisos.slice();
chk('contribución: Kino no se lo come', JSON.stringify(normPared).length > 100, `${JSON.stringify(normPared).length} bytes`);
chk('contribución: sin avisos del normalizador', avisosPared.length === 0, avisosPared.join(' | '));
const errPared = checkScreenTree(JSON.parse(JSON.stringify(pared)), 'es', undefined, { settings: false, apiVersion: 35 });
const listaPared = Array.isArray(errPared) ? errPared : errPared?.errors || errPared?.issues || [];
chk('contribución: checkScreenTree sin errores', !listaPared || listaPared.length === 0, JSON.stringify(errPared)?.slice(0, 400));

// --- cine ------------------------------------------------------------------
// La pared de contribución ya fue vista: el cine se dibuja sin ella. La marca se escribe como la
// escribe el plugin y como Kino la devuelve: texto. El valor antiguo, un objeto, sigue leyéndose
// como visto -- es lo que guardó toda instalación que ya había contribuido antes de esta versión.
escribir({ 'beta:activation': FLAG, 'lat:contrib': '1' });
avisos.length = 0;
const st = (await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx })).state;
const cine = await plugin.screen({ state: st, ...ctx });
const normCine = normalizeNode(JSON.parse(JSON.stringify(cine)), log);
const avisosCine = avisos.slice();
chk('cine: Kino no se lo come', JSON.stringify(normCine).length > 1000, `${JSON.stringify(normCine).length} bytes`);
chk('cine: sin avisos del normalizador', avisosCine.length === 0, avisosCine.join(' | '));

const cuenta = (t, tipo) => JSON.stringify(t).toLowerCase().split(`"${tipo}"`).length - 1;
  chk('cine: el héroe en diapositivas sobrevive', cuenta(normCine, 'pageview') >= 1 && cuenta(normCine, 'stack') >= 1, `pageview=${cuenta(normCine, 'pageview')} stack=${cuenta(normCine, 'stack')}`);
chk('cine: rieles sobreviven', cuenta(normCine, 'titlerail') >= 4, `n=${cuenta(normCine, 'titlerail')}`);
chk('cine: immersive se conserva', /"immersive"\s*:\s*true/.test(JSON.stringify(normCine)));

const errCine = checkScreenTree(JSON.parse(JSON.stringify(cine)), 'es', undefined, { settings: false, apiVersion: 35 });
const listaCine = Array.isArray(errCine) ? errCine : errCine?.errors || errCine?.issues || [];
chk('cine: checkScreenTree sin errores', !listaCine || listaCine.length === 0, JSON.stringify(errCine)?.slice(0, 500));

// --- la marca que dejó la versión anterior -------------------------------------------------------
// Hasta 2.8.0 la marca se guardaba como objeto, y kino.storage devuelve el valor convertido en
// texto: toda instalación que ya había contribuido quedó con "[object Object]" guardado. Ese valor
// tiene que seguir leyéndose como visto, o el muro vuelve a salirle en la cara justo después de
// haberlo pasado. Es el defecto que reportó quien instaló 2.7.0.
escribir({ 'beta:activation': FLAG, 'lat:contrib': '[object Object]' });
const stVieja = (await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx })).state;
chk('marca vieja: el muro no vuelve', !stVieja.pared, `pared=${stVieja.pared}`);

// Y una instalación nueva que todavía no ha contribuido sí lo ve.
escribir({ 'beta:activation': FLAG });
const stSinMarca = (await plugin.screenEvent({ name: 'open', state: {}, lang: 'es', ...ctx })).state;
chk('sin marca: el muro sí sale', stSinMarca.pared === 'inicio', `pared=${stSinMarca.pared}`);

if (existsSync(STORAGE)) unlinkSync(STORAGE);
console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : fallos + ' FALLOS'}`);
process.exit(fallos === 0 ? 0 : 1);
