# Neryth CMMS - Phase 2 Feature Documentation

## Overview

Phase 2 of the Neryth CMMS introduces advanced AI capabilities, predictive maintenance, and comprehensive sensor monitoring. This document provides an overview of new features, setup instructions, and API documentation.

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [System Requirements](#system-requirements)
3. [Setup Instructions](#setup-instructions)
4. [AI Provider Configuration](#ai-provider-configuration)
5. [API Documentation](#api-documentation)
6. [Migration Guide](#migration-guide)
7. [Testing](#testing)
8. [Troubleshooting](#troubleshooting)

## Feature Overview

### 1. AI Chatbots (RAG-based)

Three specialized AI chatbots powered by Retrieval-Augmented Generation:

- **Help Assistant**: General system guidance and feature explanations
- **Manual Chatbot**: Technical documentation queries from uploaded manuals
- **Maintenance Assistant**: Maintenance advice and troubleshooting

**Key Features:**
- Semantic search over uploaded documents
- Streaming responses for real-time interaction
- Conversation history management
- Multi-provider support (OpenAI, Anthropic, Ollama)

### 2. Predictive Maintenance

Statistical analysis and machine learning for failure prediction:

- **MTBF Calculator**: Mean Time Between Failures analysis
- **Weibull Analysis**: Reliability modeling and life prediction
- **Trend Analysis**: Time-series analysis for degradation detection
- **Anomaly Detection**: Statistical and ML-based outlier detection

**Key Features:**
- Automatic calculation from maintenance records
- Remaining Useful Life (RUL) estimation
- Risk scoring and prioritization
- Failure probability forecasting

### 3. Sensor Monitoring

Real-time sensor data collection and monitoring:

- **Sensor Readings API**: CRUD operations for sensor data
- **Threshold Management**: Configurable alerts for sensor values
- **Anomaly Detection**: Automatic detection of unusual readings
- **Bulk Import**: CSV/JSON import for historical data

**Key Features:**
- Support for temperature, vibration, pressure, current, RPM, and custom sensors
- Automatic alert generation on threshold breach
- Statistical analysis of sensor data
- Time-series visualization data

### 4. Background Job Processing (BullMQ)

Asynchronous processing for intensive operations:

- **Document Processing**: RAG document ingestion queue
- **Prediction Jobs**: Async calculation of predictions
- **Alert Notifications**: Queue-based alert delivery

## System Requirements

### Minimum Requirements

- **Node.js**: 20.x or later
- **PostgreSQL**: 16 with pgvector extension
- **Redis**: 7.x (for BullMQ)
- **Memory**: 4GB RAM minimum, 8GB recommended
- **Storage**: 20GB available space

### Optional (for local AI)

- **Ollama**: Latest version
- **GPU**: NVIDIA GPU with CUDA support (for faster AI inference)
- **Memory**: Additional 8GB RAM for AI models

## Setup Instructions

### 1. Environment Setup

```bash
# Copy environment template
cp .env.phase2.example .env

# Edit .env with your values
nano .env
```

### 2. Database Setup

```bash
# Start PostgreSQL with pgvector
docker-compose up -d db

# Run migrations
cd backend
npx prisma migrate dev

# Seed initial data (optional)
npm run seed
```

### 3. Redis Setup

```bash
# Redis is included in docker-compose
docker-compose up -d redis
```

### 4. Install Dependencies

```bash
# Backend
cd backend
npm install

# Frontend
cd ../frontend
npm install
```

### 5. Build and Start

```bash
# Start all services
docker-compose up -d

# Or start individually
docker-compose up -d db redis
cd backend && npm run dev
cd frontend && npm run dev
```

## AI Provider Configuration

### Option 1: Ollama (Recommended for Development)

```bash
# Install Ollama
curl -fsSL https://ollama.com/install.sh | sh

# Pull models
ollama pull llama3.2
ollama pull nomic-embed-text

# Update .env
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
```

### Option 2: OpenAI

```bash
# Get API key from https://platform.openai.com/api-keys
# Update .env
AI_PROVIDER=openai
OPENAI_API_KEY=sk-your-api-key-here
```

### Option 3: Anthropic

```bash
# Note: Anthropic requires OpenAI for embeddings
# Get API key from https://console.anthropic.com/
# Update .env
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-your-api-key-here
OPENAI_API_KEY=sk-your-openai-key-for-embeddings
```

## API Documentation

### Sensor Readings

#### Create Sensor Reading
```http
POST /api/sensor-readings
Content-Type: application/json
Authorization: Bearer {token}

{
  "partId": "part-uuid",
  "sensorType": "TEMPERATURE",
  "value": 85.5,
  "unit": "°C",
  "metadata": { "location": "engine-room" }
}
```

#### List Sensor Readings
```http
GET /api/sensor-readings?partId={uuid}&sensorType=TEMPERATURE&limit=100
Authorization: Bearer {token}
```

#### Get Sensor History
```http
GET /api/sensor-readings/{partId}/history?limit=100
Authorization: Bearer {token}
```

#### Get Sensor Statistics
```http
GET /api/sensor-readings/{partId}/stats?sensorType=TEMPERATURE&period=24h
Authorization: Bearer {token}
```

#### Bulk Import
```http
POST /api/sensor-readings/bulk
Content-Type: application/json
Authorization: Bearer {token}

{
  "readings": [
    { "partId": "uuid", "sensorType": "TEMPERATURE", "value": 80, "unit": "°C" },
    { "partId": "uuid", "sensorType": "TEMPERATURE", "value": 82, "unit": "°C" }
  ]
}
```

### Sensor Thresholds

#### Set Threshold
```http
POST /api/sensor-thresholds
Content-Type: application/json
Authorization: Bearer {token}

{
  "partId": "part-uuid",
  "sensorType": "TEMPERATURE",
  "minValue": 20,
  "maxValue": 100,
  "warningThreshold": 90,
  "criticalThreshold": 95
}
```

#### Update Threshold
```http
PUT /api/sensor-thresholds/{thresholdId}
Content-Type: application/json
Authorization: Bearer {token}

{
  "warningThreshold": 88,
  "criticalThreshold": 93
}
```

### AI Chatbots

#### Send Message
```http
POST /api/ai/chat
Content-Type: application/json
Authorization: Bearer {token}

{
  "message": "How do I change the oil filter?",
  "chatbotType": "MANUAL",
  "conversationId": "conv-uuid",
  "enableRAG": true
}
```

#### Stream Response
```http
POST /api/ai/chat/stream
Content-Type: application/json
Authorization: Bearer {token}

{
  "message": "Explain preventive maintenance",
  "chatbotType": "MAINTENANCE"
}
```

#### Get Conversations
```http
GET /api/ai/conversations?chatbotType=HELP&limit=20
Authorization: Bearer {token}
```

### RAG Documents

#### Upload Document
```http
POST /api/documents
Content-Type: multipart/form-data
Authorization: Bearer {token}

file: <file-data>
fileType: MANUAL
facilityId: facility-uuid
```

#### Search Documents
```http
POST /api/ai/search
Content-Type: application/json
Authorization: Bearer {token}

{
  "query": "maintenance procedure for pump",
  "topK": 5,
  "similarityThreshold": 0.7
}
```

### Predictive Maintenance

#### Get Predictions
```http
GET /api/predictions/{partId}
Authorization: Bearer {token}
```

#### Run Analysis
```http
POST /api/predictions/analyze
Content-Type: application/json
Authorization: Bearer {token}

{
  "partIds": ["part-uuid-1", "part-uuid-2"],
  "analysisType": "WEIBULL"
}
```

## Migration Guide

### From Phase 1 to Phase 2

1. **Database Migration**
   ```bash
   cd backend
   npx prisma migrate dev --name phase2_features
   ```

2. **Enable pgvector Extension**
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ```

3. **Update Dependencies**
   ```bash
   cd backend
   npm install
   
   cd ../frontend
   npm install
   ```

4. **Configure AI Provider**
   - Copy `.env.phase2.example` to `.env`
   - Configure your AI provider settings
   - Test connection with `npm run test:ai`

5. **Start Redis**
   ```bash
   docker-compose up -d redis
   ```

6. **Restart Services**
   ```bash
   docker-compose up -d
   ```

## Testing

### Run All Tests
```bash
cd backend
npm test
```

### Run Specific Test Suite
```bash
# AI service tests
npm test -- src/services/ai/

# Prediction tests
npm test -- src/services/prediction/

# Sensor API tests
npm test -- src/routes/sensorReadings.test.ts

# Integration tests
npm test -- src/__tests__/phase2.integration.test.ts
```

### Run Build Verification
```bash
./scripts/verify-phase2.sh
```

## Troubleshooting

### Common Issues

#### 1. pgvector extension not found
```bash
# Ensure you're using the correct postgres image
docker-compose down
docker volume rm neryth_pgdata
docker-compose up -d db
```

#### 2. Redis connection failed
```bash
# Check Redis status
docker-compose ps redis
# Check logs
docker-compose logs redis
```

#### 3. AI provider connection failed
```bash
# Test Ollama connection
curl http://localhost:11434/api/tags

# Verify environment variables
cat .env | grep AI_PROVIDER
```

#### 4. Embeddings not generating
```bash
# Check AI provider health
npm run health:check

# Verify vector dimensions match
# OpenAI: 1536, Ollama nomic-embed-text: 768
```

#### 5. BullMQ jobs not processing
```bash
# Check worker logs
docker-compose logs worker

# Verify Redis connection in worker
```

### Performance Tuning

#### For Large Document Processing
```bash
# Increase worker concurrency
WORKER_CONCURRENCY=5

# Adjust batch size
BATCH_SIZE=50
```

#### For High Sensor Data Volume
```bash
# Use bulk import for historical data
# Enable compression in Redis
# Consider data retention policies
```

## Support

For issues and feature requests:
- GitHub Issues: [repository-url]/issues
- Documentation: https://docs.neryth.io
- Community Discord: [discord-invite]

## License

Proprietary - Neryth CMMS Platform
Copyright (c) 2024 Neryth
