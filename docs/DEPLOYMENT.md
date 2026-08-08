# Tesis Bakım & Envanter Yönetim Sistemi — Deployment Guide

## Architecture

```
Client (Browser) → Caddy (HTTPS, static files) → Express API → PostgreSQL
                   *.yourdomain.com                port 3001     port 5432
```

**Multi-tenant**: Each company gets a subdomain (e.g., `firma1.yourdomain.com`).  
Caddy handles wildcard HTTPS via Let's Encrypt DNS challenge.

---

## Quick Start (Development)

```bash
# Install dependencies
npm run install:all

# Start PostgreSQL (Docker)
docker compose up db -d

# Configure backend
cp backend/.env.example backend/.env
# Edit backend/.env with your DATABASE_URL

# Run migrations & seed
cd backend && npx prisma migrate dev && npx prisma db seed && cd ..

# Start dev servers (backend:3001 + frontend:5173)
npm run dev
```

**Demo users**: `ops.admin@demo.com / DemoAdmin!2026`, `chief.eng@demo.com / ChiefDemo!2026`, `second.eng@demo.com / SecondDemo!2026`

---

## Production Deployment (DataHost)

### 1. Server Setup

```bash
# SSH into server
ssh root@your-server-ip

# Install Docker
curl -fsSL https://get.docker.com | sh
apt install docker-compose-plugin -y

# Clone repo
git clone https://github.com/KaanTufan/ship_maint.git
cd ship_maint
```

### 2. Configure Environment

```bash
cp .env.production.example .env
nano .env
```

**Required variables:**
| Variable | Example | Description |
|---|---|---|
| `APP_DOMAIN` | `yourdomain.com` | Main domain |
| `JWT_SECRET` | `openssl rand -hex 32` | Min 32 chars |
| `POSTGRES_PASSWORD` | strong random password | DB password |
| `ACME_EMAIL` | `admin@yourdomain.com` | Let's Encrypt email |
| `DNS_PROVIDER` | `cloudflare` | For wildcard certs |
| `DNS_API_TOKEN` | Cloudflare API token | DNS challenge |

### 3. DNS Configuration

Point these records to your server IP:
```
A    yourdomain.com      → SERVER_IP
A    *.yourdomain.com    → SERVER_IP
```

### 4. Deploy

```bash
chmod +x scripts/*.sh
./scripts/deploy.sh --branch v7.6-cleanup --expected-sha <full-commit-sha>
```

The production deploy applies migrations but intentionally never runs the
development/demo seed. Provision administrators through the platform workflow.

### 5. Verify

```bash
curl https://yourdomain.com/api/health
# {"status":"ok","timestamp":"..."}
```

---

## Docker Commands

```bash
# Development
npm run docker:dev              # Start all services
npm run docker:down             # Stop all services

# Production
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f
docker compose -f docker-compose.prod.yml down
```

---

## Maintenance

### Backups
```bash
./scripts/backup.sh             # Manual backup
# Auto: daily at 03:00 via cron (set up by deploy.sh)
```

### Restore
```bash
./scripts/restore-offsite.sh <set-id>  # retrieval + validation only
```

`scripts/restore.sh` is permanently disabled. A production restore must use the
signed, exact-SHA, write-fenced `server-switch-db-transfer.sh --restore-target`
workflow documented in `docs/runbooks/server-switch-runbook.md`.

### Monitoring
```bash
./scripts/monitor.sh            # Manual health check
# Auto: every 5 minutes via cron
```

### Database Migrations
```bash
docker compose -f docker-compose.prod.yml exec backend npx prisma migrate deploy
```

---

## Multi-Tenant Setup

To add a new company tenant:
1. Login as system admin
2. Go to Settings → Companies
3. Create company with a unique subdomain
4. Company users can then access via `subdomain.yourdomain.com`

Custom domains are also supported — set `customDomain` in the company record.

---

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite, TailwindCSS, TanStack Query, Zustand |
| Backend | Node 22.13+, Express.js, TypeScript, Prisma ORM, pg-boss + BullMQ |
| Database | PostgreSQL 16 |
| Reverse Proxy | Caddy 2 (auto HTTPS, wildcard subdomain) |
| Container | Docker, Docker Compose |
| Server | DataHost VPS (`86.105.4.3`, Ubuntu) |
