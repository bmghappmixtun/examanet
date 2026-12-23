// @ts-nocheck
// 2026-12-23 — Téléchargement du corrigé généré par IA (ResourceCorrection).
//
// Le corrigé est un PDF SÉPARÉ du sujet, stocké dans R2 sous
// `corrections/{numericId}.pdf`. `/api/file/[...key]` le sert en `inline`
// (affichage dans le lecteur) ; cette route le sert en `attachment` pour que
// le bouton « Télécharger le corrigé » enregistre réellement un fichier.
//
// Choix explicites :
// - lecture directe dans R2 (comme /api/resources/[id]/download), pas de proxy ;
// - AUCUN compteur : télécharger un corrigé ne doit pas gonfler les
//   téléchargements du sujet ;
// - nom de fichier ASCII (Chromium ignore `filename*` non ASCII).

import { NextRequest, NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';

export const dynamic = 'force-dynamic';

function toAsciiName(value: string): string {
  return (value || '')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\u0153/g, 'oe')
    .replace(/\u0152/g, 'ae')
    .replace(/\u00c6/g, 'AE')
    .replace(/\u00d0/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/["<>:/\\|?*]/g, '_')
    .replace(/\s+/g, '-')
    .trim()
    .replace(/-+/g, '-')
    .substring(0, 140);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: rawId } = await params;
  const numericId = parseInt(rawId, 10);
  if (isNaN(numericId) || numericId <= 0) {
    return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  }

  try {
    const ctx = await getCloudflareContext({ async: true });
    const db = (ctx as any).env?.DB;
    const bucket = (ctx as any).env?.PDFS_BUCKET;
    if (!db || !bucket) {
      return NextResponse.json({ error: 'Stockage non configuré' }, { status: 500 });
    }

    const resource = await db
      .prepare('SELECT id, numericId, slug, title, status FROM Resource WHERE numericId = ? LIMIT 1')
      .bind(numericId)
      .first();
    if (!resource) {
      return NextResponse.json({ error: 'Non trouvé' }, { status: 404 });
    }
    if (resource.status !== 'PUBLISHED' && resource.status !== 'ARCHIVED') {
      return NextResponse.json({ error: 'Non disponible' }, { status: 403 });
    }

    // La table peut ne pas exister (migration non appliquée) : 404 propre.
    let correction: any = null;
    try {
      correction = await db
        .prepare(
          "SELECT r2Key, pageCount, fileSize, model FROM ResourceCorrection WHERE numericId = ? AND status = 'READY' LIMIT 1",
        )
        .bind(numericId)
        .first();
    } catch (e: any) {
      console.warn('[correction/download] ResourceCorrection indisponible:', e?.message);
    }
    if (!correction?.r2Key) {
      return NextResponse.json({ error: 'Corrigé introuvable' }, { status: 404 });
    }

    const obj = await bucket.get(correction.r2Key);
    if (!obj) {
      console.warn('[correction/download] objet R2 absent:', correction.r2Key);
      return NextResponse.json({ error: 'Corrigé introuvable dans le stockage' }, { status: 404 });
    }

    const base = toAsciiName(resource.title);
    const ascii = /[a-zA-Z]{3,}/.test(base)
      ? `corrige-${base}.pdf`
      : `corrige-${resource.numericId}.pdf`;

    return new NextResponse(obj.body, {
      status: 200,
      headers: {
        'Content-Type': obj.httpMetadata?.contentType || 'application/pdf',
        'Content-Disposition': `attachment; filename="${ascii}"`,
        'Content-Length': String(obj.size),
        'Cache-Control': 'public, max-age=3600, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Storage-Backend': 'r2',
      },
    });
  } catch (e: any) {
    console.error('[correction/download] échec:', e?.message);
    return NextResponse.json({ error: 'Download failed', message: e?.message }, { status: 500 });
  }
}
