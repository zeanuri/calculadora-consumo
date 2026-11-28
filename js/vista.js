// Textos y cifras de pantalla: funciones puras que convierten el resultado de calcularViaje en lo que ve el usuario.
// Castellano de España (coma decimal, punto de miles). Sin DOM: todo lo comprobable está aquí y en tests/vista.test.mjs.
//
// Reglas de redondeo (para que el texto nunca contradiga al veredicto, que se decide con los números sin redondear):
//  · lo que queda al llegar se redondea hacia ABAJO («Llegas con 38 %» si hay 38,9);
//  · lo que hace falta (salir con N %, hueco) hacia ARRIBA, y un hueco mayor que 0 nunca sale «0 %».
// «Llegar» = al llegar no bajar del mínimo del usuario y, en ningún punto, no bajar del margen en ruta (MARGEN_RUTA).
import { ADVERSO, MARGEN_RUTA, RADIO_CARGA_DESTINO_KM, AUTONOMIA_MIN_WLTP_KM } from "./contrato.js";
import { cruceSoc } from "./motor.js";
import { falta, llega as llegaEscenario } from "./veredicto.js";
import { partesMadrid } from "./meteo.js";

export const NB = " "; // espacio duro: «38 %» no se parte entre líneas
const EPS = 1e-9;

// ------------------------------------------------------------------------------------------------ números

const formateadores = new Map();
function formateador(dec) {
  let f = formateadores.get(dec);
  if (!f) {
    // useGrouping "always": es-ES no agrupa los números de cuatro cifras («2015») y aquí se quiere «2.015»
    f = new Intl.NumberFormat("es-ES", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: "always" });
    formateadores.set(dec, f);
  }
  return f;
}

/** «1,5» o «1.5» → 1.5; «1.234,5» → 1234.5; vacío → null; cualquier otra cosa → NaN. */
export function leerNumero(texto) {
  const t = String(texto ?? "").trim().replace(/\s+/g, "");
  if (!t) return null;
  const normal = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  return /^-?\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN;
}

/** 2015 → «2.015»; 24,87 con 1 decimal → «24,9». Nunca «-0». */
export function numero(x, dec = 0) {
  const s = formateador(dec).format(x + 0);
  return /^-0(,0+)?$/.test(s) ? s.slice(1) : s;
}

/** Porcentaje hacia abajo, para lo que queda: 38,9 → «38 %». */
export const pctAbajo = (x) => `${numero(Math.floor(x + EPS))}${NB}%`;
/** Porcentaje hacia arriba, para lo que hace falta: 38,1 → «39 %». */
export const pctArriba = (x) => `${numero(Math.ceil(x - EPS))}${NB}%`;
/** Lo que falta: hacia arriba y nunca «0 %» si falta algo (un hueco de 0,0000001 sigue siendo un hueco). */
export const pctFalta = (x) => `${numero(Math.max(1, Math.ceil(x - EPS)))}${NB}%`;
/** Porcentaje entero tal cual (entradas del usuario). */
export const pct = (x) => `${numero(x)}${NB}%`;

export const km = (x) => `${numero(x)}${NB}km`;
export const metros = (x) => `${numero(x)}${NB}m`;
export const kwh = (x) => numero(x, 1);

/** 1,55 h → «1 h 33 min»; 0,75 → «45 min»; 2 → «2 h». */
export function duracion(horas) {
  const total = Math.round(horas * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}${NB}min`;
  if (m === 0) return `${h}${NB}h`;
  return `${h}${NB}h ${m}${NB}min`;
}

/** «08:00», hora de Madrid. */
export function hora(ms) {
  const p = partesMadrid(ms);
  return `${String(p.hora).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;
}

/** Rango de temperaturas de un resultado: «0 a 4 °C», o «4 °C» si es una sola. */
export function rangoTemperatura(res) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const f of res.filas) { lo = Math.min(lo, f.T); hi = Math.max(hi, f.T); }
  const a = Math.round(lo);
  const b = Math.round(hi);
  return a === b ? `${numero(a)}${NB}°C` : `${numero(a)} a ${numero(b)}${NB}°C`;
}

// ------------------------------------------------------------------------------------------------ etiquetas

export const ETIQUETAS = { sin_carga: "Sin carga", recomendada: "Carga recomendada", necesaria: "Carga necesaria" };
export const etiquetaVeredicto = (v) => ETIQUETAS[v] ?? v;

export const NOMBRE_TRAYECTO = { ida: "Ida", vuelta: "Vuelta" };

/** «por Lerma» o «por Lerma y Aranda»: los puntos intermedios del trayecto, o "" si no hay. */
export function textoPor(por) {
  const n = (por ?? []).map((p) => p.nombre);
  return n.length ? `por ${n.length > 1 ? `${n.slice(0, -1).join(", ")} y ${n.at(-1)}` : n[0]}` : "";
}

/** «Ida · Origen → Destino · 08:00», y «· por Lerma y Aranda» si la ida pasa por puntos intermedios. */
export function tituloTrayecto(t) {
  const por = textoPor(t.por);
  return `${NOMBRE_TRAYECTO[t.id]} · ${t.de.nombre} → ${t.a.nombre} · ${hora(t.salidaMs)}${por ? ` · ${por}` : ""}`;
}

/** Nota junto al consumo (contraste del 27-nov-2026 con viajes reales de otros dueños del C-HR+). */
export const NOTA_CONSUMO = "El consumo en kWh/100 km sale de media un 9 % por encima del que marca el ordenador del coche; el % de batería, que es lo que decide si llegas, cuadra.";

/** «164 km · ≈ 1 h 33 min» (distancia de la ruta y tiempo de conducción previsto). */
export function distanciaTiempo(t) {
  return `${km(t.km)} · ≈ ${duracion(t.evaluacion.central.tCondH)}`;
}

/** Fuente del tiempo de un trayecto, tal como se rotula bajo su tarjeta. */
export function fuenteTiempo(t) {
  if (t.meteoFuente === "prevision") return "Tiempo: previsión de Open-Meteo";
  if (t.meteoFuente === "normal") return "Tiempo: media de los últimos 10 años (orientativa)";
  if (t.meteoFuente === "manual") {
    const m = t.meteoManual ?? {};
    const viento = m.v ? `viento de ${numero(m.v)}${NB}km/h` : "sin viento";
    return `Tiempo: ${numero(m.T ?? 10)}${NB}°C, ${viento} (valor fijo que has elegido, no es previsión)`;
  }
  return "Tiempo: origen desconocido";
}

/** Rótulo de cada modo de conducción (los mismos textos en la página y en la línea de órdenes). */
export const MODOS_TEXTO = {
  ahorro: { nombre: "Ahorro", detalle: "10 km/h por debajo del límite en autovía y carretera" },
  normal: { nombre: "Normal", detalle: "al límite" },
  rapido: { nombre: "Rápido", detalle: "10 km/h por encima del límite en autovía y carretera" },
  personalizado: { nombre: "Personalizado", detalle: "tu velocidad de crucero; por encima de 120 km/h superas el límite en todas las vías salvo ciudad" },
};

/** «Normal (al límite)»; con personalizado, «Personalizado (crucero a 120 km/h, con tope en el límite)». */
export function textoModo({ modo, crucero }) {
  const m = MODOS_TEXTO[modo];
  if (!m) return String(modo);
  return modo === "personalizado"
    ? `${m.nombre} (crucero a ${numero(crucero)}${NB}km/h${crucero > 120 ? ", superando el límite en todas las vías salvo ciudad" : ", con tope en el límite"})`
    : `${m.nombre} (${m.detalle})`;
}

const VIAS = [["autopista", "autovía"], ["nacional", "carretera"], ["urbana", "ciudad"]];

/**
 * Reparto de los km por tipo de vía: «312 km de autovía · 41 de carretera · 9 de ciudad». Km redondeados a entero; se omiten
 * las clases sin km (o con menos de medio km, que saldrían «0»). "" si no hay tramos.
 */
export function repartoVia(tramos) {
  if (!tramos?.length) return "";
  const m = { autopista: 0, nacional: 0, urbana: 0 };
  for (const tr of tramos) m[tr.clase] = (m[tr.clase] ?? 0) + tr.L / 1000;
  const partes = VIAS.map(([clase, nombre]) => [Math.round(m[clase] ?? 0), nombre]).filter(([n]) => n > 0);
  if (!partes.length) return `menos de 1${NB}km`;
  return partes.map(([n, nombre], i) => `${i === 0 ? km(n) : numero(n)} de ${nombre}`).join(" · ");
}

/** 72 → «72»; 72,5 → «72,5»; 1,1 → «1,1» (hasta 2 decimales, sin ceros de cola). */
export const numeroCorto = (x) => new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2, useGrouping: false }).format(x);

/** Línea compacta de «Mi coche» (la página le añade el botón «Cambiar»): «Mi coche: Toyota C-HR+ · 72 kWh · consumo 1 · carga hasta 150 kW». */
export function lineaCoche(c) {
  // el acabado (si lo hay) va entre paréntesis detrás de la versión, antes del año: «Toyota C-HR+ Electric 250 · 77 kWh · 4x2 (Advance) 2026»
  const nombre = c.acabado ? [c.marca, c.modelo, `${c.version} (${c.acabado})`, c.anio].filter(Boolean).join(" ") : c.nombre;
  return `Mi coche: ${nombre} · ${numeroCorto(c.bateriaKwh)}${NB}kWh · consumo ${numeroCorto(c.factor)}${c.ajuste && c.ajuste !== 1 ? ` × ${numeroCorto(c.ajuste)}` : ""} · carga hasta ${numeroCorto(c.cargaMaxKw)}${NB}kW`;
}

/** Línea compacta cuando el usuario ha seguido con «Continuar» sin elegir coche (usuario, 28-nov): se calcula con los valores del coche de referencia. */
export const LINEA_SIN_COCHE = "Coche similar al Toyota C-HR+ Advance";

/** Línea discreta del resultado, solo si el factor de consumo no es 1: «Coche: Mi coche, consumo ×1,1.» (sin nombre: «Coche: consumo ×1,1.»). Si no, null. */
export function textoCoche({ coche, factorConsumo }) {
  if (!(Number.isFinite(factorConsumo) && factorConsumo !== 1)) return null;
  return `Coche: ${coche ? `${coche}, ` : ""}consumo ×${numeroCorto(factorConsumo)}.`;
}

export function lineaPeso(masaKg, pesoOcupante = 75) {
  return `Peso de cálculo ${numero(masaKg)}${NB}kg: el conductor ya va en el peso de fábrica; cada ocupante suma ${numero(pesoOcupante)}${NB}kg.`;
}

// ------------------------------------------------------------------------------------------------ frases de un trayecto

const MAS_FRIO = "con más frío y viento";

// «llegas con X %» / «no llegas, te faltaría Y %» (r = { socMin, socFin } de un escenario o de una palanca)
function llega(r, minimo) {
  return llegaEscenario(r, minimo)
    ? `llegas con ${pctAbajo(r.socFin)}`
    : `no llegas, te faltaría ${pctFalta(falta(r, minimo))}`;
}
function llegaAdverso(r, minimo) {
  return llegaEscenario(r, minimo) ? `${pctAbajo(r.socFin)} ${MAS_FRIO}` : `no llegas ${MAS_FRIO}`;
}

// Una palanca: «Saliendo con el 100 % llegas con 52 % (46 % con más frío y viento).»
function frasePalanca(cabecera, central, adverso, minimo) {
  return `${cabecera} ${llega(central, minimo)} (${llegaAdverso(adverso, minimo)}).`;
}

/**
 * Por qué no llega un escenario, para la explicación y el texto del gráfico:
 *  · { margen: true, km } si baja del margen en ruta (km = dónde, o null si no se localiza);
 *  · { margen: false, minimo: true } si solo falla el mínimo al llegar;
 *  · null si llega.
 * Si fallan las dos, manda el margen (es el que tiene un «dónde»).
 */
export function causaFallo(r, minimo = 0) {
  if (llegaEscenario(r, minimo)) return null;
  if (r.socMin < MARGEN_RUTA - EPS) return { margen: true, minimo: r.socFin < minimo - EPS, km: cruceSoc(r, MARGEN_RUTA) };
  return { margen: false, minimo: true, km: null };
}

/**
 * Textos de la tarjeta de un trayecto.
 * Decisiones de redacción (la tarea no las fija):
 *  · sin carga y recomendada: «Llegas con X %» (central); «recomendada» añade qué pasa con más frío y viento.
 *  · necesaria (ida o vuelta): «Sal de {origen} con al menos N %»; si N pasa de 100, «Ni saliendo con el 100 % llegas».
 *  · «llegar» = llegar con al menos el mínimo y no bajar del margen en ruta (10 %) en ningún punto; «llegas con X» es la batería al llegar.
 */
export function textosTrayecto(t, { minimo = 0 } = {}) {
  const ev = t.evaluacion;
  const { central: c, adverso: a } = ev;
  const m = minimo;
  const conMinimo = m > 0;
  const soc0 = c.socNodo[0];
  const esVuelta = t.id === "vuelta";
  const salvo = conMinimo ? ` (tu mínimo es ${pct(m)})` : "";
  const o = {
    titulo: tituloTrayecto(t),
    distanciaTiempo: distanciaTiempo(t),
    reparto: repartoVia(t.tramos),
    veredicto: ev.veredicto,
    etiqueta: etiquetaVeredicto(ev.veredicto),
    principal: "",
    secundaria: null,
    hueco: null,
    explicacion: null,
    palancas: [],
    fuente: fuenteTiempo(t),
    avisos: t.avisos ?? [],
  };

  if (ev.veredicto === "sin_carga") {
    o.principal = `Llegas con ${pctAbajo(c.socFin)}${salvo}`;
    o.secundaria = `Con más frío y viento, ${pctAbajo(a.socFin)}.`;
    return o;
  }

  if (ev.veredicto === "recomendada") {
    o.principal = `Llegas con ${pctAbajo(c.socFin)}${salvo}`;
    o.secundaria = `Con más frío y viento no llegas: te faltaría ${pctFalta(falta(a, m))}.`;
  } else {
    const n = ev.salirCon.central;
    const sale = `Sal de ${t.de.nombre}`;
    if (n <= 100 + EPS) {
      o.principal = `${sale} con al menos ${pctArriba(n)}${conMinimo ? ` para llegar con un mínimo de ${pct(m)}` : ""}`;
    } else {
      const al100 = ev.palancas.salirCon100;
      o.principal = `Ni saliendo con el 100${NB}% llegas: te faltaría ${pctFalta(falta({ socMin: al100.socMinCentral, socFin: al100.socFinCentral }, m))}`;
    }
    const na = ev.salirCon.adverso;
    o.secundaria = na <= 100 + EPS ? `Con más frío y viento, ${pctArriba(na)}.` : `Con más frío y viento, ni saliendo con el 100${NB}%.`;
    o.hueco = `Te falta ${pctFalta(ev.hueco)}.`;

    // Por qué y dónde falla, con lo que hay al salir
    const causa = causaFallo(c, m);
    if (soc0 <= 0 && esVuelta) {
      o.explicacion = "Esta vuelta cuenta con que cargues en el destino: la ida no llega con la batería que sale.";
    } else if (causa?.margen) {
      const que = esVuelta ? "que queda de la ida" : "con el que sales";
      o.explicacion = soc0 < MARGEN_RUTA
        ? `Ya sales con ${pctAbajo(soc0)}, por debajo del margen del ${pct(MARGEN_RUTA)}.`
        : `Con el ${pctAbajo(soc0)} ${que} bajas del ${pct(MARGEN_RUTA)} en el km ${numero(causa.km ?? 0)} de ${numero(t.km)}.`;
    } else if (causa) {
      o.explicacion = `Llegas con ${pctAbajo(c.socFin)}, por debajo de tu mínimo (${pct(m)}).`;
    }
  }

  // Palancas (el veredicto no es «sin carga»)
  const p = ev.palancas;
  if (p) {
    const de = (x, esc) => ({ socMin: x[`socMin${esc}`], socFin: x[`socFin${esc}`] });
    if (soc0 < 99.95) {
      o.palancas.push(frasePalanca(`Saliendo con el 100${NB}%`, de(p.salirCon100, "Central"), de(p.salirCon100, "Adverso"), m));
    }
    if (p.masDespacio) {
      o.palancas.push(frasePalanca(`Yendo ${numero(p.masDespacio.menos)}${NB}km/h más despacio en autovía y carretera,`, de(p.masDespacio, "Central"), de(p.masDespacio, "Adverso"), m));
    }
  }
  return o;
}

// ------------------------------------------------------------------------------------------------ tabla de detalle

/** Tabla de detalle: { columnas: ["Ida", "Vuelta"], filas: [{ etiqueta, celdas: [{ texto, alerta }] }] } */
export function tablaDetalle(trayectos, { minimo = 0 } = {}) {
  const columnas = trayectos.map((t) => NOMBRE_TRAYECTO[t.id]);
  const fila = (etiqueta, f) => ({ etiqueta, celdas: trayectos.map((t) => {
    const r = f(t.evaluacion.central, t.evaluacion.adverso, t);
    return typeof r === "string" ? { texto: r, alerta: false } : r;
  }) });
  const llegada = (r) => (llegaEscenario(r, minimo) ? { texto: pctAbajo(r.socFin), alerta: false } : { texto: "no llega", alerta: true });
  return {
    columnas,
    filas: [
      fila("Distancia · desnivel", (c, a, t) => `${km(t.km)} · sube ${metros(c.subidaM)}, baja ${metros(c.bajadaM)}`),
      fila("Tiempo · velocidad media", (c) => `${duracion(c.tCondH)} · ${numero(c.velMedia)}${NB}km/h`),
      fila("Temperatura", (c) => rangoTemperatura(c)),
      fila("Consumo (previsto · con más frío y viento)", (c, a) => `${kwh(c.kwh100)} · ${kwh(a.kwh100)}${NB}kWh/100${NB}km`),
      fila("Energía (previsto · con más frío y viento)", (c, a) => `${kwh(c.kwh)} · ${kwh(a.kwh)}${NB}kWh`),
      fila("Batería al llegar (previsto · con más frío y viento)", (c, a) => {
        const x = llegada(c);
        const y = llegada(a);
        return { texto: `${x.texto} · ${y.texto}`, alerta: x.alerta || y.alerta };
      }),
    ],
  };
}

/** Definición del veredicto, bajo la tabla: dos líneas, con las cifras del escenario adverso sacadas del contrato. */
export function definicionVeredicto() {
  const menos = numero(Math.abs(ADVERSO.dT));
  const viento = numero(ADVERSO.dVientoKmh);
  return [
    `Más frío y viento: ${menos}${NB}°C menos y ${viento}${NB}km/h más de viento de cara.`,
    "Sin carga: llegas incluso así · Recomendada: solo con el tiempo previsto · Necesaria: no llegas.",
  ];
}

/** Texto alternativo del gráfico: las cifras que dibuja. */
export function descripcionGrafico(trayectos, { minimo = 0 } = {}) {
  const partes = trayectos.map((t) => {
    const { central: c, adverso: a } = t.evaluacion;
    const nombre = NOMBRE_TRAYECTO[t.id];
    const sale = `sale con ${pctAbajo(c.socNodo[0])}`;
    const causa = causaFallo(c, minimo);
    if (!causa) {
      const adv = llegaEscenario(a, minimo) ? `${pctAbajo(a.socFin)} ${MAS_FRIO}` : `no llega ${MAS_FRIO}`;
      return `${nombre}: ${sale}, llega a ${t.a.nombre} con ${pctAbajo(c.socFin)} (${adv})`;
    }
    if (!causa.margen) return `${nombre}: ${sale}, llega a ${t.a.nombre} con ${pctAbajo(c.socFin)} y no llega: queda por debajo de tu mínimo (${pct(minimo)})`;
    return `${nombre}: ${sale} y no llega: la batería baja del ${pct(MARGEN_RUTA)}${causa.km !== null ? ` en el km ${numero(causa.km)} de ${numero(t.km)}` : ""}`;
  });
  return `Batería a lo largo del viaje. ${partes.join(". ")}.`;
}

// ------------------------------------------------------------------------------------------------ plan de carga (parte 2)

/** Forma de pago → rótulo (el selector «Cómo pagas»). Las claves son las de `precios` en datos/cargadores.json. */
export const PAGOS_TEXTO = {
  directo: "Pago directo en el cargador",
  toyota_go: "Tarjeta Toyota Go",
  toyota_active: "Tarjeta Toyota Active",
  toyota_activeplus: "Tarjeta Toyota Active+",
  zunder_app: "App de Zunder",
  tesla_app: "App de Tesla",
};
export const nombrePago = (pago) => PAGOS_TEXTO[pago] ?? String(pago);

export const NOTA_PLAN = "Calculado con el tiempo previsto.";
export const MENSAJE_SIN_PLAN = "Con los cargadores rápidos conocidos no se puede hacer este trayecto.";
export const MENSAJE_SIN_CARGADORES = "No hay cargadores rápidos en esta ruta.";
/** Detrás del motivo, cuando el usuario ha subido la potencia mínima del cargador. */
export const MENSAJE_BAJAR_POTENCIA = "Prueba con una potencia mínima del cargador más baja.";
/** Bajo «Calculado con el tiempo previsto.», cuando el plan usa estaciones del censo oficial (sin revisar). */
export const NOTA_CENSO = "Cargadores sin revisar: datos oficiales (DGT/MITECO) y precio aproximado; compruébalo en la app del operador.";
/** Cuando no se ha podido cargar el censo: el plan solo usa la lista revisada. */
export const AVISO_SIN_CENSO = "No se ha podido cargar el censo oficial de cargadores: el plan usa solo la lista revisada (de momento, Bilbao-Madrid).";
export const SIN_REVISAR = "sin revisar";
/** Con «Pago directo»: los precios son siempre aproximados (≈). */
export const NOTA_DIRECTO = "Pago directo: precio aproximado (el de la tarjeta Toyota Go de cada operador; en Zunder y Tesla, el de su app); compruébalo en el cargador.";
export const PREFIJO_DESTINO = "Carga en el destino, antes de volver: ";
export const MENSAJE_SIN_CARGADORES_DESTINO = `No hay cargadores rápidos a menos de ${RADIO_CARGA_DESTINO_KM} km del destino.`;
export const MENSAJE_SIN_IDA = "La vuelta sale de donde acaba la ida: sin plan para la ida, no se puede planificar la vuelta.";

/** «0,57 €/kWh». */
export const eurosKwh = (x) => `${numero(x, 2)}${NB}€/kWh`;
/** «28,50 €». */
export const euros = (x) => `${numero(x, 2)}${NB}€`;
/** Cifra aproximada: «≈ 28,50 €» (el precio de una estación del censo es la media de su operador, no el suyo). */
const aprox = (texto) => `≈${NB}${texto}`;
/** ¿Es una estación del censo oficial, sin revisar? */
export const sinRevisar = (cargador) => cargador?.sinRevisar === true;
/** ¿Alguna parada del plan es del censo? (entonces la nota del censo) */
export const usaCenso = (plan) => (plan?.paradas ?? []).some((p) => sinRevisar(p?.cargador));
/** ¿El precio de la parada es aproximado? Con pago directo siempre (`precioAprox` del plan); si no, solo el de una estación del censo. */
const precioAproximado = (p) => p?.precioAprox ?? sinRevisar(p?.cargador);

const operador = (c) => String(c?.operador ?? "").replaceAll(" | ", " / ");
/** «360 kW · 14 cargadores» (potencia del cargador y número de tomas de continua; lo que se sepa). */
export function equipoCargador(c) {
  const partes = [];
  if (typeof c?.potenciaKw === "number") partes.push(`${numero(c.potenciaKw)}${NB}kW`);
  if (typeof c?.tomasCc === "number") partes.push(`${numero(c.tomasCc)} ${c.tomasCc === 1 ? "cargador" : "cargadores"}`);
  return partes.join(" · ");
}
const desvio = (x) => (Math.round(x) >= 1 ? `desvío ${km(Math.round(x))}` : "");

/**
 * Una parada del plan: { nombre, operador, detalle, texto }, p. ej.
 * «Villagonzalo, El Alfoz (Zunder) · km 152 de 405 · llegas con 12 % · cargas hasta 64 % · 37 kWh · 19 min · 28,50 €»
 * (con «· desvío 2 km» al final si lo hay). Las cifras: llegada hacia abajo, hasta dónde se carga hacia arriba, kWh los que
 * entran en la batería. Por encima del 80 %: «cargas hasta el 92 %, más lenta por encima del 80 %».
 */
export function textoParada(p, kmTotal) {
  const hasta = p.sobre80
    ? `cargas hasta el ${pctArriba(p.salePct)}, más lenta por encima del 80${NB}%`
    : `cargas hasta ${pctArriba(p.salePct)}`;
  const dudoso = sinRevisar(p.cargador);
  const comun = [`llegas con ${pctAbajo(p.llegaPct)}`, hasta, `${numero(p.kwhBateria)}${NB}kWh`, duracion(p.minutosCarga / 60), precioAproximado(p) ? aprox(euros(p.euros)) : euros(p.euros)];
  // La carga en el destino (primera parada de la vuelta) no tiene «km»: va antes de salir; el desvío, delante
  const equipo = equipoCargador(p.cargador);
  const partes = (p.enDestino ? [equipo, desvio(p.desvioKm), ...comun] : [equipo, `km ${numero(p.km)} de ${numero(kmTotal)}`, ...comun, desvio(p.desvioKm)]).filter(Boolean);
  if (dudoso) partes.push(SIN_REVISAR);
  const nombre = p.cargador.nombre;
  const op = operador(p.cargador);
  const detalle = partes.join(" · ");
  const prefijo = p.enDestino ? PREFIJO_DESTINO : "";
  return { prefijo, nombre, operador: op, detalle, texto: `${prefijo}${nombre} (${op}) · ${detalle}` };
}

/** «2 paradas · viaje 4 h 35 min (cargando 38 min) · 52,40 €» (con «≈» delante del coste si alguna parada es del censo). */
export function textoTotales(plan) {
  const n = plan.paradas.length;
  const coste = (plan.paradas ?? []).some(precioAproximado) ? aprox(euros(plan.euros)) : euros(plan.euros);
  return `${n} ${n === 1 ? "parada" : "paradas"} · viaje ${duracion(plan.minutosTotal / 60)} (cargando ${duracion(plan.minutosCargar / 60)}) · ${coste}`;
}

/** Línea de una alternativa a una parada: «Burgos, Arlanzón (Iberdrola / bp pulse) · km 150 · desvío 2 km · 0,61 €/kWh» (una del censo: «… · ≈ 0,65 €/kWh · sin revisar»). */
export function textoAlternativa(a) {
  const d = desvio(a.desvioKm) || "sin desvío";
  const dudoso = sinRevisar(a.cargador);
  const partes = [equipoCargador(a.cargador), a.enDestino ? "en el destino" : `km ${numero(a.km)}`, d, precioAproximado(a) ? aprox(eurosKwh(a.precio)) : eurosKwh(a.precio)].filter(Boolean);
  if (dudoso) partes.push(SIN_REVISAR);
  return `${a.cargador.nombre} (${operador(a.cargador)}) · ${partes.join(" · ")}`;
}

// ------------------------------------------------------------------------------------------------ avisos de los usuarios (mailto, sin servidor)

/** A dónde llegan los avisos de los usuarios (decisión del usuario, 28-nov): su correo, con `mailto:`; sin servidor. */
export const CORREO_DESARROLLO = "developer@zeanuri.com";
export const TEXTO_INFORMAR = "Contar cómo funciona este cargador";
export const TEXTO_PROPONER = "Proponer un cargador que falta";
export const FRASE_PRIVACIDAD_AVISOS = "Lo que cuentas se envía por tu correo; solo lleva los datos del cargador y lo que escribas.";

const mailto = (asunto, cuerpo) => `mailto:${CORREO_DESARROLLO}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
const limpiarLinea = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const sinNb = (s) => String(s).replaceAll(NB, " ");

/**
 * `mailto:` «Contar cómo funciona este cargador» de un cargador de una parada o una alternativa. SOLO lleva los datos del cargador (nombre, operador, id, posición,
 * origen del dato, potencia, cargadores, precio mostrado con su forma de pago y la fecha): nunca el origen, el destino, los favoritos ni nada del viaje.
 *   cargador  el cargador (id, nombre, operador, lat, lon, potenciaKw, tomasCc, sinRevisar) · precio  €/kWh que muestra la página
 *   pago      clave de la forma de pago · aprox  si el precio se muestra con «≈» · fecha  «AAAA-MM-DD» (por defecto, hoy)
 *   coche     (opcional) la ficha «Mi coche»: de ella SOLO salen el nombre y la potencia máxima de carga, en la línea «modelo de coche»
 */
export function correoCargador({ cargador: c, precio, pago, aprox = false, coche, fecha = new Date().toISOString().slice(0, 10) }) {
  const nombre = String(c?.nombre ?? "");
  const cinco = (x) => (Number.isFinite(x) ? x.toFixed(5) : "?");
  const lineas = [
    `Cargador: ${nombre}`,
    `Operador: ${String(c?.operador ?? "")}`,
    `Id: ${String(c?.id ?? "")}`,
    `Posición: ${cinco(c?.lat)}, ${cinco(c?.lon)}`,
    `Dato de: ${sinRevisar(c) ? "censo oficial (sin revisar)" : "lista revisada"}`,
    `Potencia que muestra la app: ${typeof c?.potenciaKw === "number" ? `${numero(c.potenciaKw)} kW` : "sin dato"}`,
    `Cargadores que muestra la app: ${typeof c?.tomasCc === "number" ? numero(c.tomasCc) : "sin dato"}`,
    `Precio que muestra la app: ${typeof precio === "number" ? `${aprox ? "≈ " : ""}${numero(precio, 2)} €/kWh` : "sin precio"} (${nombrePago(pago)})`,
    `Fecha: ${fecha}`,
    "",
    "Cuéntanos cómo funcionó de verdad (rellena lo que sepas):",
    "Fecha de tu carga:",
    "¿Funcionó? (sí / no / a medias):",
    "Cargadores funcionando / averiados:",
    // con la ficha «Mi coche» (nombre y potencia máxima de carga) la línea ya va con el modelo; sin ella, la plantilla de siempre
    `Potencia máxima que recibió tu coche (kW) y modelo de coche:${coche ? ` ${limpiarLinea(coche.nombre)} (carga hasta ${numeroCorto(coche.cargaMaxKw)} kW)` : ""}`,
    "De qué % a qué % cargaste y cuántos minutos:",
    "Precio pagado (€/kWh o total) y cómo pagaste:",
    "¿Esperaste turno? ¿Cuánto?:",
    "Otros (horario, acceso, servicios, cable corto…):",
    "",
  ];
  return mailto(`Calculadora de Consumo: experiencia en ${nombre}`, sinNb(lineas.join("\n")));
}

export const TEXTO_PROPONER_COCHE = "Proponer un coche que falta";

/**
 * `mailto:` «Proponer un coche que falta» (ficha «Mi coche»): una plantilla para que el usuario escriba marca, modelo, versión, año, autonomía WLTP y, si lo sabe,
 * batería, carga y consumo, y la línea de que solo se incluyen coches con al menos `AUTONOMIA_MIN_WLTP_KM` km WLTP. No lleva nada del viaje ni de la ficha.
 */
export function correoCoche() {
  return mailto("Coche que falta", [
    "Coche que falta en la Calculadora de Consumo",
    `Solo se incluyen coches con al menos ${AUTONOMIA_MIN_WLTP_KM} km de autonomía WLTP.`,
    "",
    "Marca:",
    "Modelo:",
    "Versión:",
    "Año de matriculación:",
    "Acabado (si lo sabes):",
    "Autonomía WLTP (km):",
    "Batería disponible (kWh), si la sabes:",
    "Potencia máxima de carga rápida (kW), si la sabes:",
    "Consumo medio, si lo sabes:",
    "Fuente del dato (ficha técnica, enlace…):",
    "",
  ].join("\n"));
}

/** `mailto:` «Proponer un cargador que falta»: un cuerpo guía; no lleva ningún dato del viaje. */
export function correoPropuesta() {
  return mailto("Calculadora de Consumo: proponer un cargador", [
    "Cargador que falta en la Calculadora de Consumo",
    "",
    "Nombre del sitio:",
    "Dirección o enlace de mapa:",
    "Operador:",
    "Potencia (kW):",
    "Número de cargadores:",
    "Precio (si lo sabes):",
    "",
  ].join("\n"));
}

/** Por qué un trayecto no tiene plan (`plan.sinPlan`), en una frase. `pago` = forma de pago elegida; `potenciaMin` = kW mínimos pedidos (50 por defecto). */
export function mensajeSinPlan(plan, { pago, id = "ida", potenciaMin = 50 } = {}) {
  const subida = potenciaMin > 50; // con la potencia mínima subida, el remedio puede ser bajarla
  switch (plan.sinPlan) {
    case "sin_cargadores": return MENSAJE_SIN_CARGADORES;
    case "potencia": return `No hay cargadores de al menos ${numero(potenciaMin)}${NB}kW en esta ruta. ${MENSAJE_BAJAR_POTENCIA}`;
    case "pago": return `Con «${nombrePago(pago)}» no hay ningún cargador rápido en esta ruta.${subida ? ` ${MENSAJE_BAJAR_POTENCIA}` : ""}`;
    case "ida": return MENSAJE_SIN_IDA;
    default:
      // La vuelta empieza con una carga en el destino si puede; si no hay ningún cargador cerca del destino, se dice
      return [MENSAJE_SIN_PLAN, plan.sinCargaDestino ? MENSAJE_SIN_CARGADORES_DESTINO : null, subida ? MENSAJE_BAJAR_POTENCIA : null].filter(Boolean).join(" ");
  }
}

/**
 * Textos del plan de un trayecto: { mensaje, vacio, paradas: [{ nombre, operador, detalle, texto }], totales }.
 *  · sin plan → `mensaje` (y nada más);
 *  · sin paradas → `vacio` («Sin paradas: llegas con 34 %.»);
 *  · si no, las paradas y los totales.
 */
export function textosPlan(plan, { pago, id = "ida", kmTotal, potenciaMin } = {}) {
  const o = { mensaje: null, vacio: null, paradas: [], totales: null };
  if (plan.sinPlan) { o.mensaje = mensajeSinPlan(plan, { pago, id, potenciaMin }); return o; }
  if (!plan.paradas.length) { o.vacio = `Sin paradas: llegas con ${pctAbajo(plan.llegadaPct)}.`; return o; }
  o.paradas = plan.paradas.map((p) => textoParada(p, kmTotal ?? plan.kmTotal));
  o.totales = textoTotales(plan);
  return o;
}
