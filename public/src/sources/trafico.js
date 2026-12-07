// Tráfico en vías del Valle de Aburrá.
//
// Waze Live Map protege su API (/live-map/api/georss) con reCAPTCHA Enterprise: cualquier
// cliente automatizado (curl, fetch, navegador headless) recibe 403. Por eso aquí se usa la
// API oficial de TomTom Traffic (plan gratuito: 2.500 consultas/día) cuando el Worker tiene el
// secreto TOMTOM_API_KEY. El navegador nunca ve la clave: pide /up/tomtom/* y el Worker arma la URL.
// Sin clave, se entrega un estimado por hora pico (marcado como tal) + el enlace a Waze.

import { fetchJson, cached, bogotaNow, clamp } from '../util.js';

// Caja usada por el Worker para la consulta de incidentes.
export const BBOX_VALLE = { minLon: -75.72, minLat: 6.05, maxLon: -75.30, maxLat: 6.47 };

// Puntos sobre corredores principales (TomTom "pega" el punto al segmento vial más cercano).
export const CORREDORES = [
  { nombre: 'Autopista Norte (Bello)', lat: 6.3075, lon: -75.5655 },
  { nombre: 'Av. Regional (Centro)', lat: 6.2560, lon: -75.5765 },
  { nombre: 'Autopista Sur (Itagüí)', lat: 6.1850, lon: -75.5985 },
  { nombre: 'Av. El Poblado', lat: 6.2075, lon: -75.5695 },
  { nombre: 'Av. Las Vegas', lat: 6.1905, lon: -75.5790 },
  { nombre: 'Av. Las Palmas', lat: 6.2300, lon: -75.5545 },
  { nombre: 'Av. 80', lat: 6.2530, lon: -75.5975 },
  { nombre: 'Av. Oriental', lat: 6.2480, lon: -75.5655 },
  { nombre: 'Calle San Juan', lat: 6.2485, lon: -75.5860 },
  { nombre: 'Av. 33', lat: 6.2405, lon: -75.5830 },
];

// iconCategory de TomTom Incident Details v5
const CATEGORIAS = {
  0: 'Incidente', 1: 'Accidente', 2: 'Neblina', 3: 'Condición peligrosa', 4: 'Lluvia',
  5: 'Hielo', 6: 'Trancón', 7: 'Carril cerrado', 8: 'Vía cerrada', 9: 'Obras en la vía',
  10: 'Viento', 11: 'Inundación', 14: 'Vehículo varado',
};
const PESO_CAT = { 1: 4, 3: 2, 6: 2, 7: 2, 8: 5, 9: 1, 11: 5, 14: 2 };
const MAGNITUD = { 0: 'desconocida', 1: 'leve', 2: 'moderada', 3: 'grave', 4: 'vía cerrada' };

async function incidentesTomTom() {
  // El Worker consulta incidentDetails para la caja del Valle de Aburrá.
  const url = '/up/tomtom/incidentes';
  const json = await fetchJson(url);
  return (json.incidents || []).map((i) => {
    const p = i.properties || {};
    const coords = i.geometry?.coordinates;
    const first = Array.isArray(coords?.[0]) ? coords[0] : coords;
    return {
      tipo: CATEGORIAS[p.iconCategory] || 'Incidente',
      categoria: p.iconCategory,
      magnitud: MAGNITUD[p.magnitudeOfDelay] || 'desconocida',
      magnitudNum: p.magnitudeOfDelay ?? 0,
      descripcion: p.events?.map((e) => e.description).filter(Boolean).join(' · ') || '',
      desde: p.from || '',
      hasta: p.to || '',
      retrasoMin: p.delay ? Math.round(p.delay / 60) : null,
      longitudKm: p.length ? Math.round(p.length / 100) / 10 : null,
      lat: first?.[1], lon: first?.[0],
    };
  });
}

async function flujoTomTom() {
  const res = await Promise.all(
    CORREDORES.map(async (c) => {
      try {
        const url = `/up/tomtom/flujo?point=${c.lat},${c.lon}`;
        const { flowSegmentData: f } = await fetchJson(url);
        const ratio = f.freeFlowSpeed ? f.currentSpeed / f.freeFlowSpeed : 1;
        return {
          nombre: c.nombre,
          velocidad: f.currentSpeed,
          velocidadLibre: f.freeFlowSpeed,
          congestion: Math.round(clamp(1 - ratio, 0, 1) * 100), // %
          cerrada: !!f.roadClosure,
          confianza: f.confidence,
        };
      } catch (e) {
        return { nombre: c.nombre, error: e.message };
      }
    }),
  );
  return res;
}

const getTomTom = cached(10 * 60_000, async () => {
  const [incidentes, corredores] = await Promise.all([incidentesTomTom(), flujoTomTom()]);
  const validos = corredores.filter((c) => !c.error);
  if (!validos.length && !incidentes.length) throw new Error('TomTom no devolvió datos (¿clave inválida?)');

  const congestionProm = validos.length ? validos.reduce((a, c) => a + c.congestion, 0) / validos.length : 0;
  const pesoIncidentes = incidentes.reduce((a, i) => a + (PESO_CAT[i.categoria] || 1) * (1 + Math.min(i.magnitudNum, 3) / 3), 0);
  const cerrados = validos.filter((c) => c.cerrada).length;

  // ~40% de congestión media en corredores ≈ ciudad muy trancada.
  const score = Math.round(clamp(congestionProm * 1.6 + Math.min(pesoIncidentes, 60) * 0.6 + cerrados * 8));

  const resumenTipos = {};
  for (const i of incidentes) resumenTipos[i.tipo] = (resumenTipos[i.tipo] || 0) + 1;

  return {
    modo: 'tomtom',
    score,
    congestionPromedio: Math.round(congestionProm),
    corredores: corredores.sort((a, b) => (b.congestion ?? -1) - (a.congestion ?? -1)),
    incidentes: incidentes
      .sort((a, b) => (PESO_CAT[b.categoria] || 1) * (b.magnitudNum + 1) - (PESO_CAT[a.categoria] || 1) * (a.magnitudNum + 1))
      .slice(0, 15),
    totalIncidentes: incidentes.length,
    resumenTipos,
    fuente: 'https://www.tomtom.com/traffic-index/',
  };
});

/** Estimado sin datos en vivo: patrón típico de hora pico en Medellín. */
function estimadoHoraPico(lloviendo) {
  const { hour, minute, weekday } = bogotaNow();
  const h = hour + minute / 60;
  const finde = weekday === 'Sat' || weekday === 'Sun';
  let base, franja;
  if (finde) {
    base = h >= 10 && h < 20 ? 25 : 10;
    franja = 'fin de semana';
  } else if ((h >= 6 && h < 8.75) || (h >= 17 && h < 19.75)) {
    base = 60; franja = 'hora pico';
  } else if ((h >= 5.5 && h < 6) || (h >= 8.75 && h < 9.5) || (h >= 12 && h < 14) || (h >= 16 && h < 17) || (h >= 19.75 && h < 20.5)) {
    base = 38; franja = 'hora valle con flujo alto';
  } else {
    base = 15; franja = 'hora valle';
  }
  // En Medellín la lluvia empeora notablemente el tráfico.
  const score = Math.round(clamp(base + (lloviendo ? 20 : 0)));
  return { modo: 'estimado', score, franja, lloviendo };
}

/** ¿El Worker tiene configurada la clave de TomTom? */
const tomtomActivo = cached(10 * 60_000, async () => {
  try { return !!(await fetchJson('/up/tomtom/estado', { timeout: 5000 })).activo; } catch { return false; }
});

export async function getTrafico({ lloviendo }) {
  const wazeUrl = 'https://www.waze.com/es/live-map/';
  if (await tomtomActivo()) {
    try {
      return { ...(await getTomTom()), wazeUrl };
    } catch (e) {
      console.error('[tomtom]', e.message);
      return { ...estimadoHoraPico(lloviendo), wazeUrl, aviso: `TomTom falló: ${e.message}. Mostrando estimado.` };
    }
  }
  return {
    ...estimadoHoraPico(lloviendo),
    wazeUrl,
    aviso: 'Sin datos de tráfico en vivo. Configura el secreto TOMTOM_API_KEY del Worker para ver trancones e incidentes reales.',
  };
}
