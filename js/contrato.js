// Constantes compartidas de la Calculadora de Consumo. Solo las cambia el principal (ver docs/CONTRATO.md).

export const TRAMO_M = 250;
export const PREFIJO = "calcConsumo:";
export const ZONA = "Europe/Madrid";
export const DIAS_PREVISION = 15;

// Límite cuando Valhalla no da dato, por clase de vía (km/h)
export const LIMITE_SIN_DATO = { autopista: 120, nacional: 90, urbana: 50 };

// Escenario adverso (decisión del usuario, 27-nov): −5 °C y +10 km/h de viento de cara a la vez
export const ADVERSO = { dT: -5, dVientoKmh: 10 };

// Margen en ruta (decisión del usuario, 28-nov): en ningún punto del trayecto, llegada incluida, la batería baja de este %.
// El «llegar con al menos» del usuario (minimo) se exige solo al llegar al destino.
export const MARGEN_RUTA = 10;

// Privacidad (decisión del usuario, 27-nov): ~100 m en los extremos
export const DECIMALES_EXTREMOS = 3;
export const DECIMALES_RUTA = 4;
export const DECIMALES_METEO = 2;
export const ZONA_EXTREMOS_M = 2000;

export const URL = {
  valhalla: "https://valhalla1.openstreetmap.de",
  altitud: "https://api.open-meteo.com/v1/elevation",
  prevision: "https://api.open-meteo.com/v1/forecast",
  archivo: "https://archive-api.open-meteo.com/v1/archive",
  photon: "https://photon.komoot.io/api/",
  nominatim: "https://nominatim.openstreetmap.org/search",
};

// Redondeo al par, como round() de Python (para comparar con el prototipo)
export function redondeo(x, n = 0) {
  const f = 10 ** n;
  const y = x * f;
  const r = Math.round(y);
  const empate = Math.abs(y % 1) === 0.5;
  return (empate && r % 2 !== 0 ? r - 1 : r) / f;
}

// Texto de coordenada con n decimales, sin ceros de cola raros
export function coord(x, n) {
  return redondeo(x, n).toFixed(n);
}
