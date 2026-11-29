/**
 * 2026-11-29 — Profilage de la signature d'en-têtes sur le trafic réel (6 h).
 *
 * Source : Workers Observability (dataset cloudflare-workers, service
 * examanet-prod) → chaque événement contient l'INTÉGRALITÉ des en-têtes
 * de la requête (`$workers.event.request.headers`).
 *
 * But : valider sur données réelles la signature qui distingue le farm
 * (client HTTP brut qui n'exécute pas de JS) des vrais navigateurs, et
 * recenser précisément ce qu'il faut EXEMPTER.
 *
 * Rappel (Firefox !) : Firefox n'envoie PAS de `sec-ch-ua` (pas de client
 * hints) mais envoie `sec-fetch-dest` + `sec-fetch-mode` ⇒ sig2, pas sig0.
 * ⇒ un discriminant basé sur sec-ch-ua seul casserait Firefox.
 *
 * sig = nombre d'en-têtes parmi {sec-ch-ua, sec-fetch-dest, sec-fetch-mode}
 *   sig3 = navigateur moderne (Chrome/Edge/Safari)
 *   sig2 = Firefox / Safari ancien (sec-fetch mais pas sec-ch-ua)
 *   sig0 = client HTTP brut (curl, python-requests, headless sans JS)
 *
 * Usage : node scripts/profile-header-signature.mjs [heures]
 */

const T = process.env.CLOUDFLARE_API_TOKEN;
const ACC = '59cffdeaadf3809cc3d2039c43f836e0';
const HOURS = Number(process.argv[2] || 6);

if (!T) { console.error('CLOUDFLARE_API_TOKEN absent'); process.exit(1); }

/** Crawlers légitimes : autorisés explicitement par notre robots.txt. */
const EXEMPT_UA = [
  'GPTBot', 'bingbot', 'Googlebot', 'Google-InspectionTool', 'GoogleAssociationService',
  'UptimeRobot', 'Checkly', 'facebookexternalhit', 'cohere-ai', 'Applebot',
  'KimiBot', 'Kimi-SearchBot', 'Qwenbot', 'Bravebot', 'PerplexityBot',
  'ClaudeBot', 'CCBot', 'PetalBot', 'Bytespider', 'Amazonbot',
  'Examanet-UptimeCheck', 'GPTBot', 'ChatGPT-User', 'OAI-SearchBot',
];
const EXEMPT_PATH = ['/api/cron/', '/api/health', '/api/agent/session-start', '/api/status/'];

async function fetchEvents(hours) {
  const now = Math.floor(Date.now() / 1000);
  const past = now - hours * 3600;
  const body = {
    queryId: 'prof-' + Date.now(),
    timeframe: { from: past * 1000, to: now * 1000 },
    parameters: {
      datasets: ['cloudflare-workers'],
      filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: 'examanet-prod' }],
      calculations: [], groupBys: [], havings: [],
    },
    view: 'events',
    limit: 1500,
  };
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/workers/observability/telemetry/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  return j?.result?.events?.events || [];
}

const isExemptUa = (ua) => EXEMPT_UA.some((u) => ua.includes(u));
const isExemptPath = (p) => EXEMPT_PATH.some((x) => p.startsWith(x));

(async () => {
  const events = await fetchEvents(HOURS);
  console.log(`=== Profilage signature d'en-têtes — ${events.length} événements / ${HOURS} h ===\n`);

  const rows = [];
  for (const e of events) {
    const req = e.$workers?.event?.request;
    if (!req) continue;
    const h = req.headers || {};
    const url = req.url || '';
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    rows.push({
      ua: h['user-agent'] || '',
      country: req.cf?.country || '?',
      path,
      sig: (h['sec-ch-ua'] ? 1 : 0) + (h['sec-fetch-dest'] ? 1 : 0) + (h['sec-fetch-mode'] ? 1 : 0),
      hasCH: !!h['sec-ch-ua'], hasDest: !!h['sec-fetch-dest'], hasMode: !!h['sec-fetch-mode'],
      accept: h['accept'] || '',
      acceptLang: h['accept-language'] || '',
      ref: h['referer'] || '',
      ip: h['cf-connecting-ip'] || '',
    });
  }
  const total = rows.length;
  const pct = (n) => ((100 * n) / total).toFixed(1) + '%';

  console.log('--- répartition signature ---');
  for (const s of [3, 2, 1, 0]) {
    const n = rows.filter((r) => r.sig === s).length;
    console.log(`  sig${s} : ${String(n).padStart(5)}  ${pct(n)}`);
  }

  // --- La population sig0, exemptée ou pas ---
  const sig0 = rows.filter((r) => r.sig === 0);
  const exempt = sig0.filter((r) => isExemptUa(r.ua) || isExemptPath(r.path));
  const target = sig0.filter((r) => !isExemptUa(r.ua) && !isExemptPath(r.path));
  console.log(`\n--- sig0 : ${sig0.length} au total ---`);
  console.log(`  exemptés (crawlers légitimes + monitoring) : ${exempt.length}`);
  console.log(`  CIBLE (non exemptés)                        : ${target.length}  (${pct(target.length)} du trafic)`);

  const byUa = new Map();
  for (const r of target) byUa.set(r.ua, (byUa.get(r.ua) || 0) + 1);
  console.log('\n  --- CIBLE par UA ---');
  for (const [ua, n] of [...byUa.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`    ${String(n).padStart(4)}  ${ua.slice(0, 100)}`);
  }

  const byCountry = new Map();
  for (const r of target) byCountry.set(r.country, (byCountry.get(r.country) || 0) + 1);
  console.log('\n  --- CIBLE par pays ---');
  console.log('    ' + [...byCountry.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([c, n]) => `${c}:${n}`).join('  '));

  const byPath = new Map();
  for (const r of target) byPath.set(r.path, (byPath.get(r.path) || 0) + 1);
  console.log('\n  --- CIBLE par path (top 15) ---');
  for (const [p, n] of [...byPath.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`    ${String(n).padStart(4)}  ${p.slice(0, 70)}`);

  const byIp = new Map();
  for (const r of target) byIp.set(r.ip, (byIp.get(r.ip) || 0) + 1);
  const ipCounts = [...byIp.values()];
  console.log(`\n  --- CIBLE : ${byIp.size} IP distinctes pour ${target.length} requêtes (${(target.length / Math.max(byIp.size, 1)).toFixed(1)} req/IP)`);
  console.log(`      max requêtes sur une IP : ${Math.max(...ipCounts, 0)}`);

  console.log('\n  --- CIBLE : en-têtes complémentaires (échantillon) ---');
  const sample = target.slice(0, 5);
  for (const r of sample) {
    console.log(`    accept="${r.accept.slice(0, 60)}" | accept-language="${r.acceptLang.slice(0, 24)}" | referer="${r.ref.slice(0, 40)}" | ${r.country}`);
  }
  const accCounts = new Map();
  for (const r of target) accCounts.set(r.accept.slice(0, 40), (accCounts.get(r.accept.slice(0, 40)) || 0) + 1);
  console.log('\n  --- CIBLE : top Accept ---');
  for (const [a, n] of [...accCounts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6)) console.log(`    ${String(n).padStart(4)}  "${a}"`);

  // --- Contrôle de faux positif : un vrai navigateur TN matche-t-il le discriminant ? ---
  const tn = rows.filter((r) => r.country === 'TN');
  const tnTarget = tn.filter((r) => !isExemptUa(r.ua) && !isExemptPath(r.path) && r.sig === 0);
  console.log(`\n--- CONTRÔLE faux positif ---`);
  console.log(`  trafic TN total : ${tn.length}`);
  console.log(`  trafic TN qui matche le discriminant (sig0, non exempté) : ${tnTarget.length}`);
  for (const r of tnTarget.slice(0, 8)) console.log(`    ${r.ua.slice(0, 90)} | ${r.path.slice(0, 40)}`);
  const tnSig2 = tn.filter((r) => r.sig === 2).length;
  console.log(`  (rappel : TN sig2 = ${tnSig2} → Firefox/anciens, PAS matchés par le discriminant)`);

  // --- Le UA macOS du farm matche-t-il aussi des navigateurs réels ? ---
  const macUa = [...byUa.entries()][0]?.[0] || '';
  if (macUa) {
    const sameUa = rows.filter((r) => r.ua === macUa);
    const sig3same = sameUa.filter((r) => r.sig === 3).length;
    console.log(`\n--- UA cible "${macUa.slice(0, 60)}" ---`);
    console.log(`  occurrences totales : ${sameUa.length}  dont sig3 (vrais navigateurs) : ${sig3same}`);
    const cc = new Map();
    for (const r of sameUa) cc.set(r.country, (cc.get(r.country) || 0) + 1);
    console.log(`  pays : ${[...cc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => `${c}:${n}`).join('  ')}`);
  }
})();
