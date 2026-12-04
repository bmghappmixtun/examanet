import { buildTeacherSlug } from './teacher-url';

/**
 * 2026-12-04 — Slug de profil professeur.
 *
 * Pourquoi ce module : la liste publique `/fr/professeurs` filtre
 * `slug IS NOT NULL AND slug != ''` (cf. /api/professeurs/data) et l'URL courte
 * `/professeurs/{numericId}` redirige vers `/professeurs/{numericId}/{slug}`.
 * Or AUCUN code ne generait de slug : `/api/auth/register` insere `slug = ''`
 * et rien ne le remplit ensuite. Consequence : un prof approuve apres la
 * migration Cloudflare restait INVISIBLE dans la liste, et son URL courte
 * partait en boucle de redirection (308 -> /professeurs/{id}/ -> 308 -> ...).
 * Les ~2 400 profs qui ont un slug le tiennent de l'import historique.
 *
 * Le slug est desormais genere au moment de l'approbation (le prof devient
 * public) — voir /api/admin/teacher/[id]/approve-verification.
 */

export interface TeacherSlugInput {
  id: string;
  numericId?: number | null;
  firstName?: string | null;
  lastName?: string | null;
  firstNameAr?: string | null;
  lastNameAr?: string | null;
  email?: string | null;
}

/**
 * Base du slug, dans l'ordre de preference :
 *   1. prenom-nom (FR) — convention des slugs existants (ex. 'moez-amayra')
 *   2. prenom-nom (AR) — quand le compte n'a que des noms arabes
 *   3. partie locale de l'email
 *   4. 'prof'
 */
export function teacherSlugBase(t: TeacherSlugInput): string {
  const fromNames = (a?: string | null, b?: string | null): string => {
    const first = (a || '').trim();
    const last = (b || '').trim();
    if (!first && !last) return '';
    return buildTeacherSlug(first || null, last || null);
  };

  return (
    fromNames(t.firstName, t.lastName) ||
    fromNames(t.firstNameAr, t.lastNameAr) ||
    buildTeacherSlug(null, null, t.email || undefined) ||
    'prof'
  );
}

/**
 * Slug unique en base.
 *
 * `slug` n'a pas de contrainte UNIQUE en D1 (aucun doublon constate au
 * 04/12/2026), mais deux profs ne doivent pas partager la meme URL de profil.
 * En cas de collision, on suffixe par le `numericId` (unique par construction).
 *
 * @param slugExists fonction de verification d'existence (injectee pour rester
 *                   testable sans base et reutilisable par le script de backfill)
 */
export async function generateUniqueTeacherSlug(
  t: TeacherSlugInput,
  slugExists: (slug: string) => Promise<boolean>,
): Promise<string> {
  const base = teacherSlugBase(t);
  if (!(await slugExists(base))) return base;

  if (t.numericId != null) {
    const withId = `${base}-${t.numericId}`;
    if (!(await slugExists(withId))) return withId;
  }

  // Dernier recours (ne devrait jamais arriver) : suffixe horodate.
  return `${base}-${Date.now().toString(36)}`;
}
