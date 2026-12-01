# Décommissionnement Vercel + Neon — Examanet (2026-11-30)

> ## ⛔ CLÔTURÉ SANS ACTION — 2026-12-01
>
> **Le propriétaire a supprimé lui-même les comptes Vercel et Neon** : les deux
> ressources n'existent plus, donc **il n'y a rien à purger** et **aucun credential
> n'est nécessaire**. Les runbooks et scripts de ce dossier (`scripts/decommission/
> purge-vercel-project.sh`, `purge-neon-project.sh`) sont **conservés pour la trace**
> mais sont désormais **inutilisables et sans objet**.
>
> Conséquences traitées le 01/12 :
> - la tâche planifiée **`neon-monthly-cost-monitor`** (mensuelle, `monitor_neon.py`) a
>   été **supprimée** — elle aurait échoué chaque 1er du mois sur une API key morte ;
> - les blocages « token Vercel révoqué / clé Neon sans droit sur l'org » ** Tombent** :
>   plus aucune action de ma part n'est attendue sur ce sujet.
>
> Ce qui reste réellement à traiter sur le dépôt public (historique Git, secrets
> exposés) est **indépendant** de Vercel/Neon et reste ouvert — voir §7.

> Contexte : la plateforme a migré de **Vercel + Neon** vers **Cloudflare Workers + D1 + R2**
> (migration terminée le 24/08/2026). Vercel et le projet Neon legacy sont **annulés**,
> mais les deux ressources existent toujours **en ligne** et sont **facturées**
> (compute Neon 24/7 ≈ 130 $/mois, store Blob Vercel ≈ 2 $/mois) — et le projet Neon
> contient de la **PII** (élèves, enseignants).
>
> Objectif : supprimer Vercel + Neon, et retirer toute trace de Vercel/Neon du dépôt.

---

## 1. État final

| Action | Résultat |
|--------|----------|
| Nettoyage du dépôt (Vercel + Neon) | ✅ **fait** — branche `chore/remove-vercel-neon-2026-11-30` |
| URLs Blob Vercel purgées (manifest + CSP) | ✅ **fait** — 258 URLs, 0 restante |
| Sécurité : secrets versionnés + scanner en CI | ✅ **fait** — branche `chore/security-secret-exposure-2026-11-30` |
| Suppression du **projet Vercel** | ⛔ **bloqué** — token API révoqué (403 `invalidToken`) |
| Suppression du **projet Neon** | ⛔ **bloqué** — clé API sans droit sur l'org Vercel |

### Pourquoi c'est bloqué (et ce n'est pas un problème de code)

**Vercel** — le token présent dans l'environnement (`VERCEL_TOKEN`, préfixe `vcp_`) renvoie :

```
GET https://api.vercel.com/v2/user → HTTP 403
{"error":{"code":"forbidden","message":"Not authorized","invalidToken":true}}
```

Le token lui-même est révoqué. Aucun autre token n'existe dans le dépôt, dans
`.env.local` ni dans l'historique git (les 2 occurrences historiques sont des
dummies `xxx` / `yyy`). → **il faut créer un nouveau token Vercel.**

**Neon** — la clé `NEON_API_KEY` de `.env.local` répond bien (HTTP 200 sur
`/api/v2/users/me`) mais elle n'a **plus aucun droit** sur l'org qui porte le projet :

```
GET /api/v2/projects?org_id=org-calm-snow-35151529
→ 404 {"message":"not an organization member; user_id:\"f96ddca5-…\", org_id:\"org-calm-snow-35151529\""}

GET /api/v2/users/me/organizations → 200 {"organizations":[]}
GET /api/v2/projects/little-silence-94324724 → 404 "project not found"
```

Le projet a été créé dans l'org **Vercel** (`org-calm-snow-35151529`) : seul le
compte qui le possède peut le supprimer. → **il faut une clé créée depuis ce compte.**

---

## 2. Preuve que la suppression ne casse rien

Le risque principal de supprimer Vercel : le store **Vercel Blob** (`kmy1h6us8l7bg7bg`)
héberge encore des PDF. Vérification faite avant toute suppression :

| Contrôle | Résultat |
|----------|----------|
| 266 clés du manifest `concours-9eme` servies par la prod (`/api/concours-file/…` → R2) | **257 OK / 9 KO** |
| Les 9 KO, relancés sur Vercel Blob | **404 également** → fichiers introuvables **partout** (donnée morte, pas une migration manquante) |
| 573 PDF `teacher-library/` présents sur Vercel Blob (audit du 13/11) | **552 déjà dans R2** (servis en 200 par la prod), **21 absents de R2** |
| Les 21 absents de R2 | **présents dans R2** sous leur clé nue → inaccessibles uniquement parce que la route `/api/file/[...key]` exige un préfixe autorisé (`teacher-library/`, `resources/`, …). **Bug préexistant, indépendant de Vercel.** |
| Ressources D1 pointant vers une URL `blob.vercel-storage.com` | **0** (les 15 422 `fileUrl` ont été migrés vers `/api/file/<clé>`) |
| Table `vercelLog` en D1 | **inexistante** (renommée `CloudflareLog` en migration 0011) |

**Conclusion : plus aucun contenu n'existe uniquement sur Vercel.** Le store Blob
peut être supprimé sans perte.

> ⚠️ Détail à connaître : la route `/api/blob-teacher/[...key]` (utilisée par le
> pipeline d'extraction IA) lisait **directement chez Vercel Blob**. Elle a été
> re-pointée sur **R2** (même binding `PDFS_BUCKET`, même contrat d'API, même
> protection `X-Internal-Token`). Sans ce changement, l'extraction IA serait
> cassée par la suppression.

---

## 3. Ce qu'il reste à faire (5 minutes de votre côté)

### 3.1 Supprimer le projet Vercel

1. https://vercel.com → **Account Settings → Tokens → Create**
   - Scope : la team `team_x2z4rSkMuGML1sYXcVIjE611`
   - Expiration : la plus longue possible (on ne fait ça qu'une fois)
2. Dans le terminal :
   ```bash
   export VERCEL_TOKEN=<le nouveau token>
   cd /workspace/edutunisie
   bash scripts/decommission/purge-vercel-project.sh            # dry-run
   bash scripts/decommission/purge-vercel-project.sh --apply    # suppression
   ```
3. Si vous préférez l'UI : **Vercel → Projects → edutunisie → Settings → Delete**,
   puis **Storage → (store Blob) → Delete**.

### 3.2 Supprimer le projet Neon

1. https://console.neon.tech → connectez-vous avec le **compte qui possède le projet**
   (celui qui voit l'org Vercel) → **Settings → API Keys → Create API key**
2. Dans le terminal :
   ```bash
   export NEON_API_KEY=<la nouvelle clé>
   cd /workspace/edutunisie
   bash scripts/decommission/purge-neon-project.sh            # dry-run
   bash scripts/decommission/purge-neon-project.sh --apply    # suppression
   ```
3. Ou à l'UI : console Neon → projet `little-silence-94324724` → **Settings → Delete project**.

> Si vous n'avez plus accès au compte propriétaire : c'est **Vercel** qui détient
> l'org Neon → il faut passer par le support Vercel, ou révoquer l'intégration
> Neon depuis le tableau de bord Vercel.

### 3.3 Vérification

```bash
bash scripts/decommission/purge-neon-project.sh      # les endpoints doivent être morts
bash scripts/decommission/purge-vercel-project.sh    # le Blob doit être injoignable
curl -sS https://examanet.com/api/health             # le site doit répondre 200
```

---

## 4. Nettoyage du dépôt (déjà fait)

### 4.1 Fichiers supprimés (41)

| Catégorie | Fichiers |
|-----------|----------|
| Config & docs Vercel | `vercel.json`, `DEPLOY_VERCEL.md`, `DNS-SWAP-GUIDE.md`, `MIGRATION-PLAN.md`, `CF-ISOLATED.md`, `docs/VERCEL-*.md`, `docs/NEON-*.md`, `docs/operations/{env-vars,blob-r2-backup}.md`, `docs/migration/vercel-to-cloudflare-*.md`, `docs/poc-opennext-*.md`, `docs/PHASE-8-*.md`, `docs/POST-PHASE9-*.md`, `docs/architecture.{html,svg}` |
| Scripts Vercel | `scripts/vercel-ignore.sh`, `scripts/check-referentiel-deploy.sh`, `scripts/backup/blob-{inventory,restore-r2}.mjs`, `scripts/backup/blob-inventory-from-db.mjs`, `scripts/backup/blob-sync-r2.mjs`, `scripts/concours-9eme/upload-vercel-blob.mjs`, `scripts/concours-9eme/upload-9raya-tn.mjs`, `scripts/jotform/{migrate-gharbi-ridha,test-one}.ts`, `scripts/upload_marouan_pdfs.mjs`, `scripts/restore-orphan-pdfs-from-vercel.mjs`, `scripts/import_mr_marouan_3sct.mjs`, `scripts/one-off/dedup-resources.ts`, `scripts/_one-off/{populate-r2key,r2-resync}.mjs`, `scripts/audit-orphan-vercel-alive.py` |
| Scripts Neon | `scripts/db-sync.sh`, `scripts/db-health-check.sh`, `scripts/d1-migration/export-neon.ts`, `scripts/d1-migration/resync-critical.mjs`, `scripts/phase9/backfill-student-notifs.mjs`, `scripts/import_zouari.py` |
| Scratch | `pdf-test/` (340 fichiers, 18 Mo) — **seul `pdf-test/extract_one.py` est conservé** (appelé par `src/app/api/ai/extract/route.ts`) |

### 4.2 Code modifié

| Fichier | Changement |
|---------|-----------|
| `src/app/api/blob-teacher/[...key]/route.ts` | Vercel Blob → **R2** (binding `PDFS_BUCKET`) |
| `src/data/concours-9eme-manifest.ts` + `public/data/…json` | 258 URLs `blob.vercel-storage.com` → `/api/concours-file/<clé>` (TS régénéré par `scripts/embed-concours-manifest.ts`) |
| `src/lib/errors/with-error-handler.ts` | headers `x-vercel-*` → `cf-ray` / `cf-connecting-ip` |
| `src/lib/security.ts` | `getClientIp()` : `cf-connecting-ip` d'abord, plus de `x-vercel-forwarded-for` |
| `src/app/api/admin/logs/clear/route.ts` | suppression de l'alias `source=vercel` |
| `src/app/api/admin/logs/[id]/resolve/route.ts` | variable `vercel` → `cfLog` |
| `src/app/admin/erreurs/page.tsx` | source `vercel` → `cloudflare` (**corrige un bug** : l'API renvoyait `wouldDelete.cloudflare` alors que le UI lisait `preview.vercel` → « undefined entrée(s) ») |
| `src/app/api/agent/session-start/route.ts` | heuristique `vercel` retirée |
| `src/app/api/log-drain/route.ts` | **supprimé** (Vercel Log Drain, déprécié depuis le 05/09, « scheduled removal : Phase 9 ») |
| `next.config.js` | CSP : retrait de `*.public.blob.vercel-storage.com` (frame-src / connect-src) et du `remotePatterns` |
| `package.json` / `package-lock.json` | dépendance **`@neondatabase/serverless` retirée** (inutilisée) |
| `prisma/schema.prisma` | modèle `VercelLog` retiré (table D1 renommée `CloudflareLog` en migration 0011) |
| `scripts/setup-cf-secrets.sh` | `NEON_API_KEY` / `VERCEL_DEPLOY_HOOK` retirés de la liste des secrets à poser |
| `scripts/backup/{env-vars-doc,gen-architecture-doc}.mjs` | texte aligné sur Cloudflare |
| `pdf-test/*.py` (10 fichiers) | URLs Blob → proxy R2 `https://examanet.com/api/file/` |
| `README.md`, `DEPLOYMENT.md`, `SETUP_RAPIDE.md`, `ARCHITECTURE.md`, `.env.example`, `docs/operations/disaster-recovery.md` | réécrits pour la stack Cloudflare |

### 4.3 Ce qui reste (et pourquoi)

| Restant | Pourquoi |
|---------|----------|
| `migrations/0008_vercellog_cf_columns.sql`, `0011_rename_vercellog_to_cloudflarelog.sql` | migrations **appliquées** : les modifier casserait l'historique du schéma |
| `drizzle-migrations/0000_*.sql` + snapshot | idem (nom de la table d'origine) |
| `bun.lock`, `package-lock.json` | lockfiles générés |
| `.gitignore` (`.vercel`), `.dockerignore` | garde-fous : empêchent de re-committer ces chemins |
| `scripts/surgery-cf.sh` (`@vercel/og`) | **interne à Next.js** (`node_modules/next/dist/compiled/@vercel/og`) — ce n'est pas une dépendance Vercel |
| 3 commentaires historiques (`blob-teacher`, `cf-observability-sync`) | documentent **pourquoi** le code a changé (utile pour éviter une régression) |
| `src/lib/subjects.config.ts` (« neon green pastel ») |palette de couleurs, pas le fournisseur |

---

## 5. Correctifs de sécurité livrés dans la foulée

| Problème | Correctif |
|----------|-----------|
| `.dev.vars` **versionné et poussé** sur un repo **public** | `.gitignore` + `git rm --cached` |
| `.env`, `secrets-test/.env`, `.d1-id` versionnés | retirés du tracking |
| `scripts/purge-history.sh` contenait **4 mots de passe Neon en clair** (le script de purge exposait les secrets qu'il devait effacer) | réécrit : la liste est extraite de l'historique **au runtime** ; remote paramétrable (GitHub, plus GitLab) |
| `scripts/phase9/backfill-student-notifs.mjs` : URL Neon complète avec mot de passe | supprimé |
| Scanner de secrets inexistant en CI (hook local contournable par `--no-verify`) | `scripts/security/scan-secrets.sh` + `.github/workflows/security.yml` (job `--tree` **bloquant**, job `--history` en rapport) |
| Motif Neon `npg_[A-Za-z0-9_-]{20,}` : les vrais mots de passe n'en ont que **12** ⇒ 0 détection | corrigé en `{12,}` |
| Motif Cloudflare `[A-Za-z0-9_-]{40}` : 97 faux positifs | remplacé par une détection **ancrée sur le nom de variable** (`CLOUDFLARE_API_TOKEN=…`) ⇒ 0 FP |
| Regex combinée **invalide** (`grep: Invalid range end`) : le scanner « détectait 0 secret » en reality | la regex est **validée au démarrage** (le scanner sort en erreur au lieu de passer silencieusement) |

État mesuré après correctif :

```
--tree    → ✓ aucun secret détecté      (arbre versionné)
--staged  → ✓ aucun secret détecté      (hook pre-commit)
--history → ✗ 135 secrets distincts      (dont les 7 mots de passe Neon)
```

> Les 135 correspondent à l'exposition **historique**. Les deux actions qui
> restent : **purger l'historique** (`scripts/purge-history.sh`, réécrit et
> prêt) et/ou **rotation** des credentials concernés. La purge est
> **irréversible** (force-push sur ~700 commits) → décision à prendre.
>
> Rappel de l'audit : les mots de passe Neon historiques **ne sont plus
> exploitables** (l'endpoint accepte le TCP+TLS puis ferme avant tout défi
> d'authentification), et aucun autre credential historique n'a été trouvé actif.

---

## 6. Suite

1. ✅ Repo nettoyé, scanner en place — **à merger** (branches prêtes).
2. ⏳ Fournir `VERCEL_TOKEN` + `NEON_API_KEY` valides → lancer les 2 scripts de
   décommissionnement (dry-run d'abord).
3. ⛔ **Décision à prendre** sur le sort du dépôt public :
   - **purge de l'historique** (irréversible, force-push) ;
   - **passage en privé** (le repo n'a besoin d'être public que si on veut le
     trafic des crawlers / la portée SEO — à arbitrer) ;
   - ou statu quo + rotation des credentials exposés.
