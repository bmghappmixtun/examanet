/**
 * 2026-11-29 — Diagnostic : pourquoi la règle `managed_challenge` (discriminant
 * d'en-têtes) ne se déclenche-t-elle pas sur les requêtes de test ?
 *
 * HYPOTHÈSES À TRANCHER :
 *   (a) `managed_challenge` n'est pas réellement appliqué sur ce plan ;
 *   (b) l'expression `http.request.headers["x"][0] eq ""` ne matche PAS un
 *       en-tête ABSENT (le moteur peut évaluer `undefined eq ""` => false,
 *       ou ne pas évaluer l'égalité du tout) ;
 *   (c) la règle n'est pas matchée par la phase / l'ordering.
 *
 * MÉTHODE (test décisif, sans toucher aux 3 règles en prod) :
 *   Phase 1 — validation syntaxique : chaque expression candidate est soumise
 *             à l'API (create enabled:false) puis supprimée.
 *   Phase 2 — test de MATCH : la MÊME expression candidate est posée en
 *             `action: block` (une action qui, elle, est prouvée), puis on
 *             envoie 3 profils de requêtes (farm / navigateur / SW).
 *             => si `block` matche et `managed_challenge` ne matchait pas,
 *                l'hypothèse (b) est confirmée et (a) tombe.
 *             => si `block` ne matche pas non plus, l'expression est mauvaise.
 *   Phase 3 — test d'ACTION : l'expression gagnante est posée avec
 *             `managed_challenge` / `challenge` / `js_challenge` pour voir
 *             laquelle produit réellement une réponse de défi (403 +
 *             `cf-mitigated: challenge`).
 *   Phase 4 — contrôle : le ruleset doit contenir EXACTEMENT les 3 règles
 *             d'origine (Google verifiers + nos 2 règles anti-bot).
 *
 * ⚠️ PIÈGES API CONNUS (appris le 29/11) :
 *   - le POST /rulesets/{id}/rules renvoie `result.id` = <ruleset_id> (mauvais
 *     id) → il faut RELIRE le ruleset et retrouver la règle par `ref` ;
 *   - le DELETE renvoie 200 mais la règle reste listée (latence) → on
 *     relit en boucle jusqu'à disparition ;
 *   - `ref` doit être unique par règle (erreur 20023 sinon).
 *
 * Usage : node scripts/diagnose-challenge-rule.mjs
 */

const T = process.env.CLOUDFLARE_API_TOKEN;
const ZONE = 'b176a06db827519a2fc9aff58cdfa34d';
const RULESET = 'e4f246408a584afda5dc59e26862e594';
const PROBE_URL = 'https://examanet.com/robots.txt'; // statique : pas de coût D1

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

/** Crée une règle et renvoie son VRAI id (relecture du ruleset par `ref`). */
async function createRule({ action, expression, description, enabled }) {
  const ref = 'diag-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const d = await api('POST', `/rulesets/${RULESET}/rules`, {
    action, description, expression, enabled, ref,
  });
  if (!d?.success) {
    const e = (d?.errors || [])[0] || {};
    return { ok: false, code: e.code, message: String(e.message || '').slice(0, 220) };
  }
  for (let i = 0; i < 10; i++) {
    await sleep(700);
    const found = (await listRules()).find((r) => r.ref === ref);
    if (found) return { ok: true, id: found.id, ref };
  }
  return { ok: false, message: 'id de règle introuvable après création' };
}

/** Supprime une règle et attend sa disparition effective. */
async function deleteRule(id) {
  for (let i = 0; i < 12; i++) {
    const d = await api('DELETE', `/rulesets/${RULESET}/rules/${id}`);
    await sleep(900);
    const still = (await listRules()).some((r) => r.id === id);
    if (!still) return { ok: true, attempts: i + 1, apiOk: d?.success };
  }
  return { ok: false };
}

/* ------------------------------------------------------------------ */
/* Profils de requêtes de test                                        */
/* ------------------------------------------------------------------ */
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

const PROFILES = {
  // Le farm : UA Chrome spoofé, aucun en-tête de navigateur réel.
  farm: { label: 'farm (Chrome/146 spoofé, 0 sec-*)', headers: { 'User-Agent': CHROME } },
  // Un vrai navigateur de bureau.
  browser: {
    label: 'navigateur (sec-ch-ua + sec-fetch-*)',
    headers: {
      'User-Agent': CHROME,
      'sec-ch-ua': '"Chromium";v="146", "Not=A?Brand";v="24", "Google Chrome";v="146"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
      'sec-fetch-dest': 'document',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-site': 'none',
      'sec-fetch-user': '?1',
    },
  },
  // Notre Service Worker : sec-fetch-mode=cors + dest=empty, PAS de sec-ch-ua.
  sw: {
    label: 'Service Worker (cors/empty, 0 sec-ch-ua)',
    headers: {
      'User-Agent': CHROME,
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      'sec-fetch-site': 'same-origin',
    },
  },
  // Un crawler légitime : ne doit jamais être matché.
  crawler: { label: 'crawler légitime (GPTBot)', headers: { 'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot' } },
};

async function probe(profile) {
  const r = await fetch(PROBE_URL, { headers: profile.headers, redirect: 'manual' });
  return { status: r.status, mitigated: r.headers.get('cf-mitigated') };
}

/* ------------------------------------------------------------------ */
/* Expressions candidates                                              */
/* ------------------------------------------------------------------ */
const E_EQ3 =
  '(http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "") and (http.request.headers["sec-fetch-mode"][0] eq "")';

const CANDIDATES = [
  ['A — expression actuelle (3× eq "")', E_EQ3],
  ['B — len() sur le tableau d\'en-têtes',
    'len(http.request.headers["sec-ch-ua"]) eq 0 and len(http.request.headers["sec-fetch-dest"]) eq 0 and len(http.request.headers["sec-fetch-mode"]) eq 0'],
  ['C — négation de ne ""',
    'not (http.request.headers["sec-ch-ua"][0] ne "") and not (http.request.headers["sec-fetch-dest"][0] ne "") and not (http.request.headers["sec-fetch-mode"][0] ne "")'],
  ['D — len() sur [*]',
    'len(http.request.headers["sec-ch-ua"][*]) eq 0 and len(http.request.headers["sec-fetch-dest"][*]) eq 0 and len(http.request.headers["sec-fetch-mode"][*]) eq 0'],
  ['E — une seule condition (sec-fetch-mode eq "")',
    'http.request.headers["sec-fetch-mode"][0] eq ""'],
  ['F — len() + any() sur le contenu',
    'len(http.request.headers["sec-ch-ua"][*]) eq 0 and not any(http.request.headers["sec-fetch-mode"][*] contains "navigate")'],
];

/* ------------------------------------------------------------------ */
(async () => {
  console.log('=== PHASE 0 : état initial ===');
  const before = await listRules();
  console.log(`  ${before.length} règle(s) : ${before.map((r) => `${r.action}:${(r.description || '').slice(0, 40)}`).join(' | ')}\n`);

  /* ---------------- Phase 1 : syntaxe ---------------- */
  console.log('=== PHASE 1 : validation syntaxique des expressions ===');
  const parseable = [];
  for (const [label, expr] of CANDIDATES) {
    const c = await createRule({ action: 'block', expression: expr, description: 'DIAG-PARSE (supprimée)', enabled: false });
    if (c.ok) {
      console.log(`  ✅ ${label}`);
      parseable.push([label, expr]);
      const del = await deleteRule(c.id);
      if (!del.ok) console.log(`  ⚠️  suppression ratée pour ${c.id}`);
    } else {
      console.log(`  ❌ ${label} → [${c.code}] ${c.message}`);
    }
    await sleep(400);
  }

  /* ---------------- Phase 2 : match ---------------- */
  console.log('\n=== PHASE 2 : test de MATCH (action=block, prouvée fonctionnelle) ===');
  const winners = [];
  for (const [label, expr] of parseable) {
    const c = await createRule({ action: 'block', expression: expr, description: 'DIAG-MATCH (supprimée)', enabled: true });
    if (!c.ok) { console.log(`  ❌ ${label} → création impossible`); continue; }
    await sleep(1500); // laisse la règle se propager à l'edge
    const res = {};
    for (const [pname, p] of Object.entries(PROFILES)) {
      res[pname] = await probe(p);
      await sleep(250);
    }
    const farmBlocked = res.farm.status === 403;
    const othersOk = res.browser.status !== 403 && res.sw.status !== 403 && res.crawler.status !== 403;
    console.log(`  ${farmBlocked && othersOk ? '✅' : '⚠️ '} ${label}`);
    for (const [pname, r] of Object.entries(res)) console.log(`       ${PROFILES[pname].label.padEnd(42)} → ${r.status}${r.mitigated ? ` (cf-mitigated: ${r.mitigated})` : ''}`);
    if (farmBlocked && othersOk) winners.push([label, expr]);
    const del = await deleteRule(c.id);
    if (!del.ok) console.log(`  ⚠️  suppression ratée pour ${c.id}`);
    await sleep(600);
  }

  console.log('\n  Expressions qui matchent le farm SANS toucher navigateur/SW/crawler :');
  for (const [l, e] of winners) console.log(`    • ${l}\n      ${e}`);
  if (!winners.length) console.log('    (aucune)');

  /* ---------------- Phase 3 : actions ---------------- */
  console.log('\n=== PHASE 3 : test d\'ACTION (expression gagnante) ===');
  const winExpr = winners.length ? winners[0][1] : E_EQ3;
  const MARK = 'DIAGPROBE';
  const markerExpr = `http.user_agent contains "${MARK}"`;
  for (const action of ['managed_challenge', 'challenge', 'js_challenge', 'block']) {
    const c = await createRule({ action, expression: markerExpr, description: `DIAG-ACTION-${action} (supprimée)`, enabled: true });
    if (!c.ok) { console.log(`  ❌ ${action} → [${c.code}] ${c.message}`); continue; }
    await sleep(1500);
    const r = await fetch(PROBE_URL, {
      headers: { ...PROFILES.browser.headers, 'User-Agent': `${CHROME} ${MARK}` },
      redirect: 'manual',
    });
    const mitigated = r.headers.get('cf-mitigated');
    console.log(`  ${action.padEnd(18)} → HTTP ${r.status}${mitigated ? ` | cf-mitigated: ${mitigated}` : ' | (pas de cf-mitigated)'}`);
    const del = await deleteRule(c.id);
    if (!del.ok) console.log(`  ⚠️  suppression ratée pour ${c.id}`);
    await sleep(600);
  }

  /* ---------------- Phase 4 : contrôle final ---------------- */
  console.log('\n=== PHASE 4 : contrôle du ruleset ===');
  const after = await listRules();
  const leftovers = after.filter((r) => !before.some((b) => b.id === r.id));
  if (leftovers.length) {
    console.log(`  ⚠️  ${leftovers.length} résidu(s) : ${leftovers.map((r) => `${r.id} ${r.description}`).join(', ')}`);
    for (const r of leftovers) { await api('DELETE', `/rulesets/${RULESET}/rules/${r.id}`); await sleep(900); }
    const final = await listRules();
    console.log(`  ruleset final : ${final.map((r) => `${r.action}:${(r.description || '').slice(0, 45)}`).join(' | ')}`);
  } else {
    console.log(`  ✅ aucune règle de test restante — ${after.length} règle(s) en prod :`);
    for (const r of after) console.log(`     ${r.id}  ${r.action.padEnd(18)} ${r.description}`);
  }
})();
