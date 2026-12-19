// @ts-nocheck
/**
 * search-v2-d1.ts
 * D1-compatible search engine.
 * 
 * Replaces the Postgres FTS + pg_trgm approach with:
 * - LIKE-based text matching (works on SQLite/D1)
 * - Simple relevance scoring (keyword count + recency)
 * - Facets via parallel queries
 * - Highlighting via string replace (basic)
 * 
 * No FTS5 virtual table for now (can be added later if needed).
 * 
 * Uses the same exported interface as search-v2.ts for drop-in compatibility.
 */

import { getCloudflareContext } from '@opennextjs/cloudflare';
import { getSearchMeta } from '@/lib/search-meta-cache';
import { filterSectionsByClass } from './section-slug';
// resolveSlugs inlined in D1 version - no search-cache dependency

export interface SearchFilters {
  subject?: string[];
  class?: string[];
  section?: string[];
  type?: string[];
  year?: string[];
  trimester?: string[];
  language?: string[];
  hasCorrection?: boolean;
  teacherId?: string;
}

export interface SearchOptions {
  q?: string;
  filters?: SearchFilters;
  page?: number;
  limit?: number;
  sort?: 'relevance' | 'recent' | 'popular' | 'downloads';
}

export interface SearchResult {
  id: string;
  numericId?: number | null;
  slug: string | null;
  title: string | null;
  titleHighlighted: string | null;
  descriptionHighlighted: string | null;
  type: string | null;
  subject: { nameFr: string; slug: string; color: string | null } | null;
  class: { nameFr: string; slug: string } | null;
  section: { nameFr: string; slug: string } | null;
  teacher: { firstName: string | null; lastName: string | null } | null;
  year: string | null;
  trimester: string | null;
  language: string | null;
  hasCorrection: boolean | null;
  viewsCount: number | null;
  downloadsCount: number | null;
  publishedAt: Date | string | null;
  score: number;
  ftsScore: number;
  trgmScore: number;
}

export interface SearchResponse {
  query: string;
  variants: string[];
  expandedQuery?: string;
  synonymsApplied: string[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  sort: string;
  durationMs: number;
  filters: SearchFilters;
  results: SearchResult[];
  facets: {
    type: Record<string, number>;
    subjectId: Record<string, number>;
    classId: Record<string, number>;
    sectionId: Record<string, number>;
    year: Record<string, number>;
    trimester: Record<string, number>;
    language: Record<string, number>;
    hasCorrection: number;
  };
  /** true quand D1 était saturé : total approximatif (compte borné). */
  degraded?: boolean;
}

// ============================================================================
// Helpers
// ============================================================================

async function getD1() {
  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const ctx = await getCloudflareContext({ async: true });
  return (ctx as any).env?.DB;
}

// Get synonyms from D1 (simple list, not graph)
async function getSynonymsD1(db: any): Promise<string[]> {
  try {
    const r = await db.prepare('SELECT term, synonyms FROM SearchSynonym').all();
    const result: string[] = [];
    for (const row of (r?.results || [])) {
      if (row.term) result.push(row.term);
      if (row.synonyms) {
        try {
          const syns = typeof row.synonyms === 'string' ? JSON.parse(row.synonyms) : row.synonyms;
          if (Array.isArray(syns)) result.push(...syns);
        } catch {}
      }
    }
    return result;
  } catch {
    return [];
  }
}

// Expand query with synonyms (simple)
function expandQueryWithSynonyms(q: string, synonyms: string[]): { variants: string[]; synonymsApplied: string[] } {
  const trimmed = q.trim();
  if (!trimmed) return { variants: [], synonymsApplied: [] };
  
  const variants: string[] = [trimmed];
  const applied: string[] = [];
  
  // Check each synonym to see if it matches
  for (const syn of synonyms) {
    if (!syn || typeof syn !== 'string') continue;
    const lowerSyn = syn.toLowerCase();
    if (trimmed.toLowerCase().includes(lowerSyn)) {
      // Already in the query
      continue;
    }
    // This is a simple expansion - in a real FTS we'd do more
  }
  
  return { variants, synonymsApplied: applied };
}

// Highlight matched terms in a string
function highlight(text: string, q: string): string | null {
  if (!text || !q) return text || null;
  const terms = q.split(/\s+/).filter(t => t.length > 2);
  if (terms.length === 0) return text;
  
  let result = text;
  for (const term of terms) {
    const regex = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    result = result.replace(regex, '<mark>$1</mark>');
  }
  return result;
}

// Empty response
function emptyResponse(opts: any): SearchResponse {
  return {
    query: opts.q || '',
    variants: [],
    expandedQuery: opts.expandedQuery?.expandedQuery,
    synonymsApplied: opts.expandedQuery?.synonymsApplied || [],
    page: opts.page,
    limit: opts.limit,
    total: 0,
    totalPages: 0,
    sort: opts.sort,
    durationMs: 0,
    filters: opts.filters || {},
    results: [],
    facets: {
      type: {},
      subjectId: {},
      classId: {},
      sectionId: {},
      year: {},
      trimester: {},
      language: {},
      hasCorrection: 0,
    },
  };
}

// ============================================================================
// Main search function
// ============================================================================
export async function searchV2(options: SearchOptions): Promise<SearchResponse> {
  const t0 = Date.now();
  const q = (options.q || '').trim();
  const page = Math.max(1, options.page || 1);
  const limit = Math.min(50, Math.max(1, options.limit || 20));
  const offset = (page - 1) * limit;
  const sort = options.sort || 'relevance';
  const filters: SearchFilters = options.filters || {};
  
  try {
    const db = await getD1();
    if (!db) {
      return { ...emptyResponse({ q, page, limit, sort, filters, t0 }), durationMs: Date.now() - t0 };
    }
    
    // 1. Get synonyms
    const synonyms = await getSynonymsD1(db);
    const expandedQuery = expandQueryWithSynonyms(q, synonyms);
    
    // 2. Resolve slugs to IDs
    let subjectIds: string[] = [];
    let classIds: string[] = [];
    let sectionIds: string[] = [];
    
    if (filters.subject?.length) {
      const placeholders = filters.subject.map(() => '?').join(',');
      const r = await db.prepare(`SELECT id FROM Subject WHERE slug IN (${placeholders})`).bind(...filters.subject).all();
      subjectIds = (r?.results || []).map((s: any) => s.id);
      if (!subjectIds.length) return emptyResponse({ q, page, limit, sort, filters, t0, expandedQuery });
    }
    if (filters.class?.length) {
      const placeholders = filters.class.map(() => '?').join(',');
      const r = await db.prepare(`SELECT id FROM "Class" WHERE slug IN (${placeholders})`).bind(...filters.class).all();
      classIds = (r?.results || []).map((c: any) => c.id);
      if (!classIds.length) return emptyResponse({ q, page, limit, sort, filters, t0, expandedQuery });
    }
    if (filters.section?.length) {
      const placeholders = filters.section.map(() => '?').join(',');
      const r = await db.prepare(`SELECT id, slug, classId FROM Section WHERE slug IN (${placeholders})`).bind(...filters.section).all();
      // 2026-12-16 : les slugs de section sont partages entre classes
      // (`maths` existe en 3AS ET en 4AS). Si un filtre de classe est actif,
      // on ne garde que les sections de ces classes ; sinon on conserve
      // toutes les sections portant ce slug (3AS + 4AS).
      const rows = filterSectionsByClass(r?.results || [], classIds);
      sectionIds = rows.map((s: any) => s.id);
      if (!sectionIds.length) return emptyResponse({ q, page, limit, sort, filters, t0, expandedQuery });
    }
    
    // 3. Build WHERE clause
    // 2026-12-15 : isHidden = 0 obligatoire.
    // Une ressource masquee (isHidden=1) ne doit JAMAIS remonter dans la
    // recherche publique : sans ce filtre, la recherche ressortait les copies
    // redondantes que le nettoyage catalogue vient de masquer, et les
    // ressourcesmises en ligne par leur enseignant avec isHidden=1.
    const conditions: string[] = ["r.status = 'PUBLISHED'", "r.isHidden = 0"];
    const params: any[] = [];
    
    if (q) {
      // Substring search on title, description, summary.
      //
      // 2026-11-12: LIKE -> instr(). D1's SQLite refuses any LIKE/GLOB
      // pattern longer than 48 BYTES ("LIKE or GLOB pattern too complex"),
      // so every query over ~46 chars threw and was swallowed by the catch
      // below (empty results, HTTP 200 -> the search looked alive while
      // returning nothing). instr() does the same case-insensitive substring
      // match, with no pattern-length limit and no wildcard escaping needed.
      const needle = q.slice(0, 200);
      // 2026-12-04 : les tags sont enfin cherchables. L'auto-tagger les genere
      // (src/lib/auto-tagger.ts) mais la recherche les ignorait.
      conditions.push(
        "(instr(lower(r.title), lower(?)) > 0 OR instr(lower(r.description), lower(?)) > 0 OR instr(lower(r.summary), lower(?)) > 0 OR instr(lower(IFNULL(r.tags, '')), lower(?)) > 0)"
      );
      params.push(needle, needle, needle, needle);
    }
    if (subjectIds.length) {
      const placeholders = subjectIds.map(() => '?').join(',');
      conditions.push(`r.subjectId IN (${placeholders})`);
      params.push(...subjectIds);
    }
    if (classIds.length) {
      const placeholders = classIds.map(() => '?').join(',');
      conditions.push(`r.classId IN (${placeholders})`);
      params.push(...classIds);
    }
    if (sectionIds.length) {
      const placeholders = sectionIds.map(() => '?').join(',');
      conditions.push(`r.sectionId IN (${placeholders})`);
      params.push(...sectionIds);
    }
    if (filters.type?.length) {
      const placeholders = filters.type.map(() => '?').join(',');
      conditions.push(`r.type IN (${placeholders})`);
      params.push(...filters.type);
    }
    if (filters.year?.length) {
      const placeholders = filters.year.map(() => '?').join(',');
      conditions.push(`r.year IN (${placeholders})`);
      params.push(...filters.year);
    }
    if (filters.trimester?.length) {
      const placeholders = filters.trimester.map(() => '?').join(',');
      conditions.push(`r.trimester IN (${placeholders})`);
      params.push(...filters.trimester);
    }
    if (filters.language?.length) {
      const placeholders = filters.language.map(() => '?').join(',');
      conditions.push(`r.language IN (${placeholders})`);
      params.push(...filters.language);
    }
    if (filters.hasCorrection !== undefined) {
      conditions.push(filters.hasCorrection ? 'r.hasCorrection = 1' : 'r.hasCorrection = 0');
    }
    if (filters.teacherId) {
      // teacherId is numericId
      const teacherRow: any = await db.prepare(
        "SELECT id FROM User WHERE numericId = ? AND role = 'TEACHER' LIMIT 1"
      ).bind(parseInt(filters.teacherId, 10)).first();
      if (teacherRow) {
        conditions.push('r.teacherId = ?');
        params.push(teacherRow.id);
      } else {
        return emptyResponse({ q, page, limit, sort, filters, t0, expandedQuery });
      }
    }
    
    const whereClause = conditions.join(' AND ');
    
    // 4. ORDER BY
    const orderBy = sort === 'recent' ? 'r.publishedAt DESC' :
                    sort === 'popular' ? 'r.viewsCount DESC' :
                    sort === 'downloads' ? 'r.downloadsCount DESC' :
                    'r.publishedAt DESC'; // 'relevance' defaults to recent (no FTS score)
    
    // 5. Main query - resources with joins
    const resourcesSql = [
      'SELECT',
      '  r.id, r.numericId, r.slug, r.title, r.description, r.type, r.year, r.trimester,',
      '  r.language, r.hasCorrection, r.viewsCount, r.downloadsCount,',
      '  r.publishedAt, r.subjectId, r.classId, r.sectionId, r.teacherId,',
      '  s.id as s_id, s.slug as s_slug, s.nameFr as s_nameFr, s.color as s_color,',
      '  c.id as c_id, c.slug as c_slug, c.nameFr as c_nameFr,',
      '  sec.id as sec_id, sec.slug as sec_slug, sec.nameFr as sec_nameFr,',
      '  t.id as t_id, t.firstName as t_firstName, t.lastName as t_lastName',
      'FROM Resource r',
      'LEFT JOIN `Subject` s ON r.subjectId = s.id',
      'LEFT JOIN `Class` c ON r.classId = c.id',
      'LEFT JOIN `Section` sec ON r.sectionId = sec.id',
      'LEFT JOIN `User` t ON r.teacherId = t.id',
      'WHERE ' + whereClause,
      'ORDER BY ' + orderBy,
      'LIMIT ? OFFSET ?',
    ].join('\n');
    
    // 6. Count + facettes : mis en cache KV 10 min (2026-12-06)
    //
    // Mesure 24 h (05/12) : la recherche = 75 % du CPU D1 du site.
    //   COUNT(*)        : 1 732 exec/j (328 s, 26,7 M rows lues)
    //   GROUP BY facets : plein scan aussi
    // Les deux partagent le meme WHERE et ne dependent QUE de (q, filtres) :
    // ni la page, ni le tri. Le cache de reponse (60 s) ne suffisait pas
    // (les requetes revenaient ~toutes les minutes).
    // 2026-12-19 : le COUNT est BORNÉ (budget de lignes). Aujourd'hui le
    // corpus fait 15 422 lignes → le total reste EXACT ; demain, si le
    // catalogue double, le scan est plafonne au lieu de lire 100 % de la
    // table à chaquemiss de cache.
    const countSql =
      'SELECT COUNT(*) as total FROM (SELECT 1 FROM Resource r WHERE ' +
      whereClause +
      ' LIMIT 50000)';

    const facetsSql = [
      'SELECT type, subjectId, classId, sectionId, year, trimester, language, hasCorrection, COUNT(*) as cnt',
      'FROM Resource r',
      'WHERE ' + whereClause,
      'GROUP BY type, subjectId, classId, sectionId, year, trimester, language, hasCorrection',
    ].join('\n');

    // 7. Run in parallel : resultats (page courante) + meta (cache KV)
    const [resourcesResult, meta] = await Promise.all([
      db.prepare(resourcesSql).bind(...params, limit, offset).all(),
      getSearchMeta({ db, q, filters, countSql, facetsSql, params }),
    ]);

    let total = meta.total;
    let degraded = meta.degraded === true;
    if (degraded) {
      // D1 saturé : impossible de compter exactement. On fait un compte
      // SURBOUNDÉ (200 lignes max) pour afficher un ordre de grandeur
      // au lieu de renvoyer une page vide ET une erreur 500.
      total = await boundedCount(db, whereClause, params);
    }
    const resources = resourcesResult?.results || [];
    
    // 8. Format results
    const results: SearchResult[] = resources.map((r: any) => ({
      id: r.id,
      numericId: r.numericId,
      slug: r.slug,
      title: r.title,
      titleHighlighted: highlight(r.title || '', q),
      descriptionHighlighted: highlight((r.description || '').slice(0, 200), q),
      type: r.type,
      subject: r.s_id ? { nameFr: r.s_nameFr, slug: r.s_slug, color: r.s_color } : null,
      class: r.c_id ? { nameFr: r.c_nameFr, slug: r.c_slug } : null,
      section: r.sec_id ? { nameFr: r.sec_nameFr, slug: r.sec_slug } : null,
      teacher: r.t_id ? { firstName: r.t_firstName, lastName: r.t_lastName } : null,
      year: r.year,
      trimester: r.trimester,
      language: r.language,
      hasCorrection: !!r.hasCorrection,
      viewsCount: r.viewsCount || 0,
      downloadsCount: r.downloadsCount || 0,
      publishedAt: r.publishedAt,
      score: 0, // No FTS score in D1 version
      ftsScore: 0,
      trgmScore: 0,
    }));
    
    // 9. Facettes : viennent du cache meta (voir getSearchMeta)
    const facets = meta.facets;

    return {
      query: q,
      variants: expandedQuery.variants,
      expandedQuery: expandedQuery.expandedQuery,
      synonymsApplied: expandedQuery.synonymsApplied,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      sort,
      durationMs: Date.now() - t0,
      filters,
      results,
      facets,
      degraded,
    };
  } catch (e: any) {
    console.error('[search-v2-d1] error:', e?.message);
    return { ...emptyResponse({ q, page, limit, sort, filters, t0 }), durationMs: Date.now() - t0 };
  }
}

/**
 * Compte SURBOUNDÉ : au plus `budget` lignes sont lues.
 * Sert de repli quand D1 est saturé (on ne peut pas faire le COUNT exact).
 * 2026-12-19 : évite le 500 sur /fr/recherche pendant un incident D1.
 */
async function boundedCount(db: any, whereClause: string, params: any[], budget = 200): Promise<number> {
  try {
    const r = await db
      .prepare(
        `SELECT COUNT(*) as c FROM (SELECT 1 FROM Resource r WHERE ${whereClause} LIMIT ${budget})`,
      )
      .bind(...params)
      .first();
    return Number(r?.c || 0);
  } catch (e: any) {
    console.warn('[search-v2-d1] bounded count failed:', e?.message?.slice(0, 160));
    return 0;
  }
}

// ============================================================================
// Cached search (wraps searchV2 with KV cache)
// ============================================================================
export async function cachedSearchV2(options: SearchOptions): Promise<SearchResponse> {
  const cacheKey = `search-v2-${JSON.stringify(options)}`;
  try {
    const { cachedD1Query } = await import('@/lib/kv-cache');
    return await cachedD1Query({
      key: cacheKey,
      ttl: 60, // 1 min
      query: () => searchV2(options),
    });
  } catch {
    return await searchV2(options);
  }
}
