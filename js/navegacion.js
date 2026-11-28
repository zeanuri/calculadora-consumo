// Abrir el recorrido, con sus paradas de carga, en Google Maps (usuario, 28-nov). Funciones puras, sin DOM ni red: la página (app.js) pinta un botón por tramo
// y construye el enlace SOLO al pulsarlo (nada se precarga ni se envía antes). Ver docs/CONTRATO.md § Abrir en Google Maps.
//
//  · https://www.google.com/maps/dir/?api=1&origin=LAT,LON&destination=LAT,LON&waypoints=LAT,LON%7CLAT,LON&travelmode=driving
//    (hasta 3 paradas en el navegador del móvil y 9 en el resto: https://developers.google.com/maps/documentation/urls/get-started); con más de 3 se parte en tramos.
import { distanciasAcumuladas } from "./ruta.js";

/** Paradas intermedias que admite un enlace de Google Maps en el móvil. */
export const MAX_PARADAS_GOOGLE = 3;
/** Largo máximo del nombre corto de un punto en el texto de un botón. */
export const NOMBRE_CORTO_MAX = 28;
export const TEXTO_GOOGLE = "Abrir en Google Maps";
export const FRASE_PRIVACIDAD_NAVEGACION = "Si pulsas «Abrir en Google Maps», el recorrido (origen, paradas y destino) se envía a Google.";

const c5 = (x) => Number(x).toFixed(5);
const coord = (p) => `${c5(p.lat)},${c5(p.lon)}`;

/** Nombre corto para un botón: una línea; si trae una coma («Puerto Real, TotalEnergies - Hotel…»), solo lo de antes de ella; y, si pasa de NOMBRE_CORTO_MAX caracteres, recortado con «…». */
export function nombreCorto(nombre, max = NOMBRE_CORTO_MAX) {
  const t = String(nombre ?? "").replace(/\s+/g, " ").trim();
  const antes = t.split(",")[0].trim();
  const base = antes.length >= 3 ? antes : t;
  return base.length <= max ? base : `${base.slice(0, max - 1).trimEnd()}…`;
}

/** El km de un punto sobre la ruta (el del vértice de la ruta más cercano), con `cum` = distancias acumuladas en metros de los vértices `pts` ([lat, lon]). */
function kmEnRuta(pts, cum, p) {
  let mejor = 0, dm = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - p.lat) ** 2 + ((pts[i][1] - p.lon) * Math.cos(p.lat * Math.PI / 180)) ** 2;
    if (d < dm) { dm = d; mejor = i; }
  }
  return cum[mejor] / 1000;
}

/**
 * Los puntos intermedios del recorrido de un trayecto, EN EL ORDEN REAL: las paradas de carga del plan (con su km sobre la ruta; la carga en el destino de la ida, antes de salir
 * en la vuelta, va la primera) intercaladas con los puntos «Pasando por» del usuario (su km es el del vértice de la ruta más cercano). Las coordenadas son las del cargador
 * (ni la lista ni el censo traen la posición de cada poste). → [{ tipo: "carga" | "por", numero (1.., por tipo), nombre, lat, lon, km }]
 * `trayecto`: { puntos: [[lat, lon]...], por: [{ lat, lon, nombre }] } de calcularViaje; `plan`: { paradas: [{ cargador, km, enDestino }] } de planificarViaje.
 */
export function puntosDelRecorrido(trayecto, plan) {
  const pts = trayecto?.puntos ?? [];
  const cum = pts.length ? distanciasAcumuladas(pts) : [];
  const cargas = (plan?.paradas ?? []).map((p, i) => ({ tipo: "carga", orden: i, nombre: p.cargador.nombre, lat: p.cargador.lat, lon: p.cargador.lon, km: p.enDestino ? 0 : Number(p.km) || 0 }));
  const pasos = (trayecto?.por ?? []).map((q, i) => ({ tipo: "por", orden: i, nombre: q.nombre, lat: q.lat, lon: q.lon, km: pts.length ? kmEnRuta(pts, cum, q) : 0 }));
  const todos = [...cargas, ...pasos].filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  // por km; con el mismo km, la carga del destino antes y, si no, el orden en que vienen (las cargas, luego los «Pasando por»)
  const rango = (p) => (p.tipo === "carga" ? 0 : 1);
  todos.sort((a, b) => a.km - b.km || rango(a) - rango(b) || a.orden - b.orden);
  const cuenta = { carga: 0, por: 0 };
  return todos.map(({ orden, ...p }) => ({ ...p, numero: ++cuenta[p.tipo] }));
}

const nombreFin = (p) => (p.tipo === "destino" ? "el destino" : nombreCorto(p.nombre) || (p.tipo === "carga" ? `el cargador ${p.numero}` : `el punto ${p.numero}`));

/**
 * Los tramos de Google Maps: [{ texto, origen, waypoints, destino }] (solo datos: la URL se construye al pulsar, con `urlGoogleMaps`). Con hasta MAX_PARADAS_GOOGLE paradas intermedias,
 * un solo tramo «Abrir en Google Maps» de origen a destino; con más, tramos de hasta 3 paradas más su fin: «Google Maps: tramo 1 (hasta <punto>)», …, el último acaba en el destino.
 */
export function tramosGoogleMaps(origen, intermedios, destino) {
  const resto = [...intermedios, { tipo: "destino", nombre: destino.nombre, lat: destino.lat, lon: destino.lon }];
  const tramos = [];
  let desde = { lat: origen.lat, lon: origen.lon };
  while (resto.length) {
    const trozo = resto.splice(0, MAX_PARADAS_GOOGLE + 1);
    const fin = trozo.pop();
    tramos.push({ origen: desde, waypoints: trozo.map((p) => ({ lat: p.lat, lon: p.lon })), destino: { lat: fin.lat, lon: fin.lon }, fin });
    desde = { lat: fin.lat, lon: fin.lon };
  }
  return tramos.map(({ fin, ...t }, i) => ({ texto: tramos.length === 1 ? TEXTO_GOOGLE : `Google Maps: tramo ${i + 1} (hasta ${nombreFin(fin)})`, ...t }));
}

/** La URL de un tramo de Google Maps, con coordenadas de 5 decimales y las paradas separadas por «%7C» (la «|» codificada). */
export function urlGoogleMaps(tramo) {
  const w = tramo.waypoints?.length ? `&waypoints=${tramo.waypoints.map(coord).join("%7C")}` : "";
  return `https://www.google.com/maps/dir/?api=1&origin=${coord(tramo.origen)}&destination=${coord(tramo.destino)}${w}&travelmode=driving`;
}

/** Los tramos de Google Maps de un trayecto de `calcularViaje` con su plan (`planificarViaje`). */
export function navegacionDelTrayecto(trayecto, plan) {
  return tramosGoogleMaps(trayecto.de, puntosDelRecorrido(trayecto, plan), trayecto.a);
}
