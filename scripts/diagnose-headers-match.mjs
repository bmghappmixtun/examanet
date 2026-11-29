/**
 * 2026-11-29 — Diagnostic v2 : le discriminant d'en-têtes matche-t-il VRAIMENT ?
 *
 * POURQUOI v2 (le v1 était invalide) :
 *   Node/undici envoie `sec-fetch-mode: cors` PAR DÉFAUT et l'ÉCRASE même si
 *   on le force. La sonde « farm » du v1 envoyait donc sec-fetch-mode=cors
 *   ⇒ les 4 expressions d'absence ne pouvaient pas matcher (résultat 200
 *   correct, mais test sans valeur). Le v1 a surtout révélé le vrai bug :
 *   `managed_challenge` est ACCEPTÉ par l'API mais N'AGIT PAS (HTTP 200 sans
 *   `cf-mitigated`), alors que `challenge` → 403 + `cf-mitigated: challenge`
 *   et `block` → 403.
 *
 * v2 : on sonde avec CURL (aucun en-tête sec-* par défaut) et on ajoute des
 *      contrôles de PRÉSENCE pour vérifier que l'indexation des en-têtes
 *      fonctionne (sinon on ne peut rien conclure sur l'absence).
 *
 * Expressions testées en `action: block` (action prouvée fonctionnelle) :
 *   absence :  sec-ch-ua[0] eq ""   |   len(...) eq 0   |   not (... ne "")
 *   présence : sec-ch-ua[0] contains "Chromium"  |  sec-fetch-mode[0] eq "navigate"
 *
 * Usage : node scripts/diagnose-headers-match.mjs
 */

import { execFile } from 'node:child_process';

const T = process.env.CLOUDFLARE_API_TOKEN;
const ZONE = 'b176a06db827519a2fc9aff58cdfa34d';
const RULESET = 'e4f246408a584afda5dc59e26862e594';
const PROBE_URL = 'https://examanet.com/robots.txt';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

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

async function listRules() {
  const d = await api('GET', `/rulesets/${RULESET}`);
  return d?.result?.rules || [];
}

async function createRule({ action, expression, description, enabled }) {
  const ref = 'diag2-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const d = await api('POST', `/rulesets/${RULESET}/rules`, { action, description, expression, enabled, ref });
  if (!d?.success) {
    const e = (d?.errors || [])[0] || {};
    return { ok: false, code: e.code, message: String(e.message || '').slice(0, 200) };
  }
  for (let i = 0; i < 10; i++) {
    await sleep(700);
    const found = (await listRules()).find((r) => r.ref === ref);
    if (found) return { ok: true, id: found.id };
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

/** Sonde via curl : contrôle total des en-têtes (aucun sec-* par défaut). */
function probe(extraHeaders = [], ua = CHROME) {
  return new Promise((resolve) => {
    const args = ['-sS', '-o', '/dev/null', '-w', '%{http_code}|%header{cf-mitigated}', '-A', ua, ...extraHeaders, PROBE_URL];
    execFile('curl', args, (err, stdout) => {
      if (err) return resolve({ status: 'ERR', mitigated: '', err: String(err.message).slice(0, 80) });
      const [status, mitigated] = String(stdout).trim().split('|');
      resolve({ status: Number(status), mitigated: mitigated || '' });
    });
  });
}

/* ------------------------------------------------------------------ */
const TESTS = [
  {
    label: 'ABSENCE — sec-ch-ua[0] eq ""',
    expr: 'http.request.headers["sec-ch-ua"][0] eq ""',
    probes: [{ name: 'curl sans sec-* (farm)', headers: [], expect: 403 }],
  },
  {
    label: 'ABSENCE — len(sec-ch-ua) eq 0',
    expr: 'len(http.request.headers["sec-ch-ua"]) eq 0',
    probes: [{ name: 'curl sans sec-* (farm)', headers: [], expect: 403 }],
  },
  {
    label: 'ABSENCE — not (sec-ch-ua[0] ne "")',
    expr: 'not (http.request.headers["sec-ch-ua"][0] ne "")',
    probes: [{ name: 'curl sans sec-* (farm)', headers: [], expect: 403 }],
  },
  {
    label: 'PRÉSENCE — sec-ch-ua[0] contains "Chromium"',
    expr: 'http.request.headers["sec-ch-ua"][0] contains "Chromium"',
    probes: [{ name: 'curl AVEC sec-ch-ua', headers: ['-H', 'sec-ch-ua: "Chromium";v="146"'], expect: 403 }],
  },
  {
    label: 'PRÉSENCE — sec-fetch-mode[0] eq "navigate"',
    expr: 'http.request.headers["sec-fetch-mode"][0] eq "navigate"',
    probes: [{ name: 'curl AVEC sec-fetch-mode', headers: ['-H', 'sec-fetch-mode: navigate'], expect: 403 }],
  },
  {
    label: 'DISCRIMINANT COMPLET — 3× eq ""',
    expr: '(http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "") and (http.request.headers["sec-fetch-mode"][0] eq "")',
    probes: [
      { name: 'curl sans sec-* (farm)', headers: [], expect: 403 },
      { name: 'curl AVEC sec-ch-ua seul', headers: ['-H', 'sec-ch-ua: "Chromium";v="146"'], expect: 200 },
      { name: 'curl AVEC sec-fetch-dest seul', headers: ['-H', 'sec-fetch-dest: document'], expect: 200 },
      { name: 'curl AVEC sec-fetch-mode seul', headers: ['-H', 'sec-fetch-mode: cors'], expect: 200 },
    ],
  },
];

(async () => {
  const before = await listRules();
  console.log(`=== état initial : ${before.length} règle(s) ===\n`);

  for (const t of TESTS) {
    const c = await createRule({ action: 'block', expression: t.expr, description: 'DIAG2 (supprimée)', enabled: true });
    if (!c.ok) { console.log(`  ❌ ${t.label} → création impossible : ${c.message}`); continue; }
    await sleep(1600);
    console.log(`  ${t.label}`);
    console.log(`    ${t.expr}`);
    for (const p of t.probes) {
      const r = await probe(p.headers);
      const hit = r.status === p.expect;
      console.log(`      ${hit ? '✅' : '❌'} ${p.name.padEnd(30)} → ${r.status}${r.mitigated ? ` (cf-mitigated: ${r.mitigated})` : ''}  [attendu ${p.expect}]`);
      await sleep(300);
    }
    const del = await deleteRule(c.id);
    if (!del.ok) console.log(`      ⚠️  suppression ratée (${c.id})`);
    await sleep(600);
  }

  const after = await listRules();
  const leftovers = after.filter((r) => !before.some((b) => b.id === r.id));
  console.log('\n=== contrôle final ===');
  if (leftovers.length) {
    console.log(`  ⚠️  résidus : ${leftovers.map((r) => r.id).join(', ')}`);
    for (const r of leftovers) { await api('DELETE', `/rulesets/${RULESET}/rules/${r.id}`); await sleep(900); }
  }
  const final = await listRules();
  console.log(`  ruleset : ${final.length} règle(s) → ${final.map((r) => `${r.action}:${(r.description || '').slice(0, 38)}`).join(' | ')}`);
})();
