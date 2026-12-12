// Offline check of the LAT-ADD plugin's data path.
//
// Run with: node _fixtures/offline-test.mjs
//
// It stubs the `kino` global and answers kino.fetch from payloads saved from the real addon
// (captured with a Stremio User-Agent, because the addon refuses Kino's own — see the README).
// This exercises the mapping (items, rows, episodes, stream copies, expiry) without the network,
// since the sandbox cannot reach the addon.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { sortBySimilarity } from "../sdk/kino-rank.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(here, name), "utf8"));

const FIXTURES = [
  [/\/catalog\/movie\/lat-add_movies\.json$/, "cat-movies.json"],
  [/\/catalog\/movie\/lat-add_movies\/skip=100\.json$/, "cat-movies-skip100.json"],
  [/\/catalog\/series\/lat-add_series\.json$/, "cat-series.json"],
  [/\/catalog\/movie\/lat-add_movies\/search=avatar\.json$/, "search-avatar.json"],
  [/\/meta\/series\/tt0903747\.json$/, "meta-series.json"],
  [/\/stream\/movie\/tt1038988\.json$/, "stream-movie.json"],
  [/\/stream\/series\/tt0903747:1:1\.json$/, "stream-serie.json"],
];

const calls = [];

globalThis.kino = {
  config: {
    get(key) {
      return { server: "https://lat-add.lzid.me", token: "TESTTOKEN" }[key];
    },
  },
  log: (...args) => console.log("[kino.log]", ...args),
  error: (code, message, extra) => Object.assign(new Error(message || code), { code, ...extra }),
  rank: { sortBySimilarity },
  async fetch(url) {
    calls.push(url);
    for (const [pattern, name] of FIXTURES) {
      if (pattern.test(url)) {
        return {
          ok: true,
          status: 200,
          url,
          json: () => fixture(name),
          text: () => readFileSync(join(here, name), "utf8"),
        };
      }
    }
    return { ok: false, status: 404, url, json: () => ({}), text: () => "" };
  },
};

const plugin = await import("../plugin.js");

const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

// --- home -------------------------------------------------------------------
const rows = await plugin.home();
console.log("\nhome():", rows.length, "rows");
for (const row of rows) {
  console.log(`  ${row.id.padEnd(14)} ${String(row.items.length).padStart(2)} items  first="${row.items[0].title}"`);
}
check(rows.length >= 1, "home returned no rows");
check(rows.length <= 20, "home returned more than 20 rows");
const films = rows.find((r) => r.id === "movies");
check(!!films, "no movies row");
check(films.items.length <= 60, "row over 60 items");
const rec = films.items.find((i) => i.id === "tt1038988");
check(!!rec, "[REC] missing from the movies row");
check(rec.kind === "movie", "[REC] is not a movie");
check(rec.ids && rec.ids.imdb === "tt1038988", "[REC] lost its IMDb id");
check(/^https:\/\/image\.tmdb\.org\//.test(rec.poster || ""), "[REC] lost its poster");
check(rec.year === "2007", "[REC] year is " + rec.year);
check(!rec.ids.tmdb, "invented a TMDB id");

// --- paging -----------------------------------------------------------------
const page1 = await plugin.browse("movies", null);
const page2 = await plugin.browse("movies", page1.next);
console.log("\nbrowse(movies):", page1.items.length, "then", page2.items.length, "next=", page1.next);
check(page1.items.length > 0, "browse page 1 empty");
check(page2.items.length > 0, "browse page 2 empty from the same fixture (paging broke)");

// --- search -----------------------------------------------------------------
const found = await plugin.search({ q: "avatar", type: "movie", altTitles: [], originalTitle: "" });
console.log("\nsearch(avatar):", found.length, "items ->", found.map((i) => i.title).join(" | "));
check(found.length > 0, "search returned nothing");
check(found[0].title.toLowerCase().includes("avatar"), "search ranked something else first");

// --- episodes ---------------------------------------------------------------
const eps = await plugin.episodes("tt0903747");
console.log("\nepisodes(tt0903747):", eps.episodes.length, "episodes, series =", JSON.stringify(eps.series.title));
console.log("  first:", JSON.stringify(eps.episodes[0]));
check(eps.episodes.length > 0, "no episodes");
check(eps.episodes[0].ref === "tt0903747:1:1", "episode ref is " + eps.episodes[0].ref);
check(eps.episodes.every((e) => e.number >= 1 && e.season >= 1), "episode numbering out of range");
check(eps.episodes.every((e, i, a) => i === 0 || a[i - 1].season < e.season || (a[i - 1].season === e.season && a[i - 1].number < e.number)), "episodes not sorted");

// --- resolve: movie ---------------------------------------------------------
const movie = await plugin.resolve("tt1038988");
console.log("\nresolve(movie):", JSON.stringify(movie, null, 1).slice(0, 700));
check(/^https:\/\/node1\.lat-add\.com\//.test(movie.url), "the direct edge is not first: " + movie.url);
check(movie.label === "Directo · 1080p · Latino", "unexpected label: " + movie.label);
check(movie.alternatives.length === 2, "expected 2 alternatives, got " + movie.alternatives.length);
check(movie.alternatives[0].label === "Espejo · 1080p · Latino", "relay label: " + movie.alternatives[0].label);
check(movie.expiresInSeconds >= 30 && movie.expiresInSeconds <= 86400, "expiry out of range: " + movie.expiresInSeconds);
check(movie.alternatives.every((a) => a.label.length <= 48), "a label is over 48 characters");

// --- resolve: episode -------------------------------------------------------
const ep = await plugin.resolve("tt0903747:1:1");
console.log("\nresolve(episode):", ep.url.slice(0, 60) + "…", "|", ep.label, "|", ep.expiresInSeconds + "s");
check(ep.url.includes("ngepisode_"), "episode resolved to a movie file");

// --- failure paths ----------------------------------------------------------
try {
  await plugin.resolve("nonsense");
  problems.push("resolve accepted a nonsense ref");
} catch (e) {
  console.log("\nresolve(nonsense) rejected as", e.code);
  check(e.code === "not_found", "wrong code for a bad ref: " + e.code);
}

console.log("\nrequests:", calls.length, "| all on the addon host:", calls.every((u) => u.startsWith("https://lat-add.lzid.me/TESTTOKEN/")));

console.log(problems.length ? "\nFAIL\n" + problems.map((p) => " - " + p).join("\n") : "\nAll checks passed.");
process.exit(problems.length ? 1 : 0);
