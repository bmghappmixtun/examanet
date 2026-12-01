/**
 * Point d'entrée Cloudflare Workers pour la PRODUCTION (examanet-prod).
 *
 * POURQUOI CE FICHIER EXISTE
 * --------------------------
 * Le workflow GitHub Actions déploie la prod avec :
 *     sed 's|"main": "worker-with-cache.js"|"main": ".open-next/worker.js"|' \
 *         wrangler.prod.jsonc > wrangler.github.jsonc
 * (sed introduit lors de la restauration du fichier après un filter-branch,
 *  intention d'origine perdue).
 *
 * Conséquence : le worker déployé en prod est le worker OpenNext BRUT, qui
 * n'exporte AUCUN handler `scheduled` (0 occurrence de "scheduled" dans
 * .open-next/worker.js). Or les triggers cron SONT bien enregistrés sur le
 * script Cloudflare ("0 3 * * *" et la triggerminitiale toutes les 5 min,
 * modifiés le 2026-10-12) : Cloudflare les déclenchait donc toutes les 5
 * minutes… vers un worker sans handler => les jobs /api/cron/* n'ont jamais
 * tourné en prod.
 *
 * Ce wrapper relaie `fetch` tel quel (SANS la couche de cache HTML de
 * worker-with-cache.js : celle-ci posait des entrées caches.default SANS
 * TTL, donc un HTML figé jusqu'au bump manuel de la clé "cache.v22") et
 * restore le handler `scheduled` + l'écriture des métriques KV dont vit
 * /api/cron/monitor-alerts.
 *
 * Le worker DEV (wrangler.dev.jsonc) continue d'utiliser worker-with-cache.js
 * (cache HTML + métriques + crons).
 */

// Endpoints to track metrics for (others are ignored to save KV writes)
// → identique à worker-with-cache.js : /api/cron/monitor-alerts lit ces clés.
const METRICS_PATTERNS = [
  /^\/api\/health/,
  /^\/api\/ressources-data/,
  /^\/api\/professeurs\/data/,
  /^\/api\/ressources\/\d+\/detail/,
  /^\/api\/matieres\/list/,
  /^\/(fr|ar)\/?$/,
  /^\/(fr|ar)\/ressources/,
  /^\/(fr|ar)\/niveaux/,
  /^\/(fr|ar)\/professeurs/,
  /^\/(fr|ar)\/matieres/,
  /^\/admin\/?$/,
  /^\/admin\/utilisateurs/,
  /^\/admin\/catalog/,
];

function shouldRecordMetric(pathname) {
  return METRICS_PATTERNS.some((p) => p.test(pathname));
}

/**
 * 2026-12-01 — AGREGATION DES METRIQUES (facture Cloudflare).
 *
 * AVANT : 1 ecriture KV par requete qualifiee (~4,75/min en prod, soit ~205 k
 *         ecritures par mois sur le seul namespace APP_CACHE).
 * APRES : 1 ecriture KV par MINUTE et par isolate, qui contient l'agregat de tous
 *         les paths du minute ecoule.
 *
 * Les compteurs (total, erreurs 5xx, requetes > 2 500 ms) restent EXACTS : c'est sur
 * eux que repose la decision d'alerte de /api/cron/monitor-alerts (la formule p95 y
 * est equivalente). Seule la liste des latences est plafonnee : elle ne sert qu'a
 * l'affichage p50/p95 du mail d'alerte.
 *
 * Format de la valeur : { v: 2, minute, paths: { "<path>": { n, e, s, lat[] } } }
 * Format de la cle    : metric:{seau10min}:{minute}:{uuid}
 */
const METRIC_FLUSH_MS = 60 * 1000;
const METRIC_SLOW_MS = 2500;
const METRIC_MAX_LATENCIES = 60;
const METRIC_TTL_SECONDS = 30 * 60;

/** Agregat du minute en cours : { minute, paths: Map<path, {n,e,s,lat[]}> } */
let metricBuffer = null;
let metricLastFlush = 0;

/** Ecrit l'agregat d'un minute dans KV (fire-and-forget). */
function writeMetricBuffer(env, ctx, buffer) {
  if (!buffer || buffer.paths.size === 0) return;
  const paths = {};
  for (const [path, a] of buffer.paths) {
    paths[path] = { n: a.n, e: a.e, s: a.s, lat: a.lat };
  }
  const payload = JSON.stringify({ v: 2, minute: buffer.minute, paths });
  const key = `metric:${metricBucket(buffer.minute)}:${buffer.minute}:${crypto.randomUUID().split('-')[0]}`;
  const put = env.APP_CACHE.put(key, payload, { expirationTtl: METRIC_TTL_SECONDS });
  if (ctx && ctx.waitUntil) ctx.waitUntil(put);
}

/** Enregistre la metrique (fire-and-forget) — agregee par minute. */
function recordMetric(env, ctx, path, statusCode, durationMs) {
  if (!env.APP_CACHE) return;
  try {
    const now = Date.now();
    const minute = Math.floor(now / METRIC_FLUSH_MS) * METRIC_FLUSH_MS;

    // Bascule de minute : le minute precedent part en KV, le nouveau demarre vide.
    if (!metricBuffer || metricBuffer.minute !== minute) {
      const previous = metricBuffer;
      metricBuffer = { minute, paths: new Map() };
      if (previous) {
        metricLastFlush = now;
        try { writeMetricBuffer(env, ctx, previous); } catch (e) { /* silent fail */ }
      }
    }

    let agg = metricBuffer.paths.get(path);
    if (!agg) {
      agg = { n: 0, e: 0, s: 0, lat: [] };
      metricBuffer.paths.set(path, agg);
    }
    agg.n += 1;
    if (statusCode >= 500) agg.e += 1;
    if (durationMs > METRIC_SLOW_MS) agg.s += 1;
    if (agg.lat.length < METRIC_MAX_LATENCIES) agg.lat.push(durationMs);

    // Vidage opportuniste : 1 ecriture par minute et par isolate, sans timer (un
    // timer de plus de 30 s ne survivrait pas au waitUntil).
    if (now - metricLastFlush >= METRIC_FLUSH_MS) {
      const buffer = metricBuffer;
      metricBuffer = null;
      metricLastFlush = now;
      try { writeMetricBuffer(env, ctx, buffer); } catch (e) { /* silent fail */ }
    }
  } catch (e) {
    // Silent fail
  }
}

import openNextWorker from './.open-next/worker.js';
import { runCronJobs } from './cron-jobs.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const startTime = Date.now();

    // Pas de cache HTML ici : la prod se fie au cache edge standard
    // (Cache-Control: s-maxage=120 posé par next.config.js).
    const response = await openNextWorker.fetch(request, env, ctx);

    if (request.method === 'GET' && shouldRecordMetric(url.pathname)) {
      recordMetric(env, ctx, url.pathname, response.status, Date.now() - startTime);
    }

    return response;
  },

  /**
   * Handler `scheduled` : c'est lui qui manquait en prod.
   * Cloudflare appelle ce handler à chaque déclenchement cron du script.
   */
  async scheduled(event, env, ctx) {
    // Filet de securite : si cet isolate porte encore des metriques non videes,
    // on les ecrit maintenant plutot que d'attendre la prochaine requete.
    if (metricBuffer && metricBuffer.paths.size > 0) {
      const buffer = metricBuffer;
      metricBuffer = null;
      metricLastFlush = Date.now();
      try { writeMetricBuffer(env, ctx, buffer); } catch (e) { /* silent fail */ }
    }
    await runCronJobs(event, env, ctx);
  },
};
