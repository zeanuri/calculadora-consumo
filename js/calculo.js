// Cálculo de un viaje (ida y, si se pide, vuelta): une ruta, meteo, motor y veredicto.
// Sin DOM y sin node:fs: lo usan la página y la línea de órdenes. Contrato en docs/CONTRATO.md.
//
//   const viaje = await calcularViaje(entrada, { P, alProgreso });
//
// Orden de las peticiones: ruta de ida → meteo de la ida → ruta de vuelta → meteo de la vuelta, UNA
// DETRÁS DE OTRA (Valhalla público admite 1 petición por segundo). La vuelta es un trayecto propio
// (destino → origen), no la ida al revés, y su meteo se pide con su propia hora.
import { URL as SERVICIOS, PAGOS, PAGO_DEFECTO, POTENCIAS_MIN, POTENCIA_MIN_KW } from "./contrato.js";
import { planificar, cambiarParada, alternativas } from "./carga.js";
import { indexarOperadores, cargadoresDeCenso } from "./censo.js";
import { masa, MODOS } from "./motor.js";
import { escalarCurva } from "./coche.js";
import { evaluarViaje } from "./veredicto.js";
import { obtenerTrayecto as obtenerTrayectoReal, MAX_POR } from "./ruta.js";
import { obtenerMeteo as obtenerMeteoReal, meteoManual } from "./meteo.js";
import { hora, numero } from "./vista.js";

const HORA_MS = 3_600_000;

/** Error para el usuario: `mensaje` en castellano y `servicio` ("valhalla" | "altitud" | "meteo" | "entrada"). */
export class ErrorCalculo extends Error {
  constructor(mensaje, servicio = "entrada", causa) {
    super(mensaje);
    this.name = "ErrorCalculo";
    this.mensaje = mensaje;
    this.servicio = servicio;
    if (causa !== undefined) this.causa = causa;
  }
}

// ---------------------------------------------------------------------------------------------- entrada

const finito = (x) => typeof x === "number" && Number.isFinite(x);

function punto(p, nombre, porDefecto = nombre === "origen" ? "Origen" : "Destino") {
  if (!p || !finito(p.lat) || !finito(p.lon)) {
    throw new ErrorCalculo(`Elige el ${nombre} de la lista de sugerencias o márcalo en el mapa.`);
  }
  return { lat: p.lat, lon: p.lon, nombre: String(p.nombre ?? "").trim() || porDefecto };
}

/** Puntos intermedios («Pasando por»): como mucho MAX_POR, en orden. Solo afectan a la ida. */
function puntosPor(lista) {
  const l = lista === undefined || lista === null ? [] : lista;
  if (!Array.isArray(l)) throw new ErrorCalculo("Los puntos intermedios no son válidos.");
  if (l.length > MAX_POR) throw new ErrorCalculo(`Como mucho ${MAX_POR} puntos intermedios.`);
  return l.map((p, i) => punto(p, `punto intermedio ${i + 1}`, `Punto intermedio ${i + 1}`));
}

function numeroEn(x, nombre, { min, max, entero = false, defecto } = {}) {
  const v = x === undefined || x === null || x === "" ? defecto : x;
  if (!finito(v) || (entero && !Number.isInteger(v)) || v < min || v > max) {
    throw new ErrorCalculo(`${nombre}: pon ${entero ? "un número entero" : "un número"} entre ${min} y ${max}.`);
  }
  return v;
}

/** Valida y completa la entrada; lanza ErrorCalculo (servicio "entrada") antes de tocar la red. */
export function normalizarEntrada(e, ahoraMs = Date.now()) {
  if (!e || typeof e !== "object") throw new ErrorCalculo("Faltan los datos del viaje.");
  const idaYVuelta = Boolean(e.idaYVuelta);
  // Modo de conducción: sin `modo`, un `crucero` suelto es «personalizado» (formularios y llamadas de antes de los modos) y, sin nada, «normal».
  const modo = e.modo ?? (e.crucero !== undefined && e.crucero !== null && e.crucero !== "" ? "personalizado" : "normal");
  if (!MODOS.includes(modo)) throw new ErrorCalculo(`Modo de conducción: «${modo}» no es ninguno de ${MODOS.join(", ")}.`);
  const r = {
    origen: punto(e.origen, "origen"),
    destino: punto(e.destino, "destino"),
    por: puntosPor(e.por),
    idaYVuelta,
    salidaMs: e.salidaMs,
    vueltaMs: idaYVuelta ? e.vueltaMs : null,
    soc0: numeroEn(e.soc0, "Batería al salir", { min: 0, max: 100 }),
    modo,
    // el crucero solo cuenta (y solo se valida) en el modo personalizado
    crucero: modo === "personalizado" ? numeroEn(e.crucero, "Velocidad de crucero", { min: 30, max: 150 }) : null,
    ocupantes: numeroEn(e.ocupantes, "Ocupantes", { min: 0, max: 8, entero: true, defecto: 0 }),
    equipajeKg: numeroEn(e.equipajeKg, "Equipaje", { min: 0, max: 1000, defecto: 50 }),
    minimo: numeroEn(e.minimo, "Llegar con al menos", { min: 0, max: 100, defecto: 0 }),
    factorConsumo: numeroEn(e.factorConsumo, "Factor de consumo", { min: 0.5, max: 2, defecto: 1 }),
    // nombre del coche («Mi coche»): solo sirve para el texto del resultado
    coche: typeof e.coche === "string" && e.coche.trim() ? e.coche.replace(/\s+/g, " ").trim() : null,
    meteoManual: e.meteoManual ?? null,
  };
  if (!finito(r.salidaMs)) throw new ErrorCalculo("Falta la fecha y la hora de salida.");
  if (idaYVuelta && !finito(r.vueltaMs)) throw new ErrorCalculo("Falta la fecha y la hora de la vuelta.");
  if (idaYVuelta && r.vueltaMs <= r.salidaMs) throw new ErrorCalculo("La vuelta tiene que ser después de la salida.");
  // Fecha pasada: con tiempo manual no hace falta previsión, así que se deja; si no, error de entrada (no de servicio:
  // meteo.js lo lanzaría con servicio "meteo" y la página ofrecería el tiempo manual sin que sirva de nada).
  if (!r.meteoManual) {
    const limite = Math.floor(ahoraMs / HORA_MS) * HORA_MS;
    if (r.salidaMs < limite) throw new ErrorCalculo("La hora de salida ya ha pasado: elige una hora a partir de ahora.");
    if (idaYVuelta && r.vueltaMs < limite) throw new ErrorCalculo("La hora de la vuelta ya ha pasado: elige una hora a partir de ahora.");
  }
  return r;
}

// ---------------------------------------------------------------------------------------------- cálculo

function comoErrorCalculo(err, servicioPorDefecto) {
  if (err instanceof ErrorCalculo) return err;
  if (err && typeof err.mensaje === "string") {
    return new ErrorCalculo(err.mensaje, err.servicio ?? servicioPorDefecto, err);
  }
  return new ErrorCalculo(
    `Algo ha fallado en el cálculo${err?.message ? ` (${err.message})` : ""}. Inténtalo de nuevo.`, servicioPorDefecto, err);
}

const sinRepetidos = (lista) => [...new Set(lista)];

/**
 * Calcula el viaje. `entrada.por` (opcional): hasta 2 puntos intermedios [{ lat, lon, nombre }], solo para la ida. `deps` (todas opcionales salvo P):
 *   P                 parámetros del coche (`parametros(vehiculo.json)` de motor.js)
 *   obtenerTrayecto   por defecto ruta.js
 *   obtenerMeteo      por defecto meteo.js
 *   fetch             por defecto globalThis.fetch
 *   cache             se pasa a obtenerTrayecto (null = sin localStorage)
 *   ahoraMs           reloj (para validar «hora pasada»)
 *   alProgreso(paso)  { id, trayecto: "ida" | "vuelta", texto }
 *
 * Devuelve { entrada, masaKg, trayectos: [{ id, de, a, por, salidaMs, km, tramos, puntos, evaluacion, meteoFuente,
 * meteoOrientativo, meteoManual, avisos }], avisos } con los avisos de ruta y de meteo leídos DESPUÉS de simular.
 */
export async function calcularViaje(entradaCruda, deps = {}) {
  const {
    P, obtenerTrayecto = obtenerTrayectoReal, obtenerMeteo = obtenerMeteoReal,
    ahoraMs = Date.now(), alProgreso,
  } = deps;
  if (!P) throw new ErrorCalculo("Faltan los parámetros del coche.");
  const entrada = normalizarEntrada(entradaCruda, ahoraMs);
  let masaKg;
  try {
    masaKg = masa(P, entrada.ocupantes, entrada.equipajeKg);
  } catch (err) {
    const total = P.masa_vacio + P.peso_ocupante * entrada.ocupantes + entrada.equipajeKg;
    throw new ErrorCalculo(`Con ese peso (${numero(total)} kg) se supera la masa máxima autorizada del coche (${numero(P.masa_maxima)} kg). Quita equipaje u ocupantes.`, "entrada", err);
  }

  const baseFetch = deps.fetch ?? ((u, o) => globalThis.fetch(u, o));
  // Los puntos intermedios solo valen para la ida (con «Solo ida» también); la vuelta va de destino a origen sin ellos.
  const plan = [{ id: "ida", de: entrada.origen, a: entrada.destino, salidaMs: entrada.salidaMs, por: entrada.por }];
  if (entrada.idaYVuelta) plan.push({ id: "vuelta", de: entrada.destino, a: entrada.origen, salidaMs: entrada.vueltaMs, por: [] });

  const avisarPaso = (id, trayecto, texto) => alProgreso?.({ id, trayecto, texto });
  const de = (t) => (t.id === "ida" ? "de ida" : "de vuelta");

  const datos = [];
  for (const t of plan) {
    // La altitud va dentro de obtenerTrayecto: se nota por la primera petición a Open-Meteo Elevation
    let avisadaAltitud = false;
    const fetchObservado = (url, init) => {
      if (!avisadaAltitud && String(url).startsWith(SERVICIOS.altitud)) {
        avisadaAltitud = true;
        avisarPaso("altitud", t.id, `Altitud de la ruta ${de(t)}…`);
      }
      return baseFetch(url, init);
    };
    avisarPaso("ruta", t.id, `Buscando la ruta ${de(t)}…`);
    let ruta;
    try {
      const opciones = { fetch: fetchObservado };
      if ("cache" in deps) opciones.cache = deps.cache;
      if (deps.esperar) opciones.esperar = deps.esperar;
      if (t.por.length) opciones.por = t.por.map((p) => ({ lat: p.lat, lon: p.lon, nombre: p.nombre }));
      ruta = await obtenerTrayecto({ lat: t.de.lat, lon: t.de.lon }, { lat: t.a.lat, lon: t.a.lon }, opciones);
    } catch (err) {
      throw comoErrorCalculo(err, "valhalla");
    }
    let meteo;
    if (entrada.meteoManual) {
      meteo = meteoManual(entrada.meteoManual);
    } else {
      avisarPaso("meteo", t.id, `Tiempo previsto para la ${t.id}…`);
      try {
        const opciones = { fetch: baseFetch, ahoraMs };
        if (deps.esperarMeteo) opciones.esperar = deps.esperarMeteo;
        meteo = await obtenerMeteo(ruta.tramos, t.salidaMs, opciones);
      } catch (err) {
        throw comoErrorCalculo(err, "meteo");
      }
    }
    datos.push({ ...t, ruta, meteo });
  }

  avisarPaso("calculo", "ida", "Calculando el consumo…");
  const comun = { P, velocidad: { modo: entrada.modo, crucero: entrada.crucero }, masaKg, minimo: entrada.minimo, factorConsumo: entrada.factorConsumo };
  const argumentos = (d) => ({ ...comun, tramos: d.ruta.tramos, meteo: d.meteo, salidaMs: d.salidaMs, soc0: entrada.soc0 });
  let evaluado;
  try {
    evaluado = evaluarViaje({ ida: argumentos(datos[0]), vuelta: datos[1] ? argumentos(datos[1]) : undefined });
  } catch (err) {
    throw comoErrorCalculo(err, "entrada");
  }

  // Los avisos de la meteo se completan al simular (horas fuera de la serie, datos vacíos): se leen ahora.
  const trayectos = datos.map((d) => ({
    id: d.id, de: d.de, a: d.a, por: d.por, salidaMs: d.salidaMs,
    km: d.ruta.km, tramos: d.ruta.tramos, puntos: d.ruta.puntos,
    evaluacion: evaluado[d.id],
    meteoFuente: d.meteo.fuente, meteoOrientativo: Boolean(d.meteo.orientativo),
    meteoManual: d.meteo.fuente === "manual" ? entrada.meteoManual : null,
    avisos: sinRepetidos([...(d.ruta.avisos ?? []), ...(d.meteo.avisos ?? [])]),
  }));

  const avisos = [];
  const [ida, vuelta] = trayectos;
  if (vuelta && vuelta.salidaMs < ida.evaluacion.central.llegadaMs) {
    avisos.push(`La vuelta sale a las ${hora(vuelta.salidaMs)}, antes de que termine la ida (llegarías a las ${hora(ida.evaluacion.central.llegadaMs)}). `
      + "La vuelta se calcula igualmente con la batería que queda de la ida.");
  }
  return { entrada, masaKg, trayectos, avisos };
}

// ---------------------------------------------------------------------------------------------- carga (parte 2)

/**
 * Carga los datos de las paradas: `leerJson(ruta)` devuelve el JSON de un fichero de datos/ (la página lo hace con `fetch`;
 * la línea de órdenes, con `fs`). → { cargadores, curva, censo, sinCenso? }. Error para el usuario (servicio "datos") si falta o no sirve
 * la lista revisada o la curva. El censo oficial (datos/censo.json con datos/operadores.json) es opcional: si falta o falla, `censo` queda
 * vacío, `sinCenso` es true y el plan sigue con la lista revisada sola.
 */
export async function cargarDatosCarga(leerJson) {
  let datos;
  try {
    const [cargadores, curva] = await Promise.all([leerJson("datos/cargadores.json"), leerJson("datos/curva_carga.json")]);
    if (!Array.isArray(cargadores) || !Array.isArray(curva?.puntos)) throw new Error("formato");
    datos = { cargadores, curva, censo: [] };
  } catch (err) {
    throw new ErrorCalculo("No se han podido cargar los datos de los cargadores (datos/cargadores.json y datos/curva_carga.json). Recarga la página.", "datos", err);
  }
  try {
    const [censo, operadores] = await Promise.all([leerJson("datos/censo.json"), leerJson("datos/operadores.json")]);
    datos.censo = cargadoresDeCenso(censo, indexarOperadores(operadores));
    if (!datos.censo.length) throw new Error("vacío");
  } catch {
    datos.censo = [];
    datos.sinCenso = true;
  }
  return datos;
}

/** Candidatos de un plan: la lista revisada y, si hay, el censo oficial (sin revisar). */
const cargadoresDelPlan = (datos) => (datos.censo?.length ? [...datos.cargadores, ...datos.censo] : datos.cargadores);

const comprobarPago = (pago) => {
  if (!PAGOS.includes(pago)) throw new ErrorCalculo(`Cómo pagas: «${pago}» no es ninguna de las formas de pago (${PAGOS.join(", ")}).`);
  return pago;
};

const comprobarPotencia = (kw) => {
  if (!POTENCIAS_MIN.includes(kw)) throw new ErrorCalculo(`Potencia mínima del cargador: «${kw}» no es ninguno de los valores (${POTENCIAS_MIN.join(", ")} kW).`);
  return kw;
};

// Argumentos de carga.js para un trayecto: la ida sale con su batería; la vuelta, con la que deja el plan de la ida
function argumentosPlan(viaje, estado, id, datos) {
  const t = viaje.trayectos.find((x) => x.id === id);
  // Escenario del plan (usuario, 28-nov): el tiempo PREVISTO (central), no «más frío y viento»; el margen del 10 % hace de colchón
  const soc0 = id === "ida" ? t.evaluacion.central.socNodo[0] : estado.ida.llegadaPct;
  const args = { tramos: t.tramos, escenario: t.evaluacion.central, soc0, cargadores: cargadoresDelPlan(datos), curva: escalarCurva(datos.curva, datos.cargaMaxKw), pago: estado.pago, potenciaMin: estado.potenciaMin ?? POTENCIA_MIN_KW, minimo: viaje.entrada.minimo, P: datos.P };
  // La vuelta, si no tiene plan con las reglas normales, empieza con una carga en el destino de la ida (= su origen)
  if (id === "vuelta") {
    const d = viaje.trayectos.find((x) => x.id === "ida")?.a;
    if (Number.isFinite(d?.lat) && Number.isFinite(d?.lon)) args.cargaDestino = { lat: d.lat, lon: d.lon };
  }
  return args;
}

const sinIda = { paradas: [], llegadaPct: null, topeUsado: null, sinPlan: "ida" };
const ids = (plan) => (plan?.paradas ?? []).map((p) => p.id);

function planVuelta(viaje, estado, datos, previa) {
  if (!viaje.trayectos.some((t) => t.id === "vuelta")) return null;
  if (estado.ida.sinPlan) return sinIda;
  return planificar({ ...argumentosPlan(viaje, estado, "vuelta", datos), preferir: ids(previa) });
}

/**
 * Plan de carga de un viaje ya calculado, sin volver a pedir nada a los servicios: cada trayecto se planifica con el escenario
 * central (el tiempo previsto). La vuelta sale con el % con el que acaba el plan de la ida; si la ida no tiene plan, la vuelta
 * queda con sinPlan "ida". `datos` = { cargadores, curva, P, cargaMaxKw?, censo?, sinCenso? } (lo de `cargarDatosCarga` más P, que lleva la batería de «Mi coche», y `cargaMaxKw`,
 * su potencia máxima de carga: escala la curva respecto de los 150 kW del C-HR+; sin ella, la curva tal cual). `previo` (opcional): un estado anterior cuyas paradas de la vuelta se mantienen si siguen valiendo.
 * `potenciaMin` (kW, uno de POTENCIAS_MIN; 50 por defecto): solo cuentan los cargadores de al menos esa potencia, también al cambiar una parada.
 * → { pago, potenciaMin, ida: plan, vuelta: plan | null } (forma del plan en carga.js).
 */
export function planificarViaje(viaje, datos, { pago = PAGO_DEFECTO, potenciaMin = POTENCIA_MIN_KW, previo } = {}) {
  comprobarPago(pago);
  comprobarPotencia(potenciaMin);
  const estado = { pago, potenciaMin, ida: null, vuelta: null };
  estado.ida = planificar({ ...argumentosPlan(viaje, { pago, potenciaMin, ida: null }, "ida", datos), preferir: ids(previo?.ida) });
  estado.vuelta = planVuelta(viaje, estado, datos, previo?.vuelta);
  if (datos.sinCenso) estado.sinCenso = true; // el censo no se ha podido cargar: el plan es solo con la lista revisada
  return estado;
}

/** Cambia la parada `indice` del trayecto `id` ("ida" | "vuelta") por el cargador `idNuevo` y recalcula. Devuelve el estado nuevo, o null si no cumple las reglas. */
export function cambiarParadaViaje(viaje, estado, id, indice, idNuevo, datos) {
  const plan = cambiarParada(estado[id], indice, idNuevo, argumentosPlan(viaje, estado, id, datos));
  if (!plan) return null;
  const nuevo = { ...estado, [id]: plan };
  // La vuelta depende de cómo acabe la ida: si cambia el % de llegada, se recalcula (con sus paradas si todavía valen)
  if (id === "ida" && viaje.trayectos.length > 1 && !(Math.abs(plan.llegadaPct - estado.ida.llegadaPct) < 1e-9)) {
    nuevo.vuelta = planVuelta(viaje, nuevo, datos, estado.vuelta);
  }
  return nuevo;
}

/** Cargadores que pueden sustituir a la parada `indice` del trayecto `id` dejando un plan válido (ver `alternativas` de carga.js). */
export function alternativasViaje(viaje, estado, id, indice, datos) {
  return alternativas(estado[id], indice, argumentosPlan(viaje, estado, id, datos));
}
