// Lee un PNG escrito por img/gen.mjs y dice qué hay dentro de verdad: firma, IHDR, CRC de
// cada chunk, IDAT inflado, sinfiltro y los píxeles de muestra. Sin dependencias.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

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

function leer(f) {
  const buf = readFileSync(f);
  console.log(`\n=== ${f}  ${buf.length} bytes  sig=${buf.slice(0, 8).toString('hex')}`);
  let off = 8;
  let idat = [];
  let ihdr = null;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.slice(off + 4, off + 8).toString('ascii');
    const data = buf.slice(off + 8, off + 8 + len);
    const crcLeido = buf.readUInt32BE(off + 8 + len);
    const crcCalc = crc32(buf.slice(off + 4, off + 8 + len));
    if (type === 'IHDR') ihdr = data;
    if (type === 'IDAT') idat.push(data);
    console.log(`  chunk ${type} len=${len} crc=${crcLeido === crcCalc ? 'ok' : 'MAL (' + crcLeido + ' != ' + crcCalc + ')'}`);
    off += 12 + len;
  }
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4);
  const prof = ihdr[8], tipo = ihdr[9];
  console.log(`  IHDR ${w}x${h} prof=${prof} tipo=${tipo} (6 = RGBA)`);
  if (tipo !== 6) return;

  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const fila = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = fila[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      out[y * stride + x] = v;
    }
  }

  const px = (x, y) => {
    const o = (y * w + x) * 4;
    return `(${x},${y}) A=${out[o + 3]} R=${out[o]} G=${out[o + 1]} B=${out[o + 2]}`;
  };
  if (w === 96) {
    for (const [x, y] of [[48, 48], [10, 10], [54, 48], [48, 30], [80, 48], [5, 5]]) console.log('  ' + px(x, y));
    console.log('  vista (48x48, . = transparente, # = morado, o = blanco):');
    for (let y = 0; y < 96; y += 4) {
      let line = '  ';
      for (let x = 0; x < 96; x += 2) {
        const o = (y * w + x) * 4;
        const a = out[o + 3];
        if (a < 64) line += '.';
        else if (out[o] > 200 && out[o + 1] > 200) line += 'o';
        else line += '#';
      }
      console.log(line);
    }
  } else {
    for (const y of [0, 64, 128, 192, 255]) console.log('  ' + px(1, y));
  }
  const alphas = new Set();
  for (let i = 3; i < out.length; i += 4) alphas.add(out[i]);
  console.log(`  alphas distintos: ${[...alphas].sort((a, b) => a - b).join(',')}`);
}

leer('img/logo.png');
leer('img/scrim.png');
