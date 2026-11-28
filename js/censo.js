// Censo oficial de puntos de recarga (DGT / MITECO) como cargadores de la parte 2. Puro: sin DOM, sin red y sin fs.
// Contrato en docs/CONTRATO.md § Carga (parte 2) → «Censo oficial». Lo genera `tools/censo.mjs` (datos/censo.json) y
// `datos/operadores.json` lo casa con nuestras marcas y le pone un precio APROXIMADO por forma de pago.
import { PAGOS } from "./contrato.js";

/** Prefijo de los ids del censo: no choca con los slugs de la lista revisada ni con `destino:<id>`. */
export const PREFIJO_ID_CENSO = "censo-";

const TARIFAS_TOYOTA = ["toyota_go", "toyota_active", "toyota_activeplus"];

/** Texto sin tildes ni signos, en minúsculas y con espacios simples: la forma en que se comparan los nombres de operador. */
export const normalizar = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Índice de `datos/operadores.json`: { porCodigo, porMarca, nombres, porDefecto }.
 * Cada operador: { marca, codigos: ["ES*REP"], nombres: ["repsol soluciones"], aceptaToyota, inferido?, preciosAprox }.
 * `preciosAprox` por forma de pago: un número = precio aproximado (€/kWh con IVA); null = esa forma no vale con ese operador;
 * clave ausente en una tarifa Toyota de un operador de la tarjeta = «sin precio conocido»: vale `porDefecto`.
 */
export function indexarOperadores(tabla) {
  const lista = Array.isArray(tabla?.operadores) ? tabla.operadores : null;
  if (!lista) throw new Error("operadores.json no es válido.");
  const porCodigo = new Map();
  const porMarca = new Map();
  const nombres = [];
  for (const o of lista) {
    porMarca.set(o.marca, o);
    for (const c of o.codigos ?? []) porCodigo.set(String(c).toUpperCase(), o);
    for (const n of o.nombres ?? []) nombres.push({ n: normalizar(n), o });
  }
  return { porCodigo, porMarca, nombres, porDefecto: tabla.porDefecto ?? {} };
}

/** Operador de nuestra tabla para una estación del censo: por código del operador (ES*XXX) y, si no hay código o no está, por nombre. null si no casa. */
export function casarOperador(codigo, nombre, indice) {
  const c = String(codigo ?? "").trim().toUpperCase();
  if (c && indice.porCodigo.has(c)) return indice.porCodigo.get(c);
  const n = normalizar(nombre);
  if (n) for (const x of indice.nombres) if (x.n && (n === x.n || n.startsWith(`${x.n} `))) return x.o;
  return null;
}

/** Precios aproximados de un operador (entrada de la tabla o null): las cinco formas de pago, null donde no vale. */
export function preciosDeOperador(operador, indice) {
  const out = Object.fromEntries(PAGOS.map((p) => [p, null]));
  if (!operador) return out;
  for (const p of PAGOS) {
    if (p === "directo") continue;
    const x = operador.preciosAprox?.[p];
    if (typeof x === "number") out[p] = x;
    else if (x === undefined && operador.aceptaToyota && TARIFAS_TOYOTA.includes(p) && typeof indice.porDefecto?.[p] === "number") out[p] = indice.porDefecto[p];
  }
  // Pago directo en el cargador (siempre aproximado): Tesla, el de su app; Zunder, el de su app; los demás, el de la tarjeta Toyota Go de ese operador
  // y, si no acepta la tarjeta (Carrefour, Galp…), el de por defecto. Un operador sin casar no tiene precio.
  out.directo = out.tesla_app ?? out.zunder_app ?? out.toyota_go ?? (typeof indice.porDefecto?.toyota_go === "number" ? indice.porDefecto.toyota_go : null);
  return out;
}

/**
 * Estaciones de `datos/censo.json` como cargadores de la parte 2: con el precio aproximado de su operador (por su marca) y `sinRevisar: true`.
 * Las de un operador que no está en la tabla salen sin ningún precio (no valen con ninguna forma de pago).
 */
export function cargadoresDeCenso(censo, indice) {
  const lista = Array.isArray(censo) ? censo : censo?.estaciones;
  if (!Array.isArray(lista)) throw new Error("censo.json no es válido.");
  return lista.map((e) => ({
    id: e.id, nombre: e.nombre, operador: e.operador, lat: e.lat, lon: e.lon, potenciaKw: e.potenciaKw, tomasCc: e.tomasCc,
    precios: preciosDeOperador(indice.porMarca.get(e.operador) ?? null, indice), sinRevisar: true, actualizado: e.actualizado ?? null,
  }));
}
