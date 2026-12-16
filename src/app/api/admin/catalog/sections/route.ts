// @ts-nocheck
export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { d1All, d1First, d1Run, genId } from '@/lib/db-d1';

export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });
  }
  // 2026-12-16 : une section appartient a une classe ; le compteur suit
  // la classe (la meme qu'un visiteur verra sur /classes/[classe]/[section]).
  const sections = await d1All(
    `SELECT s.id, s.numericId, s.slug, s.nameFr, s.nameAr, s."order", s.classId,
            c.slug AS classSlug, c.nameFr AS classNameFr,
            (SELECT COUNT(*) FROM Resource r
              WHERE r.sectionId = s.id AND r.classId = s.classId
                AND r.status = 'PUBLISHED' AND r.isHidden = 0) AS resourceCount
     FROM Section s LEFT JOIN "Class" c ON s.classId = c.id
     ORDER BY c."order" ASC, s."order" ASC, s.nameFr ASC`,
  );
  return NextResponse.json({ sections });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });
  }
  try {
    const body = await req.json();
    const { slug, nameFr, nameAr, order, classId, classSlug } = body;
    if (!slug || !nameFr || !nameAr) {
      return NextResponse.json({ error: 'slug, nameFr, nameAr requis' }, { status: 400 });
    }
    const slugClean = slug.toLowerCase().trim();
    // 2026-12-16 : une section appartient a une classe, et le slug n'est
    // unique QUE dans cette classe (`maths` existe en 3AS et en 4AS).
    let targetClassId: string | null = classId ? String(classId) : null;
    if (!targetClassId && classSlug) {
      const cls = await d1First('SELECT id FROM "Class" WHERE slug = ?', String(classSlug));
      targetClassId = cls?.id || null;
    }
    const existing = targetClassId
      ? await d1First('SELECT id FROM Section WHERE slug = ? AND classId = ?', slugClean, targetClassId)
      : await d1First('SELECT id FROM Section WHERE slug = ?', slugClean);
    if (existing) {
      return NextResponse.json(
        { error: 'Ce slug existe déjà pour cette classe' },
        { status: 400 },
      );
    }
    const id = genId();
    const now = Date.now();
    const r = await d1Run(
      `INSERT INTO Section (id, slug, nameFr, nameAr, "order", classId, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, slugClean, nameFr.trim(), nameAr.trim(),
      typeof order === 'number' ? order : 0, targetClassId, now, now,
    );
    if (!r.success) return NextResponse.json({ error: r.error }, { status: 500 });
    return NextResponse.json({ success: true, id });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
