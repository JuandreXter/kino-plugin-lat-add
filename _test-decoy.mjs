// Prueba las funciones reales de plugin.js (extraídas del fichero, no recopiadas) contra el
// señuelo de node8 y contra los enlaces sanos.
import { readFileSync } from 'node:fs';

const src = readFileSync('plugin.js', 'utf8');
const start = src.indexOf('const REAL_MEDIA_HOST');
const end = src.indexOf('export async function resolve');
if (start < 0 || end < 0 || end <= start) throw new Error('no se encontró el bloque');
const bloque = src.slice(start, end);

// Un kino falso que devuelve el content-range del host que se le pida.
const TAMAÑOS = {
  'node8.lat-add.com': 'bytes 0-0/177328214',      // el señuelo: 0.17 GiB, 3:33
  'node1.lat-add.com': 'bytes 0-0/4645104031',     // el real: 4.33 GiB (Inception)
  'relay1.lat-add.com': 'bytes 0-0/4645104031',
};
let llamadas = [];
const kino = {
  fetch: async (url, opts) => {
    const host = new URL(url).host;
    llamadas.push(`${opts?.method || 'GET'} ${host}`);
    const cr = TAMAÑOS[host];
    return { status: cr ? 206 : 404, ok: !!cr, headers: cr ? { 'content-range': cr, 'content-length': '1' } : {} };
  },
};
const UA = 'test';

const api = new Function('kino', 'UA', `${bloque}; return { advertisedGiB, realMediaUrl, honestUrl, mediaBytes, motivoCorto };`)(kino, UA);

let fallos = 0;
function chk(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fallos++;
  console.log(`${ok ? 'ok  ' : 'FALLO'}  ${label}\n        got  ${got}\n        want ${want}`);
}

chk('advertisedGiB "💾 4.3 GB"', api.advertisedGiB('💾 4.3 GB\n1080p | BluRay'), 4.3);
chk('advertisedGiB "💾 13.6 GB"', api.advertisedGiB('💾 13.6 GB'), 13.6);
chk('advertisedGiB sin tamaño', api.advertisedGiB('4K | BluRay | HDR'), 0);
chk('advertisedGiB "1080p" no confunde', api.advertisedGiB('1080p | H.264'), 0);
chk('advertisedGiB MB', api.advertisedGiB('💾 800 MB'), 800 / 1024);

chk('realMediaUrl node8 → node1',
  api.realMediaUrl('https://node8.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b'),
  'https://node1.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b');
chk('realMediaUrl relay duplicado en path',
  api.realMediaUrl('https://node8.lat-add.com/node8.lat-add.com/media/ngmovfile_X/video.mkv?sig=a'),
  'https://node1.lat-add.com/media/ngmovfile_X/video.mkv?sig=a');
chk('realMediaUrl node1 no se toca',
  api.realMediaUrl('https://node1.lat-add.com/media/x/video.mkv?sig=a'),
  'https://node1.lat-add.com/media/x/video.mkv?sig=a');
chk('realMediaUrl relay1 no se toca',
  api.realMediaUrl('https://relay1.lat-add.com/node1.lat-add.com/media/x/video.mkv?sig=a'),
  'https://relay1.lat-add.com/node1.lat-add.com/media/x/video.mkv?sig=a');
chk('realMediaUrl host ajeno no se toca',
  api.realMediaUrl('https://ejemplo.com/media/x.mkv'),
  'https://ejemplo.com/media/x.mkv');
chk('realMediaUrl basura no revienta',
  api.realMediaUrl('no-es-una-url'),
  'no-es-una-url');

// honestUrl: el señuelo no coincide con lo que el addon promete → se cambia a node1.
llamadas = [];
const malo = await api.honestUrl(
  'https://node8.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b',
  { title: 'El Origen (2010)\n4.3 GB | 1080p' },
);
chk('honestUrl señuelo → node1', malo, 'https://node1.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b');
chk('honestUrl hizo 2 mediciones', llamadas.length, 2);

// honestUrl: node1 ya cumple → se queda como está, una sola medición.
llamadas = [];
const bueno = await api.honestUrl(
  'https://node1.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b',
  { title: 'El Origen (2010)\n4.3 GB | 1080p' },
);
chk('honestUrl correcto se queda', bueno, 'https://node1.lat-add.com/media/ngmovfile_X/video.mkv?sig=a&exp=1&uid=b');
chk('honestUrl correcto: 1 medición', llamadas.length, 1);

// Sin tamaño anunciado no se mide nada: no se puede juzgar, se conserva el enlace del addon.
llamadas = [];
const sinDato = await api.honestUrl('https://node8.lat-add.com/media/x/video.mkv?sig=a', { title: '4K | HDR' });
chk('honestUrl sin tamaño no mide', llamadas.length, 0);
chk('honestUrl sin tamaño conserva', sinDato, 'https://node8.lat-add.com/media/x/video.mkv?sig=a');

// Si la medición falla, se conserva el enlace tal cual llegó.
kino.fetch = async () => { throw new Error('red caída'); };
const sinRed = await api.honestUrl('https://node8.lat-add.com/media/x/video.mkv?sig=a', { title: '4.3 GB' });
chk('honestUrl sin red conserva', sinRed, 'https://node8.lat-add.com/media/x/video.mkv?sig=a');

// El registro tiene que leer "respuesta 403", no "respuesta :403" -- el corte de "estado:" son
// siete caracteres, no seis.
chk('motivoCorto estado:403', api.motivoCorto('estado:403'), 'respuesta 403');
chk('motivoCorto estado:429', api.motivoCorto('estado:429'), 'respuesta 429');
chk('motivoCorto estado:502', api.motivoCorto('estado:502'), 'respuesta 502');
chk('motivoCorto desconocido pasa tal cual', api.motivoCorto('algo_raro'), 'algo_raro');
chk('motivoCorto vacío no revienta', api.motivoCorto(''), '?');

console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : fallos + ' FALLOS'}`);
process.exit(fallos === 0 ? 0 : 1);
