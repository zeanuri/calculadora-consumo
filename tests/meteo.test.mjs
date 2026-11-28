// Pruebas de js/meteo.js. Sin red: `fetch` falso con objetos Response reales; las respuestas reales de
// Open-Meteo están grabadas en tests/grabadas/meteo_*.json (las graba tests/grabar_meteo.mjs).
//   node --test tests/meteo.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { obtenerMeteo, meteoManual, puntosMeteo, instanteMadrid, partesMadrid, urlPrevision } from "../js/meteo.js";
import { URL as URLS } from "../js/contrato.js";

const HORA = 3_600_000;
const DIA = 86_400_000;
const AQUI = fileURLToPath(import.meta.url);

// --------------------------------------------------------------------------- ayudas

const leer = (nombre) => JSON.parse(readFileSync(new URL(`./grabadas/${nombre}`, import.meta.url), "utf8"));
const json = (x, status = 200, headers = {}) => new Response(JSON.stringify(x), { status, headers });

/** fetch falso: `handler(url, n)` devuelve un cuerpo (200), un Response o lanza. Guarda las URL pedidas. */
function fetchDe(handler) {
  const urls = [];
  const f = async (url) => {
    urls.push(url);
    const r = await handler(url, urls.length);
    return r instanceof Response ? r : json(r);
  };
  f.urls = urls;
  return f;
}

function esperaFalsa() {
  const esperas = [];
  const esperar = async (ms) => { esperas.push(ms); };
  esperar.esperas = esperas;
  return esperar;
}

/** Cuatro puntos públicos entre Bilbao y Burgos exactamente en los tramos 0, 99, 199 y 299 (75 km). */
function tramosPublicos() {
  const anclas = [[0, 43.26, -2.93], [99, 42.99, -3.0], [199, 42.69, -2.95], [299, 42.34, -3.7]];
  const out = [];
  for (let i = 0; i < 300; i++) {
    let a = 0;
    while (a < anclas.length - 2 && i > anclas[a + 1][0]) a++;
    const [i0, la0, lo0] = anclas[a];
    const [i1, la1, lo1] = anclas[a + 1];
    const f = (i - i0) / (i1 - i0);
    out.push({ km0: i * 0.25, L: 250, lat: la0 + (la1 - la0) * f, lon: lo0 + (lo1 - lo0) * f });
  }
  return out;
}

/** Trayecto recto de `km` kilómetros desde Bilbao hacia Burgos (para contar puntos). */
function tramosRectos(km, { lat = 43.26, lon = -2.93, dLat = -0.01, dLon = -0.005 } = {}) {
  const n = Math.round(km * 4);
  return Array.from({ length: n }, (_, i) => ({
    km0: i * 0.25, L: 250, lat: lat + dLat * (i / 4), lon: lon + dLon * (i / 4),
  }));
}

/** Un trayecto de 3 km con todos los puntos en la misma coordenada: una sola ubicación. */
const tramosUnaUbicacion = () => Array.from({ length: 12 }, (_, i) => ({ km0: i * 0.25, L: 250, lat: 43.26, lon: -2.93 }));

/** Serie horaria Open-Meteo (instantes en segundos) con valores `f(i, seg)` → { T, v, d, p }. */
function horario(t0Seg, horas, f) {
  const h = { time: [], temperature_2m: [], wind_speed_10m: [], wind_direction_10m: [], precipitation: [] };
  for (let i = 0; i < horas; i++) {
    const seg = t0Seg + i * 3600;
    const x = f(i, seg);
    h.time.push(seg);
    h.temperature_2m.push(x.T);
    h.wind_speed_10m.push(x.v);
    h.wind_direction_10m.push(x.d);
    h.precipitation.push(x.p);
  }
  return h;
}

const respuestaOpenMeteo = (hs) => (hs.length === 1 ? { hourly: hs[0] } : hs.map((hourly) => ({ hourly })));

/** Previsión sintética de `n` ubicaciones. */
function previsionSintetica(n, t0Seg, horas, f) {
  return respuestaOpenMeteo(Array.from({ length: n }, (_, u) => horario(t0Seg, horas, (i, s) => f(i, s, u))));
}

const dias = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DIA;

/**
 * Respuesta del archivo de Open-Meteo para una URL: como la real, horas consecutivas de d0 00:00 a d1 23:00
 * etiquetadas con un desfase FIJO de +1 h (instantes UTC: la primera es 23:00 UTC del día anterior).
 * `f(anio, ubic, ms)` → { T, v, d, p }.
 */
function archivoSintetico(url, f) {
  const q = new globalThis.URL(url).searchParams;
  const n = q.get("latitude").split(",").length;
  const ini = q.get("start_date");
  const fin = q.get("end_date");
  const horas = (dias(fin) - dias(ini) + 1) * 24;
  const t0 = Date.UTC(+ini.slice(0, 4), +ini.slice(5, 7) - 1, +ini.slice(8, 10)) / 1000 - 3600;
  return respuestaOpenMeteo(Array.from({ length: n }, (_, u) => horario(t0, horas, (i, s) => f(+ini.slice(0, 4), u, s * 1000))));
}

const esArchivo = (url) => url.startsWith(URLS.archivo);
const fechaMadrid = (anio, mes, dia, hora = 0, min = 0) => instanteMadrid({ anio, mes, dia, hora, min });

// --------------------------------------------------------------------------- escenario para el subproceso con otra zona

async function escenarioTZ() {
  const rec = leer("meteo_prevision.json");
  const esperar = esperaFalsa();
  const ff = fetchDe(() => rec.respuesta);
  const prev = await obtenerMeteo(tramosPublicos(), rec.grabadoMs + 3 * HORA, { fetch: ff, ahoraMs: rec.grabadoMs, esperar });
  const t = rec.respuesta[1].hourly.time;
  const instantes = [t[30] * 1000, t[30] * 1000 + 29 * 60_000, t[30] * 1000 + 30 * 60_000, t[100] * 1000];
  const previsiones = instantes.map((ms) => prev.en(25, ms));

  const salida = instanteMadrid("2027-01-01T00:30");
  const fa = fetchDe((url) => archivoSintetico(url, (anio, u, ms) => ({
    T: anio + partesMadrid(ms).hora / 100, v: 10, d: 90, p: 0.1,
  })));
  const norm = await obtenerMeteo(tramosPublicos(), salida, { fetch: fa, ahoraMs: Date.UTC(2026, 10, 27), esperar });
  const normales = [salida, salida + 26 * HORA].map((ms) => norm.en(30, ms));

  return {
    urlsPrevision: ff.urls, urlsArchivo: fa.urls, previsiones, normales,
    helpers: [
      instanteMadrid("2026-03-29T02:30"), instanteMadrid("2026-10-25T02:30"),
      instanteMadrid("2026-10-25T02:30", { segunda: true }), instanteMadrid("2026-07-01T12:00"),
      partesMadrid(Date.UTC(2026, 11, 31, 23, 30)),
    ],
  };
}

if (process.env.METEO_HIJO) {
  const r = await escenarioTZ();
  const ahora = new Date(2026, 0, 1);
  console.log("@@" + JSON.stringify({
    zona: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    offsetEneroMin: ahora.getTimezoneOffset(),
    r,
  }));
  process.exit(0);
}

// --------------------------------------------------------------------------- puntos de muestreo

test("puntos cada 25 km, con km 0 y el final, a 2 decimales", () => {
  const p = puntosMeteo(tramosRectos(100));
  assert.deepEqual(p.map((x) => x.km), [0, 25, 50, 75, 100]);
  for (const x of p) {
    assert.equal(x.lat, Number(x.lat.toFixed(2)));
    assert.equal(x.lon, Number(x.lon.toFixed(2)));
  }
  // el tramo elegido para el km 25 es el que lo contiene: su centro está en 24,875 km
  assert.equal(p[1].lat, Number((43.26 - 0.01 * 99 / 4).toFixed(2)));
});

test("puntos: 40 km → 0, 25 y 40; 3 km → 0 y 3 (mínimo un intervalo)", () => {
  assert.deepEqual(puntosMeteo(tramosRectos(40)).map((x) => x.km), [0, 25, 40]);
  assert.deepEqual(puntosMeteo(tramosRectos(3)).map((x) => x.km), [0, 3]);
});

test("puntos: redondeo a 2 decimales al par, como Python (x.xx5 exacto no se sube siempre)", () => {
  const p = puntosMeteo([{ km0: 0, L: 250, lat: 43.265, lon: -2.935 }]);
  assert.equal(p[0].lat, 43.26); // 43.265 en binario es 43.26499999… → 43.26
  assert.ok(Number.isFinite(p[0].lon));
});

test("una coordenada repetida se pide una sola vez", async () => {
  const f = fetchDe(() => previsionSintetica(1, 1_800_000_000, 24, () => ({ T: 1, v: 2, d: 3, p: 4 })));
  const m = await obtenerMeteo(tramosUnaUbicacion(), Date.UTC(2026, 10, 28), { fetch: f, ahoraMs: Date.UTC(2026, 10, 27), esperar: esperaFalsa() });
  assert.equal(m.puntos.length, 2); // dos puntos de muestreo…
  const q = new globalThis.URL(f.urls[0]).searchParams;
  assert.equal(q.get("latitude"), "43.26"); // …una sola ubicación en la petición
  assert.equal(q.get("longitude"), "-2.93");
});

// --------------------------------------------------------------------------- elección de fuente

const AHORA = Date.UTC(2026, 10, 27, 12, 34); // 12:34 UTC = 13:34 Madrid

function fetchFuentes() {
  const rec = leer("meteo_prevision.json");
  return fetchDe((url) => (esArchivo(url)
    ? archivoSintetico(url, () => ({ T: 5, v: 1, d: 90, p: 0 }))
    : rec.respuesta));
}

test("salida en el pasado → Error en castellano con servicio «meteo», sin pedir nada", async () => {
  const f = fetchFuentes();
  await assert.rejects(
    obtenerMeteo(tramosPublicos(), Date.UTC(2026, 10, 27, 11, 59, 59, 999), { fetch: f, ahoraMs: AHORA, esperar: esperaFalsa() }),
    (e) => {
      assert.ok(e instanceof Error);
      assert.equal(e.servicio, "meteo");
      assert.equal(e.mensaje, e.message);
      assert.match(e.mensaje, /ya ha pasado/);
      return true;
    },
  );
  assert.equal(f.urls.length, 0);
});

test("salida dentro de la hora en curso → previsión (1 petición)", async () => {
  const f = fetchFuentes();
  const m = await obtenerMeteo(tramosPublicos(), Date.UTC(2026, 10, 27, 12, 0), { fetch: f, ahoraMs: AHORA, esperar: esperaFalsa() });
  assert.equal(m.fuente, "prevision");
  assert.equal(m.orientativo, false);
  assert.equal(f.urls.length, 1);
  assert.ok(f.urls[0].startsWith(URLS.prevision));
});

test("salida a ahora + 15 días → previsión; un milisegundo más → normales", async () => {
  const f1 = fetchFuentes();
  const m1 = await obtenerMeteo(tramosPublicos(), AHORA + 15 * DIA, { fetch: f1, ahoraMs: AHORA, esperar: esperaFalsa() });
  assert.equal(m1.fuente, "prevision");
  assert.equal(f1.urls.length, 1);

  const f2 = fetchFuentes();
  const m2 = await obtenerMeteo(tramosPublicos(), AHORA + 15 * DIA + 1, { fetch: f2, ahoraMs: AHORA, esperar: esperaFalsa() });
  assert.equal(m2.fuente, "normal");
  assert.equal(m2.orientativo, true);
  assert.equal(f2.urls.length, 10);
  assert.ok(f2.urls.every(esArchivo));
  assert.match(m2.avisos[0], /Más de 15 días: media de los últimos 10 años, orientativa/);
});

test("la fuente se elige por la salida del trayecto, no por la de otro", async () => {
  // ida con previsión y vuelta con normales, con el mismo «ahora»
  const f = fetchFuentes();
  const ida = await obtenerMeteo(tramosPublicos(), AHORA + 2 * DIA, { fetch: f, ahoraMs: AHORA, esperar: esperaFalsa() });
  const vuelta = await obtenerMeteo(tramosPublicos(), AHORA + 20 * DIA, { fetch: f, ahoraMs: AHORA, esperar: esperaFalsa() });
  assert.equal(ida.fuente, "prevision");
  assert.equal(vuelta.fuente, "normal");
});

// --------------------------------------------------------------------------- previsión: petición y valores reales grabados

test("previsión: una sola petición, URL idéntica a la grabada (4 puntos, 16 días, variables, zona)", async () => {
  const rec = leer("meteo_prevision.json");
  const f = fetchDe(() => rec.respuesta);
  await obtenerMeteo(tramosPublicos(), rec.grabadoMs + 3 * HORA, { fetch: f, ahoraMs: rec.grabadoMs, esperar: esperaFalsa() });
  assert.equal(f.urls.length, 1);
  assert.equal(f.urls[0], rec.url);
  const q = new globalThis.URL(f.urls[0]).searchParams;
  assert.equal(q.get("forecast_days"), "16");
  assert.equal(q.get("hourly"), "temperature_2m,wind_speed_10m,wind_direction_10m,precipitation");
  assert.equal(q.get("timezone"), "Europe/Madrid");
  assert.equal(q.get("latitude"), "43.26,42.99,42.69,42.34");
  assert.equal(q.get("longitude"), "-2.93,-3.00,-2.95,-3.70");
  assert.equal(urlPrevision([{ lat: 43.26, lon: -2.93 }]).includes("latitude=43.26&longitude=-2.93"), true);
});

test("previsión grabada: en() devuelve el valor crudo del punto más cercano en la hora redondeada", async () => {
  const rec = leer("meteo_prevision.json");
  const f = fetchDe(() => rec.respuesta);
  const m = await obtenerMeteo(tramosPublicos(), rec.grabadoMs + 3 * HORA, { fetch: f, ahoraMs: rec.grabadoMs, esperar: esperaFalsa() });
  const crudo = (u, i) => {
    const h = rec.respuesta[u].hourly;
    return { T: h.temperature_2m[i], v: h.wind_speed_10m[i], d: h.wind_direction_10m[i], p: h.precipitation[i] };
  };
  const t = rec.respuesta[0].hourly.time;
  // punto 1 (km 25) y hora 30
  assert.deepEqual(m.en(24.9, t[30] * 1000), crudo(1, 30));
  // redondeo a la hora: +29 min → misma hora; +30 min → la siguiente (como el prototipo)
  assert.deepEqual(m.en(24.9, t[30] * 1000 + 29 * 60_000), crudo(1, 30));
  assert.deepEqual(m.en(24.9, t[30] * 1000 + 30 * 60_000), crudo(1, 31));
  // punto más cercano: 12 km → punto 0; 13 km → punto 1 (se comprueba que ambos difieren)
  assert.notDeepEqual(crudo(0, 50), crudo(1, 50));
  assert.deepEqual(m.en(12, t[50] * 1000), crudo(0, 50));
  assert.deepEqual(m.en(13, t[50] * 1000), crudo(1, 50));
  assert.deepEqual(m.en(500, t[50] * 1000), crudo(3, 50)); // más allá del final: el último punto
  assert.deepEqual(m.avisos, []);
  assert.ok(t.length >= 16 * 24);
});

// --------------------------------------------------------------------------- hora de Madrid

test("instanteMadrid y partesMadrid: hora normal de invierno y de verano", () => {
  assert.equal(instanteMadrid("2026-01-15T12:00"), Date.UTC(2026, 0, 15, 11, 0));
  assert.equal(instanteMadrid("2026-07-01T12:00"), Date.UTC(2026, 6, 1, 10, 0));
  assert.deepEqual(partesMadrid(Date.UTC(2026, 11, 31, 23, 30)), { anio: 2027, mes: 1, dia: 1, hora: 0, min: 30, seg: 0 });
  assert.deepEqual(instanteMadrid({ anio: 2026, mes: 7, dia: 1, hora: 12 }), Date.UTC(2026, 6, 1, 10, 0));
});

test("cambio de hora de marzo (29-mar-2026): la hora que no existe se corre hacia delante", () => {
  // a las 02:00 de invierno (01:00 UTC) los relojes saltan a las 03:00
  assert.equal(instanteMadrid("2026-03-29T01:59"), Date.UTC(2026, 2, 29, 0, 59));
  assert.equal(instanteMadrid("2026-03-29T03:00"), Date.UTC(2026, 2, 29, 1, 0));
  assert.equal(instanteMadrid("2026-03-29T02:30"), Date.UTC(2026, 2, 29, 1, 30)); // no existe → 03:30 de verano
  assert.equal(partesMadrid(Date.UTC(2026, 2, 29, 1, 30)).hora, 3);
  assert.equal(instanteMadrid("2026-03-29T03:00") - instanteMadrid("2026-03-29T01:00"), HORA); // 1 h real entre las 01:00 y las 03:00
});

test("cambio de hora de octubre (25-oct-2026): la hora repetida tiene dos instantes", () => {
  const primera = instanteMadrid("2026-10-25T02:30");
  const segunda = instanteMadrid("2026-10-25T02:30", { segunda: true });
  assert.equal(primera, Date.UTC(2026, 9, 25, 0, 30)); // 02:30 de verano
  assert.equal(segunda, Date.UTC(2026, 9, 25, 1, 30)); // 02:30 de invierno
  assert.equal(segunda - primera, HORA);
  for (const x of [primera, segunda]) assert.deepEqual([partesMadrid(x).hora, partesMadrid(x).min], [2, 30]);
  assert.equal(instanteMadrid("2026-10-25T03:00"), Date.UTC(2026, 9, 25, 2, 0));
});

test("fecha u hora imposible → Error", () => {
  assert.throws(() => instanteMadrid("2026-02-30T10:00"), /no válida/);
  assert.throws(() => instanteMadrid("basura"), /no válida/);
});

test("previsión a través del cambio de hora de octubre: el instante manda, no la hora de pared", async () => {
  const inicio = instanteMadrid("2026-10-24T00:00"); // 22:00 UTC del 23
  const ahora = Date.UTC(2026, 9, 20, 12);
  const f = fetchDe(() => previsionSintetica(4, inicio / 1000, 96, (i) => ({ T: i, v: 0, d: 0, p: 0 })));
  const m = await obtenerMeteo(tramosPublicos(), inicio, { fetch: f, ahoraMs: ahora, esperar: esperaFalsa() });
  const T = (iso, opc) => m.en(0, instanteMadrid(iso, opc)).T;
  assert.equal(T("2026-10-24T00:00"), 0);
  assert.equal(T("2026-10-25T01:00"), 25);
  assert.equal(T("2026-10-25T02:00"), 26); // primera 02:00 (verano)
  assert.equal(T("2026-10-25T02:00", { segunda: true }), 27); // segunda 02:00 (invierno)
  // con hora de pared «ingenua» (horas desde el inicio sin contar el cambio) saldría 27: aquí 28
  assert.equal(T("2026-10-25T03:00"), 28);
  assert.equal(T("2026-10-26T00:00"), 49); // 23:00 UTC del 25 (22:00 UTC del 23 es el índice 0)
});

test("previsión a través del cambio de hora de marzo: la hora que falta no desplaza el resto", async () => {
  const inicio = instanteMadrid("2026-03-28T00:00");
  const ahora = Date.UTC(2026, 2, 25, 12);
  const f = fetchDe(() => previsionSintetica(4, inicio / 1000, 96, (i) => ({ T: i, v: 0, d: 0, p: 0 })));
  const m = await obtenerMeteo(tramosPublicos(), inicio, { fetch: f, ahoraMs: ahora, esperar: esperaFalsa() });
  const T = (iso) => m.en(0, instanteMadrid(iso)).T;
  assert.equal(T("2026-03-29T01:00"), 25);
  assert.equal(T("2026-03-29T03:00"), 26); // 26 h reales después del inicio (la pared diría 27)
  assert.equal(T("2026-03-29T02:30"), 27); // no existe → 03:30 de verano → se redondea a las 04:00 (27)
  assert.equal(T("2026-03-30T00:00"), 47); // 22:00 UTC del 29; el inicio es 23:00 UTC del 27
});

test("el instante devuelto no depende de la zona del ordenador (subproceso con TZ=America/New_York)", () => {
  const hijo = spawnSync(process.execPath, [AQUI], {
    env: { ...process.env, TZ: "America/New_York", METEO_HIJO: "1" }, encoding: "utf8",
  });
  assert.equal(hijo.status, 0, hijo.stderr);
  const linea = hijo.stdout.split("\n").find((l) => l.startsWith("@@"));
  const fuera = JSON.parse(linea.slice(2));
  // la zona cambió de verdad (si no, la prueba no probaría nada)
  assert.equal(fuera.zona, "America/New_York");
  assert.equal(fuera.offsetEneroMin, 300);
  // y el resultado es el mismo que en este proceso
  return escenarioTZ().then((aqui) => {
    assert.deepEqual(fuera.r, JSON.parse(JSON.stringify(aqui)));
    assert.equal(aqui.helpers[0], Date.UTC(2026, 2, 29, 1, 30));
    assert.equal(fuera.r.helpers[3], Date.UTC(2026, 6, 1, 10, 0));
    assert.deepEqual(fuera.r.helpers[4], { anio: 2027, mes: 1, dia: 1, hora: 0, min: 30, seg: 0 });
    // salida 00:30 del 1-ene-2027 en Madrid = 31-dic en UTC: los años pedidos son 2017-2026, no 2016-2025
    assert.match(fuera.r.urlsArchivo[0], /start_date=2016-12-31&end_date=2017-01-03/);
  });
});

// --------------------------------------------------------------------------- normales

const AHORA_NORMALES = Date.UTC(2026, 10, 27, 12);
const sinEsperar = () => ({ esperar: esperaFalsa() });

function fetchArchivo(f) {
  return fetchDe((url) => archivoSintetico(url, f));
}

test("normales: 10 peticiones, años anteriores, día anterior a d0 hasta d0+2, mismas ubicaciones", async () => {
  const f = fetchArchivo(() => ({ T: 7, v: 3, d: 200, p: 0.2 }));
  const salida = fechaMadrid(2027, 6, 15, 9);
  const m = await obtenerMeteo(tramosPublicos(), salida, { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  assert.equal(m.peticiones, 10);
  assert.equal(f.urls.length, 10);
  const q = f.urls.map((u) => new globalThis.URL(u).searchParams);
  assert.deepEqual(q.map((x) => x.get("start_date")), Array.from({ length: 10 }, (_, i) => `${2017 + i}-06-14`));
  assert.deepEqual(q.map((x) => x.get("end_date")), Array.from({ length: 10 }, (_, i) => `${2017 + i}-06-17`));
  assert.ok(q.every((x) => x.get("latitude") === "43.26,42.99,42.69,42.34" && x.get("timezone") === "Europe/Madrid"));
  assert.ok(q.every((x) => x.get("hourly") === "temperature_2m,wind_speed_10m,wind_direction_10m,precipitation"));
  const v = m.en(10, salida + 2 * HORA);
  assert.equal(v.T, 7);
  assert.ok(Math.abs(v.v - 3) < 1e-9 && Math.abs(v.d - 200) < 1e-9 && Math.abs(v.p - 0.2) < 1e-12);
});

test("normales: el 29 de febrero usa el 28 en los años no bisiestos", async () => {
  const f = fetchArchivo(() => ({ T: 1, v: 0, d: 0, p: 0 }));
  await obtenerMeteo(tramosPublicos(), fechaMadrid(2028, 2, 29, 9), { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const ini = (a) => new globalThis.URL(f.urls[a - 2018]).searchParams.get("start_date");
  const fin = (a) => new globalThis.URL(f.urls[a - 2018]).searchParams.get("end_date");
  assert.equal(ini(2018), "2018-02-27"); // d0 = 28-feb
  assert.equal(fin(2018), "2018-03-02");
  assert.equal(ini(2020), "2020-02-28"); // año bisiesto: d0 = 29-feb
  assert.equal(fin(2020), "2020-03-02");
  assert.equal(ini(2027), "2027-02-27");
});

test("normales: la salida a las 00:30 del 1-ene es del año de Madrid (no el de UTC)", async () => {
  const f = fetchArchivo(() => ({ T: 1, v: 0, d: 0, p: 0 }));
  await obtenerMeteo(tramosPublicos(), instanteMadrid("2027-01-01T00:30"), { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const q = new globalThis.URL(f.urls[0]).searchParams;
  assert.equal(q.get("start_date"), "2016-12-31"); // 2017-01-01 menos un día
  assert.equal(q.get("end_date"), "2017-01-03");
  assert.equal(new globalThis.URL(f.urls[9]).searchParams.get("start_date"), "2025-12-31");
});

test("normales: media vectorial del viento (direcciones opuestas se anulan)", async () => {
  const f = fetchArchivo((anio) => ({ T: 10, v: 10, d: anio % 2 ? 90 : 270, p: 0 }));
  const m = await obtenerMeteo(tramosPublicos(), fechaMadrid(2027, 6, 15, 9), { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const r = m.en(10, fechaMadrid(2027, 6, 15, 10));
  assert.ok(r.v < 1e-9, `v = ${r.v}`);
  assert.equal(r.d, 0);
});

test("normales: viento de la misma dirección conserva velocidad y dirección; mayoría vence", async () => {
  const mismo = fetchArchivo(() => ({ T: 10, v: 12, d: 270, p: 0 }));
  const m1 = await obtenerMeteo(tramosPublicos(), fechaMadrid(2027, 6, 15, 9), { fetch: mismo, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const r1 = m1.en(0, fechaMadrid(2027, 6, 15, 12));
  assert.ok(Math.abs(r1.v - 12) < 1e-9 && Math.abs(r1.d - 270) < 1e-9);

  // 7 años de norte (0°, 10 km/h) y 3 de sur (180°): quedan 4 km/h del norte
  const mezcla = fetchArchivo((anio) => ({ T: 10, v: 10, d: anio <= 2023 ? 0 : 180, p: 0 }));
  const m2 = await obtenerMeteo(tramosPublicos(), fechaMadrid(2027, 6, 15, 9), { fetch: mezcla, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const r2 = m2.en(0, fechaMadrid(2027, 6, 15, 12));
  assert.ok(Math.abs(r2.v - 4) < 1e-9, `v = ${r2.v}`);
  assert.ok(r2.d < 1e-6 || r2.d > 360 - 1e-6, `d = ${r2.d}`);
});

test("normales: temperatura y lluvia son medias aritméticas de los 10 años", async () => {
  const f = fetchArchivo((anio) => ({ T: anio - 2000, v: 0, d: 0, p: (anio - 2016) / 10 }));
  const m = await obtenerMeteo(tramosPublicos(), fechaMadrid(2027, 6, 15, 9), { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const r = m.en(0, fechaMadrid(2027, 6, 15, 9));
  assert.ok(Math.abs(r.T - (17 + 26) / 2) < 1e-12); // 2017..2026
  assert.ok(Math.abs(r.p - 0.55) < 1e-12);
});

test("normales: los tres días (d0, d0+1, d0+2) son distintos; un viaje más largo se recorta CON aviso", async () => {
  const f = fetchArchivo((anio, u, ms) => ({ T: Number(String(new Date(ms + HORA).toISOString()).slice(8, 10)), v: 0, d: 0, p: 0 }));
  const salida = fechaMadrid(2027, 6, 15, 9);
  const m = await obtenerMeteo(tramosPublicos(), salida, { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  assert.equal(m.en(0, salida).T, 15); // día del mes en cada año: 15, 16, 17
  assert.equal(m.en(0, salida + DIA).T, 16);
  assert.equal(m.en(0, salida + 2 * DIA).T, 17);
  assert.equal(m.avisos.length, 1); // solo el de «más de 15 días»
  assert.equal(m.en(0, salida + 3 * DIA).T, 17); // fuera de los tres días: el último
  assert.equal(m.avisos.length, 2);
  assert.match(m.avisos[1], /fuera/);
  m.en(0, salida + 4 * DIA);
  assert.equal(m.avisos.length, 2); // una sola vez
});

test("normales en el cambio de hora de marzo: la hora que falta tiene una muestra menos, no un hueco", async () => {
  // salida 30-mar-2026; en 2025 el 30-mar es el cambio de hora (no existe la 02:00 de pared)
  const real = leer("meteo_archivo_cambio_primavera_2025-03-30.json");
  const f = fetchDe((url) => (new globalThis.URL(url).searchParams.get("start_date") === "2025-03-29"
    ? real.respuesta
    : archivoSintetico(url, (anio) => ({ T: anio, v: 0, d: 0, p: 0 }))));
  const salida = fechaMadrid(2026, 3, 30, 9);
  const m = await obtenerMeteo(tramosUnaUbicacion(), salida, { fetch: f, ahoraMs: Date.UTC(2026, 0, 10), ...sinEsperar() });
  assert.equal(f.urls.length, 10);
  assert.equal(f.urls[9], real.url);
  const hr = real.respuesta.hourly;
  // hora 02:00 del 30-mar: existe en 2016-2024 y no en 2025 → media de 2016..2024 = 2020 (no 2020,5 ni un hueco)
  assert.equal(m.en(0, fechaMadrid(2026, 3, 30, 2)).T, 2020);
  // 31-mar (k=1): la 02:00 falta en 2019 y 2024 (sus cambios son el 31-mar) → media de las otras ocho muestras;
  // la de 2025 es real (31-mar-2025 00:00 UTC = 02:00 CEST)
  const t31 = hr.temperature_2m[hr.time.indexOf(Date.UTC(2025, 2, 31, 0) / 1000)];
  const e31 = (2016 + 2017 + 2018 + 2020 + 2021 + 2022 + 2023 + t31) / 8;
  assert.ok(Math.abs(m.en(0, fechaMadrid(2026, 3, 31, 2)).T - e31) < 1e-9);
  // una hora cualquiera tiene las 10 muestras
  const h3 = m.en(0, fechaMadrid(2026, 3, 30, 3)).T;
  const t3real = hr.temperature_2m[hr.time.indexOf(Date.UTC(2025, 2, 30, 1) / 1000)]; // 03:00 CEST = 01:00 UTC
  assert.ok(Math.abs(h3 - (2016 + 2017 + 2018 + 2019 + 2020 + 2021 + 2022 + 2023 + 2024 + t3real) / 10) < 1e-9, `h3 = ${h3}`);
  assert.deepEqual(m.avisos.length, 1); // ninguna hora «fuera de serie»
});

test("normales en el cambio de hora de octubre: la hora repetida suma dos muestras en su clave", async () => {
  // salida 26-oct-2026; en 2025 el 26-oct es el cambio de hora (la 02:00 de pared sale dos veces)
  const real = leer("meteo_archivo_cambio_otono_2025-10-26.json");
  const f = fetchDe((url) => (new globalThis.URL(url).searchParams.get("start_date") === "2025-10-25"
    ? real.respuesta
    : archivoSintetico(url, (anio) => ({ T: anio, v: 0, d: 0, p: 0 }))));
  const salida = fechaMadrid(2026, 10, 26, 9);
  const m = await obtenerMeteo(tramosUnaUbicacion(), salida, { fetch: f, ahoraMs: Date.UTC(2026, 0, 10), ...sinEsperar() });
  assert.equal(f.urls[9], real.url);
  const h = real.respuesta.hourly;
  const ta = h.temperature_2m[h.time.indexOf(Date.UTC(2025, 9, 26, 0) / 1000)]; // 02:00 CEST
  const tb = h.temperature_2m[h.time.indexOf(Date.UTC(2025, 9, 26, 1) / 1000)]; // 02:00 CET
  const esperado = (2016 + 2017 + 2018 + 2019 + 2020 + 2021 + 2022 + 2023 + 2024 + ta + tb) / 11;
  const r = m.en(0, fechaMadrid(2026, 10, 26, 2));
  assert.ok(Math.abs(r.T - esperado) < 1e-9, `${r.T} vs ${esperado}`);
  assert.equal(m.avisos.length, 1);
});

// --------------------------------------------------------------------------- avisos desde en()

test("hora fuera de la serie: usa la más cercana y avisa una sola vez", async () => {
  const t0 = Date.UTC(2026, 10, 27, 0) / 1000;
  const f = fetchDe(() => previsionSintetica(4, t0, 24, (i) => ({ T: i, v: 0, d: 0, p: 0 })));
  const m = await obtenerMeteo(tramosPublicos(), t0 * 1000, { fetch: f, ahoraMs: t0 * 1000, ...sinEsperar() });
  assert.equal(m.en(0, t0 * 1000 + 10 * HORA).T, 10);
  assert.deepEqual(m.avisos, []);
  assert.equal(m.en(0, t0 * 1000 + 40 * HORA).T, 23); // después del final
  assert.equal(m.avisos.length, 1);
  assert.match(m.avisos[0], /fuera de la previsión/);
  assert.equal(m.en(30, t0 * 1000 - 5 * HORA).T, 0); // antes del inicio (otro punto), mismo aviso
  assert.equal(m.en(30, t0 * 1000 + 90 * HORA).T, 23);
  assert.equal(m.avisos.length, 1);
});

test("valores null como el prototipo (10 °C y 0) y un aviso, solo si se usan", async () => {
  const t0 = Date.UTC(2026, 10, 27, 0) / 1000;
  const f = fetchDe(() => previsionSintetica(4, t0, 24, (i) => (i === 5
    ? { T: null, v: null, d: null, p: null }
    : { T: 3, v: 4, d: 5, p: 6 })));
  const m = await obtenerMeteo(tramosPublicos(), t0 * 1000, { fetch: f, ahoraMs: t0 * 1000, ...sinEsperar() });
  assert.deepEqual(m.en(0, t0 * 1000 + 4 * HORA), { T: 3, v: 4, d: 5, p: 6 });
  assert.deepEqual(m.avisos, []); // la hora con huecos todavía no se ha usado
  assert.deepEqual(m.en(0, t0 * 1000 + 5 * HORA), { T: 10, v: 0, d: 0, p: 0 });
  assert.equal(m.avisos.length, 1);
  assert.match(m.avisos[0], /vacíos/);
  m.en(0, t0 * 1000 + 5 * HORA);
  assert.equal(m.avisos.length, 1);
});

test("normales: valores null cuentan como 10 °C y 0, con aviso", async () => {
  const f = fetchArchivo((anio) => (anio === 2020 ? { T: null, v: null, d: null, p: null } : { T: 20, v: 0, d: 0, p: 0 }));
  const m = await obtenerMeteo(tramosPublicos(), fechaMadrid(2027, 6, 15, 9), { fetch: f, ahoraMs: AHORA_NORMALES, ...sinEsperar() });
  const r = m.en(0, fechaMadrid(2027, 6, 15, 9));
  assert.ok(Math.abs(r.T - (9 * 20 + 10) / 10) < 1e-12);
  assert.ok(m.avisos.some((a) => /vacíos/.test(a)));
});

// --------------------------------------------------------------------------- red: reintentos y errores

const respOk = () => previsionSintetica(4, Date.UTC(2026, 10, 27) / 1000, 24, () => ({ T: 1, v: 1, d: 1, p: 1 }));
const llamar = (f, esperar) => obtenerMeteo(tramosPublicos(), AHORA, { fetch: f, ahoraMs: AHORA, esperar });

test("reintento ante 429: espera creciente y acaba bien", async () => {
  const esperar = esperaFalsa();
  const f = fetchDe((url, n) => (n <= 2 ? json({ error: true, reason: "Minutely API request limit exceeded. Please try again in one minute." }, 429) : respOk()));
  const m = await llamar(f, esperar);
  assert.equal(m.fuente, "prevision");
  assert.equal(f.urls.length, 3);
  assert.equal(m.peticiones, 3);
  assert.deepEqual(esperar.esperas, [1000, 2000]);
});

test("reintento ante 5xx y ante un fallo de red", async () => {
  const esperar = esperaFalsa();
  const f = fetchDe((url, n) => {
    if (n === 1) return json({}, 503);
    if (n === 2) throw new TypeError("fetch failed");
    return respOk();
  });
  const m = await llamar(f, esperar);
  assert.equal(m.peticiones, 3);
  assert.deepEqual(esperar.esperas, [1000, 2000]);
});

test("Retry-After manda si es mayor que la espera propia", async () => {
  const esperar = esperaFalsa();
  const f = fetchDe((url, n) => (n === 1 ? json({}, 429, { "Retry-After": "5" }) : respOk()));
  await llamar(f, esperar);
  assert.deepEqual(esperar.esperas, [5000]);
});

test("429 persistente: Error en castellano tras agotar los reintentos", async () => {
  const esperar = esperaFalsa();
  const f = fetchDe(() => json({ error: true, reason: "Minutely API request limit exceeded." }, 429));
  await assert.rejects(llamar(f, esperar), (e) => {
    assert.equal(e.servicio, "meteo");
    assert.equal(e.mensaje, e.message);
    assert.match(e.mensaje, /saturado/);
    return true;
  });
  assert.equal(f.urls.length, 6);
  assert.deepEqual(esperar.esperas, [1000, 2000, 4000, 8000, 16000]);
});

test("límite diario/horario (429) y 400: fallan al instante, sin reintentos", async () => {
  const e1 = esperaFalsa();
  const f1 = fetchDe(() => json({ error: true, reason: "Daily API request limit exceeded." }, 429));
  await assert.rejects(llamar(f1, e1), (e) => { assert.equal(e.servicio, "meteo"); assert.match(e.mensaje, /límite/); return true; });
  assert.equal(f1.urls.length, 1);

  const e2 = esperaFalsa();
  const f2 = fetchDe(() => json({ error: true, reason: "Latitude must be in range of -90 to 90°." }, 400));
  await assert.rejects(llamar(f2, e2), (e) => {
    assert.equal(e.servicio, "meteo");
    assert.match(e.mensaje, /rechazado la petición \(Latitude must be/);
    return true;
  });
  assert.equal(f2.urls.length, 1);
  assert.deepEqual(e2.esperas, []);
});

test("fallo de red persistente: Error en castellano", async () => {
  const f = fetchDe(() => { throw new TypeError("fetch failed"); });
  await assert.rejects(llamar(f, esperaFalsa()), (e) => { assert.equal(e.servicio, "meteo"); assert.match(e.mensaje, /No se pudo contactar/); return true; });
});

test("respuesta con otro número de ubicaciones o sin horas: Error", async () => {
  await assert.rejects(llamar(fetchDe(() => previsionSintetica(3, 1_800_000_000, 24, () => ({ T: 1, v: 1, d: 1, p: 1 }))), esperaFalsa()), (e) => e.servicio === "meteo");
  await assert.rejects(llamar(fetchDe(() => ({ hourly: {} })), esperaFalsa()), (e) => e.servicio === "meteo");
  // con horas en texto (formato ISO en vez de unixtime) tampoco se acepta en silencio
  const iso = previsionSintetica(4, 1_800_000_000, 2, () => ({ T: 1, v: 1, d: 1, p: 1 }));
  iso.forEach((r) => { r.hourly.time = ["2026-11-27T00:00", "2026-11-27T01:00"]; });
  await assert.rejects(llamar(fetchDe(() => iso), esperaFalsa()), (e) => e.servicio === "meteo");
});

test("un solo punto: Open-Meteo devuelve un objeto, no una lista", async () => {
  const f = fetchDe(() => previsionSintetica(1, Date.UTC(2026, 10, 27) / 1000, 24, () => ({ T: 9, v: 1, d: 1, p: 1 })));
  assert.ok(!Array.isArray(f && (await f("x").then((r) => r.json()))));
  const m = await obtenerMeteo(tramosUnaUbicacion(), AHORA, { fetch: f, ahoraMs: AHORA, esperar: esperaFalsa() });
  assert.equal(m.en(0, Date.UTC(2026, 10, 27, 12)).T, 9);
});

// --------------------------------------------------------------------------- manual

test("meteoManual: valores fijos, fuente «manual», sin avisos", () => {
  const m = meteoManual({ T: 3, v: 20, d: 270, p: 0.5 });
  assert.equal(m.fuente, "manual");
  assert.equal(m.orientativo, false);
  assert.deepEqual(m.avisos, []);
  assert.deepEqual(m.en(0, 0), { T: 3, v: 20, d: 270, p: 0.5 });
  assert.deepEqual(m.en(123.4, Date.now()), { T: 3, v: 20, d: 270, p: 0.5 });
  assert.deepEqual(meteoManual({ T: 15 }).en(0, 0), { T: 15, v: 0, d: 0, p: 0 });
  assert.throws(() => meteoManual({ v: 3 }), (e) => e.servicio === "meteo" && /temperatura|«T»/.test(e.mensaje));
});
