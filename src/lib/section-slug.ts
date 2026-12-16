// @ts-nocheck
/**
 * Résolution des sections par slug — sensible à la classe.
 *
 * 2026-12-16 : les slugs de section ne sont PLUS uniques.
 *   `maths` existe en 3AS ET en 4AS, `lettres` en 2AS/3AS/4AS,
 *   `sport` en 2AS/3AS/4AS, `technique`/`eco-gestion` en 3AS et 4AS...
 * Un `SELECT id FROM Section WHERE slug = ?` renvoie donc plusieurs lignes et
 * le code en retenait la première : un professeur de 4AS rattachait son
 * document à la section `maths` de la 3ème année (et inversement).
 *
 * Règle de résolution, appliquée partout :
 *   1. correspondance EXACTE de la classe (prioritaire) ;
 *   2. sinon slug unique dans toute la base (compatibilité legacy) ;
 *   3. sinon cas ambigu → refus explicite plutôt qu'un rattachement arbitraire.
 */

export type SectionRow = { id: string; slug: string; classId: string | null };

/**
 * Retient LA section correspondant au slug pour la classe demandée.
 * @param rows   toutes les sections portant ce slug
 * @param classId classe cible (id de Class) — null si inconnue
 */
export function pickSectionForClass(
  rows: SectionRow[] | null | undefined,
  classId?: string | null,
): SectionRow | null {
  if (!rows || !rows.length) return null;
  if (classId) {
    const exact = rows.find((r) => r.classId === classId);
    if (exact) return exact;
  }
  // Slug unique dans toute la base : pas d'ambiguïté, on accepte.
  return rows.length === 1 ? rows[0] : null;
}

/**
 * Restreint des sections à un ensemble de classes (filtre de recherche).
 * Sans classe demandée, toutes les sections du slug sont conservées
 * (ex. « maths » = 3AS + 4AS quand aucun filtre de classe n'est actif).
 */
export function filterSectionsByClass(
  rows: SectionRow[] | null | undefined,
  classIds?: string[] | null,
): SectionRow[] {
  const list = rows || [];
  if (!classIds || !classIds.length) return list;
  const set = new Set(classIds);
  return list.filter((r) => !r.classId || set.has(r.classId));
}
