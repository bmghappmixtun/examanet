// @ts-nocheck
/**
 * Teacher library file proxy - INTERNAL USE ONLY.
 *
 * Serves teacher-library files from R2 (PDFS_BUCKET) through examanet.com.
 * This is used by the AI extraction bulk pipeline, which fetches the PDF
 * server-side and needs a same-origin URL it can hand to the model API.
 *
 * 2026-11-30: re-pointed from Vercel Blob to R2. The Blob store was the
 * last remaining dependency on the retired Vercel project; every file it
 * served is now in R2 under the same key.
 *
 * NOT intended for public user access. Protected by a shared secret in
 * the X-Internal-Token header (matching INTERNAL_BULK_TOKEN env var).
 *
 * If the token is missing, the route refuses to serve (returns 404).
 */

import { NextRequest, NextResponse } from 'next/server';

const INTERNAL_TOKEN = process.env.INTERNAL_BULK_TOKEN || 'devmanet-bulk-2026';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ key: string[] }> }
) {
  // Auth check
  const token = req.headers.get('x-internal-token');
  if (token !== INTERNAL_TOKEN) {
    return new NextResponse('Not found', { status: 404 });
  }

  const { key: keyParts } = await params;
  const key = keyParts.map(decodeURIComponent).join('/');

  // Validate the key looks like a teacher-library key
  if (!key.startsWith('teacher-library/')) {
    return new NextResponse('Invalid key', { status: 400 });
  }

  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const ctx = await getCloudflareContext({ async: true });
  const bucket = (ctx as any).env?.PDFS_BUCKET as R2Bucket | undefined;

  if (!bucket) {
    return new NextResponse('Storage not configured', { status: 500 });
  }

  try {
    const obj = await bucket.get(key);
    if (!obj) {
      return new NextResponse('Not found in R2', { status: 404 });
    }

    const contentType = obj.httpMetadata?.contentType || 'application/pdf';

    return new NextResponse(obj.body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e: any) {
    return new NextResponse(`Proxy error: ${e.message}`, { status: 502 });
  }
}
