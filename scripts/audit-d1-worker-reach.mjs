/**
 * 2026-11-29 — Les sondes "early hints" atteignent-elles notre Worker ?
 *
 * ATTENTION : la colonne est `userAgent` (PAS `requestHeaders` — piège
 * récurrent : ne jamais supposer les noms de colonnes D1, valider avec
 * PRAGMA table_info avant d'écrire la requête).
 *
 * On interroge la table CloudflareLog (D1 prod) : elle n'est alimentée QUE
 * par les requêtes qui ont atteint le Worker (log-drain / cron sync).
 * Si les early hints n'y figurent pas, c'est qu'ils sont générés et
 * expirés à l'edge sans jamais nous toucher.
 */
const T = process.env.CLOUDFLARE_API_TOKEN;
const ACC = '59cffdeaadf3809cc3d2039c43f836e0';
const DB = '22ad2e7f-1692-486e-9131-d6c4062012e1';

async function q(sql) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/${DB}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql }),
  });
  const j = await r.json();
  return j.result?.[0]?.results ?? j.errors;
}

const QUERIES = [
  ['total CloudflareLog', 'SELECT COUNT(*) AS n FROM CloudflareLog'],
  ['early hints', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%early hints%'"],
  ['GPTBot', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%GPTBot%'"],
  ['Chrome/146 (farm)', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%Chrome/146.0.0.0%'"],
  ['MJ12bot', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%MJ12bot%'"],
  ['Lightpanda', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%Lightpanda%'"],
  ['Examanet-UptimeCheck (nôtre)', "SELECT COUNT(*) AS n FROM CloudflareLog WHERE userAgent LIKE '%Examanet-UptimeCheck%'"],
];

for (const [label, sql] of QUERIES) {
  const res = await q(sql);
  const n = Array.isArray(res) ? res[0]?.n : null;
  console.log(`  ${label.padEnd(30)} ${n ?? JSON.stringify(res).slice(0, 120)}`);
}
