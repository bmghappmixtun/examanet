// Verification de l'equivalence des decisions d'alerte :
//   ANCIEN : p95 = sorted[floor(0.95*n)][n] > 2500  &&  slowCount >= 2
//   NOUVEAU: slowCount >= n - floor(0.95*n)       &&  slowCount >= 2
// avec les latences plafonnees a l'affichage (la liste n'est plus complete).
// + simulation du volume d'ecritures KV : 1 cle/requete vs 1 cle/minute/isolate.

const P95_THRESHOLD_MS = 2500;
const MIN_SLOW_SAMPLES = 2;
const MAX_LATENCIES = 60;

function oldDecision(lat) {
  const s = [...lat].sort((a, b) => a - b);
  const p95 = s[Math.floor(s.length * 0.95)] || 0;
  const slow = s.filter((d) => d > P95_THRESHOLD_MS).length;
  return { alert: p95 > P95_THRESHOLD_MS && slow >= MIN_SLOW_SAMPLES, p95, slow };
}

function newDecision(count, slow) {
  const slowNeeded = count - Math.floor(0.95 * count);
  return { alert: slow >= slowNeeded && slow >= MIN_SLOW_SAMPLES, slowNeeded };
}

// --- 1) equivalence sur 20000 tirages aleatoires -------------------------------
let checked = 0;
let mismatch = 0;
for (let trial = 0; trial < 20000; trial++) {
  const n = 1 + Math.floor(Math.random() * 400);
  const slowProb = [0, 0.001, 0.02, 0.05, 0.06, 0.1, 0.5, 1][Math.floor(Math.random() * 8)];
  const lat = [];
  for (let i = 0; i < n; i++) {
    const slow = Math.random() < slowProb;
    lat.push(slow ? 2500 + Math.random() * 5000 : Math.random() * 2400);
  }
  const oldR = oldDecision(lat);
  const slowExact = lat.filter((d) => d > P95_THRESHOLD_MS).length;
  const newR = newDecision(n, slowExact);
  checked++;
  if (oldR.alert !== newR.alert) {
    mismatch++;
    if (mismatch <= 3) console.log('MISMATCH n=' + n, 'old', oldR, 'new', newR);
  }
}
console.log('equivalence p95 : ' + checked + ' tirages, ' + mismatch + ' ecarts');

// --- 2) cas limites explicites --------------------------------------------------
const edge = [
  { n: 20, slow: 0 }, { n: 20, slow: 1 }, { n: 20, slow: 2 }, { n: 20, slow: 19 }, { n: 20, slow: 20 },
  { n: 100, slow: 4 }, { n: 100, slow: 5 }, { n: 100, slow: 6 }, { n: 100, slow: 95 },
  { n: 21, slow: 1 }, { n: 21, slow: 2 }, { n: 40, slow: 2 }, { n: 41, slow: 2 },
];
let edgeBad = 0;
for (const c of edge) {
  const lat = [];
  for (let i = 0; i < c.n; i++) {
    lat.push(i < c.slow ? 4000 : 100); // les c.slow premiers sont lents
  }
  const o = oldDecision(lat);
  const nn = newDecision(c.n, c.slow);
  if (o.alert !== nn.alert) { edgeBad++; console.log('EDGE MISMATCH', c, o, nn); }
}
console.log('cas limites : ' + edge.length + ' verifies, ' + edgeBad + ' ecarts');

// --- 3) plafonnement des latences : l'affichage degrade, la decision non ---------
let capBad = 0;
for (let trial = 0; trial < 5000; trial++) {
  const n = 20 + Math.floor(Math.random() * 300);
  const slowProb = Math.random() * 0.2;
  const lat = [];
  for (let i = 0; i < n; i++) lat.push(Math.random() < slowProb ? 3000 + Math.random() * 4000 : Math.random() * 2000);
  const slowExact = lat.filter((d) => d > P95_THRESHOLD_MS).length;
  const capped = lat.slice(0, MAX_LATENCIES);           // plafonnement a l'affichage
  const o = oldDecision(lat);
  const nn = newDecision(n, slowExact);                  // decision sur compteurs exacts
  const capDisplay = oldDecision(capped);                // p95 approxime (affichage)
  if (o.alert !== nn.alert) capBad++;
  if (n > MAX_LATENCIES && capDisplay.p95 > P95_THRESHOLD_MS && o.p95 <= P95_THRESHOLD_MS) {
    // affichage pessimiste possible : sans effet sur la decision
  }
}
console.log('plafonnement : ' + capBad + ' ecarts de decision');

// --- 4) simulation du volume d'ecritures KV -------------------------------------
function simulate(requestsPerMinute, minutes, isolates) {
  // ancien : 1 cle par requete ; nouveau : 1 cle par minute et par isolate
  const oldWrites = requestsPerMinute * minutes;
  const newWrites = minutes * Math.min(isolates, Math.max(1, requestsPerMinute));
  return { oldWrites, newWrites, ratio: (newWrites / oldWrites) * 100 };
}
for (const rpm of [4.75, 30, 100]) {
  const s = simulate(rpm, 1440, 3);
  console.log('requetes/min=' + rpm + ' : ancien ' + s.oldWrites + ' ecritures/j, nouveau ' + s.newWrites + ' (' + s.ratio.toFixed(0) + ' %)');
}
