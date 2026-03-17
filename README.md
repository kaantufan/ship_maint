<p align="center">
  <img src="frontend/public/icons/icon-192x192.png" alt="Neryth" width="80" />
</p>

<h1 align="center">Neryth</h1>

<p align="center">
  <strong>Multi-tenant Maintenance & Inventory Management Platform</strong>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#tech-stack">Tech Stack</a> •
  <a href="#quick-start">Quick Start</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#api-reference">API</a> •
  <a href="#deployment">Deployment</a> •
  <a href="#contributing">Contributing</a>
</p>

---

## Overview

Neryth is an enterprise-grade, **multi-tenant SaaS platform** for managing vessel maintenance operations, inventory, work orders, compliance, and crew assignments. Built with a modern TypeScript stack, it features **PWA offline support**, **white-label branding**, **Row-Level Security**, and **auto-HTTPS wildcard subdomains** — ready for production deployment.

---

## Features

### Core Modules

| Module | Description |
|---|---|
| **Fleet Dashboard** | Bird's-eye view of all vessels, health scores, upcoming maintenance |
| **Facility Management** | Vessels, systems, and parts hierarchy with IMO identifiers |
| **Maintenance Records** | Full lifecycle: schedule → execute → review → approve |
| **Work Orders** | Prioritized task management with checklists, assignments, and time tracking |
| **Running Hours** | Equipment hour tracking with interval-based maintenance triggers |
| **Inventory & Stock** | Real-time stock levels, minimum thresholds, movement history |
| **Certificates** | Class society certificates with expiry tracking |
| **Surveys** | Survey scheduling, cost tracking, status management |
| **Compliance** | ISM, SOLAS, MARPOL framework assessment with evidence tracking |
| **Documents & Manuals** | File storage with categories, versioning, and search |
| **Suppliers** | Supplier directory with contact management |
| **Notifications** | Real-time alerts for due dates, approvals, and assignments |
| **Personnel** | Crew management with rank-based permissions |

### Platform Features

- **Multi-tenancy** — Subdomain isolation, custom domains, per-tenant branding
- **White-label** — Custom colors, logos, login backgrounds, app title, terminology
- **PWA** — Installable, offline-capable, push-ready with service worker
- **Role-based access** — Admin, Chief Engineer, Engineer, Viewer + 17 granular permissions
- **Two-factor auth** — TOTP-based 2FA with QR code setup
- **API keys & Webhooks** — Enterprise integrations with rate limiting
- **Audit logging** — Every mutating request logged with IP, user, and diff
- **QR codes** — Generate and scan QR codes for quick equipment lookup
- **Subscription plans** — Basic, Professional, Enterprise with feature/limit gates
- **Auto HTTPS** — Caddy with Let's Encrypt, wildcard certs, on-demand TLS

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query v5, Zustand, Framer Motion, Recharts, Lucide Icons, react-hook-form |
| **Backend** | Express.js, TypeScript, Prisma ORM, pg-boss (job queue), Winston (logging), Sentry (errors) |
| **Database** | PostgreSQL 16 with Row-Level Security |
| **Auth** | JWT (access + refresh tokens), bcrypt, TOTP 2FA (otplib) |
| **Storage** | Local filesystem + AWS S3 (production) |
| **Proxy** | Caddy 2 (auto HTTPS, wildcard TLS, on-demand TLS) |
| **Testing** | Vitest with coverage |
| **CI/CD** | GitHub Actions (lint → typecheck → test → build → docker) |
| **Containers** | Docker multi-stage builds, Docker Compose |
| **Infra** | Hetzner CPX32 (4 vCPU, 8GB RAM, Ubuntu) |

---

## Quick Start

### Prerequisites

- **Node.js** 18+ 
- **PostgreSQL** 14+
- **npm** 9+

### Development Setup

```bash
# 1. Clone the repository
git clone https://github.com/KaanTufan/ship_maint.git
cd ship_maint

# 2. Install all dependencies (root + backend + frontend)
npm run install:all

# 3. Configure environment
cp backend/.env.example backend/.env
# Edit backend/.env with your PostgreSQL credentials

# 4. Run database migrations and seed
npm run db:migrate
npm run db:seed

# 5. Start development servers (API on :3001, Web on :5173)
npm run dev
```

Or use the PowerShell script:

```powershell
./start-dev.ps1
```

### Docker Development

```bash
# Start all services (PostgreSQL + API + Frontend)
npm run docker:dev

# Or directly:
docker compose up --build
```

### Demo Accounts

| Role | Email | Password |
|---|---|---|
| Admin | `ops.admin@demo.com` | `DemoAdmin!2026` |
| Chief Engineer | `chief.eng@demo.com` | `ChiefDemo!2026` |
| 2nd Engineer | `second.eng@demo.com` | `SecondDemo!2026` |

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                        Client                           │
│              React SPA (PWA + Offline)                  │
└──────────────────────┬──────────────────────────────────┘
                       │ HTTPS
┌──────────────────────▼──────────────────────────────────┐
│                    Caddy Proxy                          │
│     Auto HTTPS · Wildcard TLS · On-demand Certs        │
│     *.yourdomain.com → Express API                     │
└──────────────────────┬──────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────┐
│                  Express API (:3001)                    │
│  ┌──────────┐ ┌─────────┐ ┌──────────┐ ┌────────────┐ │
│  │  Auth &   │ │ Tenant  │ │  Rate    │ │   Audit    │ │
│  │  JWT/2FA  │ │ Resolve │ │  Limiter │ │   Logger   │ │
│  └──────────┘ └─────────┘ └──────────┘ └────────────┘ │
│  ┌──────────────────────────────────────────────────┐  │
│  │              30 Route Modules                    │  │
│  │  auth · workOrders · maintenance · inventory ... │  │
│  └──────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────┐  │
│  │              12 Service Modules                  │  │
│  │  jobs · email · storage · compliance · webhooks  │  │
│  └──────────────────────────────────────────────────┘  │
└──────────────────────┬──────────────────────────────────┘
                       │ Prisma ORM
┌──────────────────────▼──────────────────────────────────┐
│               PostgreSQL 16                             │
│         Row-Level Security · 32 Tables                  │
│         15 Enums · pg-boss Job Queue                    │
└─────────────────────────────────────────────────────────┘
```

### Multi-Tenant Isolation

Each tenant gets:
- **Subdomain**: `company-name.yourdomain.com`
- **Custom domain** support (optional): `maintenance.their-company.com`
- **Data isolation**: PostgreSQL RLS policies filter by `companyId` at the database level
- **Branding**: Independent colors, logos, terminology per tenant
- **Plan limits**: User count, facility count, feature gates per subscription tier

### Frontend Architecture

```
src/
├── pages/          # 26 route pages + 6 admin pages
├── components/     # 30 reusable UI components
├── hooks/          # 9 custom hooks (branding, offline, theme, etc.)
├── services/       # Axios client + 21 API modules
├── store/          # Zustand stores (auth, admin, branding, network)
├── types/          # TypeScript type definitions
└── utils/          # Helpers (date formatting, status maps, etc.)
```

### Backend Architecture

```
src/
├── routes/         # 30 Express route modules
├── services/       # 12 business logic services
├── middleware/      # 9 middleware (auth, tenant, audit, rate-limit, etc.)
├── config/         # Database, cache, logger, Sentry config
└── utils/          # Shared utilities
```

---

## Project Structure

```
neryth/
├── backend/                    # Express API server
│   ├── prisma/
│   │   ├── schema.prisma       # 32 models, 15 enums
│   │   ├── migrations/         # 11 SQL migrations
│   │   └── seed.ts             # Demo data seeder
│   └── src/
│       ├── index.ts            # Server entry point
│       ├── routes/             # 30 route files
│       ├── services/           # 12 service files
│       ├── middleware/         # 9 middleware files
│       └── config/             # App configuration
├── frontend/                   # React + Vite SPA
│   └── src/
│       ├── App.tsx             # Route definitions
│       ├── pages/              # 32 page components
│       ├── components/         # 30 UI components
│       ├── hooks/              # 9 custom hooks
│       ├── services/           # API client + 21 modules
│       └── store/              # Zustand state stores
├── shared/                     # Shared TypeScript types
│   └── types/index.ts          # Enums, interfaces, permissions
├── scripts/                    # DevOps & validation scripts
├── .github/workflows/ci.yml   # CI pipeline
├── docker-compose.yml          # Development containers
├── docker-compose.prod.yml     # Production containers
├── Caddyfile                   # Reverse proxy config
├── Dockerfile.backend          # Backend multi-stage build
└── Dockerfile.frontend         # Frontend multi-stage build
```

---

## Available Scripts

### Root Level

| Command | Description |
|---|---|
| `npm run dev` | Start both API and frontend dev servers |
| `npm run dev:backend` | Start only the API server |
| `npm run dev:frontend` | Start only the frontend |
| `npm run build` | Build both backend and frontend |
| `npm run db:migrate` | Run Prisma migrations (dev mode) |
| `npm run db:migrate:deploy` | Run Prisma migrations (production) |
| `npm run db:seed` | Seed demo data |
| `npm run docker:dev` | Start Docker dev environment |
| `npm run docker:prod` | Start Docker production environment |

### Backend

| Command | Description |
|---|---|
| `npm run test` | Run tests with Vitest |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with coverage report |
| `npm run lint` | Lint TypeScript files |

---

## API Reference

Base URL: `http://localhost:3001/api/v1`

### Authentication

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/auth/login` | Login with email/password |
| `POST` | `/auth/register` | Register new user |
| `POST` | `/auth/refresh` | Refresh access token |
| `POST` | `/auth/logout` | Revoke refresh token |
| `POST` | `/auth/2fa/setup` | Setup TOTP 2FA |
| `POST` | `/auth/2fa/verify` | Verify 2FA code |

### Fleet & Facilities

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/fleet/dashboard` | Fleet overview with health scores |
| `GET/POST` | `/facilities` | List / create facilities |
| `GET/PUT/DELETE` | `/facilities/:id` | Get / update / delete facility |
| `GET/POST` | `/systems` | List / create systems |
| `GET/POST` | `/parts` | List / create parts |

### Work Orders

| Method | Endpoint | Description |
|---|---|---|
| `GET/POST` | `/work-orders` | List / create work orders |
| `GET/PUT` | `/work-orders/:id` | Get / update work order |
| `PATCH` | `/work-orders/:id/status` | Transition work order status |
| `GET/POST` | `/work-orders/:id/checklists` | Manage checklists |

### Maintenance

| Method | Endpoint | Description |
|---|---|---|
| `GET/POST` | `/maintenance` | List / create maintenance records |
| `PUT` | `/maintenance/:id` | Update maintenance record |
| `PATCH` | `/maintenance/:id/approve` | Approve maintenance record |

### Inventory

| Method | Endpoint | Description |
|---|---|---|
| `GET/POST` | `/inventory` | List / create inventory items |
| `PUT` | `/inventory/:id` | Update inventory item |
| `POST` | `/inventory/:id/movements` | Record stock movement |

### Other Endpoints

| Module | Base Path |
|---|---|
| Running Hours | `/running-hours` |
| Certificates | `/certificates` |
| Surveys | `/surveys` |
| Compliance | `/compliance` |
| Documents | `/documents` |
| Manuals | `/manuals` |
| Suppliers | `/suppliers` |
| Notifications | `/notifications` |
| Personnel | `/personnel` |
| Dashboard | `/dashboard` |
| QR Codes | `/qr-codes` |
| Devices | `/devices` |

### Health Checks

| Endpoint | Description |
|---|---|
| `GET /api/health` | Basic health check |
| `GET /api/health/ready` | Readiness probe (DB connected) |
| `GET /api/health/live` | Liveness probe |

---

## Environment Variables

### Backend (`backend/.env`)

| Variable | Required | Description | Default |
|---|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string | — |
| `JWT_SECRET` | Yes | Secret for signing JWTs | — |
| `PORT` | No | API server port | `3001` |
| `NODE_ENV` | No | Environment | `development` |
| `ALLOWED_ORIGINS` | No | CORS allowed origins (comma-separated) | `*` in dev |
| `AWS_ACCESS_KEY_ID` | No | S3 access key (production file storage) | — |
| `AWS_SECRET_ACCESS_KEY` | No | S3 secret key | — |
| `AWS_S3_BUCKET` | No | S3 bucket name | — |
| `AWS_REGION` | No | S3 region | — |
| `SMTP_HOST` | No | Email server host | — |
| `SMTP_PORT` | No | Email server port | — |
| `SMTP_USER` | No | Email username | — |
| `SMTP_PASS` | No | Email password | — |
| `SENTRY_DSN` | No | Sentry error tracking DSN | — |

### Production (`docker-compose.prod.yml`)

| Variable | Required | Description |
|---|---|---|
| `APP_DOMAIN` | Yes | Primary domain (e.g., `neryth.io`) |
| `POSTGRES_PASSWORD` | Yes | PostgreSQL password |
| `ACME_EMAIL` | Yes | Let's Encrypt email for certs |
| `DNS_PROVIDER` | No | DNS provider for wildcard certs |
| `DNS_API_TOKEN` | No | DNS provider API token |

---

## Deployment

### Production (Hetzner)

```bash
# First-time setup
./scripts/deploy.sh --fresh

# Subsequent updates
./scripts/deploy.sh
```

### Architecture

```
Internet → Caddy (443) → Express API (3001) → PostgreSQL (5432)
                ↓
         Static SPA files
```

### DNS Setup

```
A     yourdomain.com      → server-ip
A     *.yourdomain.com    → server-ip   (wildcard for tenants)
```

### Backups

Daily automated backups via cron at 03:00:

```bash
# Manual backup
./scripts/backup.sh

# Restore from backup
./scripts/restore.sh backups/backup-2026-02-22.tar.gz
```

See [DEPLOYMENT.md](DEPLOYMENT.md) for full production setup guide.

---

## CI/CD Pipeline

GitHub Actions runs on every push to `main`/`develop`:

```
┌─────────────────┐     ┌─────────────────┐
│   Lint &        │     │   Backend       │
│   Type Check    │     │   Tests         │
│   (tsc --noEmit)│     │   (vitest)      │
└────────┬────────┘     └────────┬────────┘
         │                       │
         └───────────┬───────────┘
                     │
              ┌──────▼──────┐
              │    Build     │
              │  (tsc+vite)  │
              └──────┬──────┘
                     │
              ┌──────▼──────┐
              │ Docker Build │
              │  (main only) │
              └─────────────┘
```

---

## Database Schema

32 models organized around multi-tenant vessel maintenance:

```
Company (Tenant)
├── Users (with Ranks & Permissions)
├── Facilities (Vessels)
│   ├── Systems
│   │   └── Parts
│   │       ├── Maintenance Records
│   │       ├── Running Hours Logs
│   │       └── Bill of Materials → Inventory Items
│   └── Certificates & Surveys
├── Work Orders
│   └── Checklists
├── Inventory Items
│   └── Stock Movements
├── Documents & Photos
├── Suppliers
├── Notifications & Activity Logs
└── Compliance (Frameworks → Sections → Checks)
```

---

## Contributing

1. Create a feature branch from `main`
2. Make your changes
3. Ensure `npm run build` and tests pass
4. Submit a pull request

### Code Style

- TypeScript strict mode
- Prisma for all database access
- Express Router for route modules
- Zustand for frontend state
- TanStack Query for server state
- Tailwind CSS for styling

---

## License

Proprietary — All rights reserved.

---

<p align="center">
  Built with ❤️ by Neryth
</p>
