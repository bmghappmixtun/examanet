# 🆘 Examanet — Disaster Recovery Plan

> Last updated: **November 30, 2026**
> Owner: Mehdi Boutiti (`boutiti.mehdi@gmail.com`)
> Severity levels: 🟢 low · 🟡 medium · 🔴 critical

Stack: **Cloudflare Workers** (OpenNext) + **D1** (base) + **R2** (PDF) + **KV** (cache).
This runbook replaced the previous (pre-Cloudflare) one on 2026-11-30.

---

## TL;DR — The backup layers

| Layer | What | Where | Coverage | Restore time |
|-------|------|-------|----------|--------------|
| **1. Code** | Source + builds | GitHub + Cloudflare Workers | All deploys | < 2 min (revert + CI) |
| **2. Database** | D1 Time Travel | Cloudflare (automatic) | Last **7-30 days**, any point | < 5 min |
| **3. JSON dumps** | Daily DB export | GitHub Actions + `backups/db/` branch | 90 days rolling | 5-15 min |
| **4. PDF files** | R2 bucket `examanet-pdf-prod` | Cloudflare (same account) | Object versioning (if enabled) | minutes |

**Code + DB together = 99% of what matters.** The PDFs live in R2 alongside the app.

---

## 🟢 Scenario 1 — A deploy broke the UI

**Symptom:** Home page is broken / 500 errors / weird layout.

**Cause:** Bad code that passed build but breaks at runtime.

**Fix:** Rollback du code (le CI redéploie)

```bash
# Option A: revert in Git (le workflow redéploie le Worker)
git revert HEAD
git push origin main

# Option B: rollback d'une version précise (API Cloudflare)
#   → https://dash.cloudflare.com → Workers & Pages → examanet-prod → Versions
#   → Rollback to this version
```

**Vérification :**
```bash
curl -sS https://examanet-prod.examanet-poc.workers.dev/api/health
```

**Time:** < 2 minutes

---

## 🟡 Scenario 2 — A migration broke the DB schema

**Symptom:** "no such column", "no such table", app crashes on every page.

**Cause:** A bad SQL migration applied to D1.

**Fix:** Time Travel D1

```bash
# 1. Créer un bookmark juste AVANT la migration fautive (API CF)
#    POST /accounts/{acc}/d1/database/{db}/bookmarks
#    { "name": "avant-migration-xxx", "timestamp": "<epoch ms>" }

# 2. Restaurer sur ce bookmark (via le dashboard D1 → Time Travel)
#    → Workers & Pages → D1 → examanet-pdf-prod → Time Travel → Restore

# 3. Rejouer la migration corrigée
npx wrangler d1 execute examanet-pdf-prod --file=./migrations/0016_xxx.sql --config wrangler.prod.jsonc
```

**Time:** 5-10 minutes

---

## 🟡 Scenario 3 — Les PDF ne sont plus servis (bucket R2 vide / objet supprimé)

**Symptom:** `/api/file/<clé>` renvoie 404, les pages de ressource n'affichent plus le PDF.

**Cause:** Suppression accidentelle d'objets, ou mauvais binding `PDFS_BUCKET`.

**Diagnostic :**
```bash
# 1. Le binding est-il bon ?
npx wrangler secret list --config wrangler.prod.jsonc   # noms seulement
#    + vérifier r2_buckets dans wrangler.prod.jsonc

# 2. L'objet existe-t-il ?
curl -sS -o /dev/null -w "%{http_code}\n" \
  "https://examanet.com/api/file/teacher-library/<id>/imported/<nom>.pdf"

# 3. Inventaire de ce qui manque (le blob est lisible sans token)
python3 scripts/probe-r2-missing.py     # compare DB ↔ R2
```

**Restore :**
- **Versioning activé** sur le bucket → restores ponctuels.
- **Sinon** : re-téléverser depuis la source (Jotform, imports teacher, scripts d'import).
- La clé R2 = le chemin stocké dans `Resource.fileUrl` (`/api/file/<clé>`) — **ne pas renommer les clés**.

**Time:** minutes à heures selon le volume.

---

## 🟡 Scenario 4 — La base D1 est corrompue / vide

**Symptom:** Toutes les requêtes échouent, pages vides.

**Fix:** Restore depuis l'export JSON

```bash
# 1. Récupérer le dernier backup (branche backups/db ou artifact GitHub Actions)
git clone --branch backups/db https://github.com/bmghappmixtun/examanet.git backups/db

# 2. Vérifier l'intégrité (row counts par table)
cat backups/db/latest/schema.json | head -30

# 3. Recréer le schema
npx wrangler d1 execute examanet-pdf-prod --file=./drizzle-migrations/0000_tiresome_the_leader.sql --config wrangler.prod.jsonc

# 4. Restaurer les données
node scripts/backup/db-restore.mjs --dir=backups/db/latest --mode=upsert

# 5. Vérifier
curl -sS https://examanet-prod.examanet-poc.workers.dev/api/health
```

**Time:** 1-2 heures

---

## 🟢 Scenario 5 — Revert d'un enregistrement isolé

**Symptom:** Un user/resource/comment a une valeur fausse.

**Fix:** Retrouver la valeur dans l'export JSON et corriger à la main.

```bash
cat backups/db/2026-11-29/resource.json | jq '.[] | select(.id == "abc123")'
# → corriger via l'admin ou l'API D1
```

**Time:** 5-10 minutes

---

## 🟡 Scenario 6 — Activité suspecte / fuite de données

**Symptom:** Logs anormaux, compte admin inattendu, fichiers 404, secrets exposés.

**Fix :** réponse à incident
1. **Rotation immédiate des secrets :**
   - Cloudflare : `npx wrangler secret put <NAME> --config wrangler.prod.jsonc`
   - GitHub PAT : https://github.com/settings/tokens
   - Resend : https://resend.com/api-keys
   - OpenAI : https://platform.openai.com/api-keys
   - CF API token : https://dash.cloudflare.com/profile/api-tokens
2. **Auditer l'historique git** : `bash scripts/security/scan-secrets.sh --history`
3. **Vérifier les comptes admin** : table `User` de D1
4. **Snapshot de l'état** avant tout nettoyage : `node scripts/backup/db-dump.mjs`
5. **Contacter Mehdi** (`boutiti.mehdi@gmail.com`) en cas de doute.

**Time:** 30-60 minutes

---

## Maintenance

### Quotidien (automatisé)
- ✅ GitHub Action `nightly-backup.yml` → export JSON vers la branche `backups/db/`
- ✅ Artifact conservé 90 jours
- ✅ `cf-observability-sync` remplit la table `CloudflareLog`

### Hebdomadaire (manuel, 5 min)
- Vérifier que le backup JSON est bien mis à jour
- Vérifier l'absence d'échec de déploiement dans GitHub Actions

### Mensuel (manuel, 15 min)
- Tester une restauration : `--dry-run` sur le dernier export
- Vérifier que le bucket R2 et la table D1 sont cohérents
- Vérifier que le déploiement prod est vert

### Trimestriel (manuel, 1 h)
- Drill complet : restaurer dans un bucket D1 de test et vérifier l'app
- Mettre à jour ce document avec les nouveaux scénarios

---

## Contact

| Role | Person | Contact |
|------|--------|---------|
| Owner | Mehdi Boutiti | boutiti.mehdi@gmail.com |
| Tech | Mavis | (this assistant) |

---

## Appendix: Backup script index

| Script | Purpose | Where it runs |
|--------|---------|---------------|
| `scripts/backup/db-dump.mjs` | Export des tables D1 en JSON | Manuel + GitHub Action |
| `scripts/backup/db-restore.mjs` | Restauration D1 depuis l'export JSON | Urgence |
| `scripts/backup/env-vars-doc.mjs` | Documente les variables (redacted) | Manuel |
| `scripts/backup/env-check.mjs` | Vérifie les variables requises | Avant déploiement |
| `scripts/backup/code-mirror-r2.mjs` | Miroir du code dans R2 | Manuel |

---

## Related docs
- [../architecture.md](../architecture.md) — Stack technique
- [../../DEPLOYMENT.md](../../DEPLOYMENT.md) — Commandes de déploiement
