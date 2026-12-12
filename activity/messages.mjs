// Natural-sounding Spanish chatter for the LAT-ADD activity keepalive.
//
// Every message is a template with a real title from the addon's own catalogs, then run through a
// typo pass. The typos are what sell it: a person typing fast on a phone drops letters, skips the
// inverted question mark, writes "q" for "que" and laughs at their own joke. A clean, correctly
// punctuated sentence every time is the tell.

const FALLBACK_TITLES = [
  "Parque Jurásico",
  "El Hobbit: Un viaje inesperado",
  "Tropa de élite",
  "Apocalipsis Ahora",
  "Suzume",
  "Your Name.",
  "Spirited Away",
  "Princess Mononoke",
  "Akira",
  "Perfect Blue",
  "Grave of the Fireflies",
  "Howl's Moving Castle",
  "My Neighbor Totoro",
  "Ponyo",
  "Wolf Children",
  "Violet Evergarden",
  "Demon Slayer: Kimetsu no Yaiba",
  "Jujutsu Kaisen 0",
  "Attack on Titan",
  "Naruto Shippuden",
  "One Piece",
  "Cowboy Bebop",
  "Chainsaw Man",
  "Solo Leveling",
  "Frieren: Beyond Journey's End",
  "The Apothecary Diaries",
  "Spy x Family",
  "Cyberpunk: Edgerunners",
  "Mob Psycho 100",
  "Psycho-Pass",
  "Steins;Gate",
  "Re:ZERO",
  "My Hero Academia",
  "Hunter x Hunter",
  "Black Clover",
  "Haikyu!!",
  "Kaguya-sama: Love Is War",
  "Violet Evergarden: The Movie",
  "A Silent Voice: The Movie",
  "Evangelion: 3.0+1.0 Thrice Upon a Time",
  "Ghost in the Shell",
  "The Boy and the Heron",
  "Weathering with You",
  "Look Back",
  "Your Lie in April",
  "Itaewon Class",
  "Vincenzo",
  "The 8 Show",
  "Está bien no estar bien",
  "La reina de las lágrimas",
  "El juego del calamar",
  "Narcos",
  "Dahmer - Monstruo: La historia de Jeffrey Dahmer",
  "Black Mirror",
  "Dexter: New Blood",
  "Chucky",
  "Arrow",
  "Gossip Girl",
  "Cobra Kai",
  "Fundación",
  "The Last of Us",
  "Barbie",
  "Cruzada",
  "El Rito",
  "Camino de la venganza",
  "Instinto implacable",
  "Noche sin paz",
  "Los Verduleros",
  "Proyecto X",
  "Bailando (Step Up)",
  "No manches, Frida 2",
  "El Justiciero 2",
  "Cómo robar un banco",
];

// {t} is the title. Templates stay short on purpose: long messages read like copy-paste.
const TEMPLATES = [
  "Ya vieron {t}?",
  "Ya vieron {t}??",
  "ya vieron {t}?",
  "Ya vieron {t} o todavía no?",
  "Alguien ya vio {t}?",
  "alguien ha visto {t}?",
  "¿alguien vio {t}?",
  "quien vio {t}?",
  "Aquí en lat-add puedo ver {t}?",
  "aqui en lat-add puedo ver {t}?",
  "Aquí en lat-add puedo ver {t} o solo yo?",
  "se puede ver {t} en lat-add?",
  "esta {t} en lat-add?",
  "{t} está en lat-add? la estaba buscando",
  "alguien me confirma si {t} está en lat-add",
  "vi {t} ayer en lat-add, una locura",
  "me quedé pegado con {t}",
  "estuve viendo {t} hasta las 3am",
  "recomiendan {t}?",
  "{t} vale la pena?",
  "yo ya vi {t}, tremenda",
  "necesito que alguien me diga si {t} está bueno",
  "nueva en lat-add: {t}, alguien la ha visto?",
  "quedó brutal {t}, la vi en lat-add",
  "alguien más está viendo {t}?",
  "yo le di a {t} el finde pasado, recomendada",
  "saben si {t} está en 4k en lat-add?",
  "estaba buscando {t} y aquí está, gracias lat-add",
  "{t} alguien la ha visto? estoy dudando",
  "no puedo creer que {t} esté en lat-add",
];

// Conservative text-speak. Enough to read as a person, not so much that it reads as a bot mangling
// words on purpose.
const TEXT_SPEAK = [
  [/\bque\b/gi, "q"],
  [/\bpor\b/gi, "x"],
  [/\bpara\b/gi, "pa"],
  [/\btambién\b/gi, "tmb"],
  [/\bestá\b/gi, "esta"],
  [/\bpor qué\b/gi, "xq"],
  [/\bmas\b/gi, "ms"],
];

const VOWELS = "aeiouáéíóú";
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function chance(p) {
  return Math.random() < p;
}

function stripAccents(s) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// --- typo passes -----------------------------------------------------------
// Each returns the text unchanged when it does not apply, so several can run in sequence.

function dropLetter(s) {
  const i = 1 + Math.floor(Math.random() * Math.max(1, s.length - 2));
  return s.slice(0, i) + s.slice(i + 1);
}

function dupLetter(s) {
  const i = 1 + Math.floor(Math.random() * Math.max(1, s.length - 2));
  return s.slice(0, i) + s[i] + s.slice(i);
}

function swapAdjacent(s) {
  const i = 1 + Math.floor(Math.random() * Math.max(1, s.length - 3));
  if (s[i] === " " || s[i + 1] === " ") return s;
  return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
}

function missingAccent(s) {
  return stripAccents(s);
}

function dropInvertedMark(s) {
  return s.replace(/[¿¿]/g, "").replace(/¡/g, "");
}

function textSpeak(s) {
  let out = s;
  for (const [re, to] of TEXT_SPEAK) if (chance(0.6)) out = out.replace(re, to);
  return out;
}

function fullLower(s) {
  return chance(0.35) ? s.toLowerCase() : s;
}

function trailingLaugh(s) {
  if (!chance(0.22)) return s;
  return s + " " + pick(["jaja", "jajaja", "jajaaja", "jsjs", "jajajaja"]);
}

function stutter(s) {
  if (!chance(0.12)) return s;
  const m = /^(\w)/.exec(s);
  if (!m) return s;
  return m[1] + s;
}

function extraPunct(s) {
  if (!chance(0.25)) return s;
  return s + pick(["!!", "??", "...", "!", "?"]);
}

function doubledWord(s) {
  if (!chance(0.1)) return s;
  const words = s.split(" ");
  const i = Math.floor(Math.random() * words.length);
  words.splice(i, 0, words[i]);
  return words.join(" ");
}

// The passes that can shorten the text run last-to-first guard: length is re-checked after each,
// and anything under the floor is rejected rather than patched.
const PASSES = [
  [dropLetter, 0.45],
  [dupLetter, 0.3],
  [swapAdjacent, 0.3],
  [missingAccent, 0.5],
  [dropInvertedMark, 0.7],
  [textSpeak, 0.35],
  [fullLower, 1],
  [trailingLaugh, 1],
  [stutter, 1],
  [extraPunct, 1],
  [doubledWord, 1],
];

export const MIN_CHARS = 5;

function applyTypos(text) {
  let out = text;
  for (const [fn, rate] of PASSES) {
    if (!chance(rate)) continue;
    const next = fn(out);
    // Never let a mutation eat the message down to a shrug: "ok", "jaja" and bare links do not
    // count as activity, so a short result is a wasted send.
    if (next.trim().length >= MIN_CHARS) out = next;
  }
  return out.trim();
}

/**
 * One message. `titles` is the live pool from the addon; the fallback keeps a run working when
 * the addon cannot be reached. `avoid` is the set of texts already sent this session, so a retry
 * after a network failure does not post the same line twice.
 */
export function buildMessage(titles, avoid = new Set()) {
  const pool = Array.isArray(titles) && titles.length ? titles : FALLBACK_TITLES;
  for (let attempt = 0; attempt < 24; attempt++) {
    const title = pick(pool);
    const text = applyTypos(pick(TEMPLATES).replace("{t}", title));
    if (text.length < MIN_CHARS) continue;
    if (avoid.has(text)) continue;
    return text;
  }
  // Every attempt collided or came out too short: fall back to a clean line, which still counts.
  return "Ya vieron " + pick(pool) + "?";
}

export { FALLBACK_TITLES, TEMPLATES };
