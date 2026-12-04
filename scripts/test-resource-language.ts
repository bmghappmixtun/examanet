#!/usr/bin/env node
/**
 * Test de regression — langue d'une ressource (2026-12-04).
 *
 *   npx tsx scripts/test-resource-language.ts
 *
 * Verifie la detection (arabe -> 'ar', sinon 'fr') et la validation de la
 * valeur recue (formulaire / API), y compris les valeurs invalides qui doivent
 * retomber sur la detection du titre — jamais sur un 'fr' aveugle.
 */
import {
  RESOURCE_LANGUAGES,
  RESOURCE_LANGUAGE_LABELS,
  detectResourceLanguage,
  normalizeResourceLanguage,
} from '../src/lib/resource-language';

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(
    `${ok ? 'OK  ' : 'FAIL'} ${label}${ok ? '' : ` — obtenu: ${JSON.stringify(got)} / attendu: ${JSON.stringify(want)}`}`,
  );
}

// --- detection --------------------------------------------------------------
check('titre francais', detectResourceLanguage('Devoir de controle n1 - Maths - 4eme'), 'fr');
check('titre arabe', detectResourceLanguage('فرض مراقبة عدد 1 - الجغرافيا'), 'ar');
check('titre mixte (un mot arabe)', detectResourceLanguage('Devoir - الرياضيات'), 'ar');
check('chaine vide', detectResourceLanguage(''), 'fr');
check('null', detectResourceLanguage(null), 'fr');
check('undefined', detectResourceLanguage(undefined), 'fr');
check('chiffres seulement', detectResourceLanguage('2024-2025'), 'fr');

// --- validation -------------------------------------------------------------
check('valeur valide fr', normalizeResourceLanguage('fr', 'Devoir'), 'fr');
check('valeur valide ar', normalizeResourceLanguage('ar', 'Devoir'), 'ar');
check('valeur en majuscules', normalizeResourceLanguage('AR', 'Devoir'), 'ar');
check('valeur avec espaces', normalizeResourceLanguage('  de  ', 'Devoir'), 'de');
check('valeur invalide -> detection du titre arabe', normalizeResourceLanguage('xx', 'فرض مراقبة'), 'ar');
check('valeur invalide -> detection du titre francais', normalizeResourceLanguage('xx', 'Devoir'), 'fr');
check('valeur absente -> detection', normalizeResourceLanguage(null, 'فرض'), 'ar');
check('valeur non string -> detection', normalizeResourceLanguage(123, 'Devoir'), 'fr');
check('valeur vide -> detection', normalizeResourceLanguage('', 'فرض'), 'ar');
check('sans texte de repli', normalizeResourceLanguage('zz'), 'fr');

// --- coherence de la liste --------------------------------------------------
check('6 langues', RESOURCE_LANGUAGES.length, 6);
check('libelles complets', Object.keys(RESOURCE_LANGUAGE_LABELS).length, 6);
check('arabe bien dans la liste', RESOURCE_LANGUAGES.includes('ar'), true);

console.log(failures === 0 ? '\nTous les tests passent.' : `\n${failures} test(s) en echec.`);
process.exit(failures === 0 ? 0 : 1);
