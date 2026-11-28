// Pruebas del censo oficial de puntos de recarga (parte 2): tools/censo.mjs (lectura del DATEX II, estaciones, exclusión, informe),
// js/censo.js (operadores y precios aproximados), su uso en el plan (lista revisada primero, «sin revisar», «≈») y los datos generados.
//   node --test tests/censo.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { parametros, tramosSinteticos, meteoFija, masa } from "../js/motor.js";
import { evaluarTrayecto } from "../js/veredicto.js";
import { PAGOS, PAGO_DEFECTO, MIN_POR_PARADA, MARGEN_EMPATE_MIN, TOPE_CARGA } from "../js/contrato.js";
import { leerGuardado } from "../js/formulario.js";
import { leerArgumentos, pagoDeArgumentos } from "../cli/calcular.mjs";
import { planificar, alternativas, distanciaKm, precioDe } from "../js/carga.js";
import { planificarViaje, cargarDatosCarga } from "../js/calculo.js";
import { indexarOperadores, casarOperador, preciosDeOperador, cargadoresDeCenso, normalizar, PREFIJO_ID_CENSO } from "../js/censo.js";
import { leerDatex, agruparEstaciones, procesarCenso, nombreCorto, comprobarDescarga, URL_DGT } from "../tools/censo.mjs";
import { textoParada, textoTotales, textoAlternativa, textosPlan, usaCenso, NB, NOTA_CENSO, NOTA_PLAN, NOTA_DIRECTO, AVISO_SIN_CENSO, MENSAJE_SIN_CARGADORES,
  PAGOS_TEXTO, nombrePago, correoCargador, correoPropuesta, CORREO_DESARROLLO, TEXTO_INFORMAR, TEXTO_PROPONER, FRASE_PRIVACIDAD_AVISOS } from "../js/vista.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));
const P = parametros(leer("datos/vehiculo.json"));
const CURVA = leer("datos/curva_carga.json");
const REVISADOS = leer("datos/cargadores.json");
const OPERADORES = leer("datos/operadores.json");
const INDICE = indexarOperadores(OPERADORES);
const sn = (s) => s.replaceAll(NB, " ");
const cerca = (a, b, tol = 1e-6, msg = "") => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} ≠ ${b} (±${tol})`);

// ------------------------------------------------------------------------------------------------ DATEX II sintético

/** Una instalación en el formato del NAP de la DGT: conectores = [{ punto, tipo, modo, w }]. */
function sitio({ id, nombre, lat, lon, op = "ES*ZUN", nomOp = "(ZUNDER) Grupo Easychargar SA", mun = "Burgos", dir = "Calle Mayor 1", fecha = "2026-10-01", conectores }) {
  const puntos = new Map();
  for (const c of conectores) (puntos.get(c.punto) ?? puntos.set(c.punto, []).get(c.punto)).push(c);
  return `
        <egi:energyInfrastructureSite id="${id}" version="">
            <fac:name><com:values><com:value lang="es">${nombre}</com:value></com:values></fac:name>
            <fac:lastUpdated>${fecha}T11:39:04.000+01:00</fac:lastUpdated>
            <fac:locationReference xsi:type="loc:PointLocation">
                <loc:_locationReferenceExtension><loc:facilityLocation><locx:address>
                    <locx:postcode>9007</locx:postcode>
                    <locx:addressLine order="1"><locx:type>generalTextLine</locx:type><locx:text><com:values><com:value lang="es">Dirección: ${dir}</com:value></com:values></locx:text></locx:addressLine>
                    <locx:addressLine order="2"><locx:type>generalTextLine</locx:type><locx:text><com:values><com:value lang="es">Municipio: ${mun}</com:value></com:values></locx:text></locx:addressLine>
                </locx:address></loc:facilityLocation></loc:_locationReferenceExtension>
                <loc:coordinatesForDisplay><loc:latitude>${lat}</loc:latitude><loc:longitude>${lon}</loc:longitude></loc:coordinatesForDisplay>
            </fac:locationReference>
            ${op ? `<fac:operator xsi:type="fac:OrganisationSpecification" id="${op}" version="">` : "<fac:operator xsi:type=\"fac:OrganisationSpecification\" version=\"\">"}
                <fac:name><com:values><com:value lang="es">${nomOp}</com:value></com:values></fac:name>
            </fac:operator>
            <egi:energyInfrastructureStation id="${id}_1" version="">${[...puntos].map(([p, cs]) => `
                <egi:refillPoint xsi:type="egi:ElectricChargingPoint" id="COD${p}" version="">
                    <fac:name><com:values><com:value lang="es">${p}</com:value></com:values></fac:name>${cs.map((c) => `
                    <egi:connector><egi:connectorType>${c.tipo}</egi:connectorType><egi:chargingMode>${c.modo}</egi:chargingMode><egi:connectorFormat>cableMode3</egi:connectorFormat><egi:maxPowerAtSocket>${c.w}.0</egi:maxPowerAtSocket></egi:connector>`).join("")}
                </egi:refillPoint>`).join("")}
            </egi:energyInfrastructureStation>
        </egi:energyInfrastructureSite>`;
}
const ccs = (punto, kw) => ({ punto, tipo: "iec62196T2COMBO", modo: "mode4DC", w: kw * 1000 });

function datex(sitios, publicado = "2026-11-28T10:16:26.823+01:00") {
  return `<?xml version="1.0" encoding="UTF-8"?><d2:payload xmlns:d2="http://datex2.eu/schema/3/d2Payload">
    <com:publicationTime>${publicado}</com:publicationTime>
    <egi:energyInfrastructureTable id="ELECTROLINERAS" version="20261128">${sitios.join("")}
    </egi:energyInfrastructureTable></d2:payload>`;
}

// Una lista revisada mínima: un Zunder en (42.0, -3.5)
const REV = [{ id: "rev-zunder", nombre: "Revisado", operador: "Zunder", lat: 42.0, lon: -3.5, potenciaKw: 150, tomasCc: 4, precios: { toyota_go: 0.77, toyota_active: 0.73, toyota_activeplus: 0.69, zunder_app: 0.55, tesla_app: null } }];
const dLat = (m) => m / 111195; // grados de latitud por metro

const SITIOS = [
  // 22 kW CCS (y uno de alterna): fuera por potencia
  sitio({ id: "S22", nombre: "Lento", lat: 41.5, lon: -3.0, conectores: [ccs("P22", 22), { punto: "P22b", tipo: "iec62196T2", modo: "mode3AC", w: 22000 }] }),
  // 50 kW CCS: entra
  sitio({ id: "S50", nombre: "Hotel Sol &amp; Luna", lat: 41.6, lon: -3.1, op: "ES*REP", nomOp: "REPSOL SOLUCIONES ENERGÉTICAS SA", conectores: [ccs("A", 50), ccs("B", 50), ccs("B", 120)] }),
  // a 60 m del anterior y del mismo operador: se une con él
  sitio({ id: "S50b", nombre: "Hotel Sol segundo", lat: 41.6 + dLat(60), lon: -3.1, op: "ES*REP", nomOp: "REPSOL SOLUCIONES ENERGÉTICAS SA", fecha: "2026-11-01", conectores: [ccs("C", 180)] }),
  // a 100 m de un sitio revisado: se excluye (ahí manda la lista revisada)
  sitio({ id: "SREV", nombre: "Junto al revisado", lat: 42.0 + dLat(100), lon: -3.5, conectores: [ccs("D", 150)] }),
  // continua «Tipo 2» de 100 kW, sin CCS: no cuenta
  sitio({ id: "SDC2", nombre: "Tesla antiguo", lat: 40.9, lon: -3.3, op: "ES*TSL", nomOp: "Tesla Spain SLU", conectores: [{ punto: "E", tipo: "iec62196T2", modo: "mode4DC", w: 100000 }] }),
  // coordenadas fuera de España: se descarta y se cuenta
  sitio({ id: "SFUERA", nombre: "Roto", lat: 0, lon: 0, conectores: [ccs("F", 150)] }),
  // operador sin casar, y 350 kW
  sitio({ id: "SOTRO", nombre: "ES*XXX0001", lat: 40.5, lon: -3.7, op: "ES*QQQ", nomOp: "Una Empresa Rara SL", mun: "Rozas de Madrid, Las", dir: "Avenida de la Paz 5, 28230 Las Rozas", conectores: [ccs("G", 350)] }),
  // sin código de operador: casa por nombre («Charging Together» = bp pulse, inferido)
  sitio({ id: "SNOM", nombre: "Estación sin código", lat: 42.5, lon: -2.9, op: "", nomOp: "CHARGING TOGETHER SL", conectores: [ccs("H", 100), ccs("H2", 100)] }),
];
const XML = datex(SITIOS);
const MIN = { minInstalaciones: 0, minEstaciones: 0 };
const AHORA = Date.parse("2026-11-28T12:00:00Z");

test("leerDatex: instalaciones, conectores, coordenadas, operador y entidades XML", () => {
  const d = leerDatex(XML);
  assert.equal(d.instalaciones.length, SITIOS.length);
  assert.equal(d.publicado, "2026-11-28T10:16:26.823+01:00");
  assert.equal(d.version, "20261128");
  const s = d.instalaciones.find((i) => i.id === "S50");
  assert.equal(s.nombre, "Hotel Sol & Luna");
  assert.deepEqual([s.lat, s.lon, s.codOp, s.nomOp, s.municipio, s.direccion, s.actualizado], [41.6, -3.1, "ES*REP", "REPSOL SOLUCIONES ENERGÉTICAS SA", "Burgos", "Calle Mayor 1", "2026-10-01"]);
  assert.deepEqual(s.conectores.map((c) => [c.punto, c.ccs, c.dc, c.kw]), [["A", true, true, 50], ["B", true, true, 50], ["B", true, true, 120]]);
  const a = d.instalaciones.find((i) => i.id === "S22").conectores;
  assert.deepEqual(a.map((c) => [c.ccs, c.dc, c.kw]), [[true, true, 22], [false, false, 22]]);
  assert.equal(d.instalaciones.find((i) => i.id === "SNOM").codOp, "", "sin código de operador");
});

test("agruparEstaciones: solo CCS de continua ≥ 50 kW, mismo operador a ≤ 100 m se une, tomas = puntos distintos, potencia = la máxima", () => {
  const { estaciones, descartadas } = agruparEstaciones(leerDatex(XML).instalaciones);
  const ids = estaciones.map((e) => e.codigo).sort();
  assert.deepEqual(ids, ["S50", "SNOM", "SOTRO", "SREV"], "entran S50 (con S50b unida), SNOM, SOTRO y SREV; no S22 (22 kW), SDC2 (Tipo 2) ni SFUERA");
  const e = estaciones.find((x) => x.codigo === "S50");
  assert.deepEqual(e.instalaciones, ["S50", "S50b"]);
  assert.equal(e.potenciaKw, 180);
  assert.equal(e.tomasCc, 3, "A, B (dos conectores, un punto) y C");
  assert.equal(e.conectoresCc, 4);
  assert.equal(e.actualizado, "2026-11-01", "la fecha más reciente de las unidas");
  assert.ok(e.lat > 41.6 && e.lat < 41.6 + dLat(60), "posición = media de sus conectores");
  assert.deepEqual(descartadas, { sinCoordenadas: 1, dcTipo2Rapido: 1 });
});

test("agruparEstaciones: operadores distintos a ≤ 100 m no se unen; el mismo operador a 150 m tampoco", () => {
  const a = sitio({ id: "A1", nombre: "uno", lat: 41, lon: -3, conectores: [ccs("a", 100)] });
  const b = sitio({ id: "A2", nombre: "dos", lat: 41 + dLat(50), lon: -3, op: "ES*REP", nomOp: "Repsol", conectores: [ccs("b", 100)] });
  const c = sitio({ id: "A3", nombre: "tres", lat: 41 + dLat(150), lon: -3, conectores: [ccs("c", 100)] });
  assert.equal(agruparEstaciones(leerDatex(datex([a, b, c])).instalaciones).estaciones.length, 3);
});

test("nombreCorto: municipio y nombre del sitio; si el nombre es un código, la dirección; sin el código postal ni lo que le sigue", () => {
  const i = (nombre, dir, mun = "Burgos") => ({ id: "1", nombre, direccion: dir, municipio: mun });
  assert.equal(nombreCorto(i("Hotel Sol", "Calle Mayor 1")), "Burgos, Hotel Sol");
  assert.equal(nombreCorto(i("Burgos - Calle Alfonso XI", "x")), "Burgos - Calle Alfonso XI", "ya empieza por el municipio");
  assert.equal(nombreCorto(i("61942049840003", "Calle Mayor 1")), "Burgos, Calle Mayor 1");
  assert.equal(nombreCorto(i("ES*XXX0001", "Avenida de la Paz 5, 28230 Las Rozas", "Rozas de Madrid, Las")), "Las Rozas de Madrid, Avenida de la Paz 5");
  assert.equal(nombreCorto(i("61942049840003", "N-I, Km, 203, 09340 Lerma, Burgos, Spain", "Madrigalejo del Monte")), "Madrigalejo del Monte, N-I, Km, 203");
  assert.equal(nombreCorto(i("Calle Mayor 5, 09340 Lerma, Burgos,", "", "Lerma")), "Lerma, Calle Mayor 5", "el nombre que es una dirección, sin el código postal");
  assert.ok(nombreCorto(i("x".repeat(40) + " " + "y".repeat(60), "")).length <= 64);
});

test("procesarCenso: excluye lo que está a ≤ 150 m de un sitio revisado, casa operadores, 5 decimales y los campos del censo.json", () => {
  const r = procesarCenso(XML, { revisados: REV, operadores: OPERADORES, ahoraMs: AHORA, minimos: MIN, hoy: "2026-11-28" });
  assert.deepEqual(r.problemas, []);
  const censo = JSON.parse(r.texto);
  assert.equal(censo.publicado, "2026-11-28T10:16:26.823+01:00");
  assert.match(censo.licencia, /Creative Commons Attribution 4\.0/);
  assert.deepEqual(censo.estaciones.map((e) => e.id).sort(), [`${PREFIJO_ID_CENSO}S50`, `${PREFIJO_ID_CENSO}SNOM`, `${PREFIJO_ID_CENSO}SOTRO`]);
  assert.equal(r.resultado.fuera.length, 1);
  assert.equal(r.resultado.fuera[0].estacion.codigo, "SREV");
  const por = Object.fromEntries(censo.estaciones.map((e) => [e.id.slice(PREFIJO_ID_CENSO.length), e]));
  assert.deepEqual(Object.keys(por.S50), ["id", "nombre", "operador", "lat", "lon", "potenciaKw", "tomasCc", "actualizado"]);
  assert.deepEqual([por.S50.operador, por.S50.potenciaKw, por.S50.tomasCc, por.S50.actualizado], ["Repsol", 180, 3, "2026-11-01"]);
  assert.equal(por.S50.nombre, "Burgos, Hotel Sol & Luna");
  assert.equal(por.SNOM.operador, "Iberdrola | bp pulse", "sin código, por nombre");
  assert.equal(por.SNOM.tomasCc, 2);
  assert.equal(por.SOTRO.operador, "Una Empresa Rara SL", "sin casar: el nombre de la fuente");
  assert.equal(por.SOTRO.nombre, "Las Rozas de Madrid, Avenida de la Paz 5");
  for (const e of censo.estaciones) for (const k of ["lat", "lon"]) assert.ok(String(e[k]).replace(/^-?\d+\.?/, "").length <= 5, `${e.id}.${k} = ${e[k]}`);
  assert.equal(r.texto.split("\n").filter((l) => l.startsWith('{"id"')).length, 3, "compacto: una estación por línea");
});

test("informe de diferencias: cifras, operadores sin casar, sitios revisados y altas", () => {
  const r = procesarCenso(XML, { revisados: REV, operadores: OPERADORES, ahoraMs: AHORA, minimos: MIN, hoy: "2026-11-28" });
  assert.match(r.informe, /estaciones con CCS ≥ 50 kW: 4 \(en censo\.json: 3; excluidas por estar a ≤ 150 m de un sitio revisado: 1\)/);
  assert.match(r.informe, /Operadores sin casar: 1 operadores en 1 estaciones/);
  assert.match(r.informe, /ES\*QQQ Una Empresa Rara SL/);
  assert.match(r.informe, /1 sin coordenadas en España; 1 instalaciones con continua «Tipo 2»/);
  assert.match(r.informe, /SÍ {2}rev-zunder +100 m · 150 → 150 kW · 4 → 1 toma \(≠\)/, "el revisado SÍ está en el censo (a 100 m, mismo operador) y difieren las tomas");
  assert.match(r.informe, /ALTAS CERCA DE NUESTRAS RUTAS/);
  assert.ok(r.informe.split("\n").length < 60, "breve");
  const lejos = [{ ...REV[0], id: "rev-lejos", lat: 38, lon: -1 }];
  assert.match(procesarCenso(XML, { revisados: lejos, operadores: OPERADORES, minimos: MIN }).informe, /NO {2}rev-lejos/);
});

test("comprobarDescarga: pocas instalaciones, fecha vieja o caída de más del 10 % son sospechosas; una descarga buena, no", () => {
  const censo = { instalaciones: 12161, publicado: "2026-11-28T10:16:26.823+01:00" };
  const ahoraMs = Date.parse("2026-11-29T00:00:00Z");
  assert.deepEqual(comprobarDescarga({ censo, estaciones: 4819, previo: 4800, ahoraMs }), []);
  assert.match(comprobarDescarga({ censo: { ...censo, instalaciones: 500 }, estaciones: 4819, ahoraMs })[0], /solo 500 instalaciones/);
  assert.match(comprobarDescarga({ censo: { ...censo, publicado: "2026-11-01T00:00:00Z" }, estaciones: 4819, ahoraMs })[0], /hace más de 3 días/);
  assert.match(comprobarDescarga({ censo, estaciones: 4000, previo: 4800, ahoraMs })[0], /cae más de un 10 %/);
  assert.match(comprobarDescarga({ censo: { instalaciones: 0, publicado: "" }, estaciones: 0, ahoraMs }).join("|"), /ninguna instalación/);
});

test("tools/censo.mjs: --ayuda y de punta a punta con --fichero (también .gz): escribe censo.json e informe, no toca cargadores.json y no escribe si la descarga es sospechosa", () => {
  const exe = join(raiz, "tools", "censo.mjs");
  const ayuda = execFileSync(process.execPath, [exe, "--ayuda"], { encoding: "utf8" });
  assert.match(ayuda, /Uso: node tools\/censo\.mjs/);
  assert.match(ayuda, /Nunca modifica cargadores\.json/);

  const carpeta = mkdtempSync(join(tmpdir(), "censo-"));
  for (const f of ["cargadores.json", "operadores.json"]) copyFileSync(join(raiz, "datos", f), join(carpeta, f));
  const antes = readFileSync(join(carpeta, "cargadores.json"), "utf8");
  const xml = join(carpeta, "censo.xml");
  writeFileSync(xml, XML);
  // sin --forzar: pocas instalaciones (y fecha de hace más de 3 días) → error y nada escrito
  const mal = spawnSync(process.execPath, [exe, "--fichero", xml, "--datos", carpeta], { encoding: "utf8" });
  assert.equal(mal.status, 1);
  assert.match(mal.stderr, /Descarga sospechosa/);
  assert.equal(existsSync(join(carpeta, "censo.json")), false);
  // con --forzar y el fichero comprimido
  const gz = join(carpeta, "censo.xml.gz");
  writeFileSync(gz, gzipSync(Buffer.from(XML)));
  const bien = spawnSync(process.execPath, [exe, "--fichero", gz, "--datos", carpeta, "--forzar"], { encoding: "utf8" });
  assert.equal(bien.status, 0, bien.stderr);
  assert.match(bien.stdout, /censo\.json: \d+ estaciones/);
  assert.equal(JSON.parse(readFileSync(join(carpeta, "censo.json"), "utf8")).estaciones.length, 4, "los sitios de cargadores.json están en Bilbao-Madrid: aquí no excluyen nada");
  assert.ok(existsSync(join(carpeta, "censo_informe.txt")));
  assert.equal(readFileSync(join(carpeta, "cargadores.json"), "utf8"), antes, "la lista revisada no se toca");
  assert.equal(URL_DGT, "https://nap.dgt.es/datex2/v3/miterd/EnergyInfrastructureTablePublication/electrolineras.xml");
});

// ------------------------------------------------------------------------------------------------ operadores y precios

test("casarOperador: por código (ES*XXX) y, si no hay código o no está, por nombre; lo demás no casa", () => {
  assert.equal(casarOperador("ES*REP", "lo que sea", INDICE).marca, "Repsol");
  assert.equal(casarOperador("es*rep", "", INDICE).marca, "Repsol", "mayúsculas");
  assert.equal(casarOperador("ES*WEN", "WENEA EMOBILITY SERVICES S.L.", INDICE).marca, "Wenea");
  assert.equal(casarOperador("ES*WHO", "WENEA HIGHWAYS OESTE, SLU", INDICE).marca, "Wenea", "dos códigos, una marca");
  assert.equal(casarOperador("", "Tesla Spain SLU", INDICE).marca, "Tesla", "sin código: por nombre");
  assert.equal(casarOperador("ES*ZZZ", "CEPSA COMERCIAL PETRÓLEO,S.A.U.", INDICE).marca, "Moeve", "código desconocido: por nombre, sin tildes ni signos");
  assert.equal(casarOperador("ES*ZUN", "(ZUNDER) Grupo Easychargar SA", INDICE).marca, "Zunder");
  assert.equal(casarOperador("", "Zunder Grupo Easychargar", INDICE).marca, "Zunder");
  assert.equal(casarOperador("ES*QQQ", "Una Empresa Rara SL", INDICE), null);
  assert.equal(casarOperador("", "Repsolera Manolo", INDICE), null, "el nombre casa por palabras, no por trozos");
  assert.equal(normalizar("  CEPSA  COMERCIAL PETRÓLEO,S.A.U. "), "cepsa comercial petroleo s a u");
});

test("operadores.json: inferidos marcados, los 38 de la tarjeta, Tesla fuera de la tarjeta y los códigos del estudio", () => {
  const por = Object.fromEntries(OPERADORES.operadores.map((o) => [o.marca, o]));
  assert.equal(OPERADORES.fecha, "2026-11-27");
  assert.equal(por["Iberdrola | bp pulse"].inferido, true);
  assert.equal(por.Powerdot.inferido, true);
  assert.deepEqual([por["Iberdrola | bp pulse"].codigos, por.Powerdot.codigos], [["ES*FCT"], ["ES*PWH"]]);
  assert.equal(INDICE.porCodigo.get("ES*IBD").marca, "Iberdrola", "la red de Iberdrola sin bp pulse es otra marca");
  assert.equal(OPERADORES.operadores.filter((o) => o.aceptaToyota).length, 38, "los 38 operadores de España de la tarjeta Toyota");
  assert.equal(por.Tesla.aceptaToyota, false);
  for (const [c, m] of [["ES*REP", "Repsol"], ["ES*ESX", "Endesa"], ["ES*TCB", "TotalEnergies"], ["ES*ERA", "Eranovum"], ["ES*ETE", "Etecnic"], ["ES*ARE", "Acciona"],
    ["ES*TSL", "Tesla"], ["ES*RSM", "Remo"], ["ES*ZUN", "Zunder"], ["ES*WEN", "Wenea"], ["ES*ALL", "Allego"], ["ES*IOY", "IONITY"], ["ES*MOE", "Moeve"], ["ES*EDP", "EDP"], ["ES*ATE", "Atlante"], ["ES*PWY", "Powy"]]) {
    assert.equal(INDICE.porCodigo.get(c)?.marca, m, c);
  }
  assert.ok(!por.Repsol.inferido && !por.Moeve.inferido, "lo que el estudio da por seguro no lleva la marca de inferido");
});

test("precios aproximados: media de los sitios de la tabla por operador; sin precio conocido, porDefecto; Tesla sin tarjeta; app de Zunder solo Zunder", () => {
  const p = (marca) => preciosDeOperador(INDICE.porMarca.get(marca), INDICE);
  assert.deepEqual(p("Acciona"), { directo: 0.59, toyota_go: 0.59, toyota_active: 0.55, toyota_activeplus: 0.53, zunder_app: null, tesla_app: null }, "media de IKEA y Donde Aurelio");
  assert.deepEqual(p("Endesa"), { directo: 0.43, toyota_go: 0.43, toyota_active: 0.37, toyota_activeplus: 0.32, zunder_app: null, tesla_app: null });
  assert.deepEqual(p("Zunder"), { directo: 0.55, toyota_go: 0.77, toyota_active: 0.73, toyota_activeplus: 0.69, zunder_app: 0.55, tesla_app: null });
  // operador de la tarjeta sin ningún precio: el de por defecto (media de toda la tabla)
  assert.deepEqual(OPERADORES.porDefecto, { toyota_go: 0.65, toyota_active: 0.58, toyota_activeplus: 0.53 });
  assert.deepEqual(p("TotalEnergies"), { directo: 0.65, toyota_go: 0.65, toyota_active: 0.58, toyota_activeplus: 0.53, zunder_app: null, tesla_app: null });
  assert.equal(p("Iberdrola").toyota_go, 0.65, "Iberdrola (sin bp pulse) no tiene precio propio en la tabla");
  // una tarifa sin precio de un operador que sí tiene otras (Wenea sin Active): la de por defecto en esa tarifa
  assert.deepEqual(p("Wenea"), { directo: 0.65, toyota_go: 0.65, toyota_active: 0.58, toyota_activeplus: 0.58, zunder_app: null, tesla_app: null });
  // Tesla: la tarjeta no vale, la app sí
  assert.deepEqual(p("Tesla"), { directo: 0.52, toyota_go: null, toyota_active: null, toyota_activeplus: null, zunder_app: null, tesla_app: 0.52 });
  assert.deepEqual(p("Carrefour"), { directo: 0.65, toyota_go: null, toyota_active: null, toyota_activeplus: null, zunder_app: null, tesla_app: null }, "no acepta la tarjeta: solo pago directo, con el precio por defecto");
  assert.ok(Object.values(preciosDeOperador(null, INDICE)).every((x) => x === null), "operador sin casar");
  assert.deepEqual(Object.keys(p("Repsol")), [...PAGOS]);
  for (const o of OPERADORES.operadores) {
    if (o.marca !== "Zunder") assert.ok(p(o.marca).zunder_app === null, o.marca);
    if (o.marca !== "Tesla") assert.ok(p(o.marca).tesla_app === null, o.marca);
    if (!o.aceptaToyota) for (const k of ["toyota_go", "toyota_active", "toyota_activeplus"]) assert.equal(p(o.marca)[k], null, `${o.marca}.${k}`);
  }
});

test("operadores.json cuadra con cargadores.json: la media de los sitios revisados de cada operador es su precio aproximado (si cambian los precios, regenerar)", () => {
  for (const o of OPERADORES.operadores.filter((x) => x.sitiosTabla)) {
    const mios = REVISADOS.filter((c) => c.operador === o.marca && c.precios.toyota_go !== null);
    assert.equal(mios.length, o.sitiosTabla, o.marca);
    for (const k of ["toyota_go", "toyota_active", "toyota_activeplus"]) {
      const v = mios.map((c) => c.precios[k]).filter((x) => typeof x === "number");
      const media = v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : undefined;
      assert.equal(o.preciosAprox[k], media, `${o.marca}.${k}`);
    }
  }
});

test("cargadoresDeCenso: cada estación lleva el precio de su operador y sinRevisar; el operador sin casar no vale con ninguna forma de pago", () => {
  const censo = { estaciones: [
    { id: "censo-1", nombre: "A", operador: "Repsol", lat: 41, lon: -3, potenciaKw: 150, tomasCc: 4 },
    { id: "censo-2", nombre: "B", operador: "Tesla", lat: 41, lon: -3, potenciaKw: 250, tomasCc: 8 },
    { id: "censo-3", nombre: "C", operador: "Una Empresa Rara SL", lat: 41, lon: -3, potenciaKw: 100, tomasCc: 2 },
  ] };
  const [rep, tesla, rara] = cargadoresDeCenso(censo, INDICE);
  assert.ok(rep.sinRevisar && tesla.sinRevisar && rara.sinRevisar);
  assert.equal(rep.precios.toyota_go, 0.61);
  assert.equal(tesla.precios.toyota_go, null);
  assert.equal(tesla.precios.tesla_app, 0.52);
  assert.ok(Object.values(rara.precios).every((x) => x === null));
  assert.throws(() => cargadoresDeCenso({}, INDICE), /censo\.json no es válido/);
});

// ------------------------------------------------------------------------------------------------ el plan con el censo

const KM_GRADO = 111.195;
const meteo = meteoFija({ T: 8, v: 0, d: 0, p: 0 });
const SAL = Date.UTC(2026, 11, 1, 8);
const ruta = (km) => tramosSinteticos(km, { v: 100 }).map((t) => ({ ...t, lat: 40 + (t.km0 + t.L / 2000) / KM_GRADO, lon: -3 }));
const evalTrayecto = (tramos, soc0) => evaluarTrayecto({ tramos, P, crucero: 100, meteo, salidaMs: SAL, soc0, masaKg: masa(P), minimo: 0 });
const KWH_KM = evalTrayecto(ruta(100), 100).adverso.kwh / 100;
const kmPara = (pct) => (pct / 100) * P.bateria_util / KWH_KM;
const sinPrecios = { toyota_go: null, toyota_active: null, toyota_activeplus: null, zunder_app: null, tesla_app: null };
const estacion = (id, km, { potencia = 350, precio = 0.6, censo = false, operador = "Prueba" } = {}) => ({
  id, nombre: `Cargador ${id}`, operador, lat: 40 + km / KM_GRADO, lon: -3, potenciaKw: potencia, tomasCc: 4, precios: { ...sinPrecios, toyota_go: precio },
  ...(censo ? { sinRevisar: true } : {}),
});
const caso = (cargadores, { gasto = 100, soc0 = 70 } = {}) => {
  const tramos = ruta(kmPara(gasto));
  return { tramos, adverso: evalTrayecto(tramos, soc0).adverso, soc0, cargadores, curva: CURVA, pago: "toyota_go", minimo: 0, P };
};

test("criterio: gana el plan de menor tiempo total, no el de menos paradas (1 parada lenta de 50 kW frente a 2 rápidas)", () => {
  const gasto = 130;
  const lento = estacion("lento", kmPara(gasto * 0.5), { potencia: 50 });
  const rapidos = [estacion("r1", kmPara(gasto * 0.3)), estacion("r2", kmPara(gasto * 0.7))];
  const solo = planificar(caso([lento], { gasto, soc0: 90 }));
  assert.deepEqual(solo.paradas.map((p) => p.id), ["lento"], "con solo el lento, una parada");
  const todos = planificar(caso([lento, ...rapidos], { gasto, soc0: 90 }));
  assert.deepEqual(todos.paradas.map((p) => p.id), ["r1", "r2"], "con los tres, las dos rápidas aunque sean más paradas");
  assert.ok(todos.minutosTotal < solo.minutosTotal - MARGEN_EMPATE_MIN, `${todos.minutosTotal} frente a ${solo.minutosTotal}`);
  // la penalización por parada (10 min) entra en el tiempo del plan
  cerca(todos.minutosTotal, todos.minutosConducir + todos.minutosDesvio + todos.minutosCargar + MIN_POR_PARADA * 2, 1e-9);
  assert.equal(todos.minutosGestion, 20);
  // el criterio cambia solo QUÉ paradas: en cada una se sigue cargando lo justo (sin pasar del 80 %)
  for (const p of todos.paradas) assert.ok(p.salePct <= TOPE_CARGA + 1e-9);
});

test("empate a ±5 min: gana el de menos paradas del censo (la lista revisada); con más de 5 min de diferencia, el más rápido", () => {
  const km = kmPara(50);
  // idénticos: la revisada, esté primero o último
  const lista = [estacion("a-censo", km, { censo: true }), estacion("b-revisado", km)];
  assert.deepEqual(planificar(caso(lista)).paradas.map((p) => p.id), ["b-revisado"]);
  assert.deepEqual(planificar(caso([...lista].reverse())).paradas.map((p) => p.id), ["b-revisado"]);
  // la revisada de 100 kW tarda ~2 min más que la del censo de 350 kW: dentro de ±5 min, gana la revisada aunque el censo sea más barato
  const unos = (revisada) => caso([estacion("a-censo", km, { censo: true, precio: 0.4 }), estacion("b-revisado", km, { potencia: revisada })]);
  const dentro = planificar(unos(100));
  const soloCenso = planificar(caso([estacion("a-censo", km, { censo: true })]));
  assert.ok(dentro.minutosTotal - soloCenso.minutosTotal > 0 && dentro.minutosTotal - soloCenso.minutosTotal <= MARGEN_EMPATE_MIN);
  assert.deepEqual(dentro.paradas.map((p) => p.id), ["b-revisado"]);
  // con 60 kW tarda ~14 min más: pasa del margen y gana la del censo
  const fuera = planificar(unos(60));
  assert.ok(planificar(caso([estacion("b-revisado", km, { potencia: 60 })])).minutosTotal - soloCenso.minutosTotal > MARGEN_EMPATE_MIN);
  assert.deepEqual(fuera.paradas.map((p) => p.id), ["a-censo"]);
  // y como alternativa de la parada salen los dos, la del censo incluida
  assert.equal(alternativas(planificar(caso(lista)), 0, caso([...lista, estacion("c-otro", km + 3)]))[0].id, "a-censo");
});

test("empate dentro de una capa: de dos paradas, la primera revisada (≤ 5 min más lenta) y la segunda solo del censo", () => {
  const gasto = 150;
  const caso2 = (rev) => caso([estacion("a-censo1", kmPara(gasto * 0.3), { censo: true }), estacion("b-rev1", kmPara(gasto * 0.3), { potencia: rev }), estacion("c-censo2", kmPara(gasto * 0.7), { censo: true })], { gasto, soc0: 90 });
  const p = planificar(caso2(150));
  assert.deepEqual(p.paradas.map((x) => x.id), ["b-rev1", "c-censo2"]);
  // si la revisada es mucho más lenta, deja de compensar
  assert.deepEqual(planificar(caso2(50)).paradas.map((x) => x.id), ["a-censo1", "c-censo2"]);
});

test("textos: «sin revisar» al final, «≈» en el precio de la parada, en la alternativa y delante del total", () => {
  const km = kmPara(50);
  const plan = planificar(caso([estacion("censo", km, { censo: true, operador: "Repsol" })]));
  assert.equal(plan.paradas.length, 1);
  const parada = textoParada(plan.paradas[0], 100);
  assert.match(sn(parada.texto), /^Cargador censo \(Repsol\) · 350 kW · 4 cargadores · km \d+ de 100 · .* · ≈ \d+,\d\d € · sin revisar$/);
  assert.match(sn(parada.detalle), /≈ \d+,\d\d € · sin revisar$/);
  assert.match(sn(textoTotales(plan)), /^1 parada · viaje .* \(cargando .*\) · ≈ \d+,\d\d €$/);
  assert.ok(usaCenso(plan));
  // una lista revisada: sin «≈» ni «sin revisar»
  const rev = planificar(caso([estacion("rev", km)]));
  assert.ok(!/≈|sin revisar/.test(textoParada(rev.paradas[0], 100).texto + textoTotales(rev)));
  assert.ok(!usaCenso(rev));
  // alternativa
  const alt = { id: "x", cargador: { nombre: "Navarrete", operador: "TotalEnergies", potenciaKw: 110, tomasCc: 3, sinRevisar: true }, km: 128, desvioKm: 2.6, precio: 0.65 };
  assert.equal(sn(textoAlternativa(alt)), "Navarrete (TotalEnergies) · 110 kW · 3 cargadores · km 128 · desvío 3 km · ≈ 0,65 €/kWh · sin revisar");
  assert.equal(sn(textoAlternativa({ ...alt, cargador: { ...alt.cargador, sinRevisar: undefined } })), "Navarrete (TotalEnergies) · 110 kW · 3 cargadores · km 128 · desvío 3 km · 0,65 €/kWh");
  // en un plan mixto, «≈» en el total en cuanto una parada es del censo
  const mixto = { paradas: [{ cargador: { sinRevisar: false } }, { cargador: { sinRevisar: true } }], minutosTotal: 60, minutosCargar: 20, euros: 10 };
  assert.equal(sn(textoTotales(mixto)), "2 paradas · viaje 1 h (cargando 20 min) · ≈ 10,00 €");
  // las frases fijas
  assert.equal(NOTA_PLAN, "Calculado con el tiempo previsto.");
  assert.equal(NOTA_CENSO, "Cargadores sin revisar: datos oficiales (DGT/MITECO) y precio aproximado; compruébalo en la app del operador.");
  assert.equal(MENSAJE_SIN_CARGADORES, "No hay cargadores rápidos en esta ruta.");
});

test("sin censo.json funciona como antes: lista revisada sola, con el aviso en una frase", async () => {
  const sinCenso = async (ruta) => {
    if (ruta === "datos/censo.json") throw new Error("404");
    return leer(ruta);
  };
  const d = await cargarDatosCarga(sinCenso);
  assert.equal(d.cargadores.length, REVISADOS.length);
  assert.deepEqual(d.censo, []);
  assert.equal(d.sinCenso, true);
  // también si el censo está pero operadores.json falla, o si el censo no es válido
  assert.equal((await cargarDatosCarga(async (r) => { if (r === "datos/operadores.json") throw new Error("404"); return leer(r); })).sinCenso, true);
  assert.equal((await cargarDatosCarga(async (r) => (r === "datos/censo.json" ? { estaciones: "mal" } : leer(r)))).sinCenso, true);
  // con el censo, todo bien: sin aviso
  const ok = await cargarDatosCarga(async (r) => leer(r));
  assert.ok(ok.censo.length > 4000 && ok.sinCenso === undefined);
  // y el plan es el mismo que con la lista revisada sola
  const km = kmPara(100);
  const tramos = ruta(km);
  const viaje = { entrada: { minimo: 0 }, trayectos: [{ id: "ida", de: { nombre: "A", lat: 40, lon: -3 }, a: { nombre: "B", lat: 40 + km / KM_GRADO, lon: -3 }, salidaMs: 0, km, tramos, evaluacion: evalTrayecto(tramos, 70) }] };
  const lista = [estacion("rev", kmPara(50))];
  const a = planificarViaje(viaje, { cargadores: lista, curva: CURVA, P });
  const b = planificarViaje(viaje, { cargadores: lista, curva: CURVA, P, censo: [], sinCenso: true });
  assert.deepEqual(b.ida, a.ida);
  assert.equal(a.sinCenso, undefined);
  assert.equal(b.sinCenso, true);
  assert.match(AVISO_SIN_CENSO, /solo la lista revisada/);
  // con censo, sus estaciones compiten y el plan las marca
  const con = planificarViaje(viaje, { cargadores: [estacion("lejos", kmPara(95))], curva: CURVA, P, censo: [estacion("censo-x", kmPara(50), { censo: true })] });
  assert.deepEqual(con.ida.paradas.map((p) => p.id), ["censo-x"]);
  assert.ok(usaCenso(con.ida));
  assert.ok(textosPlan(con.ida, { pago: "toyota_go", id: "ida", kmTotal: km }).paradas[0].detalle.endsWith("sin revisar"));
});

// ------------------------------------------------------------------------------------------------ los datos generados

test("datos/censo.json: ids únicos, lat/lon en España, potencia ≥ 50, tomas ≥ 1, ninguna a ≤ 150 m de un sitio revisado", () => {
  const censo = leer("datos/censo.json");
  assert.ok(censo.estaciones.length > 4000, `solo ${censo.estaciones.length} estaciones`);
  assert.match(censo.publicado, /^\d{4}-\d\d-\d\dT/);
  assert.match(censo.licencia, /Creative Commons Attribution 4\.0/);
  const ids = new Set();
  const marcas = new Set(OPERADORES.operadores.map((o) => o.marca));
  let sinCasar = 0;
  for (const e of censo.estaciones) {
    assert.ok(typeof e.id === "string" && e.id.startsWith(PREFIJO_ID_CENSO) && !ids.has(e.id), `id: ${e.id}`);
    ids.add(e.id);
    assert.ok(e.nombre && e.nombre.length <= 64 && e.operador, `${e.id}: nombre y operador`);
    assert.ok(e.lat > 27 && e.lat < 44.5 && e.lon > -19 && e.lon < 5, `${e.id}: fuera de España (${e.lat}, ${e.lon})`);
    assert.ok(Number.isFinite(e.potenciaKw) && e.potenciaKw >= 50 && e.potenciaKw <= 1000, `${e.id}: potencia ${e.potenciaKw}`);
    assert.ok(Number.isInteger(e.tomasCc) && e.tomasCc >= 1, `${e.id}: tomas`);
    assert.ok(e.actualizado === undefined || /^\d{4}-\d\d-\d\d$/.test(e.actualizado), `${e.id}: fecha`);
    if (!marcas.has(e.operador)) sinCasar++;
    for (const c of REVISADOS) assert.ok(distanciaKm(e.lat, e.lon, c.lat, c.lon) * 1000 > 150, `${e.id} está a ≤ 150 m de ${c.id}`);
  }
  assert.ok(sinCasar < censo.estaciones.length * 0.05, `demasiados operadores sin casar: ${sinCasar}`);
  // para el planificador: casi todas valen con la tarjeta Toyota Go; las de Tesla, solo con su app
  const como = cargadoresDeCenso(censo, INDICE);
  assert.ok(como.filter((c) => c.precios.toyota_go !== null).length > 3500);
  assert.ok(como.filter((c) => c.operador === "Tesla").every((c) => c.precios.toyota_go === null && c.precios.tesla_app === 0.52));
});

test("el pie de index.html atribuye los puntos de recarga a la DGT y MITECO (CC BY 4.0)", () => {
  const html = readFileSync(join(raiz, "index.html"), "utf8");
  const texto = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.ok(texto.includes("Puntos de recarga: Punto de Acceso Nacional de la DGT y MITECO (CC BY 4.0)."));
});

// ------------------------------------------------------------------------------------------------ pago directo

test("pago directo: el publicado si hay dato real; si no, la app de Tesla en un Tesla, la de Zunder en un Zunder y la tarjeta Toyota Go en los demás", () => {
  const con = { id: "a", operador: "Repsol", precios: { ...sinPrecios, toyota_go: 0.61, directo: 0.5 } };
  const sin = { id: "b", operador: "Repsol", precios: { ...sinPrecios, toyota_go: 0.61 } };
  const tesla = { id: "c", operador: "Tesla", precios: { ...sinPrecios, tesla_app: 0.52 } };
  const zunder = { id: "d", operador: "Zunder", precios: { ...sinPrecios, toyota_go: 0.77, zunder_app: 0.55 } };
  assert.equal(precioDe(con, "directo"), 0.5, "revisada con dato real");
  assert.equal(precioDe(sin, "directo"), 0.61, "revisada sin dato: el de la tarjeta Toyota Go");
  assert.equal(precioDe(tesla, "directo"), 0.52, "Tesla cobra sin suscripción por su app");
  assert.equal(precioDe(zunder, "directo"), 0.55, "Zunder: el de su app, no el de la tarjeta");
  assert.equal(precioDe({ id: "f", operador: "X", precios: { ...sinPrecios } }, "directo"), null, "sin precio de ninguna clase no vale");
  // las demás formas de pago no cambian
  assert.equal(precioDe(con, "toyota_go"), 0.61);
  assert.equal(precioDe(tesla, "toyota_go"), null);
  // una del censo: por su operador (Repsol, Tesla, Zunder) y, si no acepta la tarjeta, el de por defecto
  const marcas = ["Repsol", "Tesla", "Zunder", "Carrefour"];
  const censo = cargadoresDeCenso({ estaciones: marcas.map((operador, i) => ({ id: `censo-${i}`, nombre: operador, operador, lat: 41, lon: -3, potenciaKw: 150, tomasCc: 2 })) }, INDICE);
  const directo = censo.map((c) => precioDe(c, "directo"));
  assert.ok(directo.every((x) => x > 0), directo.join(" "));
  assert.equal(directo[1], OPERADORES.operadores.find((o) => o.marca === "Tesla").preciosAprox.tesla_app, "Tesla: su app");
  assert.equal(directo[2], OPERADORES.operadores.find((o) => o.marca === "Zunder").preciosAprox.zunder_app, "Zunder: su app");
  assert.equal(directo[3], OPERADORES.porDefecto.toyota_go, "Carrefour no acepta la tarjeta: el de por defecto");
  // todas las estaciones del censo con operador conocido valen con pago directo, Tesla incluido
  const todas = cargadoresDeCenso(leer("datos/censo.json"), INDICE);
  const conocidas = todas.filter((c) => INDICE.porMarca.has(c.operador));
  assert.ok(conocidas.length > 1000 && conocidas.every((c) => precioDe(c, "directo") > 0));
  assert.ok(conocidas.some((c) => c.operador === "Tesla"), "hay Tesla en el censo");
  // en la lista revisada: sin dato real no hay clave `directo` (se calcula como aproximación) y todos valen
  assert.ok(REVISADOS.every((c) => c.precios.directo === undefined || c.precios.directo > 0));
  assert.ok(REVISADOS.every((c) => precioDe(c, "directo") > 0), "todos los revisados valen con pago directo");
});

test("pago directo: el precio va siempre con «≈» en paradas, alternativas y total, aunque la estación sea de la lista revisada", () => {
  const km = kmPara(50);
  const cargadores = [estacion("rev", km), estacion("rev2", km + 2)];
  const cfg = { ...caso(cargadores), pago: "directo" };
  const plan = planificar(cfg);
  assert.equal(plan.paradas.length, 1);
  assert.equal(plan.paradas[0].precio, 0.6);
  assert.equal(plan.paradas[0].precioAprox, true);
  const parada = textoParada(plan.paradas[0], 100);
  assert.match(sn(parada.texto), /· ≈ \d+,\d\d €$/, "es de la lista revisada: «≈» pero sin «sin revisar»");
  assert.ok(!/sin revisar/.test(parada.texto));
  assert.match(sn(textoTotales(plan)), /· ≈ \d+,\d\d €$/);
  const alt = alternativas(plan, 0, cfg);
  assert.ok(alt.length >= 1 && alt.every((a) => a.precioAprox === true));
  assert.match(sn(textoAlternativa(alt[0])), /· ≈ 0,60 €\/kWh$/);
  // con la tarjeta Toyota, una revisada sigue sin «≈»
  const normal = planificar(caso(cargadores));
  assert.equal(normal.paradas[0].precioAprox, false);
  assert.ok(!/≈/.test(textoParada(normal.paradas[0], 100).texto + textoTotales(normal)));
  assert.match(NOTA_DIRECTO, /precio aproximado/);
  // Tesla en pago directo: vale y cuesta lo de su app
  const tesla = { ...estacion("tesla", km, { operador: "Tesla" }), precios: { ...sinPrecios, tesla_app: 0.52 } };
  const t = planificar({ ...caso([tesla]), pago: "directo" });
  assert.deepEqual(t.paradas.map((p) => [p.id, p.precio]), [["tesla", 0.52]]);
  assert.equal(planificar({ ...caso([tesla]), pago: "toyota_go" }).sinPlan, "pago", "con la tarjeta Toyota, Tesla no vale");
});

test("el selector «Cómo pagas» ofrece el pago directo el primero y la tarjeta Toyota Go sigue por defecto", () => {
  assert.equal(PAGOS[0], "directo");
  assert.equal(PAGO_DEFECTO, "toyota_go");
  assert.equal(PAGOS_TEXTO.directo, "Pago directo en el cargador");
  assert.equal(nombrePago("directo"), "Pago directo en el cargador");
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  assert.match(app, /PAGOS\.map\(\(p\) => h\("option", \{ value: p \}, PAGOS_TEXTO\[p\]\)\)/, "las opciones salen de PAGOS, en su orden");
  assert.match(app, /selectPago\.value = PAGO_DEFECTO/);
  // un formulario guardado con «directo» se restaura; con una clave que no existe, se descarta
  const g = (pago) => leerGuardado({ v: 1, valores: { pago } }, { campos: ["pago"], minFecha: "2026-01-01" }).valores.pago;
  assert.equal(g("directo"), "directo");
  assert.equal(g("efectivo"), undefined);
  // y la línea de órdenes la acepta
  assert.equal(pagoDeArgumentos(leerArgumentos(["--planificar", "--pago", "directo"])), "directo");
});

// ------------------------------------------------------------------------------------------------ cuéntanos cómo funciona (mailto)

const desmontar = (url) => {
  const m = /^mailto:([^?]+)\?subject=([^&]*)&body=(.*)$/s.exec(url);
  assert.ok(m, url);
  return { para: m[1], asunto: decodeURIComponent(m[2]), cuerpo: decodeURIComponent(m[3]) };
};

test("«Contar cómo funciona este cargador»: mailto bien codificado con los datos del cargador y la plantilla, y nada del viaje", () => {
  const cargador = { id: "censo-2023002856", nombre: "Navarrete, Área & «Sol»", operador: "TotalEnergies", lat: 42.41234567, lon: -2.56, potenciaKw: 110, tomasCc: 3, sinRevisar: true };
  const url = correoCargador({ cargador, precio: 0.65, pago: "toyota_go", aprox: true, fecha: "2026-11-28" });
  assert.ok(url.startsWith("mailto:developer@zeanuri.com?subject="));
  assert.ok(!/[ \n«»]/.test(url) && url.split("&").length === 2, "todo lo demás va con encodeURIComponent");
  const { para, asunto, cuerpo } = desmontar(url);
  assert.equal(para, CORREO_DESARROLLO);
  assert.equal(CORREO_DESARROLLO, "developer@zeanuri.com");
  assert.equal(asunto, "Calculadora de Consumo: experiencia en Navarrete, Área & «Sol»");
  const lineas = cuerpo.split("\n");
  assert.deepEqual(lineas.slice(0, 9), [
    "Cargador: Navarrete, Área & «Sol»", "Operador: TotalEnergies", "Id: censo-2023002856", "Posición: 42.41235, -2.56000", "Dato de: censo oficial (sin revisar)",
    "Potencia que muestra la app: 110 kW", "Cargadores que muestra la app: 3", "Precio que muestra la app: ≈ 0,65 €/kWh (Tarjeta Toyota Go)", "Fecha: 2026-11-28",
  ]);
  for (const f of ["Fecha de tu carga:", "¿Funcionó? (sí / no / a medias):", "Cargadores funcionando / averiados:", "Potencia máxima que recibió tu coche (kW) y modelo de coche:",
    "De qué % a qué % cargaste y cuántos minutos:", "Precio pagado (€/kWh o total) y cómo pagaste:", "¿Esperaste turno? ¿Cuánto?:", "Otros (horario, acceso, servicios, cable corto…):"]) {
    assert.ok(lineas.includes(f), f);
  }
  assert.ok(!cuerpo.includes(NB), "sin espacios duros");
  // una revisada, sin «≈»
  const rev = desmontar(correoCargador({ cargador: { id: "tesla-barakaldo", nombre: "Barakaldo", operador: "Tesla", lat: 43.29, lon: -3.0, potenciaKw: 250, tomasCc: 16 }, precio: 0.52, pago: "tesla_app", fecha: "2026-11-28" })).cuerpo;
  assert.match(rev, /Dato de: lista revisada/);
  assert.match(rev, /Precio que muestra la app: 0,52 €\/kWh \(App de Tesla\)/);
  // privacidad: aunque el cargador viniera con más cosas, solo salen sus datos; ni origen, destino ni favoritos
  const sucio = { ...cargador, origen: "Mi casa, Calle Secreta 1", destino: "Cadiz Plaza", favoritos: ["Casa"], viaje: { soc0: 95 } };
  const c2 = desmontar(correoCargador({ cargador: sucio, precio: 0.65, pago: "directo", aprox: true, fecha: "2026-11-28" })).cuerpo;
  for (const x of ["Secreta", "Cadiz", "Casa", "soc0", "viaje", "Moyúa"]) assert.ok(!c2.includes(x), x);
  // sin precio ni datos: no revienta
  assert.match(desmontar(correoCargador({ cargador: { id: "x", nombre: "Y" }, pago: "directo", fecha: "2026-11-28" })).cuerpo, /Potencia que muestra la app: sin dato/);
});

test("«Proponer un cargador que falta» (pie) y la frase de privacidad; las paradas y las alternativas llevan el enlace", () => {
  const html = readFileSync(join(raiz, "index.html"), "utf8");
  const m = /<a href="(mailto:[^"]+)">([^<]+)<\/a>/.exec(html);
  assert.ok(m, "hay un enlace mailto en el pie");
  assert.equal(m[2], "Proponer un cargador que falta");
  assert.equal(m[2], TEXTO_PROPONER);
  assert.equal(m[1].replaceAll("&amp;", "&"), correoPropuesta());
  const { para, asunto, cuerpo } = desmontar(correoPropuesta());
  assert.equal(para, "developer@zeanuri.com");
  assert.equal(asunto, "Calculadora de Consumo: proponer un cargador");
  assert.deepEqual(cuerpo.split("\n").filter((l) => l.endsWith(":")), ["Nombre del sitio:", "Dirección o enlace de mapa:", "Operador:", "Potencia (kW):", "Número de cargadores:", "Precio (si lo sabes):"]);
  const texto = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.ok(texto.includes("Lo que cuentas se envía por tu correo; solo lleva los datos del cargador y lo que escribas."));
  assert.equal(FRASE_PRIVACIDAD_AVISOS, "Lo que cuentas se envía por tu correo; solo lleva los datos del cargador y lo que escribas.");
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  assert.equal(TEXTO_INFORMAR, "Contar cómo funciona este cargador");
  assert.match(app, /enlaceInforme\(estadoPlan\[t\.id\]\.paradas\[i\]\.cargador/);
  assert.match(app, /enlaceInforme\(a\.cargador, a\.precio, a\.precioAprox\)/);
});
