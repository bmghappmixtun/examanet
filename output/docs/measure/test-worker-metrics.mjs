// Test de regression du code metrique des workers :
//   (a) aucune exception avalee (les catch ne sont plus muets),
//   (b) UNE cle KV par minute et non une par requete,
//   (c) compteurs exacts (total / erreurs 5xx / requetes > 2500 ms),
//   (d) aucune perte de comptage entre les minutes.
//
// usage: node test-worker-metrics.mjs <worker.js> [...]
import fs from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) { console.log('usage: node test-worker-metrics.mjs <worker.js> ...'); process.exit(1); }

let failures = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  // On extrait depuis le PREMIER des deux marqueurs : si le helper de seau a disparu,
  // le bloc compile quand meme et l'erreur ressort a l'execution (ReferenceError).
  const iB = src.indexOf('const METRIC_BUCKET_MS');
  const iF = src.indexOf('const METRIC_FLUSH_MS');
  const i = iB < 0 ? iF : (iF < 0 ? iB : Math.min(iB, iF));
  const j = src.indexOf('import openNextWorker');
  if (i < 0 || j < 0 || j < i) { console.log('FAIL ' + file + ' : bloc metrique introuvable'); failures++; continue; }
  const block = src.slice(i, j);

  const writes = [];
  const warns = [];
  const env = { APP_CACHE: { put: (k, v, o) => { writes.push({ k, v, o }); return Promise.resolve(); } } };
  const ctx = { waitUntil: () => {} };

  // horloge mockee AVANT l'eval (le module s'initialise avec cette horloge)
  const realNow = Date.now;
  let clock = Date.parse('2026-12-01T17:00:10Z');
  Date.now = () => clock;
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));

  let api;
  try {
    api = new Function('env', 'ctx', block + '\nreturn { recordMetric, metricBucket };')(env, ctx);
  } catch (e) {
    Date.now = realNow; console.warn = origWarn;
    console.log('FAIL ' + file + ' : bloc metrique non compilable -> ' + e.message); failures++; continue;
  }

  try {
    for (let n = 0; n < 25; n++) api.recordMetric(env, ctx, '/fr', n < 3 ? 500 : 200, n < 2 ? 4000 : 120);   // minute A
    clock += 60 * 1000;
    api.recordMetric(env, ctx, '/fr', 200, 100);                                                              // minute B : vide A
    for (let n = 0; n < 24; n++) api.recordMetric(env, ctx, '/ar', 200, 90);                                  // minute B
    clock += 60 * 1000;
    api.recordMetric(env, ctx, '/fr', 200, 100);                                                              // minute C : vide B
  } finally {
    Date.now = realNow; console.warn = origWarn;
  }

  const problems = [];
  if (warns.length) problems.push('avertissements (exception avalee ?) : ' + JSON.stringify(warns));
  if (writes.length !== 2) problems.push('nombre de writes : ' + writes.length + ' (2 attendu : une par minute pleine)');

  let totalN = 0;
  writes.forEach((w, idx) => {
    const parts = w.k.split(':');
    if (parts.length !== 4) problems.push('cle invalide (4 segments) : ' + w.k);
    if (!/^metric:\d+:\d+:[0-9a-f]+$/.test(w.k)) problems.push('cle hors format : ' + w.k);
    let p; try { p = JSON.parse(w.v); } catch { problems.push('valeur non JSON'); return; }
    if (p.v !== 2) problems.push('version de payload : ' + p.v);
    if (!p.paths) { problems.push('paths manquant'); return; }
    const n0 = p.paths['/fr']; const n1 = p.paths['/ar'];
    if (idx === 0) {
      if (!n0 || n0.n !== 25) problems.push('minute A : n = ' + (n0 && n0.n) + ' (25 attendu)');
      if (n0 && n0.e !== 3) problems.push('minute A : e = ' + n0.e + ' (3 attendu)');
      if (n0 && n0.s !== 2) problems.push('minute A : s = ' + n0.s + ' (2 attendu)');
    } else {
      if (!n1 || n1.n !== 24) problems.push('minute B : n(/ar) = ' + (n1 && n1.n) + ' (24 attendu)');
      if (!n0 || n0.n !== 1) problems.push('minute B : n(/fr) = ' + (n0 && n0.n) + ' (1 attendu)');
    }
    for (const path of Object.keys(p.paths)) totalN += p.paths[path].n;
  });
  if (totalN !== 50) problems.push('compteurs total = ' + totalN + ' (50 attendu : aucune perte)');

  if (problems.length) { console.log('FAIL ' + file); problems.forEach(p => console.log('      - ' + p)); failures++; }
  else console.log('OK   ' + file + ' : 26 requetes -> 1 ecriture/minute, compteurs exacts, aucune exception');
}

if (failures) { console.log('\n' + failures + ' fichier(s) en echec'); process.exit(1); }
console.log('\nTous les workers passent le test metrique.');
