// Veredicto de un trayecto o de un viaje (ida y vuelta): escenarios, hueco y palancas.
// Ver docs/CONTRATO.md § Veredicto. Dos escenarios: central (meteo tal cual) y adverso (ADVERSO de contrato.js).
// «Llegar» = al llegar socFin ≥ minimo del usuario y en ningún punto socMin ≥ MARGEN_RUTA (contrato.js).
import { ADVERSO, MARGEN_RUTA } from "./contrato.js";
import { masa, simular, velocidadModo } from "./motor.js";

const CENTRAL = { dT: 0, dVientoKmh: 0 };

// Velocidad del trayecto: `velocidad` { modo, crucero }, o `crucero` suelto (= modo personalizado, como antes de los modos)
const velocidadDe = (a) => a.velocidad ?? { modo: "personalizado", crucero: a.crucero };
const MENOS_KMH = 10; // palanca «más despacio»: 10 km/h menos en cada tramo de autovía y carretera

function correr(a, soc0, esc, menos = 0) {
  return simular({
    tramos: a.tramos, P: a.P, velocidad: { ...velocidadDe(a), menos }, meteo: a.meteo, salidaMs: a.salidaMs, soc0,
    masaKg: a.masaKg ?? masa(a.P), dT: esc.dT, dVientoKmh: esc.dVientoKmh, factorConsumo: a.factorConsumo ?? 1,
  });
}

const EPS = 1e-9;

/**
 * Lo que falta (puntos de %) para que un escenario «llegue»: al llegar `socFin ≥ minimo` y en ningún punto `socMin ≥ MARGEN_RUTA`.
 * 0 si llega. Es lo que hay que añadir a la salida para cumplir las dos condiciones.
 */
export function falta({ socMin, socFin }, minimo = 0) {
  return Math.max(0, minimo - socFin, MARGEN_RUTA - socMin);
}

/** ¿Llega el escenario? (las dos condiciones; con una tolerancia de coma flotante). */
export const llega = (r, minimo = 0) => falta(r, minimo) <= EPS;

// % de salida que cumple las dos condiciones. Primera aproximación: soc0 + falta, exacta mientras la batería no
// toque el tope de bateria_util. Por encima de 100 % no hay nada que comprobar (el contrato admite valores > 100 y la
// simulación recorta a 100 en el primer tramo); por debajo se verifica simulando y se corrige si el tope, al
// regenerar en una bajada, mueve el resultado. El error es max(minimo − socFin, MARGEN_RUTA − socMin).
function salirConNecesario(a, esc, soc0, r, minimo) {
  let s = soc0 + Math.max(minimo - r.socFin, MARGEN_RUTA - r.socMin);
  if (s > 100) return s;
  for (let i = 0; i < 8; i++) {
    const x = correr(a, s, esc);
    const err = Math.max(minimo - x.socFin, MARGEN_RUTA - x.socMin);
    if (Math.abs(err) < 1e-9) break;
    s += err;
    if (s > 100) break;
  }
  return s;
}

// Evaluación con la salida de cada escenario por separado (la vuelta encadena central con central y adverso con adverso)
function evaluar(a, soc0Central, soc0Adverso) {
  const minimo = a.minimo ?? 0;
  const central = correr(a, soc0Central, CENTRAL);
  const adverso = correr(a, soc0Adverso, ADVERSO);
  let veredicto;
  if (llega(adverso, minimo)) veredicto = "sin_carga";
  else if (llega(central, minimo)) veredicto = "recomendada";
  else veredicto = "necesaria";
  const out = {
    central, adverso, veredicto,
    hueco: falta(central, minimo),
    salirCon: {
      central: salirConNecesario(a, CENTRAL, soc0Central, central, minimo),
      adverso: salirConNecesario(a, ADVERSO, soc0Adverso, adverso, minimo),
    },
  };
  if (veredicto !== "sin_carga") {
    const al100 = { central: correr(a, 100, CENTRAL), adverso: correr(a, 100, ADVERSO) };
    out.palancas = {
      salirCon100: {
        socMinCentral: al100.central.socMin, socFinCentral: al100.central.socFin,
        socMinAdverso: al100.adverso.socMin, socFinAdverso: al100.adverso.socFin,
      },
      masDespacio: null,
    };
    // Solo hay palanca si algún tramo de autovía o carretera cambia de velocidad (no con rutas solo urbanas ni con `v` fija)
    const vel = velocidadDe(a);
    if (a.tramos.some((tr) => velocidadModo(tr, { ...vel, menos: MENOS_KMH }) !== velocidadModo(tr, vel))) {
      const lento = { central: correr(a, soc0Central, CENTRAL, MENOS_KMH), adverso: correr(a, soc0Adverso, ADVERSO, MENOS_KMH) };
      out.palancas.masDespacio = {
        menos: MENOS_KMH,
        socMinCentral: lento.central.socMin, socFinCentral: lento.central.socFin,
        socMinAdverso: lento.adverso.socMin, socFinAdverso: lento.adverso.socFin,
      };
    }
  }
  return out;
}

export function evaluarTrayecto(args) {
  return evaluar(args, args.soc0, args.soc0);
}

// ida y vuelta opcional; la vuelta sale con el socFin de la ida en cada escenario (su soc0 se ignora si viene)
export function evaluarViaje({ ida, vuelta }) {
  const rIda = evaluarTrayecto(ida);
  const rVuelta = vuelta ? evaluar(vuelta, rIda.central.socFin, rIda.adverso.socFin) : null;
  return { ida: rIda, vuelta: rVuelta };
}
