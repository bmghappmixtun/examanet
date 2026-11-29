/**
 * 2026-11-29 — Test WAF : la signature du farm est-elle exprimable en WAF ?
 *
 * CE QU'ON SAIT (mesuré) :
 *   - l'ABSENCE d'en-tête n'est PAS exprimable (`eq ""`, `len()==0`,
 *     `not(ne "")` échouent tous) ;
 *   - une VALEUR présente matche (`sec-fetch-mode[0] eq "navigate"` → 403) ;
 *   - `contains` sur `sec-ch-ua` ne matchait pas (à confirmer : header
 *     client-hint ignoré, ou `contains` inopérant sur les en-têtes ?).
 *
 * LE SIGNE DU FARM (observability, 1 h de trafic réel) :
 *   UA navigateur (Chrome/Safari/Firefox) + accept « star-slash-star »
 *   + AUCUN sec-ch-ua / sec-fetch-dest / sec-fetch-mode
 *   + accept-language ABSENT
 *   → macromachine US qui scrape /fr/ressources/* (~2 000 req/jour)
 *
 * Les vrais navigateurs n'envoient JAMAIS cet Accept minimal (ils envoient
 * « text/html,... »), et aucun crawler légitime ne le fait non plus
 * (GPTBot, bingbot, Googlebot, Checkly... ont tous un Accept navigateur
 * ou star-slash-star MAIS avec un UA non-navigateur).
 *
 * ⇒ SI l'égalité sur la VALEUR du header Accept matche en WAF, on peut
 *   bloquer le farm À L'EDGE (zéro coût Worker/D1, réversible, sans code).
 *
 * Usage : node scripts/diagnose-accept-rule.mjs
 */

import { execFile } from 'node:child_process';

const T = process.env.CLOUDFLARE_API_TOKEN;
const ZONE = 'b176a06db827519a2fc9aff58cdfa34d';
const RULESET = 'e4f246408a584afda5dc59e26862e594';
const PROBE = 'https://examanet.com/robots.txt';
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

if (!T) { console.error('CLOUDFLARE_API_TOKEN absent'); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}
const listRules = async () => (await api('GET', `/rulesets/${RULESET}`))?.result?.rules || [];

async function createRule(expression, description) {
  const ref = 'diag3-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const d = await api('POST', `/rulesets/${RULESET}/rules`, {
    action: 'block', description, expression, enabled: true, ref,
  });
  if (!d?.success) {
    const e = (d?.errors || [])[0] || {};
    return { ok: false, code: e.code, message: String(e.message || '').slice(0, 220) };
  }
  for (let i = 0; i < 10; i++) {
    await sleep(700);
    const f = (await listRules()).find((r) => r.ref === ref);
    if (f) return { ok: true, id: f.id };
  }
  return { ok: false, message: 'id introuvable' };
}

async function deleteRule(id) {
  for (let i = 0; i < 12; i++) {
    await api('DELETE', `/rulesets/${RULESET}/rules/${id}`);
    await sleep(900);
    if (!(await listRules()).some((r) => r.id === id)) return { ok: true };
  }
  return { ok: false };
}

function probe(headers, ua = CHROME) {
  return new Promise((resolve) => {
    const args = ['-sS', '-o', '/dev/null', '-w', '%{http_code}|%header{cf-mitigated}', '-A', ua, ...headers, PROBE];
    execFile('curl', args, (err, stdout) => {
      if (err) return resolve({ status: 'ERR' });
      const [status, mitigated] = String(stdout).trim().split('|');
      resolve({ status: Number(status), mitigated: mitigated || '' });
    });
  });
}

/* Profils : ce qu'on veut attraper (farm) vs ce qu'on veut laisser passer */
const FARM = { label: 'FARM (Chrome spoof + accept: */*)', headers: ['-H', 'accept: */*'], expect: 403 };
const BROWSER = { label: 'navigateur (accept navigateur)', headers: ['-H', 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'], expect: 200 };
const CRAWLER = { label: 'crawler (GPTBot, accept */*)', headers: ['-H', 'accept: */*'], ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)', expect: 200 };

const TESTS = [
  {
    label: 'T1 — accept[0] eq "*/*"',
    expr: 'http.request.headers["accept"][0] eq "*/*"',
    probes: [FARM, BROWSER],
  },
  {
    label: 'T2 — accept[0] contains "*/*"',
    expr: 'http.request.headers["accept"][0] contains "*/*"',
    probes: [FARM, BROWSER],
  },
  {
    label: 'T3 — UA Chrome + accept eq "*/*"  (la règle candidate)',
    expr: '(http.user_agent contains "Chrome/") and (http.request.headers["accept"][0] eq "*/*")',
    probes: [FARM, BROWSER, CRAWLER],
  },
  {
    label: 'T4 — UA Chrome + accept eq "*/*" + sec-fetch absent (contrôle)',
    expr: '(http.user_agent contains "Chrome/") and (http.request.headers["accept"][0] eq "*/*") and (http.request.headers["sec-fetch-mode"][0] eq "navigate")',
    probes: [FARM],
  },
];

(async () => {
  const before = await listRules();
  console.log(`=== état initial : ${before.length} règle(s) ===\n`);

  for (const t of TESTS) {
    const c = await createRule(t.expr, 'DIAG3 (supprimée)');
    if (!c.ok) { console.log(`  ❌ ${t.label} → [${c.code}] ${c.message}\n`); continue; }
    await sleep(1600);
    console.log(`  ${t.label}`);
    console.log(`    ${t.expr}`);
    for (const p of t.probes) {
      const r = await probe(p.headers, p.ua || CHROME);
      const hit = r.status === p.expect;
      console.log(`      ${hit ? '✅' : '❌'} ${p.label.padEnd(38)} → ${r.status}${r.mitigated ? ` (cf-mitigated: ${r.mitigated})` : ''} [attendu ${p.expect}]`);
      await sleep(300);
    }
    const del = await deleteRule(c.id);
    if (!del.ok) console.log(`      ⚠️  suppression ratée (${c.id})`);
    await sleep(600);
  }

  const after = await listRules();
  const leftovers = after.filter((r) => !before.some((b) => b.id === r.id));
  console.log('\n=== contrôle final ===');
  for (const r of leftovers) { await api('DELETE', `/rulesets/${RULESET}/rules/${r.id}`); await sleep(900); }
  const final = await listRules();
  console.log(`  ruleset : ${final.length} règle(s) → ${final.map((r) => `${r.action}:${(r.description || '').slice(0, 38)}`).join(' | ')}`);
})();
