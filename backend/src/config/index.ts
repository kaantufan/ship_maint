import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

// Load .env file if exists (not required — Docker injects env vars directly)
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
    dotenv.config();
} else {
    console.log('ℹ️  No .env file found — using environment variables directly');
}

export const config = {
    // Server
    port: parseInt(process.env.PORT || '3001', 10),
    nodeEnv: process.env.NODE_ENV || 'development',

    // Database
    databaseUrl: process.env.DATABASE_URL || '',

    // JWT — No default fallback, must be set explicitly
    jwtSecret: process.env.JWT_SECRET || '',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',

    // File Upload
    uploadDir: process.env.UPLOAD_DIR || './uploads',
    maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '10485760', 10), // 10MB default

    // App / Domain
    appUrl: process.env.APP_URL || 'http://localhost:5173',
    appDomain: process.env.APP_DOMAIN || '', // e.g. "yourdomain.com" — empty = skip subdomain resolution
    allowedOrigins: process.env.ALLOWED_ORIGINS || '',

    // Allowed file types
    allowedFileTypes: [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]
};

// Validate required config
export function validateConfig(): void {
    if (!config.databaseUrl) {
        throw new Error('DATABASE_URL is required. Set it as an environment variable.');
    }

    if (!config.jwtSecret) {
        throw new Error('JWT_SECRET is required. Generate one with: openssl rand -hex 32');
    }

    if (config.jwtSecret.length < 16) {
        throw new Error('JWT_SECRET must be at least 16 characters long.');
    }
}
