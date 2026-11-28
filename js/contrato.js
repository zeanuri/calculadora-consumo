// Constantes compartidas de la Calculadora de Consumo. Solo las cambia el principal (ver docs/CONTRATO.md).

export const TRAMO_M = 250;

// Mínimo de autonomía WLTP para entrar en el listado de coches (decisión del usuario, 28-nov-2026): por debajo, el coche no puede usar la app.
export const AUTONOMIA_MIN_WLTP_KM = 250;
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

// Carga (parte 2, decisiones del usuario, 28-nov): ver docs/CONTRATO.md § Carga (parte 2)
export const RADIO_CARGADOR_KM = 3;     // un cargador es candidato si está a ≤ 3 km en línea recta del centro de algún tramo
export const POTENCIA_MIN_KW = 50; // usuario, 28-nov: nunca un cargador de menos de 50 kW (sin dato de potencia, fuera); es el mínimo por defecto y el suelo
// «Potencia mínima del cargador» del plan (usuario, 28-nov): el usuario puede subir el mínimo a uno de estos escalones (niveles fijados por el usuario a la vista del censo)
export const POTENCIAS_MIN = [50, 100, 150, 200, 300];
export const RADIO_CARGA_DESTINO_KM = 10; // la carga en el destino (primera parada de la vuelta) admite cargadores a ≤ 10 km del destino
export const FACTOR_DESVIO = 1.3;       // km de desvío = 2 × FACTOR_DESVIO × distancia en línea recta
export const V_DESVIO_KMH = 40;         // velocidad del desvío
export const PENALIZACION_PARADA_MIN = 20; // usuario, 28-nov («Bilbao-Madrid 2 paradas ni hablar»): al ELEGIR el plan, cada parada cuenta 20 min (los 10 de gestión que se muestran + 10 de preferir menos paradas)
export const MIN_POR_PARADA = 10;       // penalización fija por parada, en minutos (aparcar, enchufar, pagar; decisión del usuario, 28-nov: 10)
export const MARGEN_EMPATE_MIN = 5;     // dos planes a ±5 min o menos están empatados: gana el de menos paradas del censo (más de la lista revisada)
export const TOPE_CARGA = 80;           // no se carga por encima de este % (salvo que ningún plan quepa; entonces 100)
export const EFICIENCIA_CARGA = 0.95;   // a la batería llega el 95 % de lo que entrega el cargador
export const MAX_PARADAS = 8;           // tope de paradas que busca el planificador (no es decisión del usuario)

// Formas de pago («Cómo pagas»): son las claves de `precios` de datos/cargadores.json. Por defecto, la tarjeta Toyota Go.
// «directo» = pago directo en el cargador (sin tarjeta Toyota): va la primera en el selector; el valor por defecto sigue siendo la tarjeta Toyota Go.
export const PAGOS = ["directo", "toyota_go", "toyota_active", "toyota_activeplus", "zunder_app", "tesla_app"];
export const PAGO_DEFECTO = "toyota_go";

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
