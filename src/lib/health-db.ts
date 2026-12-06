// @ts-nocheck
/**
 * 2026-12-06 : payload DB de /api/health, mis en cache KV.
 *
 * Mesure 24 h (05/12) : /api/health = 4,7 M rows lues/jour (les deux
 * COUNT(*) sur Resource a chaque appel, ~303 appels/jour). Le health check
 * n'a besoin que de savoir « la base repond » : compter 15 422 lignes a
 * chaque appel n'a aucun interet. On garde le compte exact mais en cache
 * 15 min (le TTL doit depasser l'intervalle d'appel de 5 min, sinon le
 * cache expire a chaque appel et ne sert a rien).
 */
export const HEALTH_CACHE_TTL = 900;
export const HEALTH_CACHE_KEY = 'd1:health-db-v2';

export interface HealthPayload {
  latency: number;
  countAll: number;
  countPublished: number;
  sampleTitle: string | null;
  checkedAt: number;
}

/**
 * Payload DB du health check, avec cache KV (base et KV injectes pour les
 * tests). Retourne aussi l'indicateur « cached ».
 */
export async function getHealthPayload(
  db: any,
  kv?: any,
): Promise<{ payload: HealthPayload; cached: boolean }> {
  if (kv) {
    try {
      const hit = await kv.get(HEALTH_CACHE_KEY, { type: 'json' });
      if (hit && typeof hit === 'object' && typeof hit.countAll === 'number') {
        // Le cache ne doit jamais masquer une base tombee : on verifie que
        // D1 repond toujours (1 seule ligne lue, negligeable).
        // Si D1 est morte, cette requete leve -> on retombe sur les requetes
        // completes -> la route repond 503 (comme avant le cache).
        await db.prepare('SELECT 1 AS ok').first();
        return { payload: hit as HealthPayload, cached: true };
      }
    } catch (e) {
      console.warn('[health-db] read failed:', e?.message);
    }
  }

  const start = Date.now();
  const countAll: any = await db.prepare('SELECT COUNT(*) as c FROM Resource').first();
  const countPublished: any = await db
    .prepare("SELECT COUNT(*) as c FROM Resource WHERE status = 'PUBLISHED'")
    .first();
  const sample: any = await db
    .prepare("SELECT title FROM Resource WHERE status = 'PUBLISHED' LIMIT 1")
    .first();

  const payload: HealthPayload = {
    latency: Date.now() - start,
    countAll: countAll?.c || 0,
    countPublished: countPublished?.c || 0,
    sampleTitle: sample?.title?.slice(0, 50) || null,
    checkedAt: Date.now(),
  };

  if (kv) {
    try {
      await kv.put(HEALTH_CACHE_KEY, JSON.stringify(payload), {
        expirationTtl: HEALTH_CACHE_TTL,
      });
    } catch (e) {
      console.warn('[health-db] write failed:', e?.message);
    }
  }

  return { payload, cached: false };
}
