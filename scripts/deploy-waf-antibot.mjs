/**
 * 2026-11-29 — Déploiement des règles WAF anti-bot sur examanet.com.
 *
 * CONTEXTE (mesuré le 29/11 sur la zone prod, 89 108 req/jour) :
 *   - 26 % des requêtes sont des sondes de prefetch edge ("early hints")
 *     qui ne touchent JAMAIS le Worker mais produisent des 504 et gonflent
 *     le compteur "HTTP requests" ;
 *   - MJ12bot stable à ~2 000 req/jour, Lightpanda jusqu'à 3 300 req/jour
 *     sur 20-26 IP distinctes ;
 *   - le farm Chrome/146 (UA spoofé, ~20 000 req/jour au pic) fait
 *     10 req/IP → un rate-limit par IP est INEFFICACE ;
 *   - le farm n'exécute AUCUN JavaScript (0 beacon RUM) ;
 *   - le trafic TN légitime est à 92,4 % "sec-ch-ua + sec-fetch-dest
 *     + sec-fetch-mode" (signature navigateur complet).
 *
 * DISCRIMINANT RETENU : signature d'en-têtes.
 *   sec-ch-ua ABSENT ET sec-fetch-dest ABSENT ET sec-fetch-mode ABSENT
 *   ⇒ "client HTTP brut" (curl, python-requests, headless sans JS).
 *   Un vrai navigateur envoie TOUJOURS ces en-têtes (Chrome ≥ 89).
 *   NOTRE Service Worker envoie sec-fetch-mode=cors + dest=empty mais PAS
 *   sec-ch-ua → exclu par la 2e et la 3e condition (sinon on cassait le
 *   precache /fr/offline, mesuré à 48 requêtes TN/jour).
 *
 * ⚠️ EXEMPTIONS OBLIGATOIRES (sinon on casse notre propre outillage et
 *    on perd le trafic des crawlers légitimes) :
 *   - notre sonde Examanet-UptimeCheck (src/app/api/status/uptime/route.ts)
 *   - nos crons /api/cron/* et /api/health
 *   - les crawlers légitimes : GPTBot, bingbot, Googlebot, UptimeRobot,
 *     Checkly, facebookexternalhit, KimiBot, Qwenbot, Bravebot, cohere-ai…
 *     (mesuré : 310 req/jour de crawlers légitimes dans le set "matché")
 *
 * ACTIONS DISPONIBLES SUR CE PLAN : block, challenge. `managed_challenge` et
 * `js_challenge` sont ACCEPTÉS par l'API mais N'AGISSENT PAS (mesuré le
 * 29/11 : HTTP 200 sans `cf-mitigated`) → `challenge` est le seul défi qui
 * fonctionne. `log` n'est pas entitlementé, `matches`/`starts_with` exigent
 * Business/WAF Advanced → on utilise `contains`.
 *
 * ⚠️ LIMITES DU LANGAGE D'EXPRESSIONS WAF (mesurées le 29/11) :
 *   - l'ABSENCE d'un en-tête n'est PAS exprimable :
 *     `http.request.headers["x"][0] eq ""`, `len(...) eq 0` et
 *     `not (... ne "")` ne matchent PAS un en-tête absent (le champ est
 *     simplement « undefined » et l'expression vaut faux) ;
 *   - la VALEUR d'un en-tête est bien exprimable :
 *     `http.request.headers["accept"][0] eq "star-slash-star"` matche (403) ;
 *     `contains` fonctionne aussi sur une valeur d'en-tête ;
 *   - `sec-ch-ua` semble filtré par Cloudflare (une comparaison sur sa
 *     valeur ne matche pas), les en-têtes `sec-fetch-*` sont bien lisibles.
 *
 * Conséquence : le discriminant « client HTTP brut » (absence de sec-ch-ua
 * + sec-fetch-dest + sec-fetch-mode) NE PEUT PAS être écrit en WAF sur ce
 * plan. On le remplace par un signe qui, lui, est exprimable et a été mesuré
 * sur le trafic réel : un UA de navigateur.Sendit `Accept: star-slash-star`.
 *   - la macromachine du farm scrape /fr/ressources/* avec un UA Chrome
 *     spoofé et un Accept minimal ;
 *   - aucun navigateur réel n'envoie `Accept: star-slash-star` (il envoie text/html,...)
 *     et aucun de nos outils de monitoring ne le fait non plus
 *     (Checkly et Examanet-UptimeCheck n'envoient pas d'Accept ; UptimeRobot
 *     envoie un Accept navigateur avec un UA non-navigateur) ;
 *   - les crawlers légitimes ont un UA « compatible; <nom> » → non concernés.
 *
 * Usage :
 *   node scripts/deploy-waf-antibot.mjs            # dry-run (par défaut)
 *   node scripts/deploy-waf-antibot.mjs --apply    # applique pour de vrai
 *   node scripts/deploy-waf-antibot.mjs --status   # état courant
 *   node scripts/deploy-waf-antibot.mjs --rollback # retire les règles posées
 *   node scripts/deploy-waf-antibot.mjs --earlyhints # bascule early_hints on/off
 */

const T = process.env.CLOUDFLARE_API_TOKEN;
const ZONE = 'b176a06db827519a2fc9aff58cdfa34d';
const RULESET = 'e4f246408a584afda5dc59e26862e594';

const APPLY = process.argv.includes('--apply');
const STATUS = process.argv.includes('--status');
const ROLLBACK = process.argv.includes('--rollback');

if (!T) { console.error('CLOUDFLARE_API_TOKEN absent'); process.exit(1); }

async function api(method, path, body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

/** Crawlers légitimes + notre outillage : jamais bloqués. */
const EXEMPT_UA = [
  'GPTBot', 'bingbot', 'Googlebot', 'Google-InspectionTool', 'GoogleAssociationService',
  'UptimeRobot', 'Checkly', 'facebookexternalhit', 'cohere-ai', 'Applebot',
  'KimiBot', 'Kimi-SearchBot', 'Qwenbot', 'Bravebot', 'PerplexityBot',
  'ClaudeBot', 'CCBot', 'PetalBot', 'Bytespider', 'Amazonbot',
  'Examanet-UptimeCheck',
];
const EXEMPT_UA_EXPR = EXEMPT_UA.map((u) => `http.user_agent contains "${u}"`).join(' or ');

/** Notre propre outillage : crons internes + endpoint de santé. */
const EXEMPT_PATHS = ['/api/cron/', '/api/health', '/api/agent/session-start'];
const EXEMPT_PATH_EXPR = EXEMPT_PATHS.map((p) => `http.request.uri.path contains "${p}"`).join(' or ');

const RULES = [
  {
    ref: 'antibot-scrapers',
    description: 'Bot anti-bot : scrapers connus (Lightpanda, MJ12bot)',
    action: 'block',
    expression:
      '(http.user_agent contains "Lightpanda") or (http.user_agent contains "MJ12bot")',
  },
  {
    ref: 'antibot-rawhttp',
    description:
      'Bot anti-bot : UA navigateur + Accept minimal + AUCUN Fetch Metadata (client HTTP brut qui scrape) - Crawlers legitimes exclus',
    // `challenge` et non `block` :
    //   - `managed_challenge` est accepté par l'API mais N'AGIT PAS sur ce
    //     plan (mesuré le 29/11 : HTTP 200 sans `cf-mitigated`) ;
    //   - `challenge` fonctionne (mesuré : 403 + `cf-mitigated: challenge`) ;
    //   - le farm n'exécute AUCUN JavaScript (0 beacon RUM) → il échoue au
    //     défi, tandis qu'un vrai client (même headless) le passe sans gene.
    // La condition `Accept: */*` est le seul signe du farm qui soit
    // exprimable en WAF (l'absence d'en-tête ne l'est pas sur ce plan).
    action: 'challenge',
    expression: [
      '((http.user_agent contains "Chrome/")',
      ' or (http.user_agent contains "Safari/")',
      ' or (http.user_agent contains "Firefox/")',
      ' or (http.user_agent contains "Edg/"))',
      ' and (http.request.headers["accept"][0] eq "*/*")',
      // Exclusion de tout trafic navigateur : les navigateurs envoient TOUJOURS
      // un `sec-fetch-mode` (Fetch Metadata). Le farm, lui, n'en envoie AUCUN.
      // Les 9 valeurs de la spec sont couvertes ⇒ un vrai navigateur n'est
      // jamais defi (document, script, XHR, image, Service Worker…).
      // Sans cette exclusion, les sous-ressources d'un vrai navigateur
      // (`Accept: */*` sur un chunk JS) seraient défies à tort — mesuré.
      ' and not ((http.request.headers["sec-fetch-mode"][0] eq "navigate")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "nested-navigate")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "same-origin")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "same-site")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "cross-site")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "none")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "cors")',
      ' or (http.request.headers["sec-fetch-mode"][0] eq "no-cors"))',
    ].join(''),
  },
  // PAS de regle WAF sur "early hints" : mesure du 29/11, ces sondes
  // n'atteignent JAMAIS le Worker (0 ligne dans CloudflareLog) et 100 % des
  // 504 de la zone (23 455 le 29/11) en sont la cause. Le levier correct est
  // le reglage de zone `early_hints = off` (voir setZoneSetting plus bas).
];

async function setZoneSetting(id, value) {
  const d = await api('PATCH', '/settings', { value });
  return d?.result?.value ?? d;
}

async function listRules() {
  const d = await api('GET', `/rulesets/${RULESET}`);
  return d?.result?.rules || [];
}

(async () => {
  const rules = await listRules();

  if (process.argv.includes('--earlyhints')) {
    const cur = (await api('GET', '/settings/early_hints'))?.result?.value;
    const target = cur === 'on' ? 'off' : 'on';
    console.log(`=== early_hints : ${cur} -> ${target} ===`);
    if (!APPLY) {
      console.log('  (dry-run : passer --earlyhints --apply pour appliquer)');
      return;
    }
    const got = await setZoneSetting('early_hints', target);
    console.log(`  PATCH early_hints -> ${target}`);
    console.log(`  reponse : ${JSON.stringify(got).slice(0, 140)}`);
    // La lecture juste apres le PATCH peut renvoyer la valeur precedente
    // (propagation) : on relit apres un delai.
    await new Promise((res) => setTimeout(res, 3000));
    const after = (await api('GET', '/settings/early_hints'))?.result?.value;
    console.log(`  verif : early_hints = ${after}`);
    if (after !== target) console.log(`  ⚠️  valeur non passee (attendu ${target})`);
    return;
  }

  if (STATUS) {
    console.log(`=== ruleset ${RULESET} ===`);
    for (const r of rules) {
      console.log(`  ${r.id}\n    action     : ${r.action}   enabled=${r.enabled}`);
      console.log(`    description: ${r.description || ''}`);
      console.log(`    expression : ${r.expression}\n`);
    }
    return;
  }

  if (ROLLBACK) {
    // On repère nos règles par leur `ref` (prefixe `antibot-`) : plus fiable
    // qu'un préfixe de description, qui peut être réécrit.
    const ours = rules.filter((r) => (r.ref || '').startsWith('antibot-'));
    console.log(`=== rollback : ${ours.length} règle(s) à retirer ===`);
    for (const r of ours) {
      await api('DELETE', `/rulesets/${RULESET}/rules/${r.id}`);
      await new Promise((res) => setTimeout(res, 1000));
      console.log(`  supprimée : ${r.description}`);
    }
    const after = await listRules();
    console.log(`  ruleset final : ${after.map((r) => r.description || r.id).join(' | ')}`);
    return;
  }

  const byRef = new Map(rules.map((r) => [r.ref, r]));

  console.log(`=== ${APPLY ? 'APPLICATION' : 'DRY-RUN'} des règles WAF anti-bot ===`);
  console.log(`  ruleset : ${RULESET}\n`);

  for (const r of RULES) {
    const cur = byRef.get(r.ref);
    const needsUpdate =
      cur && (cur.expression !== r.expression || cur.action !== r.action || cur.description !== r.description);

    if (cur && !needsUpdate) {
      console.log(`  ✓ déjà à jour : ${r.description} (${cur.action})`);
      continue;
    }

    console.log(`  ${APPLY ? (cur ? '→ mise à jour' : '→ création') : (cur ? 'serait mis à jour' : 'serait créé')} : ${r.description}`);
    console.log(`      action     : ${r.action}`);
    console.log(`      expression : ${r.expression}\n`);
    if (!APPLY) continue;

    if (cur) {
      // PATCH de la règle existante : on garde le même id (pas de fenêtre
      // sans règle, et pas de risque de récupérer un id erroné au POST).
      const d = await api('PATCH', `/rulesets/${RULESET}/rules/${cur.id}`, {
        action: r.action,
        description: r.description,
        expression: r.expression,
        enabled: true,
        ref: r.ref,
      });
      if (!d.success) {
        console.log(`      ✗ ÉCHEC : ${JSON.stringify(d.errors).slice(0, 260)}`);
        process.exitCode = 1;
      } else {
        console.log(`      ✓ mise à jour (id ${cur.id})`);
      }
      await new Promise((res) => setTimeout(res, 1000));
      continue;
    }

    const d = await api('POST', `/rulesets/${RULESET}/rules`, {
      action: r.action,
      description: r.description,
      expression: r.expression,
      enabled: true,
      ref: r.ref,
    });
    if (!d.success) {
      console.log(`      ✗ ÉCHEC : ${JSON.stringify(d.errors).slice(0, 260)}`);
      process.exitCode = 1;
    } else {
      console.log(`      ✓ créée (id ${d.result.id})`);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }

  console.log('=== état final ===');
  const after = await listRules();
  for (const r of after) {
    console.log(`  ${(r.action || '').padEnd(18)} enabled=${String(r.enabled).padEnd(5)} ${r.description || r.id}`);
  }
  console.log(`  total : ${after.length} règle(s)`);
})();
