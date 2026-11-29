/**
 * 2026-11-29 — Validation finale de l'expression WAF anti-bot (discriminant farm).
 *
 * CE QUE LA MESURE A MONTRÉ (échantillon 1500 événements Worker, 29/11) :
 *
 *   Signature d'en-têtes                TN (vrais users)   HORS-TN      FARM Chrome/146
 *   ----------------------------------- -----------------  -----------  ----------------
 *   sec-ch-ua ABSENT
 *     + sec-fetch-dest ABSENT          0 %                60,9 %        40 %
 *   sec-ch-ua ABSENT
 *     + sec-fetch-mode=cors/dest=empty  7,6 % (SW!)        2,1 %        40 %
 *   sec-ch-ua PRÉSENT                  92,4 %              37,0 %       10 %
 *
 * ⇒ Le signal discriminant est : **sec-ch-ua ABSENT ET sec-fetch-dest ABSENT**.
 *   - un vrai navigateur envoie TOUJOURS sec-ch-ua (Chrome ≥ 89) ET
 *     sec-fetch-dest (navigate/document) ;
 *   - notre propre Service Worker envoie sec-fetch-mode=cors + dest=empty
 *     mais PAS sec-ch-ua → il est exclu par la seconde condition ;
 *   - les robots "HTTP brut" (curl, python-requests, headless sans JS) n'envoient
 *     ni l'un ni l'autre.
 *
 *   ATTENTION — le 29/11, 48 requêtes TN sans sec-ch-ua pointaient vers
 *   /fr/offline et /ar/offline : c'est le PRECACHE de notre Service Worker.
 *   Une règle "Chrome sans sec-ch-ua" les aurait bloquées ⇒ on exige
 *   AUSSI l'absence de sec-fetch-dest.
 *
 * Contraintes du plan (zone examanet.com) apprises :
 *   - action `log` NON entitlementée → tester avec `action: block` + enabled:false
 *   - `matches` et `starts_with` réservés aux plans Business/WAF Advanced
 *     → on utilise `contains`
 *   - `http.request.headers["x"][0] exists` ne parse pas → tester par
 *     comparaison de valeur : `... [0] ne ""`
 *   - `cf.client.bot` existe (parsing OK) même si l'API bot_management est en 403
 *
 * Usage : node scripts/audit-waf-expressions.mjs
 */

const T = process.env.CLOUDFLARE_API_TOKEN;
const ZONE = 'b176a06db827519a2fc9aff58cdfa34d';
const RULESET = 'e4f246408a584afda5dc59e26862e594';

if (!T) { console.error('CLOUDFLARE_API_TOKEN absent'); process.exit(1); }

async function api(method, path, body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

async function test(expression) {
  const d = await api('POST', `/rulesets/${RULESET}/rules`, {
    action: 'block',
    description: 'EXPR-TEST (supprimee aussitot)',
    expression,
    enabled: false,
    ref: 'exprtest-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
  });
  if (!d.success) {
    const e = (d.errors || [])[0] || {};
    return { ok: false, code: e.code, message: String(e.message || '').slice(0, 200) };
  }
  const id = d.result?.id;
  // L'API a une latence de propagation : sans délai, le DELETE renvoie 200
  // mais la regle reste listee (constate le 2026-11-29).
  await new Promise((res) => setTimeout(res, 1200));
  const del = await api('DELETE', `/rulesets/${RULESET}/rules/${id}`);
  if (!del.success) return { ok: true, id, warn: `DELETE a echoue: ${JSON.stringify(del.errors).slice(0, 120)}` };
  return { ok: true, id };
}

const CANDIDATES = [
  ['DISCRIMINANT FINAL (sec-ch-ua ET sec-fetch-dest absents)',
    '(http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "")'],
  ['idemp + Chrome',
    '(http.user_agent contains "Chrome/") and (http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "")'],
  ['idemp, sans contrainte UA',
    '(http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "")'],
  ['exclure notre SW (sec-fetch-mode=cors)',
    '(http.request.headers["sec-ch-ua"][0] eq "") and (http.request.headers["sec-fetch-dest"][0] eq "") and (http.request.headers["sec-fetch-mode"][0] eq "")'],
  ['scrapers nommes (Lightpanda / MJ12bot)',
    '(http.user_agent contains "Lightpanda") or (http.user_agent contains "MJ12bot")'],
  ['UA interne edge (prefetch early hints)',
    '(http.user_agent contains "early hints")'],
  ['chemin API D1 couteux',
    '(http.request.uri.path contains "/api/search")'],
  ['bot verifie CF (exempt possible)',
    'cf.client.bot'],
  ['UA vide',
    '(http.user_agent eq "")'],
];

(async () => {
  console.log(`=== validation des expressions WAF (zone ${ZONE}) ===\n`);
  const before = (await api('GET', `/rulesets/${RULESET}`))?.result?.rules || [];
  const beforeIds = before.map((r) => r.id);
  console.log(`  ruleset avant : ${before.map((r) => r.description || r.id).join(' | ')}\n`);

  const ok = [];
  for (const [label, expr] of CANDIDATES) {
    const r = await test(expr);
    if (r.ok) {
      console.log(`  ✅ ${label}\n       ${expr}`);
      if (r.warn) console.log(`       ⚠️  ${r.warn}`);
      ok.push([label, expr]);
    } else {
      console.log(`  ❌ ${label}\n       ${expr}\n       → [${r.code}] ${r.message}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }

  console.log('\n=== controle : aucune regle de test restante ===');
  const after = (await api('GET', `/rulesets/${RULESET}`))?.result?.rules || [];
  const leftovers = after.filter((r) => !beforeIds.includes(r.id));
  if (leftovers.length) {
    console.log(`  ⚠️  ${leftovers.length} regle(s) a supprimer : ${leftovers.map((r) => r.id).join(', ')}`);
    for (const r of leftovers) {
      await api('DELETE', `/rulesets/${RULESET}/rules/${r.id}`);
      await new Promise((res) => setTimeout(res, 900));
    }
    const final = (await api('GET', `/rulesets/${RULESET}`))?.result?.rules || [];
    console.log(`  ruleset final : ${final.map((r) => r.description || r.id).join(' | ')}`);
  } else {
    console.log('  aucune ✓');
  }

  console.log('\n=== expressions VALIDEES ===');
  for (const [label, expr] of ok) console.log(`  • ${label}\n      ${expr}`);
})();
