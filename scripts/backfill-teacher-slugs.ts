#!/usr/bin/env node
/**
 * Backfill des slugs de profil des professeurs verifies (2026-12-04).
 *
 * Contexte : `/api/auth/register` insere `slug = ''` et aucun code ne le
 * remplissait. Resultat : les profs approuves apres la migration Cloudflare
 * restent invisibles dans `/fr/professeurs` (la liste filtre `slug != ''`) et
 * leur URL courte `/professeurs/{numericId}` part en boucle de redirection.
 * Le slug est desormais genere a l'approbation ; ce script rattrape les comptes
 * deja approuves.
 *
 * Il reutilise EXACTEMENT la meme logique que la route d'approbation
 * (`src/lib/teacher-slug.ts`) : pas de duplication, pas de derive.
 *
 * Usage :
 *   npx tsx scripts/backfill-teacher-slugs.ts            # dry-run (aucune ecriture)
 *   npx tsx scripts/backfill-teacher-slugs.ts --apply    # ecriture en base
 *
 * Variables d'environnement :
 *   CLOUDFLARE_API_TOKEN (ou CF_API_TOKEN)  token API Cloudflare (ecriture D1)
 *   CF_ACCOUNT_ID                           account id (defaut : celui du projet)
 *   D1_DATABASE_ID                          database id (defaut : wrangler.prod.jsonc)
 */

import fs from 'node:fs';
import path from 'node:path';
import { generateUniqueTeacherSlug, type TeacherSlugInput } from '../src/lib/teacher-slug';

const API = 'https://api.cloudflare.com/client/v4';
const ROOT = path.resolve(import.meta.dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'wrangler.prod.jsonc');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (!m) return [a, 'true'];
    return [m[1].replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), m[2] ?? 'true'];
  }),
);
const APPLY = args.apply === 'true';

const TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN || '';
if (!TOKEN) {
  console.error('CLOUDFLARE_API_TOKEN (ou CF_API_TOKEN) requis.');
  process.exit(1);
}

function readConfigValue(file: string, key: string): string | undefined {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`));
    return m?.[1];
  } catch {
    return undefined;
  }
}

const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '59cffdeaadf3809cc3d2039c43f836e0';
const DATABASE_ID = process.env.D1_DATABASE_ID || readConfigValue(CONFIG_FILE, 'database_id');
if (!DATABASE_ID) {
  console.error(`database_id introuvable (${CONFIG_FILE} / D1_DATABASE_ID)`);
  process.exit(1);
}

/** Requete D1 via l'API REST Cloudflare (meme pattern que register-deployment.mjs). */
async function d1Query(sql: string, params: unknown[] = []): Promise<any[]> {
  const res = await fetch(`${API}/accounts/${ACCOUNT_ID}/d1/database/${DATABASE_ID}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!data.success) {
    throw new Error(`D1 query failed: ${JSON.stringify(data.errors || data)}`);
  }
  return data.result?.[0]?.results ?? [];
}

async function main() {
  // Perimetre : les profs VERIFIES sans slug (ceux qui sont/seront publics).
  // Les comptes en attente de verification recevront leur slug a l'approbation.
  const teachers = await d1Query(
    `SELECT id, numericId, firstName, lastName, firstNameAr, lastNameAr, email, status, verifiedAt
     FROM User
     WHERE role = 'TEACHER'
       AND isVerifiedTeacher = 1
       AND (slug IS NULL OR slug = '')
     ORDER BY verifiedAt DESC`,
  );

  console.log(`${APPLY ? 'APPLICATION' : 'DRY-RUN'} — ${teachers.length} prof(s) verifie(s) sans slug\n`);
  if (teachers.length === 0) return;

  let written = 0;
  for (const t of teachers as TeacherSlugInput[]) {
    const slug = await generateUniqueTeacherSlug(t, async (candidate) => {
      const rows = await d1Query('SELECT id FROM User WHERE slug = ? AND id != ? LIMIT 1', [
        candidate,
        t.id,
      ]);
      return rows.length > 0;
    });

    const name = [t.firstName, t.lastName].filter(Boolean).join(' ') || '(sans nom)';
    console.log(
      `  #${t.numericId ?? '?'}  ${name.padEnd(28)} status=${String((t as any).status).padEnd(9)} -> ${slug}`,
    );

    if (APPLY) {
      const r = await d1Query('UPDATE User SET slug = ?, updatedAt = ? WHERE id = ?', [
        slug,
        Date.now(),
        t.id,
      ]);
      if ((r as any)?.success === false) throw new Error(`update failed for ${t.id}`);
      written++;
    }
  }

  console.log(
    APPLY
      ? `\n${written} slug(s) ecrit(s). Verifier : /fr/professeurs?q=<nom>`
      : '\nAucune ecriture (dry-run). Relancer avec --apply pour ecrire.',
  );
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});
