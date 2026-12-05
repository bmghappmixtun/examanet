# Inscription via le bouton Google — notifications email

**Date :** 2026-12-05 · **Branche :** `fix/oauth-google-signup-email-2026-12-05` · **Commits :** `b7e5bd38` (correctif), `94e8595a` (rapport), puis l'ajout de l'email élève

## 1. Demande

1. « Je dois recevoir un email de notification quand un élève s'inscrit par ce bouton,
   un seul email que le compte est activé en mentionnant qu'il a utilisé le bouton Google. »
2. « L'élève aussi doit recevoir une notification que son compte est activé. »

Traduction retenue :

| Destinataire | Email | Contenu |
|---|---|---|
| **Admin** | 1 | « Nouvel élève inscrit **via le bouton Google** : <nom> » + « **Compte activé : oui** — l'adresse email a été vérifiée par Google » |
| **Élève** | 1 | « **Compte activé** — Bienvenue sur Examanet ! » + « Inscription via le bouton « Connexion avec Google » » |

**Un seul email par destinataire**, et seulement à la **création** du compte
(un compte déjà connu qui se connecte avec Google ne déclenche rien).

## 2. Diagnostic (avant correctif)

Constat de terrain : un compte a bien ete cree via le bouton Google le 05/12
(`nousayra brahem`, `noussabags@gmail.com`, `role=STUDENT`, `status=ACTIVE`,
`oauthProvider=google`), **mais** :

| Verification | Resultat |
|---|---|
| Email Resend « Nouvel eleve inscrit » recu par l'admin | **0** |
| Notification in-app `new_student_signed_up` en base | **0** |
| Dernier email Resend envoye | 2026-12-04 06:32 (rien le 05/12) |

Cause : dans `authOptions.callbacks.signIn`, la notification etait lancee **en
fire-and-forget** :

```ts
notifyAdminsNewStudent(newId).catch(...)   // <- promesse non attendue
```

Dans un Worker Cloudflare, la promesse est tuee quand la reponse du callback
OAuth est retournee. L'INSERT du compte, lui, etait `await` -> le compte
existait, mais ni l'email ni la notification in-app n'etaient produits.

L'email admin existant (`renderNewStudentEmail`) ne mentionnait ni la methode
d'inscription, ni l'etat du compte. L'eleve, lui, ne recevait **aucun** email
(sur le parcours par formulaire, il en recoit trois : code, bienvenue, activation).

## 3. Correctif

| Fichier | Changement |
|---|---|
| `src/lib/oauth-signup.ts` *(nouveau)* | Logique d'inscription OAuth extraite du callback. D1 et `waitUntil` injectes. Les notifications sont **attendues** (garde-fou 8 s) **et** enregistrees dans `waitUntil` -> elles survivent a la reponse. |
| `src/lib/auth-config.ts` | Le callback `signIn` ne fait plus que fournir le binding D1 et le `waitUntil` du Worker. |
| `src/lib/email-templates.ts` | Bloc admin « methode d'inscription + etat du compte » (« Compte active : oui »). |
| `src/lib/email.ts` | `renderWelcomeConfirmedEmail` / `sendWelcomeConfirmedEmail` acceptent un contexte d'inscription -> bloc eleve « Inscription via le bouton « Connexion avec Google » ». |
| `src/lib/admin-notify.ts` | Objet de l'email admin : « Nouvel eleve inscrit **via le bouton Google** : <nom> ». |

### Garantie « un seul email »

La notification ne part que dans la branche **creation de compte**. Un compte
existant qui se connecte avec Google ne declenche rien (verifie par le test).

### Non-regression

- `renderNewStudentEmail` sans contexte d'inscription rend un email **identique**
  a l'existant (l'inscription par formulaire ne change pas).
- `renderWelcomeConfirmedEmail` sans contexte d'inscription rend l'email
  **d'activation** habituel du parcours par formulaire (« Compte active —
  Bienvenue sur Examanet ! ») — inchange.

## 4. Test

`output/docs/measure/test-oauth-signup-email.ts` — 19 assertions, rejoue le flux
complet hors Worker (D1 injectee + appel Resend intercepte).

```bash
npx tsx output/docs/measure/test-oauth-signup-email.ts
```

Couvre : creation du compte (`STUDENT`, `ACTIVE`, `oauthProvider=google`),
**2 emails** (1 admin + 1 eleve) partis **avant** le retour, destinataires, objets
et corps, notification in-app, `waitUntil`, anti-doublon sur compte existant,
non-regression des deux templates, mapping des fournisseurs.

**Mutation test :** en repassant le code en fire-and-forget, le test echoue
explicitement (les emails ne sont plus partis) — il detecte bien la regression.

## 5. Verification en production

- Push `main` -> CI (`Build & Deploy to Cloudflare Workers`) -> build + deploy
  + smoke test prod.
- Verification fonctionnelle : une inscription via le bouton Google avec un
  **compte Google nouveau** doit produire **un** email a l'admin et **un** email
  a l'eleve.

## 6. Point resolu

La question « l'email part-il a l'admin ou a l'eleve ? » est tranchee : **les
deux**. L'admin recoit la notification d'inscription, l'eleve recoit la
confirmation que son compte est actif.
