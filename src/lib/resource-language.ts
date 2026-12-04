/**
 * 2026-12-04 — Langue d'une ressource.
 *
 * AVANT : le flux d'upload prof forçait `language = 'fr'` (valeur en dur dans
 * l'INSERT de /api/teacher/resources) et le formulaire n'avait AUCUN champ
 * langue. Consequence : un devoir en arabe (20 % du catalogue : 3 114 / 15 421)
 * était étiqueté « français » — absent du filtre « arabe », présent à tort dans
 * « français » — dans la recherche comme sur /fr/ressources.
 *
 * Les valeurs possibles sont celles déjà présentes en base (import historique) :
 * fr, ar, en, de, it, es.
 */

export const RESOURCE_LANGUAGES = ['fr', 'ar', 'en', 'de', 'it', 'es'] as const;
export type ResourceLanguage = (typeof RESOURCE_LANGUAGES)[number];

export const RESOURCE_LANGUAGE_LABELS: Record<ResourceLanguage, string> = {
  fr: 'Français',
  ar: 'العربية',
  en: 'English',
  de: 'Deutsch',
  it: 'Italiano',
  es: 'Español',
};

/** Plages Unicode des écritures arabes (standard, suppléments, formes de présentation). */
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

/**
 * Détecte la langue d'un texte : caractères arabes -> 'ar', sinon 'fr'.
 * Volontairement simple : sert de valeur par défaut quand le prof n'a rien choisi.
 */
export function detectResourceLanguage(text: string | null | undefined): ResourceLanguage {
  if (!text) return 'fr';
  return ARABIC_RE.test(text) ? 'ar' : 'fr';
}

/**
 * Valide une langue reçue (formulaire / API).
 * Si la valeur est absente ou invalide, on retombe sur la détection du texte
 * fourni (titre) — jamais sur un 'fr' aveugle.
 */
export function normalizeResourceLanguage(
  value: unknown,
  fallbackText?: string | null,
): ResourceLanguage {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if ((RESOURCE_LANGUAGES as readonly string[]).includes(v)) return v as ResourceLanguage;
  return detectResourceLanguage(fallbackText);
}
