/**
 * Sensor Simulator Tool for Neryth CMMS
 * Generates test sensor data with 3 scenarios: normal, degradation, failure
 *
 * Usage:
 *   npx ts-node src/tools/sensorSimulator.ts --config=./simulatorConfig.json
 *   npx ts-node src/tools/sensorSimulator.ts --scenario=degradation --partId=xxx --duration=3600
 */

import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import { URL } from 'url';

// ============================================
// Types & Interfaces
// ============================================

export type SensorType = 'TEMPERATURE' | 'VIBRATION' | 'PRESSURE' | 'HUMIDITY' | 'CURRENT' | 'RPM' | 'CUSTOM';
export type ScenarioType = 'normal' | 'degradation' | 'failure';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface SimulatorConfig {
    partId: string;
    sensorType: SensorType;
    normalMin: number;
    normalMax: number;
    unit: string;
    intervalMs: number;
    scenario: ScenarioType;
    apiUrl: string;
    authToken: string;
    maxSteps?: number; // Max readings to generate (undefined = infinite)
    logLevel?: LogLevel;
    metadata?: Record<string, unknown>;
}

export interface SimulatorProfile {
    name: string;
    description: string;
    configs: Partial<SimulatorConfig>[];
}

export interface EquipmentProfile {
    id: string;
    name: string;
    description: string;
    sensors: Partial<SimulatorConfig>[];
}

export interface SensorReadingPayload {
    partId: string;
    sensorType: SensorType;
    value: number;
    unit: string;
    recordedAt: string;
    source: 'API';
    metadata?: Record<string, unknown>;
}

export interface SimulationResult {
    step: number;
    timestamp: Date;
    value: number;
    sent: boolean;
    error?: string;
}

// ============================================
// Logger Utility
// ============================================

class Logger {
    private logLevel: LogLevel;
    private readonly levels: Record<LogLevel, number> = {
        debug: 0,
        info: 1,
        warn: 2,
        error: 3,
    };

    constructor(level: LogLevel = 'info') {
        this.logLevel = level;
    }

    private log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
        if (this.levels[level] >= this.levels[this.logLevel]) {
            const timestamp = new Date().toISOString();
            const metaStr = meta ? ` ${JSON.stringify(meta)}` : '';
            const output = `[${timestamp}] [${level.toUpperCase()}] ${message}${metaStr}`;

            if (level === 'error') {
                console.error(output);
            } else if (level === 'warn') {
                console.warn(output);
            } else {
                console.log(output);
            }
        }
    }

    debug(message: string, meta?: Record<string, unknown>): void {
        this.log('debug', message, meta);
    }

    info(message: string, meta?: Record<string, unknown>): void {
        this.log('info', message, meta);
    }

    warn(message: string, meta?: Record<string, unknown>): void {
        this.log('warn', message, meta);
    }

    error(message: string, meta?: Record<string, unknown>): void {
        this.log('error', message, meta);
    }
}

// ============================================
// HTTP Client
// ============================================

class HttpClient {
    private logger: Logger;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    async post(url: string, data: unknown, authToken: string): Promise<{ success: boolean; statusCode?: number; error?: string }> {
        return new Promise((resolve) => {
            const parsedUrl = new URL(url);
            const client = parsedUrl.protocol === 'https:' ? https : http;

            const postData = JSON.stringify(data);

            const options = {
                hostname: parsedUrl.hostname,
                port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
                path: parsedUrl.pathname + parsedUrl.search,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${authToken}`,
                    'Content-Length': Buffer.byteLength(postData),
                },
            };

            const req = client.request(options, (res) => {
                let responseData = '';

                res.on('data', (chunk) => {
                    responseData += chunk;
                });

                res.on('end', () => {
                    const success = res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300;

                    if (!success) {
                        this.logger.warn('HTTP request failed', {
                            statusCode: res.statusCode,
                            response: responseData.substring(0, 200),
                        });
                    }

                    resolve({
                        success,
                        statusCode: res.statusCode,
                        error: success ? undefined : `HTTP ${res.statusCode}: ${responseData}`,
                    });
                });
            });

            req.on('error', (error) => {
                this.logger.error('HTTP request error', { error: error.message });
                resolve({ success: false, error: error.message });
            });

            req.setTimeout(30000, () => {
                req.destroy();
                resolve({ success: false, error: 'Request timeout' });
            });

            req.write(postData);
            req.end();
        });
    }
}

// ============================================
// Sensor Simulator
// ============================================

export class SensorSimulator {
    private step = 0;
    private interval?: NodeJS.Timeout;
    private config: SimulatorConfig;
    private logger: Logger;
    private httpClient: HttpClient;
    private running = false;
    private results: SimulationResult[] = [];
    private startTime?: Date;

    constructor(config: SimulatorConfig) {
        this.config = config;
        this.logger = new Logger(config.logLevel || 'info');
        this.httpClient = new HttpClient(this.logger);
    }

    /**
     * Start the simulation
     */
    start(): void {
        if (this.running) {
            this.logger.warn('Simulation is already running');
            return;
        }

        this.running = true;
        this.startTime = new Date();
        this.step = 0;
        this.results = [];

        this.logger.info('Starting sensor simulation', {
            partId: this.config.partId,
            sensorType: this.config.sensorType,
            scenario: this.config.scenario,
            intervalMs: this.config.intervalMs,
            maxSteps: this.config.maxSteps || 'infinite',
        });

        this.interval = setInterval(async () => {
            await this.runStep();
        }, this.config.intervalMs);
    }

    /**
     * Stop the simulation
     */
    stop(): void {
        if (!this.running) {
            this.logger.warn('Simulation is not running');
            return;
        }

        this.running = false;

        if (this.interval) {
            clearInterval(this.interval);
            this.interval = undefined;
        }

        const duration = this.startTime
            ? Math.floor((Date.now() - this.startTime.getTime()) / 1000)
            : 0;

        this.logger.info('Simulation stopped', {
            totalSteps: this.step,
            durationSeconds: duration,
            successRate: this.calculateSuccessRate(),
        });
    }

    /**
     * Check if simulation is running
     */
    isRunning(): boolean {
        return this.running;
    }

    /**
     * Get simulation results
     */
    getResults(): SimulationResult[] {
        return [...this.results];
    }

    /**
     * Run a single simulation step
     */
    private async runStep(): Promise<void> {
        if (!this.running) return;

        // Check max steps
        if (this.config.maxSteps && this.step >= this.config.maxSteps) {
            this.logger.info('Max steps reached, stopping simulation');
            this.stop();
            return;
        }

        const currentStep = this.step++;
        const value = this.calculateValue(currentStep);
        const timestamp = new Date();

        this.logger.debug(`Step ${currentStep}: value=${value.toFixed(2)}${this.config.unit}`);

        const result = await this.sendReading(value, timestamp);
        this.results.push(result);

        // Log progress every 10 steps
        if (currentStep % 10 === 0) {
            this.logger.info(`Progress: ${currentStep} readings sent`, {
                successRate: this.calculateSuccessRate(),
            });
        }
    }

    /**
     * Calculate sensor value based on scenario
     */
    private calculateValue(step: number): number {
        const range = this.config.normalMax - this.config.normalMin;
        const base = this.config.normalMin + Math.random() * range;

        switch (this.config.scenario) {
            case 'normal':
                return this.addNoise(base, range * 0.05);

            case 'degradation': {
                // Gradual increase/decrease simulating wear
                // Linear degradation + exponential acceleration after 80% of steps
                const degradationFactor = step < 100
                    ? step * 0.01
                    : 1.0 + (step - 100) * 0.02;
                const degradedValue = base + (degradationFactor * range * 0.3);
                return this.addNoise(degradedValue, range * 0.03);
            }

            case 'failure': {
                // Sudden spike after specific threshold
                const failureThreshold = this.config.maxSteps
                    ? Math.floor(this.config.maxSteps * 0.6)
                    : 50;

                if (step > failureThreshold) {
                    // Dramatic increase simulating failure
                    const failureProgress = (step - failureThreshold) / 20;
                    const spikeMultiplier = 1.5 + failureProgress;
                    return this.addNoise(base * spikeMultiplier, range * 0.1);
                }
                return this.addNoise(base, range * 0.05);
            }

            default:
                return base;
        }
    }

    /**
     * Add random noise to a value
     */
    private addNoise(value: number, noiseMagnitude: number): number {
        const noise = (Math.random() - 0.5) * 2 * noiseMagnitude;
        return parseFloat((value + noise).toFixed(4));
    }

    /**
     * Send sensor reading to API
     */
    private async sendReading(value: number, timestamp: Date): Promise<SimulationResult> {
        const payload: SensorReadingPayload = {
            partId: this.config.partId,
            sensorType: this.config.sensorType,
            value,
            unit: this.config.unit,
            recordedAt: timestamp.toISOString(),
            source: 'API',
            metadata: {
                simulated: true,
                scenario: this.config.scenario,
                step: this.step - 1,
                ...(this.config.metadata || {}),
            },
        };

        const response = await this.httpClient.post(
            this.config.apiUrl,
            payload,
            this.config.authToken
        );

        if (!response.success) {
            this.logger.warn('Failed to send reading', {
                step: this.step - 1,
                error: response.error,
            });
        }

        return {
            step: this.step - 1,
            timestamp,
            value,
            sent: response.success,
            error: response.error,
        };
    }

    /**
     * Calculate success rate of sent readings
     */
    private calculateSuccessRate(): string {
        if (this.results.length === 0) return '0%';
        const successful = this.results.filter((r) => r.sent).length;
        return `${((successful / this.results.length) * 100).toFixed(1)}%`;
    }
}

// ============================================
// CLI Interface
// ============================================

function parseArgs(): Record<string, string> {
    const args: Record<string, string> = {};
    process.argv.slice(2).forEach((arg) => {
        if (arg.startsWith('--')) {
            const [key, value] = arg.substring(2).split('=');
            args[key] = value || 'true';
        }
    });
    return args;
}

function loadConfig(configPath: string): Partial<SimulatorConfig> {
    try {
        const fullPath = path.resolve(configPath);
        const content = fs.readFileSync(fullPath, 'utf-8');
        return JSON.parse(content);
    } catch (error) {
        console.error(`Failed to load config from ${configPath}:`, error);
        process.exit(1);
    }
}

function printUsage(): void {
    console.log(`
Sensor Simulator for Neryth CMMS

Usage:
  npx ts-node src/tools/sensorSimulator.ts [options]

Options:
  --config=<path>         Path to JSON config file
  --scenario=<type>       Simulation scenario: normal | degradation | failure
  --partId=<id>           Part ID to simulate
  --sensorType=<type>     TEMPERATURE | VIBRATION | PRESSURE | HUMIDITY | CURRENT | RPM
  --apiUrl=<url>          API endpoint URL
  --authToken=<token>     Authentication token
  --intervalMs=<ms>       Interval between readings (default: 5000)
  --maxSteps=<n>          Maximum readings to generate
  --duration=<seconds>    Run duration in seconds (alternative to maxSteps)
  --help                  Show this help message

Examples:
  # Run with config file
  npx ts-node src/tools/sensorSimulator.ts --config=./simulatorConfig.json

  # Run degradation scenario for 1 hour
  npx ts-node src/tools/sensorSimulator.ts \\
    --scenario=degradation \\
    --partId=123e4567-e89b-12d3-a456-426614174000 \\
    --sensorType=TEMPERATURE \\
    --apiUrl=http://localhost:3000/api/sensor-readings \\
    --authToken=your-token \\
    --duration=3600
`);
}

async function main(): Promise<void> {
    const args = parseArgs();

    if (args.help || Object.keys(args).length === 0) {
        printUsage();
        process.exit(0);
    }

    // Load config from file or build from args
    let config: SimulatorConfig;

    if (args.config) {
        const fileConfig = loadConfig(args.config);
        config = {
            partId: args.partId || fileConfig.partId || '',
            sensorType: (args.sensorType as SensorType) || fileConfig.sensorType || 'TEMPERATURE',
            normalMin: fileConfig.normalMin ?? 0,
            normalMax: fileConfig.normalMax ?? 100,
            unit: fileConfig.unit || 'units',
            intervalMs: parseInt(args.intervalMs) || fileConfig.intervalMs || 5000,
            scenario: (args.scenario as ScenarioType) || fileConfig.scenario || 'normal',
            apiUrl: args.apiUrl || fileConfig.apiUrl || 'http://localhost:3000/api/sensor-readings',
            authToken: args.authToken || fileConfig.authToken || '',
            maxSteps: args.duration
                ? Math.floor(parseInt(args.duration) * 1000 / (parseInt(args.intervalMs) || 5000))
                : (args.maxSteps ? parseInt(args.maxSteps) : fileConfig.maxSteps),
            logLevel: (args.logLevel as LogLevel) || fileConfig.logLevel || 'info',
            metadata: fileConfig.metadata,
        };
    } else {
        // Build config from command line args only
        config = {
            partId: args.partId || '',
            sensorType: (args.sensorType as SensorType) || 'TEMPERATURE',
            normalMin: parseFloat(args.normalMin) || 0,
            normalMax: parseFloat(args.normalMax) || 100,
            unit: args.unit || 'units',
            intervalMs: parseInt(args.intervalMs) || 5000,
            scenario: (args.scenario as ScenarioType) || 'normal',
            apiUrl: args.apiUrl || 'http://localhost:3000/api/sensor-readings',
            authToken: args.authToken || '',
            maxSteps: args.duration
                ? Math.floor(parseInt(args.duration) * 1000 / (parseInt(args.intervalMs) || 5000))
                : (args.maxSteps ? parseInt(args.maxSteps) : undefined),
            logLevel: (args.logLevel as LogLevel) || 'info',
        };
    }

    // Validate required fields
    if (!config.partId) {
        console.error('Error: partId is required');
        process.exit(1);
    }
    if (!config.authToken) {
        console.error('Error: authToken is required');
        process.exit(1);
    }

    // Create and start simulator
    const simulator = new SensorSimulator(config);

    // Handle graceful shutdown
    process.on('SIGINT', () => {
        console.log('\nReceived SIGINT, stopping simulation...');
        simulator.stop();
        process.exit(0);
    });

    process.on('SIGTERM', () => {
        console.log('\nReceived SIGTERM, stopping simulation...');
        simulator.stop();
        process.exit(0);
    });

    // Start simulation
    simulator.start();

    // Keep process alive until stopped or maxSteps reached
    const keepAlive = setInterval(() => {
        if (!simulator.isRunning()) {
            clearInterval(keepAlive);
        }
    }, 1000);
}

// Run main if called directly
if (require.main === module) {
    main().catch((error) => {
        console.error('Fatal error:', error);
        process.exit(1);
    });
}

export default SensorSimulator;
