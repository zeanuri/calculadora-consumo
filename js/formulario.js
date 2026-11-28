// Guardado y restauración del último formulario (localStorage): funciones puras, sin DOM, para poder probarlas.
// La página (app.js) las usa con sus campos. Formato `v: 1`; `por` (puntos intermedios) es opcional, así que lo guardado
// antes de existir «Pasando por» se sigue leyendo.
import { MAX_POR } from "./ruta.js";
import { MODOS } from "./motor.js";

const lugarValido = (l) => Boolean(l) && typeof l.nombre === "string" && Number.isFinite(l.lat) && Number.isFinite(l.lon);
const lugarOnull = (l) => (lugarValido(l) ? l : null);

/**
 * Lo que se guarda. `por` es la lista de campos «Pasando por» tal como están en pantalla, en orden: un lugar o
 * null si el campo está vacío (así al volver aparecen los mismos campos).
 */
export function guardadoDeFormulario({ origen, destino, por = [], idaYVuelta, valores }) {
  // `valores.modo` es el modo de conducción; el crucero solo se guarda con «personalizado»
  if (valores && valores.modo !== "personalizado" && "crucero" in valores) {
    valores = { ...valores };
    delete valores.crucero;
  }
  return {
    v: 1,
    origen: origen ?? null,
    destino: destino ?? null,
    por: por.slice(0, MAX_POR).map((l) => l ?? null),
    idaYVuelta: Boolean(idaYVuelta),
    valores,
  };
}

/**
 * Lee lo guardado con desconfianza (puede venir roto o de una versión anterior).
 * Devuelve { origen, destino, por, idaYVuelta, valores } o null si no sirve. `campos`: los ids de `valores` que existen;
 * `minFecha` («AAAA-MM-DD»): una fecha anterior o mal formada no se restaura.
 */
export function leerGuardado(g, { campos, minFecha }) {
  if (!g || typeof g !== "object" || g.v !== 1) return null;
  const v = g.valores && typeof g.valores === "object" ? g.valores : {};
  const valores = {};
  for (const id of campos) {
    if (typeof v[id] !== "string") continue;
    if (id.endsWith("-fecha") && (v[id] < minFecha || !/^\d{4}-\d{2}-\d{2}$/.test(v[id]))) continue;
    valores[id] = v[id];
  }
  // Modo de conducción: uno desconocido se descarta; un formulario guardado antes de los modos (solo `crucero`) vuelve como «personalizado»
  if (campos.includes("modo")) {
    if (!MODOS.includes(valores.modo)) delete valores.modo;
    if (valores.modo === undefined && valores.crucero !== undefined) valores.modo = "personalizado";
    if (valores.modo !== "personalizado") delete valores.crucero;
  }
  return {
    origen: lugarOnull(g.origen),
    destino: lugarOnull(g.destino),
    por: Array.isArray(g.por) ? g.por.slice(0, MAX_POR).map(lugarOnull) : [],
    idaYVuelta: g.idaYVuelta !== false,
    valores,
  };
}

/**
 * Puntos intermedios para el cálculo, a partir de los campos de pantalla. Un campo sin elegir es un error del
 * formulario (no se ignora en silencio). Un punto marcado en el mapa sin nombre propio se llama «Punto intermedio N».
 * → { por: [{ lat, lon, nombre }], errores: [índice del campo vacío...] }
 */
export function puntosPorDelFormulario(campos) {
  const por = [];
  const errores = [];
  campos.forEach((l, i) => {
    if (!lugarValido(l)) { errores.push(i); return; }
    const delMapa = l.origen === "mapa" && !l.detalle;
    por.push({ lat: l.lat, lon: l.lon, nombre: delMapa ? `Punto intermedio ${i + 1}` : l.nombre });
  });
  return { por, errores };
}
