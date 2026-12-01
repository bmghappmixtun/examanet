// @ts-nocheck
/**
 * /api/cron/monitor-alerts
 * 
 * PERF 2026-09-02: Performance and error monitoring with alerts.
 * Called every 5min by CF Cron trigger.
 * 
 * What it does:
 * 1. Reads the last 5min of metrics from KV
 * 2. Calculates error rate and P95 latency
 * 3. If thresholds exceeded, sends email via Resend
 * 4. Throttles alerts (max 1 per endpoint per 30min)
 * 
 * Thresholds (configurable):
 * - Error rate > 10% (5xx responses / total)
 * - P95 latency > 2500ms, avec au moins 20 échantillons ET au moins 2 requêtes
 *   lentes dans la fenêtre (2026-11-14 : un seul rendu à froid de /fr à 1,1 s
 *   déclenchait le mail, 2 à 8 fois par jour, sur un site à 0 % d'erreur)
 * 
 * Storage: Uses CF Workers KV (examanet-prod-app-cache namespace).
 * Key: "metric:{bucket_10min}:{timestamp}:{path_hash}:{uuid}" with { durationMs, statusCode }
 * Each request writes 1 entry. We keep last 30min of data.
 *
 * 2026-12-01 : le scan est limite aux seaux de 10 min de la fenetre + pagination
 * plafonnee (voir METRIC_BUCKET_MS / MAX_LIST_PAGES). Avant, le scan parcourait tout le
 * namespace — 2 298 450 operations `list` payantes sur la periode de facturation du
 * 09/11 au 09/12 (6,49 $ d'overage), 4 min 33 par run, pour zero cle exploitable.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { Resend } from 'resend';
import { requireCronSecret } from '@/lib/cf-auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Alert thresholds
const ERROR_RATE_THRESHOLD = 0.10; // 10%
// 2026-11-14 — recalibrage. Ce que la métrique mesure : la DURÉE CÔTÉ SERVEUR
// (worker-cron.js enregistre `Date.now() - startTime`). Deux régimes très
// différents se mélangent dans la même fenêtre :
//   • hit du cache edge (s-maxage)  → ~0 ms
//   • rendu à froid (SSR + D1)       → 700-1600 ms sur /fr
// Avec 12 échantillons, `latencies[floor(12*0.95)]` = index 11 = le MAX :
// le seuil à 1000 ms se déclenchait donc sur UN SEUL rendu à froid de 1,1 s.
// Résultat : 2 à 8 mails par jour depuis la remise en route des crons
// (2026-11-10, b51d64c9), sur un site qui répondait 200 à 100 % des requêtes.
// Seuils recalibrés : 2500 ms (le rendu à froid de /fr est ~1,1 s, c'est la
// normale) + 20 échantillons minimum + au moins 2 requêtes lentes (un seul
// outlier ne déclenche plus rien).
const P95_THRESHOLD_MS = 2500;
const MIN_SAMPLES = 20;
const MIN_SLOW_SAMPLES = 2;
const ALERT_COOLDOWN_MS = 30 * 60 * 1000; // 30 min
const WINDOW_MS = 5 * 60 * 1000; // 5 min

// 2026-12-01 — FIN DU SCAN PAGINÉ ILLIMITÉ (facture Cloudflare : 6,49 $ d'overage KV
// « list » sur la période 09/11→09/12, soit 2 298 450 opérations `list` sur le seul
// namespace APP_CACHE).
//
// Le scan d'origine listait TOUT le namespace avec le préfixe « metric: ». Or KV renvoie
// `list_complete: false` tant qu'il reste des TOMBSTONES (clés expirées ou supprimées) à
// parcourir, même quand `keys` est vide : le namespace accumulait ~800 000 tombstones et
// chaque scan parcourait ~780 pages — soit 4 min 33 et ~1 000 opérations `list` par scan,
// pour ne récupérer AUCUNE clé exploitable (les 40 suppressions observées sur 23 jours
// prouvent que le nettoyage n'a jamais abouti).
//
// Correctif : les clés sont rangées dans des SEAUX DE 10 MINUTES (« metric:{bucket}:{ts}:… »)
// et le scan ne liste QUE le(s) seau(x) de la fenêtre. Le préfixe court-circuite tout le
// backlog de tombstones : 2 opérations `list` au lieu de ~1 000. La pagination est en outre
// plafonnée (MAX_LIST_PAGES) : quoi qu'il arrive, un run ne peut plus partir en vrille.
const METRIC_BUCKET_MS = 10 * 60 * 1000;
const MAX_LIST_PAGES = 3;
const BUCKET_PAD = 10;
const BULK_GET_CHUNK = 25;

/** Index de seau (10 min) d'un timestamp, en largeur fixe : tri lexicographique = chronologique. */
function metricBucket(ts: number): string {
  return String(Math.floor(ts / METRIC_BUCKET_MS)).padStart(BUCKET_PAD, '0');
}
const ENDPOINTS_TO_MONITOR = [
  '/api/health',
  '/api/ressources-data',
  '/api/professeurs/data',
  '/api/ressources/{id}/detail',
  '/fr',
  '/fr/ressources',
  '/fr/professeurs',
  '/admin',
  '/admin/utilisateurs',
  '/admin/catalog',
];

export async function GET(req: NextRequest) {
  // Auth check (2026-09-05: use cf-auth helper for CF env secret support)
  const authErr = await requireCronSecret(req, { devDefault: 'monitor-secret' });
  if (authErr) return authErr;
  
  try {
    const ctx = await getCloudflareContext({ async: true });
    const kv = (ctx as any).env.APP_CACHE;
    
    if (!kv) {
      return NextResponse.json({ error: 'KV not available' }, { status: 503 });
    }
    
    const now = Date.now();
    const windowStart = now - WINDOW_MS;
    
    // List all metric keys in window
    const metricKeys = await listKeysInWindow(kv, windowStart, now);
    
    // Aggregate by endpoint
    const stats = new Map<string, { total: number; errors: number; latencies: number[] }>();
    
    // Lecture par lots : le binding KV accepte un tableau de clés (1 appel au lieu de N).
    // L'ancien code faisait un `get` séquentiel par clé : ~125 requêtes par run.
    const metricValues: MetricEntry[] = [];
    try {
      for (let i = 0; i < metricKeys.length; i += BULK_GET_CHUNK) {
        const chunk = metricKeys.slice(i, i + BULK_GET_CHUNK);
        const res: any = await kv.get(chunk);
        const raws: any[] = Array.isArray(res) ? res : [res];
        for (const raw of raws) {
          const entry = parseMetricEntry(raw);
          if (entry) metricValues.push(entry);
        }
      }
    } catch {
      metricValues.length = 0;
    }

    // Repli : si le bulk get n'est pas supporté ou ne rend rien d'exploitable,
    // lecture séquentielle (correcte, juste plus lente).
    if (metricValues.length === 0 && metricKeys.length > 0) {
      for (const key of metricKeys) {
        const entry = parseMetricEntry(await kv.get(key, { type: 'json' }));
        if (entry) metricValues.push(entry);
      }
    }

    for (const value of metricValues) {
      const m = value;
      
      if (!stats.has(m.path)) {
        stats.set(m.path, { total: 0, errors: 0, latencies: [] });
      }
      const s = stats.get(m.path)!;
      s.total++;
      if (m.statusCode >= 500) s.errors++;
      s.latencies.push(m.durationMs);
    }
    
    // Check each endpoint against thresholds
    const alerts: any[] = [];
    for (const [path, s] of stats.entries()) {
      if (!ENDPOINTS_TO_MONITOR.some(ep => path === ep || path.startsWith(ep))) continue;
      if (s.total < MIN_SAMPLES) continue; // fenêtre trop petite pour être signifiante
      
      const errorRate = s.errors / s.total;
      s.latencies.sort((a, b) => a - b);
      const p50 = s.latencies[Math.floor(s.latencies.length * 0.5)] || 0;
      const p95 = s.latencies[Math.floor(s.latencies.length * 0.95)] || 0;
      const slowCount = s.latencies.filter(d => d > P95_THRESHOLD_MS).length;
      
      const issues: string[] = [];
      if (errorRate > ERROR_RATE_THRESHOLD) {
        issues.push(`Error rate ${(errorRate * 100).toFixed(1)}% > ${ERROR_RATE_THRESHOLD * 100}% (${s.errors}/${s.total})`);
      }
      if (p95 > P95_THRESHOLD_MS && slowCount >= MIN_SLOW_SAMPLES) {
        issues.push(`P95 ${p95}ms > ${P95_THRESHOLD_MS}ms (${slowCount}/${s.total} requêtes lentes, p50 ${p50}ms)`);
      }
      
      if (issues.length > 0) {
        // Check cooldown
        const cooldownKey = `alert-cooldown:${path}`;
        const lastAlert = await kv.get(cooldownKey);
        const lastAlertTime = lastAlert ? parseInt(lastAlert) : 0;
        
        if (now - lastAlertTime > ALERT_COOLDOWN_MS) {
          alerts.push({
            path,
            issues,
            total: s.total,
            errors: s.errors,
            p50,
            p95,
            slowCount,
            errorRate: (errorRate * 100).toFixed(1) + '%',
          });
          // Set cooldown
          await kv.put(cooldownKey, String(now), { expirationTtl: 3600 });
        }
      }
    }
    
    // Send email if there are alerts
    if (alerts.length > 0) {
      try {
        const resendApiKey = (ctx as any).env.RESEND_API_KEY;
        const emailFrom = (ctx as any).env.EMAIL_FROM;
        if (resendApiKey && emailFrom) {
          const resend = new Resend(resendApiKey);
          await resend.emails.send({
            from: emailFrom,
            to: 'boutiti.mehdi@gmail.com',
            subject: `🚨 Examanet Alert: ${alerts.length} endpoint(s) degraded`,
            html: formatAlertEmail(alerts),
          });
        }
      } catch (e) {
        console.error('[monitor-alerts] email send failed:', (e as any).message);
      }
    }
    
    // Clean up old metric keys (older than 30 min)
    await cleanupOldMetrics(kv, now - 30 * 60 * 1000);
    
    return NextResponse.json({
      window: `${new Date(windowStart).toISOString()} to ${new Date(now).toISOString()}`,
      endpointsMonitored: stats.size,
      alertsSent: alerts.length,
      alerts,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}

interface MetricEntry {
  path: string;
  durationMs: number;
  statusCode: number;
  ts: number;
}

/**
 * Extrait une entrée de métrique d'une valeur KV.
 *
 * 2026-12-01 : le bulk get (`get(tableau)`) renvoie des CHAÎNES — l'option `type` ne
 * s'applique pas aux lectures groupées — selon les versions du runtime. On accepte donc
 * aussi bien une chaîne JSON qu'un objet déjà typé, et on écarte ce qui n'est pas une
 * entrée exploitable.
 */
function parseMetricEntry(raw: any): MetricEntry | null {
  if (raw === null || raw === undefined) return null;
  let v = raw;

  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (v && typeof v === 'object' && typeof v.value === 'string') {
    try { v = JSON.parse(v.value); } catch { return null; }
  }
  if (!v || typeof v !== 'object' || typeof v.path !== 'string') return null;

  return v as MetricEntry;
}

/**
 * Clés de métriques de la fenêtre [start, end].
 * Ne liste QUE les seaux de 10 min concernés (2 au maximum pour une fenêtre de 5 min).
 * Format de clé : "metric:{bucket}:{timestamp}:{path_hash}:{uuid}".
 */
async function listKeysInWindow(kv: any, start: number, end: number): Promise<string[]> {
  const keys: string[] = [];
  const b0 = Math.floor(start / METRIC_BUCKET_MS);
  const b1 = Math.floor(end / METRIC_BUCKET_MS);

  for (let b = b0; b <= b1; b++) {
    const prefix = `metric:${metricBucket(b * METRIC_BUCKET_MS)}:`;
    let cursor: string | undefined;

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result: any = await kv.list({ prefix, cursor, limit: 1000 });
      for (const k of result.keys || []) {
        const match = k.name.match(/^metric:\d+:(\d+):/);
        if (match) {
          const ts = parseInt(match[1], 10);
          if (ts >= start && ts <= end) {
            keys.push(k.name);
          }
        }
      }
      cursor = result.list_complete ? undefined : result.cursor;
      if (!cursor) break;
    }
  }

  return keys;
}

/**
 * Nettoyage des anciennes clés de métriques.
 *
 * 2026-12-01 — SUPPRIMÉ. L'expiration TTL de 30 min est déjà posée sur CHAQUE clé
 * (`expirationTtl: 1800`) : le nettoyage manuel était redondant. Pire, il constituant un
 * SECOND scan paginé complet du namespace par run — soit la moitié des opérations `list`
 * payantes. Et comme il ne terminait jamais (40 suppressions sur 23 jours), il ne
 * supprimait rien. Les clés expirent d'elles-mêmes ; les tombstones qu'elles laissent
 * derrière ne sont plus parcourus, le scan étant désormais limité au seau courant.
 */
async function cleanupOldMetrics(_kv: any, _beforeTs: number): Promise<number> {
  return 0;
}

function formatAlertEmail(alerts: any[]): string {
  const rows = alerts.map(a => `
    <tr>
      <td style="padding: 8px; border: 1px solid #ddd;"><code>${a.path}</code></td>
      <td style="padding: 8px; border: 1px solid #ddd;">${a.total} requests</td>
      <td style="padding: 8px; border: 1px solid #ddd; color: ${parseFloat(a.errorRate) > 20 ? '#dc2626' : '#f59e0b'};">${a.errorRate} errors</td>
      <td style="padding: 8px; border: 1px solid #ddd; color: ${a.p95 > 2000 ? '#dc2626' : '#f59e0b'};">${a.p95}ms P95 (p50 ${a.p50 ?? '-'}ms)</td>
    </tr>
    <tr>
      <td colspan="4" style="padding: 8px; border: 1px solid #ddd; color: #666;">${a.issues.join(' • ')}</td>
    </tr>
  `).join('');
  
  return `
    <h2>🚨 Examanet Performance Alerts</h2>
    <p>Detected at ${new Date().toISOString()}</p>
    <table style="border-collapse: collapse; width: 100%;">
      <thead>
        <tr style="background: #f3f4f6;">
          <th style="padding: 8px; border: 1px solid #ddd; text-align: left;">Endpoint</th>
          <th style="padding: 8px; border: 1px solid #ddd; text-align: left;">Volume</th>
          <th style="padding: 8px; border: 1px solid #ddd; text-align: left;">Errors</th>
          <th style="padding: 8px; border: 1px solid #ddd; text-align: left;">Latency</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
    <p style="color: #666; margin-top: 20px;">
      Worker: examanet-prod • Cooldown: 30min per endpoint
    </p>
  `;
}
