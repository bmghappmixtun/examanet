# Examanet — Architecture Snapshot

> **Tag:** `stable-2026-07-09-pre-AR-routing`
> **Generated:** 2026-07-09T14:06:28.702Z
> **Current commit:** `e03d1d1` on `main`
> **Total commits:** 336
> **Last commit:** 2026-07-09T14:06:18+00:00

This document is the **single source of truth** for the current architecture.
If something breaks, read this first, then check git history.

---

## 🏗️ Tech Stack

| Layer | Tech | Notes |
|-------|------|-------|
| **Frontend** | Next.js 14.2.5 (App Router) | React 18, TypeScript, Tailwind CSS |
| **Backend** | Next.js API routes + Server Actions | 50+ endpoints in `/api` |
| **Database** | Cloudflare D1 (SQLite) | Bindings `DB`, proxy `prisma-compat` |
| **ORM** | Prisma 5.22 | 26 models |
| **File storage** | Cloudflare R2 | Bucket `examanet-pdf-prod`, servi via `/api/file/[...key]` |
| **Backup storage** | Export D1 (JSON) via GitHub Actions | Disaster recovery |
| **Auth** | NextAuth.js | Email + OTP |
| **Search** | D1 FTS + AI Search (Vectorize) | v2 engine + embeddings |
| **i18n** | Custom (cookie-based) | FR/AR toggle, AR URL routing planned |
| **Hosting** | Cloudflare Workers (OpenNext) | Worker `examanet-prod` |
| **Analytics** | Cloudflare Web Analytics | Privacy-friendly |
| **Email** | Resend | Transactional only |

**Dependencies:** 41 prod + 13 dev

---

## 📊 Data Snapshot (2026-07-09)

| Entity | Count | Size |
|--------|-------|------|
| Users total | 2,588 | — |
| ├─ Teachers | 2,584 | — |
| └─ Students | 3 | — |
| Classes | 7 | — |
| Subjects | 27 | — |
| Sections | 25 | — |
| Resources (published) | 15,333 | — |
| TeacherFile rows | 15,278 | 13.64 GB |
| ├─ Source files (Word/etc) | 15,278 | ~6.8 GB |
| └─ Generated PDFs | 15,278 | ~7.2 GB |
| Search synonyms (FR/AR) | 35 | — |
| Views (cumulative) | 45,970 | — |
| Favorites | 6 | — |
| Comments | 1 | — |

---

## 📁 File Structure (key parts)

```
edutunisie/
├── src/
│   ├── app/                          # Next.js App Router
│   │   ├── (public routes, all SEO-ready)
│   │   ├── (private routes, all noindex)
│   │   ├── api/                      # 50+ API routes
│   │   │   ├── og/                   # Dynamic OG image generator
│   │   │   ├── search/               # Search endpoints
│   │   │   └── ...
│   │   ├── layout.tsx                # Root layout (hreflang, OG)
│   │   ├── sitemap.ts                # 15,579 URLs
│   │   └── robots.txt
│   ├── components/                   # React components
│   │   ├── layout/                   # Header, Footer
│   │   ├── resources/                # ResourceCard, filters
│   │   └── search/                   # SearchResultsV2
│   └── lib/                          # Shared utilities
│       ├── prisma.ts
│       ├── search-v2.ts              # PG search engine
│       └── structured-data.ts        # JSON-LD schemas
├── prisma/
│   ├── schema.prisma                 # 26 models
│   └── migrations/                   # All schema changes tracked
├── scripts/backup/                   # ← Disaster recovery
│   ├── db-dump.mjs                   # DB → JSON
│   ├── db-restore.mjs                # JSON → DB
│   ├── env-check.mjs                 # Pre-deploy health check
│   └── ... (10 scripts total)
├── docs/operations/
│   ├── disaster-recovery.md          # 6 DR scenarios
│   ├── blob-r2-backup.md             # R2 setup guide
│   └── env-vars.md                   # Env reference
├── .github/workflows/                # CI/CD (NOT pushed yet)
│   ├── nightly-backup.yml            # DB daily dump
│   └── blob-sync-r2.yml              # R2 daily sync
└── package.json
```

---

## 🌐 Public Routes (15 routes, all SEO-ready)

All public routes have:
- ✅ Custom title + description
- ✅ OpenGraph + Twitter Card
- ✅ Canonical URL
- ✅ JSON-LD (Breadcrumb / ItemList / FAQ)
- ✅ hreflang (fr-TN, ar-TN, x-default)
- ✅ Dynamic OG image (`/api/og/page/[type]` or `/api/og/resource/[slug]`)

- `/`
- `/a-propos`
- `/cgu`
- `/college`
- `/concours-9eme-tunisie`
- `/contact`
- `/enseignants`
- `/faq`
- `/invitation`
- `/matieres`
- `/niveaux`
- `/professeurs`
- `/recherche`
- `/referentiel-national`
- `/ressources`

---

## 🔒 Private Routes (noindex)

- `/admin`, `/enseignant`, `/mon-compte` → `noindex, nofollow, nocache`
- `/connexion`, `/inscription`, `/en-attente`, `/verifier` → `noindex, follow`
- `/messages` → `noindex, nofollow, nocache`
- `/ressources/[slug]/viewer` → `noindex, follow`

---

## 🚀 Performance

| Metric | Target | Current |
|--------|--------|---------|
| TTFB | < 300ms | 170-235ms ✅ |
| Search latency | < 1s | 1-1.5s (PG search v2) |
| Largest route | < 500KB HTML | 509KB (`/concours-9eme-tunisie`) |
| Sitemap | < 50MB / 50K URLs | 3.3MB / 15,579 URLs ✅ |
| Shared JS | < 100KB | 87KB ✅ |

---

## 💰 Monthly Costs

| Service | Cost | Notes |
|---------|------|-------|
| Cloudflare Workers | ~$5/mo | Compute + requests |
| Cloudflare D1 | ~$0/mo | 5M rows read/jour (inclus) |
| Cloudflare R2 | ~$0.15/mo | Stockage + egress quasi gratuit |
| Resend | Free tier | < 3K emails/mo |
| **TOTAL** | **~$5-7/mo** | |

---

## 🔄 Backup & Restore Strategy

| Layer | Backup | Restore time |
|-------|--------|--------------|
| **Code (git)** | GitHub full history | < 1 min (1-click) |
| **Code (golden state)** | Tag `stable-2026-07-09-pre-AR-routing` | < 5 min |
| **DB schema** | Prisma migrations | < 5 min |
| **DB data (recent)** | Export D1 JSON (quotidien) | < 15 min |
| **DB data (long-term)** | JSON dump (90d GitHub Actions) | < 30 min |
| **PDF files** | R2 (bucket versioning) | < 1 h |

### Recent commits
```
e03d1d1 feat(backup): code mirror to R2 + auto-generated ARCHITECTURE.md
a75d8f6 fix(backup): correct R2 cost estimate (13.64 GB measured, not 30GB guessed)
c5472f8 feat(backup): Cloudflare R2 sync scripts + docs
```

### Stable tags
- `stable-2026-07-09-pre-AR-routing`

---

## 🔧 How to Rollback to This State

### Option A: Code only
```bash
git checkout stable-2026-07-09-pre-AR-routing
npm ci
# (push to main → .github/workflows/deploy.yml rebuilds and redeploys the Worker)
```

### Option B: Full restore (code + DB + files)
```bash
git checkout stable-2026-07-09-pre-AR-routing
npm ci
npx prisma generate
npx prisma migrate deploy
node scripts/backup/db-restore.mjs \
  --dir=backups/db/2026-07-09 \
  --mode=upsert
```

### Option C: Rollback du code seul (rapide)
1. `git revert` du commit fautif sur `main`
2. Le workflow redéploie le Worker
3. Vérifier `https://examanet-prod.examanet-poc.workers.dev/api/health`

---

## 📝 Pending (next session)

- [ ] User pushes 2 GitHub workflows via UI (PAT lacks scope)
- [ ] User adds 5 GitHub secrets (DATABASE_URL, 4 R2 vars)
- [ ] User configures R2 bucket (10 min, `docs/operations/blob-r2-backup.md`)
- [ ] First R2 sync run
- [ ] AR URL routing (`/ar/[locale]/...`)
- [ ] Cleanup 3K stale fileUrl 404s in DB

---

## 🔗 Key Documents

- [`docs/operations/disaster-recovery.md`](docs/operations/disaster-recovery.md) — 6 DR scenarios
- [`docs/operations/blob-r2-backup.md`](docs/operations/blob-r2-backup.md) — R2 setup
- [`docs/operations/env-vars.md`](docs/operations/env-vars.md) — Env var reference
- [`README.md`](README.md) — Project intro
- [`prisma/schema.prisma`](prisma/schema.prisma) — DB schema (26 models)
