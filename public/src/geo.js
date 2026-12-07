// Geografía: zonas del Valle de Aburrá, distancias y georreferenciación de imágenes.

export const MEDELLIN = { lat: 6.2476, lon: -75.5658 };

// Zonas = las mismas del pronóstico WRF de SIATA (clave → endpoint wrf*).
export const ZONAS = {
  MedellinCentro:    { nombre: 'Medellín Centro',    wrf: 'wrfmedCentro',    lat: 6.2476, lon: -75.5658 },
  MedellinOriente:   { nombre: 'Medellín Oriente (Santa Elena)', wrf: 'wrfmedOriente', lat: 6.2100, lon: -75.5000 },
  MedellinOccidente: { nombre: 'Medellín Occidente', wrf: 'wrfmedOccidente', lat: 6.2700, lon: -75.6300 },
  Palmitas:          { nombre: 'Palmitas',           wrf: 'wrfpalmitas',     lat: 6.3400, lon: -75.6900 },
  Bello:             { nombre: 'Bello',              wrf: 'wrfbello',        lat: 6.3360, lon: -75.5580 },
  Copacabana:        { nombre: 'Copacabana',         wrf: 'wrfcopacabana',   lat: 6.3480, lon: -75.5090 },
  Girardota:         { nombre: 'Girardota',          wrf: 'wrfgirardota',    lat: 6.3780, lon: -75.4450 },
  Barbosa:           { nombre: 'Barbosa',            wrf: 'wrfbarbosa',      lat: 6.4380, lon: -75.3330 },
  Itagui:            { nombre: 'Itagüí',             wrf: 'wrfitagui',       lat: 6.1720, lon: -75.6110 },
  Envigado:          { nombre: 'Envigado',           wrf: 'wrfenvigado',     lat: 6.1710, lon: -75.5870 },
  Sabaneta:          { nombre: 'Sabaneta',           wrf: 'wrfsabaneta',     lat: 6.1510, lon: -75.6160 },
  'La Estrella':     { nombre: 'La Estrella',        wrf: 'wrflaestrella',   lat: 6.1580, lon: -75.6430 },
  Caldas:            { nombre: 'Caldas',             wrf: 'wrfcaldas',       lat: 6.0910, lon: -75.6350 },
};

// Municipios del Valle de Aburrá (para filtrar pluviómetros "del valle").
export const MUNICIPIOS_VALLE = new Set([
  'medellin', 'bello', 'itagui', 'envigado', 'sabaneta', 'la estrella',
  'caldas', 'copacabana', 'girardota', 'barbosa',
]);

export const normalize = (s = '') =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export function distanceKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const SECTORES = ['norte', 'nororiente', 'oriente', 'suroriente', 'sur', 'suroccidente', 'occidente', 'noroccidente'];

/** Sector cardinal (8 rumbos) de `b` visto desde `a`. */
export function sector(a, b) {
  const y = b.lat - a.lat;
  const x = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  const deg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360; // 0 = norte, horario
  return SECTORES[Math.round(deg / 45) % 8];
}

// Leaflet ubica un imageOverlay estirándolo entre las esquinas proyectadas (Web Mercator),
// así que la fila de un píxel es lineal en Y-Mercator, no en latitud.
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const invMercY = (y) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

/**
 * Devuelve un objeto para convertir píxel ↔ lat/lon de una imagen georreferenciada
 * con bounds de Leaflet [[latSur, lonOeste], [latNorte, lonEste]].
 */
export function imageGeoref(bounds, width, height) {
  const [[south, west], [north, east]] = bounds;
  const yN = mercY(north);
  const yS = mercY(south);
  return {
    toLatLon(px, py) {
      const lon = west + ((px + 0.5) / width) * (east - west);
      const lat = invMercY(yN - ((py + 0.5) / height) * (yN - yS));
      return { lat, lon };
    },
    toPixel(lat, lon) {
      return {
        x: ((lon - west) / (east - west)) * width,
        y: ((yN - mercY(lat)) / (yN - yS)) * height,
      };
    },
    /** km aproximados por píxel (horizontal) en una latitud. */
    kmPerPixel(lat) {
      return ((east - west) / width) * 111.32 * Math.cos((lat * Math.PI) / 180);
    },
  };
}

// ───────────────────────── Ubicación libre (GPS / destino) ─────────────────────────

/** Municipio (nombre con tildes) al que pertenece cada zona de pronóstico. */
export const MUNICIPIO_ZONA = {
  MedellinCentro: 'Medellín', MedellinOriente: 'Medellín', MedellinOccidente: 'Medellín', Palmitas: 'Medellín',
  Bello: 'Bello', Copacabana: 'Copacabana', Girardota: 'Girardota', Barbosa: 'Barbosa',
  Itagui: 'Itagüí', Envigado: 'Envigado', Sabaneta: 'Sabaneta', 'La Estrella': 'La Estrella', Caldas: 'Caldas',
};

/** Caja del Valle de Aburrá: fuera de ella no hay datos útiles de SIATA. */
export const BBOX_VALLE = { minLat: 6.0, maxLat: 6.5, minLon: -75.75, maxLon: -75.25 };

export const enValle = ({ lat, lon }) =>
  lat >= BBOX_VALLE.minLat && lat <= BBOX_VALLE.maxLat && lon >= BBOX_VALLE.minLon && lon <= BBOX_VALLE.maxLon;

/** Clave de la zona de pronóstico más cercana a un punto. */
export function zonaMasCercana(p) {
  let best = 'MedellinCentro', dmin = Infinity;
  for (const [k, z] of Object.entries(ZONAS)) {
    const d = distanceKm(p, z);
    if (d < dmin) { dmin = d; best = k; }
  }
  return best;
}

/** Líneas del Metro (y Metroplús/cables) que sirven a cada municipio. */
export const LINEAS_MUNICIPIO = {
  'Bello': ['A'],
  'Medellín': ['A', 'B', 'H', 'J', 'K', 'L', 'M', 'P', 'T', '1', '2', 'O'],
  'Itagüí': ['A'], 'Envigado': ['A'], 'Sabaneta': ['A'], 'La Estrella': ['A'],
  'Barbosa': [], 'Girardota': [], 'Copacabana': [], 'Caldas': [],
};

// Puntos de referencia para saber el municipio de un punto con más detalle que la zona WRF más
// cercana (p. ej. El Poblado queda más cerca del centro de la zona Envigado que del de Medellín Centro).
const REFERENCIAS_MUNICIPIO = [
  ...Object.entries(ZONAS).map(([k, z]) => [MUNICIPIO_ZONA[k], z.lat, z.lon]),
  ['Medellín', 6.2088, -75.5670], // El Poblado
  ['Medellín', 6.1990, -75.5590], // El Poblado sur (Los Balsos)
  ['Medellín', 6.2150, -75.5870], // Guayabal
  ['Medellín', 6.2310, -75.6040], // Belén
  ['Medellín', 6.2450, -75.5950], // Laureles
  ['Medellín', 6.2800, -75.5950], // Robledo
  ['Medellín', 6.2950, -75.5700], // Castilla
  ['Medellín', 6.2820, -75.5580], // Aranjuez
  ['Medellín', 6.2700, -75.5480], // Manrique
  ['Medellín', 6.2200, -75.6300], // Altavista
  ['Medellín', 6.1850, -75.6550], // San Antonio de Prado
  ['Envigado', 6.1880, -75.5800], // Zúñiga
  ['Envigado', 6.1600, -75.5700], // Envigado oriente
  ['Itagüí', 6.1850, -75.6050], // Itagüí norte (Ditaires)
  ['Bello', 6.3380, -75.5450], // Niquía
  ['Bello', 6.3200, -75.5700], // Bello sur
];

/** Municipio (con tildes) más probable para un punto del valle. */
export function municipioDe(p) {
  let best = 'Medellín', dmin = Infinity;
  for (const [m, lat, lon] of REFERENCIAS_MUNICIPIO) {
    const d = distanceKm(p, { lat, lon });
    if (d < dmin) { dmin = d; best = m; }
  }
  return best;
}
