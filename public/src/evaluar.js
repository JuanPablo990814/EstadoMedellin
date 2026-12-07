// Combina las tres fuentes en un índice de dificultad (0-100) y recomendaciones.

import { getMetro, puntajeMetro } from './sources/metro.js';
import { getSiata, getAlertasSiata } from './sources/siata.js';
import { getTrafico } from './sources/trafico.js';
import { ZONAS, MUNICIPIO_ZONA, LINEAS_MUNICIPIO, enValle, zonaMasCercana, municipioDe, distanceKm, sector } from './geo.js';
import { clamp, settle, bogotaNow } from './util.js';

const NIVELES = [
  { hasta: 25, clave: 'baja', titulo: 'Baja', frase: 'Puedes salir tranquilo.' },
  { hasta: 50, clave: 'moderada', titulo: 'Moderada', frase: 'Sal con algo de margen y atento.' },
  { hasta: 75, clave: 'alta', titulo: 'Alta', frase: 'Vas a tener complicaciones: planea antes de salir.' },
  { hasta: 101, clave: 'muy_alta', titulo: 'Muy alta', frase: 'Si puedes, aplaza o cambia tu ruta.' },
];
export const nivelDe = (score) => NIVELES.find((n) => score < n.hasta);

const PROB = { BAJA: 10, MEDIA: 35, ALTA: 60 };

/** Puntaje del clima a partir de lluvia medida, radar, pronóstico, satélite y quebradas. */
function puntajeClima(s) {
  const partes = [];
  let ahora = 0;

  // Lluvia medida en tu zona (≤6 km) o, si no hay estaciones cerca, en el valle
  const ll = s.lluvia;
  if (!ll?.error) {
    const ref = ll.maxCerca || null;
    const cat = ref?.cat || 0;
    const medida = [0, 35, 55, 78, 95][cat];
    ahora = Math.max(ahora, medida);
    if (cat) partes.push(`${ref.texto.toLowerCase()} en tu zona (${ref.mmh.toFixed(1)} mm/h)`);
    if (!cat && ll.lloviendoValle > 0) {
      // Lluvia en otra parte del valle: apenas cuenta para tu zona.
      ahora = Math.max(ahora, Math.min(15, 5 + ll.lloviendoValle));
    }
  }

  // Radar: ecos sobre tu zona (8 km). Los pluviómetros miden lo que realmente cae; si hay
  // varios cerca y ninguno marca lluvia, el radar pesa poco (puede ser lluvia que no llega
  // al suelo o ecos del terreno).
  const rd = s.radar;
  if (!rd?.error && rd.max > 0) {
    const pluviosDicenSeco = !ll?.error && ll.estacionesCerca >= 3 && ll.lloviendoCerca === 0;
    let porRadar = clamp([0, 25, 45, 65, 85, 100][rd.max] * Math.min(1, 0.4 + rd.cobertura / 25));
    if (pluviosDicenSeco) porRadar = Math.min(porRadar, 15);
    ahora = Math.max(ahora, porRadar);
    if (rd.cobertura >= 3) partes.push(`radar: ${rd.texto} sobre ${rd.cobertura}% de tu zona${pluviosDicenSeco ? ' (los pluviómetros aún no registran lluvia)' : ''}`);
  }

  // Lo que se acerca: radar alrededor (8-30 km) y GOES
  let proximo = 0;
  if (!rd?.error && rd.alrededor?.length) {
    const a = rd.alrededor[0];
    proximo = Math.max(proximo, [0, 15, 25, 35, 45, 50][a.max] * Math.min(1, a.cobertura / 20));
  }
  const gs = s.goes;
  if (!gs?.error && gs.max >= 3) proximo = Math.max(proximo, gs.coberturaFuerte >= 10 ? 40 : 25);

  // Pronóstico SIATA para el periodo actual y el siguiente
  const pr = s.pronostico;
  const pAct = PROB[pr?.actual?.probabilidad] ?? 0;
  const pSig = PROB[pr?.siguiente?.probabilidad] ?? 0;

  // Quebradas
  const q = s.quebradas;
  // Solo pesa el riesgo de inundación; "precaución" a varios km casi no cambia el trayecto.
  const porQuebradas = !q?.error ? Math.max([0, 0, 5, 20, 30][q.peorCerca], [0, 0, 0, 10, 15][q.peor]) : 0;
  const porAlertas = Array.isArray(s.alertas) && s.alertas.length ? 15 : 0;

  const base = Math.max(ahora, pAct * 0.9, proximo, pSig * 0.5);
  const score = Math.round(clamp(base + porQuebradas + porAlertas));
  return { score, lloviendoAhora: ahora >= 35, detalle: partes };
}

function recomendaciones({ siata, metro, trafico, zona }) {
  const recs = [];
  const add = (prioridad, icono, texto) => recs.push({ prioridad, icono, texto });

  // ── Clima
  if (!siata.error) {
    const { lluvia: ll, radar: rd, pronostico: pr, goes: gs, quebradas: q, alertas } = siata;
    if (Array.isArray(alertas) && alertas.length) {
      for (const a of alertas) add(3, 'alerta', `Alerta oficial SIATA: ${a.titulo}${a.descripcion ? ` — ${a.descripcion}` : ''}`);
    }
    const catCerca = ll?.maxCerca?.cat || 0;
    if (catCerca >= 3) add(3, 'lluvia', `Está lloviendo fuerte en tu zona (${ll.maxCerca.mmh.toFixed(0)} mm/h en ${ll.maxCerca.nombre}). Evita pasos a desnivel, deprimidos y bordes de quebradas.`);
    else if (catCerca >= 1) add(2, 'lluvia', `Está lloviendo en tu zona (${ll.maxCerca.texto.toLowerCase()}). Lleva sombrilla o impermeable.`);
    else if (ll?.municipios?.length) {
      const muns = ll.municipios.slice(0, 4).map((m) => `${m.municipio} (${m.texto.toLowerCase()})`).join(', ');
      add(1, 'lluvia', `Llueve en otras partes del valle: ${muns}. Si vas hacia allá, lleva sombrilla.`);
    }
    if (rd && !rd.error && rd.alrededor?.length && catCerca < 2) {
      const a = rd.alrededor.find((x) => x.max >= 2) || rd.alrededor[0];
      if (a.cobertura >= 5) add(a.max >= 3 ? 2 : 1, 'radar', `El radar ve ${['', 'lluvia débil', 'lluvia moderada', 'lluvia fuerte', 'lluvia muy fuerte', 'tormenta'][a.max]} al ${a.sector} de ${zona.origen === 'ubicacion' ? 'tu ubicación' : zona.nombre} (8–30 km). Podría llegar pronto.`);
    }
    if (gs && !gs.error && gs.max >= 4 && gs.coberturaFuerte >= 5) add(2, 'satelite', `El satélite GOES muestra nubes de tormenta sobre la zona (${gs.coberturaFuerte}% del área a 15 km). Posibles aguaceros con rayos.`);
    if (pr && !pr.error) {
      if (pr.actual?.probabilidad === 'ALTA') add(2, 'pronostico', `Pronóstico SIATA: probabilidad ALTA de lluvia esta ${pr.actual.nombre.toLowerCase()}.`);
      if (pr.siguiente?.probabilidad === 'ALTA' && pr.actual?.probabilidad !== 'ALTA') add(1, 'pronostico', `Para la ${pr.siguiente.nombre.toLowerCase()} la probabilidad de lluvia sube a ALTA: si vas a volver tarde, lleva impermeable.`);
    }
    if (q && !q.error && q.viasEncharcadas?.length) {
      const lista = q.viasEncharcadas.slice(0, 4).map((x) => `${x.nombre} (${x.texto.toLowerCase()})`).join('; ');
      add(q.viasEncharcadas.some((x) => x.sev >= 2) ? 3 : 2, 'encharcamiento', `Sensores de SIATA detectan agua sobre la vía: ${lista}. Evita esos puntos.`);
    }
    if (q && !q.error && q.peor >= 2) {
      const lista = q.enAlerta.filter((x) => x.sev >= 2).slice(0, 3).map((x) => `${x.nombre} (${x.texto.toLowerCase()})`).join('; ');
      add(3, 'quebrada', `Quebradas con nivel alto: ${lista}. No cruces cauces ni calles inundadas.`);
    }
  }

  // ── Metro
  if (!metro.error) {
    for (const l of metro.lineas.filter((x) => x.severidad > 0).sort((a, b) => b.severidad * b.peso - a.severidad * a.peso)) {
      const alterno =
        l.id === 'A' ? ' Considera buses alimentadores, Metroplús o salir con más tiempo.' :
        l.id === 'B' ? ' Considera la ruta de bus por San Juan / Calle 44.' :
        l.tipo.startsWith('Metrocable') ? ' Hay rutas de bus integradas en la estación base.' : '';
      add(l.severidad >= 70 ? 3 : 2, 'metro', `${l.nombre} (${l.tipo}): ${l.estado}.${alterno}`);
    }
  }

  // ── Tráfico
  if (!trafico.error) {
    if (trafico.modo === 'tomtom') {
      const graves = trafico.incidentes.filter((i) => i.categoria === 8 || i.categoria === 1 || i.magnitudNum >= 3).slice(0, 4);
      for (const i of graves) add(i.categoria === 8 ? 3 : 2, 'via', `${i.tipo}${i.desde ? ` en ${i.desde}${i.hasta && i.hasta !== i.desde ? ` → ${i.hasta}` : ''}` : ''}${i.retrasoMin ? ` (+${i.retrasoMin} min)` : ''}.`);
      const trancados = trafico.corredores.filter((c) => c.congestion >= 40).slice(0, 4);
      if (trancados.length) add(2, 'trancon', `Corredores trancados: ${trancados.map((c) => `${c.nombre} (${c.velocidad} km/h)`).join(', ')}. Busca vías alternas.`);
    } else {
      if (trafico.franja === 'hora pico') add(2, 'trancon', `Es hora pico: espera trancones en Autopista Sur/Norte, Regional, Av. 80 y Las Vegas. El Metro suele ser más rápido.`);
      if (trafico.lloviendo) add(2, 'trancon', 'Con lluvia el tráfico en Medellín se vuelve mucho más lento: suma 15–30 min a tu trayecto.');
    }
  }

  if (!recs.length) add(0, 'ok', 'Sin novedades importantes: buen momento para salir.');
  return recs.sort((a, b) => b.prioridad - a.prioridad);
}

// ───────────────────────── Origen y destino ─────────────────────────

const sinParentesis = (s) => s.replace(/\s*\(.*\)\s*$/, '');
/** Nombre corto de referencia para una zona: la zona si es de Medellín, si no el municipio. */
const referencia = (k, m = MUNICIPIO_ZONA[k]) => (m !== MUNICIPIO_ZONA[k] ? m : m === 'Medellín' ? sinParentesis(ZONAS[k].nombre) : m);
const esNum = (v) => typeof v === 'number' && Number.isFinite(v);

const infoZona = (k) => ({ clave: k, ...ZONAS[k], municipio: MUNICIPIO_ZONA[k], zonaPronostico: k, origen: 'zona' });

function resolverOrigen({ zona, lat, lon }) {
  if (esNum(lat) && esNum(lon)) {
    const p = { lat, lon };
    if (!enValle(p)) return { ...infoZona('MedellinCentro'), fueraDelValle: true };
    const k = zonaMasCercana(p), m = municipioDe(p);
    return {
      clave: 'ubicacion', nombre: `Tu ubicación (cerca de ${referencia(k, m)})`, lat, lon,
      municipio: m, zonaPronostico: k, origen: 'ubicacion',
    };
  }
  return infoZona(ZONAS[zona] ? zona : 'MedellinCentro');
}

function resolverDestino({ destZona, destLat, destLon, destNombre }) {
  if (destZona && ZONAS[destZona]) {
    const z = ZONAS[destZona];
    return { nombre: destNombre || z.nombre, lat: z.lat, lon: z.lon, municipio: MUNICIPIO_ZONA[destZona], zonaPronostico: destZona };
  }
  if (esNum(destLat) && esNum(destLon) && enValle({ lat: destLat, lon: destLon })) {
    const p = { lat: destLat, lon: destLon }, k = zonaMasCercana(p), m = municipioDe(p);
    return { nombre: destNombre || `Destino (cerca de ${referencia(k, m)})`, lat: destLat, lon: destLon, municipio: m, zonaPronostico: k };
  }
  return null;
}

/**
 * Índice global: promedio ponderado. Si un componente es realmente malo (≥50) el índice no queda
 * más de 15 puntos por debajo de él; por debajo de 50 ese piso es solo el 70% del peor (continuo en 50).
 */
function combinar({ clima, trafico, metroScore }) {
  const comps = [
    { score: clima?.score, w: 0.35 },
    { score: trafico.ok ? trafico.score : undefined, w: trafico.modo === 'estimado' ? 0.25 : 0.4 },
    { score: metroScore, w: 0.25 },
  ].filter((c) => typeof c.score === 'number');
  const wsum = comps.reduce((a, c) => a + c.w, 0) || 1;
  const prom = comps.reduce((a, c) => a + c.score * c.w, 0) / wsum;
  const peor = Math.max(0, ...comps.map((c) => c.score));
  const piso = peor >= 50 ? peor - 15 : peor * 0.7;
  return comps.length ? Math.round(clamp(Math.max(prom, piso))) : null;
}

/** Líneas del Metro relevantes para un conjunto de municipios (todas si ninguno tiene Metro). */
function metroPara(metro, municipios) {
  if (!metro.ok) return null;
  const ids = new Set(municipios.flatMap((m) => LINEAS_MUNICIPIO[m] || []));
  if (!ids.size) return { score: metro.score, afectadas: metro.afectadas, lineas: [], todas: true };
  const lineas = metro.lineas.filter((l) => ids.has(String(l.id)));
  return { ...puntajeMetro(lineas), lineas: lineas.map((l) => String(l.id)), todas: false };
}

const ESTACION_BUS = { Barbosa: 'Niquía', Girardota: 'Niquía', Copacabana: 'Niquía', Caldas: 'La Estrella' };
const TEXTO_LLUVIA_RADAR = ['', 'lluvia débil', 'lluvia moderada', 'lluvia fuerte', 'lluvia muy fuerte', 'tormenta'];

function recomendacionesDestino({ destino, siataDest, metro, zona }) {
  const recs = [];
  const pre = `En tu destino (${destino.nombre}): `;
  const add = (prioridad, icono, texto) => recs.push({ prioridad, icono, texto: pre + texto });

  if (siataDest.ok) {
    const { lluvia: ll, radar: rd, pronostico: pr, quebradas: q } = siataDest;
    const cat = ll && !ll.error ? ll.maxCerca?.cat || 0 : 0;
    if (cat >= 3) add(3, 'lluvia', `está lloviendo fuerte (${ll.maxCerca.mmh.toFixed(0)} mm/h en ${ll.maxCerca.nombre}). Evita pasos a desnivel, deprimidos y bordes de quebradas.`);
    else if (cat >= 1) add(2, 'lluvia', `está lloviendo (${ll.maxCerca.texto.toLowerCase()}). Lleva sombrilla o impermeable.`);
    else if (rd && !rd.error && rd.max >= 2 && rd.cobertura >= 10) add(1, 'radar', `el radar ve ${TEXTO_LLUVIA_RADAR[rd.max]} sobre el ${rd.cobertura}% de la zona, aunque los pluviómetros aún no la registran.`);
    if (pr && !pr.error) {
      if (pr.actual?.probabilidad === 'ALTA') add(2, 'pronostico', `probabilidad ALTA de lluvia esta ${pr.actual.nombre.toLowerCase()} (pronóstico SIATA).`);
      else if (pr.siguiente?.probabilidad === 'ALTA') add(1, 'pronostico', `la probabilidad de lluvia sube a ALTA en la ${pr.siguiente.nombre.toLowerCase()}: si vuelves tarde, lleva impermeable.`);
    }
    if (q && !q.error) {
      const vias = (q.viasEncharcadas || []).filter((x) => x.distKm <= 5);
      if (vias.length) add(vias.some((x) => x.sev >= 2) ? 3 : 2, 'encharcamiento', `agua sobre la vía cerca: ${vias.slice(0, 3).map((x) => `${x.nombre} (${x.texto.toLowerCase()})`).join('; ')}.`);
      const qs = (q.enAlerta || []).filter((x) => x.sev >= 2 && x.distKm <= 5);
      if (qs.length) add(3, 'quebrada', `quebradas con nivel alto a menos de 5 km: ${qs.slice(0, 3).map((x) => `${x.nombre} (${x.distKm} km)`).join('; ')}. No cruces cauces.`);
    }
  }

  // Metro en el destino
  const lineasDest = LINEAS_MUNICIPIO[destino.municipio] || [];
  if (!lineasDest.length) {
    const est = ESTACION_BUS[destino.municipio];
    add(1, 'metro', `${destino.municipio} no tiene Metro: llegas en bus${est ? ` (intermunicipal, conexión en la estación ${est})` : ''}.`);
  } else if (metro.ok) {
    for (const l of metro.lineas.filter((x) => lineasDest.includes(String(x.id)) && x.severidad > 0)) {
      add(l.severidad >= 70 ? 3 : 2, 'metro', `${l.nombre} (${l.tipo}): ${l.estado}.`);
    }
  }

  if (!recs.length) {
    const pr = siataDest.ok ? siataDest.pronostico : null;
    const prob = pr && !pr.error && pr.actual?.probabilidad ? `; probabilidad ${pr.actual.probabilidad} de lluvia esta ${pr.actual.nombre.toLowerCase()}` : '';
    add(0, 'ok', `sin lluvia medida ahora${prob}.`);
  }

  // Trayecto
  const mo = zona.municipio, md = destino.municipio;
  const lo = LINEAS_MUNICIPIO[mo] || [], ld = LINEAS_MUNICIPIO[md] || [];
  const nombreDest = sinParentesis(destino.nombre) === md ? md : `${md} (${destino.nombre})`;
  const tramo = `Para ir de ${mo} a ${nombreDest}`;
  if (mo !== md) {
    if (!lo.length || !ld.length) {
      const sin = [mo, md].filter((m) => !(LINEAS_MUNICIPIO[m] || []).length);
      const conexiones = [...new Set(sin.map((m) => ESTACION_BUS[m]).filter(Boolean))];
      recs.push({ prioridad: 1, icono: 'viaje', texto: `${tramo} no hay Metro directo: ${sin.join(' y ')} ${sin.length > 1 ? 'no tienen' : 'no tiene'} Metro. Toma bus${conexiones.length ? ` y conecta con la Línea A en ${conexiones.join(' o ')}` : ''}.` });
    } else if (lo.includes('A') && ld.includes('A') && metro.ok) {
      const a = metro.lineas.find((l) => String(l.id) === 'A');
      if (a && a.severidad > 0) recs.push({ prioridad: a.severidad >= 70 ? 3 : 2, icono: 'viaje', texto: `${tramo} la Línea A es la opción directa, pero tiene novedades: ${a.estado}. Sal con más tiempo o considera bus.` });
      else if (a) recs.push({ prioridad: 1, icono: 'viaje', texto: `${tramo} la Línea A es la opción directa y opera normal.` });
    }
  }
  return recs;
}

/**
 * @param {string | {zona?, lat?, lon?, destZona?, destLat?, destLon?, destNombre?}} opts
 *   Un string se interpreta como clave de zona (compatibilidad).
 */
export async function evaluar(opts = {}) {
  if (typeof opts === 'string' || opts == null) opts = { zona: opts };
  const zona = resolverOrigen(opts);
  const destinoBase = resolverDestino(opts);

  // Lo global (Metro, alertas, listas crudas de SIATA en caché) se pide una sola vez aunque haya destino.
  const alertas = getAlertasSiata();
  const [metro, siata, siataDest] = await Promise.all([
    settle('metro', getMetro()),
    settle('siata', getSiata(zona, zona.zonaPronostico, { alertas })),
    destinoBase ? settle('siata-destino', getSiata(destinoBase, destinoBase.zonaPronostico, { alertas })) : null,
  ]);
  const climaOrigen = siata.ok ? puntajeClima(siata) : null;
  const climaDest = siataDest?.ok ? puntajeClima(siataDest) : null;

  const trafico = await settle('trafico', getTrafico({ lloviendo: !!climaOrigen?.lloviendoAhora }));
  // Vías encharcadas (sensores SIATA) también frenan el tráfico.
  const encharcadas = siata.ok && !siata.quebradas?.error ? siata.quebradas.viasEncharcadas || [] : [];
  if (trafico.ok && encharcadas.length) {
    trafico.score = Math.round(clamp(trafico.score + Math.min(25, encharcadas.reduce((a, x) => a + 5 * x.sev, 0))));
    trafico.viasEncharcadas = encharcadas.map((x) => x.nombre);
  }

  // Con destino: clima = el peor entre origen y destino; Metro = solo líneas del trayecto.
  let clima = climaOrigen, climaLugar = 'origen', metroViaje = metro.ok ? { score: metro.score } : null;
  let destino = null;
  if (destinoBase) {
    if (climaDest && (!clima || climaDest.score > clima.score)) { clima = climaDest; climaLugar = 'destino'; }
    metroViaje = metroPara(metro, [zona.municipio, destinoBase.municipio]);
    const metroDest = metroPara(metro, [destinoBase.municipio]);
    const scoreDest = combinar({ clima: climaDest, trafico, metroScore: metroDest?.score });
    const sd = siataDest.ok ? siataDest : {};
    const ok = (x) => (x && !x.error ? x : null);
    const lineasDest = LINEAS_MUNICIPIO[destinoBase.municipio] || [];
    destino = {
      ...destinoBase,
      distanciaKm: Math.round(distanceKm(zona, destinoBase) * 10) / 10,
      sector: sector(zona, destinoBase),
      indice: scoreDest == null ? null : { score: scoreDest, ...nivelDe(scoreDest) },
      clima: climaDest ? { score: climaDest.score, nivel: nivelDe(climaDest.score), detalle: climaDest.detalle } : null,
      lluvia: ok(sd.lluvia) && { maxCerca: sd.lluvia.maxCerca, lloviendoCerca: sd.lluvia.lloviendoCerca, estacionesCerca: sd.lluvia.estacionesCerca },
      radar: ok(sd.radar) && { max: sd.radar.max, texto: sd.radar.texto, cobertura: sd.radar.cobertura },
      pronostico: ok(sd.pronostico) && { actual: sd.pronostico.actual, siguiente: sd.pronostico.siguiente },
      metro: {
        lineas: lineasDest,
        afectadas: metro.ok ? metro.afectadas.map(String).filter((id) => lineasDest.includes(id)) : [],
      },
    };
  }

  const score = combinar({ clima, trafico, metroScore: metroViaje?.score });

  let recs = recomendaciones({ siata, metro, trafico, zona });
  if (destino) {
    const extra = recomendacionesDestino({ destino, siataDest, metro, zona });
    if (extra.some((r) => r.prioridad > 0)) recs = recs.filter((r) => r.icono !== 'ok');
    recs = [...recs, ...extra].sort((a, b) => b.prioridad - a.prioridad);
  }

  const now = bogotaNow();
  return {
    generado: new Date().toISOString(),
    horaLocal: `${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`,
    zona,
    zonas: Object.fromEntries(Object.entries(ZONAS).map(([k, v]) => [k, v.nombre])),
    indice: score == null ? null : { score, ...nivelDe(score) },
    componentes: {
      clima: clima ? { score: clima.score, nivel: nivelDe(clima.score), detalle: clima.detalle, ...(destino && { lugar: climaLugar }) } : null,
      trafico: trafico.ok ? { score: trafico.score, nivel: nivelDe(trafico.score), modo: trafico.modo } : null,
      metro: metroViaje ? { score: metroViaje.score, nivel: nivelDe(metroViaje.score), ...(destino && { lineasConsideradas: metroViaje.todas ? 'todas' : metroViaje.lineas }) } : null,
    },
    destino,
    recomendaciones: recs,
    siata,
    metro,
    trafico,
  };
}
