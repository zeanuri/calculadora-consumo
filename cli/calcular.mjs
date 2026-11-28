#!/usr/bin/env node
// Línea de órdenes de la Calculadora de Consumo: el mismo cálculo que la página, en Node ≥ 24.
//
//   node cli/calcular.mjs --origen "43.263,-2.935" --destino "42.340,-3.704" --salida "2026-12-01 08:00"
//        [--por "lat,lon[,nombre]"]... [--vuelta "2026-12-01 17:00"] [--soc 95] [--modo ahorro|normal|rapido | --crucero 120]
//        [--ocupantes 0] [--equipaje 50] [--minimo 0] [--factor 1] [--ajuste 1] [--bateria 72] [--carga-max 150] [--marca M] [--modelo M] [--version V] [--coche "nombre"] [--tramos fichero.json]
//        [--planificar [--pago directo|toyota_go|toyota_active|toyota_activeplus|zunder_app|tesla_app]]
//
// Imprime el resumen de cada trayecto. Con --tramos vuelca los tramos y la meteo usada en cada uno
// (para compararlos con el prototipo de Python). Las horas son de Madrid. Un punto puede llevar un nombre
// detrás de las coordenadas: "43.263,-2.935,Bilbao". --por (hasta 2 veces) añade puntos intermedios: solo afectan a la ida,
// en el orden en que se escriben.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { calcularViaje, cargarDatosCarga, planificarViaje } from "../js/calculo.js";
import { PAGOS, PAGO_DEFECTO } from "../js/contrato.js";
import { parametros, MODOS } from "../js/motor.js";
import { validarNumeros, errorIdentidad, nombreCoche, aplicarCoche, cocheDefecto, LIMITES, limpiarTexto, TEXTO_MAX, AJUSTES, AJUSTE_DEFECTO, ajusteValido, factorUsado } from "../js/coche.js";
import { instanteMadrid } from "../js/meteo.js";
import { MAX_POR } from "../js/ruta.js";
import {
  textosTrayecto, tablaDetalle, definicionVeredicto, lineaPeso, textoModo, numero, NB, NOTA_CONSUMO, textoCoche,
  tituloTrayecto, textosPlan, nombrePago, NOTA_PLAN, NOTA_CENSO, AVISO_SIN_CENSO, usaCenso,
} from "../js/vista.js";

const AYUDA = `Uso: node cli/calcular.mjs --origen "lat,lon[,nombre]" --destino "lat,lon[,nombre]" --salida "AAAA-MM-DD HH:MM"
       [--por "lat,lon[,nombre]"] [--por "lat,lon[,nombre]"] [--vuelta "AAAA-MM-DD HH:MM"] [--soc 95]
       [--modo ahorro|normal|rapido] [--crucero 120] [--ocupantes 0] [--equipaje 50] [--minimo 0] [--factor 1] [--ajuste 1] [--tramos fichero.json]
       [--bateria 72] [--carga-max 150] [--marca M] [--modelo M] [--version V] [--coche "nombre"] [--planificar] [--pago ${PAGOS.join("|")}]
Las horas son de Madrid. Sin --vuelta, solo ida. --por (hasta 2 veces): puntos intermedios de la ida, en ese orden;
la vuelta va de destino a origen sin pasar por ellos.
Velocidad: --modo ahorro (10 km/h por debajo del límite en autovía y carretera), normal (al límite; por defecto) o rapido
(10 km/h POR ENCIMA del límite en autovía y carretera). --crucero N (km/h) es el modo personalizado y no se combina con otro --modo.
--minimo N (%): batería mínima al llegar al destino (por defecto 0). En el camino, la batería nunca baja del 10 % (margen en ruta).
Tu coche (lo mismo que la ficha «Mi coche» de la página; sin estos flags, el Toyota C-HR+): --bateria N (kWh disponibles, el 100 %; por defecto 72, de ${LIMITES.bateriaKwh[0]} a ${LIMITES.bateriaKwh[1]}),
--factor N (consumo: 1 = como un C-HR+; 1,1 = un 10 % más; 0,9 = un 10 % menos; de ${String(LIMITES.factor[0]).replace(".", ",")} a ${LIMITES.factor[1]}), --ajuste N (ajuste por tu experiencia, que multiplica el factor: uno de ${AJUSTES.map((x) => String(x).replace(".", ",")).join(", ")}; por defecto 1 = sin ajuste), --carga-max N (kW máximos de carga rápida; por defecto 150, de ${LIMITES.cargaMaxKw[0]} a ${LIMITES.cargaMaxKw[1]}:
escala la curva de carga del C-HR+; el tope de cada cargador sigue mandando) y la identidad, solo para el texto del resultado: --marca, --modelo y --version (de 1 a ${TEXTO_MAX} caracteres; el nombre sale «Marca Modelo Versión») o --coche "nombre" (texto libre).
--planificar: añade el plan de paradas de carga de cada trayecto (con el tiempo previsto). --pago ${PAGOS.join("|")} (por defecto ${PAGO_DEFECTO})
es cómo pagas: con cada forma solo valen los cargadores con precio para ella; solo vale con --planificar.
Los cargadores son la lista revisada (datos/cargadores.json) y el censo oficial de toda España (datos/censo.json: «sin revisar» y con precio aproximado «≈»;
se regenera con node tools/censo.mjs).`;

const CLAVES = new Set(["origen", "destino", "por", "salida", "vuelta", "soc", "modo", "crucero", "ocupantes", "equipaje", "minimo", "factor", "ajuste", "bateria", "carga-max", "coche", "marca", "modelo", "version", "tramos", "planificar", "pago", "ayuda"]);

export function leerArgumentos(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z]+(?:-[a-z]+)?)$/.exec(argv[i]);
    if (!m || !CLAVES.has(m[1])) throw new Error(`Opción desconocida: ${argv[i]}`);
    if (m[1] === "ayuda") { a.ayuda = true; continue; }
    if (m[1] === "planificar") { a.planificar = true; continue; }
    if (i + 1 >= argv.length) throw new Error(`Falta el valor de --${m[1]}`);
    if (m[1] === "por") {
      a.por ??= [];
      if (a.por.length >= MAX_POR) throw new Error(`--por: como mucho ${MAX_POR} puntos intermedios`);
      a.por.push(argv[++i]);
      continue;
    }
    a[m[1]] = argv[++i];
  }
  return a;
}

const nu = (txt, nombre) => {
  const x = Number(String(txt).replace(",", "."));
  if (!Number.isFinite(x)) throw new Error(`--${nombre}: «${txt}» no es un número`);
  return x;
};

/** El ajuste por la experiencia de los argumentos (--ajuste): uno de la lista ×0,75 a ×1,25 en saltos de 0,05; sin el flag, ×1. */
export function ajusteDeArgumentos(a) {
  if (a.ajuste === undefined) return AJUSTE_DEFECTO;
  const x = nu(a.ajuste, "ajuste");
  const v = ajusteValido(x);
  if (v === null) throw new Error(`--ajuste: «${a.ajuste}» no es uno de ${AJUSTES.map((y) => String(y).replace(".", ",")).join(", ")}`);
  return v;
}

export function lugar(txt, porDefecto, nombre) {
  const [lat, lon, ...resto] = String(txt).split(",");
  const p = { lat: Number(lat), lon: Number(lon), nombre: resto.join(",").trim() || porDefecto };
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) throw new Error(`--${nombre}: usa «lat,lon» (p. ej. 43.263,-2.935)`);
  return p;
}

const sn = (s) => s.replaceAll(NB, " ");

function volcarTramos(ruta, viaje) {
  const salida = {
    entrada: viaje.entrada, masaKg: viaje.masaKg,
    trayectos: viaje.trayectos.map((t) => {
      const c = t.evaluacion.central;
      return {
        id: t.id, salidaMs: t.salidaMs, km: t.km, meteoFuente: t.meteoFuente,
        tramos: t.tramos.map((tr, i) => ({
          ...tr,
          meteo: { T: c.filas[i].T, vientoKmh: c.filas[i].viento, vientoDesde: c.filas[i].vientoDesde, lluvia: c.filas[i].lluvia },
          vKmh: c.filas[i].v, eKwh: c.filas[i].e, socInicio: c.socNodo[i], socFin: c.socNodo[i + 1],
        })),
      };
    }),
  };
  writeFileSync(ruta, JSON.stringify(salida, null, 1));
}

/** Modo de conducción de los argumentos: --crucero implica «personalizado»; sin nada, «normal». */
export function modoDeArgumentos(a) {
  const modo = a.modo?.toLowerCase();
  if (modo !== undefined && !MODOS.includes(modo)) throw new Error(`--modo: «${a.modo}» no es ninguno de ${MODOS.filter((m) => m !== "personalizado").join(", ")}`);
  if (a.crucero !== undefined) {
    if (modo !== undefined && modo !== "personalizado") throw new Error(`--crucero es el modo personalizado: no se combina con --modo ${modo}`);
    return { modo: "personalizado", crucero: nu(a.crucero, "crucero") };
  }
  if (modo === "personalizado") throw new Error("--modo personalizado necesita --crucero N");
  return { modo: modo ?? "normal", crucero: null };
}

/**
 * Identidad del coche de los argumentos: --marca, --modelo y --version (cada una, de 1 a TEXTO_MAX caracteres; la que falte entre las dos primeras
 * es la del C-HR+, y sin --version no hay versión). --coche es un nombre de texto libre y manda sobre las tres. Sin ninguno, null.
 * → { marca, modelo, version, nombre } o null.
 */
export function identidadDeArgumentos(a, d) {
  const dadas = ["marca", "modelo", "version"].filter((k) => a[k] !== undefined);
  const errores = dadas.map((k) => [k, errorIdentidad(k, a[k])]).filter(([, e]) => e);
  if (errores.length) throw new Error(errores.map(([k, e]) => `--${k}: ${e}`).join("\n"));
  if (a.coche === undefined && !dadas.length) return null;
  const c = { marca: a.marca === undefined ? d.marca : limpiarTexto(a.marca), modelo: a.modelo === undefined ? d.modelo : limpiarTexto(a.modelo), version: a.version !== undefined ? limpiarTexto(a.version) : dadas.length ? "" : d.version };
  return { ...c, nombre: a.coche !== undefined ? limpiarTexto(a.coche) || nombreCoche(c) : nombreCoche(c) };
}

/**
 * La ficha «Mi coche» de los argumentos (--bateria, --factor, --carga-max y la identidad: --marca, --modelo, --version o --coche), validada como
 * en la página: un valor fuera de rango es un error. Sin flags es el C-HR+ por defecto.
 * → { marca, modelo, version, nombre, bateriaKwh, factor, cargaMaxKw }.
 */
export function cocheDeArgumentos(a, P) {
  const d = cocheDefecto(P);
  const num = (clave, flag, defecto) => (a[clave] === undefined ? defecto : nu(a[clave], flag));
  const { valores, errores } = validarNumeros({
    bateriaKwh: num("bateria", "bateria", d.bateriaKwh),
    factor: num("factor", "factor", d.factor),
    cargaMaxKw: num("carga-max", "carga-max", d.cargaMaxKw),
  });
  if (errores.length) {
    const flag = { bateria: "--bateria", factor: "--factor", carga: "--carga-max" };
    throw new Error(errores.map((e) => `${flag[e.campo]}: ${e.texto}`).join("\n"));
  }
  const ident = identidadDeArgumentos(a, d);
  const ajuste = ajusteDeArgumentos(a);
  return { ...d, ...(ident ? { ...ident, anio: null, id: null } : {}), ...valores, ...(ajuste !== AJUSTE_DEFECTO ? { ajuste } : {}) };
}

/** Forma de pago de los argumentos (por defecto, la tarjeta Toyota Go); solo vale con --planificar. */
export function pagoDeArgumentos(a) {
  if (a.pago !== undefined && !a.planificar) throw new Error("--pago solo vale con --planificar");
  const pago = (a.pago ?? PAGO_DEFECTO).toLowerCase();
  if (!PAGOS.includes(pago)) throw new Error(`--pago: «${a.pago}» no es ninguno de ${PAGOS.join(", ")}`);
  return pago;
}

/** El nombre del coche de los argumentos (--coche, o «Marca Modelo Versión» de --marca/--modelo/--version) para el texto del resultado; null si no hay. */
function nombreDeArgumentos(a) {
  if (a.coche === undefined && a.marca === undefined && a.modelo === undefined && a.version === undefined) return null;
  return identidadDeArgumentos(a, { marca: "Toyota", modelo: "C-HR+" })?.nombre ?? null;
}

/** De los argumentos ya leídos a la entrada de calcularViaje (sin red). */
export function entradaDeArgumentos(a) {
  return {
    origen: lugar(a.origen, "Origen", "origen"),
    destino: lugar(a.destino, "Destino", "destino"),
    por: (a.por ?? []).map((t, i) => lugar(t, `Punto intermedio ${i + 1}`, "por")),
    idaYVuelta: Boolean(a.vuelta),
    salidaMs: instanteMadrid(a.salida),
    vueltaMs: a.vuelta ? instanteMadrid(a.vuelta) : null,
    soc0: nu(a.soc ?? 95, "soc"),
    ...modoDeArgumentos(a),
    ocupantes: nu(a.ocupantes ?? 0, "ocupantes"),
    equipajeKg: nu(a.equipaje ?? 50, "equipaje"),
    minimo: nu(a.minimo ?? 0, "minimo"),
    // el factor del coche (--factor, 1 por defecto) por el ajuste por la experiencia (--ajuste, ×1 por defecto): con ×1 no cambia nada
    factorConsumo: ajusteDeArgumentos(a) === AJUSTE_DEFECTO ? nu(a.factor ?? 1, "factor") : factorUsado({ factor: nu(a.factor ?? 1, "factor"), ajuste: ajusteDeArgumentos(a) }),
    coche: nombreDeArgumentos(a),
  };
}

function imprimirPlan(viaje, estado) {
  console.log(`
Planificar la carga · Cómo pagas: ${nombrePago(estado.pago)}`);
  for (const t of viaje.trayectos) {
    const plan = estado[t.id];
    const x = textosPlan(plan, { pago: estado.pago, id: t.id, kmTotal: t.km });
    console.log(`
${sn(tituloTrayecto(t))}`);
    if (x.mensaje) console.log(`  ${sn(x.mensaje)}`);
    if (x.vacio) console.log(`  ${sn(x.vacio)}`);
    x.paradas.forEach((p, i) => console.log(`  ${i + 1}. ${sn(p.texto)}`));
    if (x.totales) console.log(`  ${sn(x.totales)}`);
  }
  console.log(`
${NOTA_PLAN}`);
  if (viaje.trayectos.some((t) => usaCenso(estado[t.id]))) console.log(NOTA_CENSO);
  if (estado.sinCenso) console.log(AVISO_SIN_CENSO);
}

async function principal() {
  const a = leerArgumentos(process.argv.slice(2));
  if (a.ayuda) { console.log(AYUDA); return 0; }
  for (const k of ["origen", "destino", "salida"]) if (!a[k]) throw new Error(`Falta --${k}\n${AYUDA}`);

  const pago = pagoDeArgumentos(a);
  const aqui = dirname(fileURLToPath(import.meta.url));
  const P0 = parametros(JSON.parse(readFileSync(join(aqui, "..", "datos", "vehiculo.json"), "utf8")));
  const coche = cocheDeArgumentos(a, P0);
  const P = aplicarCoche(P0, coche);
  const entrada = entradaDeArgumentos(a);

  const viaje = await calcularViaje(entrada, {
    P, cache: null,
    alProgreso: (p) => console.error(`· ${p.texto}`),
  });

  const { minimo } = viaje.entrada;
  console.log(sn(lineaPeso(viaje.masaKg, P.peso_ocupante)));
  console.log(sn(`Velocidad: ${textoModo(viaje.entrada)}.`));
  const lineaCoche = textoCoche(viaje.entrada);
  if (lineaCoche) console.log(sn(lineaCoche));
  for (const t of viaje.trayectos) {
    const x = textosTrayecto(t, { minimo });
    const { central: c, adverso: ad } = t.evaluacion;
    console.log(`\n${sn(x.titulo)}`);
    console.log(`  ${sn(x.distanciaTiempo)}   ·   ${x.etiqueta.toUpperCase()}`);
    if (x.reparto) console.log(`  ${sn(x.reparto)}`);
    console.log(`  ${sn(x.principal)}`);
    if (x.secundaria) console.log(`  ${sn(x.secundaria)}`);
    if (x.hueco) console.log(`  ${sn(x.hueco)}`);
    if (x.explicacion) console.log(`  ${sn(x.explicacion)}`);
    for (const p of x.palancas) console.log(`  - ${sn(p)}`);
    console.log(`  Llegada (sin redondear): previsto ${numero(c.socFin, 1)} % · con más frío y viento ${numero(ad.socFin, 1)} %`
      + `   (punto más bajo: ${numero(c.socMin, 1)} % · ${numero(ad.socMin, 1)} %)`);
    console.log(`  Salida: ${numero(c.socNodo[0], 1)} % · ${numero(ad.socNodo[0], 1)} %   ·   consumo ${numero(c.kwh100, 1)} · ${numero(ad.kwh100, 1)} kWh/100 km`);
    console.log(`  ${sn(x.fuente)}`);
    for (const av of x.avisos) console.log(`  ! ${av}`);
  }
  for (const av of viaje.avisos) console.log(`\n! ${av}`);

  const tabla = tablaDetalle(viaje.trayectos, { minimo });
  console.log(`\nDetalle (${tabla.columnas.join(" | ")})`);
  for (const f of tabla.filas) console.log(`  ${f.etiqueta}: ${f.celdas.map((x) => sn(x.texto)).join("  |  ")}`);
  console.log(`  (${NOTA_CONSUMO})`);
  console.log(`\n${definicionVeredicto().map(sn).join("\n")}`);

  if (a.planificar) {
    const datos = await cargarDatosCarga(async (ruta) => JSON.parse(readFileSync(join(aqui, "..", ruta), "utf8")));
    imprimirPlan(viaje, planificarViaje(viaje, { ...datos, P, cargaMaxKw: coche.cargaMaxKw }, { pago }));
  }

  if (a.tramos) {
    volcarTramos(a.tramos, viaje);
    console.error(`Tramos y meteo por tramo volcados en ${a.tramos}`);
  }
  return 0;
}

// Solo se ejecuta cuando se lanza el fichero, no cuando las pruebas lo importan
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().then((c) => { process.exitCode = c; }, (e) => {
    console.error(`Error${e.servicio ? ` (${e.servicio})` : ""}: ${e.mensaje ?? e.message}`);
    process.exitCode = 1;
  });
}
