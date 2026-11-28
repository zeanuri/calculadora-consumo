// Graba respuestas reales de Valhalla y Open-Meteo para dos trayectos entre puntos públicos (más uno corto urbano)
// y las deja en tests/grabadas/ruta_*.json; las pruebas de ruta.js las reproducen sin red.
//
//   node tests/grabar_ruta.mjs altura    (por defecto) añade a cada fixture la altura de Valhalla /height de todos
//                                        sus nodos de 250 m. /route y /trace_attributes se sirven del propio fixture
//                                        (para que los nodos sean los mismos); solo /height va por la red real.
//   node tests/grabar_ruta.mjs reserva   graba todo de nuevo con la red real, forzando que /height falle para que el
//                                        módulo use la reserva de Open-Meteo (cada 500 m + caché por celda) y deja
//                                        también `altitud250` (referencia: altitud de Open-Meteo en cada nodo de 250 m).
//                                        Gasta cupo de Open-Meteo (~3.000 puntos) y borra `alturaValhalla`: después,
//                                        volver a correr `altura`.
//
// De la respuesta de /route solo se guarda lo que usa el módulo (resumen y forma); se descartan las maniobras.
// Bilbao→Burgos y la vuelta Burgos→Bilbao se graban seguidas en el mismo proceso: la vuelta parte de la caché de
// altitud que dejó la ida, así que su fichero solo contiene las altitudes de Open-Meteo que de verdad hubo que pedir.

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  obtenerTrayecto, vaciarCacheMemoria, distanciasAcumuladas, remuestrear, peticionNodo, LOTE_ALTITUD,
} from "../js/ruta.js";

const aqui = dirname(fileURLToPath(import.meta.url));

const rutaFixture = (id) => join(aqui, "grabadas", `ruta_${id}.json`);

const TRAYECTOS = [
  { id: "bilbao_burgos", origen: { lat: 43.263, lon: -2.935 }, destino: { lat: 42.340, lon: -3.704 },
    nota: "Plaza Moyúa (Bilbao) → catedral de Burgos", referencia250: true },
  { id: "burgos_bilbao", origen: { lat: 42.340, lon: -3.704 }, destino: { lat: 43.263, lon: -2.935 },
    nota: "Catedral de Burgos → Plaza Moyúa (Bilbao): la vuelta, grabada justo después de la ida con su caché de altitud",
    seguida: true, referencia250: true },
  { id: "bilbao_guggenheim", origen: { lat: 43.263, lon: -2.935 }, destino: { lat: 43.2687, lon: -2.934 },
    nota: "Plaza Moyúa → Museo Guggenheim (Bilbao), trayecto corto urbano" },
];

// Altitud de todos los nodos de 250 m de la ruta (con las mismas reglas de decimales), en lotes y respetando el 429.
async function altitudCada250(res, origen, destino) {
  const pts = res.puntos;
  const nodos = remuestrear(pts, distanciasAcumuladas(pts));
  const total = nodos.at(-1).d;
  const textos = [...new Set(nodos.map((nd) => peticionNodo(nd, total, origen, destino).texto))];
  const out = {};
  for (let k = 0; k < textos.length; k += LOTE_ALTITUD) {
    const lote = textos.slice(k, k + LOTE_ALTITUD);
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lote.map((c) => c.split(",")[0]).join(",")}`
      + `&longitude=${lote.map((c) => c.split(",")[1]).join(",")}`;
    for (let intento = 0; ; intento++) {
      const r = await fetch(url);
      if (r.ok) {
        (await r.json()).elevation.forEach((z, i) => { out[lote[i]] = z; });
        break;
      }
      if (r.status !== 429 || intento > 4) throw new Error(`altitud de referencia: HTTP ${r.status}`);
      const espera = Math.max(5, Number(r.headers.get("retry-after")) || 60);
      console.log(`  referencia 250 m: 429, espero ${espera} s`);
      await new Promise((ok) => setTimeout(ok, espera * 1000));
    }
    await new Promise((ok) => setTimeout(ok, 300));
  }
  return out;
}

async function grabarReserva({ id, origen, destino, nota, seguida, referencia250 }) {
  const grabado = { route: null, trace: null, altitud: {}, peticiones: [] };
  const envoltorio = async (url, init = {}) => {
    // /height forzado a fallar (400, sin reintentos) para que el módulo use la reserva de Open-Meteo
    if (url.includes("/height")) return new Response(JSON.stringify({ error_code: 312, error: "forzado" }), { status: 400 });
    const res = await fetch(url, init);
    const texto = await res.text();
    grabado.peticiones.push({ metodo: init.method ?? "GET", url: url.split("?")[0], status: res.status });
    if (res.ok) {
      const j = JSON.parse(texto);
      if (url.includes("/route")) {
        const t = j.trip;
        grabado.route = {
          trip: { locations: t.locations, summary: t.summary, status: t.status,
            legs: t.legs.map((l) => ({ summary: l.summary, shape: l.shape })) },
        };
      } else if (url.includes("/trace_attributes")) {
        delete j.alternate_paths;
        grabado.trace = j;
      } else if (url.includes("elevation")) {
        const q = new globalThis.URL(url).searchParams;
        const la = q.get("latitude").split(","), lo = q.get("longitude").split(",");
        la.forEach((a, i) => { grabado.altitud[`${a},${lo[i]}`] = j.elevation[i]; });
      }
    }
    return new Response(texto, { status: res.status, headers: res.headers });
  };
  if (!seguida) vaciarCacheMemoria();
  const t0 = Date.now();
  const res = await obtenerTrayecto(origen, destino, { fetch: envoltorio, cache: null });
  const segundos = (Date.now() - t0) / 1000;
  const previo = existsSync(rutaFixture(id)) ? JSON.parse(readFileSync(rutaFixture(id), "utf8")) : {};
  delete previo.alturaValhalla; delete previo.puntosAltura; delete previo.peticionesAltura; delete previo.resultadoAltura;
  const salida = {
    ...previo,
    _nota: `${nota}. Respuestas reales grabadas el ${new Date().toISOString().slice(0, 10)} (Valhalla público y Open-Meteo Elevation); `
      + "/route recortada a resumen y forma. Las genera tests/grabar_ruta.mjs.",
    id, origen, destino,
    resultadoAlGrabar: { km: res.km, tramos: res.tramos.length, sinLimiteKm: res.sinLimiteKm, avisos: res.avisos },
    peticiones: grabado.peticiones,
    puntosAltitud: Object.keys(grabado.altitud).length,
    valhalla: { route: grabado.route, trace: grabado.trace },
    altitud: grabado.altitud,
  };
  mkdirSync(join(aqui, "grabadas"), { recursive: true });
  const fichero = rutaFixture(id);
  writeFileSync(fichero, JSON.stringify(salida));
  const nAlt = grabado.peticiones.filter((p) => p.url.includes("elevation")).length;
  console.log(`${id}: ${res.km.toFixed(2)} km, ${res.tramos.length} tramos, sin límite ${res.sinLimiteKm.toFixed(1)} km, `
    + `${grabado.peticiones.length} peticiones (${nAlt} de altitud, ${salida.puntosAltitud} puntos), `
    + `${segundos.toFixed(1)} s -> ${fichero}`);
  return referencia250 ? { fichero, salida, res, origen, destino } : null;
}

// Altura de Valhalla /height: /route y /trace_attributes salen del fixture; /height va por la red real.
async function grabarAltura({ id, origen, destino }) {
  const fix = JSON.parse(readFileSync(rutaFixture(id), "utf8"));
  const alturas = {}, peticiones = [];
  const envoltorio = async (url, init = {}) => {
    if (url.includes("/route")) return new Response(JSON.stringify(fix.valhalla.route));
    if (url.includes("/trace_attributes")) return new Response(JSON.stringify(fix.valhalla.trace));
    const t = Date.now();
    const res = await fetch(url, init);
    const texto = await res.text();
    peticiones.push({ metodo: init.method, url: url.split("?")[0], status: res.status, ms: Date.now() - t });
    if (res.ok && url.includes("/height")) {
      const forma = JSON.parse(init.body).shape, h = JSON.parse(texto).height;
      forma.forEach((p, i) => { alturas[`${p.lat},${p.lon}`] = h[i]; });
    }
    return new Response(texto, { status: res.status, headers: res.headers });
  };
  vaciarCacheMemoria();
  const res = await obtenerTrayecto(origen, destino, { fetch: envoltorio, cache: null });
  fix.alturaValhalla = alturas;
  fix.puntosAltura = Object.keys(alturas).length;
  fix.peticionesAltura = peticiones;
  fix.resultadoAltura = { km: res.km, tramos: res.tramos.length, avisos: res.avisos,
    grabado: new Date().toISOString().slice(0, 10) };
  writeFileSync(rutaFixture(id), JSON.stringify(fix));
  console.log(`${id}: ${res.tramos.length} tramos, ${peticiones.length} petición(es) a /height con ${fix.puntosAltura} puntos `
    + `(${peticiones.map((p) => `${p.status} en ${p.ms} ms`).join(", ")}), avisos: ${JSON.stringify(res.avisos)}`);
}

const modo = process.argv[2] ?? "altura";
if (modo === "altura") {
  for (const t of TRAYECTOS) await grabarAltura(t);
} else if (modo === "reserva") {
  const pendientes = [];
  for (const t of TRAYECTOS) {
    const p = await grabarReserva(t);
    if (p) pendientes.push(p);
  }
  // la referencia de 250 m va al final, para no gastar el límite por minuto de Open-Meteo antes de medir la vuelta
  for (const { fichero, salida, res, origen, destino } of pendientes) {
    salida.altitud250 = await altitudCada250(res, origen, destino);
    writeFileSync(fichero, JSON.stringify(salida));
    console.log(`${salida.id}: referencia de 250 m grabada (${Object.keys(salida.altitud250).length} puntos)`);
  }
} else {
  console.error("uso: node tests/grabar_ruta.mjs [altura|reserva]");
  process.exit(2);
}
