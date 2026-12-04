#!/usr/bin/env node
/**
 * Test de regression — slug de profil professeur (2026-12-04).
 *
 *   npx tsx scripts/test-teacher-slug.ts
 *
 * Verifie la base du slug (FR > AR > email > 'prof'), la slugification
 * (accents, ponctuation) et la resolution d'unicite (suffixe numericId).
 */
import { teacherSlugBase, generateUniqueTeacherSlug, type TeacherSlugInput } from '../src/lib/teacher-slug';

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${ok ? '' : ` — obtenu: ${JSON.stringify(got)} / attendu: ${JSON.stringify(want)}`}`);
}

const t = (o: Partial<TeacherSlugInput>): TeacherSlugInput => ({ id: 'u1', ...o });

// --- base du slug -----------------------------------------------------------
check('prenom + nom', teacherSlugBase(t({ firstName: 'naziha', lastName: 'garraaoui' })), 'naziha-garraaoui');
check('noms en majuscules', teacherSlugBase(t({ firstName: 'INTISSAR', lastName: 'REZGUI' })), 'intissar-rezgui');
check('accents', teacherSlugBase(t({ firstName: 'Zoé', lastName: 'Mézi' })), 'zoe-mezi');
check('nom compose', teacherSlugBase(t({ firstName: 'ben khemis', lastName: 'abdel karim' })), 'ben-khemis-abdel-karim');
check('nom seul', teacherSlugBase(t({ lastName: 'Jebali' })), 'jebali');
check('prenom seul', teacherSlugBase(t({ firstName: 'Abdelbaset' })), 'abdelbaset');
check('AR quand FR vide', teacherSlugBase(t({ firstNameAr: 'تقوى', lastNameAr: 'الظيفي' })), 'تقوى-الظيفي');
check('FR prioritaire sur AR', teacherSlugBase(t({ firstName: 'Takwa', lastName: 'Dhifi', firstNameAr: 'تقوى', lastNameAr: 'الظيفي' })), 'takwa-dhifi');
check('email en dernier recours', teacherSlugBase(t({ email: 'Jean.Dupont@exemple.fr' })), 'jean-dupont');
check('rien -> prof', teacherSlugBase(t({})), 'prof');
check('nom = tirets parasites', teacherSlugBase(t({ firstName: '  ', lastName: '---' })), 'prof');

// --- unicite ---------------------------------------------------------------
const none = async () => false;
const allTaken = async () => true;
const taken = (set: string[]) => async (s: string) => set.includes(s);

(async () => {
  check('base libre', await generateUniqueTeacherSlug(t({ firstName: 'naziha', lastName: 'garraaoui', numericId: 2820 }), none), 'naziha-garraaoui');
  check('base prise -> suffixe numericId', await generateUniqueTeacherSlug(t({ firstName: 'naziha', lastName: 'garraaoui', numericId: 2820 }), taken(['naziha-garraaoui'])), 'naziha-garraaoui-2820');
  check('base + suffixe pris -> horodate', (await generateUniqueTeacherSlug(t({ firstName: 'a', lastName: 'b', numericId: 7 }), allTaken)).startsWith('a-b-'), true);
  check('sans numericId et base prise -> horodate', (await generateUniqueTeacherSlug(t({ firstName: 'a', lastName: 'b' }), taken(['a-b']))).startsWith('a-b-'), true);

  console.log(failures === 0 ? '\nTous les tests passent.' : `\n${failures} test(s) en echec.`);
  process.exit(failures === 0 ? 0 : 1);
})();
