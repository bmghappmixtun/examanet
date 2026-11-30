# Examanet — Environnement de développement local

> Stack de production : **Cloudflare Workers** (OpenNext) + **D1** + **R2** + **KV**.
> Les secrets sont versionnés **uniquement** dans les Worker secrets Cloudflare.

---

## Option 1 : PostgreSQL local (docker) — pour l'outillage Prisma

```bash
docker compose up -d postgres
cp .env.example .env
npx prisma db push
npx tsx scripts/postgres-seed.ts
npm run dev
```

→ http://localhost:3000

> `DATABASE_URL` ne sert qu'à l'outillage local. **La prod n'utilise pas PostgreSQL** :
> c'est D1 (SQLite) via le proxy `prisma-compat`.

### Comptes de démo

| Rôle | Email | Mot de passe |
|------|-------|-------------|
| Admin | `admin@examanet.com` | `demo1234` |
| Enseignant | `ahmed.benali@examanet.com` | `demo1234` |
| Élève | `yassine@example.com` | `demo1234` |

---

## 🔐 Secrets

Les secrets de développement se placent dans `.dev.vars` (Cloudflare Workers local) :

```bash
cp .env.example .dev.vars
npx wrangler secret put <NAME>    # pour la prod
```

> `.dev.vars` et `.env*` sont **gitignorés** : ne les committez jamais.
> Le scanner `scripts/security/scan-secrets.sh` bloque la CI en cas de fuite.

---

## 🚀 Déployer la prod

```bash
git push origin main      # → .github/workflows/deploy.yml (build + deploy prod)
```

Voir **[DEPLOYMENT.md](./DEPLOYMENT.md)** pour le détail de la stack et des commandes.

---

## 🗄️ Base de données (D1)

```bash
npx wrangler d1 execute examanet-pdf-prod --file=./migrations/0015_xxx.sql --config wrangler.prod.jsonc
```

Le schema D1 vit dans `drizzle-migrations/` + `migrations/`.

---

## 🧪 Vérifier que tout est propre

```bash
bash scripts/security/scan-secrets.sh --tree     # aucun secret versionné
npx tsc --noEmit                                  # types OK
npm run build                                     # build prod
```
