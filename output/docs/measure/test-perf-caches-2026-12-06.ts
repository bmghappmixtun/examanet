/**
 * 2026-12-06 — Tests des 3 correctifs PERF + le correctif OAuth www->apex.
 *
 * 1. getSearchMeta : le COUNT(*) et les facettes (pleins scans) ne sont plus
 *    re-executes a chaque appel — ils passent par le cache KV.
 * 2. getHealthPayload : les deux COUNT(*) de /api/health ne sont plus
 *    re-executes a chaque appel, mais D1 reste verifie (SELECT 1).
 * 3. getCanonicalRedirectUrl : www.examanet.com redirige vers l'apex
 *    (hote canonique) — corrige le cookie d'etat OAuth pose sur le mauvais
 *    hote (« State cookie was missing »).
 *
 * Lancement : npx tsx output/docs/measure/test-perf-caches-2026-12-06.ts
 */
import assert from 'node:assert';

function makeFakeKV() {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string, opts?: any) {
      if (!store.has(key)) return null;
      const raw = store.get(key)!;
      return opts?.type === 'json' ? JSON.parse(raw) : raw;
    },
    async put(key: string, value: any) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
  };
}

function makeSearchDb(count: number, facetRows: any[]) {
  const calls: string[] = [];
  const db: any = {
    calls,
    prepare(sql: string) {
      const stmt: any = { sql, args: [] as any[] };
      stmt.bind = (...args: any[]) => {
        stmt.args = args;
        return stmt;
      };
      stmt.first = async () => {
        calls.push(sql);
        // La recherche attend 'as total', le health check attend 'as c'.
        if (/COUNT\(\*\)/.test(sql)) return { total: count, c: count };
        if (/SELECT 1 AS ok/.test(sql)) return { ok: 1 };
        return null;
      };
      stmt.all = async () => {
        calls.push(sql);
        return { results: facetRows };
      };
      return stmt;
    },
  };
  return db;
}

async function main() {
  const { getSearchMeta, searchMetaCacheKey, buildFacets } = await import(
    '../../../src/lib/search-meta-cache',
  );
  const { getHealthPayload, HEALTH_CACHE_KEY } = await import('../../../src/lib/health-db');
  const { getCanonicalRedirectUrl, REDIRECTED_HOSTS } = await import(
    '../../../src/lib/canonical-host',
  );

  let failures = 0;
  const check = (label: string, fn: () => void) => {
    try {
      fn();
      console.log('  OK  ' + label);
    } catch (e: any) {
      failures++;
      console.error('  KO  ' + label + '\n      ' + (e?.message || e));
    }
  };

  /* ================================================================ */
  console.log('\n[1] Cache du meta de recherche (COUNT + facettes)');
  /* ================================================================ */
  const facetRows = [
    { type: 'cours', subjectId: 's1', classId: 'c1', sectionId: null, year: '3AS', trimester: '1', language: 'fr', hasCorrection: 1, cnt: 12 },
    { type: 'devoir', subjectId: 's1', classId: 'c2', sectionId: null, year: '3AS', trimester: '2', language: 'fr', hasCorrection: 0, cnt: 7 },
  ];
  const countSql = 'SELECT COUNT(*) as total FROM Resource r WHERE 1=1';
  const facetsSql = 'SELECT type, COUNT(*) as cnt FROM Resource r WHERE 1=1 GROUP BY type';

  const kv1 = makeFakeKV();
  const db1 = makeSearchDb(15422, facetRows);
  const meta1 = await getSearchMeta({
    db: db1,
    q: 'physique',
    filters: { class: ['3as'] },
    countSql,
    facetsSql,
    params: [],
    kv: kv1,
  });

  check('1er appel : COUNT + facettes executes, mis en cache', () => {
    assert.strictEqual(meta1.cached, false);
    assert.strictEqual(meta1.total, 15422);
    assert.strictEqual(meta1.facets.type.cours, 12);
    assert.strictEqual(meta1.facets.hasCorrection, 12);
    assert.strictEqual(db1.calls.length, 2, 'requetes D1 : ' + db1.calls.length);
    assert.strictEqual(kv1.store.size, 1, 'entrees KV : ' + kv1.store.size);
  });

  const db2 = makeSearchDb(15422, facetRows);
  const meta2 = await getSearchMeta({
    db: db2,
    q: 'physique',
    filters: { class: ['3as'] },
    countSql,
    facetsSql,
    params: [],
    kv: kv1,
  });

  check('2e appel : AUCUNE requete D1 (cache KV), meme resultat', () => {
    assert.strictEqual(meta2.cached, true);
    assert.strictEqual(db2.calls.length, 0, 'requetes D1 : ' + db2.calls.length);
    assert.strictEqual(meta2.total, meta1.total);
    assert.deepStrictEqual(meta2.facets, meta1.facets);
  });

  check('la cle KV est courte, stable et differente selon (q, filtres)', () => {
    const k1 = searchMetaCacheKey('physique', { class: ['3as'] });
    const k2 = searchMetaCacheKey('physique', { class: ['3as'] });
    const k3 = searchMetaCacheKey('math', { class: ['3as'] });
    const k4 = searchMetaCacheKey('physique', { class: ['4as'] });
    assert.strictEqual(k1, k2);
    assert.notStrictEqual(k1, k3);
    assert.notStrictEqual(k1, k4);
    assert.ok(k1.length < 60, 'cle trop longue : ' + k1);
    assert.ok(k1.startsWith('d1:search-meta-v2-'));
  });

  check('buildFacets reproduit les compteurs du GROUP BY', () => {
    const f = buildFacets(facetRows);
    assert.strictEqual(f.type.cours, 12);
    assert.strictEqual(f.type.devoir, 7);
    assert.strictEqual(f.subjectId.s1, 19);
    assert.strictEqual(f.classId.c1, 12);
    assert.strictEqual(f.year['3AS'], 19);
    assert.strictEqual(f.hasCorrection, 12);
  });

  /* ================================================================ */
  console.log('\n[2] Cache du payload /api/health');
  /* ================================================================ */
  const kv2 = makeFakeKV();
  const db3 = makeSearchDb(15422, []);
  const h1 = await getHealthPayload(db3, kv2);

  check('1er appel : les compteurs sont lus en base', () => {
    assert.strictEqual(h1.cached, false);
    assert.strictEqual(h1.payload.countAll, 15422);
    assert.strictEqual(h1.payload.countPublished, 15422);
    assert.ok(h1.payload.checkedAt > 0);
    assert.strictEqual(kv2.store.size, 1);
  });

  const db4 = makeSearchDb(15422, []);
  const h2 = await getHealthPayload(db4, kv2);

  check('2e appel : plus aucun COUNT(*), seulement la verification D1', () => {
    assert.strictEqual(h2.cached, true);
    assert.strictEqual(h2.payload.countAll, h1.payload.countAll);
    const counts = db4.calls.filter((c: string) => /COUNT\(\*\)/.test(c));
    assert.strictEqual(counts.length, 0, 'COUNT(*) encore execute : ' + counts.length);
    const liveness = db4.calls.filter((c: string) => /SELECT 1 AS ok/.test(c));
    assert.strictEqual(liveness.length, 1, 'verification D1 absente');
  });

  check('la cle de cache du health check est stable', () => {
    assert.strictEqual(HEALTH_CACHE_KEY, 'd1:health-db-v2');
    assert.ok(kv2.store.has(HEALTH_CACHE_KEY));
  });

  /* ================================================================ */
  console.log('\n[3] Redirection www -> apex (hote canonique)');
  /* ================================================================ */
  check('www redirige vers l apex, chemin et query conserves', () => {
    const url = getCanonicalRedirectUrl({
      protocol: 'https:',
      hostname: 'www.examanet.com',
      pathname: '/fr/recherche',
      search: '?q=physique',
    });
    assert.strictEqual(url, 'https://examanet.com/fr/recherche?q=physique');
  });

  check('l apex ne redirige pas', () => {
    assert.strictEqual(
      getCanonicalRedirectUrl({ hostname: 'examanet.com', pathname: '/fr' }),
      null,
    );
  });

  check('les autres hotes (dev, workers.dev) ne redirigent pas', () => {
    assert.strictEqual(
      getCanonicalRedirectUrl({ hostname: 'examanet-dev.examanet-poc.workers.dev', pathname: '/fr' }),
      null,
    );
    assert.strictEqual(
      getCanonicalRedirectUrl({ hostname: 'localhost', pathname: '/fr' }),
      null,
    );
  });

  check('la racine www est redirigee', () => {
    const url = getCanonicalRedirectUrl({ hostname: 'www.examanet.com', pathname: '/' });
    assert.strictEqual(url, 'https://examanet.com/');
  });

  check('seul www est dans la liste des hotes redirigees', () => {
    assert.deepStrictEqual(REDIRECTED_HOSTS, ['www.examanet.com']);
  });

  console.log('\n' + (failures === 0 ? 'TOUT EST VERT' : failures + ' TEST(S) EN ECHEC'));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
