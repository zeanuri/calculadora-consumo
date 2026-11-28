// Gráfico de la batería a lo largo del viaje (SVG como texto, sin DOM): batería central (línea continua) y
// «con más frío y viento» (discontinua) sobre el perfil de altitud, ida y vuelta seguidas con una marca en el destino,
// la línea del 0 % con la zona «sin batería» sombreada, la línea del margen en ruta (10 %, a todo lo ancho) y, si lo hay,
// el mínimo del usuario, que solo vale al llegar: un segmento corto al final del eje.
// El ancho es el del contenedor (1 unidad = 1 píxel): así el texto mide lo mismo en un móvil que en un monitor.
import { MARGEN_RUTA } from "./contrato.js";
import { descripcionGrafico, numero, NB } from "./vista.js";

const COLOR = {
  central: "#1D4ED8", adverso: "#C2410C", altitud: "#E4E4DE", rejilla: "#ECECE7", cero: "#9B1C1C",
  texto: "#4B5563", textoFuerte: "#374151", marca: "#6B7280", minimo: "#1B1F24", margen: "#B45309",
};
const FUENTE = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const ANCHO_LETRA = 6.4; // píxeles de una letra a 12 px, para recortar nombres largos

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const f1 = (x) => (Math.round(x * 10) / 10).toString();

function recortar(texto, px) {
  const max = Math.max(4, Math.floor(px / ANCHO_LETRA));
  const t = String(texto);
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

// Quita puntos para que el SVG no pese: como mucho `max` por serie, conservando siempre el primero y el último
function submuestra(puntos, max = 340) {
  if (puntos.length <= max) return puntos;
  const paso = (puntos.length - 1) / (max - 1);
  const out = [];
  for (let i = 0; i < max; i++) out.push(puntos[Math.round(i * paso)]);
  return out;
}

export function graficoSvg(trayectos, { ancho = 720, minimo = 0 } = {}) {
  const W = Math.max(280, Math.round(ancho));
  const ml = 46, mr = 12, mt = 26, mb = 46;
  const H = W < 520 ? 250 : 280;
  const pw = W - ml - mr;
  const ph = H - mt - mb;

  // Posición de cada trayecto a lo largo del eje x (la vuelta sigue a la ida)
  let acumulado = 0;
  const partes = trayectos.map((t) => {
    const off = acumulado;
    acumulado += t.km;
    return { t, off };
  });
  const totalKm = acumulado;
  const x = (km) => ml + (km / totalKm) * pw;

  // Series de batería y de altitud
  const serie = (clave) => partes.flatMap(({ t, off }) => {
    const r = t.evaluacion[clave];
    return r.kmNodo.map((k, i) => [off + k, r.socNodo[i]]);
  });
  const central = serie("central");
  const adverso = serie("adverso");
  const alturas = partes.flatMap(({ t, off }) => (t.tramos ?? []).map((tr) => [off + tr.km0 + tr.L / 2000, tr.alt]));

  let socMin = 0;
  for (const [, s] of [...central, ...adverso]) socMin = Math.min(socMin, s);
  const yMin = socMin >= 0 ? -14 : Math.max(-100, Math.floor((socMin - 4) / 10) * 10);
  const y = (s) => mt + ((100 - s) / (100 - yMin)) * ph;

  const camino = (pts) => submuestra(pts).map(([k, s], i) => `${i ? "L" : "M"}${f1(x(k))},${f1(y(s))}`).join(" ");

  // Altitud: ocupa la parte baja del gráfico (hasta el 42 % de su altura)
  let altitud = "";
  let etiquetaAltitud = "";
  if (alturas.length) {
    const zs = alturas.map(([, z]) => z);
    const zMin = Math.min(...zs);
    const zMax = Math.max(...zs);
    const base = mt + ph;
    const banda = ph * 0.42;
    const yz = (z) => base - 3 - ((z - zMin) / Math.max(1, zMax - zMin)) * banda;
    const pts = submuestra(alturas);
    const linea = pts.map(([k, z]) => `${f1(x(k))},${f1(yz(z))}`);
    altitud = `<path data-serie="altitud" d="M${f1(x(pts[0][0]))},${f1(base)} L${linea.join(" L")} L${f1(x(pts[pts.length - 1][0]))},${f1(base)} Z" fill="${COLOR.altitud}"/>`;
    const [kMax] = alturas.reduce((m, p) => (p[1] > m[1] ? p : m));
    const xt = Math.min(Math.max(x(kMax), ml + 24), W - mr - 24);
    etiquetaAltitud = `<text x="${f1(xt)}" y="${f1(yz(zMax) - 5)}" text-anchor="middle" font-size="11" fill="${COLOR.texto}" stroke="#fff" stroke-width="3" paint-order="stroke">${esc(numero(zMax))}${NB}m</text>`;
  }

  const zona = y(0) < mt + ph
    ? `<rect x="${ml}" y="${f1(y(0))}" width="${pw}" height="${f1(mt + ph - y(0))}" fill="#B91C1C" fill-opacity="0.10"/>`
      + `<text x="${ml + 6}" y="${f1(y(0) + 14)}" font-size="11" font-weight="600" fill="${COLOR.cero}">sin batería</text>`
    : "";

  const rejilla = [100, 50].map((s) => `<line x1="${ml}" y1="${f1(y(s))}" x2="${ml + pw}" y2="${f1(y(s))}" stroke="${COLOR.rejilla}" stroke-width="1"/>`).join("");
  const ejeY = [[100, COLOR.texto, 400], [50, COLOR.texto, 400], [0, COLOR.cero, 600]]
    .map(([s, c, w]) => `<text x="${ml - 6}" y="${f1(y(s) + 4)}" text-anchor="end" font-size="11" font-weight="${w}" fill="${c}">${s}${NB}%</text>`).join("");
  const cero = `<line data-linea="cero" x1="${ml}" y1="${f1(y(0))}" x2="${ml + pw}" y2="${f1(y(0))}" stroke="${COLOR.cero}" stroke-width="1.5"/>`;

  // Margen en ruta: discontinua, a todo lo ancho (la etiqueta a la izquierda, para no chocar con la del mínimo, a la derecha)
  const lineaMargen = `<line data-linea="margen" x1="${ml}" y1="${f1(y(MARGEN_RUTA))}" x2="${ml + pw}" y2="${f1(y(MARGEN_RUTA))}" stroke="${COLOR.margen}" stroke-width="1.25" stroke-dasharray="5 3"/>`
    + `<text x="${ml + 4}" y="${f1(y(MARGEN_RUTA) - 5)}" font-size="11" font-weight="600" fill="${COLOR.margen}" stroke="#fff" stroke-width="3" paint-order="stroke">margen ${numero(MARGEN_RUTA)}${NB}%</text>`;

  // Mínimo del usuario: solo cuenta al llegar, así que es un segmento corto en el último ~8 % del ancho de la gráfica
  const xMinimo = ml + pw * 0.92;
  const lineaMinimo = minimo > 0
    ? `<line data-linea="minimo" x1="${f1(xMinimo)}" y1="${f1(y(minimo))}" x2="${ml + pw}" y2="${f1(y(minimo))}" stroke="${COLOR.minimo}" stroke-width="2" stroke-dasharray="2 3"/>`
      + `<text x="${ml + pw - 4}" y="${f1(y(minimo) - 5)}" text-anchor="end" font-size="11" font-weight="600" fill="${COLOR.minimo}" stroke="#fff" stroke-width="3" paint-order="stroke">mínimo al llegar ${numero(minimo)}${NB}%</text>`
    : "";

  // Marca del destino (solo con vuelta) y rótulos del eje x
  const conVuelta = trayectos.length > 1;
  const yEje = mt + ph;
  const mitad = pw / 2 - 18;
  let marca = "";
  let rotulos = "";
  const km0 = `<text x="${ml}" y="${yEje + 15}" font-size="11" fill="${COLOR.texto}">km 0</text>`;
  const origen = trayectos[0].de.nombre;
  if (conVuelta) {
    const xd = x(partes[1].off);
    marca = `<line data-marca="destino" x1="${f1(xd)}" y1="${mt - 6}" x2="${f1(xd)}" y2="${yEje}" stroke="${COLOR.marca}" stroke-width="1" stroke-dasharray="3 3"/>`
      + `<text x="${f1(xd)}" y="${mt - 10}" text-anchor="middle" font-size="12" font-weight="600" fill="${COLOR.textoFuerte}">${esc(recortar(trayectos[0].a.nombre, pw * 0.5))}</text>`;
    rotulos = km0
      + `<text x="${f1(xd)}" y="${yEje + 15}" text-anchor="middle" font-size="11" fill="${COLOR.texto}">km ${numero(partes[1].off)}</text>`
      + `<text x="${ml + pw}" y="${yEje + 15}" text-anchor="end" font-size="11" fill="${COLOR.texto}">km ${numero(totalKm)}</text>`
      + `<text x="${ml}" y="${yEje + 31}" font-size="12" fill="${COLOR.textoFuerte}">${esc(recortar(origen, mitad))}</text>`
      + `<text x="${ml + pw}" y="${yEje + 31}" text-anchor="end" font-size="12" fill="${COLOR.textoFuerte}">${esc(recortar(trayectos[1].a.nombre, mitad))}</text>`;
  } else {
    rotulos = km0
      + `<text x="${ml + pw}" y="${yEje + 15}" text-anchor="end" font-size="11" fill="${COLOR.texto}">km ${numero(totalKm)}</text>`
      + `<text x="${ml}" y="${yEje + 31}" font-size="12" fill="${COLOR.textoFuerte}">${esc(recortar(origen, mitad))}</text>`
      + `<text x="${ml + pw}" y="${yEje + 31}" text-anchor="end" font-size="12" fill="${COLOR.textoFuerte}">${esc(recortar(trayectos[0].a.nombre, mitad))}</text>`;
  }

  const etiqueta = esc(descripcionGrafico(trayectos, { minimo }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${etiqueta}" `
    + `style="width:100%;height:auto;display:block" font-family="${FUENTE}">`
    + `<defs><clipPath id="g-recorte"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs>`
    + altitud + zona + rejilla + cero + lineaMargen + lineaMinimo + marca
    + `<g clip-path="url(#g-recorte)">`
    + `<path data-serie="adverso" d="${camino(adverso)}" fill="none" stroke="${COLOR.adverso}" stroke-width="2.5" stroke-dasharray="6 4"/>`
    + `<path data-serie="central" d="${camino(central)}" fill="none" stroke="${COLOR.central}" stroke-width="3"/>`
    + `</g>`
    + ejeY + etiquetaAltitud + rotulos
    + `</svg>`;
}
