// Genera las páginas indexables (SEO) a partir de plantilla/index.html:
//   /                         inicio
//   /clima-medellin/ /metro-medellin/ /trafico-medellin/   temas
//   /municipios/<slug>/       un municipio (la app arranca con esa zona)
//   /como-ir/ y /como-ir/<a>-a-<b>/   rutas entre municipios (la app arranca con origen y destino)
// además de sitemap.xml y robots.txt. Uso: node scripts/build-seo.mjs

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZONAS, LINEAS_MUNICIPIO, distanceKm, sector } from '../public/src/geo.js';
import { LINEAS } from '../public/src/sources/metro.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(RAIZ, 'public');
const SITIO = 'https://estadomedellin.itsmyapps.com';
const MARCA = 'Estado Medellín';
const HOY = new Date().toISOString().slice(0, 10);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);

// Municipios de norte a sur (orden de la Línea A y del río).
const MUN = [
  { slug: 'barbosa', n: 'Barbosa', zona: 'Barbosa' },
  { slug: 'girardota', n: 'Girardota', zona: 'Girardota' },
  { slug: 'copacabana', n: 'Copacabana', zona: 'Copacabana' },
  { slug: 'bello', n: 'Bello', zona: 'Bello' },
  { slug: 'medellin', n: 'Medellín', zona: 'MedellinCentro' },
  { slug: 'itagui', n: 'Itagüí', zona: 'Itagui' },
  { slug: 'envigado', n: 'Envigado', zona: 'Envigado' },
  { slug: 'sabaneta', n: 'Sabaneta', zona: 'Sabaneta' },
  { slug: 'la-estrella', n: 'La Estrella', zona: 'La Estrella' },
  { slug: 'caldas', n: 'Caldas', zona: 'Caldas' },
].map((m, i) => ({ ...m, i, lineas: LINEAS_MUNICIPIO[m.n] || [], punto: ZONAS[m.zona] }));

const tieneA = (m) => m.lineas.includes('A');
// Municipios sin Metro: los del norte llegan por Niquía (Bello), Caldas por La Estrella.
const estacionAcceso = (m) => (m.i < 3 ? 'Niquía (Bello)' : 'La Estrella');
const HORA_PICO = 'Entre semana las horas pico típicas son de 6:00 a 8:45 y de 17:00 a 19:45, y con lluvia el tráfico se vuelve mucho más lento.';
const CORREDOR = 'En carro o bus el eje principal es el corredor del río Medellín (Autopista Norte, Av. Regional y Autopista Sur).';

function comoIr(a, b) {
  if (tieneA(a) && tieneA(b)) {
    let t = `La Línea A del Metro conecta ${a.n} y ${b.n} sin transbordos (recorre el valle de Niquía, en Bello, a La Estrella).`;
    if (a.n === 'Medellín' || b.n === 'Medellín') t += ' Dentro de Medellín puedes combinarla con la Línea B, el tranvía, los Metrocables y Metroplús según tu barrio.';
    return { metro: 'directo', texto: t };
  }
  if (!tieneA(a) && !tieneA(b)) {
    const mismoLado = (a.i < 3) === (b.i < 3);
    return mismoLado
      ? { metro: 'no', texto: `Entre ${a.n} y ${b.n} no hay Metro: el viaje es en bus intermunicipal o en vehículo particular.` }
      : { metro: 'combinado', texto: `Entre ${a.n} y ${b.n} no hay Metro directo: toma bus hasta la estación ${estacionAcceso(a)}, cruza el valle en la Línea A hasta la estación ${estacionAcceso(b)} y sigue en bus hasta ${b.n}.` };
  }
  if (!tieneA(a)) return { metro: 'combinado', texto: `${a.n} no tiene Metro: toma bus hasta la estación ${estacionAcceso(a)} y desde allí la Línea A hasta ${b.n}.` };
  return { metro: 'combinado', texto: `${b.n} no tiene Metro: toma la Línea A hasta la estación ${estacionAcceso(b)} y desde allí un bus hasta ${b.n}.` };
}

const km = (a, b) => Math.round(distanceKm(a.punto, b.punto));
const rutaSlug = (a, b) => `${a.slug}-a-${b.slug}`;

// ───────────────────────── Piezas de página ─────────────────────────

function jsonLd(obj) {
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
}

function head({ titulo, descripcion, ruta, migas, faq }) {
  const url = SITIO + ruta;
  const grafo = [
    {
      '@type': 'WebApplication',
      '@id': `${SITIO}/#app`,
      name: MARCA,
      alternateName: 'Estado Medellín · Valle de Aburrá',
      url: `${SITIO}/`,
      applicationCategory: 'TravelApplication',
      operatingSystem: 'Web',
      inLanguage: 'es-CO',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'COP' },
      description: 'Índice de dificultad para salir por Medellín y el Valle de Aburrá con lluvia en vivo (SIATA), estado del Metro y tráfico.',
      areaServed: { '@type': 'Place', name: 'Valle de Aburrá, Antioquia, Colombia' },
    },
    { '@type': 'WebPage', '@id': url, url, name: titulo, description: descripcion, inLanguage: 'es-CO', isPartOf: { '@id': `${SITIO}/#app` }, dateModified: HOY },
  ];
  if (migas.length > 1) {
    grafo.push({ '@type': 'BreadcrumbList', itemListElement: migas.map((m, i) => ({ '@type': 'ListItem', position: i + 1, name: m.n, item: SITIO + m.r })) });
  }
  if (faq?.length) {
    grafo.push({ '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
  }
  return `  <title>${esc(titulo)}</title>
  <meta name="description" content="${esc(descripcion)}">
  <link rel="canonical" href="${url}">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <meta name="theme-color" content="#0b2b24">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="es_CO">
  <meta property="og:site_name" content="${MARCA}">
  <meta property="og:title" content="${esc(titulo)}">
  <meta property="og:description" content="${esc(descripcion)}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${SITIO}/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="geo.region" content="CO-ANT">
  <meta name="geo.placename" content="Medellín">
  ${jsonLd({ '@context': 'https://schema.org', '@graph': grafo })}
`;
}

function contenido({ h1, lead, bloques = [], faq = [], migas, enlaces }) {
  const nav = migas.length > 1
    ? `<nav class="migas" aria-label="Ruta de navegación"><ol>${migas.map((m, i) => (i === migas.length - 1 ? `<li aria-current="page">${esc(m.n)}</li>` : `<li><a href="${m.r}">${esc(m.n)}</a></li>`)).join('')}</ol></nav>`
    : '';
  return `  <section class="inner seo" aria-labelledby="seo-h1">
    ${nav}
    <h1 id="seo-h1">${esc(h1)}</h1>
    <p class="seo__lead">${esc(lead)}</p>
    <div class="seo__cols">
      <div class="seo__txt">${bloques.map(([t, p]) => `<h2>${esc(t)}</h2><p>${esc(p)}</p>`).join('')}</div>
      ${faq.length ? `<div class="seo__faq"><h2>Preguntas frecuentes</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}</div>` : ''}
    </div>
    <nav class="seo__links" aria-label="Más consultas">${enlaces.map(([t, ls]) => `<div><h2>${esc(t)}</h2><ul>${ls.map(([href, txt]) => `<li><a href="${href}">${esc(txt)}</a></li>`).join('')}</ul></div>`).join('')}</nav>
  </section>
`;
}

const TEMAS = [
  ['/clima-medellin/', 'Clima en Medellín hoy'],
  ['/metro-medellin/', 'Estado del Metro de Medellín'],
  ['/trafico-medellin/', 'Tráfico en Medellín hoy'],
  ['/como-ir/', 'Cómo ir entre municipios'],
];
const ENLACE_MUNICIPIOS = ['Municipios', MUN.map((m) => [`/municipios/${m.slug}/`, `Clima y movilidad en ${m.n}`])];
const RUTAS_POPULARES = ['Rutas frecuentes', [
  ['bello', 'medellin'], ['medellin', 'envigado'], ['itagui', 'medellin'], ['medellin', 'sabaneta'],
  ['bello', 'envigado'], ['copacabana', 'medellin'], ['caldas', 'medellin'], ['girardota', 'bello'],
].map(([x, y]) => { const a = MUN.find((m) => m.slug === x), b = MUN.find((m) => m.slug === y); return [`/como-ir/${rutaSlug(a, b)}/`, `De ${a.n} a ${b.n}`]; })];

const FUENTES = 'Los datos vienen en vivo de SIATA (pluviómetros, radar meteorológico, satélite GOES, niveles de quebradas y pronóstico por zona) y del Metro de Medellín, y se actualizan cada 5 minutos.';

// ───────────────────────── Definición de páginas ─────────────────────────

const paginas = [];
const INICIO = { n: 'Inicio', r: '/' };

paginas.push({
  ruta: '/',
  titulo: 'Clima, Metro y tráfico en Medellín hoy | Estado Medellín',
  descripcion: '¿Qué tan difícil es salir hoy por Medellín? Lluvia en vivo de SIATA, estado de las líneas del Metro y tráfico del Valle de Aburrá en un solo índice, con precauciones para tu zona.',
  h1: 'Clima, Metro y tráfico en Medellín hoy',
  lead: `${MARCA} te dice en segundos qué tan difícil será salir por Medellín y el Valle de Aburrá: si está lloviendo o va a llover en tu zona, si alguna línea del Metro tiene problemas y cómo está el tráfico.`,
  bloques: [
    ['Cómo funciona', 'Combinamos la lluvia medida por los pluviómetros de SIATA, el radar y el satélite, el pronóstico por zona, el estado de las 12 líneas del Metro y el tráfico en un índice de 0 a 100: baja, moderada, alta o muy alta dificultad.'],
    ['Tu ubicación y tu destino', 'Puedes usar tu ubicación (se procesa en tu dispositivo y no se envía a ningún servidor) y escribir hacia dónde vas para ver la dificultad del viaje completo, con el clima en tu destino y la línea del Metro que te sirve.'],
    ['De dónde salen los datos', FUENTES],
  ],
  faq: [
    ['¿Está lloviendo en Medellín ahora?', 'La página muestra en vivo en qué municipios del Valle de Aburrá están registrando lluvia los pluviómetros de SIATA y con qué intensidad (mm/h).'],
    ['¿Cómo está el Metro de Medellín hoy?', 'En la primera vista verás las 12 líneas (A, B, T, cables y Metroplús) con su estado oficial: normal, restringida o sin operación.'],
    ['¿Es gratis?', 'Sí. No necesitas registrarte ni instalar nada.'],
  ],
  migas: [INICIO],
  enlaces: [['Temas', TEMAS], ENLACE_MUNICIPIOS, RUTAS_POPULARES],
});

paginas.push({
  ruta: '/clima-medellin/',
  titulo: 'Clima en Medellín hoy: ¿está lloviendo? | Estado Medellín',
  descripcion: 'Lluvia en vivo en Medellín y el Valle de Aburrá: pluviómetros, radar y satélite de SIATA, pronóstico por mañana, tarde y noche, quebradas en alerta y calles encharcadas.',
  h1: 'Clima en Medellín hoy: lluvia en vivo y pronóstico',
  lead: 'Mira si está lloviendo ahora en tu zona de Medellín, si se acerca un aguacero y qué probabilidad de lluvia da SIATA para el resto del día.',
  bloques: [
    ['Lluvia medida ahora', 'Unos 185 pluviómetros de SIATA reportan la lluvia de los últimos 15 minutos. Te mostramos la intensidad cerca de tu zona y en qué municipios del valle está lloviendo.'],
    ['Lo que se acerca', 'El radar meteorológico y el satélite GOES muestran en qué dirección hay lluvia o nubes de tormenta alrededor de tu zona, para que sepas si te va a alcanzar.'],
    ['Pronóstico por periodos', 'SIATA publica la probabilidad de lluvia (baja, media o alta) para la madrugada, mañana, tarde y noche en cada zona del valle, junto con la temperatura mínima y máxima.'],
    ['Quebradas y calles encharcadas', 'Los sensores de nivel de SIATA alertan cuando una quebrada sube por encima de lo seguro y cuando hay agua acumulada en vías monitoreadas.'],
  ],
  faq: [
    ['¿Va a llover hoy en Medellín?', 'Consulta el recuadro "Probabilidad de lluvia hoy": es el pronóstico de SIATA para tu zona por madrugada, mañana, tarde y noche.'],
    ['¿Qué tan fuerte está lloviendo?', 'Clasificamos la lluvia medida en débil (menos de 2,5 mm/h), moderada, fuerte (más de 10 mm/h) o aguacero muy fuerte (más de 30 mm/h).'],
    ['¿De dónde salen los datos del clima?', 'Del Sistema de Alerta Temprana de Medellín y el Valle de Aburrá (SIATA).'],
  ],
  migas: [INICIO, { n: 'Clima en Medellín', r: '/clima-medellin/' }],
  enlaces: [['Temas', TEMAS.filter((t) => t[0] !== '/clima-medellin/')], ['Clima por municipio', MUN.map((m) => [`/municipios/${m.slug}/`, `Clima en ${m.n} hoy`])]],
});

paginas.push({
  ruta: '/metro-medellin/',
  titulo: 'Estado del Metro de Medellín hoy: líneas en servicio | Estado Medellín',
  descripcion: 'Estado en vivo de las líneas del Metro de Medellín: A, B, tranvía T, Metrocables H, J, K, L, M, P y Metroplús 1, 2 y O. Normal, restringida o sin operación.',
  h1: 'Estado del Metro de Medellín hoy',
  lead: 'Revisa antes de salir si todas las líneas del Metro de Medellín están operando con normalidad o si alguna tiene operación parcial o está fuera de servicio.',
  bloques: [
    ['Líneas que monitoreamos', Object.entries(LINEAS).map(([id, l]) => `${l.nombre} (${l.tipo})`).join(', ') + '.'],
    ['Qué significa cada estado', 'Normal: la línea opera completa. Restringido u operación por partes: funciona solo en algunos tramos o con estaciones cerradas. Sin operación: la línea está fuera de servicio.'],
    ['Fuente', 'El estado es el que publica el Metro de Medellín en su sitio oficial y se actualiza cada pocos minutos.'],
  ],
  faq: [
    ['¿Está funcionando el Metro de Medellín hoy?', 'En la parte superior de la página aparece "Todas las líneas normales" o el nombre de las líneas con novedad.'],
    ['¿Qué hago si la Línea A está fuera de servicio?', 'Te sugerimos alternativas como buses alimentadores o Metroplús y sumamos esa novedad al índice de dificultad de tu viaje.'],
    ['¿Qué municipios tienen Metro?', 'La Línea A pasa por Bello, Medellín, Itagüí, Envigado, Sabaneta y La Estrella. Barbosa, Girardota, Copacabana y Caldas se conectan en bus.'],
  ],
  migas: [INICIO, { n: 'Metro de Medellín', r: '/metro-medellin/' }],
  enlaces: [['Temas', TEMAS.filter((t) => t[0] !== '/metro-medellin/')], RUTAS_POPULARES],
});

paginas.push({
  ruta: '/trafico-medellin/',
  titulo: 'Tráfico en Medellín hoy: trancones y vías | Estado Medellín',
  descripcion: 'Cómo está el tráfico en Medellín y el Valle de Aburrá hoy: hora pico, efecto de la lluvia, calles encharcadas y acceso directo al mapa de Waze.',
  h1: 'Tráfico en Medellín hoy',
  lead: 'Estima qué tan congestionadas estarán las vías de Medellín según la hora, la lluvia y las calles encharcadas, y abre el mapa de Waze para ver trancones en vivo.',
  bloques: [
    ['Hora pico y lluvia', `${HORA_PICO} ${CORREDOR}`],
    ['Calles encharcadas', 'Los sensores de encharcamiento vial de SIATA detectan agua acumulada en puntos críticos; si alguno se activa, lo verás como precaución y sube la dificultad del tráfico.'],
    ['Trancones en vivo', 'Para ver accidentes y trancones exactos te llevamos al mapa en vivo de Waze desde tu zona o tu destino.'],
  ],
  faq: [
    ['¿Cómo está el tráfico en Medellín ahora?', 'El indicador de tráfico de la página combina la franja horaria, la lluvia en la ciudad y las vías encharcadas. Para el detalle calle por calle abre Waze desde el botón de la página.'],
    ['¿A qué hora hay más trancón en Medellín?', HORA_PICO],
  ],
  migas: [INICIO, { n: 'Tráfico en Medellín', r: '/trafico-medellin/' }],
  enlaces: [['Temas', TEMAS.filter((t) => t[0] !== '/trafico-medellin/')], RUTAS_POPULARES],
});

for (const m of MUN) {
  const otros = MUN.filter((x) => x !== m);
  const vecinos = MUN.filter((x) => Math.abs(x.i - m.i) === 1).map((x) => x.n);
  const metroTxt = m.n === 'Medellín'
    ? 'Medellín tiene todas las líneas del sistema: Metro A y B, tranvía T, Metrocables H, J, K, L, M y P, y Metroplús 1, 2 y O.'
    : tieneA(m)
      ? `${m.n} tiene estaciones de la Línea A del Metro, que la conecta sin transbordos con el resto del valle entre Niquía y La Estrella.`
      : `${m.n} no tiene estaciones de Metro: la conexión es en bus hasta la estación ${estacionAcceso(m)} de la Línea A.`;
  paginas.push({
    ruta: `/municipios/${m.slug}/`,
    zona: m.zona,
    titulo: `Clima, Metro y tráfico en ${m.n} hoy | Estado Medellín`,
    descripcion: `¿Está lloviendo en ${m.n}? Lluvia en vivo de SIATA, pronóstico por periodos, estado del Metro y tráfico para salir hoy desde ${m.n}, Valle de Aburrá.`,
    h1: `Clima, Metro y tráfico en ${m.n} hoy`,
    lead: `Antes de salir en ${m.n}, revisa si está lloviendo cerca, qué pronostica SIATA para la tarde y la noche, cómo está el Metro y qué tan difícil será moverte.`,
    bloques: [
      [`Lluvia en ${m.n}`, `Medimos la lluvia de los pluviómetros de SIATA a menos de 6 km del centro de ${m.n}, el radar en 8 km a la redonda y lo que se acerca desde los municipios vecinos (${lista(vecinos)}).`],
      [`Metro en ${m.n}`, metroTxt],
      ['Tráfico', `${HORA_PICO} ${CORREDOR}`],
    ],
    faq: [
      [`¿Está lloviendo en ${m.n} ahora?`, `La página muestra la lluvia medida por los pluviómetros de SIATA cerca de ${m.n} en este momento y su intensidad en mm/h.`],
      [`¿Hay Metro en ${m.n}?`, metroTxt],
    ],
    migas: [INICIO, { n: 'Municipios', r: '/como-ir/' }, { n: m.n, r: `/municipios/${m.slug}/` }],
    enlaces: [
      [`Cómo ir desde ${m.n}`, otros.map((b) => [`/como-ir/${rutaSlug(m, b)}/`, `De ${m.n} a ${b.n}`])],
      ['Otros municipios', otros.map((b) => [`/municipios/${b.slug}/`, b.n])],
      ['Temas', TEMAS],
    ],
  });
}

paginas.push({
  ruta: '/como-ir/',
  titulo: 'Cómo moverse entre municipios del Valle de Aburrá | Estado Medellín',
  descripcion: 'Cómo ir entre Medellín, Bello, Itagüí, Envigado, Sabaneta, La Estrella, Caldas, Copacabana, Girardota y Barbosa: Metro, buses de conexión, clima y tráfico en vivo.',
  h1: 'Cómo moverse entre municipios del Valle de Aburrá',
  lead: 'Elige tu origen y tu destino para ver si hay Metro directo, dónde hacer la conexión en bus y cómo están hoy la lluvia y el tráfico en ambos extremos del viaje.',
  bloques: [
    ['Con Metro directo', 'La Línea A une sin transbordos a Bello, Medellín, Itagüí, Envigado, Sabaneta y La Estrella.'],
    ['Con conexión en bus', 'Barbosa, Girardota y Copacabana se conectan en bus con la estación Niquía (Bello); Caldas, con la estación La Estrella.'],
    ['Antes de salir', 'Cada ruta abre la app con el origen y el destino listos para que veas la dificultad del viaje completo.'],
  ],
  migas: [INICIO, { n: 'Cómo ir', r: '/como-ir/' }],
  enlaces: MUN.map((a) => [`Desde ${a.n}`, MUN.filter((b) => b !== a).map((b) => [`/como-ir/${rutaSlug(a, b)}/`, `A ${b.n}`])]),
});

for (const a of MUN) {
  for (const b of MUN) {
    if (a === b) continue;
    const ruta = comoIr(a, b);
    const d = km(a, b);
    const dir = sector(a.punto, b.punto);
    const metroCorto = ruta.metro === 'directo' ? 'Sí, la Línea A es directa.' : ruta.metro === 'no' ? 'No hay Metro en este trayecto.' : 'No es directo: combina bus y Línea A.';
    paginas.push({
      ruta: `/como-ir/${rutaSlug(a, b)}/`,
      zona: a.zona,
      dest: { zona: b.zona, nombre: b.n },
      titulo: `De ${a.n} a ${b.n} hoy: Metro, clima y tráfico | Estado Medellín`,
      descripcion: `Cómo ir de ${a.n} a ${b.n}: ${metroCorto} Mira en vivo si llueve en ${b.n}, el estado del Metro y la dificultad del viaje antes de salir.`,
      h1: `Cómo ir de ${a.n} a ${b.n} hoy`,
      lead: `${b.n} queda a unos ${d} km en línea recta hacia el ${dir} de ${a.n}. Arriba ves en vivo la dificultad del viaje completo: el peor clima entre los dos municipios, el Metro y el tráfico.`,
      bloques: [
        ['En Metro', ruta.texto],
        ['En carro o bus', `${CORREDOR} ${HORA_PICO}`],
        [`Clima en ${b.n}`, `Consultamos los pluviómetros, el radar y el pronóstico de SIATA en ${b.n} y en ${a.n}, para que sepas si necesitas sombrilla al llegar.`],
      ],
      faq: [
        [`¿Hay Metro de ${a.n} a ${b.n}?`, ruta.texto],
        [`¿Qué tan lejos queda ${b.n} de ${a.n}?`, `Unos ${d} km en línea recta, hacia el ${dir}.`],
        [`¿Está lloviendo en ${b.n}?`, `La sección "Tu destino" de la página muestra la lluvia medida ahora en ${b.n} y el pronóstico de SIATA para el resto del día.`],
      ],
      migas: [INICIO, { n: 'Cómo ir', r: '/como-ir/' }, { n: `${a.n} a ${b.n}`, r: `/como-ir/${rutaSlug(a, b)}/` }],
      enlaces: [
        ['Ruta de regreso', [[`/como-ir/${rutaSlug(b, a)}/`, `De ${b.n} a ${a.n}`]]],
        [`Otros destinos desde ${a.n}`, MUN.filter((x) => x !== a && x !== b).map((x) => [`/como-ir/${rutaSlug(a, x)}/`, `A ${x.n}`])],
        ['Municipios', [[`/municipios/${a.slug}/`, `Clima en ${a.n}`], [`/municipios/${b.slug}/`, `Clima en ${b.n}`]]],
      ],
    });
  }
}

// ───────────────────────── Escritura ─────────────────────────

const plantilla = await readFile(join(RAIZ, 'plantilla', 'index.html'), 'utf8');
for (const marca of ['<!--SEO:HEAD-->', '<!--SEO:BODYATTR-->', '<!--SEO:CONTENT-->']) {
  if (!plantilla.includes(marca)) throw new Error(`Falta ${marca} en plantilla/index.html`);
}

// Limpia salidas generadas anteriores.
for (const dir of ['clima-medellin', 'metro-medellin', 'trafico-medellin', 'municipios', 'como-ir']) {
  await rm(join(PUBLIC, dir), { recursive: true, force: true });
}

for (const p of paginas) {
  const attrs = [
    p.zona && ` data-zona="${esc(p.zona)}"`,
    p.dest && ` data-dest-zona="${esc(p.dest.zona)}" data-dest-nombre="${esc(p.dest.nombre)}"`,
  ].filter(Boolean).join('');
  const html = plantilla
    .replace('<!--SEO:HEAD-->', head(p))
    .replace('<!--SEO:BODYATTR-->', attrs)
    .replace('<!--SEO:CONTENT-->', contenido(p));
  const destino = join(PUBLIC, p.ruta, 'index.html');
  await mkdir(dirname(destino), { recursive: true });
  await writeFile(destino, html);
}

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paginas.map((p) => `  <url><loc>${SITIO}${p.ruta}</loc><lastmod>${HOY}</lastmod><changefreq>hourly</changefreq><priority>${p.ruta === '/' ? '1.0' : p.ruta.split('/').length <= 3 ? '0.8' : '0.6'}</priority></url>`).join('\n')}
</urlset>
`;
await writeFile(join(PUBLIC, 'sitemap.xml'), sitemap);
await writeFile(join(PUBLIC, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /up/\nDisallow: /api/\n\nSitemap: ${SITIO}/sitemap.xml\n`);

console.log(`Generadas ${paginas.length} páginas + sitemap.xml + robots.txt`);
