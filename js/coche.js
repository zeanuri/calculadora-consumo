// «Mi coche» (decisión del usuario, 28-nov): la ficha de cada coche, que se guarda en el dispositivo. Funciones puras, sin DOM
// ni red, para poder probarlas; la página (app.js) las usa con sus campos. Ver docs/CONTRATO.md § Mi coche.
//
// El coche se identifica con tres datos obligatorios (Marca, Modelo y Versión), el año de matriculación (opcional en la ficha manual) y, si se eligió
// de la lista de vehículos matriculados en España (datos/vehiculos_es.json), el `id` de su grupo; el nombre que se muestra es «Marca Modelo Versión Año».
// Se completa con tres números: batería disponible (kWh; es lo que la app toma como el 100 %), factor de consumo (el `factorConsumo` del
// motor: 1 = como un C-HR+) y potencia máxima de carga rápida (kW). El resto de la física sigue siendo la del C-HR+.
import { PREFIJO } from "./contrato.js";
import { leerNumero } from "./vista.js";

/** Clave de localStorage de la ficha (con el prefijo de la app: el origen lo comparten todas las páginas del usuario). */
export const CLAVE_COCHE = `${PREFIJO}coche:v1`;

export const MARCA_DEFECTO = "Toyota";
export const MODELO_DEFECTO = "C-HR+";
export const VERSION_DEFECTO = "Electric 250 · 77 kWh · 4x2";
export const ANIO_DEFECTO = 2026;
/** El grupo de la lista de vehículos del C-HR+ Electric 250 (DGT: 167 kW, 605 km, 134 Wh/km): el coche preseleccionado la primera vez. */
export const ID_DEFECTO = "toyota-c-hr-167-605-134";
/** Marca, Modelo y Versión: de 1 a TEXTO_MAX caracteres cada uno (recortados). La versión comercial más larga de la lista («Electric 350 AWD-i · 77 kWh · 4x4») tiene 33. */
export const TEXTO_MAX = 40;
/** Acabado (texto libre y opcional, p. ej. «Advance»): hasta ACABADO_MAX caracteres. Solo sirve para que el usuario reconozca su coche: no entra en ningún cálculo ni en el nombre. */
export const ACABADO_MAX = 40;
/** Años de matriculación que vale la ficha manual (opcional). */
export const ANIO_MIN = 2000;
export const ANIO_MAX = 2100;
export const FACTOR_DEFECTO = 1;
/**
 * Consumo de referencia del C-HR+, en Wh/km: 134, el consumo WLTP del grupo de 605 km (Electric 250) en los microdatos de matriculaciones de la DGT (septiembre
 * de 2026; Toyota España da lo mismo en su configurador, 28-nov-2026). El factor de consumo de un coche de la lista es su consumo WLTP (DGT) entre este.
 */
export const CONSUMO_REF_WH_KM = 134;
/** Potencia máxima de la curva de datos/curva_carga.json (la del C-HR+): la de la ficha escala la curva respecto de ella. */
export const CARGA_MAX_CURVA_KW = 150;
export const CARGA_MAX_DEFECTO_KW = CARGA_MAX_CURVA_KW;

/**
 * Factor de consumo de un coche a partir de su consumo WLTP (Wh/km, el de la DGT): consumo ÷ CONSUMO_REF_WH_KM, redondeado a 2 decimales y acotado a
 * LIMITES.factor (0,5 a 2). null si no hay consumo (no es un número positivo).
 */
export function factorDeConsumo(whKm) {
  if (!finito(whKm) || !(whKm > 0)) return null;
  const [min, max] = LIMITES.factor;
  return Math.min(max, Math.max(min, Math.round((whKm / CONSUMO_REF_WH_KM) * 100) / 100));
}

/**
 * Ajuste por la experiencia del usuario (28-nov): el factor de consumo del coche (`factor`, que sale del consumo WLTP de la lista y es de solo lectura) se multiplica por un
 * ajuste de la lista cerrada ×0,75 … ×1,25 en saltos de 0,05 (×1 = sin ajuste, por defecto). El factor que usa el cálculo es `factorUsado`.
 */
export const AJUSTES = Array.from({ length: 11 }, (_, i) => Math.round((0.75 + 0.05 * i) * 100) / 100);
export const AJUSTE_DEFECTO = 1;
/** El ajuste de la lista más cercano a `x` si `x` es uno de ellos (con tolerancia de redondeo); si no, null. */
export const ajusteValido = (x) => (typeof x === "number" && Number.isFinite(x) ? AJUSTES.find((a) => Math.abs(a - x) < 1e-6) ?? null : null);
/** El factor que usa el cálculo: factor del coche × ajuste, a 2 decimales y acotado a LIMITES.factor (0,5 a 2). */
export function factorUsado({ factor, ajuste = AJUSTE_DEFECTO }) {
  const f = Math.round(factor * (ajusteValido(ajuste) ?? AJUSTE_DEFECTO) * 100) / 100;
  return Math.min(LIMITES.factor[1], Math.max(LIMITES.factor[0], f));
}
/**
 * El ajuste de una ficha de antes, que guardaba un factor escrito a mano: factor guardado ÷ factor del coche, redondeado a un valor de la lista; si sale fuera de la lista o
 * no se puede calcular, ×1.
 */
export function ajusteDeFactorViejo(factorGuardado, factorCoche) {
  if (!finito(factorGuardado) || !finito(factorCoche) || !(factorCoche > 0)) return AJUSTE_DEFECTO;
  const r = Math.round(factorGuardado / factorCoche / 0.05) * 0.05;
  return ajusteValido(Math.round(r * 100) / 100) ?? AJUSTE_DEFECTO;
}

/** Rangos válidos [mínimo, máximo] de cada dato numérico. */
export const LIMITES = {
  bateriaKwh: [15, 200],
  factor: [0.5, 2],
  cargaMaxKw: [20, 400],
};

const ETIQUETAS = { bateriaKwh: "Batería disponible", factor: "Factor de consumo", cargaMaxKw: "Potencia máxima de carga rápida" };
const CAMPO_DE = { bateriaKwh: "bateria", factor: "factor", cargaMaxKw: "carga" };
/** Los tres datos de identidad: etiqueta y «obligatoria» con su género. */
const IDENTIDAD = { marca: ["Marca", "obligatoria"], modelo: ["Modelo", "obligatorio"], version: ["Versión", "obligatoria"] };

const finito = (x) => typeof x === "number" && Number.isFinite(x);
const enRango = (clave, x) => finito(x) && x >= LIMITES[clave][0] && x <= LIMITES[clave][1];

/** Texto limpio: una sola línea y sin espacios sobrantes. "" si no es un texto. */
export function limpiarTexto(x) {
  return typeof x === "string" ? x.replace(/\s+/g, " ").trim() : "";
}
/** El texto limpio si vale como Marca, Modelo o Versión (de 1 a TEXTO_MAX caracteres); "" si no. */
const textoValido = (x) => {
  const t = limpiarTexto(x);
  return t.length >= 1 && t.length <= TEXTO_MAX ? t : "";
};

/** Error de un dato de identidad escrito por el usuario («Marca: obligatoria.»), o null si vale. `campo`: "marca" | "modelo" | "version". */
export function errorIdentidad(campo, x) {
  const [etiqueta, obligatoria] = IDENTIDAD[campo];
  const t = limpiarTexto(x);
  if (!t) return `${etiqueta}: ${obligatoria}.`;
  if (t.length > TEXTO_MAX) return `${etiqueta}: como mucho ${TEXTO_MAX} caracteres.`;
  return null;
}

/** El año de matriculación si es un entero válido (ANIO_MIN a ANIO_MAX); si no, null. */
export const anioValido = (x) => (Number.isInteger(x) && x >= ANIO_MIN && x <= ANIO_MAX ? x : null);
/** El acabado limpio si vale (hasta ACABADO_MAX caracteres); "" si está vacío, no es un texto o es demasiado largo. */
export const acabadoValido = (x) => {
  const t = limpiarTexto(x);
  return t.length <= ACABADO_MAX ? t : "";
};
/** El `id` de un grupo de la lista: un texto corto; si no, null. */
const idValido = (x) => (typeof x === "string" && /^[a-z0-9.-]{1,80}$/.test(x) ? x : null);

/** El nombre que se muestra: «Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026» (los datos que haya, en ese orden). */
export const nombreCoche = ({ marca, modelo, version, anio }) => [marca, modelo, version, anioValido(anio)].map((x) => (typeof x === "number" ? String(x) : limpiarTexto(x))).filter(Boolean).join(" ");

// Una ficha con su forma de siempre (y su nombre derivado): todas las funciones la construyen aquí, así dos fichas iguales dan el mismo JSON
// El acabado va aparte y solo si lo hay: el `nombre` (que viaja a los cálculos y al correo del cargador) no lo lleva
// El ajuste va aparte y solo si no es ×1 (como el acabado)
const armar = ({ marca, modelo, version, anio = null, id = null, acabado = "", ajuste = AJUSTE_DEFECTO, bateriaKwh, factor, cargaMaxKw }) =>
  ({ marca, modelo, version, anio: anioValido(anio), id: idValido(id), ...(acabadoValido(acabado) ? { acabado: acabadoValido(acabado) } : {}), ...(ajusteValido(ajuste) != null && ajusteValido(ajuste) !== AJUSTE_DEFECTO ? { ajuste: ajusteValido(ajuste) } : {}), nombre: nombreCoche({ marca, modelo, version, anio }), bateriaKwh, factor, cargaMaxKw });

/**
 * La ficha por defecto: el Toyota C-HR+ Electric 250 de 2026 (el grupo `ID_DEFECTO` de la lista). La batería es la útil de vehiculo.json (`P.bateria_util`). Es
 * lo que sale preseleccionado la primera vez (los datos de identidad siguen siendo obligatorios) y lo que usa la línea de órdenes sin flags; no es una ficha guardada.
 */
export function cocheDefecto(P) {
  return armar({ marca: MARCA_DEFECTO, modelo: MODELO_DEFECTO, version: VERSION_DEFECTO, anio: ANIO_DEFECTO, id: ID_DEFECTO, bateriaKwh: P.bateria_util, factor: FACTOR_DEFECTO, cargaMaxKw: CARGA_MAX_DEFECTO_KW });
}

/**
 * ¿Lo guardado es una ficha? Solo si es un objeto con Marca, Modelo y Versión válidos. Una ficha de antes (que solo traía `nombre`) o rota
 * no cuenta como guardada: la página vuelve a pedir el coche (con `leerCoche` conserva de ella lo que valga).
 */
export const hayFicha = (g) => Boolean(g) && typeof g === "object" && !Array.isArray(g)
  && Boolean(textoValido(g.marca)) && Boolean(textoValido(g.modelo)) && Boolean(textoValido(g.version));

/** Lo que se guarda de una ficha (el nombre se deriva, no se guarda; `anio` e `id` solo si los tiene: las fichas de antes no los traen y se leen como manuales). */
export const guardadoDeCoche = (coche) => ({
  v: 2, marca: coche.marca, modelo: coche.modelo, version: coche.version, ...(coche.anio != null ? { anio: coche.anio } : {}), ...(coche.id ? { id: coche.id } : {}), ...(coche.acabado ? { acabado: coche.acabado } : {}), ...(coche.ajuste ? { ajuste: coche.ajuste } : {}),
  bateriaKwh: coche.bateriaKwh, factor: coche.factor, cargaMaxKw: coche.cargaMaxKw,
});

/**
 * Lee la ficha guardada con desconfianza: un dato que falta o no vale (texto vacío o largo, número fuera de rango o no numérico) se sustituye por
 * el de por defecto, dato a dato. Siempre devuelve una ficha con todos sus campos; `hayFicha` dice si estaba completa.
 */
export function leerCoche(g, P) {
  const d = cocheDefecto(P);
  if (!g || typeof g !== "object" || Array.isArray(g)) return d;
  const validos = [g.marca, g.modelo, g.version].filter((x) => textoValido(x)).length;
  const identidad = validos === 3;
  const ninguna = validos === 0; // sin nada de identidad (ficha rota o de la primera versión): es la de por defecto, con su año y su id; con parte, un coche a mano
  // con la identidad completa se conserva el año y el id de la lista (si los tiene: una ficha de antes es manual); si falta algo, lo que falte es el de por defecto
  const c = identidad
    ? { marca: textoValido(g.marca), modelo: textoValido(g.modelo), version: textoValido(g.version), anio: anioValido(g.anio), id: idValido(g.id), acabado: g.acabado, ajuste: g.v === 2 ? g.ajuste : AJUSTE_DEFECTO }
    : { marca: textoValido(g.marca) || d.marca, modelo: textoValido(g.modelo) || d.modelo, version: textoValido(g.version) || d.version, anio: ninguna ? d.anio : null, id: ninguna ? d.id : null };
  for (const k of Object.keys(LIMITES)) c[k] = enRango(k, g[k]) ? g[k] : d[k];
  return armar(c);
}

const txt = (x) => String(x).replace(".", ",");

/**
 * Valida los números de la ficha (los de la ficha y los de los flags de la línea de órdenes): ya leídos (null = vacío, NaN = no es un número).
 * Vacío o fuera de rango es un error (no se sustituye en silencio). → { valores: { bateriaKwh, factor, cargaMaxKw }, errores: [{ campo, texto }] }
 */
export function validarNumeros({ bateriaKwh, factor, cargaMaxKw }) {
  const errores = [];
  const valores = {};
  const dato = { bateriaKwh, factor, cargaMaxKw };
  for (const k of Object.keys(LIMITES)) {
    const x = dato[k];
    const [min, max] = LIMITES[k];
    if (!finito(x)) errores.push({ campo: CAMPO_DE[k], texto: `${ETIQUETAS[k]}: pon un número entre ${txt(min)} y ${txt(max)}.` });
    else if (!enRango(k, x)) errores.push({ campo: CAMPO_DE[k], texto: `${ETIQUETAS[k]}: tiene que estar entre ${txt(min)} y ${txt(max)}.` });
    else valores[k] = x;
  }
  return { valores, errores };
}

/**
 * Valida lo que escribe el usuario en la ficha: Marca, Modelo y Versión obligatorios (recortados, de 1 a TEXTO_MAX caracteres) y los tres números.
 * → { coche, errores: [{ campo: "marca" | "modelo" | "version" | "anio" | "acabado" | "ajuste" | "bateria" | "factor" | "carga", texto }] }; `coche` es null si hay errores.
 */
export function validarCoche({ marca, modelo, version, anio = null, id = null, acabado = "", ajuste = AJUSTE_DEFECTO, bateriaKwh, factor, cargaMaxKw }) {
  const errores = [];
  const ident = { marca, modelo, version };
  for (const campo of Object.keys(IDENTIDAD)) {
    const e = errorIdentidad(campo, ident[campo]);
    if (e) errores.push({ campo, texto: e });
  }
  // el año es opcional (null = vacío); si se escribe, tiene que ser un año entre ANIO_MIN y ANIO_MAX
  if (anio !== null && anioValido(anio) === null) errores.push({ campo: "anio", texto: `Año: pon un año entre ${ANIO_MIN} y ${ANIO_MAX}, o déjalo vacío.` });
  // el acabado es opcional y libre; solo se le pide que no sea largo
  if (limpiarTexto(acabado).length > ACABADO_MAX) errores.push({ campo: "acabado", texto: `Acabado: como mucho ${ACABADO_MAX} caracteres.` });
  // el ajuste es de una lista cerrada (×0,75 a ×1,25 en saltos de 0,05)
  if (ajusteValido(ajuste) === null) errores.push({ campo: "ajuste", texto: "Ajuste por tu experiencia: elige uno de la lista (de ×0,75 a ×1,25)." });
  const n = validarNumeros({ bateriaKwh, factor, cargaMaxKw });
  errores.push(...n.errores);
  if (errores.length) return { coche: null, errores };
  return { coche: armar({ marca: limpiarTexto(marca), modelo: limpiarTexto(modelo), version: limpiarTexto(version), anio, id, acabado, ajuste, ...n.valores }), errores };
}

/** Parámetros del coche con la batería de la ficha (la física, la masa y el resto siguen siendo los del C-HR+). Con la batería por defecto es el mismo objeto. */
export function aplicarCoche(P, coche) {
  if (!coche || coche.bateriaKwh === P.bateria_util) return P;
  return { ...P, bateria_util: coche.bateriaKwh };
}

/**
 * La curva de carga escalada a la potencia máxima de la ficha: kW(%) = curva(%) × potenciaFicha / 150. Después, `potenciaCarga` aplica el tope
 * de cada cargador como siempre. Con 150 kW (o sin dato) devuelve la misma curva. Acepta el JSON de datos/curva_carga.json ({ puntos }) o la lista [[%, kW]...].
 */
export function escalarCurva(curva, cargaMaxKw) {
  if (cargaMaxKw == null || cargaMaxKw === CARGA_MAX_CURVA_KW) return curva;
  if (!(cargaMaxKw > 0)) throw new Error("La potencia máxima de carga tiene que ser positiva.");
  const k = cargaMaxKw / CARGA_MAX_CURVA_KW;
  const escala = (puntos) => puntos.map(([pct, kw]) => [pct, kw * k]);
  return Array.isArray(curva) ? escala(curva) : { ...curva, puntos: escala(curva.puntos) };
}
