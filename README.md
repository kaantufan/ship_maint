<p align="center">
  <img src="frontend/public/icons/icon-192x192.png" alt="Neryth" width="100" />
</p>

<h1 align="center">Neryth</h1>

<p align="center">
  <strong>Enterprise-grade Multi-tenant Maritime Maintenance & Inventory Management Platform</strong>
</p>

<p align="center">
  <a href="#features">Features</a> &bull;
  <a href="#tech-stack">Tech Stack</a> &bull;
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#project-structure">Structure</a> &bull;
  <a href="#architecture">Architecture</a> &bull;
  <a href="#api-reference">API</a> &bull;
  <a href="#deployment">Deployment</a> &bull;
  <a href="#scripts">Scripts</a> &bull;
  <a href="#environment-variables">Config</a> &bull;
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Prisma-ORM-2D3748?logo=prisma&logoColor=white" alt="Prisma" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/License-Proprietary-red" alt="License" />
</p>

---

## Overview

**Neryth** is a production-ready, multi-tenant SaaS platform designed for managing vessel maintenance operations, inventory, work orders, and crew assignments in the maritime industry. Built with a modern TypeScript stack, it features:

- **PWA offline support** for use at sea
- **White-label branding** per tenant
- **Row-Level Security** for data isolation
- **Auto-HTTPS wildcard subdomains** via Caddy
- **Role-based access control** with 17 granular permissions

---

## Features

### Core Modules

| Module | Description |
|--------|-------------|
| **Fleet Dashboard** | Bird's-eye view of all vessels, health scores, upcoming maintenance |
| **Facility Management** | Vessels, systems, and parts hierarchy with IMO identifiers |
| **Maintenance Records** | Full lifecycle: schedule &rarr; execute &rarr; review &rarr; approve |
| **Work Orders** | Prioritized task management with checklists, assignments, time tracking |
| **Running Hours** | Equipment hour tracking with interval-based maintenance triggers |
| **Inventory & Stock** | Real-time stock levels, minimum thresholds, movement history |
| **Documents & Manuals** | File storage with categories, versioning, and search |
| **Suppliers** | Supplier directory with contact management |
| **Notifications** | Real-time alerts for due dates, approvals, and assignments |
| **Personnel** | Crew management with rank-based permissions |

### Platform Capabilities

| Capability | Details |
|------------|---------|
| **Multi-tenancy** | Subdomain isolation, custom domains, per-tenant branding |
| **White-label** | Custom colors, logos, login backgrounds, app title, terminology |
| **PWA** | Installable, offline-capable, push-ready with service worker |
| **Role-based Access** | Admin, Chief Engineer, Engineer, Viewer + 17 granular permissions |
| **Two-factor Auth** | TOTP-based 2FA with QR code setup |
| **API Keys & Webhooks** | Enterprise integrations with rate limiting |
| **Audit Logging** | Every mutating request logged with IP, user, and diff |
| **QR Codes** | Generate and scan QR codes for quick equipment lookup |
| **Subscriptions** | Basic, Professional, Enterprise with feature/limit gates |
| **Auto HTTPS** | Caddy with Let's Encrypt, wildcard certs, on-demand TLS |

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query v5, Zustand, Framer Motion, Recharts, Lucide Icons, react-hook-form |
| **Backend** | Express.js, TypeScript, Prisma ORM, pg-boss (job queue), Winston (logging), Sentry (errors) |
| **Database** | PostgreSQL 16 with Row-Level Security |
| **Auth** | JWT (access + refresh tokens), bcrypt, TOTP 2FA (otplib) |
| **Storage** | Local filesystem + AWS S3 (production) |
| **Proxy** | Caddy 2 (auto HTTPS, wildcard TLS, on-demand TLS) |
| **Testing** | Vitest with coverage |
| **CI/CD** | GitHub Actions (lint &rarr; typecheck &rarr; test &rarr; build &rarr; docker) |
| **Containers** | Docker multi-stage builds, Docker Compose |
| **Infrastructure** | Hetzner CPX32 (4 vCPU, 8GB RAM, Ubuntu) |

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

# 5. Start development servers
npm run dev
# API: http://localhost:3001
# Web: http://localhost:5173
```

**Alternative:** Use the start script which handles everything:

```bash
# Linux/macOS
./start-dev.sh

# Windows PowerShell
./start-dev.ps1
```

### Docker Development

```bash
# Start all services (PostgreSQL + API + Frontend)
docker compose up --build

# Production mode
docker compose -f docker-compose.prod.yml up -d --build
```

### Demo Accounts

| Role | Email | Password |
|------|-------|----------|
| Admin | `ops.admin@demo.com` | `DemoAdmin!2026` |
| Chief Engineer | `chief.eng@demo.com` | `ChiefDemo!2026` |
| 2nd Engineer | `second.eng@demo.com` | `SecondDemo!2026` |

---

## Project Structure

```
neryth/
├── backend/                     # Express API server
│   ├── prisma/                  #   Prisma schema, migrations, seed
│   └── src/
│       ├── routes/              #   30 route modules
│       ├── services/            #   12 business logic services
│       ├── middleware/          #   Auth, tenant, audit, rate-limit
│       └── config/              #   Database, cache, logger, Sentry
│
├── frontend/                    # React + Vite SPA
│   └── src/
│       ├── pages/               #   32 page components
│       ├── components/          #   30+ reusable UI components
│       ├── hooks/               #   Custom hooks (branding, offline, theme)
│       ├── services/            #   Axios client + 21 API modules
│       └── store/               #   Zustand state stores
│
├── shared/                      # Shared TypeScript types & interfaces
│   └── types/
│
├── god-dashboard/               # Super-admin dashboard (separate app)
├── landing_page/                # Marketing landing page
│
├── docs/                        # Documentation & reports
│   ├── specs/                   #   Technical specs & implementation plans
│   ├── reports/                 #   Business reports (docx, pptx)
│   ├── prompts/                 #   AI/design prompts
│   ├── notes/                   #   Development notes & planning
│   ├── DEPLOYMENT.md            #   Production deployment guide
│   ├── SECURITY_REPORT.md       #   Security audit report
│   ├── BUG_REPORT.md            #   Known issues & bug tracking
│   └── TODO.md                  #   Project-wide task list
│
├── scripts/                     # DevOps & validation scripts
│   ├── deploy.sh                #   Production deployment
│   ├── backup.sh                #   Database backup
│   ├── restore.sh               #   Database restore
│   └── monitor.sh               #   Health monitoring
│
├── prisma/                      # Root-level Prisma config
├── uploads/                     # File upload directory
│
├── docker-compose.yml           # Development containers
├── docker-compose.prod.yml      # Production containers
├── Dockerfile.backend           # Backend multi-stage build
├── Dockerfile.frontend          # Frontend multi-stage build
├── Caddyfile                    # Reverse proxy (production)
├── Caddyfile.dev                # Reverse proxy (development)
├── package.json                 # Root workspace config
├── start-dev.sh                 # Dev startup script (Linux/macOS)
├── start-dev.ps1                # Dev startup script (Windows)
└── CLAUDE.md                    # AI agent configuration
```

---

## Architecture

### System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                         Client                              │
│                React SPA (PWA + Offline)                    │
└───────────────────────┬─────────────────────────────────────┘
                        │ HTTPS
┌───────────────────────▼─────────────────────────────────────┐
│                     Caddy Proxy                             │
│      Auto HTTPS · Wildcard TLS · On-demand Certs           │
│      *.yourdomain.com → Express API                        │
└───────────────────────┬─────────────────────────────────────┘
                        │
┌───────────────────────▼─────────────────────────────────────┐
│                  Express API (:3001)                        │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────┐  │
│  │  Auth &   │ │  Tenant  │ │  Rate    │ │    Audit     │  │
│  │  JWT/2FA  │ │  Resolve │ │  Limiter │ │    Logger    │  │
│  └──────────┘ └──────────┘ └──────────┘ └──────────────┘  │
│  ┌──────────────────────────────────────────────────────┐  │
│  │               30 Route Modules                       │  │
│  │  auth · workOrders · maintenance · inventory · ...   │  │
│  └──────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────┐  │
│  │               12 Service Modules                     │  │
│  │  jobs · email · storage · webhooks · ...             │  │
│  └──────────────────────────────────────────────────────┘  │
└───────────────────────┬─────────────────────────────────────┘
                        │ Prisma ORM
┌───────────────────────▼─────────────────────────────────────┐
│                   PostgreSQL 16                             │
│          Row-Level Security · 32 Tables                     │
│          15 Enums · pg-boss Job Queue                       │
└─────────────────────────────────────────────────────────────┘
```

### Multi-Tenant Isolation

Each tenant gets:
- **Subdomain**: `company-name.yourdomain.com`
- **Custom domain** support: `maintenance.their-company.com`
- **Data isolation**: PostgreSQL RLS policies filter by `companyId`
- **Branding**: Independent colors, logos, terminology per tenant
- **Plan limits**: User count, facility count, feature gates per subscription tier

### Database Schema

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
└── Subscriptions & API Keys
```

---

## API Reference

**Base URL:** `http://localhost:3001/api/v1`

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/auth/login` | Login with email/password |
| `POST` | `/auth/register` | Register new user |
| `POST` | `/auth/refresh` | Refresh access token |
| `POST` | `/auth/logout` | Revoke refresh token |
| `POST` | `/auth/2fa/setup` | Setup TOTP 2FA |
| `POST` | `/auth/2fa/verify` | Verify 2FA code |

### Fleet & Facilities

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/fleet/dashboard` | Fleet overview with health scores |
| `GET/POST` | `/facilities` | List / create facilities |
| `GET/PUT/DELETE` | `/facilities/:id` | CRUD on facility |
| `GET/POST` | `/systems` | List / create systems |
| `GET/POST` | `/parts` | List / create parts |

### Work Orders

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET/POST` | `/work-orders` | List / create work orders |
| `GET/PUT` | `/work-orders/:id` | Get / update work order |
| `PATCH` | `/work-orders/:id/status` | Transition status |
| `GET/POST` | `/work-orders/:id/checklists` | Manage checklists |

### Maintenance

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET/POST` | `/maintenance` | List / create records |
| `PUT` | `/maintenance/:id` | Update record |
| `PATCH` | `/maintenance/:id/approve` | Approve record |

### Inventory

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET/POST` | `/inventory` | List / create items |
| `PUT` | `/inventory/:id` | Update item |
| `POST` | `/inventory/:id/movements` | Record stock movement |

### Other Modules

| Module | Base Path |
|--------|-----------|
| Running Hours | `/running-hours` |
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
|----------|-------------|
| `GET /api/health` | Basic health check |
| `GET /api/health/ready` | Readiness probe (DB connected) |
| `GET /api/health/live` | Liveness probe |

---

## Scripts

### Root Level

| Command | Description |
|---------|-------------|
| `npm run dev` | Start both API and frontend dev servers |
| `npm run dev:backend` | Start only the API server |
| `npm run dev:frontend` | Start only the frontend |
| `npm run build` | Build both backend and frontend |
| `npm run install:all` | Install all dependencies (root + backend + frontend) |
| `npm run db:migrate` | Run Prisma migrations (dev) |
| `npm run db:migrate:deploy` | Run Prisma migrations (production) |
| `npm run db:seed` | Seed demo data |
| `npm run docker:dev` | Start Docker dev environment |
| `npm run docker:prod` | Start Docker production environment |

### Backend

| Command | Description |
|---------|-------------|
| `npm run test` | Run tests with Vitest |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with coverage report |
| `npm run lint` | Lint TypeScript files |

---

## Environment Variables

### Backend (`backend/.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JWT_SECRET` | Yes | Secret for signing JWTs |
| `PORT` | No | API server port (default: `3001`) |
| `NODE_ENV` | No | Environment (default: `development`) |
| `ALLOWED_ORIGINS` | No | CORS allowed origins (comma-separated) |
| `AWS_ACCESS_KEY_ID` | No | S3 access key (production file storage) |
| `AWS_SECRET_ACCESS_KEY` | No | S3 secret key |
| `AWS_S3_BUCKET` | No | S3 bucket name |
| `AWS_REGION` | No | S3 region |
| `SMTP_HOST` | No | Email server host |
| `SMTP_PORT` | No | Email server port |
| `SMTP_USER` | No | Email username |
| `SMTP_PASS` | No | Email password |
| `SENTRY_DSN` | No | Sentry error tracking DSN |

### Production (`docker-compose.prod.yml`)

| Variable | Required | Description |
|----------|----------|-------------|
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

For the full production setup guide, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## CI/CD Pipeline

GitHub Actions runs on every push to `main`/`develop`:

```
Lint & Type Check ──┐
                    ├──► Build (tsc + vite) ──► Docker Build (main only)
Backend Tests ──────┘
```

---

## Documentation

All project documentation is organized under the [`docs/`](docs/) directory:

| Directory | Contents |
|-----------|----------|
| [`docs/specs/`](docs/specs/) | Technical specs, feature plans, implementation guides |
| [`docs/reports/`](docs/reports/) | Business reports, pricing docs, market research (docx/pptx) |
| [`docs/prompts/`](docs/prompts/) | AI and design prompt files |
| [`docs/notes/`](docs/notes/) | Development notes, hierarchy plans, changelog |
| [`docs/`](docs/) | Deployment guide, security report, bug reports, TODO |

---

## Contributing

1. Create a feature branch from `main`
2. Make your changes
3. Ensure `npm run build` and tests pass
4. Submit a pull request

### Code Style

- TypeScript strict mode
- Prisma for all database access (always tenant-scoped)
- Express Router for route modules
- Zustand for frontend state
- TanStack Query for server state
- Tailwind CSS for styling (Neryth design tokens)

---

## License

Proprietary - All rights reserved.

---

<p align="center">
  Built with care by the <strong>Neryth</strong> team
</p>
