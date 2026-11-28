// Graba respuestas REALES de Open-Meteo para las pruebas de meteo.js (una vez; no forma parte de `node --test`).
// Uso:  node tests/grabar_meteo.mjs
// Puntos públicos entre Bilbao y Burgos (nunca la casa de nadie). Las URLs salen de los mismos constructores
// que usa el módulo, para que lo grabado sea lo que el módulo pide.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { urlPrevision, urlArchivo } from "../js/meteo.js";

const PUNTOS = [
  { lat: 43.26, lon: -2.93 }, // Bilbao, centro
  { lat: 42.99, lon: -3.0 }, //  Orduña
  { lat: 42.69, lon: -2.95 }, // Miranda de Ebro
  { lat: 42.34, lon: -3.7 }, //  Burgos, catedral
];
const BILBAO = [PUNTOS[0]];

const destino = (nombre) => fileURLToPath(new URL(`./grabadas/${nombre}`, import.meta.url));

async function grabar(nombre, url, ubic) {
  const t = Date.now();
  let res = await fetch(url);
  for (let i = 0; i < 3 && res.status === 429; i++) { // límite por minuto: esperar a que se libere
    console.log("429, espero 65 s…");
    await new Promise((r) => setTimeout(r, 65_000));
    res = await fetch(url);
  }
  if (!res.ok) throw new Error(`${nombre}: HTTP ${res.status} ${await res.text()}`);
  const respuesta = await res.json();
  const doc = { grabadoMs: t, nota: "Respuesta real de Open-Meteo con timeformat=unixtime", url, ubicaciones: ubic, respuesta };
  writeFileSync(destino(nombre), JSON.stringify(doc) + "\n");
  console.log("grabado", nombre, url.length, "caracteres de URL");
}

// 1) previsión de 16 días de los 4 puntos
await grabar("meteo_prevision.json", urlPrevision(PUNTOS), PUNTOS);
await new Promise((r) => setTimeout(r, 1500));

// 2) archivo de un año (d0 = 10-dic-2025; el módulo pide d0-1 … d0+2)
await grabar("meteo_archivo_2025-12-10.json", urlArchivo(PUNTOS, "2025-12-09", "2025-12-12"), PUNTOS);
await new Promise((r) => setTimeout(r, 1500));

// 3) y 4) los dos días de cambio de hora de 2025, un punto: la API etiqueta con desfase fijo
await grabar("meteo_archivo_cambio_primavera_2025-03-30.json", urlArchivo(BILBAO, "2025-03-29", "2025-04-01"), BILBAO);
await new Promise((r) => setTimeout(r, 1500));
await grabar("meteo_archivo_cambio_otono_2025-10-26.json", urlArchivo(BILBAO, "2025-10-25", "2025-10-28"), BILBAO);
