# Ship Maintenance Tracking System

A comprehensive maintenance tracking solution for maritime vessels, designed for offline-first operation.

## 🚀 Quick Start

### Prerequisites
- Node.js 18+
- PostgreSQL 14+ (for server)
- npm or yarn

### Development Setup

```bash
# Install dependencies
npm run install:all

# Start PostgreSQL and run migrations
npm run db:migrate

# Start development servers
npm run dev
```

## 📁 Project Structure

```
├── backend/          # Express API server
├── frontend/         # React + Electron app
├── shared/           # Shared types and constants
└── docs/             # Documentation
```

## 🏗️ Architecture

- **Server**: Node.js + Express + PostgreSQL
- **Client**: Electron + React + SQLite
- **Sync**: Hybrid offline-first with server sync

## 📄 License

Proprietary - All rights reserved
