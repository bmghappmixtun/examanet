// @ts-nocheck
import { notFound } from 'next/navigation';
import { Link } from '@/i18n/navigation';
import { headers } from 'next/headers';
// Replaced prisma-compat with D1 direct (2026-09-02)
async function getD1() {
  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const ctx = await getCloudflareContext({ async: true });
  return (ctx as any).env?.DB;
}
import { getVisitorIp, isBotOrPlaceholder } from '@/lib/visitor';
import PDFViewer from '@/components/resources/PDFViewer';
import { ChevronLeft, Download } from 'lucide-react';

export const dynamic = 'force-dynamic';

// 2026-09-12: /viewer is an iframe PDF viewer — it duplicates the main
// resource page. Mark it noindex to avoid duplicate-content issues in
// Google Search Console (was inheriting index:true from [locale]/layout.tsx).
export const metadata = {
  robots: { index: false, follow: true },
};

export default async function ResourceViewerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; slug: string }>;
  // 2026-09-18: ?fullscreen=1 — makes the PDF viewer auto-enter browser
  // fullscreen mode (used by the "Voir plein écran" button on the
  // resource page so the user lands directly in reading mode).
  // 2026-12-23: ?doc=correction — affiche le corrigé généré par IA à la place du sujet.
  searchParams: Promise<{ fullscreen?: string; doc?: string }>;
}) {
  const { id: rawId, slug: rawSlug } = await params;
  const sp = await searchParams;
  const autoFullscreen = sp.fullscreen === '1';
  const numericId = parseInt(rawId, 10);
  if (isNaN(numericId)) notFound();
  // Same URL-decode fix as the page (Next.js doesn't auto-decode non-ASCII slugs)
  let slug: string;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    slug = rawSlug;
  }
  const db = await getD1();
  if (!db) notFound();
  // 2026-12-30: D1 peut saturer (D1_ERROR: D1 DB is overloaded) -> la lecture
  // du Resource ne doit pas faire tomber la page en 500. On degrade en
  // « ressource introuvable » (404), comme une resource absente.
  let r: any = null;
  try {
    r = await db.prepare(
      "SELECT id, numericId, title, fileUrl, fileKey, r2Key, status FROM Resource WHERE numericId = ? LIMIT 1"
    ).bind(numericId).first();
  } catch (e: any) {
    console.error('[viewer] resource query failed:', e?.message?.substring(0, 150));
  }
  const resource = r ? { ...r, hasFile: !!(r.fileKey || r.r2Key) } : null;
  if (!resource || resource.status !== 'PUBLISHED') notFound();

  // 2026-12-23: corrigé généré par IA (gpt-6-luna), s'il existe pour ce devoir.
  // La table peut ne pas encore exister (migration non appliquée) : on dégrade
  // silencieusement vers « pas de corrigé » plutôt que de casser le viewer.
  let correction: any = null;
  try {
    const c: any = await db.prepare(
      "SELECT r2Key, model, createdAt FROM ResourceCorrection WHERE numericId = ? AND status = 'READY' LIMIT 1"
    ).bind(numericId).first();
    if (c?.r2Key) correction = c;
  } catch (e: any) {
    console.warn('[viewer] ResourceCorrection indisponible:', e?.message);
  }
  const showCorrection = !!correction && sp.doc === 'correction';
  const docUrl = showCorrection
    ? `/api/file/${correction.r2Key}`
    : `/api/resources/${resource.numericId}/download`;
  // 2026-12-23 : le bouton de téléchargement doit servir une PIÈCE JOINTE.
  // /api/file/... est en `inline` (affichage) → route dédiée pour le corrigé.
  const downloadUrl = showCorrection
    ? `/api/resources/${resource.numericId}/correction/download`
    : docUrl;
  const docName = showCorrection
    ? `${resource.title} — corrigé.pdf`
    : `${resource.title}.pdf`;

  // Increment view (use real IP, skip bots)
  const ip = getVisitorIp();
  const ua = headers().get('user-agent');
  if (!isBotOrPlaceholder(ip, ua)) {
    // Try to insert view (may fail silently if duplicate)
    try {
      await db.prepare(
        "INSERT INTO View (id, resourceId, userId, ipAddress, userAgent, createdAt) VALUES (lower(hex(randomblob(12))), ?, NULL, ?, ?, ?)"
      ).bind(resource.id, ip || null, ua || null, Date.now()).run();
    } catch {}
    try {
      await db.prepare(
        "UPDATE Resource SET viewsCount = viewsCount + 1 WHERE id = ?"
      ).bind(resource.id).run();
    } catch {}
  }

  async function downloadAction() {
    'use server';
    const ip = getVisitorIp();
    const ua = headers().get('user-agent');
    if (isBotOrPlaceholder(ip, ua)) return;
    const db2 = await getD1();
    if (!db2) return;
    try {
      await db2.prepare(
        "INSERT INTO Download (id, resourceId, userId, ipAddress, userAgent, original, createdAt) VALUES (lower(hex(randomblob(12))), ?, NULL, ?, ?, 1, ?)"
      ).bind(resource!.id, ip || null, ua || null, Date.now()).run();
    } catch {}
    try {
      await db2.prepare(
        "UPDATE Resource SET downloadsCount = downloadsCount + 1 WHERE id = ?"
      ).bind(resource!.id).run();
    } catch {}
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <div className="pt-16 lg:pt-20 px-4 py-3 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href={`/ressources/${numericId}/${slug}`}
              className="p-2 hover:bg-slate-100 rounded-lg"
            >
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <div className="min-w-0">
              <h1 className="font-bold truncate">{resource.title}</h1>
              <p className="text-xs text-slate-500">
                {showCorrection ? 'Mode lecture — corrigé généré par IA' : 'Mode lecture'}
              </p>
            </div>
          </div>
          {correction && (
            <div className="flex items-center rounded-lg border border-slate-200 p-0.5 text-sm">
              <a
                href={`/ressources/${numericId}/${encodeURIComponent(slug)}/viewer`}
                className={`px-3 py-1.5 rounded-md transition ${
                  showCorrection ? 'text-slate-600 hover:bg-slate-100' : 'bg-slate-900 text-white'
                }`}
              >
                Sujet
              </a>
              <a
                href={`/ressources/${numericId}/${encodeURIComponent(slug)}/viewer?doc=correction`}
                className={`px-3 py-1.5 rounded-md transition ${
                  showCorrection ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Corrigé
              </a>
            </div>
          )}
          <a href={downloadUrl} className="btn-primary text-sm">
            <Download className="w-4 h-4" /> {showCorrection ? 'Télécharger le corrigé' : 'Télécharger'}
          </a>
        </div>
      </div>
      {showCorrection && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 text-xs px-4 py-2">
          Corrigé généré par IA à partir du sujet — à relire par un enseignant avant diffusion.
        </div>
      )}
      <div className="flex-1 p-4">
        <div className="max-w-7xl mx-auto">
          <PDFViewer
            url={docUrl}
            fileName={docName}
            autoFullscreen={autoFullscreen}
          />
          <div className="mt-3 text-center text-xs text-slate-500">
            💡 Astuces : ← → pour naviguer, +/- pour zoomer, Échap pour quitter le plein écran
          </div>
        </div>
      </div>
    </div>
  );
}
