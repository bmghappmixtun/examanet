import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * PERF 2026-09-02: Replaced Prisma/Hyperdrive with D1 direct
 * 
 * Previous version: 80% error rate due to Prisma + Hyperdrive issues
 * Now: Direct D1 queries via getCloudflareContext
 *
 * PERF 2026-12-06: the two COUNT(*) were re-run on EVERY call -> 4,7 M rows
 * read per day just for a health check (the site has ~15 422 resources).
 * The counters are now cached in KV for 15 min (src/lib/health-db.ts). A
 * cheap 'SELECT 1' still runs on every call so the check never says 'ok'
 * while D1 is down.
 */
export async function GET() {
  try {
    // Use a try/catch around the dynamic import (CF Workers can have
    // module loading race conditions on cold start)
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const ctx = await getCloudflareContext({ async: true });
    const db = ctx.env?.DB;
    
    if (!db) {
      return NextResponse.json({ ok: false, error: 'DB not bound' }, { status: 503 });
    }

    let kv: any = null;
    try {
      const { getKV } = await import('@/lib/kv-cache');
      kv = await getKV();
    } catch {
      // Pas de binding KV dans ce contexte : le health check fonctionne
      // quand meme, sans cache.
    }

    const { getHealthPayload } = await import('@/lib/health-db');
    const { payload, cached } = await getHealthPayload(db, kv);

    return NextResponse.json({
      ok: true,
      platform: 'cloudflare-workers',
      db: {
        ok: true,
        latency: payload.latency,
        countAll: payload.countAll,
        countPublished: payload.countPublished,
        sampleTitle: payload.sampleTitle,
      },
      cached,
      timestamp: new Date().toISOString(),
    });
  } catch (e: any) {
    return NextResponse.json({
      ok: false,
      error: e?.message || String(e),
    }, { status: 503 });
  }
}
