// Pruebas del ajuste por la experiencia del usuario (28-nov): el factor de consumo del coche es de solo lectura y el cálculo usa factor × ajuste (×0,75 a ×1,25 en saltos de 0,05).
// Sin red.   node --test tests/ajuste.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parametros } from "../js/motor.js";
import { AJUSTES, AJUSTE_DEFECTO, ajusteValido, factorUsado, ajusteDeFactorViejo, cocheDefecto, leerCoche, validarCoche, guardadoDeCoche, hayFicha, aplicarCoche, LIMITES } from "../js/coche.js";
import { conFactorDeLista, datosDeGrupo } from "../js/coches.js";
import { lineaCoche, textoCoche, correoCargador, NB } from "../js/vista.js";
import { leerArgumentos, cocheDeArgumentos, entradaDeArgumentos, ajusteDeArgumentos } from "../cli/calcular.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));
const P = parametros(leer("datos/vehiculo.json"));
const sn = (s) => s.replaceAll(NB, " ");

const FICHA = { marca: "Toyota", modelo: "C-HR+", version: "Electric 350 AWD-i · 77 kWh · 4x4", anio: 2026, id: "toyota-c-hr-167-500-157", bateriaKwh: 72, factor: 1.17, cargaMaxKw: 150 };

test("valores del ajuste: ×0,75 a ×1,25 en saltos de 0,05, 11 valores, ×1 es el de por defecto", () => {
  assert.deepEqual(AJUSTES, [0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25]);
  assert.equal(AJUSTE_DEFECTO, 1);
  assert.ok(AJUSTES.includes(AJUSTE_DEFECTO));
  for (const a of AJUSTES) assert.equal(ajusteValido(a), a);
  assert.equal(ajusteValido(0.75 + 0.05 * 4), 0.95, "el redondeo de coma flotante no lo descarta");
  for (const malo of [0.7, 0.97, 1.3, 0, -1, "0.95", null, undefined, NaN, Infinity]) assert.equal(ajusteValido(malo), null, String(malo));
  // el select de la página los pinta con esta lista
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  assert.match(app, /AJUSTES\.map\(\(a\) => h\("option", \{ value: String\(a\) \}, etiquetaAjuste\(a\)\)\)/);
  assert.match(app, /a === AJUSTE_DEFECTO \? "×1 \(sin ajuste\)" : `×\$\{a\.toFixed\(2\)\.replace\("\.", ","\)\}`/);
});

test("factor usado = factor del coche × ajuste, a 2 decimales y acotado a 0,5-2; con ×1 es el del coche", () => {
  assert.equal(factorUsado({ factor: 1.17, ajuste: 0.95 }), 1.11, "1,17 × 0,95 = 1,1115");
  assert.equal(factorUsado({ factor: 1.17, ajuste: 1.05 }), 1.23, "1,2285 se redondea a 1,23");
  assert.equal(factorUsado({ factor: 1.17 }), 1.17);
  assert.equal(factorUsado({ factor: 1.17, ajuste: 1 }), 1.17);
  assert.equal(factorUsado({ factor: 1, ajuste: 0.75 }), 0.75);
  assert.equal(factorUsado({ factor: 2, ajuste: 1.25 }), LIMITES.factor[1], "acotado a 2");
  assert.equal(factorUsado({ factor: 0.5, ajuste: 0.75 }), LIMITES.factor[0], "acotado a 0,5");
  assert.equal(factorUsado({ factor: 1.17, ajuste: 0.97 }), 1.17, "un ajuste que no es de la lista no cuenta");
  for (const f of [0.5, 0.97, 1, 1.17, 1.5, 2]) assert.equal(factorUsado({ factor: f, ajuste: 1 }), f, `con ×1 no cambia ${f}`);
});

test("la ficha guarda el ajuste solo si no es ×1; el nombre, los números y los parámetros del cálculo no cambian", () => {
  const sin = validarCoche({ ...FICHA });
  const con = validarCoche({ ...FICHA, ajuste: 0.95 });
  assert.deepEqual([sin.errores, con.errores], [[], []]);
  assert.ok(!("ajuste" in sin.coche) && con.coche.ajuste === 0.95);
  const { ajuste, ...resto } = con.coche;
  assert.deepEqual(resto, sin.coche, "solo cambia el ajuste");
  assert.equal(aplicarCoche(P, con.coche), aplicarCoche(P, sin.coche));
  assert.equal(validarCoche({ ...FICHA, ajuste: 1 }).coche.ajuste, undefined, "×1 no se guarda");
  // guardado y leído de vuelta (formato v 2)
  const g = JSON.parse(JSON.stringify(guardadoDeCoche(con.coche)));
  assert.equal(g.v, 2);
  assert.equal(g.ajuste, 0.95);
  assert.ok(!("ajuste" in guardadoDeCoche(sin.coche)));
  assert.equal(hayFicha(g), true);
  assert.deepEqual(leerCoche(g, P), con.coche);
  // un ajuste roto se lee como ×1; una ficha de antes (v 1) no tiene ajuste aunque lo lleve
  assert.equal(leerCoche({ ...g, ajuste: 0.97 }, P).ajuste, undefined);
  assert.equal(leerCoche({ ...g, v: 1 }, P).ajuste, undefined);
  // validar: un ajuste que no es de la lista es un error de su campo
  const mal = validarCoche({ ...FICHA, ajuste: 0.97 });
  assert.equal(mal.coche, null);
  assert.deepEqual(mal.errores.map((e) => e.campo), ["ajuste"]);
  assert.match(mal.errores[0].texto, /^Ajuste por tu experiencia: elige uno de la lista/);
});

test("fichas de antes con un factor escrito a mano: el factor del coche sale de la lista y el ajuste es factor guardado ÷ factor del coche si cae en la lista; si no, ×1", () => {
  assert.equal(ajusteDeFactorViejo(1.17, 1.17), 1);
  assert.equal(ajusteDeFactorViejo(1.1, 1.17), 0.95, "1,1 / 1,17 = 0,94 → ×0,95");
  assert.equal(ajusteDeFactorViejo(1, 1.17), 0.85, "1 / 1,17 = 0,855 → ×0,85");
  assert.equal(ajusteDeFactorViejo(1.25, 1.17), 1.05);
  assert.equal(ajusteDeFactorViejo(1.01, 1), 1, "casi igual: ×1");
  assert.equal(ajusteDeFactorViejo(3, 1), 1, "fuera de rango");
  assert.equal(ajusteDeFactorViejo(0.5, 1.17), 1, "0,43 queda fuera de la lista");
  for (const malo of [null, undefined, NaN, "1,1", 0]) assert.equal(ajusteDeFactorViejo(malo, 1.17), 1);
  assert.equal(ajusteDeFactorViejo(1.1, 0), 1);
  // con la lista: el grupo de 157 Wh/km tiene factor 1,17
  const grupo = { marca: "Toyota", modelo: "C-HR+", kw: 167, km: 500, wh: 157, anios: [2026], n: 449 };
  assert.equal(datosDeGrupo(grupo).factor, 1.17);
  const coche = leerCoche({ v: 1, ...FICHA, factor: 1.1 }, P);
  const migrado = conFactorDeLista(coche, { v: 1, factor: 1.1 }, grupo);
  assert.deepEqual([migrado.factor, migrado.ajuste], [1.17, 0.95], "el factor del coche se recalcula y el ajuste recoge la diferencia");
  assert.equal(factorUsado(migrado), 1.11);
  assert.equal(conFactorDeLista(leerCoche({ v: 1, ...FICHA, factor: 1.17 }, P), { v: 1, factor: 1.17 }, grupo).ajuste, undefined, "igual al del coche: sin ajuste");
  assert.equal(conFactorDeLista(leerCoche({ v: 1, ...FICHA, factor: 2 }, P), { v: 1, factor: 2 }, grupo).ajuste, undefined, "2 / 1,17 = 1,71: fuera, ×1");
  // una ficha nueva (v 2) conserva su ajuste y también recalcula el factor del coche desde la lista
  const nueva = leerCoche({ v: 2, ...FICHA, factor: 1.5, ajuste: 0.9 }, P);
  const n2 = conFactorDeLista(nueva, { v: 2, factor: 1.5, ajuste: 0.9 }, grupo);
  assert.deepEqual([n2.factor, n2.ajuste], [1.17, 0.9]);
  // un grupo sin consumo: la ficha queda como está
  assert.equal(conFactorDeLista(coche, { v: 1, factor: 1.1 }, { ...grupo, wh: null }), coche);
  // en la página: la migración se hace al cargar la lista
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  assert.match(app, /if \(hayCocheGuardado\) coche = conFactorDeLista\(coche, guardada, grupoGuardado\);/);
});

test("al cambiar de coche (otra versión) el ajuste vuelve a ×1; al cambiar el acabado o el año con la misma versión se conserva", () => {
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  // versión: ponerAjuste(AJUSTE_DEFECTO) antes de rellenar los números del grupo nuevo
  assert.match(app, /seleccion\.version\.addEventListener\("change", \(\) => \{[\s\S]*?ponerAjuste\(AJUSTE_DEFECTO\);[\s\S]*?decirOrigen\(g, \{ rellenar: true \}\)/);
  // marca y modelo: sin versión, números vacíos y ajuste ×1 (vaciarNumeros reinicia el ajuste)
  assert.match(app, /const vaciarNumeros = \(\) => \{[^}]*ponerAjuste\(AJUSTE_DEFECTO\); \};/);
  assert.match(app, /seleccion\.marca\.addEventListener\("change", \(\) => \{ poblarCadena\(\{ marca: seleccion\.marca\.value \}\); vaciarNumeros\(\)/);
  // año: si la versión elegida sigue siendo válida ese año, no se toca nada (ni números ni ajuste); si no, se vacía
  assert.match(app, /seleccion\.anio\.addEventListener\("change", \(\) => \{[\s\S]*?id: seleccion\.version\.value, acabado: acabado\.value[\s\S]*?if \(!grupoElegido\(\)\) \{ vaciarNumeros\(\); origenCoche\.hidden = true; \}/);
  // el acabado no toca el ajuste ni los números: solo se repuebla el select de acabado
  assert.ok(!/acabado\.addEventListener\("change"[^\n]*(ponerAjuste|vaciarNumeros)/.test(app));
  // cambiar solo el ajuste no es otro coche para el resultado en pantalla, pero sí cambia el cálculo: se descarta el resultado (la comparación incluye el ajuste y no el acabado)
  assert.match(app, /const sinAcabado = \(c\) => JSON\.stringify\(\{ \.\.\.c, acabado: undefined \}\);/);
});

test("la línea compacta dice el ajuste solo si lo hay; el resultado y el cálculo usan el factor final; el correo del cargador no lleva el ajuste", () => {
  const base = leerCoche({ v: 2, ...FICHA }, P);
  const con = { ...base, ajuste: 0.95 };
  assert.equal(sn(lineaCoche(base)), "Mi coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 2026 · 72 kWh · consumo 1,17 · carga hasta 150 kW");
  assert.equal(sn(lineaCoche(con)), "Mi coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 2026 · 72 kWh · consumo 1,17 × 0,95 · carga hasta 150 kW");
  assert.equal(sn(lineaCoche({ ...con, acabado: "Spirit" })), "Mi coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 (Spirit) 2026 · 72 kWh · consumo 1,17 × 0,95 · carga hasta 150 kW");
  // «Coche: …, consumo ×…» del resultado, con el factor final
  assert.equal(textoCoche({ coche: con.nombre, factorConsumo: factorUsado(con) }), "Coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 2026, consumo ×1,11.");
  assert.equal(textoCoche({ coche: base.nombre, factorConsumo: factorUsado(base) }), "Coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 2026, consumo ×1,17.");
  // el cálculo de la página usa el factor final
  assert.match(readFileSync(join(raiz, "js", "app.js"), "utf8"), /factorConsumo: coche \? factorUsado\(coche\) : 1,/);
  // el correo del cargador: idéntico con y sin ajuste (sigue solo el nombre y la carga máxima)
  const cargador = { id: "x", nombre: "Cargador X", operador: "Op", lat: 43.2, lon: -2.9, potenciaKw: 150, tomasCc: 4 };
  const cuerpo = (c) => decodeURIComponent(correoCargador({ cargador, precio: 0.6, pago: "directo", fecha: "2026-11-28", coche: c }).split("body=")[1]);
  assert.equal(cuerpo(con), cuerpo(base));
  assert.ok(!/ajuste|0,95|×/i.test(cuerpo(con)));
});

test("página: el factor es de solo lectura, el ajuste es un select con su ayuda y «Factor usado» sale solo con ajuste", () => {
  const html = readFileSync(join(raiz, "index.html"), "utf8");
  assert.match(html, /<label for="coche-factor">Factor de consumo de tu coche<\/label>\s*<input id="coche-factor" readonly /);
  assert.match(html, /<label for="coche-ajuste">Ajuste por tu experiencia<\/label>\s*<select id="coche-ajuste"/);
  assert.ok(html.includes("Si en tus viajes gastas menos de lo que dice la calculadora, baja el ajuste; si gastas más, súbelo. ×0,95 = un 5 % menos."));
  assert.match(html, /<p id="coche-factor-usado"[^>]*hidden><\/p>/);
  assert.ok(html.indexOf('id="coche-factor"') < html.indexOf('id="coche-ajuste"') && html.indexOf('id="coche-ajuste"') < html.indexOf('id="coche-factor-usado"'));
  const app = readFileSync(join(raiz, "js", "app.js"), "utf8");
  assert.ok(app.includes("`Factor usado: ${numeroCorto(f)} × ${numeroCorto(a)} = ${numeroCorto(factorUsado({ factor: f, ajuste: a }))}`"));
  assert.match(app, /textoFactorUsado\.hidden = !\(a !== AJUSTE_DEFECTO && Number\.isFinite\(f\)\)/);
  assert.match(app, /ajuste: ajusteElegido\(\),/);
});

test("CLI: --ajuste 0.95 multiplica el factor; se valida contra la lista; sin él o con 1 no cambia nada", () => {
  const base = ["--origen", "43.263,-2.935", "--destino", "42.340,-3.704", "--salida", "2026-12-01 08:00"];
  const entrada = (extra) => entradaDeArgumentos(leerArgumentos([...base, ...extra]));
  assert.equal(entrada(["--factor", "1.17", "--ajuste", "0.95"]).factorConsumo, 1.11);
  assert.equal(entrada(["--factor", "1,17", "--ajuste", "0,95"]).factorConsumo, 1.11, "con coma también");
  assert.equal(entrada(["--ajuste", "0.8"]).factorConsumo, 0.8, "sin --factor, el del C-HR+ (1)");
  assert.equal(entrada(["--factor", "1.5", "--ajuste", "1.25"]).factorConsumo, 1.88);
  assert.equal(entrada(["--factor", "2", "--ajuste", "1.25"]).factorConsumo, 2, "acotado a 2");
  // con ×1 (o sin --ajuste) la entrada es la de siempre
  assert.deepEqual(entrada(["--factor", "1.17", "--ajuste", "1"]), entrada(["--factor", "1.17"]));
  assert.equal(entrada([]).factorConsumo, 1);
  assert.equal(entrada(["--factor", "1.17"]).factorConsumo, 1.17);
  // validado
  for (const malo of ["0.97", "1.3", "0.7", "abc", "0"]) assert.throws(() => entrada(["--ajuste", malo]), /--ajuste/, malo);
  assert.equal(ajusteDeArgumentos({}), 1);
  assert.equal(ajusteDeArgumentos({ ajuste: "1.05" }), 1.05);
  assert.throws(() => ajusteDeArgumentos({ ajuste: "1.07" }), /no es uno de 0,75, 0,8, 0,85, 0,9, 0,95, 1, 1,05, 1,1, 1,15, 1,2, 1,25/);
  // la ficha de la CLI lleva el ajuste solo si no es ×1
  const a = (extra) => leerArgumentos([...base, ...extra]);
  assert.equal(cocheDeArgumentos(a(["--ajuste", "0.9"]), P).ajuste, 0.9);
  assert.ok(!("ajuste" in cocheDeArgumentos(a(["--ajuste", "1"]), P)));
  assert.ok(!("ajuste" in cocheDeArgumentos(a([]), P)));
  assert.deepEqual(cocheDeArgumentos(a([]), P), cocheDefecto(P), "sin flags, el C-HR+ de siempre");
});
