// Builds the Spanish home page (es/index.html) from index.html.
// Run after every edit to index.html:  node tools/build-es.mjs
// Visible text comes from the "es" dictionary in index.html. Search-engine text is below.
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
let html = fs.readFileSync(new URL('index.html', root), 'utf8');

const fail = (msg) => { throw new Error(msg); };
const replaceOnce = (from, to) => {
    if (html.split(from).length !== 2) fail(`Expected exactly one match for: ${from.slice(0, 80)}`);
    html = html.replace(from, () => to);
};
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// --- Spanish text for search engines and social previews ---
const title = 'Contabilidad para Negocios en San Diego | De la Mora Business Services';
const description = 'Contabilidad mensual, puesta al día de libros, administración de inventarios y asesoría para pequeñas y medianas empresas del Condado de San Diego. Atención en español. Consulta gratuita.';
const meta = {
    description,
    keywords: 'contabilidad San Diego, contabilidad para negocios, servicios contables en español, bookkeeping en español San Diego, puesta al día de libros, QuickBooks en español, conteo físico de inventario, administración de inventarios, control interno, asesoría de negocios, Chula Vista, El Cajon',
    'og:title': title,
    'og:description': description,
    'og:url': 'https://delamorabusiness.com/es/',
    'og:image': 'https://delamorabusiness.com/assets/share-es.jpg',
    'og:image:alt': 'De la Mora Business Services: Contabilidad e Inventarios para Negocios en San Diego',
    'og:locale': 'es_US',
    'og:locale:alternate': 'en_US',
    'twitter:title': title,
    'twitter:description': description,
    'twitter:image': 'https://delamorabusiness.com/assets/share-es.jpg',
};
const orgDescription = 'Servicios de contabilidad, administración de inventarios, diseño de control interno y asesoría de negocios para pequeñas y medianas empresas del Condado de San Diego, California.';
const faq = [
    ['¿Qué servicios de contabilidad ofrece De la Mora Business Services en el Condado de San Diego?',
        'Ofrecemos paquetes mensuales de contabilidad (Básico, Estándar y Premium) que incluyen conciliaciones de bancos y tarjetas, clasificación de transacciones, seguimiento de cuentas por cobrar y por pagar, soporte de nómina y estados financieros mensuales, además de la puesta al día de libros atrasados.'],
    ['¿Realizan conteos físicos de inventario en San Diego?',
        'Sí. Supervisamos conteos físicos de inventario, diagnósticos, conteos cíclicos, conciliación de diferencias entre registros y existencias, y valuación de inventarios para tiendas, almacenes, centros de distribución, mercados latinos y fabricantes del Condado de San Diego.'],
    ['¿Ofrecen sus servicios en español?',
        'Sí. Todos nuestros servicios, consultas, reportes y atención al cliente están disponibles en español y en inglés.'],
    ['¿Qué zonas del Condado de San Diego atienden?',
        'Atendemos todo el Condado de San Diego, incluyendo El Cajon, San Diego, Chula Vista, National City, Escondido, Carlsbad, Oceanside, San Marcos, Vista, La Mesa, Santee, Poway, Imperial Beach y Otay Mesa.'],
    ['¿Cómo funciona la consulta gratuita?',
        'Puede solicitarla en línea o llamar a Karla De la Mora al (619) 800-5102. Revisamos la situación inicial de sus libros, volumen de transacciones o inventario y le damos recomendaciones a la medida, sin compromiso.'],
];
const altText = {
    'Karla De la Mora - Financial Consultant': 'Karla De la Mora - Consultora Financiera',
    'Bookkeeping Reconciliation Process Workflow': 'Proceso de conciliación contable',
    'Inventory Checkup Diagnostic Illustration': 'Ilustración del diagnóstico de inventario',
    'Operating Model Design and Strengthening Internal Control Framework': 'Diseño del modelo operativo y fortalecimiento del control interno',
};

// --- Visible text, from the dictionary in index.html ---
const dictMatch = html.match(/const translations = (\{[\s\S]*?\n        \});/) ?? fail('Dictionary not found');
const es = vm.runInNewContext(`(${dictMatch[1]})`).es;
const text = (key) => es[key] ?? fail(`No Spanish text for "${key}"`);

const tagRe = /<([a-z0-9]+)\b[^>]*\sdata-i18n="([^"]+)"[^>]*>/g;
let out = '', pos = 0, m;
while ((m = tagRe.exec(html))) {
    const start = tagRe.lastIndex;
    const nested = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'g');
    nested.lastIndex = start;
    let depth = 1, t;
    while (depth && (t = nested.exec(html))) depth += t[1] ? -1 : 1;
    if (depth) fail(`Unclosed <${m[1]}> for "${m[2]}"`);
    out += html.slice(pos, start) + text(m[2]);
    pos = tagRe.lastIndex = t.index;
}
html = out + html.slice(pos);

html = html.replace(/<[^>]*\sdata-i18n-ph="([^"]+)"[^>]*>/g, (tag, key) =>
    tag.replace(/placeholder="[^"]*"/, () => `placeholder="${attr(text(key))}"`));

// --- Head ---
replaceOnce('<html lang="en">', '<!-- Generated from index.html by tools/build-es.mjs. Do not edit this file by hand. -->\n<html lang="es">');
html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${attr(title)}</title>`);
for (const [name, value] of Object.entries(meta)) {
    const re = new RegExp(`(<meta (?:name|property)="${name}" content=")[^"]*(")`);
    if (!re.test(html)) fail(`Meta tag not found: ${name}`);
    html = html.replace(re, (_, a, b) => a + attr(value) + b);
}
replaceOnce('<link rel="canonical" href="https://delamorabusiness.com/">', '<link rel="canonical" href="https://delamorabusiness.com/es/">');
html = html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/, (_, a, json, b) => {
    const data = JSON.parse(json);
    const byId = (id) => data['@graph'].find((n) => n['@id'].endsWith(id)) ?? fail(`No ${id} in structured data`);
    byId('#organization').description = orgDescription;
    const page = byId('#faq');
    page['@id'] = 'https://delamorabusiness.com/es/#faq';
    page.inLanguage = 'es';
    page.mainEntity = faq.map(([name, answer]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text: answer } }));
    return `${a}\n${JSON.stringify(data, null, 2)}\n${b}`;
});

// --- Body details: language switch, image descriptions, and paths one folder up ---
html = html.replaceAll('<a href="./" class="lang-btn active" data-lang="en"', '<a href="../" class="lang-btn" data-lang="en"')
    .replaceAll('<a href="es/" class="lang-btn" data-lang="es"', '<a href="./" class="lang-btn active" data-lang="es"')
    .replaceAll('href="index.html"', 'href="./"')
    .replaceAll('href="about.html"', 'href="../about.html"')
    .replaceAll('href="site.webmanifest"', 'href="../site.webmanifest"')
    .replaceAll('"assets/', '"../assets/')
    .replaceAll("url('assets/", "url('../assets/")
    .replaceAll('aria-label="Toggle navigation menu"', 'aria-label="Abrir menú de navegación"')
    .replaceAll('aria-label="Call (619)', 'aria-label="Llamar al (619)').replaceAll('title="Call (619)', 'title="Llamar al (619)')
    .replaceAll('aria-label="Email Karla', 'aria-label="Escribir a Karla').replaceAll('title="Email Karla', 'title="Escribir a Karla');
for (const [en, esAlt] of Object.entries(altText)) replaceOnce(`alt="${en}"`, `alt="${esAlt}"`);

// The dictionary is only needed in index.html
html = html.replace(/\n[^\n]*\n        const translations = \{[\s\S]*?\n        \};\n/, '\n');

if (html.includes('Ã')) fail('Broken accents in the output');
fs.mkdirSync(new URL('es/', root), { recursive: true });
fs.writeFileSync(new URL('es/index.html', root), html);
console.log('Wrote es/index.html');
