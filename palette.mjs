// Contrast and luminance checker for the Kino theme guardrails.
//   node palette.mjs            check the palette below
//   node palette.mjs --json     machine-readable
//
// Rules enforced (contract.json manifest.theme + manifest.appThemes legibility guardrails):
//   background, every gradient stop : relative luminance <= 0.05
//   surface                         : luminance <= 0.12, and >= 1.05:1 from background
//   accent vs background            : >= 3:1
//   onAccent vs accent              : >= 4.5:1
//   focus vs background             : >= 3:1
//   onFocus vs focus                : >= 4.5:1
//   textPrimary vs background/surface/surfaceHigh : >= 4.5:1
//   textSecondary vs background/surface           : >= 4.5:1
//   apiVersion 6 `theme` only: no token within CIE76 25 of Kino's red #E50914

const KINO_RED = "#E50914";

const P = {
  background: "#0B0D1A",
  gradient: ["#0B0D1A", "#141A33", "#080A14"],
  surface: "#151A2E",
  surfaceHigh: "#1E2542",
  railPanel: "#0E1122",
  accent: "#6B5BFF",
  onAccent: "#FFFFFF",
  textPrimary: "#F2F3FF",
  textSecondary: "#A6ACD0",
  focus: "#FFFFFF",
  onFocus: "#000000",
  outline: "#2A3152",
  border: "#3A4370",
  scrim: "#000000",
};

// Gradient fills that carry text (surfaces.button, surfaces.navActive): Kino drops the fill unless
// onAccent keeps 4.5:1 against EVERY stop, so the stops are checked as a set, not as a colour.
const TEXT_FILLS = {
  button: ["#6B5BFF", "#4A3AD0"],
  navActive: ["#6B5BFF", "#4A3AD0"],
};

function srgb(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b);
}

function ratio(a, b) {
  const la = luminance(a), lb = luminance(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// CIE76 in Lab, the distance the apiVersion 6 near-red rule uses.
function labOf(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X), fy = f(Y), fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function cie76(a, b) {
  const la = labOf(a), lb = labOf(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok, detail });

// background: base + every gradient stop
add("background dark", luminance(P.background) <= 0.05,
  `${P.background} L=${luminance(P.background).toFixed(4)} (<=0.05)`);
P.gradient.forEach((c, i) => {
  add(`gradient stop ${i} dark`, luminance(c) <= 0.05, `${c} L=${luminance(c).toFixed(4)} (<=0.05)`);
});

// surface pair (apiVersion 6 theme rules)
add("surface dark", luminance(P.surface) <= 0.12, `${P.surface} L=${luminance(P.surface).toFixed(4)} (<=0.12)`);
add("surface vs background >= 1.05:1", ratio(P.surface, P.background) >= 1.05,
  `${ratio(P.surface, P.background).toFixed(2)}:1`);

// accents and focus
add("accent vs background >= 3:1", ratio(P.accent, P.background) >= 3, `${ratio(P.accent, P.background).toFixed(2)}:1`);
add("onAccent vs accent >= 4.5:1", ratio(P.onAccent, P.accent) >= 4.5, `${ratio(P.onAccent, P.accent).toFixed(2)}:1`);
add("focus vs background >= 3:1", ratio(P.focus, P.background) >= 3, `${ratio(P.focus, P.background).toFixed(2)}:1`);
add("onFocus vs focus >= 4.5:1", ratio(P.onFocus, P.focus) >= 4.5, `${ratio(P.onFocus, P.focus).toFixed(2)}:1`);

// text
add("textPrimary vs background >= 4.5:1", ratio(P.textPrimary, P.background) >= 4.5, `${ratio(P.textPrimary, P.background).toFixed(2)}:1`);
add("textPrimary vs surface >= 4.5:1", ratio(P.textPrimary, P.surface) >= 4.5, `${ratio(P.textPrimary, P.surface).toFixed(2)}:1`);
add("textPrimary vs surfaceHigh >= 4.5:1", ratio(P.textPrimary, P.surfaceHigh) >= 4.5, `${ratio(P.textPrimary, P.surfaceHigh).toFixed(2)}:1`);
add("textSecondary vs background >= 4.5:1", ratio(P.textSecondary, P.background) >= 4.5, `${ratio(P.textSecondary, P.background).toFixed(2)}:1`);
add("textSecondary vs surface >= 4.5:1", ratio(P.textSecondary, P.surface) >= 4.5, `${ratio(P.textSecondary, P.surface).toFixed(2)}:1`);

// the gradient must read as the background family: stops share its hue, differ only in depth
const stops = P.gradient.map((c) => labOf(c));
const hueSpread = Math.max(...stops.map((s) => Math.abs(s[2] - labOf(P.background)[2])));
add("gradient follows background hue", hueSpread <= 12, `max b* delta vs background = ${hueSpread.toFixed(1)} (<=12)`);

// text on a gradient fill: every stop, not just the first. The contract asks only this of
// button/navActive fills — the "dark" rule belongs to `background`, checked above.
for (const [el, list] of Object.entries(TEXT_FILLS)) {
  const worst = Math.min(...list.map((s) => ratio(P.onAccent, s)));
  add(`surfaces.${el} fill readable on every stop`, worst >= 4.5,
    `${list.join(" -> ")} worst ${worst.toFixed(2)}:1 (>=4.5)`);
}

// apiVersion 6 `theme`: no token close to Kino's red
const sectionTokens = ["accent", "onAccent", "background", "surface", "highlight"];
const highlight = P.textPrimary;
for (const t of sectionTokens) {
  const v = t === "highlight" ? highlight : P[t];
  const d = cie76(v, KINO_RED);
  add(`section ${t} far from Kino red`, d >= 25, `CIE76 ${d.toFixed(1)} (>=25) vs ${KINO_RED}`);
}

const json = process.argv.includes("--json");
if (json) {
  console.log(JSON.stringify({ palette: P, checks }, null, 2));
} else {
  let fails = 0;
  for (const c of checks) {
    if (!c.ok) fails++;
    console.log(`${c.ok ? "  ok " : "FAIL "} ${c.name.padEnd(42)} ${c.detail}`);
  }
  console.log(`\n${checks.length - fails}/${checks.length} pass`);
  process.exitCode = fails ? 1 : 0;
}
