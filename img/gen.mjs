// Genera las dos imágenes de la pantalla y las pega en plugin.js como data URL:
//
//   img/scrim.png  degradado transparente -> color de fondo del tema (#0B0D1A): el pie de la
//                   portada, para que el título se lea y la costura con la página no se vea.
//   img/logo.png   la marca de la píldora y de la barra.
//
// plugin.js no puede leer ficheros dentro de Kino, así que las lleva dentro. Este script
// escribe los PNG y luego sustituye las dos constantes de plugin.js por su data URL; es
// idempotente, se puede correr las veces que haga falta:
//
//   node img/gen.mjs
import { deflateSync } from "node:zlib";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(here, "..", "plugin.js");

// --- PNG a mano, sin dependencias ------------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// px: RGBA sin filtrar, un byte por canal.
function png(w, h, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // color truecolor con alfa
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0; // filtro None
    px.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- el scrim: 2048 x 128, transparente arriba y fondo del tema abajo --------
//
// `fit: "cover"` escala la imagen hasta cubrir el hueco (pantalla x 320) y recorta el eje
// que sobra. Si la relación ancho/alto de la imagen es mayor o igual que la del hueco, el
// escalado lo fija el alto y sólo se recorta el ancho; como todas las filas del degradado
// son idénticas, ese recorte lateral no se ve y el fundido llega entero de arriba a abajo.
// El hueco va de 1.22:1 (teléfono) a 12:1 (TV), así que se pide 16:1: la misma relación y
// el mismo motivo que el scrim de megavideo (1024 x 64) -- "a ramp whose lines are all the
// same looks the same however cover crops it". A 4 x 256 (0.02:1) cover recortaba el alto
// y sólo quedaba la fila del medio: una lavada plana de un 31 %, sin fundido ni pie.
//
// La curva es la de megavideo ([[0,0],[0.7,1],[1,1]]): lineal hasta opacidad total al 70 %
// del alto y de ahí hasta el piso ya es fondo puro, que es donde se apoyan título y botones.

const FONDO = [11, 13, 26]; // #0B0D1A, theme.background: el último píxel tiene que ser la página

function scrim() {
  const w = 2048;
  const h = 128;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1);
    // [[0,0],[0.7,1],[1,1]] como megavideo: opaco al 70 % y fondo puro hasta el piso.
    const a = Math.round(255 * Math.min(1, t / 0.7));
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      px[o] = FONDO[0];
      px[o + 1] = FONDO[1];
      px[o + 2] = FONDO[2];
      px[o + 3] = a;
    }
  }
  return { w, h, px };
}

// --- el logo: cuadrado redondeado en accent con la flecha blanca ------------

const ACCENT = [107, 91, 255]; // #6B5BFF, el accent del tema

function inRoundRect(x, y, size, r) {
  const dx = Math.max(r - x, x - (size - 1 - r), 0);
  const dy = Math.max(r - y, y - (size - 1 - r), 0);
  return dx * dx + dy * dy <= r * r;
}

function inTriangle(x, y) {
  // Triángulo de reproducción: (37,29) (37,67) (71,48).
  const [ax, ay] = [37, 29];
  const [bx, by] = [37, 67];
  const [cx, cy] = [71, 48];
  const s = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const p = [x, y];
  const d1 = s(p, [ax, ay], [bx, by]);
  const d2 = s(p, [bx, by], [cx, cy]);
  const d3 = s(p, [cx, cy], [ax, ay]);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function logo() {
  const size = 96;
  const ss = 4; // 4 x 4 muestras por píxel: los bordes salen limpios sin antialiasing propio
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sa = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const sx = x + (i + 0.5) / ss;
          const sy = y + (j + 0.5) / ss;
          if (!inRoundRect(sx, sy, size, 22)) continue;
          const col = inTriangle(sx, sy) ? [255, 255, 255] : ACCENT;
          const a = 255;
          sr += col[0] * a;
          sg += col[1] * a;
          sb += col[2] * a;
          sa += a;
        }
      }
      const o = (y * size + x) * 4;
      px[o] = sa ? Math.round(sr / sa) : 0;
      px[o + 1] = sa ? Math.round(sg / sa) : 0;
      px[o + 2] = sa ? Math.round(sb / sa) : 0;
      // La media de las 16 muestras ya está en 0..255: multiplicarla otra vez la desbordaba
      // y el byte salía en 1, es decir, invisible.
      px[o + 3] = Math.round(sa / (ss * ss));
    }
  }
  return { w: size, h: size, px };
}

// --- escribir los PNG y pegarlos en plugin.js -------------------------------

function dataUrl(buf) {
  return "data:image/png;base64," + buf.toString("base64");
}

function patch(source, name, url) {
  // Tanto el marcador como un data URL ya pegado: el script es idempotente.
  const marker = `const ${name} = "__${name}__";`;
  const re = new RegExp(`const ${name} = "(?:__${name}__|data:image/png;base64,[^"]*)";`);
  if (source.includes(marker)) return source.replace(marker, `const ${name} = "${url}";`);
  if (re.test(source)) return source.replace(re, `const ${name} = "${url}";`);
  throw new Error(`plugin.js no declara ${name}`);
}

mkdirSync(here, { recursive: true });
const s = scrim();
const l = logo();
const sBuf = png(s.w, s.h, s.px);
const lBuf = png(l.w, l.h, l.px);
writeFileSync(join(here, "scrim.png"), sBuf);
writeFileSync(join(here, "logo.png"), lBuf);

let src = readFileSync(PLUGIN, "utf8");
src = patch(src, "SCRIM", dataUrl(sBuf));
src = patch(src, "LOGO", dataUrl(lBuf));
writeFileSync(PLUGIN, src, "utf8");

console.log(`scrim.png  ${sBuf.length} bytes  (${dataUrl(sBuf).length} chars de data URL)`);
console.log(`logo.png   ${lBuf.length} bytes  (${dataUrl(lBuf).length} chars de data URL)`);
console.log("plugin.js actualizado");
