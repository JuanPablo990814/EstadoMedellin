// Metro de Medellín: el widget "Estado de las líneas" de metrodemedellin.gov.co
// carga sus datos desde este endpoint JSON (data-endpoint del div #api-semaforo).

import { fetchJson, cached } from '../util.js';

// Vía el Worker (/up/metro → https://www.metrodemedellin.gov.co/_hcms/api/semaforos).
const ENDPOINT = '/up/metro';

export const LINEAS = {
  A: { nombre: 'Línea A', tipo: 'Metro', color: '#1F5EA8', peso: 1.0 },
  B: { nombre: 'Línea B', tipo: 'Metro', color: '#EE8B2B', peso: 0.8 },
  T: { nombre: 'Línea T', tipo: 'Tranvía', color: '#43A834', peso: 0.65 },
  H: { nombre: 'Línea H', tipo: 'Metrocable', color: '#E0197D', peso: 0.5 },
  J: { nombre: 'Línea J', tipo: 'Metrocable', color: '#F5C031', peso: 0.55 },
  K: { nombre: 'Línea K', tipo: 'Metrocable', color: '#B4CD3C', peso: 0.55 },
  L: { nombre: 'Línea L', tipo: 'Metrocable turístico (Arví)', color: '#8A5A2B', peso: 0.25 },
  M: { nombre: 'Línea M', tipo: 'Metrocable', color: '#7C2A9E', peso: 0.5 },
  P: { nombre: 'Línea P', tipo: 'Metrocable', color: '#B3172F', peso: 0.55 },
  O: { nombre: 'Línea O', tipo: 'Metroplús/bus', color: '#E7847C', peso: 0.5 },
  1: { nombre: 'Línea 1', tipo: 'Metroplús', color: '#176E77', peso: 0.6 },
  2: { nombre: 'Línea 2', tipo: 'Metroplús', color: '#5AAAB0', peso: 0.5 },
};

/**
 * Severidad (0-100) según el texto del estado que publica el Metro.
 * Estados conocidos: Normal, Normal - Alta (estación/parada por fuera),
 * Operación por partes - Baja/Media/Alta, Fuera de servicio - Baja/Media/Alta, En construcción.
 */
function severidad(estado) {
  const t = (estado?.text || '').toLowerCase();
  const c = (estado?.color || '').toLowerCase();
  if (t.includes('construcci')) return { nivel: 'construccion', sev: 0 };
  const grado = t.includes('alta') ? 2 : t.includes('media') ? 1 : 0;
  if (t.includes('fuera de servicio') || c === 'rojo') return { nivel: 'sin_operacion', sev: [75, 88, 100][grado] };
  if (t.includes('por partes') || c === 'amarillo') return { nivel: 'restringido', sev: [40, 55, 70][grado] };
  if (c.includes('estaci') || t.includes('normal - ')) return { nivel: 'estacion_cerrada', sev: 25 };
  if (t.startsWith('normal')) return { nivel: 'normal', sev: 0 };
  return { nivel: 'desconocido', sev: 20 };
}

export const getMetro = cached(2 * 60_000, async () => {
  const json = await fetchJson(ENDPOINT);
  if (!json?.ok || !json.data?.semaforos) throw new Error('Respuesta inesperada del Metro');
  const estados = new Map(json.data.estados.map((e) => [String(e.id), e]));

  const lineas = json.data.semaforos.map(({ lineaId, estado }) => {
    const e = estados.get(String(estado)) || { text: `Estado ${estado}`, color: '' };
    const meta = LINEAS[lineaId] || { nombre: `Línea ${lineaId}`, tipo: '', color: '#777', peso: 0.5 };
    const { nivel, sev } = severidad(e);
    return { id: lineaId, ...meta, estado: e.text, nivel, severidad: sev };
  });

  const { score, afectadas } = puntajeMetro(lineas);
  return { score, lineas, afectadas, fuente: 'https://www.metrodemedellin.gov.co/' };
});

/** Puntaje de un conjunto de líneas: la peor ponderada por importancia, más un extra si hay varias afectadas. */
export function puntajeMetro(lineas) {
  const afectadas = lineas.filter((l) => l.severidad > 0);
  const peor = Math.max(0, ...lineas.map((l) => l.severidad * l.peso));
  const extra = Math.max(0, afectadas.length - 1) * 8;
  return { score: Math.min(100, Math.round(peor + extra)), afectadas: afectadas.map((l) => l.id) };
}
