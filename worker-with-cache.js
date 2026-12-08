/**
 * Seau de 10 min d'un timestamp (largeur fixe → tri lexicographique = chronologique).
 * 2026-12-01 : les clés de métriques sont rangées par seau pour que le scan de
 * /api/cron/monitor-alerts puisse lister UNIQUEMENT la fenêtre qui l'intéresse, au lieu
 * de parcourir tout le namespace (et son backlog de tombstones) — 2 298 450 opérations
 * `list` payantes sur la période de facturation 09/11→09/12 (6,49 $ d'overage).
 */
const METRIC_BUCKET_MS = 10 * 60 * 1000;
function metricBucket(ts) {
  return String(Math.floor(ts / METRIC_BUCKET_MS)).padStart(10, '0');
}

/**
 * Custom Worker with edge cache + metrics collection (v17).
 * 
 * - Caches HTML pages at CF edge (caches.default)
 * - Records request metrics (path, durationMs, statusCode) to KV
 * - Used by /api/cron/monitor-alerts for performance monitoring
 */

const CACHEABLE_PATTERNS = [
  /^\/(fr|ar)(\?.*)?$/,
  /^\/(fr|ar)\/ressources(\?.*)?$/,
  /^\/(fr|ar)\/niveaux(\?.*)?$/,
  /^\/(fr|ar)\/matieres(\?.*)?$/,
  /^\/(fr|ar)\/professeurs(\?.*)?$/,
  /^\/(fr|ar)\/bac\/archives(\?.*)?$/,
];

// Endpoints to track metrics for (others are ignored to save KV writes)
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

function isCacheable(url) {
  return CACHEABLE_PATTERNS.some((p) => p.test(url.pathname + url.search));
}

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
// Instantane du chargement du module : la premiere requete d'un isolate froid
// ne vide pas un tampon d'une seule requete.
let metricLastFlush = Date.now();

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
        try { writeMetricBuffer(env, ctx, previous); } catch (e) { console.warn('[metrics] flush failed:', e && e.message); }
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
      try { writeMetricBuffer(env, ctx, buffer); } catch (e) { console.warn('[metrics] flush failed:', e && e.message); }
    }
  } catch (e) {
    // 2026-12-01 : on ne tait plus (un ReferenceError rendait les metriques muettes
    // sans trace). Le niveau "warn" reste hors du digest d'erreurs de l'agent.
    console.warn('[metrics] write failed:', e && e.message);
  }
}

import openNextWorker from './.open-next/worker.js';
// 2026-12-08 : la classe DO de la file de revalidation ISR doit etre
// exportee par le SCRIPT D ENTREE du worker. Sans cet export, le binding
// NEXT_CACHE_DO_QUEUE n a pas de classe -> chaque revalidation perimee
// echoue (« Failed to revalidate stale page /sitemap-*.xml »).
export { DOQueueHandler } from './.open-next/worker.js';

import { runCronJobs } from './cron-jobs.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method;
    const accept = (request.headers.get('accept') || '').toLowerCase();
    const isPrefetch = request.headers.get('next-router-prefetch') === '1';
    const isHtml = accept.includes('text/html') || accept === '' || accept === '*/*' || accept.includes('application/xhtml');
    const cacheable = method === 'GET' && isCacheable(url) && isHtml && !isPrefetch;
    const recordMetricEnabled = method === 'GET' && shouldRecordMetric(url.pathname);
    
    const startTime = Date.now();
    
    if (cacheable) {
      const cache = caches.default;
      // 2026-09-10: Cache key now INCLUDES query string so filtered pages
      // (e.g. ?subject=mathematiques) get separate cache entries from the
      // unfiltered page. Previously the cache key stripped the query string,
      // causing all filtered pages to return the same HTML as the unfiltered one.
      // 2026-09-10 17:30: Include v17 prefix in cache key to INVALIDATE old
      // 500 responses cached during the 14:34-14:51 deploy window.
      const cacheKey = new Request('https://cache.v22/' + url.pathname + url.search, { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set('cf-cache-status', 'HIT');
        headers.set('x-cache-wrapper', 'v22-HIT');
        // Record metric for cache hit
        if (recordMetricEnabled) {
          recordMetric(env, ctx, url.pathname, cached.status, Date.now() - startTime);
        }
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: headers
        });
      }
    }

    const response = await openNextWorker.fetch(request, env, ctx);

    if (cacheable && response.ok && !response.headers.has('set-cookie')) {
      const cache = caches.default;
      // 2026-09-10 17:30: Same v17-prefixed key (see above for invalidation).
      const cacheKey = new Request('https://cache.v22/' + url.pathname + url.search, { method: 'GET' });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    
    // Record metric for non-cached responses
    if (recordMetricEnabled) {
      recordMetric(env, ctx, url.pathname, response.status, Date.now() - startTime);
    }
    
    const headers = new Headers(response.headers);
    headers.set('x-cache-wrapper', cacheable ? 'v22-MISS' : 'v22-bypass');
    
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: headers
    });
  },
  
  // CF Cron trigger
  // - Every 5 min: monitor-alerts + cf-observability-sync
  // - Daily 3 AM UTC: cleanup-views + nightly-cleanup
  async scheduled(event, env, ctx) {
    // Filet de securite : si cet isolate porte encore des metriques non videes,
    // on les ecrit maintenant plutot que d'attendre la prochaine requete.
    if (metricBuffer && metricBuffer.paths.size > 0) {
      const buffer = metricBuffer;
      metricBuffer = null;
      metricLastFlush = Date.now();
      try { writeMetricBuffer(env, ctx, buffer); } catch (e) { console.warn('[metrics] flush failed:', e && e.message); }
    }
    await runCronJobs(event, env, ctx);
  },
};
