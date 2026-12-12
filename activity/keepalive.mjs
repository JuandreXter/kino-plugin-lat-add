// LAT-ADD activity keepalive.
//
// The addon suspends a link when its owner goes quiet: three distinct days in the last week, or
// thirty messages in the last month, and only messages of five characters or more count. This runs
// on a schedule, decides whether today still owes a message, and posts one to #general.
//
//   node activity/keepalive.mjs            post if the rules still need it
//   node activity/keepalive.mjs --dry-run   print what it would send, post nothing
//   node activity/keepalive.mjs --status    print the counters and exit
//
// One invocation = at most one message. Put it on a timer that fires a few times a day (cron,
// Task Scheduler, an Actions workflow) rather than leaving a daemon running.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMessage } from "./messages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(HERE, "config.json");
const STATE_PATH = join(HERE, "state.json");

const DEFAULTS = {
  // Your own Discord user token. Settings ▸ ... no: DevTools ▸ Network ▸ any request ▸ Headers ▸
  // authorization. Keep it out of git.
  token: "",
  // Developer Mode on, right-click #general ▸ Copy Channel ID.
  channelId: "",
  // Where titles come from, so the chatter names real things. Same personal link the plugin uses.
  addonUrl: "https://lat-add.lzid.me/xw30q9PEUpWNNLaOM5NeUpcMFdyXuGKx",

  // "days" = three distinct days per rolling week (the cheaper of the addon's two rules).
  // "month" = thirty messages per calendar month. "both" = whichever is still unmet.
  strategy: "days",
  distinctDaysPerWeek: 3,
  messagesPerDay: 2,
  monthlyTarget: 30,

  // Never send closer together than this, and never outside the window.
  minGapMinutes: 50,
  windowHours: [12, 23], // inclusive, local time
  quietHours: [1, 8], // hard block, inclusive, local time

  dryRun: false,
};

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function dateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function monthKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function inRange(hour, [from, to]) {
  return from <= to ? hour >= from && hour <= to : hour >= from || hour <= to;
}

function allowedNow(now, cfg) {
  const h = now.getHours();
  if (cfg.quietHours && inRange(h, cfg.quietHours)) return false;
  if (cfg.windowHours && !inRange(h, cfg.windowHours)) return false;
  return true;
}

function distinctDaysLastWeek(days, now) {
  const set = new Set();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = dateKey(d);
    if (days[key]) set.add(key);
  }
  return set;
}

function freshState() {
  return {
    month: monthKey(new Date()),
    sentThisMonth: 0,
    days: {},
    lastSentAt: 0,
    recentTexts: [],
    titles: [],
    titlesAt: 0,
  };
}

/** Prune days older than the rolling window's own month so the map cannot grow forever. */
function prune(state, now) {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - 40);
  const cut = dateKey(cutoff);
  for (const key of Object.keys(state.days)) if (key < cut) delete state.days[key];
  state.recentTexts = (state.recentTexts || []).slice(-40);
}

// The addon answers a catalog in UTF-8; titles are cached for a week so a run does not depend on
// the addon being reachable.
async function titlesFor(state, cfg, now) {
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  if (Array.isArray(state.titles) && state.titles.length && now - (state.titlesAt || 0) < WEEK) {
    return state.titles;
  }
  const base = String(cfg.addonUrl || "").trim().replace(/\/+$/, "");
  if (!base) return [];
  const paths = [
    "/catalog/movie/lat-add_recent_movies.json",
    "/catalog/series/lat-add_series.json",
    "/catalog/series/lat-add_anime.json",
    "/catalog/movie/lat-add_anime_movies.json",
    "/catalog/series/lat-add_kdrama.json",
  ];
  const names = [];
  for (const p of paths) {
    try {
      const res = await fetch(base + p, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;
      const body = await res.json();
      for (const meta of body?.metas || []) {
        const name = String(meta?.name || "").trim();
        // Short, accented, human: titles like "H.E.L.L. MODE: The Hardcore Gamer..." make a
        // sentence impossible to read naturally, so they are dropped rather than mangled.
        if (name.length >= 4 && name.length <= 60) names.push(name);
      }
    } catch {
      // one dead catalog costs the pool a page, not the run
    }
  }
  const unique = [...new Set(names)];
  if (unique.length) {
    state.titles = unique;
    state.titlesAt = now;
  }
  return unique.length ? unique : state.titles || [];
}

function decide(state, cfg, now) {
  const today = dateKey(now);
  const sentToday = state.days[today] || 0;

  if (!allowedNow(now, cfg)) return { send: false, why: "outside the sending window" };
  if (now - (state.lastSentAt || 0) < cfg.minGapMinutes * 60000) {
    return { send: false, why: `still inside the ${cfg.minGapMinutes} min gap` };
  }
  if (sentToday >= cfg.messagesPerDay) return { send: false, why: "daily cap reached" };

  const distinct = distinctDaysLastWeek(state.days, now);
  const daysMet = distinct.size >= cfg.distinctDaysPerWeek;
  const monthMet = cfg.monthlyTarget <= 0 || state.sentThisMonth >= cfg.monthlyTarget;

  const needDays = cfg.strategy === "month" ? false : !daysMet;
  const needMonth = cfg.strategy === "days" ? false : !monthMet;

  if (!needDays && !needMonth) {
    return { send: false, why: `satisfied (${distinct.size} distinct days, ${state.sentThisMonth} this month)` };
  }
  const why = needDays && needMonth
    ? `both rules open (${distinct.size}/${cfg.distinctDaysPerWeek} days, ${state.sentThisMonth}/${cfg.monthlyTarget} month)`
    : needDays
      ? `only ${distinct.size}/${cfg.distinctDaysPerWeek} distinct days in the last week`
      : `only ${state.sentThisMonth}/${cfg.monthlyTarget} messages this month`;
  return { send: true, why };
}

// --- Discord ----------------------------------------------------------------

const SUPER = Buffer.from(
  JSON.stringify({
    os: "Windows",
    browser: "Chrome",
    device: "",
    system_locale: "es-ES",
    browser_user_agent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    browser_version: "131.0.0.0",
    os_version: "10.0.26100",
    referrer: "",
    referring_domain: "",
    release_channel: "stable",
    client_build_number: 352451,
    client_event_source: null,
  }),
).toString("base64");

async function postMessage(cfg, content) {
  const url = `https://discord.com/api/v10/channels/${cfg.channelId}/messages`;
  const headers = {
    Authorization: cfg.token,
    "Content-Type": "application/json",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "X-Super-Properties": SUPER,
    "X-Discord-Locale": "es-ES",
    "X-Discord-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Mexico_City",
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) return { ok: true, id: (await res.json().catch(() => ({}))).id };

    const body = await res.text().catch(() => "");
    if (res.status === 429) {
      let wait = 5000;
      try {
        wait = Math.ceil((JSON.parse(body).retry_after || 5) * 1000);
      } catch {
        // keep the default
      }
      await new Promise((r) => setTimeout(r, Math.min(wait, 60000)));
      continue;
    }
    if (res.status === 401) {
      return { ok: false, error: "401 — the user token is not valid or was reset" };
    }
    if (res.status === 403) {
      return { ok: false, error: "403 — no permission in that channel, or the token is not a member of the server" };
    }
    if (res.status === 404) {
      return { ok: false, error: "404 — channel id not found (Developer Mode ▸ Copy Channel ID)" };
    }
    return { ok: false, error: `${res.status} — ${body.slice(0, 200)}` };
  }
  return { ok: false, error: "rate limited three times in a row" };
}

// --- run ---------------------------------------------------------------------

function flag(name) {
  return process.argv.includes(name);
}

// "18-5" -> [18, 5]. The window wraps past midnight, and `inRange` already handles that.
function parseRange(s) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(s).trim());
  if (!m) throw new Error(`expected "from-to" hours, got ${JSON.stringify(s)}`);
  return [Number(m[1]), Number(m[2])];
}

async function main() {
  const cfg = { ...DEFAULTS, ...((await readJson(CONFIG_PATH)) || {}) };
  if (flag("--dry-run")) cfg.dryRun = true;
  // The runner carries the credentials and its own timezone in the environment: a Discord token
  // never lands in the repository, and the UTC clock of a hosted runner does not have to match
  // the machine the config was written for.
  if (process.env.LAT_TOKEN) cfg.token = process.env.LAT_TOKEN;
  if (process.env.LAT_CHANNEL) cfg.channelId = process.env.LAT_CHANNEL;
  if (process.env.LAT_WINDOW) cfg.windowHours = parseRange(process.env.LAT_WINDOW);
  if (process.env.LAT_QUIET) cfg.quietHours = parseRange(process.env.LAT_QUIET);
  if (process.env.LAT_STRATEGY) cfg.strategy = process.env.LAT_STRATEGY;

  let state = (await readJson(STATE_PATH)) || freshState();
  const now = new Date();
  prune(state, now);
  if (state.month !== monthKey(now)) {
    state.month = monthKey(now);
    state.sentThisMonth = 0;
  }

  const decision = decide(state, cfg, now);

  if (flag("--status")) {
    const distinct = distinctDaysLastWeek(state.days, now);
    console.log(`strategy        ${cfg.strategy}`);
    console.log(`distinct days   ${distinct.size}/${cfg.distinctDaysPerWeek}  [${[...distinct].sort().join(", ")}]`);
    console.log(`this month      ${state.sentThisMonth}/${cfg.monthlyTarget}`);
    console.log(`titles cached   ${(state.titles || []).length}`);
    console.log(`next decision   ${decision.why}`);
    return;
  }

  if (!decision.send) {
    console.log(`skip: ${decision.why}`);
    await writeJson(STATE_PATH, state);
    return;
  }

  const titles = await titlesFor(state, cfg, now);
  const text = buildMessage(titles, new Set(state.recentTexts || []));

  if (cfg.dryRun) {
    console.log(`dry-run: ${decision.why}`);
    console.log(`would post: ${text}`);
    await writeJson(STATE_PATH, state);
    return;
  }

  if (!cfg.token || !cfg.channelId) {
    console.error("skip: config.json needs `token` and `channelId`");
    process.exitCode = 1;
    return;
  }

  const result = await postMessage(cfg, text);
  if (!result.ok) {
    console.error(`failed: ${result.error}`);
    process.exitCode = 1;
    return;
  }

  const today = dateKey(now);
  state.days[today] = (state.days[today] || 0) + 1;
  state.sentThisMonth += 1;
  state.lastSentAt = now.getTime();
  state.recentTexts = [...(state.recentTexts || []), text].slice(-40);
  await writeJson(STATE_PATH, state);
  console.log(`posted (${decision.why}): ${text}`);
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
