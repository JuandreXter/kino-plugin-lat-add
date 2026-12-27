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

// --- el degradado superior: fondo del tema arriba, transparente abajo --------
//
// Mismo truco que el scrim: 2048 x 128 para que `fit: "cover"` escale por el alto y
// recorte sólo el ancho (todas las filas son iguales). Deja oscura la banda del estado
// y las luces del borde superior sobre la portada.

function topFade() {
  const w = 2048;
  const h = 128;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1);
    const a = Math.round(235 * Math.pow(1 - t, 1.7));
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

// --- la barra de navegación de cristal (teléfono) ---------------------------
//
// Píldora con transparencia real: cristal gris azulado iluminado arriba, más oscuro
// abajo, con un borde blanco visible en todo el contorno (sobre todo arriba), filete
// violeta interior y un brillo diagonal. El contorno claro es lo que hace que las
// puntas redondas se lean sobre fondos oscuros; antes el relleno casi negro se perdía
// contra el fondo y la barra parecía un rectángulo. Las esquinas quedan fuera del trazo
// (alfa 0): la portada se ve detrás de la barra.

function over(rgb, a, c, la) {
  const outA = a + la * (1 - a);
  if (outA <= 0) return { rgb, a: 0 };
  const mix = (i) => (c[i] * la + rgb[i] * a * (1 - la)) / outA;
  return { rgb: [mix(0), mix(1), mix(2)], a: outA };
}

function navGlass() {
  const w = 720;
  const h = 160;
  const r = h / 2;
  const ss = 3;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Distancia con signo a la píldora (positiva dentro) para el borde suave.
      const cx = Math.min(Math.max(x + 0.5, r), w - r);
      const cy = h / 2;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = r - Math.sqrt(dx * dx + dy * dy);
      let inside = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const sx = x + (i + 0.5) / ss;
          const sy = y + (j + 0.5) / ss;
          const qx = Math.min(Math.max(sx, r), w - r);
          const gx = sx - qx;
          const gy = sy - h / 2;
          if (gx * gx + gy * gy <= r * r) inside++;
        }
      }
      const cov = inside / (ss * ss);
      if (!cov) continue;
      const t = y / (h - 1);
      // Relleno: cristal gris azulado claro arriba, azul marino abajo.
      let rgb;
      let a;
      if (t < 0.5) {
        const u = t / 0.5;
        rgb = [126 + (70 - 126) * u, 136 + (82 - 136) * u, 186 + (132 - 186) * u];
        a = 0.52 + (0.64 - 0.52) * u;
      } else {
        const u = (t - 0.5) / 0.5;
        rgb = [70 + (22 - 70) * u, 82 + (28 - 82) * u, 132 + (54 - 132) * u];
        a = 0.64 + (0.8 - 0.64) * u;
      }
      // Filete violeta del borde interior.
      const edge = Math.max(0, 1 - d / 2.0);
      if (edge > 0) {
        const c = [107, 91, 255];
        ({ rgb, a } = over(rgb, a, c, edge * 0.3 * cov));
      }
      // Contorno blanco: fuerte arriba, más suave abajo, en toda la píldora.
      const rim = Math.exp(-Math.max(0, d) / 2.1) * (0.66 - 0.34 * t);
      if (rim > 0.01) {
        ({ rgb, a } = over(rgb, a, [255, 255, 255], rim * cov));
      }
      // Reflejo diagonal suave.
      const band = Math.exp(-Math.pow((x / w + t * 0.55 - 0.26) / 0.13, 2));
      if (band > 0.01) {
        ({ rgb, a } = over(rgb, a, [255, 255, 255], band * 0.12 * cov));
      }
      const o = (y * w + x) * 4;
      px[o] = Math.round(rgb[0]);
      px[o + 1] = Math.round(rgb[1]);
      px[o + 2] = Math.round(rgb[2]);
      px[o + 3] = Math.round(Math.min(1, a) * cov * 255);
    }
  }
  return { w, h, px };
}

// --- el halo del icono activo de la barra -----------------------------------

function navGlow() {
  const w = 144;
  const h = 96;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - w / 2) / 58;
      const dy = (y + 0.5 - h / 2) / 36;
      const d = Math.sqrt(dx * dx + dy * dy);
      const a = d >= 1 ? 0 : Math.pow(1 - d, 2.2) * 0.78;
      const o = (y * w + x) * 4;
      px[o] = 126;
      px[o + 1] = 108;
      px[o + 2] = 255;
      px[o + 3] = Math.round(a * 255);
    }
  }
  return { w, h, px };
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
const assets = [
  ["SCRIM", "scrim.png", scrim()],
  ["LOGO", "logo.png", logo()],
  ["TOP_FADE", "top-fade.png", topFade()],
  ["NAV_GLASS", "nav-glass.png", navGlass()],
  ["NAV_GLOW", "nav-glow.png", navGlow()],
];

let src = readFileSync(PLUGIN, "utf8");
for (const [name, file, img] of assets) {
  const buf = png(img.w, img.h, img.px);
  const url = dataUrl(buf);
  if (url.length > 200000) throw new Error(`${name}: data URL de ${url.length} chars, Kino admite 200000`);
  writeFileSync(join(here, file), buf);
  src = patch(src, name, url);
  console.log(`${file.padEnd(14)} ${String(buf.length).padStart(6)} bytes  (${url.length} chars de data URL)`);
}
writeFileSync(PLUGIN, src, "utf8");
console.log("plugin.js actualizado");
