#!/usr/bin/env node
// Listado cerrado de eléctricos de batería matriculados en España desde 2020 (DGT, microdatos mensuales de matriculaciones)
// → datos/vehiculos_es.json + datos/vehiculos_es_informe.txt. Línea de órdenes en Node ≥ 24; no corre en el navegador y no tiene dependencias.
//
//   node tools/matriculaciones.mjs [--cache carpeta] [--datos carpeta] [--desde AAAA-MM] [--hasta AAAA-MM] [--sin-red] [--refrescar] [--tipos] [--forzar] [--ayuda]
//
// Lee cada mes en streaming (zip con zlib.inflateRaw sobre la entrada del zip; sin dependencias ni `tar`). Filtro: CATEGORÍA_VEHÍCULO_ELÉCTRICO = BEV,
// COD_TIPO = 40 (turismo) e IND_NUEVO_USADO = N. Agrupa por marca + modelo limpio + versión técnica (kW + autonomía WLTP a 5 km + consumo WLTP) y deja los
// grupos con ≥ 10 matriculaciones desde 2020. Cruza con datos/coches_propios.json (nombres comerciales, manda sobre todo) y con datos/coches.json (Open EV
// Data: batería y carga aproximadas). Los datos crudos (zips) van a una caché fuera del repo. Se regenera a mano; no hay tarea programada.
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, statSync, openSync, readSync, closeSync, rmSync } from "node:fs";
import { createInflateRaw } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { normalizar, idGrupo, traccionDeTexto } from "../js/coches.js";
import { AUTONOMIA_MIN_WLTP_KM } from "../js/contrato.js";
export { AUTONOMIA_MIN_WLTP_KM };

export const URL_BASE = "https://www.dgt.es/microdatos/salida";
export const FUENTE = "DGT (Dirección General de Tráfico), microdatos de matriculaciones de vehículos (mensual)";
export const URL_FUENTE = "https://www.dgt.es/menusecundario/dgt-en-cifras/dgt-en-cifras-resultados/dgt-en-cifras-detalle/Microdatos-de-Matriculaciones-de-Vehiculos-mensual/";
export const LICENCIA = "Reutilización libre (comercial y no comercial) con citación de la fuente y de la fecha de la última actualización, sin desnaturalizar el sentido ni sugerir respaldo del titular: condiciones generales de datos.gob.es (https://datos.gob.es/avisolegal; Ley 37/2007 y Real Decreto 1495/2011), a las que remite la ficha del conjunto de datos en datos.gob.es.";
export const ATRIBUCION = "Vehículos matriculados: DGT (microdatos de matriculaciones)";

export const DESDE_DEFECTO = "2020-01";
export const MIN_MATRICULACIONES = 10;   // grupos con menos unidades desde 2020 no entran (decisión del usuario, 28-nov)
// Mínimo de autonomía WLTP para entrar en el listado (decisión del usuario, 28-nov-2026): por debajo, el coche no está pensado para viajar por carretera y no puede usar la app.
// Se mide sobre la autonomía del grupo (redondeada a 5 km). Los grupos SIN dato de autonomía se quedan (son coches de carretera: ID. Buzz, Capri, Explorer…) y el informe los marca.
// No hay corte por kW: KW_ITV no es comparable entre marcas (Kia EV3: 603 km con 50 kW).
export const POTENCIA_MIN_KW = 15;       // de 0 o menos de 15 kW: dato roto
export const PASO_AUTONOMIA_KM = 5;
export const MIN_GRUPOS = 300;           // menos grupos que esto: lectura rota
export const MIN_MESES_FRACCION = 0.9;   // y haber leído al menos el 90 % de los meses esperados

// ------------------------------------------------------------------------------------------------ diseño de registro (DGT, «Documento de interfaz de envío de datos (Matriculaciones)»)

// Anchos de los campos 1 a 55, en el orden del documento: el fichero mensual es de ancho fijo, sin separadores.
export const ANCHOS = [8, 1, 8, 30, 22, 1, 21, 2, 1, 5, 6, 6, 6, 3, 2, 2, 2, 2, 24, 2, 2, 1, 8, 5, 8, 1, 1, 9, 3, 5, 30, 7, 3, 5, 1, 1, 1, 1, 1, 1, 11, 25, 25, 35, 70, 6, 6, 4, 4, 3, 8, 4, 4, 4, 6];
export const NOMBRES = ["fec_matricula", "clase", "fec_tramitacion", "marca", "modelo", "procedencia", "bastidor", "cod_tipo", "propulsion", "cilindrada", "cvf", "tara", "peso_max", "plazas", "precinto", "embargo", "transmisiones", "titulares", "localidad", "prov_veh", "prov_mat", "clave_tramite", "fec_tramite", "cp", "fec_prim", "nuevo_usado", "persona", "codigo_itv", "servicio", "ine", "municipio", "kw", "plazas_max", "co2", "renting", "tutela", "posesion", "baja_def", "baja_temp", "sustraccion", "baja_telematica", "tipo_itv", "variante_itv", "version_itv", "fabricante", "masa_om", "masa_max", "cat_homologacion", "carroceria", "plazas_pie", "euro", "consumo", "clasificacion", "cat_electrica", "autonomia"];
export const POS = (() => { const o = {}; let p = 0; NOMBRES.forEach((n, i) => { o[n] = [p, p + ANCHOS[i]]; p += ANCHOS[i]; }); return o; })();
export const LARGO_MIN = POS.autonomia[1];

const campo = (l, n) => l.slice(POS[n][0], POS[n][1]).trim();

/**
 * Una línea del fichero mensual → { anio, marca, modelo, kw, consumo, autonomia, variante, version } si es un turismo eléctrico de batería nuevo; si no, un motivo.
 *   { motivo: "corta" | "no BEV" | "no turismo" | "usado" | "sin potencia" | "potencia anómala" }
 * `kw` va en kW (null si falta); `consumo` en Wh/km (WLTP) y `autonomia` en km (WLTP), null si faltan o valen 0.
 */
export function leerFila(linea) {
  if (linea.length < LARGO_MIN) return { motivo: "corta" };
  if (campo(linea, "cat_electrica") !== "BEV") return { motivo: "no BEV" };
  if (campo(linea, "cod_tipo") !== "40") return { motivo: "no turismo" };
  if (campo(linea, "nuevo_usado") !== "N") return { motivo: "usado" };
  const anio = Number(linea.slice(POS.fec_matricula[0] + 4, POS.fec_matricula[0] + 8));
  const kw = Number(campo(linea, "kw").replace(",", "."));
  if (!Number.isFinite(kw) || campo(linea, "kw").startsWith("*")) return { motivo: "sin potencia" };
  if (!(kw >= POTENCIA_MIN_KW)) return { motivo: "potencia anómala" };
  const consumo = Number(campo(linea, "consumo"));
  const autonomia = Number(campo(linea, "autonomia")) / 100; // «060600» = 606 km (centésimas)
  return {
    anio, marca: campo(linea, "marca"), modelo: campo(linea, "modelo"), kw,
    consumo: Number.isFinite(consumo) && consumo > 0 ? consumo : null,
    autonomia: Number.isFinite(autonomia) && autonomia > 0 ? autonomia : null,
    variante: campo(linea, "variante_itv"), version: campo(linea, "version_itv"), tipo: campo(linea, "tipo_itv"),
  };
}

// ------------------------------------------------------------------------------------------------ zip y streaming

/** Entradas del directorio central de un zip: [{ nombre, metodo, tamComprimido, tam, offsetLocal }]. */
export function entradasZip(ruta) {
  const fd = openSync(ruta, "r");
  try {
    const tam = statSync(ruta).size;
    const n = Math.min(tam, 65557);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, tam - n);
    let e = -1;
    for (let i = n - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("no es un zip (falta el final del directorio central)");
    const total = buf.readUInt16LE(e + 10), tamDir = buf.readUInt32LE(e + 12), offDir = buf.readUInt32LE(e + 16);
    if (offDir === 0xffffffff || tamDir === 0xffffffff) throw new Error("zip64 no soportado");
    const dir = Buffer.alloc(tamDir);
    readSync(fd, dir, 0, tamDir, offDir);
    const out = [];
    let p = 0;
    for (let k = 0; k < total; k++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error("directorio central dañado");
      const metodo = dir.readUInt16LE(p + 10), tamComprimido = dir.readUInt32LE(p + 20), tamReal = dir.readUInt32LE(p + 24);
      const ln = dir.readUInt16LE(p + 28), le = dir.readUInt16LE(p + 30), lc = dir.readUInt16LE(p + 32), offsetLocal = dir.readUInt32LE(p + 42);
      out.push({ nombre: dir.toString("latin1", p + 46, p + 46 + ln), metodo, tamComprimido, tam: tamReal, offsetLocal });
      p += 46 + ln + le + lc;
    }
    return out;
  } finally { closeSync(fd); }
}

/** Flujo de bytes (descomprimido) de una entrada del zip. */
export function flujoEntrada(ruta, entrada) {
  const fd = openSync(ruta, "r");
  const cab = Buffer.alloc(30);
  readSync(fd, cab, 0, 30, entrada.offsetLocal);
  closeSync(fd);
  if (cab.readUInt32LE(0) !== 0x04034b50) throw new Error("cabecera local dañada");
  const ini = entrada.offsetLocal + 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);
  const crudo = createReadStream(ruta, { start: ini, end: ini + entrada.tamComprimido - 1 });
  if (entrada.metodo === 0) return crudo;
  if (entrada.metodo === 8) return crudo.pipe(createInflateRaw());
  throw new Error(`método de compresión ${entrada.metodo} no soportado`);
}

/** Líneas (latin1) de un flujo de bytes, sin cargar el fichero entero. */
export async function* lineas(flujo) {
  let resto = "";
  for await (const trozo of flujo) {
    const t = resto + trozo.toString("latin1");
    let ini = 0;
    for (;;) {
      const i = t.indexOf("\n", ini);
      if (i < 0) break;
      yield t.charCodeAt(i - 1) === 13 ? t.slice(ini, i - 1) : t.slice(ini, i);
      ini = i + 1;
    }
    resto = t.slice(ini);
  }
  if (resto) yield resto;
}

// ------------------------------------------------------------------------------------------------ meses y caché

export const pad2 = (n) => String(n).padStart(2, "0");
export const claveMes = (a, m) => `${a}${pad2(m)}`;
export const nombreZip = (a, m) => `export_mensual_mat_${claveMes(a, m)}.zip`;
export const urlMes = (a, m) => `${URL_BASE}/${a}/${m}/vehiculos/matriculaciones/${nombreZip(a, m)}`;

/** «2020-01» → [2020, 1]. */
export function parseMes(s) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(s));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new Error(`Mes no válido: ${s} (AAAA-MM)`);
  return [Number(m[1]), Number(m[2])];
}
/** Meses [[a, m], …] de `desde` a `hasta`, ambos incluidos. */
export function mesesEntre(desde, hasta) {
  const [a0, m0] = parseMes(desde), [a1, m1] = parseMes(hasta);
  const out = [];
  for (let a = a0, m = m0; a < a1 || (a === a1 && m <= m1); m === 12 ? (a++, m = 1) : m++) out.push([a, m]);
  return out;
}
export const mesActual = (hoy = new Date()) => `${hoy.getFullYear()}-${pad2(hoy.getMonth() + 1)}`;

export const cacheDefecto = () => join(process.env.LOCALAPPDATA ?? tmpdir(), "ZClaude", "calculadora-consumo", "dgt-matriculaciones");

const esZip = (ruta) => { try { entradasZip(ruta); return true; } catch { return false; } };

/** Baja un mes a la caché. → "ok" | "404" | "error: …". El zip se escribe en un .tmp y se renombra al terminar. */
export async function bajarMes(a, m, cache, { fetchFn = fetch } = {}) {
  const destino = join(cache, nombreZip(a, m));
  const tmp = `${destino}.tmp`;
  try {
    const r = await fetchFn(urlMes(a, m));
    if (r.status === 404) return "404";
    if (!r.ok) return `error: HTTP ${r.status}`;
    await pipeline(Readable.fromWeb(r.body), createWriteStream(tmp));
    if (!esZip(tmp)) { rmSync(tmp, { force: true }); return "error: el fichero bajado no es un zip"; }
    renameSync(tmp, destino);
    return "ok";
  } catch (e) {
    rmSync(tmp, { force: true });
    return `error: ${e.message}`;
  }
}

// ------------------------------------------------------------------------------------------------ limpieza de marca y modelo

const PALABRAS_CORTAS = new Set(["PRO", "MAX", "AIR", "ONE", "LUX", "TOP", "NEW", "SUN", "SKY", "SEA", "MIX", "POP", "CAR", "CITY", "WITH"]);
const MARCAS_SIGLAS = new Set(["BMW", "BYD", "DS", "MG", "NIO", "GWM", "JAC", "DFSK", "LEVC", "BAIC", "KGM", "SWM", "FAW", "VW", "ORA", "DR", "AIWAYS"].filter((x) => x !== "AIWAYS"));

/** Una palabra en mayúsculas → su forma de mostrar: «DOLPHIN» → «Dolphin»; con cifras o puntos («BZ4X», «ID.4», «EV3») se queda tal cual; hasta 3 letras, también. */
function palabraBonita(p, { siglasCortas = true } = {}) {
  if (/[\d.]/.test(p)) return p;
  return p.replace(/\p{L}+/gu, (t) => {
    if (t.length <= 3 && siglasCortas && !PALABRAS_CORTAS.has(t)) return t;
    return t[0] + t.slice(1).toLowerCase();
  });
}
/** Modelo para mostrar: espacios normalizados y mayúsculas a «Model Y». Si ya trae minúsculas, se deja como viene. */
export function modeloBonito(modelo) {
  const s = String(modelo).replace(/\s+/g, " ").trim();
  if (s !== s.toUpperCase()) return s;
  return s.split(" ").map((p) => palabraBonita(p)).join(" ");
}
export function marcaBonita(marca) {
  const s = String(marca).replace(/\s+/g, " ").trim();
  if (s !== s.toUpperCase()) return s;
  if (MARCAS_SIGLAS.has(s)) return s;
  return s.split(" ").map((p) => palabraBonita(p, { siglasCortas: false })).join(" ");
}
/** Quita la marca repetida al principio del modelo («TOYOTA C-HR» con marca «TOYOTA» → «C-HR»); null si no la repite. */
export function sinMarcaRepetida(marca, modelo) {
  const m = String(marca).replace(/\s+/g, " ").trim().toUpperCase();
  const t = String(modelo).replace(/\s+/g, " ").trim();
  if (!m) return null;
  const u = t.toUpperCase();
  if (u.startsWith(`${m} `) && t.length > m.length + 1) return t.slice(m.length + 1).trim();
  return null;
}

// ------------------------------------------------------------------------------------------------ agrupación

export const redondeaAutonomia = (km) => (km == null ? null : Math.round(km / PASO_AUTONOMIA_KM) * PASO_AUTONOMIA_KM);
const slug = (s) => normalizar(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const quitaRevision = (c) => String(c).replace(/\([^)]*\)\s*$/, "").trim();

export function nuevoAcumulador() {
  return {
    grupos: new Map(),
    filas: 0, bev: 0, turismos: 0, nuevos: 0, validos: 0,
    descartes: { "sin potencia": 0, "potencia anómala": 0 },
    prefijoMarca: 0, prefijoEjemplos: new Map(), modelosRaros: new Map(),
    sinAutonomia: 0, sinConsumo: 0, tipoItvLleno: 0,
  };
}

/** Procesa una línea con el acumulador (lo muta). */
export function acumular(acc, linea) {
  acc.filas++;
  const r = leerFila(linea);
  if (r.motivo) {
    if (r.motivo === "corta") { acc.filas--; return; }
    if (r.motivo === "sin potencia" || r.motivo === "potencia anómala") { acc.bev++; acc.turismos++; acc.nuevos++; acc.descartes[r.motivo]++; }
    else if (r.motivo !== "no BEV") { acc.bev++; if (r.motivo === "usado") acc.turismos++; }
    return;
  }
  acc.bev++; acc.turismos++; acc.nuevos++; acc.validos++;
  const marcaN = normalizar(r.marca);
  let modeloCrudo = r.modelo.replace(/\s+/g, " ").trim();
  const sin = sinMarcaRepetida(r.marca, modeloCrudo);
  if (sin) { acc.prefijoMarca++; acc.prefijoEjemplos.set(`${r.marca} · ${modeloCrudo} → ${sin}`, (acc.prefijoEjemplos.get(`${r.marca} · ${modeloCrudo} → ${sin}`) ?? 0) + 1); modeloCrudo = sin; }
  const modeloN = normalizar(modeloCrudo);
  if (!modeloN) return;
  const km = redondeaAutonomia(r.autonomia);
  const kw = Math.round(r.kw);
  if (r.tipo) acc.tipoItvLleno++;
  if (r.autonomia == null) acc.sinAutonomia++;
  if (r.consumo == null) acc.sinConsumo++;
  const clave = `${slug(r.marca)}|${slug(modeloCrudo)}|${kw}|${km ?? "x"}|${r.consumo ?? "x"}`; // la clave es la del id (idGrupo): «ID. BUZZ» y «ID.BUZZ» son el mismo modelo
  let g = acc.grupos.get(clave);
  if (!g) {
    g = { marcaN, modeloN, kw, km, wh: r.consumo, n: 0, anios: new Map(), marcas: new Map(), modelos: new Map(), tipos: new Map() };
    acc.grupos.set(clave, g);
  }
  g.n++;
  g.anios.set(r.anio, (g.anios.get(r.anio) ?? 0) + 1);
  g.marcas.set(r.marca, (g.marcas.get(r.marca) ?? 0) + 1);
  g.modelos.set(modeloCrudo, (g.modelos.get(modeloCrudo) ?? 0) + 1);
  const t = `${quitaRevision(r.variante)} / ${quitaRevision(r.version)}`;
  g.tipos.set(t, (g.tipos.get(t) ?? 0) + 1);
}

const masFrecuente = (mapa) => [...mapa.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];

/** Acumulador → grupos con ≥ `min` unidades, con nombres para mostrar, ordenados. */
/** Grupos por modelo (marca + modelo): [{ nombre, grupos, n, kw: [mín, máx], km: [mín, máx] | null }], de más a menos matriculaciones. */
function agruparModelos(grupos) {
  const m = new Map();
  for (const g of grupos) {
    const k = `${g.marca} ${g.modelo}`;
    const o = m.get(k) ?? { nombre: k, grupos: 0, n: 0, kws: [], kms: [] };
    o.grupos++; o.n += g.n; o.kws.push(g.kw); if (g.km != null) o.kms.push(g.km);
    m.set(k, o);
  }
  return [...m.values()].sort((a, b) => b.n - a.n).map((o) => ({ nombre: o.nombre, grupos: o.grupos, n: o.n, kw: [Math.min(...o.kws), Math.max(...o.kws)], km: o.kms.length ? [Math.min(...o.kms), Math.max(...o.kms)] : null }));
}

export function finalizarGrupos(acc, { min = MIN_MATRICULACIONES } = {}) {
  const todos = [...acc.grupos.values()];
  const conMinimo = todos.filter((g) => g.n >= min).map((g) => {
    const marca = marcaBonita(masFrecuente(g.marcas));
    const modelo = modeloBonito(masFrecuente(g.modelos));
    // La DGT no tiene un campo de tracción; solo a veces la dice el propio texto del modelo («IX1 EDRIVE20», «GLC 400 4MATIC», «IX3 50 XDRIVE»).
    const traccion = traccionDeTexto(masFrecuente(g.modelos));
    return {
      marca, modelo, kw: g.kw, km: g.km, wh: g.wh, anios: [...g.anios.keys()].sort((a, b) => a - b), n: g.n,
      ...(traccion ? { traccion, _tracOrigen: "dgt" } : {}),
      _marcaN: g.marcaN, _modeloN: g.modeloN, _tipos: [...g.tipos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t),
    };
  });
  const grupos = conMinimo;
  grupos.sort((a, b) => a.marca.localeCompare(b.marca, "es") || a.modelo.localeCompare(b.modelo, "es") || a.kw - b.kw || (a.km ?? 0) - (b.km ?? 0) || (a.wh ?? 0) - (b.wh ?? 0));
  return { grupos, descartados: todos.length - conMinimo.length, unidadesDescartadas: todos.filter((g) => g.n < min).reduce((s, g) => s + g.n, 0), totalGrupos: todos.length };
}

/**
 * WLTP completa (decisión del usuario, 28-nov-2026): todos los coches de la lista tienen publicada la autonomía y el consumo WLTP.
 *  1. Un grupo sin km o sin Wh/km cuyo modelo (marca + modelo limpio) tiene OTROS grupos con WLTP completa se descarta: el usuario elige entre los que tienen datos.
 *  2. Un grupo sin WLTP completa de un modelo sin ningún grupo con WLTP se completa con una entrada de coches_propios.json con `sinWltpDgt: true`
 *     (autonomiaKm y consumoWhKm del fabricante, con `fuente` URL y `fecha`); sin esa entrada, se descarta (va al informe como «sin dato oficial»).
 *  3. Corte de autonomía: fuera lo de menos de `minKm` km WLTP (sobre la autonomía ya completada, redondeada a 5 km).
 * Modifica los grupos completados. → { grupos, regla1, completados, sinDato, cortados, sinGrupo }
 */
export function filtrarWltp(grupos, propios = [], { minKm = AUTONOMIA_MIN_WLTP_KM } = {}) {
  const completo = (g) => g.km != null && g.wh != null;
  const clave = (g) => `${g._marcaN}|${g._modeloN}`;
  const conWltp = new Set(grupos.filter(completo).map(clave));
  const entradas = propios.filter((p) => p.sinWltpDgt);
  const usadas = new Set();
  const regla1 = [], completados = [], sinDato = [], resto = [];
  for (const g of grupos) {
    if (completo(g)) { resto.push(g); continue; }
    const p = entradas.find((e) => normalizar(e.marca) === g._marcaN && normalizar(e.modeloDgt ?? e.modelo) === g._modeloN && Math.round(e.kw) === g.kw);
    if (p) usadas.add(p);
    if (conWltp.has(clave(g))) { regla1.push(g); continue; }
    if (!p || !(p.autonomiaKm > 0) || !(p.consumoWhKm > 0) || !p.fuente || !p.fecha) { sinDato.push(g); continue; }
    g.km = redondeaAutonomia(p.autonomiaKm);
    g.wh = Math.round(p.consumoWhKm);
    g.fuenteWltp = p.fuente;
    if (p.traccion) { g.traccion = p.traccion; g._tracOrigen = "propio"; }
    if (p.version) g.version = p.version;
    if (p.modelo) g.modelo = p.modelo;
    completados.push(g);
    resto.push(g);
  }
  const cortados = resto.filter((g) => g.km < minKm);
  return { grupos: resto.filter((g) => g.km >= minKm), regla1, completados, sinDato, cortados, sinGrupo: entradas.filter((e) => !usadas.has(e)) };
}

// ------------------------------------------------------------------------------------------------ nombres comerciales propios y cruce con Open EV Data

/** Aplica la lista propia: cada entrada {marca, modelo, modeloDgt?, kw, autonomiaKm, version, bateriaKwh, cargaMaxKw, fuente, fecha} se pega al grupo de misma marca, modelo (el de la DGT), kW y autonomía; el modelo pasa a mostrarse como lo escribe la lista propia. */
export function aplicarPropios(grupos, propios) {
  const sinGrupo = [];
  for (const p of propios) {
    if (p.sinWltpDgt) continue; // las completa filtrarWltp
    const g = grupos.find((x) => x._marcaN === normalizar(p.marca) && x._modeloN === normalizar(p.modeloDgt ?? p.modelo) && x.kw === Math.round(p.kw) && x.km === redondeaAutonomia(p.autonomiaKm));
    if (!g) { sinGrupo.push(p); continue; }
    g.modelo = p.modelo; // el nombre a mostrar («C-HR+»; la DGT escribe «C-HR»)
    g.version = p.version;
    g.bateriaKwh = p.bateriaKwh;
    g.cargaMaxKw = p.cargaMaxKw ?? null;
    if (p.traccion) { g.traccion = p.traccion; g._tracOrigen = "propio"; }
    g.origen = "propio";
    if (p.fecha) g.fecha = p.fecha;
    // acabados de la versión (lista cerrada, con su fuente en la entrada): la ficha ofrece «Sin indicar» y estos
    const acabados = Array.isArray(p.acabados) ? [...new Set(p.acabados.map((a) => String(a).trim()).filter(Boolean))] : [];
    if (acabados.length) g.acabados = acabados;
  }
  return { sinGrupo };
}

// Marcas que en la DGT y en Open EV Data se escriben distinto (tras normalizar sin acentos ni mayúsculas): se rellena con lo que mida el informe.
export const ALIAS_MARCA = { "mercedes-benz": "mercedes", "mercedes": "mercedes-benz" };
const palabras = (s) => normalizar(s).split(/[^a-z0-9]+/).filter(Boolean);
/** ¿Parecen el mismo modelo? Todas las palabras del más corto están en el otro («ID.4 PRO 210KW» ~ «ID.4», «Model 3» ~ «Model 3 Long Range»). */
export function modeloAproximado(a, b) {
  const x = palabras(a), y = palabras(b);
  if (!x.length || !y.length) return false;
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  return corto.every((p) => largo.includes(p));
}
const mismaMarca = (a, b) => { const x = normalizar(a), y = normalizar(b); return x === y || ALIAS_MARCA[x] === y; };

/**
 * Juntar versiones casi iguales del mismo modelo (decisión del usuario, 28-nov): la DGT parte un mismo coche en grupos por llantas o equipamiento (pequeñas diferencias de
 * autonomía y consumo WLTP). Dos grupos del mismo modelo (marca y modelo que se muestran) se juntan si tienen la misma tracción (o las dos sin tracción conocida), su consumo
 * WLTP no difiere más de `tol` (3 % por defecto, sobre el menor) y su autonomía tampoco. La potencia de la DGT NO se usa ni para juntar ni para separar (no es fiable entre
 * homologaciones). No se juntan los grupos con nombre propio (`origen: "propio"`) ni los completados a mano con la cifra del fabricante (`fuenteWltp`).
 * Agrupación por enlace completo: los grupos, de más a menos matriculaciones, entran en el primer grupo juntado con el que son compatibles TODOS (no se encadena).
 * El grupo resultante: potencia del miembro con más matriculaciones (y `kwRango` si hay varias), autonomía la MENOR (y `kmMax` si hay otra mayor) y consumo el MAYOR (prudente),
 * años en unión, unidades en suma, tracción la común; batería y carga (cada una por separado): la menor, si todos los miembros que tienen el dato coinciden (±0,5)
 * y al menos uno lo tiene; si discrepan, sin dato (decisión del usuario, 28-nov-2026: antes hacía falta el dato en todos los miembros).
 * → { grupos, juntados: [{ id, miembros: [ids], n }], idsFusionados: { idViejo: idNuevo } (solo los que cambian), antes, despues }
 */
export const TOLERANCIA_FUSION = 0.03;
const casiIguales = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= tol * Math.min(a, b) + 1e-9;
const compatibles = (a, b, tol) => (a.traccion ?? null) === (b.traccion ?? null) && casiIguales(a.wh, b.wh, tol) && casiIguales(a.km, b.km, tol);
const protegido = (g) => g.origen === "propio" || Boolean(g.fuenteWltp);
export function fusionarGrupos(grupos, { tol = TOLERANCIA_FUSION } = {}) {
  const porModelo = new Map();
  const salida = [];
  for (const g of grupos) {
    if (protegido(g) || g.km == null || g.wh == null) { salida.push(g); continue; }
    const k = `${normalizar(g.marca)}|${normalizar(g.modelo)}`;
    (porModelo.get(k) ?? porModelo.set(k, []).get(k)).push(g);
  }
  const juntados = [], idsFusionados = {};
  for (const lista of porModelo.values()) {
    const cubos = [];
    for (const g of [...lista].sort((a, b) => b.n - a.n || a.km - b.km || a.wh - b.wh)) {
      const cubo = cubos.find((c) => c.every((m) => compatibles(g, m, tol)));
      if (cubo) cubo.push(g); else cubos.push([g]);
    }
    for (const c of cubos) {
      if (c.length === 1) { salida.push(c[0]); continue; }
      const rep = c[0];
      const kws = c.map((m) => m.kw), kms = c.map((m) => m.km);
      // de los miembros que tienen el dato: la menor si todos coinciden (±tolAbs); si nadie lo tiene o discrepan, null
      const comun = (campo, tolAbs) => {
        const v = c.filter((m) => m.origen === "openev" && m[campo] != null).map((m) => m[campo]);
        return v.length && Math.max(...v) - Math.min(...v) <= tolAbs ? Math.min(...v) : null;
      };
      const bateria = comun("bateriaKwh", 0.5), carga = comun("cargaMaxKw", 0.5);
      const g = {
        ...rep, km: Math.min(...kms), wh: Math.max(...c.map((m) => m.wh)),
        anios: [...new Set(c.flatMap((m) => m.anios))].sort((a, b) => a - b), n: c.reduce((s, m) => s + m.n, 0),
      };
      delete g.bateriaKwh; delete g.cargaMaxKw; delete g.origen;
      if (Math.max(...kms) !== g.km) g.kmMax = Math.max(...kms);
      if (Math.min(...kws) !== Math.max(...kws)) g.kwRango = [Math.min(...kws), Math.max(...kws)];
      if (bateria != null) g.bateriaKwh = bateria;
      if (carga != null) g.cargaMaxKw = carga;
      if (bateria != null || carga != null) g.origen = "openev";
      const nuevo = idGrupo(g);
      for (const m of c) { const viejo = idGrupo(m); if (viejo !== nuevo) idsFusionados[viejo] = nuevo; }
      juntados.push({ id: nuevo, miembros: c.map(idGrupo), n: g.n });
      salida.push(g);
    }
  }
  salida.sort((a, b) => a.marca.localeCompare(b.marca, "es") || a.modelo.localeCompare(b.modelo, "es") || a.kw - b.kw || (a.km ?? 0) - (b.km ?? 0) || (a.wh ?? 0) - (b.wh ?? 0));
  // un id viejo que es también el de un grupo vivo no se guarda (la búsqueda mira antes el id vivo): se cuenta
  const vivos = new Set(salida.map(idGrupo));
  let colisiones = 0;
  for (const viejo of Object.keys(idsFusionados)) if (vivos.has(viejo)) { delete idsFusionados[viejo]; colisiones++; }
  return { grupos: salida, juntados, idsFusionados, colisiones, antes: grupos.length, despues: salida.length };
}

/** Comprobación del mapa de ids viejos → nuevos contra los grupos finales: ninguna clave es un id vivo, todo valor es un id vivo, y ninguna clave es igual a su valor. → lista de problemas. */
export function comprobarIdsFusionados(grupos, idsFusionados) {
  const vivos = new Set(grupos.map(idGrupo));
  const p = [];
  const claveViva = Object.keys(idsFusionados).filter((k) => vivos.has(k));
  const valorMuerto = Object.values(idsFusionados).filter((v) => !vivos.has(v));
  const igual = Object.entries(idsFusionados).filter(([k, v]) => k === v);
  if (claveViva.length) p.push(`${claveViva.length} id(s) viejos de idsFusionados coinciden con un grupo vivo: ${claveViva.slice(0, 3).join(", ")}`);
  if (valorMuerto.length) p.push(`${valorMuerto.length} id(s) nuevos de idsFusionados no son de ningún grupo: ${valorMuerto.slice(0, 3).join(", ")}`);
  if (igual.length) p.push(`${igual.length} id(s) de idsFusionados apuntan a sí mismos`);
  return p;
}

/** Versiones por modelo (marca + modelo que se muestran): [{ nombre, versiones, n }], de más a menos versiones. */
export function versionesPorModelo(grupos) {
  const m = new Map();
  for (const g of grupos) {
    const k = `${g.marca} ${g.modelo}`;
    const o = m.get(k) ?? { nombre: k, versiones: 0, n: 0 };
    o.versiones++; o.n += g.n; m.set(k, o);
  }
  return [...m.values()].sort((a, b) => b.versiones - a.versiones || b.n - a.n || a.nombre.localeCompare(b.nombre, "es"));
}
/** El año de matriculación con más versiones de un modelo (las que tienen matriculaciones ese año): { anio, versiones }. */
export function maxVersionesEnUnAnio(grupos, marca, modelo) {
  const c = new Map();
  for (const g of grupos) if (normalizar(g.marca) === normalizar(marca) && normalizar(g.modelo) === normalizar(modelo)) for (const a of g.anios) c.set(a, (c.get(a) ?? 0) + 1);
  const mejor = [...c.entries()].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0];
  return mejor ? { anio: mejor[0], versiones: mejor[1] } : { anio: null, versiones: 0 };
}

// Open EV Data da el consumo medio real en kWh/100 km y la DGT el WLTP en Wh/km: el cociente real/WLTP se mide en el informe; aquí, la banda que se acepta.
export const BANDA_COCIENTE = [0.9, 1.4];
/**
 * Cruce de un grupo con Open EV Data (`coches`: filas de datos/coches.json). Candidatos: misma marca, modelo aproximado, año de la fuente no posterior al último año
 * de matriculación del grupo, y consumo coherente (consumo de Open EV × 10 ÷ WLTP dentro de BANDA_COCIENTE). Una sola coincidencia buena = todos los candidatos
 * dan la misma batería (±0,5 kWh); la carga se rellena solo si también coinciden. La tracción solo se toma con una sola coincidencia buena y si TODOS los candidatos
 * la dicen en su variante (AWD, RWD, «Dual Motor»…) y coinciden. No se usa la autonomía para estimar nada.
 * → { estado: "unica" | "ambigua" | "ninguna", bateriaKwh, cargaMaxKw, traccion, candidatos }
 */
export function cruzarConOpenEv(g, coches, { banda = BANDA_COCIENTE } = {}) {
  const ultimo = g.anios[g.anios.length - 1];
  const cand = coches.filter((c) => mismaMarca(c.marca, g._marcaN ?? g.marca) && modeloAproximado(c.modelo, g._modeloN ?? g.modelo)
    && (c.anio == null || c.anio <= ultimo)
    && (g.wh == null || c.consumo == null || (c.consumo * 10 / g.wh >= banda[0] && c.consumo * 10 / g.wh <= banda[1])));
  if (!cand.length) return { estado: "ninguna", candidatos: 0, bateriaKwh: null, cargaMaxKw: null, traccion: null };
  const bats = cand.map((c) => c.bateriaKwh);
  if (Math.max(...bats) - Math.min(...bats) > 0.5) return { estado: "ambigua", candidatos: cand.length, bateriaKwh: null, cargaMaxKw: null, traccion: null };
  const cargas = cand.map((c) => c.cargaMaxKw);
  const cargaOk = cargas.every((x) => x != null) && Math.max(...cargas) - Math.min(...cargas) <= 0.5;
  const trac = cand.map((c) => traccionDeTexto(c.version));
  const traccion = trac.every((t) => t) && new Set(trac).size === 1 ? trac[0] : null;
  return { estado: "unica", candidatos: cand.length, bateriaKwh: Math.round(bats.reduce((s, x) => s + x, 0) / bats.length * 10) / 10, cargaMaxKw: cargaOk ? cargas[0] : null, traccion };
}

/** Rellena `bateriaKwh`/`cargaMaxKw` aproximados en los grupos sin nombre propio. → resumen del cruce. */
export function cruzarGrupos(grupos, coches) {
  const r = { unica: 0, ambigua: 0, ninguna: 0, conBateria: 0, conCarga: 0, propios: 0, porMarca: new Map(), cocientes: [] };
  for (const g of grupos) {
    if (g.origen === "propio") { r.propios++; continue; }
    const c = cruzarConOpenEv(g, coches);
    r[c.estado]++;
    const m = r.porMarca.get(g.marca) ?? { total: 0, unica: 0 };
    m.total++;
    r.porMarca.set(g.marca, m);
    if (c.estado === "unica") {
      m.unica++;
      g.bateriaKwh = c.bateriaKwh; r.conBateria++;
      g.origen = "openev";
      if (c.cargaMaxKw != null) { g.cargaMaxKw = c.cargaMaxKw; r.conCarga++; }
      if (c.traccion && !g.traccion) { g.traccion = c.traccion; g._tracOrigen = "openev"; }
    }
  }
  return r;
}

/** Cociente consumo Open EV × 10 ÷ WLTP DGT en los pares marca+modelo sin ambigüedad de batería, para fijar la banda (informe). */
export function medirCocientes(grupos, coches) {
  const q = [];
  for (const g of grupos) {
    const cand = coches.filter((c) => mismaMarca(c.marca, g._marcaN) && modeloAproximado(c.modelo, g._modeloN) && c.consumo != null && g.wh != null && (c.anio == null || c.anio <= g.anios[g.anios.length - 1]));
    if (!cand.length) continue;
    const bats = cand.map((c) => c.bateriaKwh);
    if (Math.max(...bats) - Math.min(...bats) > 0.5) continue;
    q.push(...cand.map((c) => c.consumo * 10 / g.wh));
  }
  q.sort((a, b) => a - b);
  const pct = (p) => (q.length ? q[Math.min(q.length - 1, Math.floor(p * q.length))] : null);
  return { n: q.length, p5: pct(0.05), p25: pct(0.25), mediana: pct(0.5), p75: pct(0.75), p95: pct(0.95) };
}

// ------------------------------------------------------------------------------------------------ salida

const num = (n, d = 0) => Number(n).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });

/** Fila pública de un grupo (claves cortas; los campos que no tiene no salen). */
export function filaPublica(g, { tipos = false } = {}) {
  const o = { marca: g.marca, modelo: g.modelo, kw: g.kw, km: g.km, wh: g.wh, anios: g.anios, n: g.n };
  if (g.traccion) o.traccion = g.traccion;
  if (g.version) o.version = g.version;
  if (g.bateriaKwh != null) o.bateriaKwh = g.bateriaKwh;
  if (g.cargaMaxKw != null) o.cargaMaxKw = g.cargaMaxKw;
  if (g.origen) o.origen = g.origen;
  if (g.fecha) o.fecha = g.fecha;
  if (g.fuenteWltp) o.fuenteWltp = g.fuenteWltp;
  if (g.acabados?.length) o.acabados = g.acabados;
  if (g.kmMax != null) o.kmMax = g.kmMax;
  if (g.kwRango) o.kwRango = g.kwRango;
  if (tipos) o.tipos = g._tipos;
  return o;
}

export function textoVehiculos(meta, grupos, opciones = {}) {
  const cab = JSON.stringify(meta, null, 1).replace(/\n}$/, "");
  return `${cab},\n "vehiculos": [\n${grupos.map((g) => `  ${JSON.stringify(filaPublica(g, opciones))}`).join(",\n")}\n ]\n}\n`;
}

/** Ids repetidos (el id sale de marca, modelo, kW, autonomía y consumo): debería haber ninguno. */
export function idsRepetidos(grupos) {
  const vistos = new Map();
  for (const g of grupos) { const id = idGrupo(g); vistos.set(id, (vistos.get(id) ?? 0) + 1); }
  return [...vistos.entries()].filter(([, n]) => n > 1).map(([id]) => id);
}

const etiqueta = (g) => `${g.marca} ${g.modelo}${g.traccion ? ` ${g.traccion}` : ""} · ${g.kw} kW · ${g.km ?? "?"} km · ${g.wh ?? "?"} Wh/km · ${g.anios.join(",")} · ${num(g.n)} uds${g.version ? ` → ${g.version}` : ""}${g.bateriaKwh != null ? ` · ${g.bateriaKwh} kWh${g.cargaMaxKw != null ? ` / ${g.cargaMaxKw} kW` : ""}${g.origen === "openev" ? " (aprox.)" : ""}` : ""}`;

export function informeVehiculos({ meta, meses, acc, fin, wltp, propiosRes, cruce, cocientes, bytes, segundos, fusion = null }) {
  const L = [];
  L.push(`Informe de datos/vehiculos_es.json · ${meta.generado}`);
  L.push(`Fuente: ${FUENTE}`);
  L.push(`  ${URL_FUENTE}`);
  L.push(`Licencia: ${LICENCIA}`);
  L.push(`Meses leídos: ${meses.leidos.length} de ${meses.esperados} esperados (${meses.desde} a ${meses.hasta}); datos hasta ${meta.datosHasta ?? "sin datos"}.`);
  L.push(`  Faltan en la DGT (404): ${meses.faltan.length ? meses.faltan.join(", ") : "ninguno"}`);
  if (meses.futuros.length) L.push(`  Aún no publicados: ${meses.futuros.join(", ")}`);
  if (meses.error.length) L.push(`  Con error (no se pudieron leer): ${meses.error.map((e) => `${e.mes} (${e.error})`).join("; ")}`);
  L.push("");
  L.push("Filas y filtro (CATEGORÍA_VEHÍCULO_ELÉCTRICO = BEV, COD_TIPO = 40, IND_NUEVO_USADO = N)");
  L.push(`  Filas leídas: ${num(acc.filas)}`);
  L.push(`  Eléctricos de batería (BEV): ${num(acc.bev)}`);
  L.push(`  · de ellos, turismos: ${num(acc.turismos)}; nuevos: ${num(acc.nuevos)}`);
  L.push(`  Potencia ausente o menor de ${POTENCIA_MIN_KW} kW (descartados): ${num(acc.descartes["sin potencia"] + acc.descartes["potencia anómala"])} (sin dato ${num(acc.descartes["sin potencia"])}, anómala ${num(acc.descartes["potencia anómala"])})`);
  L.push(`  Matriculaciones válidas: ${num(acc.validos)}`);
  L.push(`  Sin autonomía WLTP (0 o vacía): ${num(acc.sinAutonomia)} · sin consumo WLTP: ${num(acc.sinConsumo)} (el grupo lleva «?» y su factor queda sin dato)`);
  L.push("");
  L.push("Grupos (marca + modelo limpio + kW + autonomía a 5 km + consumo WLTP)");
  L.push(`  Grupos distintos: ${num(fin.totalGrupos)}; con ≥ ${MIN_MATRICULACIONES} matriculaciones desde 2020: ${num(fin.grupos.length)}`);
  L.push(`  Descartados por el mínimo: ${num(fin.descartados)} grupos (${num(fin.unidadesDescartadas)} matriculaciones)`);
  L.push("");
  const suma = (gs) => gs.reduce((t, g) => t + g.n, 0);
  const modelosTxt = (gs) => agruparModelos(gs).map((o) => `     ${o.nombre}: ${o.grupos} · ${num(o.n)} · ${o.kw[0] === o.kw[1] ? o.kw[0] : `${o.kw[0]}-${o.kw[1]}`} kW${o.km ? ` · ${o.km[0] === o.km[1] ? o.km[0] : `${o.km[0]}-${o.km[1]}`} km` : " · sin km"}`);
  const antes = [...fin.grupos, ...wltp.cortados, ...wltp.regla1, ...wltp.sinDato];
  L.push("WLTP completa: todos los coches de la lista tienen publicada la autonomía y el consumo WLTP (decisión del usuario, 28-nov-2026)");
  L.push(`  Grupos con el mínimo de matriculaciones: ${num(antes.length)} (${num(suma(antes))} matriculaciones)`);
  L.push(`  Sin WLTP completa (sin km o sin Wh/km): ${num(wltp.regla1.length + wltp.completados.length + wltp.sinDato.length)} grupos`);
  L.push(`  · Regla 1, descartados porque su modelo tiene otros grupos con WLTP: ${num(wltp.regla1.length)} grupos (${num(suma(wltp.regla1))} matriculaciones). Modelos (grupos · matriculaciones · kW · km):`);
  L.push(...modelosTxt(wltp.regla1));
  L.push(`  · Regla 2, completados a mano con datos oficiales del fabricante (coches_propios.json, «sinWltpDgt»): ${num(wltp.completados.length)} grupos (${num(suma(wltp.completados))} matriculaciones)`);
  for (const g of wltp.completados) L.push(`     ${g.marca} ${g.modelo} ${g.kw} kW: ${g.km} km · ${g.wh} Wh/km · ${g.fuenteWltp}${g.km < AUTONOMIA_MIN_WLTP_KM ? " (cae por el corte de autonomía)" : ""}`);
  L.push(`  · Descartados por falta de dato oficial (modelo sin WLTP en la DGT y sin cifra oficial identificable): ${num(wltp.sinDato.length)} grupos (${num(suma(wltp.sinDato))} matriculaciones)`);
  L.push(...modelosTxt(wltp.sinDato));
  L.push("");
  L.push(`Corte por autonomía: al menos ${AUTONOMIA_MIN_WLTP_KM} km WLTP, sobre la autonomía completada (decisión del usuario, 28-nov-2026; sin corte por kW: KW_ITV no es comparable entre marcas)`);
  L.push(`  Quita ${num(wltp.cortados.length)} grupos y ${num(suma(wltp.cortados))} matriculaciones (${suma(antes) ? (100 * suma(wltp.cortados) / suma(antes)).toFixed(1).replace(".", ",") : "0"} % de las de los grupos con el mínimo); la autonomía del grupo va redondeada a ${PASO_AUTONOMIA_KM} km, así que 248 km WLTP entra como 250.`);
  L.push(`  Modelos que quita (${num(agruparModelos(wltp.cortados).length)}; grupos · matriculaciones · kW · km WLTP):`);
  L.push(...modelosTxt(wltp.cortados));
  L.push(`  Grupos antes de las reglas de WLTP y del corte: ${num(antes.length)}; después: ${num(fin.grupos.length)} (${num(suma(fin.grupos))} matriculaciones)`);
  if (fusion) {
    const pct = (x) => `${(x * 100).toFixed(0)} %`;
    const antesPorModelo = versionesPorModelo(fin.grupos), despuesPorModelo = new Map(versionesPorModelo(fusion.grupos).map((o) => [o.nombre, o.versiones]));
    L.push("");
    L.push(`Versiones casi iguales juntadas (decisión del usuario, 28-nov-2026): mismo modelo, misma tracción (o las dos sin tracción conocida), consumo WLTP y autonomía WLTP a menos del ${pct(fusion.tol)} entre sí (sobre el menor); los kW de la DGT no se usan ni para juntar ni para separar; no se juntan los de nombre propio ni los completados a mano.`);
    L.push(`  Grupos antes: ${num(fusion.antes)}; después: ${num(fusion.despues)} (${num(fusion.antes - fusion.despues)} menos); resultantes de juntar: ${num(fusion.juntados.length)} (de ${num(fusion.juntados.reduce((s, j) => s + j.miembros.length, 0))} grupos); ids viejos que apuntan a uno nuevo: ${num(Object.keys(fusion.idsFusionados).length)}; matriculaciones: ${num(suma(fusion.grupos))} (las mismas).`);
    const conBat = (gs) => gs.filter((g) => g.bateriaKwh != null).length, conCarga = (gs) => gs.filter((g) => g.cargaMaxKw != null).length;
    L.push(`  Con batería: ${num(conBat(fin.grupos))} antes, ${num(conBat(fusion.grupos))} después; con carga máxima: ${num(conCarga(fin.grupos))} antes, ${num(conCarga(fusion.grupos))} después (la menor si coinciden todos los miembros que tienen el dato). Ids viejos descartados por coincidir con un grupo vivo: ${num(fusion.colisiones)}.`);
    const anchos = fusion.grupos.filter((g) => g.kwRango && g.kwRango[1] > 1.5 * g.kwRango[0]);
    L.push(`  Grupos juntados con una potencia DGT muy distinta entre miembros (el mayor kW más de 1,5 veces el menor): ${num(anchos.length)} de ${num(fusion.grupos.filter((g) => g.kwRango).length)} con rango de kW; la etiqueta de la página no enseña los kW de un grupo juntado con rango. Ejemplos: ${anchos.slice(0, 3).map((g) => `${g.marca} ${g.modelo} ${g.kwRango[0]}–${g.kwRango[1]} kW`).join("; ") || "ninguno"}.`);
    L.push(`  El grupo juntado lleva la autonomía MENOR y el consumo MAYOR de sus miembros (prudente), los años en unión, la suma de unidades y la potencia del miembro con más matriculaciones (con su rango si hay varias); batería y carga solo si coinciden en todos.`);
    L.push(`  Medida de la tolerancia (grupos que quedan; versiones del Tesla Model 3 en su año de matriculación con más opciones):`);
    for (const m of fusion.medida) L.push(`    ${pct(m.tol).padStart(4)}${m.tol === fusion.tol ? " (elegida)" : ""}: ${num(m.despues)} grupos · Model 3: ${m.tesla.versiones} versiones en ${m.tesla.anio ?? "—"}`);
    L.push(`  Los 10 modelos con más versiones, antes → después de juntar:`);
    for (const o of antesPorModelo.slice(0, 10)) L.push(`    ${o.nombre}: ${o.versiones} → ${despuesPorModelo.get(o.nombre)}`);
    L.push(`  Los 10 con más versiones después de juntar:`);
    for (const o of versionesPorModelo(fusion.grupos).slice(0, 10)) L.push(`    ${o.nombre}: ${o.versiones}`);
  }
  L.push("");
  L.push(`  Marcas: ${num(new Set(fin.grupos.map((g) => g.marca)).size)} · modelos (marca + modelo): ${num(new Set(fin.grupos.map((g) => `${g.marca}|${g.modelo}`)).size)}`);
  L.push(`  Se agrupan sin mirar los códigos de homologación (variante y versión de la DGT, sin el sufijo de revisión «(1A)»): dos tipos con los mismos kW, autonomía y consumo son un grupo.`);
  L.push(`  (TIPO_ITV viene relleno en ${num(acc.tipoItvLleno)} de las matriculaciones válidas; los códigos de homologación están en VARIANTE_ITV y VERSION_ITV.)`);
  const conDup = Object.entries(Object.groupBy(fin.grupos, (g) => `${g.marca}|${g.modelo}|${g.kw}|${g.km}`)).filter(([, v]) => v.length > 1);
  L.push(`  Grupos del mismo modelo con los mismos kW y autonomía, que solo se distinguen por el consumo: ${num(conDup.length)} (la página añade el consumo a la etiqueta)`);
  L.push("");
  L.push("Limpieza del modelo (reglas medidas sobre los datos)");
  L.push(`  1. Se quita la marca repetida al principio del modelo («TOYOTA C-HR» → «C-HR»): ${num(acc.prefijoMarca)} matriculaciones. Ejemplos:`);
  for (const [e, n] of [...acc.prefijoEjemplos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) L.push(`     ${e} (${num(n)})`);
  L.push("  2. Espacios normalizados y, si el texto viene todo en mayúsculas, «Model Y»: palabras de hasta 3 letras, o con cifras o puntos (BZ4X, EV3, ID.4), se dejan tal cual.");
  L.push("  3. Las rarezas se dejan como vienen (cortes a 22 caracteres, nombres de cliente, la versión dentro del modelo): no se inventan nombres.");
  L.push("");
  L.push("Nombres comerciales propios (datos/coches_propios.json)");
  L.push(`  Entradas aplicadas: ${num(cruce.propios)}; sin grupo (error): ${num(propiosRes.sinGrupo.length)}`);
  for (const g of fin.grupos.filter((x) => x.origen === "propio")) L.push(`  ${etiqueta(g)}`);
  for (const p of propiosRes.sinGrupo) L.push(`  SIN GRUPO: ${p.marca} ${p.modelo} ${p.kw} kW ${p.autonomiaKm ?? "sin km"} km`);
  L.push("");
  L.push("Cruce con Open EV Data (batería y carga aproximadas; Open EV Data no trae la potencia del motor, así que no se cruza por kW)");
  const resto = fin.grupos.length - cruce.propios;
  L.push(`  Grupos cruzados: ${num(resto)} sin nombre propio → una sola coincidencia ${num(cruce.unica)} · ambigua (varias baterías) ${num(cruce.ambigua)} · ninguna ${num(cruce.ninguna)}`);
  L.push(`  Con batería: ${num(cruce.conBateria + cruce.propios)} de ${num(fin.grupos.length)} (propios ${num(cruce.propios)} + aproximada ${num(cruce.conBateria)}); con carga: ${num(cruce.conCarga + cruce.propios)}`);
  if (cocientes?.n) L.push(`  Cociente consumo de Open EV (kWh/100 km × 10) ÷ WLTP de la DGT en pares sin ambigüedad de batería: n = ${num(cocientes.n)}, p5 ${num(cocientes.p5, 2)}, p25 ${num(cocientes.p25, 2)}, mediana ${num(cocientes.mediana, 2)}, p75 ${num(cocientes.p75, 2)}, p95 ${num(cocientes.p95, 2)}; banda aceptada ${BANDA_COCIENTE[0]} a ${BANDA_COCIENTE[1]}`);
  const peor = [...cruce.porMarca.entries()].filter(([, v]) => v.unica < v.total).sort((a, b) => (b[1].total - b[1].unica) - (a[1].total - a[1].unica)).slice(0, 10);
  L.push(`  Marcas con más grupos sin cruzar: ${peor.map(([m, v]) => `${m} ${v.total - v.unica}/${v.total}`).join(" · ")}`);
  L.push("");
  L.push("Tracción (4x4 = AWD, «Dual Motor», xDrive, 4MATIC, quattro, 4Motion, e-4ORCE; 4x2 = RWD, FWD, 2WD, sDrive, eDrive; si no se sabe, no se muestra: no se adivina)");
  L.push("  La DGT no tiene ningún campo de tracción en el diseño de registro; solo la dice a veces el texto del modelo.");
  const conT = fin.grupos.filter((g) => g.traccion);
  const porOrigen = (o) => conT.filter((g) => g._tracOrigen === o).length;
  L.push(`  Grupos con tracción: ${num(conT.length)} de ${num(fin.grupos.length)} (${num(100 * conT.length / fin.grupos.length, 1)} %): 4x4 ${num(conT.filter((g) => g.traccion === "4x4").length)}, 4x2 ${num(conT.filter((g) => g.traccion === "4x2").length)}`);
  L.push(`  Según el origen: texto del modelo de la DGT ${num(porOrigen("dgt"))} · lista propia ${num(porOrigen("propio"))} · Open EV Data (una sola coincidencia, todos los candidatos coinciden) ${num(porOrigen("openev"))}`);
  const sinT = Object.entries(Object.groupBy(fin.grupos.filter((g) => !g.traccion), (g) => g.marca)).sort((a, b) => b[1].length - a[1].length).slice(0, 10);
  L.push(`  Marcas con más grupos sin tracción: ${sinT.map(([m, v]) => `${m} ${v.length}`).join(" · ")}`);
  L.push("");
  L.push(`Potencia KW_ITV por marca (no es comparable entre marcas: algunas homologan la potencia máxima y otras la de 30 minutos)`);
  const porMarca = Object.entries(Object.groupBy(fin.grupos, (g) => g.marca)).map(([m, gs]) => {
    const ks = gs.map((g) => g.kw).sort((a, b) => a - b);
    return { m, n: gs.length, bajos: gs.filter((g) => g.kw < 60).length, mediana: ks[Math.floor(ks.length / 2)] };
  });
  L.push(`  Grupos con menos de 60 kW: ${num(porMarca.reduce((s, x) => s + x.bajos, 0))} de ${num(fin.grupos.length)}`);
  for (const x of porMarca.filter((y) => y.bajos > 0).sort((a, b) => b.bajos - a.bajos).slice(0, 15)) L.push(`    ${x.m}: ${x.bajos} de ${x.n} grupos con < 60 kW (mediana ${x.mediana} kW)`);
  L.push("");
  L.push("Ejemplos: Toyota y Tesla (tal como quedan; entre corchetes, los tipos ITV más frecuentes)");
  for (const g of fin.grupos.filter((x) => /^(toyota|tesla)$/i.test(x.marca))) L.push(`  ${etiqueta(g)} [${g._tipos.join(" | ")}]`);
  L.push("");
  L.push(`Fichero: ${num(bytes / 1024, 1)} KB · lectura y proceso en ${num(segundos, 0)} s.`);
  L.push("Se regenera a mano: node tools/matriculaciones.mjs (la caché de zips queda fuera del repo; --refrescar vuelve a bajarlos).");
  return L.join("\n") + "\n";
}

/** Lectura problemática → lista de problemas; vacía si todo parece sano. */
export function comprobarLectura({ gruposFinales, mesesLeidos, mesesEsperados }) {
  const p = [];
  if (gruposFinales < MIN_GRUPOS) p.push(`solo ${num(gruposFinales)} grupos (mínimo ${num(MIN_GRUPOS)})`);
  if (mesesLeidos < Math.ceil(mesesEsperados * MIN_MESES_FRACCION)) p.push(`solo ${mesesLeidos} de ${mesesEsperados} meses leídos (mínimo el ${MIN_MESES_FRACCION * 100} %)`);
  return p;
}

// ------------------------------------------------------------------------------------------------ línea de órdenes

const AYUDA = `Uso: node tools/matriculaciones.mjs [--cache carpeta] [--datos carpeta] [--desde AAAA-MM] [--hasta AAAA-MM] [--sin-red] [--refrescar] [--tipos] [--forzar]
Baja los microdatos mensuales de matriculaciones de la DGT (zips de unos 6 a 16 MB cada uno; unos 0,8 GB desde ${DESDE_DEFECTO}) a una caché fuera del repo
(por defecto %LOCALAPPDATA%\\ZClaude\\calculadora-consumo\\dgt-matriculaciones; con --cache, la carpeta que se dé) y escribe datos/vehiculos_es.json y
datos/vehiculos_es_informe.txt. Filtro: eléctrico de batería (BEV), turismo (COD_TIPO 40) y nuevo. Agrupa por marca + modelo limpio + kW + autonomía WLTP (a 5 km)
+ consumo WLTP y deja los grupos con al menos ${MIN_MATRICULACIONES} matriculaciones y ${AUTONOMIA_MIN_WLTP_KM} km WLTP de autonomía (los que no tienen dato de autonomía se quedan). Los meses que la DGT no publica (404) van al informe y no paran la ejecución.
--sin-red: no baja nada, usa lo que haya en la caché. --refrescar: vuelve a bajar los meses aunque estén en la caché. --tipos: deja en el JSON los códigos de homologación
(para depurar). --desde/--hasta: meses a leer (por defecto ${DESDE_DEFECTO} hasta el mes actual). Si la lectura parece rota (menos de ${MIN_GRUPOS} grupos, menos del 90 % de los meses,
o una entrada de coches_propios.json sin grupo) no escribe nada y sale con error, salvo --forzar. Cruza con datos/coches_propios.json (nombres comerciales) y
datos/coches.json (Open EV Data). Atribución en la página: ${ATRIBUCION}. Se regenera a mano; no hay tarea programada.`;

function leerArgumentos(argv) {
  const a = {};
  const conValor = ["cache", "datos", "desde", "hasta"];
  const banderas = ["sin-red", "refrescar", "tipos", "forzar", "ayuda"];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (!m || ![...conValor, ...banderas].includes(m[1])) throw new Error(`Opción desconocida: ${argv[i]}`);
    if (banderas.includes(m[1])) { a[m[1]] = true; continue; }
    if (i + 1 >= argv.length) throw new Error(`Falta el valor de --${m[1]}`);
    a[m[1]] = argv[++i];
  }
  return a;
}

function escribirAtomico(ruta, texto) {
  const tmp = `${ruta}.tmp`;
  writeFileSync(tmp, texto, "utf8");
  renameSync(tmp, ruta);
}

/** Baja en paralelo (4 a la vez) los meses que no están en la caché. → Map "AAAAMM" → "ok" | "cache" | "404" | "error: …" | "sin-red". */
async function asegurarMeses(meses, cache, { sinRed, refrescar }) {
  const estado = new Map();
  const pendientes = [];
  for (const [a, m] of meses) {
    const ruta = join(cache, nombreZip(a, m));
    if (!refrescar && existsSync(ruta) && esZip(ruta)) estado.set(claveMes(a, m), "cache");
    else if (sinRed) estado.set(claveMes(a, m), "sin-red");
    else pendientes.push([a, m]);
  }
  let k = 0, hechos = 0;
  const trabajador = async () => {
    while (k < pendientes.length) {
      const [a, m] = pendientes[k++];
      const r = await bajarMes(a, m, cache);
      estado.set(claveMes(a, m), r);
      hechos++;
      console.error(`· ${claveMes(a, m)}: ${r} (${hechos}/${pendientes.length})`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pendientes.length) }, trabajador));
  return estado;
}

async function leerMes(ruta, acc) {
  const e = entradasZip(ruta).find((x) => /\.txt$/i.test(x.nombre));
  if (!e) throw new Error("el zip no trae ningún .txt");
  for await (const l of lineas(flujoEntrada(ruta, e))) acumular(acc, l);
}

async function principal() {
  const a = leerArgumentos(process.argv.slice(2));
  if (a.ayuda) { console.log(AYUDA); return 0; }
  const t0 = Date.now();
  const aqui = dirname(fileURLToPath(import.meta.url));
  const datos = a.datos ?? join(aqui, "..", "datos");
  const cache = a.cache ?? cacheDefecto();
  mkdirSync(cache, { recursive: true });
  const leerJson = (f, defecto) => { try { return JSON.parse(readFileSync(join(datos, f), "utf8")); } catch { return defecto; } };
  const propios = leerJson("coches_propios.json", { coches: [] }).coches ?? [];
  const openEv = leerJson("coches.json", { coches: [] }).coches ?? [];

  const desde = a.desde ?? DESDE_DEFECTO, hasta = a.hasta ?? mesActual();
  const lista = mesesEntre(desde, hasta);
  console.error(`· ${lista.length} meses (${desde} a ${hasta}); caché: ${cache}`);
  const estado = await asegurarMeses(lista, cache, { sinRed: !!a["sin-red"], refrescar: !!a.refrescar });

  const acc = nuevoAcumulador();
  const meses = { desde, hasta, esperados: lista.length, leidos: [], faltan: [], futuros: [], error: [] };
  const ultimoDisponible = [...lista].reverse().find(([y, m]) => ["ok", "cache"].includes(estado.get(claveMes(y, m))));
  for (const [y, m] of lista) {
    const k = claveMes(y, m), st = estado.get(k);
    const mes = `${y}-${pad2(m)}`;
    if (st === "404" || st === "sin-red") { (ultimoDisponible && (y < ultimoDisponible[0] || (y === ultimoDisponible[0] && m < ultimoDisponible[1])) ? meses.faltan : meses.futuros).push(mes); continue; }
    if (st?.startsWith("error")) { meses.error.push({ mes, error: st }); continue; }
    try {
      const antes = acc.validos;
      await leerMes(join(cache, nombreZip(y, m)), acc);
      meses.leidos.push(mes);
      console.error(`· ${mes}: ${num(acc.validos - antes)} turismos BEV nuevos (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    } catch (e) { meses.error.push({ mes, error: e.message }); }
  }
  // los meses que quedan después del último publicado no cuentan como «faltan» ni como esperados
  const esperados = meses.esperados - meses.futuros.length;
  const fin0 = finalizarGrupos(acc);
  const wltp = filtrarWltp(fin0.grupos, propios);
  const fin = { ...fin0, grupos: wltp.grupos };
  fin.grupos.sort((a, b) => a.marca.localeCompare(b.marca, "es") || a.modelo.localeCompare(b.modelo, "es") || a.kw - b.kw || a.km - b.km || a.wh - b.wh);
  const propiosRes = aplicarPropios(fin.grupos, propios);
  propiosRes.sinGrupo.push(...wltp.sinGrupo);
  const cocientes = medirCocientes(fin.grupos.filter((g) => g.origen !== "propio"), openEv);
  const cruce = cruzarGrupos(fin.grupos, openEv);
  // versiones casi iguales del mismo modelo se juntan (el informe cuenta antes y después; `fin` queda con los grupos de antes, `fusion.grupos` con los de después)
  const fusion = fusionarGrupos(fin.grupos);
  fusion.tol = TOLERANCIA_FUSION;
  fusion.medida = [0, 0.02, TOLERANCIA_FUSION, 0.05].map((tol) => { const f = fusionarGrupos(fin.grupos, { tol }); return { tol, despues: f.despues, tesla: maxVersionesEnUnAnio(f.grupos, "Tesla", "Model 3") }; });
  const gruposFinales = fusion.grupos;
  const generado = new Date().toISOString().slice(0, 10);
  const datosHasta = meses.leidos.at(-1) ?? null;
  const meta = {
    fuente: FUENTE, url: URL_FUENTE, licencia: LICENCIA, atribucion: ATRIBUCION,
    cruceBateriaCarga: "Open EV Data (https://github.com/KilowattApp/open-ev-data), MIT; aproximado (origen = openev)",
    desde, datosHasta, mesesSinDatos: [...meses.faltan], generado, minimoMatriculaciones: MIN_MATRICULACIONES, autonomiaMinimaKm: AUTONOMIA_MIN_WLTP_KM, wltpCompleta: "todos los grupos llevan km y wh; los completados a mano llevan fuenteWltp (URL del fabricante)",
    fusion: `versiones casi iguales del mismo modelo juntadas (misma tracción, consumo y autonomía WLTP a menos del ${TOLERANCIA_FUSION * 100} %; km = la menor, wh = el mayor, kmMax y kwRango si difieren); idsFusionados: id viejo → id nuevo`,
    idsFusionados: fusion.idsFusionados,
    campos: "marca, modelo (limpio), kw (KW_ITV), km (autonomía WLTP a 5 km), wh (consumo WLTP, Wh/km), anios (de matriculación), n (matriculaciones desde 2020); opcionales: traccion (4x4 | 4x2, solo si se sabe), version (nombre comercial propio), acabados, kmMax y kwRango (grupos juntados), bateriaKwh, cargaMaxKw, origen (propio | openev), fecha. El id de un grupo no se guarda: es idGrupo() de js/coches.js sobre marca, modelo, kw, km y wh",
  };
  const problemas = comprobarLectura({ gruposFinales: gruposFinales.length, mesesLeidos: meses.leidos.length, mesesEsperados: esperados });
  if (propiosRes.sinGrupo.length) problemas.push(`${propiosRes.sinGrupo.length} entrada(s) de coches_propios.json sin grupo: ${propiosRes.sinGrupo.map((p) => `${p.marca} ${p.modelo} ${p.kw} kW ${p.autonomiaKm} km`).join("; ")}`);
  const sinWltp = gruposFinales.filter((g) => g.km == null || g.wh == null);
  if (sinWltp.length) problemas.push(`${sinWltp.length} grupo(s) sin autonomía o consumo WLTP en la lista final: ${sinWltp.slice(0, 5).map((g) => `${g.marca} ${g.modelo}`).join(", ")}`);
  problemas.push(...comprobarIdsFusionados(gruposFinales, fusion.idsFusionados));
  const repetidos = idsRepetidos(gruposFinales);
  if (repetidos.length) problemas.push(`${repetidos.length} id(s) de grupo repetidos: ${repetidos.slice(0, 5).join(", ")}`);
  const salida = textoVehiculos(meta, gruposFinales, { tipos: !!a.tipos });
  const informe = informeVehiculos({ meta, meses: { ...meses, esperados }, acc, fin, wltp, propiosRes, cruce: { ...cruce, propios: fin.grupos.filter((g) => g.origen === "propio").length }, cocientes, bytes: Buffer.byteLength(salida), segundos: (Date.now() - t0) / 1000, fusion });
  if (problemas.length && !a.forzar) {
    console.error(`Lectura sospechosa, no se escribe nada (usa --forzar para saltarlo):\n  - ${problemas.join("\n  - ")}`);
    return 1;
  }
  if (!existsSync(datos)) mkdirSync(datos, { recursive: true });
  escribirAtomico(join(datos, "vehiculos_es.json"), salida);
  escribirAtomico(join(datos, "vehiculos_es_informe.txt"), informe);
  console.log(`vehiculos_es.json: ${num(gruposFinales.length)} grupos (${num(Buffer.byteLength(salida) / 1024)} KB) · ${meses.leidos.length} meses · informe en vehiculos_es_informe.txt · ${num((Date.now() - t0) / 1000)} s`);
  for (const p of problemas) console.error(`AVISO: ${p}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().then((c) => { process.exitCode = c; }, (e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
}
