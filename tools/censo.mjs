#!/usr/bin/env node
// Censo oficial de puntos de recarga de España (DGT / MITECO) → datos/censo.json + informe de diferencias con la lista revisada.
// Línea de órdenes en Node ≥ 24; no corre en el navegador y no tiene dependencias.
//
//   node tools/censo.mjs [--fichero censo.xml[.gz]] [--url URL] [--datos carpeta] [--forzar] [--ayuda]
//
// Nunca toca datos/cargadores.json (la lista revisada manda): escribe datos/censo.json y datos/censo_informe.txt.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { distanciaKm } from "../js/carga.js";
import { indexarOperadores, casarOperador, normalizar, PREFIJO_ID_CENSO } from "../js/censo.js";

export const URL_DGT = "https://nap.dgt.es/datex2/v3/miterd/EnergyInfrastructureTablePublication/electrolineras.xml";
export const LICENCIA = "Creative Commons Attribution 4.0 (MITECO); DGT: licencia gratuita, condiciones en https://www.dgt.es/contenido/aviso-legal/";

export const POTENCIA_MIN_KW = 50;      // nunca menos de 50 kW (regla del usuario)
export const RADIO_FUSION_M = 100;      // dos instalaciones del mismo operador a ≤ 100 m son una estación (un aparcamiento registrado en varias)
export const RADIO_REVISADA_M = 150;    // una estación a ≤ 150 m de un sitio de cargadores.json se excluye: ahí manda la lista revisada
export const RADIO_CASA_M = 300;        // «está en el censo» = mismo operador a ≤ 300 m (criterio del estudio)
export const RADIO_RUTA_KM = 3;         // «altas cerca de nuestras rutas» = a ≤ 3 km de la ruta (RADIO_CARGADOR_KM de la app)
const ESPANA = { latMin: 27, latMax: 44.5, lonMin: -19, lonMax: 5 }; // Canarias y Baleares incluidas; fuera de aquí, dato roto

// ------------------------------------------------------------------------------------------------ lectura del DATEX II

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodificar = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});
const limpio = (s) => decodificar(s ?? "").replace(/\s+/g, " ").trim();
// El prefijo del espacio de nombres (egi:, fac:, com:…) no se da por fijo
const P = "(?:[\\w.-]+:)?";
const reValor = new RegExp(`<${P}values>\\s*<${P}value[^>]*>([^<]*)<`);
const reNombre = new RegExp(`<${P}name>\\s*${reValor.source}`);

/** Primer valor de texto de un `<name><values><value>` dentro de `trozo` (o ""). */
const nombreEn = (trozo) => limpio(reNombre.exec(trozo)?.[1]);
const etiqueta = (trozo, nombre) => {
  const m = new RegExp(`<${P}${nombre}>([^<]*)<`).exec(trozo);
  return m ? limpio(m[1]) : "";
};

/** Instalación (`energyInfrastructureSite`) → { id, nombre, municipio, direccion, lat, lon, codOp, nomOp, actualizado, conectores: [{ punto, ccs, dc, kw }] }. */
export function leerInstalacion(bloque) {
  const id = new RegExp(`^<${P}energyInfrastructureSite\\b[^>]*\\bid="([^"]*)"`).exec(bloque)?.[1] ?? "";
  const corte = Math.min(...["operator", "energyInfrastructureStation", "refillPoint"].map((t) => {
    const i = bloque.search(new RegExp(`<${P}${t}\\b`));
    return i < 0 ? Infinity : i;
  }));
  const cabecera = bloque.slice(0, corte === Infinity ? bloque.length : corte);
  const op = new RegExp(`<${P}operator\\b([^>]*)>([\\s\\S]*?)</${P}operator>`).exec(bloque);
  const lineas = [...bloque.matchAll(new RegExp(`<${P}value[^>]*>\\s*(Direcci[oó]n|Municipio|Provincia):\\s*([^<]*)<`, "g"))];
  const linea = (k) => limpio(lineas.find((m) => m[1].startsWith(k))?.[2]);
  const conectores = [];
  for (const trozo of bloque.split(new RegExp(`<${P}refillPoint\\b`)).slice(1)) {
    const punto = nombreEn(trozo) || /\bid="([^"]*)"/.exec(trozo)?.[1] || `${id}#${conectores.length}`;
    for (const m of trozo.matchAll(new RegExp(`<${P}connector>([\\s\\S]*?)</${P}connector>`, "g"))) {
      const tipo = etiqueta(m[1], "connectorType").toLowerCase();
      const modo = etiqueta(m[1], "chargingMode").toLowerCase();
      const w = Number(etiqueta(m[1], "maxPowerAtSocket"));
      conectores.push({ punto, ccs: /t2combo|combo2/.test(tipo), dc: modo.includes("dc"), kw: Number.isFinite(w) ? w / 1000 : null });
    }
  }
  return {
    id, nombre: nombreEn(cabecera), municipio: linea("Municipio"), direccion: linea("Direcci"),
    lat: Number(etiqueta(bloque, "latitude")), lon: Number(etiqueta(bloque, "longitude")),
    codOp: /\bid="([^"]*)"/.exec(op?.[1] ?? "")?.[1]?.trim() ?? "", nomOp: op ? nombreEn(op[2]) : "", actualizado: etiqueta(bloque, "lastUpdated").slice(0, 10), conectores,
  };
}

/** Todo el DATEX II → { publicado, version, instalaciones[] }. Corta por instalación (sin cargar un DOM de 84 MB). */
export function leerDatex(xml) {
  const instalaciones = [];
  const re = new RegExp(`<${P}energyInfrastructureSite\\b[\\s\\S]*?</${P}energyInfrastructureSite>`, "g");
  for (const m of xml.matchAll(re)) instalaciones.push(leerInstalacion(m[0]));
  return {
    publicado: etiqueta(xml.slice(0, 4000), "publicationTime"),
    version: new RegExp(`<${P}energyInfrastructureTable\\b[^>]*\\bversion="([^"]*)"`).exec(xml.slice(0, 6000))?.[1] ?? "",
    instalaciones,
  };
}

// ------------------------------------------------------------------------------------------------ estaciones

const kwRedondeado = (x) => Math.round(x * 10) / 10;
const esCcsRapido = (c) => c.ccs && c.dc && typeof c.kw === "number" && c.kw >= POTENCIA_MIN_KW;
const dentroDeEspana = (i) => Number.isFinite(i.lat) && Number.isFinite(i.lon)
  && i.lat >= ESPANA.latMin && i.lat <= ESPANA.latMax && i.lon >= ESPANA.lonMin && i.lon <= ESPANA.lonMax;
const metros = (a, b) => distanciaKm(a.lat, a.lon, b.lat, b.lon) * 1000;

/** Nombre corto: «Municipio, nombre del sitio»; si el nombre del sitio no dice nada (un código o vacío), «Municipio, dirección». */
export function nombreCorto(i) {
  // Nombres y direcciones de la fuente vienen a veces como «calle, número, 09340 Lerma, Burgos, Spain» (cortados): se queda lo anterior al código postal
  const sinPostal = (s) => s.split(/,?\s*\b\d{5}\b/)[0].replace(/,?\s*Spain$/i, "").trim();
  const n = sinPostal(i.nombre.replace(/^ES[*_-]\S+\s*/i, ""));
  const util = /\p{L}{3}/u.test(n) && !/^[\p{L}\d]{10,}$/u.test(n) && !/^[\d\s*_./-]+$/.test(n);
  const base = util ? n : sinPostal(i.direccion) || i.direccion;
  // «Rozas de Madrid, Las» → «Las Rozas de Madrid» (así viene en el censo)
  const mun = i.municipio.replace(/^(.+), (El|La|Las|Los|Els|Les|O|A|Os|As|L')$/i, (_, x, art) => (art.endsWith("'") ? `${art}${x}` : `${art} ${x}`));
  const texto = !mun || normalizar(base).startsWith(normalizar(mun)) ? base : `${mun}, ${base}`;
  const t = (texto || mun || `Instalación ${i.id}`).replace(/\s+/g, " ").replace(/[\s,.-]+$/, "").trim();
  return t.length > 64 ? `${t.slice(0, 63).trimEnd()}…` : t;
}

/**
 * Estaciones rápidas: las instalaciones con al menos un conector CCS (combo, continua) de ≥ 50 kW. Regla de agrupación (la del estudio):
 *   1. una instalación (código de la fuente) = una estación;
 *   2. las instalaciones del MISMO operador (su código ES*XXX; sin código, su nombre) a ≤ 100 m entre sí se unen (single linkage): es un
 *      mismo aparcamiento dado de alta en varias instalaciones (p. ej. Wenea El Lagar: 4 × 100 kW y 5 × 360 kW);
 *   3. de la estación unida: id = el código menor, posición = media de sus conectores CCS rápidos, potencia = la máxima, tomas = los
 *      puntos de recarga distintos con algún CCS rápido, fecha = la más reciente.
 * Fuera quedan los conectores de < 50 kW, los de alterna, CHAdeMO y los de continua «Tipo 2» (no CCS). Devuelve { estaciones, descartadas }.
 */
export function agruparEstaciones(instalaciones) {
  const descartadas = { sinCoordenadas: 0, dcTipo2Rapido: 0 };
  const bases = [];
  for (const i of instalaciones) {
    const rapidos = i.conectores.filter(esCcsRapido);
    if (!rapidos.length) {
      if (i.conectores.some((c) => !c.ccs && c.dc && typeof c.kw === "number" && c.kw >= POTENCIA_MIN_KW)) descartadas.dcTipo2Rapido++;
      continue;
    }
    if (!dentroDeEspana(i)) { descartadas.sinCoordenadas++; continue; }
    bases.push({ ...i, rapidos, grupo: (i.codOp || i.nomOp || "?").toUpperCase() });
  }
  // Unión de instalaciones del mismo operador a ≤ RADIO_FUSION_M (rejilla de ~0,002° para no comparar todas con todas)
  const padre = bases.map((_, k) => k);
  const raiz = (k) => { while (padre[k] !== k) { padre[k] = padre[padre[k]]; k = padre[k]; } return k; };
  const celdas = new Map();
  bases.forEach((b, k) => {
    const clave = `${Math.round(b.lat / 0.002)}|${Math.round(b.lon / 0.002)}|${b.grupo}`;
    (celdas.get(clave) ?? celdas.set(clave, []).get(clave)).push(k);
  });
  bases.forEach((b, k) => {
    const cx = Math.round(b.lat / 0.002);
    const cy = Math.round(b.lon / 0.002);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of celdas.get(`${cx + dx}|${cy + dy}|${b.grupo}`) ?? []) {
          if (j > k && metros(b, bases[j]) <= RADIO_FUSION_M) padre[raiz(j)] = raiz(k);
        }
      }
    }
  });
  const grupos = new Map();
  bases.forEach((b, k) => (grupos.get(raiz(k)) ?? grupos.set(raiz(k), []).get(raiz(k))).push(b));
  const estaciones = [];
  for (const miembros of grupos.values()) {
    const conectores = miembros.flatMap((m) => m.rapidos.map(() => m));
    const lat = conectores.reduce((s, m) => s + m.lat, 0) / conectores.length;
    const lon = conectores.reduce((s, m) => s + m.lon, 0) / conectores.length;
    const ids = miembros.map((m) => m.id).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const principal = [...miembros].sort((a, b) => b.rapidos.length - a.rapidos.length || a.id.localeCompare(b.id, "en", { numeric: true }))[0];
    estaciones.push({
      codigo: ids[0], instalaciones: ids, nombre: nombreCorto(principal), codOp: principal.codOp, nomOp: principal.nomOp,
      lat, lon, potenciaKw: kwRedondeado(Math.max(...miembros.flatMap((m) => m.rapidos.map((c) => c.kw)))),
      tomasCc: new Set(miembros.flatMap((m) => m.rapidos.map((c) => `${m.id}|${c.punto}`))).size,
      conectoresCc: miembros.reduce((s, m) => s + m.rapidos.length, 0),
      actualizado: miembros.map((m) => m.actualizado).filter(Boolean).sort().at(-1) ?? null,
    });
  }
  return { estaciones: estaciones.sort((a, b) => a.codigo.localeCompare(b.codigo, "en", { numeric: true })), descartadas };
}

/** Pone a cada estación nuestra marca (por código de operador y, si no, por nombre) o, si no casa, el nombre de la fuente. */
export function casarEstaciones(estaciones, indice) {
  return estaciones.map((e) => {
    const op = casarOperador(e.codOp, e.nomOp, indice);
    return { ...e, marca: op?.marca ?? (e.nomOp || e.codOp || "Sin operador"), casada: Boolean(op), inferido: Boolean(op?.inferido) };
  });
}

// ------------------------------------------------------------------------------------------------ cotejo con la lista revisada

/** Estaciones que quedan en el censo y las excluidas por estar a ≤ 150 m de un sitio de la lista revisada. */
export function excluirRevisadas(estaciones, revisados) {
  const fuera = [];
  const quedan = [];
  for (const e of estaciones) {
    const r = revisados.find((c) => metros(e, c) <= RADIO_REVISADA_M);
    if (r) fuera.push({ estacion: e, revisado: r }); else quedan.push(e);
  }
  return { quedan, fuera };
}

export function filaCenso(e) {
  const f = { id: `${PREFIJO_ID_CENSO}${e.codigo}`, nombre: e.nombre, operador: e.marca };
  f.lat = Math.round(e.lat * 1e5) / 1e5;
  f.lon = Math.round(e.lon * 1e5) / 1e5;
  f.potenciaKw = e.potenciaKw;
  f.tomasCc = e.tomasCc;
  if (e.actualizado) f.actualizado = e.actualizado;
  return f;
}

/** Fichero compacto: cabecera y una estación por línea. */
export function textoCenso(meta, filas) {
  const cab = JSON.stringify(meta).slice(1, -1);
  return `{${cab},"estaciones":[\n${filas.map((f) => JSON.stringify(f)).join(",\n")}\n]}\n`;
}

// ------------------------------------------------------------------------------------------------ informe

const num = (x, d = 0) => Number(x).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
const tomas = (n) => `${n} ${n === 1 ? "toma" : "tomas"}`;
const dist = (m) => (m >= 1000 ? `${num(m / 1000, 1)} km` : `${Math.round(m)} m`);

function distanciaASegmento(p, a, b) {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const px = p.lon * k; const py = p.lat; const ax = a.lon * k; const ay = a.lat; const bx = b.lon * k; const by = b.lat;
  const dx = bx - ax; const dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return distanciaKm(p.lat, p.lon, ay + t * dy, (ax + t * dx) / k);
}

/**
 * Informe de diferencias (texto) entre el censo y la lista revisada. `estaciones` = todas las estaciones rápidas casadas (antes de excluir).
 * Altas cerca de nuestras rutas: la ruta se toma como la línea quebrada por los sitios de la lista revisada de norte a sur (hoy, Bilbao-Madrid
 * por la A-1); alta = estación del censo que NO está a ≤ 150 m de un sitio revisado y queda a ≤ 3 km de esa línea.
 */
export function informeDiferencias({ censo, estaciones, descartadas, revisados, resultado, previo, avisos = [], hoy = new Date().toISOString().slice(0, 10) }) {
  const L = [];
  const fuera = resultado.fuera;
  const sinCasar = estaciones.filter((e) => !e.casada);
  const ops = new Map();
  for (const e of sinCasar) {
    const k = `${e.codOp || "-"} ${e.nomOp}`;
    ops.set(k, (ops.get(k) ?? 0) + 1);
  }
  L.push(`INFORME DE DIFERENCIAS · censo oficial de puntos de recarga frente a la lista revisada (cargadores.json) · ${hoy}`);
  L.push(`Fuente: ${censo.fuente} · publicado ${censo.publicado || "sin fecha"} · versión ${censo.version || "-"}`);
  L.push("cargadores.json no se ha tocado: este informe es para revisar a mano.");
  L.push("");
  L.push("CIFRAS");
  L.push(`  Instalaciones leídas: ${num(censo.instalaciones)} · estaciones con CCS ≥ ${POTENCIA_MIN_KW} kW: ${num(estaciones.length)} (en censo.json: ${num(resultado.quedan.length)}; excluidas por estar a ≤ ${RADIO_REVISADA_M} m de un sitio revisado: ${num(fuera.length)}).`);
  L.push(`  Operadores sin casar: ${num(ops.size)} operadores en ${num(sinCasar.length)} estaciones (${num((100 * sinCasar.length) / Math.max(1, estaciones.length), 1)} %); esas estaciones no valen con ninguna forma de pago.`);
  for (const [k, n] of [...ops].sort((a, b) => b[1] - a[1]).slice(0, 8)) L.push(`    ${num(n).padStart(4)}  ${k}`);
  const inf = estaciones.filter((e) => e.inferido).length;
  L.push(`  Casadas por inferencia (Charging Together → Iberdrola | bp pulse; Punto Recargas → Powerdot): ${num(inf)} estaciones.`);
  L.push(`  Descartadas: ${descartadas.sinCoordenadas} sin coordenadas en España; ${descartadas.dcTipo2Rapido} instalaciones con continua «Tipo 2» ≥ ${POTENCIA_MIN_KW} kW y ningún CCS (no cuentan).`);
  if (previo != null) L.push(`  Estaciones en el censo.json anterior: ${num(previo)} (ahora ${num(resultado.quedan.length)}).`);
  for (const a of avisos) L.push(`  AVISO: ${a}`);
  L.push("");
  L.push(`SITIOS REVISADOS (${revisados.length}) · «en el censo» = estación del mismo operador a ≤ ${RADIO_CASA_M} m · kW y tomas: nuestros → censo`);
  let enCenso = 0;
  const dif = { kw: 0, tomas: 0 };
  for (const r of revisados) {
    const mismo = estaciones.filter((e) => e.marca === r.operador).map((e) => ({ e, m: metros(e, r) })).sort((a, b) => a.m - b.m)[0];
    const cualquiera = estaciones.map((e) => ({ e, m: metros(e, r) })).sort((a, b) => a.m - b.m)[0];
    if (mismo && mismo.m <= RADIO_CASA_M) {
      enCenso++;
      if (mismo.e.potenciaKw !== r.potenciaKw) dif.kw++;
      if (mismo.e.tomasCc !== r.tomasCc) dif.tomas++;
      L.push(`  SÍ  ${r.id.padEnd(26)} ${dist(mismo.m).padStart(7)} · ${r.potenciaKw} → ${mismo.e.potenciaKw} kW${mismo.e.potenciaKw === r.potenciaKw ? "" : " (≠)"} · ${r.tomasCc} → ${tomas(mismo.e.tomasCc)}${mismo.e.tomasCc === r.tomasCc ? "" : " (≠)"} · dato de ${mismo.e.actualizado ?? "?"}`);
    } else {
      const otro = cualquiera ? ` · lo más cercano: ${cualquiera.e.marca} a ${dist(cualquiera.m)}` : "";
      const prop = mismo ? ` · ${r.operador} más cercano a ${dist(mismo.m)}` : "";
      L.push(`  NO  ${r.id.padEnd(26)} ${r.operador}, ${r.potenciaKw} kW, ${tomas(r.tomasCc)}${otro}${prop}`);
    }
  }
  L.push(`  En el censo: ${enCenso} de ${revisados.length} · distinta potencia: ${dif.kw} · distintas tomas: ${dif.tomas}.`);
  // Repetidas: del censo a ≤ 300 m de un sitio revisado pero a más de 150 m (no se excluyen, pueden salir duplicadas)
  const dup = [];
  for (const e of resultado.quedan) {
    const r = revisados.find((c) => metros(e, c) <= RADIO_CASA_M && c.operador === e.marca);
    if (r) dup.push(`${e.nombre} (${e.marca}) a ${dist(metros(e, r))} de ${r.id}`);
  }
  if (dup.length) { L.push(`  Posibles duplicados (mismo operador a ${RADIO_REVISADA_M}-${RADIO_CASA_M} m de un sitio revisado, no excluidos): ${dup.length}`); for (const d of dup) L.push(`    ${d}`); }
  L.push("");
  const linea = [...revisados].sort((a, b) => b.lat - a.lat);
  const altas = resultado.quedan.map((e) => ({ e, d: Math.min(...linea.slice(0, -1).map((_, k) => distanciaASegmento(e, linea[k], linea[k + 1]))) }))
    .filter((x) => x.d <= RADIO_RUTA_KM).sort((a, b) => b.e.lat - a.e.lat);
  L.push(`ALTAS CERCA DE NUESTRAS RUTAS (≤ ${RADIO_RUTA_KM} km de la línea por los sitios revisados, de norte a sur): ${altas.length}`);
  const porOp = new Map();
  for (const x of altas) porOp.set(x.e.marca, (porOp.get(x.e.marca) ?? 0) + 1);
  L.push(`  Por operador: ${[...porOp].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(" · ") || "ninguno"}`);
  for (const x of [...altas].sort((a, b) => b.e.potenciaKw - a.e.potenciaKw || a.d - b.d).slice(0, 12)) L.push(`  ${x.e.nombre} (${x.e.marca}) · ${x.e.potenciaKw} kW · ${tomas(x.e.tomasCc)} · a ${num(x.d, 1)} km de la ruta · dato de ${x.e.actualizado ?? "?"}`);
  if (altas.length > 12) L.push(`  … y ${altas.length - 12} más (arriba, las 12 más potentes).`);
  return `${L.join("\n")}\n`;
}

// ------------------------------------------------------------------------------------------------ comprobaciones

/** Problemas que hacen sospechosa una descarga (lista vacía = buena). `min*` y `ahoraMs` se pueden bajar en las pruebas. */
export function comprobarDescarga({ censo, estaciones, previo, minInstalaciones = 12000, minEstaciones = 3000, ahoraMs = Date.now() }) {
  const p = [];
  if (!censo.instalaciones) p.push("el fichero no tiene ninguna instalación");
  else if (censo.instalaciones < minInstalaciones) p.push(`solo ${censo.instalaciones} instalaciones (se esperan ≥ ${minInstalaciones})`);
  if (estaciones < minEstaciones) p.push(`solo ${estaciones} estaciones rápidas (se esperan ≥ ${minEstaciones})`);
  const t = Date.parse(censo.publicado);
  if (!Number.isFinite(t)) p.push("el fichero no trae fecha de publicación");
  else if (ahoraMs - t > 3 * 86_400_000) p.push(`publicado el ${censo.publicado}: hace más de 3 días`);
  if (previo && estaciones < previo * 0.9) p.push(`${estaciones} estaciones frente a ${previo} del censo anterior: cae más de un 10 %`);
  return p;
}

// ------------------------------------------------------------------------------------------------ proceso entero

/**
 * Del texto del DATEX II a { texto (censo.json), informe, resultado, problemas }. Puro (sin red ni disco): lo usan la línea de órdenes y las pruebas.
 *   revisados  datos/cargadores.json · operadores  datos/operadores.json · previo  nº de estaciones del censo.json anterior (o null)
 */
export function procesarCenso(xml, { revisados, operadores, previo = null, ahoraMs = Date.now(), minimos = {}, hoy } = {}) {
  const indice = indexarOperadores(operadores);
  const leido = leerDatex(xml);
  const { estaciones: crudas, descartadas } = agruparEstaciones(leido.instalaciones);
  const estaciones = casarEstaciones(crudas, indice);
  const resultado = excluirRevisadas(estaciones, revisados);
  const censo = { fuente: URL_DGT, publicado: leido.publicado, version: leido.version, instalaciones: leido.instalaciones.length };
  const problemas = comprobarDescarga({ censo, estaciones: estaciones.length, previo, ahoraMs, ...minimos });
  const meta = {
    fuente: "Punto de Acceso Nacional de la DGT (datos del MITECO)", url: URL_DGT, licencia: LICENCIA,
    publicado: leido.publicado, version: leido.version, generado: (hoy ?? new Date(ahoraMs).toISOString().slice(0, 10)),
    nota: `Estaciones con al menos un CCS de ≥ ${POTENCIA_MIN_KW} kW; sin las que están a ≤ ${RADIO_REVISADA_M} m de un sitio de cargadores.json. Sin revisar; sin precios.`,
  };
  const filas = resultado.quedan.map(filaCenso);
  return {
    texto: textoCenso(meta, filas), filas, resultado, estaciones, problemas, censo,
    informe: informeDiferencias({ censo, estaciones, descartadas, revisados, resultado, previo, avisos: problemas, hoy }),
  };
}

// ------------------------------------------------------------------------------------------------ línea de órdenes

const AYUDA = `Uso: node tools/censo.mjs [--fichero censo.xml[.gz]] [--url ${URL_DGT}] [--datos carpeta] [--forzar]
Baja el censo oficial de puntos de recarga (DATEX II de la DGT, el mismo de MITECO; sin registro) o lee un fichero local con --fichero (acepta .gz),
y escribe en la carpeta de datos (por defecto, datos/ de la calculadora):
  censo.json          estaciones con al menos un CCS de ≥ ${POTENCIA_MIN_KW} kW, sin las que están a ≤ ${RADIO_REVISADA_M} m de un sitio de cargadores.json
  censo_informe.txt   informe de diferencias con la lista revisada (cifras, sitios revisados, operadores sin casar, altas cerca de la ruta)
Nunca modifica cargadores.json ni operadores.json (la lista revisada manda). Si la descarga parece rota (pocas instalaciones, fecha vieja,
caída de más del 10 % frente al censo.json anterior) no escribe nada y sale con error, salvo --forzar.`;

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

const aTexto = (buf) => (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString("utf8");

async function descargar(url) {
  const r = await fetch(url, { headers: { "User-Agent": "calculadora-consumo-censo" }, signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return aTexto(Buffer.from(await r.arrayBuffer())); // fetch ya descomprime el gzip del transporte
}

function escribirAtomico(ruta, texto) {
  const tmp = `${ruta}.tmp`;
  writeFileSync(tmp, texto);
  renameSync(tmp, ruta);
}

async function principal() {
  const a = leerArgumentos(process.argv.slice(2));
  if (a.ayuda) { console.log(AYUDA); return 0; }
  const aqui = dirname(fileURLToPath(import.meta.url));
  const datos = a.datos ?? join(aqui, "..", "datos");
  const leerJson = (f) => JSON.parse(readFileSync(join(datos, f), "utf8"));
  const revisados = leerJson("cargadores.json");
  const operadores = leerJson("operadores.json");
  let previo = null;
  try { previo = leerJson("censo.json").estaciones.length; } catch { /* sin censo anterior */ }

  const t0 = Date.now();
  const xml = a.fichero ? aTexto(readFileSync(a.fichero)) : await descargar(a.url ?? URL_DGT);
  console.error(`· ${a.fichero ?? a.url ?? URL_DGT}: ${num(xml.length / 1e6, 1)} MB leídos en ${num((Date.now() - t0) / 1000, 1)} s`);
  const r = procesarCenso(xml, { revisados, operadores, previo });
  if (r.problemas.length && !a.forzar) {
    console.error(`Descarga sospechosa, no se escribe nada (usa --forzar para saltarlo):\n  - ${r.problemas.join("\n  - ")}`);
    return 1;
  }
  if (!existsSync(datos)) mkdirSync(datos, { recursive: true });
  escribirAtomico(join(datos, "censo.json"), r.texto);
  escribirAtomico(join(datos, "censo_informe.txt"), r.informe);
  console.log(`censo.json: ${num(r.filas.length)} estaciones (${num(Buffer.byteLength(r.texto) / 1024)} KB) · informe en censo_informe.txt · ${num((Date.now() - t0) / 1000, 1)} s`);
  for (const p of r.problemas) console.error(`AVISO: ${p}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().then((c) => { process.exitCode = c; }, (e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
}
