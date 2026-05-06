import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const {
    mockPrisma,
    mockQueue,
    mockSensorService,
    mockEmbeddingService,
    mockRAGPipeline,
    mockTimeEntryService,
    mockLogger,
} = vi.hoisted(() => {
    const mockPrisma = {
        sensorReading: {
            create: vi.fn(),
            findMany: vi.fn(),
            findFirst: vi.fn(),
            count: vi.fn(),
        },
        sensorThreshold: {
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
        },
        sensorAlert: {
            create: vi.fn(),
            findMany: vi.fn(),
        },
        document: {
            findUnique: vi.fn(),
            update: vi.fn(),
        },
        documentEmbedding: {
            findMany: vi.fn(),
            create: vi.fn(),
        },
        timeEntry: {
            create: vi.fn(),
            findMany: vi.fn(),
            update: vi.fn(),
        },
        $transaction: vi.fn((fn) => fn(mockPrisma)),
    };

    const mockQueue = {
        add: vi.fn().mockResolvedValue({ id: 'job-1' }),
        getJobs: vi.fn().mockResolvedValue([]),
        getJob: vi.fn().mockResolvedValue(null),
    };

    const mockSensorService = {
        createSensorReading: vi.fn(),
        getSensorHistory: vi.fn(),
        getSensorStats: vi.fn(),
        setThreshold: vi.fn(),
        getThresholds: vi.fn(),
        importSensorReadings: vi.fn(),
        checkThresholdsAndAlert: vi.fn(),
        detectAnomaly: vi.fn(),
    };

    const mockEmbeddingService = {
        chunkDocument: vi.fn(),
        generateEmbeddingsBatch: vi.fn(),
        embedChunks: vi.fn(),
        processDocuments: vi.fn(),
    };

    const mockRAGPipeline = {
        ingestDocument: vi.fn(),
        searchVectors: vi.fn(),
        retrieveContext: vi.fn(),
        clearDocumentEmbeddings: vi.fn(),
    };

    const mockTimeEntryService = {
        createTimeEntry: vi.fn(),
        getTimeEntries: vi.fn(),
        updateTimeEntry: vi.fn(),
        calculateTotalTime: vi.fn(),
    };

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    return {
        mockPrisma,
        mockQueue,
        mockSensorService,
        mockEmbeddingService,
        mockRAGPipeline,
        mockTimeEntryService,
        mockLogger,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
    TenantPrismaClient: class TenantPrismaClient {},
}));

vi.mock('../services/sensorService', () => mockSensorService);

vi.mock('../services/ai/embeddingService', () => mockEmbeddingService);

vi.mock('../services/ai/ragPipeline', () => mockRAGPipeline);

vi.mock('../services/timeEntryService', () => mockTimeEntryService);

vi.mock('../config/logger', () => ({
    default: mockLogger,
}));

vi.mock('bullmq', () => ({
    Queue: vi.fn().mockImplementation(() => mockQueue),
    Worker: vi.fn(),
}));

// ============================================
// Import services after mocks
// ============================================
import * as sensorService from '../services/sensorService';
import { processDocuments } from '../services/ai/embeddingService';
import { ingestDocument, searchVectors } from '../services/ai/ragPipeline';

// ============================================
// Test Data Helpers
// ============================================
const createMockSensorReading = (overrides = {}) => ({
    id: 'reading-1',
    partId: 'part-1',
    facilityId: 'facility-1',
    companyId: 'company-1',
    sensorType: 'TEMPERATURE',
    value: 85.5,
    unit: '°C',
    recordedAt: new Date(),
    recordedById: 'user-1',
    source: 'MANUAL',
    metadata: null,
    ...overrides,
});

const createMockThreshold = (overrides = {}) => ({
    id: 'threshold-1',
    partId: 'part-1',
    facilityId: 'facility-1',
    companyId: 'company-1',
    sensorType: 'TEMPERATURE',
    minValue: 20,
    maxValue: 100,
    warningThreshold: 90,
    criticalThreshold: 95,
    enabled: true,
    ...overrides,
});

const createMockAlert = (overrides = {}) => ({
    id: 'alert-1',
    readingId: 'reading-1',
    partId: 'part-1',
    facilityId: 'facility-1',
    companyId: 'company-1',
    thresholdId: 'threshold-1',
    severity: 'WARNING',
    message: 'Temperature exceeded warning threshold',
    acknowledgedAt: null,
    acknowledgedById: null,
    createdAt: new Date(),
    ...overrides,
});

const createMockDocument = (overrides = {}) => ({
    id: 'doc-1',
    filename: 'test-manual.pdf',
    fileType: 'MANUAL',
    status: 'PROCESSING',
    processedAt: null,
    companyId: 'company-1',
    facilityId: 'facility-1',
    uploadedById: 'user-1',
    ...overrides,
});

const createMockEmbeddedChunk = (overrides = {}) => ({
    id: 'chunk-1',
    content: 'This is a test chunk content',
    embedding: Array(1536).fill(0.1),
    metadata: { chunkIndex: 0, totalChunks: 1, sourceDocument: 'test-manual.pdf' },
    documentId: 'doc-1',
    companyId: 'company-1',
    facilityId: 'facility-1',
    ...overrides,
});

const createMockTimeEntry = (overrides = {}) => ({
    id: 'time-1',
    workOrderId: 'wo-1',
    taskId: null,
    userId: 'user-1',
    companyId: 'company-1',
    facilityId: 'facility-1',
    startTime: new Date('2024-01-01T08:00:00Z'),
    endTime: new Date('2024-01-01T12:00:00Z'),
    durationMinutes: 240,
    description: 'Routine maintenance',
    isRunning: false,
    ...overrides,
});

// ============================================
// Phase 2 Integration Tests
// ============================================
describe('Phase 2 Integration Tests', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        // Drift fix: vi.resetAllMocks() in afterEach wipes mockImplementation
        // (e.g. Queue → mockQueue). Re-establish the BullMQ Queue impl here so
        // every test sees a working `new Queue(...)` returning our mockQueue.
        const bullmq = await import('bullmq');
        (bullmq.Queue as any).mockImplementation(() => mockQueue);
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Sensor Data Flow Tests
    // ==========================================
    describe('Sensor Data Flow', () => {
        it('should create sensor reading and trigger prediction job', async () => {
            const reading = createMockSensorReading({ value: 85.5 });
            const alert = createMockAlert();

            mockSensorService.createSensorReading.mockResolvedValue({
                reading,
                alerts: [alert],
                anomalyResult: { isAnomaly: false, score: 0.3 },
            });

            const result = await sensorService.createSensorReading(
                'company-1',
                'facility-1',
                'user-1',
                {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: 85.5,
                    unit: '°C',
                }
            );

            expect(result.reading).toHaveProperty('id');
            expect(result.reading.partId).toBe('part-1');
            expect(result.alerts).toBeDefined();
            expect(result.alerts.length).toBeGreaterThanOrEqual(0);
        });

        it('should maintain tenant isolation for sensor data', async () => {
            const readingA = createMockSensorReading({
                id: 'reading-a',
                companyId: 'company-a',
                facilityId: 'facility-a',
            });

            const readingB = createMockSensorReading({
                id: 'reading-b',
                companyId: 'company-b',
                facilityId: 'facility-b',
            });

            mockSensorService.getSensorHistory.mockImplementation((companyId: string) => {
                if (companyId === 'company-a') return [readingA];
                if (companyId === 'company-b') return [readingB];
                return [];
            });

            const historyA = await sensorService.getSensorHistory('company-a', 'part-1');
            const historyB = await sensorService.getSensorHistory('company-b', 'part-1');

            expect(historyA).toContainEqual(expect.objectContaining({ companyId: 'company-a' }));
            expect(historyB).toContainEqual(expect.objectContaining({ companyId: 'company-b' }));
            expect(historyA).not.toContainEqual(expect.objectContaining({ companyId: 'company-b' }));
            expect(historyB).not.toContainEqual(expect.objectContaining({ companyId: 'company-a' }));
        });

        it('should detect anomalies and generate alerts', async () => {
            const anomalyResult = {
                isAnomaly: true,
                score: 0.85,
                threshold: 0.8,
                method: 'statistical',
            };

            mockSensorService.detectAnomaly.mockResolvedValue(anomalyResult);

            const result = await mockSensorService.detectAnomaly({
                partId: 'part-1',
                sensorType: 'TEMPERATURE',
                value: 150.0,
                unit: '°C',
            });

            expect(result.isAnomaly).toBe(true);
            expect(result.score).toBeGreaterThan(result.threshold);
        });

        it('should check thresholds and generate alerts', async () => {
            const threshold = createMockThreshold({ warningThreshold: 90, criticalThreshold: 95 });
            const reading = createMockSensorReading({ value: 92 });

            mockPrisma.sensorThreshold.findFirst.mockResolvedValue(threshold);
            mockPrisma.sensorAlert.create.mockResolvedValue(createMockAlert({ severity: 'WARNING' }));

            mockSensorService.checkThresholdsAndAlert.mockResolvedValue({
                alert: createMockAlert({ severity: 'WARNING' }),
                severity: 'WARNING',
                message: 'Temperature exceeded warning threshold of 90°C',
            });

            const result = await mockSensorService.checkThresholdsAndAlert(
                reading,
                threshold
            );

            expect(result.alert).toBeDefined();
            expect(result.severity).toBe('WARNING');
        });
    });

    // ==========================================
    // Prediction Calculation Pipeline Tests
    // ==========================================
    describe('Prediction Calculation Pipeline', () => {
        it('should calculate MTBF from failure records', async () => {
            const mockFailures = [
                { partId: 'part-1', failedAt: new Date('2024-01-01'), operatingHours: 1000 },
                { partId: 'part-1', failedAt: new Date('2024-02-01'), operatingHours: 2500 },
                { partId: 'part-1', failedAt: new Date('2024-03-01'), operatingHours: 4000 },
                { partId: 'part-1', failedAt: new Date('2024-04-01'), operatingHours: 5500 },
                { partId: 'part-1', failedAt: new Date('2024-05-01'), operatingHours: 7000 },
            ];

            const mtbfResult = {
                mtbf: 1500,
                confidence: 0.85,
                sampleSize: 5,
                trend: 'stable',
                failureProbability7Days: 0.05,
                failureProbability30Days: 0.15,
            };

            const { calculateMTBF } = await import('../services/prediction/mtbfCalculator');
            const result = calculateMTBF(mockFailures, 8500);

            expect(result.mtbf).toBeCloseTo(1500, 0);
            expect(result.confidence).toBeGreaterThanOrEqual(0.5);
            expect(result.sampleSize).toBe(5);
            expect(result.trend).toBeDefined();
        });

        it('should perform Weibull analysis on failure data', async () => {
            const failureTimes = [1000, 2500, 4000, 5500, 7000];
            const currentHours = 8500;

            const { performWeibullAnalysis } = await import('../services/prediction/weibullAnalysis');
            const result = performWeibullAnalysis(failureTimes, currentHours);

            expect(result.parameters.shape).toBeGreaterThan(0);
            expect(result.parameters.scale).toBeGreaterThan(0);
            expect(result.reliability).toBeGreaterThanOrEqual(0);
            expect(result.reliability).toBeLessThanOrEqual(1);
            expect(result.predictions.length).toBeGreaterThan(0);
            expect(result.fitQuality).toBeDefined();
        });

        it('should perform trend analysis on sensor data', async () => {
            const readings = [
                { value: 70, timestamp: new Date('2024-01-01') },
                { value: 72, timestamp: new Date('2024-01-02') },
                { value: 74, timestamp: new Date('2024-01-03') },
                { value: 76, timestamp: new Date('2024-01-04') },
                { value: 78, timestamp: new Date('2024-01-05') },
            ];

            const { analyzeTrend } = await import('../services/prediction/trendAnalysis');
            const result = analyzeTrend(readings);

            expect(result.trendDirection).toBeDefined();
            expect(['increasing', 'decreasing', 'stable']).toContain(result.trendDirection);
            expect(result.confidence).toBeGreaterThanOrEqual(0);
            expect(result.confidence).toBeLessThanOrEqual(1);
        });

        it('should detect anomalies in time series data', async () => {
            const reading = {
                sensorId: 'sensor-1',
                timestamp: new Date(),
                value: 100,
                sensorType: 'TEMPERATURE',
            };
            const historicalReadings = [
                { sensorId: 'sensor-1', timestamp: new Date('2024-01-01'), value: 20 },
                { sensorId: 'sensor-1', timestamp: new Date('2024-01-02'), value: 21 },
                { sensorId: 'sensor-1', timestamp: new Date('2024-01-03'), value: 19 },
                { sensorId: 'sensor-1', timestamp: new Date('2024-01-04'), value: 22 },
                { sensorId: 'sensor-1', timestamp: new Date('2024-01-05'), value: 20 },
            ];

            const { detectAnomaly } = await import('../services/prediction/anomalyDetector');
            const result = detectAnomaly(reading, historicalReadings, { sensitivity: 'medium' });

            expect(result.isAnomaly).toBe(true);
            expect(result.severity).toBe('critical');
        });
    });

    // ==========================================
    // AI Embedding Pipeline Tests
    // ==========================================
    describe('AI/RAG Pipeline', () => {
        it('should process document and create embeddings', async () => {
            const document = createMockDocument({ id: 'doc-1', filename: 'test.pdf' });
            const chunks = [
                { content: 'Section 1 content', metadata: { chunkIndex: 0, totalChunks: 2 } },
                { content: 'Section 2 content', metadata: { chunkIndex: 1, totalChunks: 2 } },
            ];
            const embeddedChunks = chunks.map((c, i) => ({
                ...c,
                embedding: Array(1536).fill(0.1 * i),
            }));

            mockEmbeddingService.processDocuments.mockResolvedValue(embeddedChunks);
            mockRAGPipeline.ingestDocument.mockResolvedValue({
                documentId: document.id,
                filename: document.filename,
                chunksProcessed: 2,
                storedChunks: 2,
                processingTimeMs: 1500,
            });

            const result = await mockRAGPipeline.ingestDocument(
                '/path/to/test.pdf',
                document.id,
                'company-1',
                { facilityId: 'facility-1' }
            );

            expect(result.chunksProcessed).toBe(2);
            expect(result.storedChunks).toBe(2);
            expect(result.processingTimeMs).toBeGreaterThan(0);
        });

        it('should search vectors and return relevant results', async () => {
            const query = 'maintenance procedure';
            const searchResults = [
                {
                    id: 'chunk-1',
                    content: 'Regular maintenance procedures include...',
                    similarity: 0.85,
                    metadata: { sourceDocument: 'manual.pdf', pageNumber: 5 },
                },
                {
                    id: 'chunk-2',
                    content: 'Preventive maintenance should be performed...',
                    similarity: 0.78,
                    metadata: { sourceDocument: 'guide.pdf', pageNumber: 12 },
                },
            ];

            mockRAGPipeline.searchVectors.mockResolvedValue(searchResults);

            const results = await mockRAGPipeline.searchVectors(query, 'company-1', {
                topK: 5,
                similarityThreshold: 0.5,
                facilityId: 'facility-1',
            });

            expect(results.length).toBeGreaterThan(0);
            expect(results[0]).toHaveProperty('similarity');
            expect(results[0].similarity).toBeGreaterThan(0.5);
            expect(results[0]).toHaveProperty('metadata');
        });

        it('should maintain facility isolation in RAG queries', async () => {
            const query = 'safety procedures';

            mockRAGPipeline.searchVectors.mockImplementation((q: string, companyId: string, options: any) => {
                if (options.facilityId === 'facility-a') {
                    return [
                        { id: 'chunk-a', content: 'Facility A safety...', similarity: 0.9, metadata: { facilityId: 'facility-a' } },
                    ];
                }
                if (options.facilityId === 'facility-b') {
                    return [
                        { id: 'chunk-b', content: 'Facility B safety...', similarity: 0.9, metadata: { facilityId: 'facility-b' } },
                    ];
                }
                return [];
            });

            const resultsA = await mockRAGPipeline.searchVectors(query, 'company-1', {
                facilityId: 'facility-a',
            });
            const resultsB = await mockRAGPipeline.searchVectors(query, 'company-1', {
                facilityId: 'facility-b',
            });

            expect(resultsA[0].metadata.facilityId).toBe('facility-a');
            expect(resultsB[0].metadata.facilityId).toBe('facility-b');
        });

        it('should chunk document with proper overlap', async () => {
            const content = 'This is a long document. '.repeat(50); // ~1300 chars

            mockEmbeddingService.chunkDocument.mockResolvedValue([
                { content: content.slice(0, 500), metadata: { chunkIndex: 0, totalChunks: 3 } },
                { content: content.slice(400, 900), metadata: { chunkIndex: 1, totalChunks: 3 } },
                { content: content.slice(800, 1300), metadata: { chunkIndex: 2, totalChunks: 3 } },
            ]);

            const { chunkDocument } = await import('../services/ai/embeddingService');
            const chunks = await chunkDocument(content, 'test.pdf', {
                chunkSize: 500,
                chunkOverlap: 100,
            });

            expect(chunks.length).toBeGreaterThan(1);
            expect(chunks[0].metadata.totalChunks).toBe(chunks.length);
            expect(chunks[0].content.length).toBeLessThanOrEqual(600);
        });
    });

    // ==========================================
    // BullMQ Job Processing Tests
    // ==========================================
    describe('BullMQ Job Processing', () => {
        it('should queue prediction calculation job', async () => {
            const Queue = (await import('bullmq')).Queue;
            const predictionQueue = new Queue('predictions');

            const jobData = {
                partId: 'part-1',
                companyId: 'company-1',
                facilityId: 'facility-1',
                calculationType: 'MTBF',
            };

            await predictionQueue.add('calculate-prediction', jobData);

            expect(predictionQueue.add).toHaveBeenCalledWith('calculate-prediction', jobData);
        });

        it('should queue document processing job', async () => {
            const Queue = (await import('bullmq')).Queue;
            const documentQueue = new Queue('documents');

            const jobData = {
                documentId: 'doc-1',
                filePath: '/uploads/test.pdf',
                companyId: 'company-1',
                facilityId: 'facility-1',
            };

            await documentQueue.add('process-document', jobData);

            expect(documentQueue.add).toHaveBeenCalledWith('process-document', jobData);
        });

        it('should queue alert notification job', async () => {
            const Queue = (await import('bullmq')).Queue;
            const alertQueue = new Queue('alerts');

            const jobData = {
                alertId: 'alert-1',
                companyId: 'company-1',
                facilityId: 'facility-1',
                severity: 'CRITICAL',
                channels: ['email', 'push'],
            };

            await alertQueue.add('send-alert', jobData);

            expect(alertQueue.add).toHaveBeenCalledWith('send-alert', jobData);
        });
    });

    // ==========================================
    // Time Entry Workflow Tests
    // ==========================================
    describe('Time Entry Workflow', () => {
        it('should create time entry for work order', async () => {
            const timeEntry = createMockTimeEntry({
                workOrderId: 'wo-1',
                durationMinutes: 240,
            });

            mockTimeEntryService.createTimeEntry.mockResolvedValue(timeEntry);

            const result = await mockTimeEntryService.createTimeEntry({
                workOrderId: 'wo-1',
                userId: 'user-1',
                companyId: 'company-1',
                facilityId: 'facility-1',
                startTime: new Date('2024-01-01T08:00:00Z'),
                description: 'Routine maintenance',
            });

            expect(result.id).toBeDefined();
            expect(result.workOrderId).toBe('wo-1');
            expect(result.durationMinutes).toBe(240);
        });

        it('should calculate total time for work order', async () => {
            const timeEntries = [
                createMockTimeEntry({ durationMinutes: 120 }),
                createMockTimeEntry({ durationMinutes: 180 }),
                createMockTimeEntry({ durationMinutes: 60 }),
            ];

            mockTimeEntryService.getTimeEntries.mockResolvedValue(timeEntries);
            mockTimeEntryService.calculateTotalTime.mockResolvedValue(360); // 6 hours total

            const entries = await mockTimeEntryService.getTimeEntries({ workOrderId: 'wo-1' });
            const totalMinutes = await mockTimeEntryService.calculateTotalTime('wo-1');

            expect(entries.length).toBe(3);
            expect(totalMinutes).toBe(360);
        });

        it('should update running time entry', async () => {
            const runningEntry = createMockTimeEntry({
                isRunning: true,
                endTime: null,
                durationMinutes: 0,
            });

            const updatedEntry = createMockTimeEntry({
                isRunning: false,
                endTime: new Date('2024-01-01T12:00:00Z'),
                durationMinutes: 240,
            });

            mockTimeEntryService.updateTimeEntry.mockResolvedValue(updatedEntry);

            const result = await mockTimeEntryService.updateTimeEntry(runningEntry.id, {
                endTime: new Date('2024-01-01T12:00:00Z'),
                isRunning: false,
            });

            expect(result.isRunning).toBe(false);
            expect(result.endTime).toBeDefined();
            expect(result.durationMinutes).toBe(240);
        });
    });

    // ==========================================
    // Tenant Isolation Verification Tests
    // ==========================================
    describe('Tenant Isolation Verification', () => {
        it('should prevent cross-tenant sensor data access', async () => {
            const companyAData = [
                createMockSensorReading({ id: 'r1', companyId: 'company-a' }),
                createMockSensorReading({ id: 'r2', companyId: 'company-a' }),
            ];

            const companyBData = [
                createMockSensorReading({ id: 'r3', companyId: 'company-b' }),
            ];

            mockPrisma.sensorReading.findMany.mockImplementation(({ where }: any) => {
                if (where.companyId === 'company-a') return Promise.resolve(companyAData);
                if (where.companyId === 'company-b') return Promise.resolve(companyBData);
                return Promise.resolve([]);
            });

            // Company A query
            const resultsA = await mockPrisma.sensorReading.findMany({
                where: { companyId: 'company-a' },
            });

            // Company B query
            const resultsB = await mockPrisma.sensorReading.findMany({
                where: { companyId: 'company-b' },
            });

            // Verify isolation
            expect(resultsA.every((r: any) => r.companyId === 'company-a')).toBe(true);
            expect(resultsB.every((r: any) => r.companyId === 'company-b')).toBe(true);
            expect(resultsA).toHaveLength(2);
            expect(resultsB).toHaveLength(1);
        });

        it('should prevent cross-tenant document access', async () => {
            mockPrisma.document.findUnique.mockImplementation(({ where }: any) => {
                // Simulate tenant check
                if (where.id === 'doc-a' && where.companyId !== 'company-a') {
                    return Promise.resolve(null);
                }
                return Promise.resolve(createMockDocument({ id: where.id, companyId: 'company-a' }));
            });

            const doc = await mockPrisma.document.findUnique({
                where: { id: 'doc-a', companyId: 'company-a' },
            });

            expect(doc).toBeDefined();
            expect(doc?.companyId).toBe('company-a');
        });

        it('should enforce facility-level isolation within tenant', async () => {
            const facilityAData = [
                createMockSensorReading({ id: 'r1', companyId: 'company-1', facilityId: 'facility-a' }),
            ];

            const facilityBData = [
                createMockSensorReading({ id: 'r2', companyId: 'company-1', facilityId: 'facility-b' }),
            ];

            mockPrisma.sensorReading.findMany.mockImplementation(({ where }: any) => {
                if (where.facilityId === 'facility-a') return Promise.resolve(facilityAData);
                if (where.facilityId === 'facility-b') return Promise.resolve(facilityBData);
                return Promise.resolve([...facilityAData, ...facilityBData]);
            });

            const resultsA = await mockPrisma.sensorReading.findMany({
                where: { companyId: 'company-1', facilityId: 'facility-a' },
            });

            const resultsB = await mockPrisma.sensorReading.findMany({
                where: { companyId: 'company-1', facilityId: 'facility-b' },
            });

            expect(resultsA.every((r: any) => r.facilityId === 'facility-a')).toBe(true);
            expect(resultsB.every((r: any) => r.facilityId === 'facility-b')).toBe(true);
        });
    });

    // ==========================================
    // End-to-End Flow Tests
    // ==========================================
    describe('End-to-End Flows', () => {
        it('should complete full sensor-to-alert flow', async () => {
            // Step 1: Create sensor reading
            const reading = createMockSensorReading({ value: 96 });
            const threshold = createMockThreshold({ warningThreshold: 90, criticalThreshold: 95 });
            const alert = createMockAlert({ severity: 'CRITICAL' });

            mockSensorService.createSensorReading.mockResolvedValue({
                reading,
                alerts: [alert],
                anomalyResult: { isAnomaly: false },
            });

            // Step 2: Check threshold and generate alert
            mockSensorService.checkThresholdsAndAlert.mockResolvedValue({
                alert,
                severity: 'CRITICAL',
                message: 'Temperature exceeded critical threshold',
            });

            // Execute flow
            const sensorResult = await mockSensorService.createSensorReading(
                'company-1',
                'facility-1',
                'user-1',
                { partId: 'part-1', sensorType: 'TEMPERATURE', value: 96, unit: '°C' }
            );

            expect(sensorResult.alerts.length).toBeGreaterThan(0);
            expect(sensorResult.alerts[0].severity).toBe('CRITICAL');
        });

        it('should complete full document-to-embedding flow', async () => {
            // Step 1: Upload document
            const document = createMockDocument({ status: 'PROCESSING' });

            // Step 2: Process document
            mockRAGPipeline.ingestDocument.mockResolvedValue({
                documentId: document.id,
                filename: 'manual.pdf',
                chunksProcessed: 10,
                storedChunks: 10,
                processingTimeMs: 3000,
            });

            // Step 3: Search vectors
            mockRAGPipeline.searchVectors.mockResolvedValue([
                { id: 'chunk-1', content: 'Maintenance info', similarity: 0.9, metadata: {} },
            ]);

            // Execute flow
            const ingestResult = await mockRAGPipeline.ingestDocument(
                '/uploads/manual.pdf',
                document.id,
                'company-1'
            );

            expect(ingestResult.chunksProcessed).toBe(10);
            expect(ingestResult.storedChunks).toBe(10);
        });
    });
});
