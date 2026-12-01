import fs from 'node:fs';

// 1) On extrait les fonctions du lecteur depuis la ROUTE REELLE (pas une copie) :
//    les annotations TS sont retirees, le corps est evalue tel quel.
const ROUTE = process.argv[2] || '/workspace/edutunisie/.worktrees/feat-metric-aggregation-2026-12-01/src/app/api/cron/monitor-alerts/route.ts';
let src = fs.readFileSync(ROUTE, 'utf8');
const start = src.indexOf('interface MetricStats');
const end = src.indexOf('/**\n * Cl');
if (start < 0 || end < 0) { console.log('extraction impossible'); process.exit(1); }
let block = src.slice(start, end);
block = block.replace(/interface MetricStats[\s\S]*?\n}\n/, '');
block = block.replace(/interface MetricSample[\s\S]*?\n}\n/, '');
block = block.replace(/: MetricSample\[\]/g, '').replace(/: MetricSample/g, '').replace(/: any/g, '').replace(/: number\[\]/g, '').replace(/\| null/g, '').replace(/ as any/g, '');
block = block.replace(/const P95_THRESHOLD_MS = \d+;/, 'const P95_THRESHOLD_MS = 2500;');
const factory = new Function('P95_THRESHOLD_MS', block + '\nreturn { legacySample, aggregateSamples, parseMetricSamples };');
const { legacySample, aggregateSamples, parseMetricSamples } = factory(2500);
console.log('fonctions extraites de la route : OK');

// 2) Valeurs REELLES du namespace dev (v2) + un legacy fabriqué
const ACC = '59cffdeaadf3809cc3d2039c43f836e0';
const NS = '62038d4c6b224715b6c0223c948c1ffe';
const H = { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN };
const BUCKET_MS = 10 * 60 * 1000;
const now = Date.now();
const buckets = [];
for (let i = 0; i < 3; i++) buckets.push(String(Math.floor((now - i * BUCKET_MS) / BUCKET_MS)).padStart(10, '0'));
const keys = [];
for (const b of buckets) {
  const j = await (await fetch('https://api.cloudflare.com/client/v4/accounts/' + ACC + '/storage/kv/namespaces/' + NS + '/keys?prefix=metric:' + b + ':&limit=1000', { headers: H })).json();
  for (const k of (j.result || [])) keys.push(k.name);
}
console.log('cles de metriques dev trouvees :', keys.length);

const stats = new Map();
function absorb(samples) {
  for (const m of samples) {
    if (!stats.has(m.path)) stats.set(m.path, { total: 0, errors: 0, slow: 0, latencies: [] });
    const s = stats.get(m.path);
    s.total += m.count; s.errors += m.errors; s.slow += m.slow; s.latencies.push(...m.latencies);
  }
}
for (const k of keys) {
  const raw = await (await fetch('https://api.cloudflare.com/client/v4/accounts/' + ACC + '/storage/kv/namespaces/' + NS + '/values/' + encodeURIComponent(k), { headers: H })).text();
  absorb(parseMetricSamples(raw));
}
// legacy (ancien format) : 25 requetes, dont 3 en 5xx et 2 lentes
const legacy = [];
for (let i = 0; i < 25; i++) legacy.push(JSON.stringify({ path: '/fr', durationMs: i < 2 ? 4000 : 100, statusCode: i < 3 ? 500 : 200, ts: Date.now() }));
for (const l of legacy) absorb(parseMetricSamples(l));

console.log('\n--- stats reconstruites par le lecteur ---');
for (const [p, s] of stats) {
  const sorted = [...s.latencies].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const slowNeeded = s.total - Math.floor(0.95 * s.total);
  console.log(p, '| total', s.total, '| erreurs', s.errors, '| lentes(>2500ms)', s.slow,
    '| p95 approx', p95, '| p95>seuil (formule exacte):', s.slow >= slowNeeded);
}
// cas d'alerte : legacy seul -> 2 lentes sur 25, MIN_SLOW=2 -> pas d'alerte (p95 = 100ms)
const fr = stats.get('/fr');
const sorted = [...fr.latencies].sort((a, b) => a - b);
const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
const slowNeeded = fr.total - Math.floor(0.95 * fr.total);
console.log('\nverif legacy seul : p95', p95, '| slow', fr.slow, '| seuil lent requis', slowNeeded,
  '| alerte attendue =', (fr.slow >= slowNeeded && fr.slow >= 2));
console.log('parseur legacy seul :', JSON.stringify(legacySample(JSON.parse(legacy[0]))));
console.log('parseur v2 reel     :', JSON.stringify(aggregateSamples(JSON.parse(JSON.stringify({ v: 2, minute: 1, paths: { '/x': { n: 3, e: 1, s: 2, lat: [10, 20] } } })))));
