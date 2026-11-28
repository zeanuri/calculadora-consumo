// Guardado y restauración del último formulario (localStorage): funciones puras, sin DOM, para poder probarlas.
// La página (app.js) las usa con sus campos. Formato `v: 1`; `por` (puntos intermedios) es opcional, así que lo guardado
// antes de existir «Pasando por» se sigue leyendo.
import { MAX_POR } from "./ruta.js";
import { MODOS } from "./motor.js";
import { PAGOS, POTENCIAS_MIN } from "./contrato.js";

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
  // Cómo pagas (parte 2): opcional; un valor que no es ninguna forma de pago se descarta (queda la de por defecto)
  if (campos.includes("pago") && !PAGOS.includes(valores.pago)) delete valores.pago;
  // Potencia mínima del cargador: solo uno de los escalones; otro valor se descarta (quedan los 50 kW de por defecto)
  if (campos.includes("potencia-min") && !POTENCIAS_MIN.map(String).includes(valores["potencia-min"])) delete valores["potencia-min"];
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

// ---------------------------------------------------------------------------------------------- favoritos

/**
 * Dónde va un favorito usado como «Pasando por»: el índice del primer campo libre de `lugares` (la lista de lugares de los campos
 * «Pasando por» que ya hay, con null o undefined en los vacíos), `lugares.length` si todavía cabe otro campo (hay menos de `max`)
 * o -1 si no hay hueco (ya están los `max` y todos llenos).
 */
export function indiceHuecoPor(lugares, max = MAX_POR) {
  const libre = lugares.findIndex((l) => !lugarValido(l));
  if (libre >= 0) return libre;
  return lugares.length < max ? lugares.length : -1;
}

/** El lugar que recibe un selector al usar un favorito (sin el id ni lo demás del favorito). */
export const lugarDeFavorito = (f) => ({ nombre: f.nombre, detalle: f.detalle ?? "", lat: f.lat, lon: f.lon });

/** Nombre con el que se guarda un favorito: el que teclea el usuario (sin espacios sobrantes) o, si lo deja vacío, el del sitio. */
export function nombreDeFavorito(texto, lugar) {
  return String(texto ?? "").trim() || lugar.nombre;
}
