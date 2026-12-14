// Ejecuta `resolve` de verdad, sin red. El plugin no importa nada: kino y fetch llegan del
// alojamiento, así que aquí se sustituyen y se llama a resolve tal cual sale del fichero.
//
// Por qué existe: un ReferenceError dentro de resolve no lo canta node --check, ni validate, ni
// la paleta, ni el SDK. Solo lo canta alguien pulsando play. Ese fue el bug de 2.6.1.
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ORIGEN = "C:/Users/JuandreXter/Documents/AdvancedPlugins/LAT-ADD/plugin.js";
const COPIA = "C:/Users/JuandreXter/AppData/Local/Temp/opencode/_resolve_sut.mjs";

const fuente = readFileSync(ORIGEN, "utf8");
// Se quitan los `export` para poder meterlo entero en un módulo, y se vuelve a exportar resolve:
// es lo único que este test llama.
writeFileSync(COPIA, fuente.replace(/^export /gm, "") + "\nexport { resolve };\n", "utf8");

// --- lo que el alojamiento pone ---------------------------------------------------------------
const registros = [];
const llamadas = [];
// Cada cuerpo que llega al status worker, para comprobar que trae los campos la página dibuja.
const reportes = [];

// Configurable por caso: qué contesta el addon y qué contesta el servicio de enlaces.
const guion = {
  streams: [],        // lo que el addon devuelve en /stream/...
  cuentas: [],        // lo que /v1/accesos devuelve
  link: null,         // (intento) => lo que /v1/link devuelve en esa llamada
  cuentasPedidas: [], // qué direcciones de cuenta se llegaron a preguntar
  intentos: 0,        // cuántas veces se ha preguntado por /v1/link
};

const t = (n, extra = {}) => r({ ok: true, urls: ["https://lat-add.juandrexter.workers.dev/v1/t/tn" + n], ...extra }, 200);

const r = (data, status = 200) => ({ status, ok: status >= 200 && status < 300, json: () => data });

globalThis.kino = {
  log: (...a) => registros.push(a.join(" ")),
  error: (code, msg) => Object.assign(new Error(msg), { code }),
  secret: (n) => "sello-" + n,
  // Lo que Kino real trae y el reporte de estado manda: idioma, versión de Kino y aparato.
  lang: "es-CO",
  appVersion: "0.9.96",
  device: "phone",
  storage: {
    get: () => JSON.stringify({ activado: true, plugin_id: "lat-add" }),
    set: () => {},
  },
  fetch: async (url, opts) => {
    const u = new URL(url);
    llamadas.push(u.host + u.pathname + u.search);
    if (u.host === "status.juandrexter.workers.dev") {
      // El cuerpo del reporte: el worker lo guarda tal cual, así que lo que no venga aquí es un
      // guion que la página de estado va a pintar como "-".
      if (opts && typeof opts.body === "string") {
        try { reportes.push(JSON.parse(opts.body)); } catch { /* un cuerpo ilegible no es un reporte */ }
      }
      if (guion.statusRoto) throw new Error("status caído");
      return { status: 200, ok: true, json: () => ({ ok: true }) };
    }
    if (u.host === "lat-add.lzid.me") {
      // La cuenta es el segmento del medio: /<token>/stream/movie/<id>.json
      const cuenta = u.pathname.split("/")[1] || "";
      guion.cuentasPedidas.push(cuenta);
      if (!guion.streams.length) return r({}, 404);
      return r({ streams: guion.streams });
    }
    if (u.host === "lat-add.juandrexter.workers.dev") {
      if (u.pathname === "/v1/accesos") return r({ ok: true, accesos: guion.cuentas });
      if (u.pathname === "/v1/registro") return r({ ok: true, id: "b".repeat(32), links: 0 });
      if (u.pathname === "/v1/estado") return r({ ok: true, links: 0, ilimitado: false, limite: 10, resueltos: 0, quedan: 10 });
      if (u.pathname === "/v1/link") {
        const n = ++guion.intentos;
        if (guion.link) return guion.link(n);
        return r({ ok: false, error: "sin_enlaces" }, 400);
      }
      // honestUrl mide con HEAD y lee el content-range.
      return { status: 206, ok: true, headers: { "content-range": "bytes 0-0/4645104031" } };
    }
    if (u.host === "status.juandrexter.workers.dev" && guion.statusRoto) throw new Error("status caído");
    return { status: 206, ok: true, headers: { "content-range": "bytes 0-0/4645104031" } };
  },
};

const mod = await import(pathToFileURL(COPIA).href + "?v=" + Date.now());
rmSync(COPIA, { force: true });

let fallos = 0;
const ok = (c, m) => {
  if (c) console.log("  ok   " + m);
  else { fallos++; console.log("  FALLO " + m); }
};
const lanza = async (fn) => { try { return { v: await fn() }; } catch (e) { return { e }; } };

// Las copias que el addon da: la bloqueada va delante, como en producción.
guion.streams = [
  { url: "https://node8.lat-add.com/media/bloq/video.mkv?sig=a", title: "💾 4.3 GB | 4K | HDR", behaviorHints: { notWebReady: true } },
  { url: "https://node1.lat-add.com/media/ok/video.mkv?sig=b", title: "💾 4.3 GB" },
];

// --- 1. la ruta normal ---------------------------------------------------------------------------
let res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "resolve corre de punta a punta sin reventar" + (res.e ? " (" + res.e.message + ")" : ""));
if (!res.e) {
  ok(res.v && typeof res.v.url === "string" && /^https:\/\//.test(res.v.url), "devuelve una url");
  ok(!res.v.url.includes("/bloq/"), "la bloqueada no va primera");
  ok(Array.isArray(res.v.alternatives) && res.v.alternatives.length >= 1, "devuelve copias alternativas");
  ok(registros.some((l) => l.includes("LAT-ADD resolve tt32606305") && l.includes("copias=")), "la línea de resolve se escribió");
  ok(registros.some((l) => l.includes("anuncio=4.3GB")), "la línea lleva el anuncio que anuncia el addon");
  ok(registros.some((l) => l.includes("canal=")), "la línea dice si el canal contestó");
}
ok(!llamadas.some((h) => h.startsWith("bot.juandrexter")), "con el código activado no se le pregunta a la pared");

// --- 2. la primera cuenta está rechazada -> entra la alterna ------------------------------------
guion.cuentasPedidas = [];
guion.intentos = 0;
guion.cuentas = ["https://lat-add.lzid.me/segunda-cuenta"];
// La primera pregunta sale rechazada; la que hace la cuenta alterna, no.
guion.link = (n) => (n === 1 ? t(1, { verificado: false, motivo: "estado:403" }) : t(2, { verificado: true, motivo: "ok" }));
const antesDe = registros.length;
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "con la primera rechazada tampoco reventa" + (res.e ? " (" + res.e.message + ")" : ""));
ok(guion.cuentasPedidas.includes("segunda-cuenta"), "se llegó a preguntar a la cuenta alterna");
ok(registros.slice(antesDe).some((l) => l.includes("cuenta alterna")), "el cambio de cuenta queda en el log");
if (!res.e) ok(res.v.alternatives.every((a) => typeof a.url === "string" && a.url.length > 0), "las copias siguen siendo enlaces");
ok(registros.slice(antesDe).some((l) => l.includes("descartado (respuesta 403)")), "el canal se queja por palabras: respuesta 403");

// --- 3. la alterna también está rechazada -> no se cuelga ---------------------------------------
guion.cuentasPedidas = [];
guion.intentos = 0;
guion.link = (n) => t(n, { verificado: false, motivo: "estado:429" });
const antes3 = registros.length;
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "con todas rechazadas devuelve algo y no se cuelga" + (res.e ? " (" + res.e.message + ")" : ""));
ok(!registros.slice(antes3).some((l) => l.includes("cuenta alterna copias=")), "no declara un cambio que no ocurrió");

// --- 4. el servicio no contesta -> sigue con lo suyo --------------------------------------------
guion.cuentasPedidas = [];
guion.intentos = 0;
guion.link = null;
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "sin servicio las copias siguen ahí" + (res.e ? " (" + res.e.message + ")" : ""));

// Llegar no basta: el reporte tiene que traer lo que la página de estado dibuja. Un campo que no
// viene se pinta como "-", que es exactamente el defecto que había antes de mandarlos. Se toma el
// último reporte de un resolve que salió bien -- el de abajo, que falla, no trae copias.
ok(reportes.length > 0, "el reporte llegó con cuerpo", `n=${reportes.length}`);
const rep = reportes.filter((x) => x.ok === true).pop();
ok(!!rep, "hubo un reporte de resolve exitoso");
if (rep) {
  ok(rep.ok === true, "el reporte dice ok");
  ok(rep.ref === "tt32606305", "el reporte lleva el ref", rep.ref);
  ok(rep.lang === "es-CO", "el reporte lleva el idioma", rep.lang);
  ok(typeof rep.streams === "number" && rep.streams > 0, "el reporte lleva las copias", rep.streams);
  ok(typeof rep.ms === "number" && rep.ms >= 0, "el reporte lleva los ms", rep.ms);
  ok(rep.version === "2.8.2", "el reporte lleva la versión del plugin", rep.version);
  ok(rep.app === "0.9.96", "el reporte lleva la versión de Kino", rep.app);
  ok(rep.device === "phone", "el reporte lleva el aparato", rep.device);
  // El worker guarda `logs` como arreglo y descarta una cadena: un join("\n") no se vería nunca.
  ok(Array.isArray(rep.logs) && rep.logs.length > 0, "el reporte lleva los logs como arreglo", JSON.stringify(rep.logs)?.slice(0, 140));
  ok(Array.isArray(rep.logs) && rep.logs.some((l) => String(l).includes("resolve")), "los logs traen la línea del resolve");
  ok(Array.isArray(rep.logs) && rep.logs.every((l) => String(l).length <= 300), "cada log cabe en los 300 caracteres del worker");
}

// --- 4b. lo que el servicio ya rechazó no se le da al reproductor ------------------------------
// El enlace del addon se guarda como último recurso para cuando el servicio no contesta. Si el
// servicio sí contestó, midió ese mismo enlace y dijo que no era la película, darlo igual sería
// entregar por la puerta de atras el enlace que se acaba de rechazar.
guion.cuentasPedidas = [];
guion.intentos = 0;
guion.link = (n) => t(n, { verificado: false, motivo: "corto" });
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "con el canal rechazando por duración no reventa" + (res.e ? " (" + res.e.message + ")" : ""));
if (!res.e) {
  const urls = [res.v.url].concat((res.v.alternatives || []).map((a) => a.url));
  ok(!urls.some((u) => u.includes("/media/ok/")), "el enlace que el servicio rechazó no va en las copias");
  ok(urls.some((u) => u.includes("/v1/t/")), "la copia que sí pasó sigue yendo por el canal");
}
guion.link = null;
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e, "sin servicio el resolve sigue corriendo" + (res.e ? " (" + res.e.message + ")" : ""));
if (!res.e) {
  const urls = [res.v.url].concat((res.v.alternatives || []).map((a) => a.url));
  ok(urls.some((u) => u.includes("/media/ok/")), "sin servicio el enlace del addon vuelve a ser el último recurso");
}
guion.link = null;

// --- 4c. el servicio contestó y no tiene nada jugable --------------------------------------------
// No es una falta: midió las copias que le mandaron y ninguna era la película. En ese caso no se
// le da al jugador ni la copia del canal ni el enlace del addon -- se le dice que no hay nada,
// que es lo que un título sin fuentes tiene que decir.
guion.cuentasPedidas = [];
guion.intentos = 0;
guion.link = (n) => t(n, { urls: [], motivo: "identidad" });
res = await lanza(() => mod.resolve("tt32606305"));
ok(
  res.e && res.e.code === "not_found",
  "sin nada jugable el resolve se detiene en vez de entregar lo que se rechazó" + (res.e ? "" : " (dio " + (res.v && res.v.url) + ")"),
);
guion.link = null;

// --- 5. el addon no tiene nada para este título --------------------------------------------------
guion.streams = [];
guion.cuentas = [];
res = await lanza(() => mod.resolve("tt32606305"));
ok(res.e && res.e.code === "not_found", "sin copias lanza el error que el jugador entiende");

// El reporte de un resolve que falló lleva ok:false y un motivo normalizado, nunca uno libre.
const repFallo = reportes[reportes.length - 1];
ok(repFallo && repFallo.ok === false, "el fallo también se reporta", JSON.stringify(repFallo));
ok(repFallo && repFallo.reason === "no_sources", "el fallo trae su motivo normalizado", repFallo && repFallo.reason);
ok(repFallo && repFallo.ref === "tt32606305", "el fallo también lleva el ref", repFallo && repFallo.ref);

// --- 6. el cliente, el límite del día y el reporte de estado ------------------------------------
ok(llamadas.some((h) => h.includes("/v1/registro")), "el id de cliente se pidió al servidor");
ok(
  llamadas.some((h) => h.includes("/v1/link") && /[?&]c=[0-9a-f]{32}(?:&|$)/.test(h)),
  "cada /v1/link lleva el id de cliente",
);
ok(
  llamadas.some((h) => h.startsWith("status.juandrexter.workers.dev/api/report")),
  "cada resolve reporta al estado",
);

// El límite del día corta el resolve con su propio error: ni fallback ni cuenta alterna.
guion.streams = [{ url: "https://node1.lat-add.com/media/ok/video.mkv?sig=b", title: "💾 4.3 GB" }];
guion.link = () => r({ ok: false, error: "limite_dia", limite: 10, quedan: 0 }, 429);
res = await lanza(() => mod.resolve("tt32606305"));
ok(res.e && res.e.code === "rate_limited", "el límite del día lanza rate_limited", res.e && res.e.code);

// Un reporte que no se puede enviar no cambia ni retrasa el resultado.
guion.link = null;
guion.statusRoto = true;
res = await lanza(() => mod.resolve("tt32606305"));
ok(!res.e && res.v && typeof res.v.url === "string", "un status caído no toca el resultado", res.e && res.e.code);
guion.statusRoto = false;

rmSync(COPIA, { force: true });
console.log(fallos ? "\n" + fallos + " FALLOS" : "\nTODO VERDE");
process.exit(fallos ? 1 : 0);
