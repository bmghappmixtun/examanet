// @ts-nocheck
import { NextRequest, NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { rateLimitKv, rateLimitResponse } from '@/lib/rate-limit-kv';
import { logSearchRequest } from '@/lib/search-logger';
import { getClientIp } from '@/lib/security';

export const runtime = 'nodejs';
export const revalidate = 60; // 5 min cache

const SUGGEST_TYPES = ['resource', 'teacher', 'subject', 'class', 'section'] as const;
type SuggestType = (typeof SUGGEST_TYPES)[number];

interface SuggestResult {
  type: SuggestType;
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  icon?: string;
}

async function getD1() {
  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const ctx = await getCloudflareContext({ async: true });
  return (ctx as any).env?.DB;
}

async function getKv() {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const ctx = await getCloudflareContext({ async: true });
    return (ctx as any).env?.APP_CACHE || null;
  } catch {
    return null;
  }
}

/**
 * Budget de CANDIDATS examines par le suggest.
 *
 * 2026-12-19 : mesure CF (7 j) — `/api/search/suggest` est le 1er
 * consommateur D1 du site : 247 executions / 2 341 481 lignes lues
 * (≈ 9 477 lignes PAR appel, 20,8 s de CPU). Sur un terme rare, SQLite
 * devait parcourir tout l'index `resource_views_idx` pour ne trouver
 * RIEN (les 8 lignes les plus vues ne matchaient pas).
 *
 * Budget de 3 000 mesure sur la D1 de prod (8 termes) :
 *   rows lues  ancien 24 825 → nouveau 9 326 (-62 %)
 *   résultats identiques pour devoir / math / physique / serie / exercice
 *   "controle" : 5 suggestions avant, 3 après (les 2 perdues sont des
 *   documents peu vus, hors du top 3 000 par vues) — arbitrage assumé :
 *   1 500 rendait 2 suggestions sur les termes fréquents, 5 000 ne
 *   gagnait plus rien sur le cas pathologique (le scan s'arrêtait déjà
 *   avant).
 */
const CANDIDATE_BUDGET = 3000;
/** Cache KV des suggestions (cle = hash de la requete). */
const SUGGEST_KV_PREFIX = 'suggest:v2:';
const SUGGEST_KV_TTL = 60;

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

async function searchResources(db: any, q: string, limit: number): Promise<SuggestResult[]> {
  const trimmed = q.trim();
  if (!trimmed) return [];

  // 2026-11-13: D1 refuses LIKE patterns over 48 BYTES ("pattern too complex"),
  // so a ~24-char Arabic query threw and killed suggest. instr() = same match.
  // 2026-09-05: also filter isHidden=0 to hide unpublished resources
  // (DO NOT put JS-style // comments inside the SQL template literal — SQLite doesn't understand them)
  // 2026-11-18: FORCE the viewsCount index (resource_views_idx).
  // instr(lower(...)) is not indexable, so the planner used to scan ALL
  // 15 422 rows AND sort them: 88-205 ms of D1 CPU PER KEYSTROKE (measured
  // on the live DB). That burned the account's 10-second CPU budget, and once
  // it was blown EVERY D1 query of the whole DB started failing with
  // "D1 DB is overloaded" (2026-11-16 + 2026-11-17 => 105 + 85 HTTP 500 on
  // /fr/recherche, /api/search/suggest, /api/ressources/*/detail, ...).
  // Walking resource_views_idx in viewsCount DESC order lets SQLite stop as
  // soon as `limit` rows matched: SAME rows, SAME order, 0.4-2.4 ms (87-342x
  // faster, verified row-by-row against the live DB on 2026-11-18).
  const buildSql = (indexed: boolean) =>
    [
      // 2026-12-19 : parcours BORNÉ (CANDIDATE_BUDGET). Le sous-requete lit
      // l'index `resource_views_idx` (viewsCount DESC) et s'arrete après
      // CANDIDATE_BUDGET lignes ; le filtre `instr()` est ensuite appliqué
      // sur ce lot. SQLite peut donc s'arreter tot au lieu de parcourir les
      // 15 422 lignes quand le terme est rare (9 477 lignes lues par appel
      // avant, 1er consommateur D1 du site).
      'SELECT r.id, r.numericId, r.title, r.slug, r.type,',
      '       s.nameFr as subjectName, c.nameFr as className',
      'FROM (',
      '  SELECT id, numericId, title, slug, type, description, summary, tags, subjectId, classId, viewsCount',
      '  FROM Resource' + (indexed ? ' INDEXED BY resource_views_idx' : ''),
      "  WHERE status = 'PUBLISHED' AND isHidden = 0",
      '  ORDER BY viewsCount DESC',
      '  LIMIT ' + CANDIDATE_BUDGET,
      ') r',
      'LEFT JOIN `Subject` s ON r.subjectId = s.id',
      'LEFT JOIN `Class` c ON r.classId = c.id',
      // 2026-12-04 : tags cherchables (l'auto-tagger les genere).
      "WHERE (instr(lower(r.title), lower(?)) > 0 OR instr(lower(r.description), lower(?)) > 0 OR instr(lower(r.summary), lower(?)) > 0 OR instr(lower(IFNULL(r.tags, '')), lower(?)) > 0)",
      'ORDER BY r.viewsCount DESC',
      'LIMIT ?',
    ].join(' ');

  let r: any;
  try {
    r = await db.prepare(buildSql(true)).bind(trimmed, trimmed, trimmed, trimmed, limit).all();
  } catch (e: any) {
    // If a future migration drops resource_views_idx, fall back to the plain
    // query instead of 500-ing the whole autocomplete.
    if (!/no such index/i.test(e?.message || '')) throw e;
    r = await db.prepare(buildSql(false)).bind(trimmed, trimmed, trimmed, trimmed, limit).all();
  }

  return (r?.results || []).map((row: any) => ({
    type: 'resource' as SuggestType,
    id: row.id,
    numericId: row.numericId,
    title: row.title,
    subtitle: [row.subjectName, row.className].filter(Boolean).join(' • '),
    href: `/fr/ressources/${row.numericId || row.id}/${row.slug}`,
    icon: 'file-text',
  }));
}

async function searchTeachers(db: any, q: string, limit: number): Promise<SuggestResult[]> {
  const trimmed = q.trim();
  if (!trimmed) return [];

  // 2026-11-13: D1 refuses LIKE patterns over 48 BYTES ("pattern too complex"),
  // so a ~24-char Arabic query threw and killed suggest. instr() = same match.
  const r = await db.prepare(`
    SELECT id, numericId, slug, firstName, lastName, schoolName
    FROM User
    WHERE role = 'TEACHER' AND status = 'ACTIVE'
      AND (instr(lower(firstName), lower(?)) > 0 OR instr(lower(lastName), lower(?)) > 0 OR instr(lower(IFNULL(schoolName, '')), lower(?)) > 0)
    LIMIT ?
  `).bind(trimmed, trimmed, trimmed, limit).all();
  
  return (r?.results || []).map((row: any) => ({
    type: 'teacher' as SuggestType,
    id: row.id,
    numericId: row.numericId,
    title: `${row.firstName} ${row.lastName}`,
    subtitle: row.schoolName || 'Enseignant',
    href: `/fr/professeurs/${row.numericId || row.id}`,
    icon: 'user',
  }));
}

async function searchSubjects(db: any, q: string, limit: number): Promise<SuggestResult[]> {
  const trimmed = q.trim().toLowerCase();
  if (!trimmed) return [];
  
  // 2026-11-13: D1 refuses LIKE patterns over 48 BYTES ("pattern too complex"),
  // so a ~24-char Arabic query threw and killed suggest. instr() = same match.
  const r = await db.prepare(`
    SELECT id, slug, nameFr, nameAr
    FROM Subject
    WHERE instr(lower(nameFr), lower(?)) > 0 OR instr(lower(nameAr), lower(?)) > 0
    ORDER BY nameFr ASC
    LIMIT ?
  `).bind(trimmed, trimmed, limit).all();
  
  return (r?.results || []).map((row: any) => ({
    type: 'subject' as SuggestType,
    id: row.id,
    title: row.nameFr,
    href: `/fr/matieres/${row.slug}`,
    icon: 'book',
  }));
}

export async function GET(req: NextRequest) {
  // 2026-09-07: Rate limit per IP — 60 req/min (suggest is autocomplete, higher threshold)
  const rl = await rateLimitKv(req, 'search-suggest', 60, 60 * 1000);
  if (!rl.allowed) {
    logSearchRequest({
      endpoint: 'search-suggest',
      request: req,
      query: req.nextUrl.searchParams.get('q') || '',
      status: 429,
      durationMs: 0,
    }).catch(() => {});
    return rateLimitResponse(rl);
  }

  try {
    const q = (req.nextUrl.searchParams.get('q') || '').trim();
    if (!q || q.length < 2) {
      return NextResponse.json({ results: [] });
    }
    
    // 2026-12-19 : cache KV des suggestions (60 s). La meme requete
    // (memo/prefixe tape par plusieurs visiteurs, ou re-tape apres un
    // retour arriere) ne rebouge plus D1.
    const kv = await getKv();
    const cacheKey = SUGGEST_KV_PREFIX + fnv1a(q.toLowerCase());
    if (kv) {
      try {
        const hit = await kv.get(cacheKey, { type: 'json' });
        if (hit && Array.isArray(hit.results)) {
          return NextResponse.json({ results: hit.results, cached: true });
        }
      } catch (e: any) {
        console.warn('[search/suggest] cache read failed:', e?.message);
      }
    }

    const db = await getD1();
    if (!db) {
      return NextResponse.json({ results: [], error: 'DB not available' }, { status: 503 });
    }
    
    const [resources, teachers, subjects] = await Promise.all([
      searchResources(db, q, 5),
      searchTeachers(db, q, 3),
      searchSubjects(db, q, 3),
    ]);
    
    const results = [...resources, ...teachers, ...subjects];
    if (kv) {
      try {
        await kv.put(cacheKey, JSON.stringify({ results }), { expirationTtl: SUGGEST_KV_TTL });
      } catch (e: any) {
        console.warn('[search/suggest] cache write failed:', e?.message);
      }
    }

    return NextResponse.json({ results });
  } catch (e: any) {
    console.error('[search/suggest] error:', e?.message);
    logSearchRequest({
      endpoint: 'search-suggest',
      request: req,
      query: req.nextUrl.searchParams.get('q') || '',
      status: 500,
      durationMs: 0,
    }).catch(() => {});
    return NextResponse.json({ results: [], error: e?.message }, { status: 500 });
  }
}
