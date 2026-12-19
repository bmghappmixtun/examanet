// @ts-nocheck
/**
 * 2026-12-06 : cache KV du « meta » d'une recherche (total + facettes).
 *
 * Mesure 24 h (05/12, D1 prod) : la recherche = 75 % du CPU D1 du site.
 *   - COUNT(*)      : 1 732 exec/j (328 s, 26,7 M rows lues)
 *   - SELECT resultats : 1 624 exec/j (261 s, 22,2 M rows lues)
 * Les deux requetes partagent le meme WHERE : le total et les facettes ne
 * dependent QUE de (q, filtres) — ni de la page, ni du tri. On les met donc
 * en cache KV 10 min, separement du cache de reponse (60 s).
 *
 * Pourquoi 10 min et non 30-60 s : la frequence de re-execution etait
 * d'environ une fois par minute (donc un TTL de 60 s n'aurait rien change,
 * le cache expirait a chaque appel), et le nombre de ressources publiees
 * bouge de quelques unites par jour. 10 min => -92 % d'executions.
 */
export const SEARCH_META_TTL = 600;

/** Hash FNV-1a 32 bits : cle KV courte et stable (limite KV = 512 octets). */
export function hashSearchMetaKey(q: string, filters: any): string {
  const raw = JSON.stringify({ q: q || '', filters: filters || {} });
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** Cle KV du meta d'une recherche. */
export function searchMetaCacheKey(q: string, filters: any): string {
  return 'd1:search-meta-v2-' + hashSearchMetaKey(q, filters);
}

export interface SearchFacets {
  type: Record<string, number>;
  subjectId: Record<string, number>;
  classId: Record<string, number>;
  sectionId: Record<string, number>;
  year: Record<string, number>;
  trimester: Record<string, number>;
  language: Record<string, number>;
  hasCorrection: number;
}

/** Transforme les lignes GROUP BY en compteurs (identique a l'ancien code). */
export function buildFacets(rows: any[]): SearchFacets {
  const byType: Record<string, number> = {};
  const bySubjectId: Record<string, number> = {};
  const byClassId: Record<string, number> = {};
  const bySectionId: Record<string, number> = {};
  const byYear: Record<string, number> = {};
  const byTrimester: Record<string, number> = {};
  const byLanguage: Record<string, number> = {};
  let withCorrection = 0;

  for (const r of rows || []) {
    const cnt = Number(r.cnt) || 0;
    if (r.type) byType[r.type] = (byType[r.type] || 0) + cnt;
    if (r.subjectId) bySubjectId[r.subjectId] = (bySubjectId[r.subjectId] || 0) + cnt;
    if (r.classId) byClassId[r.classId] = (byClassId[r.classId] || 0) + cnt;
    if (r.sectionId) bySectionId[r.sectionId] = (bySectionId[r.sectionId] || 0) + cnt;
    if (r.year) byYear[r.year] = (byYear[r.year] || 0) + cnt;
    if (r.trimester) byTrimester[r.trimester] = (byTrimester[r.trimester] || 0) + cnt;
    if (r.language) byLanguage[r.language] = (byLanguage[r.language] || 0) + cnt;
    if (r.hasCorrection) withCorrection += cnt;
  }

  return {
    type: byType,
    subjectId: bySubjectId,
    classId: byClassId,
    sectionId: bySectionId,
    year: byYear,
    trimester: byTrimester,
    language: byLanguage,
    hasCorrection: withCorrection,
  };
}

async function resolveKV(): Promise<any> {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const ctx = await getCloudflareContext({ async: true });
    return (ctx as any).env?.APP_CACHE;
  } catch {
    return null;
  }
}

/**
 * Total + facettes d'une recherche, avec cache KV.
 * La base et le KV sont injectes pour rester testable hors Worker.
 */
export async function getSearchMeta(opts: {
  db: any;
  q: string;
  filters: any;
  countSql: string;
  facetsSql: string;
  params: any[];
  kv?: any;
  ttl?: number;
}): Promise<{ total: number; facets: SearchFacets; cached: boolean; degraded?: boolean }> {
  const { db, q, filters, countSql, facetsSql, params } = opts;
  const ttl = opts.ttl || SEARCH_META_TTL;
  const key = searchMetaCacheKey(q, filters);
  const kv = opts.kv !== undefined ? opts.kv : await resolveKV();

  if (kv) {
    try {
      const hit = await kv.get(key, { type: 'json' });
      if (hit && typeof hit === 'object' && typeof hit.total === 'number') {
        return {
          total: hit.total,
          facets: hit.facets || buildFacets([]),
          cached: true,
          degraded: hit.degraded === true,
        };
      }
    } catch (e) {
      console.warn('[search-meta-cache] read failed for ' + key + ':', e?.message);
    }
  }

  let countResult: any;
  let facetsResult: any;
  try {
    [countResult, facetsResult] = await Promise.all([
      db.prepare(countSql).bind(...params).first(),
      db.prepare(facetsSql).bind(...params).all(),
    ]);
  } catch (e: any) {
    // 2026-12-19 : la saturation D1 ("D1 DB is overloaded") faisait ECHOIR
    // la recherche entiere → 37 erreurs sur /fr/recherche en 7 j.
    // Pire : l'echec n'etait PAS mis en cache → chaque requete rejouait la
    // meme requete lourde (troupeau auto-alimente). On degrade (total=-1)
    // et on ecrit un CACHE NEGATIF de 60 s : plus de troupeau.
    console.warn('[search-meta-cache] meta query failed (degraded):', e?.message?.slice(0, 160));
    if (kv) {
      try {
        await kv.put(key, JSON.stringify({ total: -1, facets: {}, degraded: true }), {
          expirationTtl: 60,
        });
      } catch (e2: any) {
        console.warn('[search-meta-cache] negative cache write failed:', e2?.message);
      }
    }
    return { total: -1, facets: buildFacets([]), cached: false, degraded: true };
  }

  const total = countResult?.total || 0;
  const facets = buildFacets(facetsResult?.results || []);

  if (kv) {
    try {
      await kv.put(key, JSON.stringify({ total, facets }), {
        expirationTtl: Math.max(60, ttl),
      });
    } catch (e) {
      console.warn('[search-meta-cache] write failed for ' + key + ':', e?.message);
    }
  }

  return { total, facets, cached: false };
}
