# Examanet — Plateforme pédagogique tunisienne

> Successeur moderne de devoirat.net — Cours, devoirs, séries et corrigés gratuits

## 🚀 Lancement rapide (local)

```bash
npm install
docker compose up -d postgres    # Lance PostgreSQL (outillage Prisma uniquement)
cp .env.example .dev.vars
npx prisma db push
npx tsx scripts/postgres-seed.ts
npm run dev
```

→ http://localhost:3000

> En production, la base est **D1** (SQLite) et les fichiers sont dans **R2**.
> `DATABASE_URL` (PostgreSQL) ne sert qu'à l'outillage local.

## 🔑 Comptes de démo

| Rôle | Email | Mot de passe |
|------|-------|-------------|
| Admin | `admin@examanet.com` | `demo1234` |
| Enseignant | `ahmed.benali@examanet.com` | `demo1234` |
| Élève | `yassine@example.com` | `demo1234` |

## 📦 Stack

- **Next.js 14** (App Router) + TypeScript
- **Cloudflare Workers** (OpenNext) — hébergement
- **D1** (SQLite) — base de données, accès via un proxy `prisma-compat`
- **R2** — stockage des PDF
- **KV** — cache ISR / tags / rate limiting
- **Tailwind CSS** + Lucide icons
- **bcrypt** + sessions JWT pour l'auth

## 🌐 Déploiement

Le déploiement se fait via GitHub Actions sur `main` :

```bash
git push origin main   # → .github/workflows/deploy.yml → build + deploy prod
```

Les secrets sont posés dans les **Worker secrets** Cloudflare :

```bash
npx wrangler secret put <NAME> --config wrangler.prod.jsonc
```

> Les secrets ne sont **jamais** versionnés. `.dev.vars` / `.env*` sont gitignorés
> et le scanner `scripts/security/scan-secrets.sh` bloque la CI si un secret fuite.

## 📁 Structure

```
edutunisie/
├── drizzle-migrations/       # Schema D1
├── migrations/               # Migrations SQL (D1)
├── scripts/                  # Scripts utilitaires
├── src/
│   ├── app/                 # Pages (App Router) + API
│   ├── components/          # Composants React
│   └── lib/                 # Utilitaires, auth, storage
├── public/                  # Fichiers statiques
├── wrangler.prod.jsonc      # Config Worker de production
└── .github/workflows/       # CI (deploy + scan de secrets)
```

## 🔧 Commandes

```bash
npm run dev          # Dev server
npm run build        # Build production
npm run start        # Lancer en prod
npm run db:push      # Sync schema → DB
npm run db:seed      # Seed SQLite (legacy)
npx tsx scripts/postgres-seed.ts  # Seed PostgreSQL (local)
```

## 🛡️ Rôles

- **VISITOR** : Peut télécharger sans compte
- **STUDENT** : Favoris, commentaires, avis
- **TEACHER** : Upload (avec approbation admin)
- **ADMIN** : Accès total, modération, statistiques

## 📜 License

© 2024 Examanet — Tous droits réservés
