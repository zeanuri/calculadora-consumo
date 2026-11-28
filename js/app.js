// La página: formulario, selectores de lugar con mapa, favoritos, estados de carga y fallo, y el resultado.
// El cálculo está en calculo.js y los textos en vista.js; aquí solo hay DOM.
// Privacidad: Photon solo mientras se escribe (con pausa y cancelación), Nominatim solo con «Buscar» o Intro y con
// «Ver su dirección»; marcar o arrastrar la chincheta no llama a ningún buscador.
import { PREFIJO, PAGOS, PAGO_DEFECTO, POTENCIAS_MIN, POTENCIA_MIN_KW } from "./contrato.js";
import { parametros, CRUCERO_SIN_MARGEN } from "./motor.js";
import { instanteMadrid, partesMadrid } from "./meteo.js";
import { calcularViaje, cargarDatosCarga, planificarViaje, cambiarParadaViaje, alternativasViaje } from "./calculo.js";
import { sugerir, buscar, describir, favoritos, filtrarFavoritos } from "./lugares.js";
import { crearMapa, mostrarRuta } from "./mapa.js";
import { MAX_POR } from "./ruta.js";
import { navegacionDelTrayecto, urlGoogleMaps } from "./navegacion.js";
import { guardadoDeFormulario, leerGuardado, puntosPorDelFormulario, indiceHuecoPor, lugarDeFavorito, nombreDeFavorito } from "./formulario.js";
import { graficoSvg } from "./grafico.js";
import { CLAVE_COCHE, leerCoche, hayFicha, guardadoDeCoche, validarCoche, aplicarCoche, cocheDefecto, AJUSTES, AJUSTE_DEFECTO, ajusteValido, factorUsado } from "./coche.js";
import { indexarVehiculos, datosDeGrupo, grupoDeFicha, acabadosDeGrupo, acabadoVigente, conFactorDeLista } from "./coches.js";
const SIN_FAVORITOS = "Todavía sin definir favoritos.";
import {
  textosTrayecto, tablaDetalle, definicionVeredicto, lineaPeso, leerNumero, numero, numeroCorto, lineaCoche, LINEA_SIN_COCHE, textoCoche, correoCoche, NB, NOMBRE_TRAYECTO,
  tituloTrayecto, textosPlan, textoAlternativa, PAGOS_TEXTO, NOTA_PLAN, NOTA_CENSO, NOTA_DIRECTO, AVISO_SIN_CENSO, usaCenso, correoCargador, TEXTO_INFORMAR,
} from "./vista.js";

const CLAVE_FORMULARIO = `${PREFIJO}formulario:v1`;
const CLAVE_SIN_COCHE = `${PREFIJO}cocheSinIndicar:v1`; // true tras «Continuar» sin indicar el coche (usuario, 28-nov)
const PAUSA_SUGERENCIAS_MS = 300;
const TIEMPO_MANUAL = { T: 10, v: 0, d: 0, p: 0 };

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const red = (url, init) => fetch(url, init);

/** Crea un elemento: h("div", { class, on<evento>, ...atributos }, ...hijos). Los textos nunca se interpretan como HTML. */
function h(etiqueta, props = {}, ...hijos) {
  const e = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  const anadir = (x) => {
    if (x === false || x === null || x === undefined) return;
    if (Array.isArray(x)) x.forEach(anadir);
    else e.append(x);
  };
  hijos.forEach(anadir);
  return e;
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------ almacenamiento

function leerAlmacen(clave) {
  try {
    const t = globalThis.localStorage?.getItem(clave);
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
}
function escribirAlmacen(clave, valor) {
  try {
    globalThis.localStorage?.setItem(clave, JSON.stringify(valor));
  } catch { /* sin almacenamiento: la página funciona igual */ }
}

// ------------------------------------------------------------------------------------------------ selector de lugar

const letras = (t) => (String(t).match(/\p{L}|\p{N}/gu) ?? []).length;

// `corta`: cómo se nombra para los lectores de pantalla («origen»); `marca`: texto del marcador del mapa (puntos intermedios).
function crearLugar({ clave, etiqueta, corta = etiqueta.toLowerCase(), ejemplo, nombreDelMapa, sesgo, alCambiar, marca }) {
  const id = `lugar-${clave}`;
  let marcaActual = marca;
  let lugar = null;          // { nombre, detalle, lat, lon, origen: "busqueda" | "favorito" | "mapa" }
  let textoElegido = "";
  let mapa = null;
  let guardado = false;      // el punto actual ya es un favorito
  let poniendoNombre = false; // el campo «Nombre del favorito» está desplegado
  let pausa = null;
  let abortar = null;
  let opciones = [];
  let activo = -1;
  let turno = 0;             // las respuestas de una búsqueda antigua se descartan

  const input = h("input", {
    id, type: "text", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": `${id}-lista`,
    "aria-describedby": `${id}-ayuda ${id}-estado`, autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    placeholder: ejemplo, enterkeyhint: "search",
  });
  const lista = h("ul", { id: `${id}-lista`, class: "lista-sugerencias", role: "listbox", "aria-label": `Sugerencias de ${corta}`, hidden: true });
  const botonBuscar = h("button", { type: "button", class: "boton", onclick: () => buscarPrecisa() }, "Buscar");
  const ayuda = h("p", { id: `${id}-ayuda`, class: "ayuda" },
    "Escribe un favorito, un sitio o una dirección de España. También puedes marcar el punto en el mapa sin escribir la dirección: así no se envía a ningún buscador, salvo que pidas ver su dirección.");
  const estado = h("p", { id: `${id}-estado`, class: "lugar-estado", role: "status" });
  const elegido = h("p", { class: "lugar-elegido", hidden: true });
  const botonMapa = h("button", { type: "button", class: "boton", onclick: () => alternarMapa() }, "Marcar en el mapa");
  const botonDireccion = h("button", { type: "button", class: "boton", hidden: true, onclick: () => verDireccion() }, "Ver su dirección");
  const caja = h("div", { class: "mapa-caja", role: "group", "aria-label": `Mapa del ${corta}` });
  const notaMapa = h("p", { class: "ayuda" }, "Pulsa en el mapa para marcar el punto, o arrastra la chincheta para afinar (portal, garaje, aparcamiento).");
  const bloqueMapa = h("div", { class: "lugar-mapa", hidden: true }, notaMapa, caja);
  const nombreFav = h("input", { id: `${id}-nombre-fav`, type: "text", placeholder: "Por ejemplo: Casa, CEE", maxlength: "80", autocomplete: "off" });
  const botonPedirNombre = h("button", { type: "button", class: "boton boton-fav", hidden: true, "aria-expanded": "false", "aria-controls": `${id}-bloque-fav`, onclick: () => pedirNombre() }, "★ Guardar como favorito");
  const bloqueFav = h("div", { id: `${id}-bloque-fav`, class: "lugar-fav", hidden: true },
    h("div", { class: "campo" }, h("label", { for: `${id}-nombre-fav` }, "Nombre del favorito"), nombreFav),
    h("div", { class: "lugar-fav-botones" },
      h("button", { type: "button", class: "boton", onclick: () => guardarFavorito() }, "Guardar"),
      h("button", { type: "button", class: "boton", onclick: () => cancelarNombre() }, "Cancelar")));

  const rotulo = h("label", { for: id }, etiqueta);
  const raiz = h("div", { class: "lugar" },
    rotulo,
    h("div", { class: "lugar-fila" }, h("div", { class: "combo" }, input, lista), botonBuscar),
    ayuda, estado, elegido, botonPedirNombre, bloqueFav,
    h("div", { class: "lugar-acciones" }, botonMapa, botonDireccion),
    bloqueMapa);

  // ---- estado visible
  function decir(texto, error = false) {
    estado.textContent = texto ?? "";
    estado.classList.toggle("error", Boolean(error));
  }

  function refrescar() {
    elegido.hidden = !lugar;
    elegido.replaceChildren();
    if (lugar) {
      elegido.append(`${guardado ? "★" : "✓"} ${lugar.nombre}`);
      if (lugar.detalle) elegido.append(h("small", {}, lugar.detalle));
      else if (lugar.origen === "mapa") elegido.append(h("small", {}, `${lugar.lat.toFixed(5)}, ${lugar.lon.toFixed(5)}`));
    }
    botonDireccion.hidden = !(lugar && lugar.origen === "mapa" && !lugar.detalle);
    // «★ Guardar como favorito» justo bajo el lugar elegido, salvo que ya sea un favorito; al pulsarlo se despliega el nombre
    const guardable = Boolean(lugar) && !guardado;
    botonPedirNombre.hidden = !guardable || poniendoNombre;
    botonPedirNombre.setAttribute("aria-expanded", String(guardable && poniendoNombre));
    bloqueFav.hidden = !guardable || !poniendoNombre;
    botonMapa.textContent = bloqueMapa.hidden ? (lugar ? "Ver y ajustar en el mapa" : "Marcar en el mapa") : "Ocultar el mapa";
  }

  // ---- lista de sugerencias
  function abrirLista(abierta) {
    lista.hidden = !abierta;
    input.setAttribute("aria-expanded", String(abierta));
    if (!abierta) { input.removeAttribute("aria-activedescendant"); activo = -1; }
  }

  function marcarActivo(i) {
    activo = i;
    [...lista.querySelectorAll('[role="option"]')].forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
    if (i >= 0) {
      const li = $(`#${id}-op${i}`, lista);
      input.setAttribute("aria-activedescendant", `${id}-op${i}`);
      li?.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function pintar({ favs = [], res = [], cabRes = "Sugerencias mientras escribes", pista = false, vacio = "" }) {
    lista.replaceChildren();
    opciones = [];
    const cab = (t) => lista.append(h("li", { class: "cab", role: "presentation" }, t));
    const opcion = (l, esFav) => {
      const i = opciones.length;
      opciones.push({ l, esFav });
      lista.append(h("li", { id: `${id}-op${i}`, role: "option", "aria-selected": "false", onclick: () => elegir(l, esFav ? "favorito" : "busqueda") },
        h("span", { class: "nombre" }, `${esFav ? "★ " : ""}${l.nombre}`),
        l.detalle ? h("span", { class: "detalle" }, l.detalle) : null));
    };
    if (favs.length) { cab("Tus favoritos"); favs.forEach((f) => opcion(f, true)); }
    if (res.length) { cab(cabRes); res.forEach((r) => opcion(r, false)); }
    if (vacio) lista.append(h("li", { class: "pista", role: "presentation" }, vacio));
    if (pista) lista.append(h("li", { class: "pista", role: "presentation" }, "¿No está? Pulsa «Buscar» o Intro para una búsqueda más precisa."));
    abrirLista(lista.children.length > 0);
    marcarActivo(-1);
  }

  function alEscribir() {
    clearTimeout(pausa);
    abortar?.abort();
    const texto = input.value.trim();
    const favs = filtrarFavoritos(texto);
    const hay = letras(texto) >= 3;
    pintar({ favs, pista: hay });
    if (!hay) { decir(""); return; }
    const mio = ++turno;
    pausa = setTimeout(async () => {
      abortar = new AbortController();
      try {
        const res = await sugerir(texto, { fetch: red, sesgo: sesgo?.(), signal: abortar.signal });
        if (mio !== turno) return;
        decir("");
        pintar({ favs, res, pista: true, vacio: res.length ? "" : "Sin sugerencias en la España peninsular." });
      } catch (e) {
        if (e?.name === "AbortError" || mio !== turno) return;
        decir(e.mensaje ?? "No se han podido cargar las sugerencias.", true);
      }
    }, PAUSA_SUGERENCIAS_MS);
  }

  async function buscarPrecisa() {
    const texto = input.value.trim();
    if (letras(texto) < 3) { decir("Escribe al menos tres letras para buscar.", true); return; }
    clearTimeout(pausa);
    abortar?.abort();
    const mio = ++turno;
    decir("Buscando…");
    botonBuscar.disabled = true;
    try {
      const res = await buscar(texto, { fetch: red });
      if (mio !== turno) return;
      decir(res.length ? "" : "Sin resultados en la España peninsular. Prueba con otra forma de escribirlo o marca el punto en el mapa.");
      pintar({ favs: filtrarFavoritos(texto), res, cabRes: "Resultados de la búsqueda" });
    } catch (e) {
      if (mio === turno) decir(e.mensaje ?? "No se ha podido buscar.", true);
    } finally {
      botonBuscar.disabled = false;
      if (!lugar) input.focus(); // el clic en «Buscar» le quitó el foco: se devuelve al campo
    }
  }

  // ---- elegir y limpiar
  function elegir(l, origen) {
    turno++;
    clearTimeout(pausa);
    abortar?.abort();
    lugar = { nombre: l.nombre, detalle: l.detalle ?? "", lat: l.lat, lon: l.lon, origen };
    guardado = origen === "favorito";
    poniendoNombre = false;
    textoElegido = lugar.nombre;
    input.value = textoElegido;
    abrirLista(false);
    decir("");
    mostrarMapa();
    mapa.poner(l.lat, l.lon, { zoom: 16 });
    refrescar();
    alCambiar();
  }

  function limpiarElegido() {
    lugar = null;
    guardado = false;
    poniendoNombre = false;
    textoElegido = "";
    mapa?.quitar();
    refrescar();
    alCambiar();
  }

  // ---- mapa
  function mostrarMapa() {
    bloqueMapa.hidden = false;
    const nuevo = !mapa;
    if (nuevo) mapa = crearMapa(caja, { alMover: moverChincheta, marca: marcaActual });
    requestAnimationFrame(() => mapa.mapa.invalidateSize());
    // mapa recién creado (p. ej. un punto restaurado del formulario guardado): cerca del punto, no en toda la península
    if (lugar) mapa.poner(lugar.lat, lugar.lon, { zoom: nuevo || lugar.origen !== "mapa" ? 16 : mapa.mapa.getZoom() });
    refrescar();
  }
  function alternarMapa() {
    if (bloqueMapa.hidden) mostrarMapa();
    else { bloqueMapa.hidden = true; refrescar(); }
  }
  // Marcar o arrastrar: no se llama a ningún buscador
  function moverChincheta({ lat, lon }) {
    lugar = { nombre: nombreDelMapa, detalle: "", lat, lon, origen: "mapa" };
    guardado = false;
    poniendoNombre = false;
    textoElegido = lugar.nombre;
    input.value = textoElegido;
    abrirLista(false);
    decir("");
    refrescar();
    alCambiar();
  }

  async function verDireccion() {
    if (!lugar || lugar.origen !== "mapa") return;
    const { lat, lon } = lugar;
    decir("Buscando la dirección de ese punto…");
    botonDireccion.disabled = true;
    try {
      const d = await describir(lat, lon, { fetch: red });
      if (!lugar || lugar.lat !== lat || lugar.lon !== lon) return;
      if (d) { lugar.detalle = d.detalle; decir(""); } else decir("No hay una dirección conocida para ese punto.");
      refrescar();
      alCambiar();
    } catch (e) {
      decir(e.mensaje ?? "No se ha podido buscar la dirección.", true);
    } finally {
      botonDireccion.disabled = false;
    }
  }

  function pedirNombre() {
    if (!lugar) return;
    poniendoNombre = true;
    nombreFav.value = "";   // vacío: si se guarda así, el nombre es el del sitio
    refrescar();
    nombreFav.focus();
  }
  function cancelarNombre() {
    poniendoNombre = false;
    refrescar();
    botonPedirNombre.focus();
  }
  function guardarFavorito() {
    if (!lugar) return;
    const nombre = nombreDeFavorito(nombreFav.value, lugar);
    try {
      favoritos.guardar({ nombre, detalle: lugar.detalle, lat: lugar.lat, lon: lugar.lon });
    } catch (e) {
      decir(e.mensaje ?? "No se ha podido guardar el favorito.", true);
      nombreFav.focus();
      return;
    }
    lugar.nombre = nombre;
    textoElegido = nombre;
    input.value = nombre;
    guardado = true;
    poniendoNombre = false;
    refrescar();
    decir(`★ Guardado como favorito: ${nombre}.`);
    alCambiar();
    document.dispatchEvent(new CustomEvent("favoritos-cambiados"));
  }

  // ---- teclado y foco
  nombreFav.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); guardarFavorito(); } // Intro aquí guarda el favorito, no envía el formulario
    else if (e.key === "Escape") { e.preventDefault(); cancelarNombre(); }
  });
  input.addEventListener("input", () => {
    if (lugar && input.value !== textoElegido) limpiarElegido();
    alEscribir();
  });
  input.addEventListener("focus", () => {
    if (!lugar && !input.value.trim()) {
      const favs = filtrarFavoritos("");
      // sin favoritos, un aviso en lugar de una lista vacía (usuario, 28-nov)
      pintar(favs.length ? { favs } : { vacio: SIN_FAVORITOS });
    }
  });
  input.addEventListener("blur", () => setTimeout(() => abrirLista(false), 150));
  lista.addEventListener("mousedown", (e) => e.preventDefault()); // que pulsar una opción no quite el foco antes de elegir
  input.addEventListener("keydown", (e) => {
    const abierta = !lista.hidden;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!abierta) alEscribir();
      else if (opciones.length) marcarActivo(Math.min(opciones.length - 1, activo + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (abierta && opciones.length) marcarActivo(Math.max(0, activo - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (abierta && activo >= 0) elegir(opciones[activo].l, opciones[activo].esFav ? "favorito" : "busqueda");
      else buscarPrecisa();
    } else if (e.key === "Escape" && abierta) {
      e.preventDefault();
      abrirLista(false);
    }
  });

  refrescar();
  return {
    raiz, input,
    obtener: () => lugar,
    restaurar(l) {
      if (!l) return;
      lugar = { nombre: l.nombre, detalle: l.detalle ?? "", lat: l.lat, lon: l.lon, origen: l.origen ?? "busqueda" };
      guardado = lugar.origen === "favorito";
      poniendoNombre = false;
      textoElegido = lugar.nombre;
      input.value = textoElegido;
      refrescar();
    },
    // Fija un lugar desde fuera (p. ej. un favorito del diálogo «Mis favoritos»): igual que elegirlo en las sugerencias del campo
    fijar(l, origen = "favorito") { elegir(l, origen); },
    lleno: () => lugar !== null,
    // Cambia el rótulo y el número del marcador (al quitar el primero de dos puntos, el segundo pasa a ser el 1)
    rotular(nuevaEtiqueta, nuevaCorta, nuevaMarca) {
      rotulo.textContent = nuevaEtiqueta;
      lista.setAttribute("aria-label", `Sugerencias de ${nuevaCorta}`);
      caja.setAttribute("aria-label", `Mapa del ${nuevaCorta}`);
      marcaActual = nuevaMarca;
      mapa?.marcar(nuevaMarca);
    },
    destruir() { clearTimeout(pausa); abortar?.abort(); mapa?.destruir(); mapa = null; },
    marcarError(texto) { input.setAttribute("aria-invalid", "true"); decir(texto, true); },
    quitarError() { input.removeAttribute("aria-invalid"); },
  };
}

// ------------------------------------------------------------------------------------------------ fechas y números

function fechaMadrid(ms) {
  const p = partesMadrid(ms);
  return `${p.anio}-${String(p.mes).padStart(2, "0")}-${String(p.dia).padStart(2, "0")}`;
}
const hoy = () => fechaMadrid(Date.now());

function sumarDias(fecha, dias) {
  const [a, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}


// ------------------------------------------------------------------------------------------------ resultado

function leyenda() {
  const rayita = (color, dash) => `<svg width="24" height="8" aria-hidden="true"><line x1="0" y1="4" x2="24" y2="4" stroke="${color}" stroke-width="3"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg>`;
  const ul = h("ul", { class: "leyenda" });
  ul.innerHTML = `<li>${rayita("#1B7A45")}Tiempo previsto</li>`
    + `<li>${rayita("#C2410C", "5 3")}Con más frío y viento (−5 °C, +10 km/h de cara)</li>`
    + `<li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" fill="#E4E4DE"/></svg>Altitud</li>`;
  return ul;
}

function tarjeta(t, minimo) {
  const x = textosTrayecto(t, { minimo });
  return h("article", { class: `trayecto v-${x.veredicto}`, "aria-label": x.titulo },
    h("h3", { class: "t-titulo" }, x.titulo),
    h("p", { class: "t-distancia" }, x.distanciaTiempo),
    x.reparto ? h("p", { class: "t-reparto" }, x.reparto) : null,
    h("p", { class: "pastilla" }, x.etiqueta),
    h("p", { class: "t-principal" }, x.principal),
    x.secundaria ? h("p", { class: "t-secundaria" }, x.secundaria) : null,
    x.hueco ? h("p", { class: "t-hueco" }, x.hueco) : null,
    x.explicacion ? h("p", { class: "t-explicacion" }, x.explicacion) : null,
    x.palancas.length ? [
      h("p", { class: "t-palancas-titulo" }, "Para llegar con más margen"),
      h("ul", { class: "t-palancas" }, x.palancas.map((p) => h("li", {}, p))),
    ] : null,
    h("p", { class: "t-fuente" }, x.fuente));
}

function listaAvisos(viaje) {
  const varios = viaje.trayectos.length > 1;
  const filas = [];
  for (const t of viaje.trayectos) for (const a of t.avisos) filas.push(varios ? `${NOMBRE_TRAYECTO[t.id]}: ${a}` : a);
  for (const a of viaje.avisos) filas.push(a);
  if (!filas.length) return null;
  return h("section", { class: "avisos", "aria-labelledby": "titulo-avisos" },
    h("h3", { id: "titulo-avisos" }, "Avisos"), h("ul", {}, filas.map((f) => h("li", {}, f))));
}

function tablaHtml(viaje) {
  const tabla = tablaDetalle(viaje.trayectos, { minimo: viaje.entrada.minimo });
  return h("section", { class: "detalle", "aria-labelledby": "titulo-detalle" },
    h("h3", { id: "titulo-detalle" }, "Detalle"),
    h("div", { class: "tabla-caja" },
      h("table", {},
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, h("span", { class: "solo-lectores" }, "Dato")), tabla.columnas.map((c) => h("th", { scope: "col" }, c)))),
        h("tbody", {}, tabla.filas.map((f) => h("tr", {}, h("th", { scope: "row" }, f.etiqueta), f.celdas.map((c, i) => h("td", { class: c.alerta ? "alerta" : "", "data-etiqueta": tabla.columnas[i] }, c.texto))))))),
    h("div", { class: "definicion" }, definicionVeredicto().map((p) => h("p", {}, p))));
}

// ------------------------------------------------------------------------------------------------ aplicación

async function iniciar() {
  const formulario = $("#formulario");
  const btnCalcular = $("#btn-calcular");
  const cajaErrores = $("#errores");
  const seccionResultado = $("#resultado");
  const progreso = $("#progreso");
  const contenido = $("#contenido-resultado");
  let P = null;
  let coche = null;           // la ficha «Mi coche» en uso: la guardada o, sin ficha, la del C-HR+ por defecto
  let sinCoche = false;       // «Continuar» sin elegir coche (usuario, 28-nov): se calcula con la ficha por defecto (el C-HR+); la línea dice LINEA_SIN_COCHE (vista.js) y el correo del cargador no lleva coche
  let ultimaEntrada = null;
  let viajeActual = null;
  let observador = null;
  let mapaResultado = null;   // mapa de la ruta de la ida (con puntos intermedios, o al abrir el plan de carga)

  // ---- plan de carga (parte 2): botón, panel, «Cómo pagas», paradas con «Cambiar». Se crea aquí arriba porque el selector
  // «Cómo pagas» se guarda y se restaura con el formulario.
  const selectPago = h("select", { id: "pago", "aria-describedby": "ayuda-pago" },
    PAGOS.map((p) => h("option", { value: p }, PAGOS_TEXTO[p])));
  selectPago.value = PAGO_DEFECTO;
  // «Potencia mínima del cargador» (usuario, 28-nov): 50 kW si no se elige otra cosa; se guarda con el formulario como «Cómo pagas»
  const selectPotencia = h("select", { id: "potencia-min", "aria-describedby": "ayuda-potencia-min" },
    POTENCIAS_MIN.map((kw) => h("option", { value: String(kw) }, kw === POTENCIA_MIN_KW ? `${kw} kW (todos)` : `${kw} kW o más`)));
  selectPotencia.value = String(POTENCIA_MIN_KW);
  const contenidoPlan = h("div", { class: "plan-contenido" });
  // Bajo «Calculado con el tiempo previsto.»: solo cuando el plan usa estaciones del censo oficial (sin revisar)
  const notaCenso = h("p", { class: "ayuda nota-censo", hidden: true }, NOTA_CENSO);
  const notaDirecto = h("p", { class: "ayuda nota-censo", hidden: true }, NOTA_DIRECTO);
  // «Contar cómo funciona este cargador»: abre el correo con los datos del cargador (y nada del viaje)
  // (con el nombre del coche y su potencia máxima de carga de «Mi coche» en la línea «modelo de coche»; nada más del usuario)
  const enlaceInforme = (cargador, precio, aprox) => h("a", { class: "informar", href: correoCargador({ cargador, precio, pago: estadoPlan?.pago ?? selectPago.value, aprox, coche: sinCoche ? undefined : coche }), rel: "noopener" }, TEXTO_INFORMAR);
  const panelPlan = h("div", { id: "panel-plan", class: "plan-panel", hidden: true },
    h("div", { class: "campo campo-pago" },
      h("label", { for: "pago" }, "Cómo pagas"), selectPago,
      h("p", { class: "ayuda", id: "ayuda-pago" }, "Con cada forma solo valen los cargadores con precio para ella.")),
    h("div", { class: "campo campo-pago" },
      h("label", { for: "potencia-min" }, "Potencia mínima del cargador"), selectPotencia,
      h("p", { class: "ayuda", id: "ayuda-potencia-min" }, "Solo se proponen cargadores de al menos esta potencia. Por encima de la carga rápida máxima de tu coche no cargas más rápido, y hay menos donde elegir.")),
    contenidoPlan,
    h("p", { class: "ayuda nota-plan" }, NOTA_PLAN),
    notaCenso, notaDirecto);
  const botonPlan = h("button", { type: "button", class: "boton-oscuro", "aria-expanded": "false", "aria-controls": "panel-plan", onclick: () => alternarPlan() }, "Planificar la carga");
  const zonaPlan = h("section", { class: "plan", "aria-label": "Planificar la carga" }, botonPlan, panelPlan);
  let estadoPlan = null;      // { pago, ida, vuelta } de planificarViaje
  let datosCarga = null;      // promesa de { cargadores, curva }
  let mapaIdaActual = null;   // el mapa de la ida del resultado actual (o null si no lo hay)

  function reiniciarPlan() {
    estadoPlan = null;
    panelPlan.hidden = true;
    botonPlan.textContent = "Planificar la carga";
    botonPlan.setAttribute("aria-expanded", "false");
    contenidoPlan.replaceChildren();
    notaCenso.hidden = true;
    notaDirecto.hidden = true;
  }

  const leerJson = async (ruta) => {
    const r = await fetch(ruta);
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  async function datosDelPlan() {
    datosCarga ??= cargarDatosCarga(leerJson).catch((e) => { datosCarga = null; throw e; });
    // la batería de «Mi coche» y su potencia máxima de carga se aplican aquí, al usarlos: lo que guarda la promesa son solo los datos
    return { ...(await datosCarga), P: aplicarCoche(P, coche), cargaMaxKw: coche.cargaMaxKw };
  }

  async function alternarPlan() {
    if (!panelPlan.hidden) { reiniciarPlan(); dibujarMapaIda(); return; }
    panelPlan.hidden = false;
    botonPlan.textContent = "Ocultar la planificación";
    botonPlan.setAttribute("aria-expanded", "true");
    await calcularPlan();
  }

  async function calcularPlan() {
    const viaje = viajeActual;
    if (!viaje) return;
    contenidoPlan.replaceChildren(h("p", { class: "ayuda" }, "Calculando las paradas…"));
    try {
      const datos = await datosDelPlan();
      if (viaje !== viajeActual || panelPlan.hidden) return;
      estadoPlan = planificarViaje(viaje, datos, { pago: selectPago.value, potenciaMin: Number(selectPotencia.value) });
      pintarPlan();
    } catch (e) {
      if (viaje !== viajeActual) return;
      estadoPlan = null;
      contenidoPlan.replaceChildren(h("p", { class: "plan-mensaje", role: "alert" }, e?.mensaje ?? "No se ha podido planificar la carga."),
        h("button", { type: "button", class: "boton", onclick: () => calcularPlan() }, "Reintentar"));
    }
  }

  async function cambiarDe(t, i, idNuevo) {
    const nuevo = cambiarParadaViaje(viajeActual, estadoPlan, t.id, i, idNuevo, await datosDelPlan());
    if (!nuevo) return;
    estadoPlan = nuevo;
    pintarPlan();
    $(`#cambiar-${t.id}-${i}`)?.focus();
  }

  async function alternar(t, i, boton, caja) {
    const abierta = boton.getAttribute("aria-expanded") === "true";
    boton.setAttribute("aria-expanded", String(!abierta));
    caja.hidden = abierta;
    if (abierta || caja.dataset.listo) return;
    caja.dataset.listo = "1";
    const alts = alternativasViaje(viajeActual, estadoPlan, t.id, i, await datosDelPlan());
    caja.replaceChildren(...(alts.length
      ? [h("p", { class: "ayuda" }, "Otro cargador para esta parada:"),
        h("ul", { class: "alternativas" }, alts.map((a) => h("li", {}, h("button", { type: "button", class: "alternativa", onclick: () => cambiarDe(t, i, a.id) }, textoAlternativa(a)), enlaceInforme(a.cargador, a.precio, a.precioAprox))))]
      : [h("p", { class: "ayuda" }, "No hay otro cargador rápido que sirva para esta parada.")]));
  }

  // «Abrir en Google Maps»: un botón por tramo (hasta 3 paradas por enlace en el móvil); el enlace se construye SOLO al pulsar, nunca antes (privacidad: el recorrido no sale hasta entonces)
  function botonesMapa(t, plan) {
    if (!plan || plan.sinPlan) return null;
    const tramos = navegacionDelTrayecto(t, plan);
    return h("div", { class: "navegacion" }, tramos.map((tramo) => h("button", {
      type: "button", class: "boton boton-mapa",
      onclick: () => { window.open(urlGoogleMaps(tramo), "_blank", "noopener"); },
    }, tramo.texto)));
  }

  function pintarPlan() {
    if (!estadoPlan || !viajeActual) return;
    notaCenso.hidden = !viajeActual.trayectos.some((t) => usaCenso(estadoPlan[t.id]));
    notaDirecto.hidden = estadoPlan.pago !== "directo";
    contenidoPlan.replaceChildren(...(estadoPlan.sinCenso ? [h("p", { class: "ayuda plan-aviso" }, AVISO_SIN_CENSO)] : []), ...viajeActual.trayectos.map((t) => {
      const x = textosPlan(estadoPlan[t.id], { pago: estadoPlan.pago, id: t.id, kmTotal: t.km, potenciaMin: estadoPlan.potenciaMin });
      return h("section", { class: "plan-trayecto", "aria-label": tituloTrayecto(t) },
        h("h4", {}, tituloTrayecto(t)),
        x.mensaje ? h("p", { class: "plan-mensaje" }, x.mensaje) : null,
        x.vacio ? h("p", { class: "plan-vacio" }, x.vacio) : null,
        x.paradas.length ? h("ol", { class: "paradas" }, x.paradas.map((p, i) => {
          const caja = h("div", { class: "alternativas-caja", id: `alt-${t.id}-${i}`, hidden: true });
          const boton = h("button", {
            type: "button", class: "boton", id: `cambiar-${t.id}-${i}`, "aria-expanded": "false", "aria-controls": `alt-${t.id}-${i}`,
            onclick: () => alternar(t, i, boton, caja),
          }, "Cambiar");
          return h("li", { class: "parada" },
            h("div", { class: "parada-fila" },
              h("p", { class: "parada-texto" }, p.prefijo, h("strong", {}, p.nombre), ` (${p.operador}) · ${p.detalle}`), boton),
            enlaceInforme(estadoPlan[t.id].paradas[i].cargador, estadoPlan[t.id].paradas[i].precio, estadoPlan[t.id].paradas[i].precioAprox),
            caja);
        })) : null,
        x.totales ? h("p", { class: "plan-totales" }, x.totales) : null,
        botonesMapa(t, estadoPlan[t.id]));
    }));
    dibujarMapaIda();
  }

  // Marcadores P1, P2… de las paradas de la ida sobre el mapa de la ruta de la ida (se crea aquí si no había puntos intermedios)
  function dibujarMapaIda() {
    const ida = viajeActual?.trayectos[0];
    if (!ida) return;
    const paradas = estadoPlan?.ida?.paradas ?? [];
    if (!mapaResultado) {
      if (!paradas.length) return;
      mapaIdaActual = mapaDeLaIda(ida, { siempre: true });
      zonaPlan.after(mapaIdaActual.elemento);
      try { mapaResultado = crearMapa(mapaIdaActual.caja); } catch (e) {
        console.error(e);
        mapaIdaActual.caja.replaceChildren(h("p", { class: "ayuda" }, "No se ha podido dibujar el mapa."));
        return;
      }
    }
    const marcas = paradas.map((p, i) => ({ lat: p.cargador.lat, lon: p.cargador.lon, texto: `P${i + 1}`, titulo: p.cargador.nombre, clase: "parada" }));
    try {
      mostrarRuta(mapaResultado, ida.puntos, { marcadores: [...mapaIdaActual.marcas, ...marcas] });
      requestAnimationFrame(() => mapaResultado?.mapa.invalidateSize());
    } catch (e) { console.error(e); }
    mapaIdaActual.leyenda.textContent = [...mapaIdaActual.marcas, ...marcas].map((m) => `${m.texto} ${m.titulo}`).join(" · ");
  }

  // ---- lugares
  let guardarPendiente = null;
  const programarGuardado = () => {
    clearTimeout(guardarPendiente);
    guardarPendiente = setTimeout(guardarFormulario, 400);
  };
  const origen = crearLugar({
    clave: "origen", etiqueta: "Origen", ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Origen en el mapa",
    alCambiar: () => { origen.quitarError(); programarGuardado(); },
  });
  const destino = crearLugar({
    clave: "destino", etiqueta: "Destino", ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Destino en el mapa",
    sesgo: () => { const o = origen.obtener(); return o ? { lat: o.lat, lon: o.lon } : undefined; },
    alCambiar: () => { destino.quitarError(); programarGuardado(); },
  });
  $("#slot-origen").replaceWith(origen.raiz);
  $("#slot-destino").replaceWith(destino.raiz);

  // ---- puntos intermedios («Pasando por»): hasta MAX_POR, solo en la ida, con «Solo ida» y con «Ida y vuelta»
  const contenedorPor = $("#intermedios");
  const filaPor = $(".fila-por");
  const btnPor = $("#anadir-intermedio");
  const camposPor = [];   // [{ lugar, caja }] en el orden de la ruta
  let contadorPor = 0;

  function rotularPor() {
    camposPor.forEach((c, i) => {
      const n = i + 1;
      const rotulo = camposPor.length > 1 ? `Pasando por ${n} (solo en la ida)` : "Pasando por (solo en la ida)";
      c.lugar.rotular(rotulo, `punto intermedio ${n}`, String(n));
      c.quitar.setAttribute("aria-label", `Quitar el punto intermedio ${n}`);
    });
    filaPor.hidden = camposPor.length >= MAX_POR;
  }

  function anadirPor(restaurado = null) {
    if (camposPor.length >= MAX_POR) return null;
    const lugar = crearLugar({
      clave: `por${++contadorPor}`, etiqueta: "Pasando por (solo en la ida)", corta: "punto intermedio", marca: "1",
      ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Punto intermedio en el mapa",
      sesgo: () => { const o = origen.obtener(); return o ? { lat: o.lat, lon: o.lon } : undefined; },
      alCambiar: () => { lugar.quitarError(); programarGuardado(); },
    });
    const quitar = h("button", { type: "button", class: "enlace-boton peligro quitar-por", onclick: () => quitarPor(campo) }, "× Quitar");
    const caja = h("div", { class: "intermedio" }, lugar.raiz, quitar);
    const campo = { lugar, caja, quitar };
    camposPor.push(campo);
    contenedorPor.append(caja);
    if (restaurado) lugar.restaurar(restaurado);
    rotularPor();
    return campo;
  }

  function quitarPor(campo) {
    const i = camposPor.indexOf(campo);
    if (i < 0) return;
    campo.lugar.destruir();
    campo.caja.remove();
    camposPor.splice(i, 1);
    rotularPor();
    guardarFormulario();
    btnPor.focus();
  }

  btnPor.addEventListener("click", () => {
    const campo = anadirPor();
    campo?.lugar.input.focus();
    guardarFormulario();
  });

  // ---- parámetros del coche
  try {
    const r = await fetch("datos/vehiculo.json");
    if (!r.ok) throw new Error(String(r.status));
    P = parametros(await r.json());
  } catch {
    mostrarErrores(["No se han podido cargar los datos del coche (datos/vehiculo.json). Recarga la página."]);
    btnCalcular.disabled = true;
  }

  // ---- «Mi coche»: la ficha (Marca → Modelo → Versión → Año, batería disponible, factor de consumo, carga rápida máxima) se guarda en el dispositivo.
  // Lista cerrada (usuario, 28-nov): el coche se elige del listado de eléctricos de batería matriculados en España desde 2020 con al menos 250 km WLTP
  // (datos/vehiculos_es.json, que se carga al abrir la página). Quien no está en el listado no puede usar la app: «Mi coche no está» solo explica eso y
  // ofrece «Proponer un coche que falta» (mailto). Una ficha guardada que no corresponde a un grupo del listado (las viejas de texto libre, un grupo que ya no
  // existe) no vale: sale la ficha obligatoria, VACÍA (usuario, 28-nov: nada preseleccionado; Modelo, Versión y Año desactivados hasta elegir el anterior). Si el listado no carga, la app no se puede usar.
  const seccionCoche = $("#mi-coche");
  const lineaCocheEl = $("#coche-linea");
  const fichaCoche = $("#coche-ficha");
  const erroresCoche = $("#coche-errores");
  const cambiarCoche = $("#coche-cambiar");
  const cancelarCoche = $("#coche-cancelar");
  const guardarCoche = $("#coche-guardar");
  const continuarCoche = $("#coche-continuar");
  const bloqueLista = $("#coche-lista");
  const bloqueResto = $("#coche-resto");
  const estadoLista = $("#coche-cargando");
  const origenCoche = $("#coche-origen");
  const botonNoEsta = $("#coche-no-esta");
  const avisoNoEsta = $("#coche-falta");
  const seleccion = { marca: $("#coche-sel-marca"), modelo: $("#coche-sel-modelo"), anio: $("#coche-sel-anio"), version: $("#coche-sel-version") };
  const numeros = { bateria: $("#coche-bateria"), factor: $("#coche-factor"), carga: $("#coche-carga") };
  // Acabado: lista cerrada de la versión elegida (viene en la fila del listado, de la lista propia); sin acabados en la versión, el campo no aparece. Solo para reconocer el coche: no entra en ningún cálculo
  const acabado = $("#coche-acabado");
  const campoAcabado = $("#coche-acabado-campo");
  // Ajuste por la experiencia (usuario, 28-nov): ×0,75 a ×1,25 en saltos de 0,05, ×1 por defecto; el factor del coche es de solo lectura y el cálculo usa factor × ajuste
  const ajusteSel = $("#coche-ajuste");
  const textoFactorUsado = $("#coche-factor-usado");
  const etiquetaAjuste = (a) => (a === AJUSTE_DEFECTO ? "×1 (sin ajuste)" : `×${a.toFixed(2).replace(".", ",")}`);
  ajusteSel.replaceChildren(...AJUSTES.map((a) => h("option", { value: String(a) }, etiquetaAjuste(a))));
  const ajusteElegido = () => ajusteValido(Number(ajusteSel.value)) ?? AJUSTE_DEFECTO;
  /** «Factor usado: 1,17 × 0,95 = 1,11», solo si hay ajuste (con ×1 el factor usado es el del coche). */
  function pintarFactorUsado() {
    const f = leerNumero(numeros.factor.value), a = ajusteElegido();
    textoFactorUsado.hidden = !(a !== AJUSTE_DEFECTO && Number.isFinite(f));
    if (!textoFactorUsado.hidden) textoFactorUsado.textContent = `Factor usado: ${numeroCorto(f)} × ${numeroCorto(a)} = ${numeroCorto(factorUsado({ factor: f, ajuste: a }))}`;
  }
  const ponerAjuste = (a) => { ajusteSel.value = String(ajusteValido(a) ?? AJUSTE_DEFECTO); pintarFactorUsado(); };
  $("#coche-falta-enlace").href = correoCoche();
  let hayCocheGuardado = false;
  let vehiculos = null;        // índice del listado; null mientras no ha cargado (o si no cargó)
  let estadoFicha = "cargando"; // "cargando" | "lista" | "fallo" (el listado no cargó: la app no se puede usar)
  let versionesDelModelo = []; // opciones del selector de versión (las del año elegido): [{ id, etiqueta, etiquetaAnios, grupo }]

  const todosLosCampos = () => [...Object.values(seleccion), ...Object.values(numeros), acabado, ajusteSel];
  const rellenarSelect = (el, opciones, textoVacio, valor = "") => {
    el.replaceChildren(h("option", { value: "" }, textoVacio), ...opciones.map(([v, t]) => h("option", { value: v }, t)));
    el.disabled = opciones.length === 0;
    el.value = opciones.some(([v]) => v === valor) ? valor : "";
  };
  const grupoElegido = () => versionesDelModelo.find((v) => v.id === seleccion.version.value)?.grupo ?? null;

  function aplicarEstado() {
    estadoLista.textContent = estadoFicha === "fallo" ? "No se pudo cargar la lista de coches. Recarga la página." : "Cargando la lista de coches…";
    estadoLista.hidden = estadoFicha === "lista";
    bloqueLista.hidden = estadoFicha !== "lista";
    bloqueResto.hidden = estadoFicha !== "lista";
    if (estadoFicha !== "lista") origenCoche.hidden = true;
  }
  function decirNoEsta(abierto) {
    avisoNoEsta.hidden = !abierto;
    botonNoEsta.setAttribute("aria-expanded", String(abierto));
  }

  /**
   * Marca → Modelo → Año → Versión → Acabado (usuario, 28-nov): cada nivel vacía lo que depende de él y queda desactivado hasta elegir el anterior. El año ofrece la unión de los
   * años de las versiones del modelo (con uno solo, se elige solo); la versión, las que tienen matriculaciones ese año, con sus años de venta; el acabado, los de la versión.
   */
  function poblarCadena({ marca = "", modelo = "", anio = "", id = "", acabado: acabadoElegido = "" } = {}) {
    rellenarSelect(seleccion.marca, vehiculos.marcas().map((m) => [m, m]), "Elige la marca", marca);
    rellenarSelect(seleccion.modelo, seleccion.marca.value ? vehiculos.modelos(seleccion.marca.value).map((m) => [m, m]) : [], "Elige el modelo", modelo);
    const anios = seleccion.modelo.value ? vehiculos.anios(seleccion.marca.value, seleccion.modelo.value).map((a) => [String(a), String(a)]) : [];
    rellenarSelect(seleccion.anio, anios, "Elige el año", String(anio));
    if (anios.length === 1) seleccion.anio.value = anios[0][0];
    versionesDelModelo = seleccion.anio.value ? vehiculos.versiones(seleccion.marca.value, seleccion.modelo.value, seleccion.anio.value) : [];
    rellenarSelect(seleccion.version, versionesDelModelo.map((v) => [v.id, v.etiquetaAnios]), "Elige la versión", id);
    const g = grupoElegido();
    const acabados = acabadosDeGrupo(g);
    campoAcabado.hidden = acabados.length === 0;
    rellenarSelect(acabado, acabados.map((a) => [a, a]), "Sin indicar", acabadoElegido);
  }

  // ¿Los tres números de la ficha son los del grupo? (al abrir la ficha, para decir de dónde salen solo si es verdad)
  function numerosSonDe(d) {
    const igual = (campo, x) => x == null || leerNumero(numeros[campo].value) === x;
    return igual("bateria", d.bateriaKwh) && igual("carga", d.cargaMaxKw) && igual("factor", d.factor);
  }
  function decirOrigen(g, { rellenar }) {
    const d = datosDeGrupo(g);
    if (rellenar) {
      // lo que el grupo no trae queda vacío: lo escribe el usuario (no se arrastra el dato del coche anterior)
      numeros.bateria.value = d.bateriaKwh != null ? numeroCorto(d.bateriaKwh) : "";
      numeros.carga.value = d.cargaMaxKw != null ? numeroCorto(d.cargaMaxKw) : "";
      numeros.factor.value = d.factor != null ? numeroCorto(d.factor) : "";
      pintarFactorUsado();
    }
    const ver = rellenar || numerosSonDe(d);
    origenCoche.hidden = !ver;
    if (ver) origenCoche.textContent = d.texto;
  }

  /** La parte de identidad de la ficha: el grupo del listado al que corresponde (si lo hay); si no, la cadena vacía. */
  function ponerIdentidad(c) {
    if (estadoFicha !== "lista") return;
    const g = grupoDeFicha(vehiculos, c);
    if (g) {
      poblarCadena({ marca: g.marca, modelo: g.modelo, anio: c.anio ?? "", id: g.id, acabado: c.acabado ?? "" });
      decirOrigen(g, { rellenar: false });
    } else {
      poblarCadena({});
      origenCoche.hidden = true;
    }
  }

  // quita los errores de un intento de guardar (al elegir o escribir algo, ya no valen)
  function quitarErrores() {
    erroresCoche.hidden = true;
    erroresCoche.replaceChildren();
    for (const el of todosLosCampos()) el.removeAttribute("aria-invalid");
  }
  function limpiarErrores() { quitarErrores(); decirNoEsta(false); }
  // sin versión elegida los números quedan vacíos y el ajuste vuelve a ×1
  const vaciarNumeros = () => { for (const el of Object.values(numeros)) el.value = ""; ponerAjuste(AJUSTE_DEFECTO); };

  function ponerFicha(c) {
    numeros.bateria.value = numeroCorto(c.bateriaKwh);
    numeros.factor.value = numeroCorto(c.factor);
    numeros.carga.value = numeroCorto(c.cargaMaxKw);
    ponerAjuste(c.ajuste);
    limpiarErrores();
    ponerIdentidad(c);
  }
  /** La ficha de la primera vez (o sin ficha válida): nada elegido, Modelo, Versión y Año desactivados, y los números vacíos hasta elegir la versión. */
  function ponerFichaVacia() {
    vaciarNumeros();
    limpiarErrores();
    origenCoche.hidden = true;
    if (estadoFicha === "lista") poblarCadena({});
  }

  function asegurarVehiculos() {
    return fetch("datos/vehiculos_es.json")
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((j) => { const idx = indexarVehiculos(j.vehiculos, { anioFinal: Number(String(j.datosHasta ?? "").slice(0, 4)) || null, idsFusionados: j.idsFusionados ?? {} }); if (!idx.marcas().length) throw new Error("lista vacía"); vehiculos = idx; return true; })
      .catch(() => false);
  }

  // Se puede calcular con una ficha guardada o tras «Continuar» sin indicar el coche (usuario, 28-nov)
  const puedeCalcular = () => hayCocheGuardado || sinCoche;
  function mostrarFicha(abierta) {
    fichaCoche.hidden = !abierta;
    // sin ficha válida ni «Continuar», no se ve el formulario del viaje
    $("#formulario").hidden = !puedeCalcular();
    $("#coche-obligatorio").hidden = puedeCalcular() || estadoFicha !== "lista";
    lineaCocheEl.hidden = abierta || !puedeCalcular();
    cancelarCoche.hidden = !puedeCalcular();
    continuarCoche.hidden = puedeCalcular() || estadoFicha !== "lista";
    cambiarCoche.setAttribute("aria-expanded", String(abierta));
    if (!abierta && coche) $("#coche-texto").textContent = sinCoche ? LINEA_SIN_COCHE : lineaCoche(coche).replaceAll(NB, " ");
  }

  if (P) {
    const guardada = leerAlmacen(CLAVE_COCHE);
    coche = leerCoche(guardada, P);
    ponerFicha(coche);
    aplicarEstado();
    mostrarFicha(true); // mientras carga el listado solo se ve «Cargando la lista de coches…»
    asegurarVehiculos().then((ok) => {
      estadoFicha = ok ? "lista" : "fallo";
      // vale la ficha guardada si es de un grupo del listado; si no, se vuelve a elegir, con la ficha vacía (`coche` queda en el de por defecto, que no se ve ni se usa: el formulario del viaje está oculto)
      const grupoGuardado = ok ? grupoDeFicha(vehiculos, coche) : null;
      hayCocheGuardado = ok && hayFicha(guardada) && grupoGuardado !== null;
      if (ok && !hayCocheGuardado) coche = cocheDefecto(P);
      // un acabado guardado que ya no está en la lista de la versión se lee como «Sin indicar»
      else if (hayCocheGuardado && coche.acabado && acabadoVigente(grupoGuardado, coche.acabado) === "") { const { acabado: _viejo, ...sinAcabado } = coche; coche = sinAcabado; }
      // «Continuar» de una visita anterior: sin ficha, se sigue con la de por defecto
      sinCoche = ok && !hayCocheGuardado && leerAlmacen(CLAVE_SIN_COCHE) === true;
      // el factor del coche se recalcula desde la lista; una ficha de antes (factor escrito a mano) pasa a factor del coche × ajuste
      if (hayCocheGuardado) coche = conFactorDeLista(coche, guardada, grupoGuardado);
      aplicarEstado();
      if (hayCocheGuardado || !ok) ponerFicha(coche); else ponerFichaVacia();
      mostrarFicha(!puedeCalcular());
    });
  } else {
    seccionCoche.hidden = true;
  }

  // Selectores encadenados: cada cambio vacía lo que depende de él; al elegir la versión se rellenan los tres números (y el año si solo hay uno)
  for (const el of [...Object.values(seleccion), acabado, ajusteSel, ...Object.values(numeros)]) el.addEventListener(el.tagName === "SELECT" ? "change" : "input", quitarErrores);
  ajusteSel.addEventListener("change", pintarFactorUsado);
  // (sin versión elegida los números quedan vacíos y el ajuste vuelve a ×1: no se arrastra el dato del coche anterior)
  seleccion.marca.addEventListener("change", () => { poblarCadena({ marca: seleccion.marca.value }); vaciarNumeros(); origenCoche.hidden = true; });
  seleccion.modelo.addEventListener("change", () => { poblarCadena({ marca: seleccion.marca.value, modelo: seleccion.modelo.value }); vaciarNumeros(); origenCoche.hidden = true; });
  // otro año del mismo modelo: si la versión elegida también se vende ese año, se queda (con sus números, su ajuste y su acabado); si no, hay que elegir otra
  seleccion.anio.addEventListener("change", () => {
    poblarCadena({ marca: seleccion.marca.value, modelo: seleccion.modelo.value, anio: seleccion.anio.value, id: seleccion.version.value, acabado: acabado.value });
    if (!grupoElegido()) { vaciarNumeros(); origenCoche.hidden = true; }
  });
  // otra versión = otro coche: se rellenan los números y el ajuste vuelve a ×1
  seleccion.version.addEventListener("change", () => {
    poblarCadena({ marca: seleccion.marca.value, modelo: seleccion.modelo.value, anio: seleccion.anio.value, id: seleccion.version.value });
    const g = grupoElegido();
    ponerAjuste(AJUSTE_DEFECTO);
    if (g) decirOrigen(g, { rellenar: true }); else { vaciarNumeros(); origenCoche.hidden = true; }
  });
  // un número escrito a mano ya no es «de la lista»
  for (const k of Object.keys(numeros)) numeros[k].addEventListener("input", () => { origenCoche.hidden = true; });

  // «Mi coche no está»: no abre ningún modo manual; dice que la calculadora no está disponible para ese coche y ofrece proponerlo
  botonNoEsta.addEventListener("click", () => decirNoEsta(avisoNoEsta.hidden));

  // sin coche elegido, la ficha se abre vacía (para elegir uno)
  cambiarCoche.addEventListener("click", () => { if (sinCoche) ponerFichaVacia(); else ponerFicha(coche); mostrarFicha(true); seleccion.marca.focus(); });
  // «Continuar» (usuario, 28-nov): sigue sin elegir coche, con la ficha por defecto (el C-HR+); se recuerda en este navegador
  continuarCoche.addEventListener("click", () => {
    if (estadoFicha !== "lista") return;
    sinCoche = true;
    coche = cocheDefecto(P);
    escribirAlmacen(CLAVE_SIN_COCHE, true);
    limpiarErrores();
    mostrarFicha(false);
    cambiarCoche.focus();
  });
  cancelarCoche.addEventListener("click", () => { mostrarFicha(false); cambiarCoche.focus(); });
  fichaCoche.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (guardarCoche.disabled || estadoFicha !== "lista") return;
    const g = grupoElegido();
    const datos = {
      marca: seleccion.marca.value, modelo: seleccion.modelo.value, version: g ? versionesDelModelo.find((v) => v.id === g.id).etiqueta : "",
      anio: seleccion.anio.value ? Number(seleccion.anio.value) : null, id: g ? g.id : null, acabado: g ? acabadoVigente(g, acabado.value) : "", ajuste: ajusteElegido(),
    };
    const erroresExtra = seleccion.anio.value ? [] : [{ campo: "anio", texto: "Año: elige el año de matriculación." }];
    const { coche: nuevo, errores: errs } = validarCoche({
      ...datos,
      bateriaKwh: leerNumero(numeros.bateria.value) ?? Number.NaN,
      factor: leerNumero(numeros.factor.value) ?? Number.NaN,
      cargaMaxKw: leerNumero(numeros.carga.value) ?? Number.NaN,
    });
    // Marca → Modelo → Versión → Año, y luego los números (el orden de la pantalla)
    const orden = ["marca", "modelo", "anio", "version", "acabado", "bateria", "carga", "factor", "ajuste"];
    // los tres selectores sin elegir dicen «elige…» (no «obligatoria»)
    const ELIGE = { marca: "Marca: elige la marca.", modelo: "Modelo: elige el modelo.", version: "Versión: elige la versión." };
    const errores = [...errs, ...erroresExtra.filter((e) => !errs.some((x) => x.campo === e.campo))]
      .map((e) => (ELIGE[e.campo] && !seleccion[e.campo].value ? { ...e, texto: ELIGE[e.campo] } : e))
      .sort((a, b) => orden.indexOf(a.campo) - orden.indexOf(b.campo));
    for (const el of todosLosCampos()) el.removeAttribute("aria-invalid");
    const campoDe = (c) => seleccion[c] ?? numeros[c] ?? (c === "ajuste" ? ajusteSel : acabado);
    if (errores.length) {
      for (const e of errores) campoDe(e.campo).setAttribute("aria-invalid", "true");
      erroresCoche.hidden = false;
      erroresCoche.replaceChildren(errores.length === 1 ? h("p", {}, errores[0].texto) : h("ul", {}, errores.map((e) => h("li", {}, e.texto))));
      campoDe(errores[0].campo).focus();
      return;
    }
    // el acabado no cambia ningún cálculo: solo con otro coche (o otros números) un resultado ya calculado deja de valer
    const sinAcabado = (c) => JSON.stringify({ ...c, acabado: undefined });
    const cambio = sinAcabado(nuevo) !== sinAcabado(coche);
    coche = nuevo;
    hayCocheGuardado = true;
    // con un coche guardado se deja de calcular «sin indicar» (y el resultado de antes, hecho con los valores de referencia, ya no vale)
    const veniaSinCoche = sinCoche;
    sinCoche = false;
    escribirAlmacen(CLAVE_SIN_COCHE, false);
    escribirAlmacen(CLAVE_COCHE, guardadoDeCoche(coche));
    // el factor de consumo vivía en el formulario de cada viaje: ya está en la ficha guardada, se quita del formulario guardado
    const viejo = leerAlmacen(CLAVE_FORMULARIO);
    if (viejo?.valores && "factor" in viejo.valores) { delete viejo.valores.factor; escribirAlmacen(CLAVE_FORMULARIO, viejo); }
    // con otro coche, un resultado ya calculado (y su plan de carga) deja de valer
    if (cambio || veniaSinCoche) descartarResultado();
    ponerFicha(coche);
    mostrarFicha(false);
    cambiarCoche.focus();
  });

  // Quita el resultado en pantalla (viaje, plan de carga y mapa): se calculó con otro coche
  function descartarResultado() {
    viajeActual = null;
    ultimaEntrada = null;
    observador?.disconnect();
    soltarMapaResultado();
    reiniciarPlan();
    contenido.replaceChildren();
  }

  // ---- formulario: valores por defecto y guardado
  const campos = ["bateria", "modo", "crucero", "ocupantes", "equipaje", "minimo", "pago", "potencia-min", "salida-fecha", "salida-hora", "vuelta-fecha", "vuelta-hora"];
  // «modo» es un grupo de radios: su valor es el del marcado. «pago» («Cómo pagas») es el selector del panel del plan de carga:
  // vive fuera del formulario y no siempre está en el documento, así que se lee y se pone por su referencia (igual «potencia-min»).
  const fuera = { pago: selectPago, "potencia-min": selectPotencia };
  const val = (id) => (id === "modo" ? formulario.querySelector('input[name="modo"]:checked')?.value ?? "normal" : fuera[id] ? fuera[id].value : $(`#${id}`).value);
  const poner = (id, v) => {
    if (id === "modo") { const r = $(`#modo-${v}`); if (r) r.checked = true; } else if (fuera[id]) fuera[id].value = v; else $(`#${id}`).value = v;
  };

  const minFecha = hoy();
  for (const id of ["salida-fecha", "vuelta-fecha"]) $(`#${id}`).min = minFecha;
  poner("salida-fecha", sumarDias(minFecha, 1));
  poner("salida-hora", "08:00");
  poner("vuelta-fecha", sumarDias(minFecha, 1));
  poner("vuelta-hora", "17:00");

  function actualizarTrayecto() {
    const conVuelta = $("#tr-idavuelta").checked;
    $("#grupo-vuelta").hidden = !conVuelta;
  }

  function guardarFormulario() {
    escribirAlmacen(CLAVE_FORMULARIO, guardadoDeFormulario({
      origen: origen.obtener(), destino: destino.obtener(),
      por: camposPor.map((c) => c.lugar.obtener()),
      idaYVuelta: $("#tr-idavuelta").checked,
      valores: Object.fromEntries(campos.map((id) => [id, val(id)])),
    }));
  }

  function restaurarFormulario() {
    const g = leerGuardado(leerAlmacen(CLAVE_FORMULARIO), { campos, minFecha });
    if (!g) return;
    if (g.origen) origen.restaurar(g.origen);
    if (g.destino) destino.restaurar(g.destino);
    for (const l of g.por) anadirPor(l);
    $("#tr-idavuelta").checked = g.idaYVuelta;
    $("#tr-ida").checked = !g.idaYVuelta;
    // una fecha ya pasada no se restaura (lo filtra leerGuardado): se queda la de mañana
    for (const [id, valor] of Object.entries(g.valores)) poner(id, valor);
    if (val("vuelta-fecha") < val("salida-fecha")) poner("vuelta-fecha", val("salida-fecha"));
  }
  restaurarFormulario();
  actualizarTrayecto();

  // El campo de crucero solo con «Personalizado»; el aviso, cuando el ajuste supera el límite (Rápido, o crucero por encima de 120)
  function actualizarModo() {
    const modo = val("modo");
    $("#campo-crucero").hidden = modo !== "personalizado";
    const crucero = leerNumero(val("crucero"));
    $("#aviso-rapido").hidden = !(modo === "rapido" || (modo === "personalizado" && crucero > CRUCERO_SIN_MARGEN));
  }
  actualizarModo();

  function actualizarPeso() {
    const o = leerNumero(val("ocupantes"));
    const e = leerNumero(val("equipaje"));
    const linea = $("#linea-peso");
    if (!P || o === null || e === null || Number.isNaN(o) || Number.isNaN(e) || o < 0 || e < 0 || !Number.isInteger(o)) {
      linea.textContent = "";
      return;
    }
    const total = P.masa_vacio + P.peso_ocupante * o + e;
    const sobra = total > P.masa_maxima;
    linea.textContent = sobra
      ? `Con ese peso (${numero(total)} kg) se supera la masa máxima autorizada del coche (${numero(P.masa_maxima)} kg).`
      : lineaPeso(total, P.peso_ocupante);
    linea.classList.toggle("error", sobra);
  }
  actualizarPeso();

  formulario.addEventListener("input", () => { programarGuardado(); actualizarModo(); });
  formulario.addEventListener("change", () => { actualizarModo(); guardarFormulario(); });
  for (const id of ["ocupantes", "equipaje"]) $(`#${id}`).addEventListener("input", actualizarPeso);
  // Cambiar la forma de pago se guarda con el formulario y recalcula el plan desde cero (las paradas cambiadas a mano no valen con otro pago)
  selectPago.addEventListener("change", () => { guardarFormulario(); if (!panelPlan.hidden && viajeActual) calcularPlan(); });
  // La potencia mínima, igual: otro conjunto de cargadores, plan desde cero
  selectPotencia.addEventListener("change", () => { guardarFormulario(); if (!panelPlan.hidden && viajeActual) calcularPlan(); });
  for (const r of formulario.querySelectorAll('input[name="trayecto"]')) r.addEventListener("change", () => { actualizarTrayecto(); guardarFormulario(); });

  // ---- errores del formulario y estados
  function mostrarErrores(lista, foco) {
    cajaErrores.hidden = false;
    cajaErrores.replaceChildren(lista.length === 1 ? h("p", {}, lista[0]) : h("ul", {}, lista.map((t) => h("li", {}, t))));
    if (foco) foco.focus(); else cajaErrores.focus();
  }
  function ocultarErrores() {
    cajaErrores.hidden = true;
    cajaErrores.replaceChildren();
    for (const el of formulario.querySelectorAll('[aria-invalid="true"]')) el.removeAttribute("aria-invalid");
  }

  function marcar(id) { $(`#${id}`).setAttribute("aria-invalid", "true"); }

  function leerEntrada() {
    const errores = [];
    let primero = null;
    const falla = (texto, el) => { errores.push(texto); if (!primero && el) primero = el; };

    const o = origen.obtener();
    const d = destino.obtener();
    if (!o) { falla("Elige el origen de la lista de sugerencias o márcalo en el mapa.", origen.input); origen.input.setAttribute("aria-invalid", "true"); }
    if (!d) { falla("Elige el destino de la lista de sugerencias o márcalo en el mapa.", destino.input); destino.input.setAttribute("aria-invalid", "true"); }

    const { por, errores: porVacios } = puntosPorDelFormulario(camposPor.map((c) => c.lugar.obtener()));
    for (const i of porVacios) {
      falla(`Elige el punto intermedio ${i + 1} de la lista de sugerencias o márcalo en el mapa, o quítalo con «× Quitar».`, camposPor[i].lugar.input);
      camposPor[i].lugar.input.setAttribute("aria-invalid", "true");
    }

    const idaYVuelta = $("#tr-idavuelta").checked;
    const fechaHora = (idF, idH, nombre) => {
      if (!val(idF) || !val(idH)) { marcar(val(idF) ? idH : idF); falla(`Pon la fecha y la hora de ${nombre}.`, $(`#${val(idF) ? idH : idF}`)); return null; }
      return instanteMadrid(`${val(idF)}T${val(idH)}`);
    };
    const salidaMs = fechaHora("salida-fecha", "salida-hora", "salida");
    const vueltaMs = idaYVuelta ? fechaHora("vuelta-fecha", "vuelta-hora", "la vuelta") : null;

    const numero = (id, nombre, { vacio } = {}) => {
      const x = leerNumero(val(id));
      if (x === null && vacio !== undefined) return vacio;
      if (x === null || Number.isNaN(x)) { marcar(id); falla(`${nombre}: pon un número.`, $(`#${id}`)); return null; }
      return x;
    };
    const entrada = {
      origen: o, destino: d, por, idaYVuelta, salidaMs, vueltaMs,
      soc0: numero("bateria", "Batería al salir"),
      modo: val("modo"),
      crucero: val("modo") === "personalizado" ? numero("crucero", "Velocidad de crucero") : null,
      ocupantes: numero("ocupantes", "Ocupantes", { vacio: 0 }),
      equipajeKg: numero("equipaje", "Equipaje", { vacio: 0 }),
      minimo: numero("minimo", "Llegar con al menos", { vacio: 0 }),
      // el factor de consumo y el nombre salen de «Mi coche» (la batería disponible y la carga máxima, de P y de los datos del plan); `coche` es «Marca Modelo Versión»
      factorConsumo: coche ? factorUsado(coche) : 1,
      coche: sinCoche ? null : coche?.nombre ?? null,
    };
    return { entrada, errores, primero };
  }

  // ---- progreso
  function iniciarProgreso() {
    progreso.hidden = false;
    progreso.replaceChildren(h("p", {}, "Calculando…"), h("ol", {}));
  }
  function alProgreso({ texto }) {
    const ol = $("ol", progreso);
    if (!ol) return;
    const previo = ol.lastElementChild;
    if (previo) { previo.classList.remove("activo"); previo.classList.add("hecho"); }
    ol.append(h("li", { class: "activo" }, texto));
  }
  function terminarProgreso() {
    progreso.hidden = true;
    progreso.replaceChildren();
  }
  function ocupado(si) {
    btnCalcular.disabled = si;
    cambiarCoche.disabled = si;   // no se cambia de coche con un cálculo en marcha
    guardarCoche.disabled = si;
    btnCalcular.textContent = si ? "Calculando…" : "Calcular";
    seccionResultado.setAttribute("aria-busy", String(si));
  }

  // ---- gráfico
  function dibujarGrafico() {
    const caja = $("#grafico-caja");
    if (!caja || !viajeActual) return;
    const ancho = Math.floor(caja.clientWidth) || 360;
    if (caja.dataset.ancho === String(ancho)) return;
    caja.dataset.ancho = String(ancho);
    caja.innerHTML = graficoSvg(viajeActual.trayectos, { ancho, minimo: viajeActual.entrada.minimo });
  }

  function soltarMapaResultado() {
    try { mapaResultado?.destruir(); } catch { /* ya no está */ }
    mapaResultado = null;
    mapaIdaActual = null;
  }

  // Ruta de la ida con sus puntos: A (origen), 1 y 2 (pasando por) y B (destino). Sin puntos intermedios solo se dibuja
  // (`siempre`) al abrir el plan de carga, para marcar las paradas.
  function mapaDeLaIda(ida, { siempre = false } = {}) {
    if (!siempre && !ida?.por?.length) return null;
    const marcas = [
      { lat: ida.de.lat, lon: ida.de.lon, texto: "A", titulo: ida.de.nombre },
      ...(ida.por ?? []).map((p, i) => ({ lat: p.lat, lon: p.lon, texto: String(i + 1), titulo: p.nombre })),
      { lat: ida.a.lat, lon: ida.a.lon, texto: "B", titulo: ida.a.nombre },
    ];
    const caja = h("div", { id: "mapa-ruta-caja", class: "mapa-caja", role: "group", "aria-label": "Mapa de la ruta de ida" });
    const leyenda = h("p", { class: "ayuda" }, marcas.map((m) => `${m.texto} ${m.titulo}`).join(" · "));
    return {
      marcas, caja, leyenda,
      elemento: h("figure", { class: "mapa-ruta" }, h("figcaption", {}, h("h3", {}, "Ruta de la ida"), leyenda), caja),
    };
  }

  function pintarResultado(viaje) {
    viajeActual = viaje;
    observador?.disconnect();
    soltarMapaResultado();
    reiniciarPlan();
    const minimo = viaje.entrada.minimo;
    const mapaIda = mapaDeLaIda(viaje.trayectos[0]);
    mapaIdaActual = mapaIda;
    // replaceChildren convierte null y undefined en texto («null»): lo que no hay (avisos, mapa) se quita antes
    const cocheTexto = textoCoche(viaje.entrada);
    contenido.replaceChildren(...[
      cocheTexto ? h("p", { class: "ayuda nota-coche" }, cocheTexto) : null,
      h("div", { class: "tarjetas" }, viaje.trayectos.map((t) => tarjeta(t, minimo))),
      // «Planificar la carga» solo si algún trayecto tiene la carga recomendada o necesaria
      viaje.trayectos.some((t) => t.evaluacion.veredicto !== "sin_carga") ? zonaPlan : null,
      listaAvisos(viaje),
      mapaIda?.elemento,
      h("figure", { class: "grafico" },
        h("figcaption", {}, h("h3", {}, "Batería a lo largo del viaje"), leyenda()),
        h("div", { id: "grafico-caja", class: "grafico-svg" })),
      tablaHtml(viaje),
    ].filter(Boolean));
    if (mapaIda) {
      try {
        mapaResultado = crearMapa(mapaIda.caja);
        mostrarRuta(mapaResultado, viaje.trayectos[0].puntos, { marcadores: mapaIda.marcas });
        requestAnimationFrame(() => mapaResultado?.mapa.invalidateSize());
      } catch (e) {
        console.error(e);   // sin mapa la página sigue funcionando: la ruta y las cifras no dependen de él
        mapaIda.caja.replaceChildren(h("p", { class: "ayuda" }, "No se ha podido dibujar el mapa."));
      }
    }
    dibujarGrafico();
    const caja = $("#grafico-caja");
    if (typeof ResizeObserver !== "undefined") {
      observador = new ResizeObserver(() => dibujarGrafico());
      observador.observe(caja);
    }
  }

  function pintarError(e) {
    viajeActual = null;
    soltarMapaResultado();
    const botones = [h("button", { type: "button", class: "boton", onclick: () => ejecutar(ultimaEntrada) }, "Reintentar")];
    const soloMeteo = e.servicio === "meteo";
    if (soloMeteo) {
      botones.push(h("button", { type: "button", class: "boton", onclick: () => ejecutar({ ...ultimaEntrada, meteoManual: TIEMPO_MANUAL }) },
        "Calcular con 10 °C sin viento"));
    }
    const nombres = { valhalla: "el servicio de rutas", altitud: "el servicio de altitud", meteo: "el servicio del tiempo" };
    contenido.replaceChildren(h("section", { class: "error-servicio", role: "alert" },
      h("h3", {}, `No se ha podido calcular: falla ${nombres[e.servicio] ?? "un servicio"}`),
      h("p", {}, e.mensaje ?? "Algo ha fallado. Inténtalo de nuevo."),
      soloMeteo ? h("p", { class: "ayuda" }, "Con «10 °C sin viento» el cálculo sale sin previsión: sirve de orientación, no de previsión del día.") : null,
      h("div", { class: "botones" }, botones)));
  }

  async function ejecutar(entrada) {
    ultimaEntrada = entrada;
    ocultarErrores();
    ocupado(true);
    soltarMapaResultado();
    contenido.replaceChildren();
    iniciarProgreso();
    try {
      const viaje = await calcularViaje(entrada, { P: aplicarCoche(P, coche), alProgreso });
      terminarProgreso();
      pintarResultado(viaje);
      seccionResultado.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (e) {
      terminarProgreso();
      if (e?.servicio === "entrada") mostrarErrores([e.mensaje]);
      else pintarError(e ?? {});
    } finally {
      ocupado(false);
    }
  }

  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!P || btnCalcular.disabled) return;
    ocultarErrores();
    const { entrada, errores, primero } = leerEntrada();
    if (errores.length) { mostrarErrores(errores, null); primero?.focus?.(); return; }
    guardarFormulario();
    ejecutar(entrada);
  });

  // ---- favoritos
  const dialogo = $("#dlg-favoritos");
  const listaFav = $("#lista-favoritos");
  const estadoFav = $("#estado-favoritos");
  let borrando = null;
  function decirFav(texto, error = false) { estadoFav.textContent = texto; estadoFav.classList.toggle("error", error); }

  // Usar un favorito: «Usar como origen», «Usar como destino» y «Pasando por» (el primer punto intermedio libre; si no hay hueco, desactivado)
  let abierto = null;   // id del favorito con sus botones de uso desplegados
  function usarFavorito(f, como) {
    const l = lugarDeFavorito(f);
    let selector;
    if (como === "origen") selector = origen;
    else if (como === "destino") selector = destino;
    else {
      const i = indiceHuecoPor(camposPor.map((c) => c.lugar.obtener()));
      if (i < 0) return;
      selector = (camposPor[i] ?? anadirPor()).lugar;
    }
    selector.fijar(l);
    abierto = null;
    dialogo.close();
    guardarFormulario();
    selector.raiz.scrollIntoView({ block: "nearest" });
  }

  function pintarFavoritos() {
    const todos = favoritos.listar();
    $("#sin-favoritos").hidden = todos.length > 0;
    const hayHueco = indiceHuecoPor(camposPor.map((c) => c.lugar.obtener())) >= 0;
    listaFav.replaceChildren(...todos.map((f) => {
      const li = h("li", {});
      const desplegado = abierto === f.id;
      const texto = h("button", {
        type: "button", class: "fav-texto", "aria-expanded": String(desplegado), "aria-controls": `fav-usos-${f.id}`,
        onclick: () => { abierto = desplegado ? null : f.id; pintarFavoritos(); },
      }, h("span", { class: "fav-nombre" }, `★ ${f.nombre}`), f.detalle ? h("span", { class: "fav-detalle" }, f.detalle) : null);
      const botones = h("div", { class: "fav-botones" },
        h("button", { type: "button", class: "enlace-boton", onclick: () => renombrar(li, f) }, "Renombrar"),
        h("button", { type: "button", class: "enlace-boton peligro", onclick: (ev) => borrar(ev.currentTarget, f) }, borrando === f.id ? "Confirmar borrado" : "Borrar"));
      li.append(texto, botones);
      if (desplegado) {
        li.append(h("div", { class: "fav-usos", id: `fav-usos-${f.id}` },
          h("button", { type: "button", class: "boton", onclick: () => usarFavorito(f, "origen") }, "Usar como origen"),
          h("button", { type: "button", class: "boton", onclick: () => usarFavorito(f, "destino") }, "Usar como destino"),
          h("button", { type: "button", class: "boton", disabled: !hayHueco, onclick: () => usarFavorito(f, "por") }, "Pasando por"),
          hayHueco ? null : h("p", { class: "ayuda" }, `Ya hay ${MAX_POR} puntos «Pasando por»: quita uno para usar este.`)));
      }
      return li;
    }));
  }
  function renombrar(li, f) {
    const campo = h("input", { type: "text", value: f.nombre, maxlength: "80", "aria-label": `Nuevo nombre de ${f.nombre}` });
    const guardar = () => {
      try {
        favoritos.renombrar(f.id, campo.value);
        decirFav("Nombre cambiado.");
        pintarFavoritos();
      } catch (e) { decirFav(e.mensaje ?? "No se ha podido cambiar el nombre.", true); }
    };
    campo.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); guardar(); } if (ev.key === "Escape") pintarFavoritos(); });
    li.replaceChildren(h("div", { class: "renombrar" }, campo,
      h("button", { type: "button", class: "boton", onclick: guardar }, "Guardar"),
      h("button", { type: "button", class: "boton", onclick: pintarFavoritos }, "Cancelar")));
    campo.focus();
    campo.select();
  }
  function borrar(boton, f) {
    if (borrando !== f.id) {
      borrando = f.id;
      pintarFavoritos();
      decirFav(`Pulsa «Confirmar borrado» para borrar «${f.nombre}».`);
      setTimeout(() => { if (borrando === f.id) { borrando = null; pintarFavoritos(); decirFav(""); } }, 5000);
      return;
    }
    borrando = null;
    favoritos.borrar(f.id);
    decirFav(`«${f.nombre}» borrado.`);
    pintarFavoritos();
  }

  $("#abrir-favoritos").addEventListener("click", () => { decirFav(""); borrando = null; abierto = null; pintarFavoritos(); dialogo.showModal(); });
  $("#cerrar-favoritos").addEventListener("click", () => dialogo.close());
  dialogo.addEventListener("click", (ev) => { if (ev.target === dialogo) dialogo.close(); });
  document.addEventListener("favoritos-cambiados", pintarFavoritos);

  $("#exportar-favoritos").addEventListener("click", () => {
    const enlace = h("a", {
      href: URL.createObjectURL(new Blob([favoritos.exportar()], { type: "application/json" })),
      download: "favoritos-calculadora-consumo.json",
    });
    document.body.append(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(() => URL.revokeObjectURL(enlace.href), 10_000);
    decirFav("Fichero descargado.");
  });
  $("#importar-favoritos").addEventListener("click", () => $("#fichero-favoritos").click());
  $("#fichero-favoritos").addEventListener("change", async (ev) => {
    const fichero = ev.target.files?.[0];
    ev.target.value = "";
    if (!fichero) return;
    try {
      const n = favoritos.importar(await fichero.text());
      decirFav(n ? `${n} favorito${n === 1 ? "" : "s"} añadido${n === 1 ? "" : "s"}.` : "No había favoritos nuevos en el fichero.");
      pintarFavoritos();
    } catch (e) {
      decirFav(e.mensaje ?? "No se ha podido leer el fichero.", true);
    }
  });
}

if (typeof document !== "undefined") {
  iniciar().catch((e) => {
    console.error(e);
    const caja = document.getElementById("errores");
    if (caja) { caja.hidden = false; caja.textContent = "La página no ha podido arrancar. Recárgala; si sigue igual, prueba otro navegador."; }
  });
}
