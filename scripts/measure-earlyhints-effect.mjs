/**
 * 2026-11-29 — Mesure de l'effet du réglage de zone `early_hints = off`.
 *
 * Rappel du contexte (mesuré le 29/11) :
 *   - 100 % des 504 de la zone sont des sondes de prefetch edge ("early hints") ;
 *   - ces sondes n'atteignent JAMAIS le Worker (0 ligne dans CloudflareLog) ;
 *   - elles ne consomment donc pas D1, mais gonflent le compteur de requêtes
 *     et saturent les quotas edge de la zone.
 *
 * On lit donc le nombre de 504 et le total de requêtes PAR HEURE via
 * GraphQL, pour voir le point de rupture de la courbe.
 *
 * ⚠️ Le schéma GraphQL a été refactoré (constaté le 29/11) :
 *   - le point d'entrée zone est `viewer.zones` mais le token n'a QUE le
 *     droit compte (`com.cloudflare.api.account.zone.analytics.read`) ⇒ on
 *     passe par `viewer.accounts` + filtre `clientRequestHTTPHost_in` ;
 *   - l'argument `groupBy` n'existe PLUS : le grouping découle désormais de
 *     la sélection `dimensions { ... }` ;
 *   - `httpRequests1dGroups` a son propre filtre (pas de `datetime_geq`).
 *
 * Usage : node scripts/measure-earlyhints-effect.mjs [heures]
 */

const T = process.env.CLOUDFLARE_API_TOKEN;
const ACC = '59cffdeaadf3809cc3d2039c43f836e0';
const HOSTS = ['examanet.com'];
const HOURS = Number(process.argv[2] || 36);

if (!T) { console.error('CLOUDFLARE_API_TOKEN absent'); process.exit(1); }

const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

async function graphql(query, variables) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return r.json();
}

const QUERY = `query ($acctId: String!, $gte: Time!, $lt: Time!, $hosts: [String!]) {
  viewer {
    accounts(filter: {accountTag: $acctId}) {
      httpRequestsAdaptiveGroups(
        limit: 10000,
        filter: {datetime_geq: $gte, datetime_lt: $lt, clientRequestHTTPHost_in: $hosts}
      ) {
        count
        dimensions { datetimeHour edgeResponseStatus }
      }
    }
  }
}`;

(async () => {
  const now = new Date();
  const from = new Date(now.getTime() - HOURS * 3600 * 1000);
  console.log(`=== 504 / requêtes par heure — examanet.com (${HOURS} h) ===`);
  console.log(`  fenêtre : ${iso(from)} → ${iso(now)}\n`);

  const j = await graphql(QUERY, { acctId: ACC, gte: iso(from), lt: iso(now), hosts: HOSTS });
  if (j?.errors?.length) { console.log('  ERREUR :', JSON.stringify(j.errors).slice(0, 400)); process.exit(1); }
  const groups = j?.data?.viewer?.accounts?.[0]?.httpRequestsAdaptiveGroups || [];
  if (!groups.length) { console.log('  aucune donnée'); process.exit(1); }
  console.log(`  ${groups.length} groupes\n`);

  const byHour = new Map();
  for (const g of groups) {
    const h = g.dimensions?.datetimeHour;
    const s = String(g.dimensions?.edgeResponseStatus);
    const n = g.count ?? 0;
    if (!h) continue;
    const e = byHour.get(h) || { total: 0, s504: 0, byStatus: {} };
    e.total += n;
    e.byStatus[s] = (e.byStatus[s] || 0) + n;
    if (s === '504') e.s504 += n;
    byHour.set(h, e);
  }

  const hours = [...byHour.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  console.log('  heure UTC              total      504     504%    top statuts');
  console.log('  ' + '-'.repeat(74));
  for (const [h, e] of hours) {
    const hh = String(h).replace('T', ' ').replace(':00:00Z', '');
    const pct = e.total ? ((e.s504 / e.total) * 100).toFixed(1) : '0.0';
    const top = Object.entries(e.byStatus).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([s, n]) => `${s}:${n}`).join(' ');
    console.log(`  ${hh.padEnd(20)} ${String(e.total).padStart(7)} ${String(e.s504).padStart(8)} ${String(pct).padStart(8)}    ${top}`);
  }

  const with504 = hours.filter(([, e]) => e.s504 > 0);
  const lastWith504 = with504.length ? with504[with504.length - 1][0] : null;
  console.log(`\n  dernière heure avec des 504 : ${lastWith504 || '(aucune dans la fenêtre)'}`);
  if (lastWith504) {
    const after = hours.filter(([h]) => String(h) > String(lastWith504));
    const before = hours.filter(([h]) => String(h) <= String(lastWith504));
    const sum = (arr, f) => arr.reduce((a, [, e]) => a + f(e), 0);
    console.log(`  avant : ${before.length} h, ${sum(before, e => e.total)} req, ${sum(before, e => e.s504)} × 504`);
    console.log(`  après : ${after.length} h, ${sum(after, e => e.total)} req, ${sum(after, e => e.s504)} × 504`);
    if (before.length && after.length) {
      console.log(`  → volume horaire moyen : ${(sum(before, e => e.total) / before.length).toFixed(0)} → ${(sum(after, e => e.total) / after.length).toFixed(0)} req/h`);
      console.log(`  → 504 horaire moyen     : ${(sum(before, e => e.s504) / before.length).toFixed(0)} → ${(sum(after, e => e.s504) / after.length).toFixed(0)} /h`);
    }
  }
})();
