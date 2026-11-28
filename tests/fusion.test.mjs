// Pruebas de la ficha «Mi coche» (28-nov): juntar versiones casi iguales del mismo modelo (tools/matriculaciones.mjs), años de venta en la etiqueta, el año antes que la versión
// y el mapa de ids viejos a nuevos. Sin red.
//   node --test tests/fusion.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { fusionarGrupos, comprobarIdsFusionados, versionesPorModelo, maxVersionesEnUnAnio, filaPublica, idsRepetidos, TOLERANCIA_FUSION } from "../tools/matriculaciones.mjs";
import { indexarVehiculos, idGrupo, grupoDeFicha, textoAnios, etiquetaTecnica } from "../js/coches.js";
import { validarCoche, cocheDefecto, leerCoche, guardadoDeCoche } from "../js/coche.js";
import { AUTONOMIA_MIN_WLTP_KM } from "../js/contrato.js";
import { parametros } from "../js/motor.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));
const P = parametros(leer("datos/vehiculo.json"));

const g = (modelo, kw, km, wh, extra = {}) => ({ marca: "Marca", modelo, kw, km, wh, anios: [2024], n: 10, ...extra });

// ------------------------------------------------------------------------------------------------ juntar versiones casi iguales

test("juntar: misma tracción, consumo y autonomía a menos del 3 %; la potencia de la DGT no cuenta; cifra más desfavorable, años en unión, unidades en suma", () => {
  assert.equal(TOLERANCIA_FUSION, 0.03);
  const r = fusionarGrupos([
    g("Uno", 150, 400, 150, { n: 100, anios: [2022, 2023] }),
    g("Uno", 210, 410, 152, { n: 30, anios: [2024] }),   // otra potencia, a un 2,5 % de autonomía y 1,3 % de consumo
    g("Uno", 80, 405, 148, { n: 5, anios: [2025] }),     // otra potencia más
  ]);
  assert.equal(r.grupos.length, 1);
  const j = r.grupos[0];
  assert.deepEqual([j.km, j.kmMax, j.wh, j.n, j.anios], [400, 410, 152, 135, [2022, 2023, 2024, 2025]], "la autonomía MENOR, el consumo MAYOR");
  assert.deepEqual([j.kw, j.kwRango], [150, [80, 210]], "la potencia del miembro con más matriculaciones, y el rango");
  assert.deepEqual([r.antes, r.despues, r.juntados.length], [3, 1, 1]);
  assert.equal(etiquetaTecnica(j), "400–410 km", "con rango de kW la etiqueta no enseña los kW; con rango de autonomía, el intervalo");
  assert.ok(!("origen" in j) && !("bateriaKwh" in j));
});

test("juntar: fuera del margen (autonomía o consumo), con tracción distinta o con otro modelo, no se junta; dentro del margen justo, sí", () => {
  // la autonomía a más del 3 %: 412 / 400 = 3 % justo entra; 413 no
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 412, 150)]).grupos.length, 1, "3 % justo entra");
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 413, 150)]).grupos.length, 2, "más del 3 %");
  // el consumo a más del 3 %
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 400, 154)]).grupos.length, 1);
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 400, 155)]).grupos.length, 2);
  // la tracción: distinta no, las dos sin tracción conocida sí, una conocida y otra no, no
  assert.equal(fusionarGrupos([g("A", 100, 400, 150, { traccion: "4x2" }), g("A", 100, 400, 150, { traccion: "4x4" })]).grupos.length, 2);
  assert.equal(fusionarGrupos([g("A", 100, 400, 150, { traccion: "4x4" }), g("A", 100, 405, 150, { traccion: "4x4" })]).grupos.length, 1);
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 405, 150)]).grupos.length, 1);
  assert.equal(fusionarGrupos([g("A", 100, 400, 150, { traccion: "4x4" }), g("A", 100, 405, 150)]).grupos.length, 2);
  // otro modelo u otra marca: nunca
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("B", 100, 400, 150)]).grupos.length, 2);
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), { ...g("A", 100, 400, 150), marca: "Otra" }]).grupos.length, 2);
  // la misma potencia no obliga a juntar: la potencia ni junta ni separa
  assert.equal(fusionarGrupos([g("A", 100, 400, 150), g("A", 100, 500, 150)]).grupos.length, 2);
});

test("juntar no encadena: A~B y B~C pero A no es C no dan un grupo de tres (enlace completo)", () => {
  const A = g("Enc", 100, 400, 150, { n: 50 }), B = g("Enc", 100, 410, 150, { n: 40 }), C = g("Enc", 100, 421, 150, { n: 30 });
  // A–B: 2,5 %; B–C: 2,7 %; A–C: 5,3 %
  const r = fusionarGrupos([A, B, C]);
  assert.equal(r.grupos.length, 2);
  assert.deepEqual(r.juntados.map((j) => j.miembros.length), [2]);
  assert.deepEqual(r.grupos.map((x) => x.n).sort((a, b) => a - b), [30, 90], "A y B juntos; C aparte");
  // el resultado no depende del orden de entrada
  assert.deepEqual(fusionarGrupos([C, A, B]).grupos.map((x) => x.n).sort((a, b) => a - b), [30, 90]);
});

test("juntar: los de nombre propio y los completados a mano con la cifra del fabricante no se tocan", () => {
  const propios = [g("C", 167, 605, 134, { n: 300, origen: "propio", version: "Electric 250", bateriaKwh: 72, cargaMaxKw: 150 }), g("C", 167, 610, 135, { n: 20 })];
  const r = fusionarGrupos(propios);
  assert.equal(r.grupos.length, 2, "un grupo de nombre propio no se junta con uno casi igual");
  assert.ok(r.grupos.includes(propios[0]) && r.grupos.includes(propios[1]), "los mismos objetos, intactos");
  const mano = [g("D", 100, 400, 150, { fuenteWltp: "https://fabricante.example/" }), g("D", 100, 402, 150)];
  assert.equal(fusionarGrupos(mano).grupos.length, 2);
  // y entre sí tampoco
  assert.equal(fusionarGrupos([g("E", 1, 400, 150, { origen: "propio" }), g("E", 1, 400, 150, { origen: "propio", kw: 2 })]).grupos.length, 2);
});

test("juntar: batería y carga, cada una la menor si coinciden todos los miembros que tienen el dato; si discrepan, sin dato", () => {
  const con = (b, c) => g("Bat", 100, 400, 150, { origen: "openev", ...(b != null ? { bateriaKwh: b } : {}), ...(c != null ? { cargaMaxKw: c } : {}) });
  const iguales = fusionarGrupos([con(60, 100), { ...con(60.4, 100), km: 405 }]).grupos[0];
  assert.deepEqual([iguales.bateriaKwh, iguales.cargaMaxKw, iguales.origen], [60, 100, "openev"]);
  const cargaDistinta = fusionarGrupos([con(60, 100), { ...con(60, 150), km: 405 }]).grupos[0];
  assert.deepEqual([cargaDistinta.bateriaKwh, cargaDistinta.cargaMaxKw], [60, undefined], "la batería coincide, la carga no");
  const bateriaDistinta = fusionarGrupos([con(60, 100), { ...con(77, 100), km: 405 }]).grupos[0];
  assert.deepEqual([bateriaDistinta.bateriaKwh, bateriaDistinta.cargaMaxKw, bateriaDistinta.origen], [undefined, 100, "openev"], "la carga coincide, la batería no");
  const nadaComun = fusionarGrupos([con(60, 100), { ...con(77, 150), km: 405 }]).grupos[0];
  assert.deepEqual([nadaComun.bateriaKwh, nadaComun.cargaMaxKw, nadaComun.origen], [undefined, undefined, undefined]);
  const unoSinDato = fusionarGrupos([con(60, 100), g("Bat", 100, 405, 150, { n: 5 })]).grupos[0];
  assert.deepEqual([unoSinDato.bateriaKwh, unoSinDato.cargaMaxKw, unoSinDato.origen], [60, 100, "openev"], "el miembro sin dato no impide darlo");
  const soloCarga = fusionarGrupos([con(null, 100), { ...con(null, 100), km: 405 }]).grupos[0];
  assert.deepEqual([soloCarga.bateriaKwh, soloCarga.cargaMaxKw, soloCarga.origen], [undefined, 100, "openev"]);
  const nadie = fusionarGrupos([g("Bat", 100, 400, 150), g("Bat", 100, 405, 150, { n: 5 })]).grupos[0];
  assert.deepEqual([nadie.bateriaKwh, nadie.cargaMaxKw, nadie.origen], [undefined, undefined, undefined]);
});

test("juntar: el mapa de ids viejos a nuevos; ninguna clave es un id vivo; todo valor lo es; se detecta una incoherencia", () => {
  const r = fusionarGrupos([g("Ids", 150, 400, 150, { n: 100 }), g("Ids", 210, 410, 152, { n: 30 }), g("Otro", 100, 400, 150)]);
  const nuevo = idGrupo(r.grupos.find((x) => x.modelo === "Ids"));
  assert.equal(nuevo, "marca-ids-150-400-152");
  assert.deepEqual(r.idsFusionados, { "marca-ids-150-400-150": nuevo, "marca-ids-210-410-152": nuevo });
  assert.deepEqual(comprobarIdsFusionados(r.grupos, r.idsFusionados), []);
  assert.deepEqual(idsRepetidos(r.grupos), []);
  // incoherencias
  assert.equal(comprobarIdsFusionados(r.grupos, { [nuevo]: nuevo }).length, 2, "clave viva y apunta a sí mismo");
  assert.equal(comprobarIdsFusionados(r.grupos, { x: "marca-no-existe-1-1-1" }).length, 1);
  // un id viejo que es el de otro grupo vivo no se guarda (manda el vivo) y se cuenta
  // el grupo juntado A+B tiene el id «…-100-400-152», que es también el id viejo de D (otra tracción, que se junta con E y pasa a «…-100-400-153»)
  const choque = fusionarGrupos([g("Ch", 100, 400, 150, { n: 100 }), g("Ch", 100, 410, 152, { n: 90 }), g("Ch", 100, 400, 152, { n: 50, traccion: "4x4" }), g("Ch", 100, 405, 153, { n: 40, traccion: "4x4" })]);
  assert.equal(choque.grupos.length, 2);
  assert.equal(choque.colisiones, 1);
  assert.equal(choque.idsFusionados["marca-ch-100-400-152"], undefined, "el id vivo manda; el viejo no se guarda");
  assert.deepEqual(idsRepetidos(choque.grupos), []);
  assert.deepEqual(comprobarIdsFusionados(choque.grupos, choque.idsFusionados), []);
});

test("juntar: versiones por modelo, año con más versiones y la fila pública con los campos del grupo juntado", () => {
  const gs = [g("M", 1, 400, 150, { anios: [2021, 2022] }), g("M", 1, 500, 150, { anios: [2022] }), g("N", 1, 400, 150)];
  assert.deepEqual(versionesPorModelo(gs).map((o) => [o.nombre, o.versiones]), [["Marca M", 2], ["Marca N", 1]]);
  assert.deepEqual(maxVersionesEnUnAnio(gs, "Marca", "M"), { anio: 2022, versiones: 2 });
  assert.deepEqual(maxVersionesEnUnAnio(gs, "Marca", "Z"), { anio: null, versiones: 0 });
  const j = fusionarGrupos([g("Fp", 100, 400, 150), g("Fp", 120, 410, 150)]).grupos[0];
  assert.deepEqual([filaPublica(j).kmMax, filaPublica(j).kwRango], [410, [100, 120]]);
  assert.ok(!("kmMax" in filaPublica(g("Fp", 1, 400, 150))) && !("kwRango" in filaPublica(g("Fp", 1, 400, 150))));
});

// ------------------------------------------------------------------------------------------------ años de venta y año antes que versión

test("años de venta: «2021–2023», «2021», «desde 2026» si el último año es el último con datos", () => {
  assert.equal(textoAnios([2021, 2022, 2023], 2026), "2021–2023");
  assert.equal(textoAnios([2021], 2026), "2021");
  assert.equal(textoAnios([2026], 2026), "desde 2026");
  assert.equal(textoAnios([2024, 2025, 2026], 2026), "desde 2024");
  assert.equal(textoAnios([2021, 2023], 2026), "2021–2023");
  assert.equal(textoAnios([2024, 2025, 2026], null), "2024–2026", "sin año final no se sabe si sigue a la venta");
  assert.equal(textoAnios([], 2026), "");
  assert.equal(textoAnios(undefined, 2026), "");
});

const LISTA = [
  { marca: "Toyota", modelo: "C-HR+", kw: 167, km: 605, wh: 134, anios: [2026], n: 3298, version: "Electric 250 · 77 kWh · 4x2", traccion: "4x2", origen: "propio", bateriaKwh: 72, cargaMaxKw: 150 },
  { marca: "Toyota", modelo: "C-HR+", kw: 167, km: 500, wh: 157, anios: [2025, 2026], n: 449, version: "Electric 350 AWD-i · 77 kWh · 4x4", traccion: "4x4", origen: "propio", bateriaKwh: 72, cargaMaxKw: 150 },
  { marca: "Tesla", modelo: "Model 3", kw: 208, km: 515, wh: 132, anios: [2021, 2022, 2023], n: 100 },
  { marca: "Tesla", modelo: "Model 3", kw: 235, km: 700, wh: 125, anios: [2023, 2024], n: 50, traccion: "4x2" },
  { marca: "Tesla", modelo: "Model 3", kw: 366, km: 600, wh: 147, anios: [2024, 2025], n: 40, kmMax: 615, kwRango: [208, 366] },
];
const indice = indexarVehiculos(LISTA, { anioFinal: 2026 });

test("el año antes que la versión: el selector de año ofrece la unión de los años del modelo; la versión solo las que se matricularon ese año", () => {
  assert.deepEqual(indice.anios("Tesla", "Model 3"), [2025, 2024, 2023, 2022, 2021], "la unión, del más reciente al más antiguo");
  assert.deepEqual(indice.anios("Toyota", "C-HR+"), [2026, 2025]);
  assert.deepEqual(indice.anios("Tesla", "Nada"), []);
  assert.deepEqual(indice.versiones("Tesla", "Model 3", 2021).map((v) => v.grupo.km), [515]);
  assert.deepEqual(indice.versiones("Tesla", "Model 3", 2023).map((v) => v.grupo.km), [515, 700]);
  assert.deepEqual(indice.versiones("Tesla", "Model 3", "2024").map((v) => v.grupo.km), [700, 600], "el año puede venir como texto del selector");
  assert.deepEqual(indice.versiones("Tesla", "Model 3", 2019), []);
  assert.equal(indice.versiones("Tesla", "Model 3").length, 3, "sin año, todas");
  // cada versión, en el año elegido, es de un grupo con matriculaciones ese año
  for (const a of indice.anios("Tesla", "Model 3")) for (const v of indice.versiones("Tesla", "Model 3", a)) assert.ok(v.grupo.anios.includes(a));
});

test("etiquetas del selector de versión: con los años de venta; lo que se guarda en la ficha (etiqueta) no los lleva", () => {
  const chr = indice.versiones("Toyota", "C-HR+");
  assert.deepEqual(chr.map((v) => v.etiquetaAnios), ["Electric 350 AWD-i · 77 kWh · 4x4 · desde 2025", "Electric 250 · 77 kWh · 4x2 · desde 2026"]);
  assert.deepEqual(chr.map((v) => v.etiqueta), ["Electric 350 AWD-i · 77 kWh · 4x4", "Electric 250 · 77 kWh · 4x2"], "la versión de la ficha, sin años");
  const m3 = indice.versiones("Tesla", "Model 3");
  assert.deepEqual(m3.map((v) => v.etiquetaAnios), ["208 kW · 515 km · 2021–2023", "4x2 · 235 kW · 700 km · 2023–2024", "600–615 km · 2024–2025"]);
  assert.equal(etiquetaTecnica(LISTA[4]), "600–615 km");
});

test("la ficha guardada con el id de un grupo juntado se reconoce; manda el id vivo; sin mapa, no", () => {
  const vivo = { marca: "Tesla", modelo: "Model 3", kw: 366, km: 600, wh: 147, anios: [2024, 2025], n: 40 };
  const ids = { "tesla-model-3-366-605-145": idGrupo(vivo), "tesla-model-3-208-515-132": "tesla-model-3-9-9-9" };
  const con = indexarVehiculos([vivo, { marca: "Tesla", modelo: "Model 3", kw: 208, km: 515, wh: 132, anios: [2021], n: 9 }], { idsFusionados: ids });
  const ficha = (id, marca = "Tesla") => ({ marca, modelo: "Model 3", id });
  assert.equal(grupoDeFicha(con, ficha("tesla-model-3-366-605-145")).km, 600, "el id viejo cae en el grupo juntado");
  assert.equal(grupoDeFicha(con, ficha(idGrupo(vivo))).km, 600, "el id nuevo, directo");
  assert.equal(grupoDeFicha(con, ficha("tesla-model-3-208-515-132")).km, 515, "un id vivo manda sobre el mapa (aquí el mapa apuntaba a un id que no existe)");
  assert.equal(grupoDeFicha(con, ficha("tesla-model-3-366-605-145", "Kia")), null, "con otra marca no vale");
  assert.equal(grupoDeFicha(indexarVehiculos([vivo]), ficha("tesla-model-3-366-605-145")), null, "sin mapa, una ficha con un id que ya no existe no vale: sale la ficha vacía");
  assert.equal(con.grupo("tesla-model-3-366-605-145").km, 600);
});

// ------------------------------------------------------------------------------------------------ datos reales

test("datos reales tras juntar: ids viejos coherentes, nada por debajo de 250 km, WLTP completa, el C-HR+ y los completados a mano intactos, y todas las versiones se pueden guardar", () => {
  const j = leer("datos/vehiculos_es.json");
  const grupos = j.vehiculos;
  assert.equal(typeof j.idsFusionados, "object");
  assert.deepEqual(comprobarIdsFusionados(grupos, j.idsFusionados), []);
  assert.deepEqual(idsRepetidos(grupos), []);
  assert.ok(Object.keys(j.idsFusionados).length > 100, "se juntaron muchos grupos");
  assert.ok(grupos.every((v) => v.km >= AUTONOMIA_MIN_WLTP_KM && v.wh > 0), "el corte de 250 km y la WLTP completa siguen valiendo tras juntar");
  assert.ok(grupos.every((v) => v.kmMax == null || v.kmMax > v.km), "kmMax solo si hay otra autonomía mayor");
  assert.ok(grupos.every((v) => v.kwRango == null || (v.kwRango[0] < v.kwRango[1] && v.kw >= v.kwRango[0] && v.kw <= v.kwRango[1])));
  // las dos versiones del C-HR+ y los nueve completados a mano no se juntan con nada: cada uno es su grupo
  const chr = grupos.filter((v) => v.modelo === "C-HR+");
  assert.deepEqual(chr.map((v) => [v.km, v.wh, v.n]).sort(), [[500, 157, 449], [605, 134, 3298]], "las cifras del C-HR+ no cambian");
  assert.ok(chr.every((v) => v.kmMax == null && v.kwRango == null));
  const manuales = grupos.filter((v) => v.fuenteWltp);
  assert.equal(manuales.length, 9);
  assert.ok(manuales.every((v) => v.kmMax == null && v.kwRango == null));
  // cada id viejo lleva a un grupo de la misma marca y modelo
  const idx = indexarVehiculos(grupos, { idsFusionados: j.idsFusionados });
  for (const [viejo, nuevo] of Object.entries(j.idsFusionados)) {
    const dest = idx.grupo(nuevo);
    assert.ok(dest, nuevo);
    assert.equal(idx.grupo(viejo)?.id, nuevo);
  }
  // todas las versiones que se pueden elegir se pueden guardar (la etiqueta no pasa de 40 caracteres: la de los años no se guarda)
  let n = 0;
  for (const m of idx.marcas()) for (const mo of idx.modelos(m)) for (const v of idx.versiones(m, mo)) {
    const r = validarCoche({ marca: m, modelo: mo, version: v.etiqueta, anio: v.grupo.anios[0], id: v.id, bateriaKwh: 60, factor: 1, cargaMaxKw: 100 });
    assert.deepEqual(r.errores, [], `${m} ${mo}: ${v.etiqueta}`);
    n++;
  }
  assert.ok(n > 900);
  // y una ficha guardada con un id viejo vuelve a ser de un grupo vivo
  const [viejo] = Object.keys(j.idsFusionados);
  const nuevo = idx.grupo(j.idsFusionados[viejo]);
  assert.equal(grupoDeFicha(idx, { marca: nuevo.marca, modelo: nuevo.modelo, id: viejo })?.id, j.idsFusionados[viejo]);
});

test("datos reales: la herramienta dice en meta la tolerancia y el mapa; el informe cuenta antes y después", () => {
  const j = leer("datos/vehiculos_es.json");
  assert.match(j.fusion, /menos del 3 %/);
  const informe = readFileSync(join(raiz, "datos", "vehiculos_es_informe.txt"), "utf8");
  for (const t of ["Versiones casi iguales juntadas", "Grupos antes:", "Medida de la tolerancia", "(elegida)", "Los 10 modelos con más versiones, antes → después de juntar", "Tesla Model 3", "Con batería:"]) assert.ok(informe.includes(t), t);
  const m = /Grupos antes: ([\d.]+); después: ([\d.]+)/.exec(informe);
  assert.equal(Number(m[2].replace(".", "")), j.vehiculos.length);
});

test("la ficha de siempre se sigue leyendo igual: las fichas guardadas válidas (con id, año y versión) valen", () => {
  const d = cocheDefecto(P);
  const g2 = JSON.parse(JSON.stringify(guardadoDeCoche(d)));
  assert.deepEqual(leerCoche(g2, P), d);
  const antigua = { v: 1, marca: "Toyota", modelo: "C-HR+", version: "Electric 250 · 77 kWh · 4x2", anio: 2026, id: "toyota-c-hr-167-605-134", bateriaKwh: 72, factor: 1, cargaMaxKw: 150 };
  assert.deepEqual(leerCoche(antigua, P), d, "una ficha v1 (con factor escrito) se lee igual; su factor y su ajuste los fija la página con la lista");
});
