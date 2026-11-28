#!/usr/bin/env node
// Open EV Data (coches eléctricos: batería, consumo y potencia de carga) → datos/coches.json + informe.
// Línea de órdenes en Node ≥ 24; no corre en el navegador y no tiene dependencias.
//
//   node tools/coches.mjs [--fichero ev-data.json] [--url URL] [--datos carpeta] [--forzar] [--ayuda]
//
// Alimenta la búsqueda de coche de la ficha «Mi coche» (js/coches.js). Nunca toca datos/coches_propios.json (la lista propia, editada a mano, manda
// sobre Open EV Data cuando coinciden marca + modelo + versión): escribe datos/coches.json y datos/coches_informe.txt.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { claveCoche } from "../js/coches.js";

export { claveCoche };

export const URL_EVDATA = "https://raw.githubusercontent.com/KilowattApp/open-ev-data/master/data/ev-data.json";
export const ATRIBUCION = "Open EV Data (https://github.com/KilowattApp/open-ev-data)";
export const LICENCIA = "MIT (atribución obligatoria: debe verse en la página)";
export const POTENCIA_MIN_KW = 20;   // una potencia de carga rápida por debajo de esto no es real: sin dato
export const MIN_COCHES = 500;       // una descarga con menos coches que esto está rota

const num = (x, d = 0) => new Intl.NumberFormat("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const finito = (x) => typeof x === "number" && Number.isFinite(x);
// Una entrada está «toda en minúsculas» si su modelo y su versión no tienen ninguna mayúscula (la marca no cuenta: casi siempre empieza por mayúscula)
const todoMinusculas = (c) => { const t = `${c.modelo} ${c.version}`; return t === t.toLowerCase(); };

/**
 * Una versión de Open EV Data → fila corta, o { motivo } si se descarta. `cargaMaxKw` es null si falta, si es igual a `usable_battery_size`
 * (es un relleno: la fuente no tiene la potencia real) o si es menor de POTENCIA_MIN_KW; `sinCarga` dice cuál de los tres.
 */
export function filaCoche(v) {
  if (v?.vehicle_type !== "car") return { motivo: "no es un coche" };
  const marca = limpio(v.brand), modelo = limpio(v.model);
  if (!marca || !modelo) return { motivo: "sin marca o modelo" };
  const bateriaKwh = v.usable_battery_size;
  if (!(finito(bateriaKwh) && bateriaKwh > 0)) return { motivo: "sin batería útil" };
  const consumo = v.energy_consumption?.average_consumption;
  const kw = v.dc_charger?.max_power;
  let cargaMaxKw = null;
  let sinCarga = null;
  if (!finito(kw)) sinCarga = "falta";
  else if (kw === bateriaKwh) sinCarga = "igual a la batería (relleno)";
  else if (kw < POTENCIA_MIN_KW) sinCarga = `menor de ${POTENCIA_MIN_KW} kW`;
  else cargaMaxKw = kw;
  return {
    fila: { marca, modelo, version: limpio(v.variant), anio: finito(v.release_year) ? v.release_year : null, bateriaKwh, consumo: finito(consumo) && consumo > 0 ? consumo : null, cargaMaxKw },
    sinCarga,
  };
}

const textoFila = (f) => JSON.stringify([f.marca, f.modelo, f.version, f.anio, f.bateriaKwh, f.consumo, f.cargaMaxKw]);

/**
 * Procesa el JSON de Open EV Data: filtra, limpia y cuenta lo que descarta.
 *  · solo vehicle_type = car; sin batería útil, fuera;
 *  · espacios normalizados; mayúsculas y minúsculas tal como vienen, salvo que una entrada esté toda en minúsculas y exista otra igual (sin mirar mayúsculas)
 *    con ellas: se queda la de mayúsculas;
 *  · duplicados exactos, fuera; con `propios` (datos/coches_propios.json), las versiones que la lista propia ya cubre (marca + modelo + versión), fuera.
 * → { filas, descartes: { motivo: n }, sinCarga: { motivo: n }, ... }
 */
export function procesarCoches(json, { propios = [] } = {}) {
  const datos = Array.isArray(json) ? json : json?.data;
  if (!Array.isArray(datos)) throw new Error("El fichero no es de Open EV Data: falta la lista `data`.");
  // cada motivo aparece en el informe, también con 0
  const descartes = Object.fromEntries(["no es un coche", "sin marca o modelo", "sin batería útil", "duplicado exacto", "minúsculas con equivalente en mayúsculas", "cubierto por la lista propia"].map((m) => [m, 0]));
  const cuenta = (m) => { descartes[m] = (descartes[m] ?? 0) + 1; };
  let filas = [];
  for (const v of datos) {
    const r = filaCoche(v);
    if (r.motivo) { cuenta(r.motivo); continue; }
    filas.push({ ...r.fila, _sinCarga: r.sinCarga });
  }
  const leidos = datos.length;
  // duplicados exactos
  const vistos = new Set();
  filas = filas.filter((f) => {
    const t = textoFila(f);
    if (vistos.has(t)) { cuenta("duplicado exacto"); return false; }
    vistos.add(t);
    return true;
  });
  // minúsculas con equivalente en mayúsculas (misma marca, modelo y versión sin mirar mayúsculas; el año no cuenta)
  const grupos = new Map();
  for (const f of filas) {
    const k = claveCoche(f);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(f);
  }
  const quitar = new Set();
  let minusculasSinPareja = 0;
  for (const g of grupos.values()) {
    const conMayus = g.some((f) => !todoMinusculas(f));
    for (const f of g) {
      if (!todoMinusculas(f)) continue;
      if (conMayus && g.length > 1) { quitar.add(f); cuenta("minúsculas con equivalente en mayúsculas"); } else minusculasSinPareja++;
    }
  }
  filas = filas.filter((f) => !quitar.has(f));
  // lo que ya cubre la lista propia
  const propias = new Set(propios.map(claveCoche));
  if (propias.size) {
    filas = filas.filter((f) => {
      if (!propias.has(claveCoche(f))) return true;
      cuenta("cubierto por la lista propia");
      return false;
    });
  }
  filas.sort((a, b) => a.marca.localeCompare(b.marca, "es") || a.modelo.localeCompare(b.modelo, "es") || a.version.localeCompare(b.version, "es") || (a.anio ?? 0) - (b.anio ?? 0));
  const sinCarga = {};
  for (const f of filas) if (f._sinCarga) sinCarga[f._sinCarga] = (sinCarga[f._sinCarga] ?? 0) + 1;
  for (const f of filas) delete f._sinCarga;
  // el mismo coche (marca + modelo + versión + año) con cifras distintas: lo cuenta el informe (en la página gana la primera)
  const colisiones = [...Object.values(Object.groupBy(filas, (f) => `${claveCoche(f)}|${f.anio}`))].filter((g) => g.length > 1).length;
  return { filas, leidos, descartes, sinCarga, minusculasSinPareja, colisiones, propiasCubiertas: propias.size };
}

/** datos/coches.json: la cabecera y una fila por coche, para que git y el ojo lo lean. */
export function textoCoches(meta, filas) {
  const cab = JSON.stringify(meta, null, 1).replace(/\n}$/, "");
  return `${cab},\n "coches": [\n${filas.map((f) => `  ${JSON.stringify(f)}`).join(",\n")}\n ]\n}\n`;
}

export function informeCoches({ r, meta, previo = null, propios = [], hoy = new Date().toISOString().slice(0, 10) }) {
  const L = [];
  L.push(`Informe de datos/coches.json · ${hoy}`);
  L.push(`Fuente: ${ATRIBUCION}, ${meta.url}`);
  L.push(`Licencia: ${LICENCIA}. Fichero publicado: ${meta.publicado ?? "sin fecha"}.`);
  L.push("");
  L.push("Totales");
  L.push(`  Vehículos en la fuente: ${num(r.leidos)}`);
  L.push(`  Versiones de coche guardadas: ${num(r.filas.length)}${previo != null ? ` (antes: ${num(previo)})` : ""}`);
  L.push(`  Marcas: ${num(new Set(r.filas.map((f) => f.marca)).size)} · modelos (marca + modelo): ${num(new Set(r.filas.map((f) => `${f.marca}|${f.modelo}`)).size)}`);
  L.push(`  Sin consumo medio (no dan factor): ${num(r.filas.filter((f) => f.consumo == null).length)}`);
  L.push(`  Con la versión vacía (en la página se ofrece el año): ${num(r.filas.filter((f) => !f.version).length)}`);
  L.push("");
  L.push("Potencia de carga");
  const reales = r.filas.filter((f) => f.cargaMaxKw != null).length;
  L.push(`  Con potencia real: ${num(reales)}`);
  L.push(`  Sin potencia real (cargaMaxKw = null): ${num(r.filas.length - reales)}`);
  for (const [m, n] of Object.entries(r.sinCarga).sort((a, b) => b[1] - a[1])) L.push(`    ${m}: ${num(n)}`);
  L.push("");
  L.push("Descartadas");
  const total = Object.values(r.descartes).reduce((s, n) => s + n, 0);
  L.push(`  Total: ${num(total)}`);
  for (const [m, n] of Object.entries(r.descartes).sort((a, b) => b[1] - a[1])) L.push(`    ${m}: ${num(n)}`);
  L.push(`  Entradas con modelo y versión sin mayúsculas y sin equivalente con ellas (se dejan tal como vienen): ${num(r.minusculasSinPareja)}`);
  L.push(`  El mismo coche (marca + modelo + versión + año) con cifras distintas: ${num(r.colisiones)}`);
  L.push("");
  L.push("Versiones por año");
  const porAnio = Object.entries(Object.groupBy(r.filas, (f) => f.anio ?? "sin año")).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  for (const [anio, g] of porAnio) L.push(`  ${anio}: ${num(g.length)}`);
  L.push("");
  L.push(`Lista propia (datos/coches_propios.json): ${num(propios.length)} coche${propios.length === 1 ? "" : "s"}; manda sobre Open EV Data cuando coinciden marca + modelo + versión.`);
  for (const p of propios) L.push(`  ${p.marca} ${p.modelo} ${p.version}: ${p.fuente} (${p.fecha})`);
  L.push("");
  L.push("Se regenera a mano: node tools/coches.mjs (sin tarea programada).");
  return `${L.join("\n")}\n`;
}

/** Descarga rota: demasiado poca cosa o una caída de más del 10 % frente al coches.json anterior. */
export function comprobarDescarga({ filas, previo = null }) {
  const problemas = [];
  if (filas.length < MIN_COCHES) problemas.push(`solo ${num(filas.length)} versiones de coche (mínimo ${num(MIN_COCHES)})`);
  if (previo != null && filas.length < previo * 0.9) problemas.push(`caída de ${num(previo)} a ${num(filas.length)} versiones (más del 10 %)`);
  return problemas;
}

const AYUDA = `Uso: node tools/coches.mjs [--fichero ev-data.json] [--url ${URL_EVDATA}] [--datos carpeta] [--forzar]
Baja Open EV Data (o lee un fichero local con --fichero) y escribe datos/coches.json (marca, modelo, versión, año, batería útil en kWh, consumo medio en
kWh/100 km y potencia máxima de carga en kW; null si no es real: falta, es igual a la batería o es menor de ${POTENCIA_MIN_KW} kW) y datos/coches_informe.txt.
Solo vehicle_type = car. Limpia espacios, duplicados exactos y las entradas en minúsculas que tienen una igual con mayúsculas. Las versiones que ya cubre la lista
propia (datos/coches_propios.json, editada a mano) no se copian: manda ella. Si la descarga parece rota (menos de ${MIN_COCHES} coches o una caída de más del 10 %
frente al coches.json anterior) no escribe nada y sale con error, salvo --forzar. Atribución obligatoria en la página: ${ATRIBUCION}, licencia MIT.
Se regenera a mano; no hay tarea programada.`;

function leerArgumentos(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z]+)$/.exec(argv[i]);
    if (!m || !["fichero", "url", "datos", "forzar", "ayuda"].includes(m[1])) throw new Error(`Opción desconocida: ${argv[i]}`);
    if (m[1] === "forzar" || m[1] === "ayuda") { a[m[1]] = true; continue; }
    if (i + 1 >= argv.length) throw new Error(`Falta el valor de --${m[1]}`);
    a[m[1]] = argv[++i];
  }
  return a;
}

async function descargar(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

function escribirAtomico(ruta, texto) {
  const tmp = `${ruta}.tmp`;
  writeFileSync(tmp, texto, "utf8");
  renameSync(tmp, ruta);
}

async function principal() {
  const a = leerArgumentos(process.argv.slice(2));
  if (a.ayuda) { console.log(AYUDA); return 0; }
  const aqui = dirname(fileURLToPath(import.meta.url));
  const datos = a.datos ?? join(aqui, "..", "datos");
  const leerJson = (f) => JSON.parse(readFileSync(join(datos, f), "utf8"));
  let propios = [];
  try { propios = leerJson("coches_propios.json").coches ?? []; } catch { /* sin lista propia */ }
  let previo = null;
  try { previo = leerJson("coches.json").coches.length; } catch { /* sin coches.json anterior */ }

  const t0 = Date.now();
  const url = a.url ?? URL_EVDATA;
  const texto = a.fichero ? readFileSync(a.fichero, "utf8") : await descargar(url);
  console.error(`· ${a.fichero ?? url}: ${num(texto.length / 1e6, 1)} MB leídos en ${num((Date.now() - t0) / 1000, 1)} s`);
  const json = JSON.parse(texto);
  const r = procesarCoches(json, { propios });
  const hoy = new Date().toISOString().slice(0, 10);
  const meta = {
    fuente: "Open EV Data", url: a.fichero ? URL_EVDATA : url, licencia: LICENCIA, atribucion: ATRIBUCION,
    publicado: json.meta?.updated_at ?? null, generado: hoy,
    campos: "marca, modelo, version (variant o vacío), anio, bateriaKwh (usable_battery_size), consumo (kWh/100 km, average_consumption), cargaMaxKw (dc_charger.max_power; null si falta, es igual a la batería o es menor de 20 kW)",
  };
  const problemas = comprobarDescarga({ filas: r.filas, previo });
  if (problemas.length && !a.forzar) {
    console.error(`Descarga sospechosa, no se escribe nada (usa --forzar para saltarlo):\n  - ${problemas.join("\n  - ")}`);
    return 1;
  }
  if (!existsSync(datos)) mkdirSync(datos, { recursive: true });
  const salida = textoCoches(meta, r.filas.map((f) => ({ marca: f.marca, modelo: f.modelo, version: f.version, anio: f.anio, bateriaKwh: f.bateriaKwh, consumo: f.consumo, cargaMaxKw: f.cargaMaxKw })));
  escribirAtomico(join(datos, "coches.json"), salida);
  escribirAtomico(join(datos, "coches_informe.txt"), informeCoches({ r, meta, previo, propios, hoy }));
  console.log(`coches.json: ${num(r.filas.length)} versiones (${num(Buffer.byteLength(salida) / 1024)} KB) · informe en coches_informe.txt · ${num((Date.now() - t0) / 1000, 1)} s`);
  for (const p of problemas) console.error(`AVISO: ${p}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().then((c) => { process.exitCode = c; }, (e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
}
