import winston from 'winston';
import path from 'path';

const { combine, timestamp, printf, colorize, json, errors } = winston.format;

/**
 * Structured logger for the application.
 * - JSON format in production for log aggregation
 * - Colorized console output in development
 * - Includes tenantId, userId, requestId in every log line
 */

const devFormat = combine(
    colorize(),
    timestamp({ format: 'HH:mm:ss' }),
    errors({ stack: true }),
    printf(({ level, message, timestamp, tenantId, userId, requestId, ...meta }) => {
        const ctx = [
            tenantId ? `tenant:${tenantId}` : null,
            userId ? `user:${userId}` : null,
            requestId ? `req:${requestId}` : null,
        ].filter(Boolean).join(' ');
        
        const metaStr = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
        return `${timestamp} ${level}: ${ctx ? `[${ctx}] ` : ''}${message}${metaStr}`;
    })
);

const prodFormat = combine(
    timestamp(),
    errors({ stack: true }),
    json()
);

const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    defaultMeta: { service: 'ship-maintenance-api' },
    format: process.env.NODE_ENV === 'production' ? prodFormat : devFormat,
    transports: [
        new winston.transports.Console(),
    ],
});

// Add file transport in production
if (process.env.NODE_ENV === 'production') {
    const logDir = process.env.LOG_DIR || './logs';
    
    logger.add(new winston.transports.File({
        filename: path.join(logDir, 'error.log'),
        level: 'error',
        maxsize: 10 * 1024 * 1024, // 10MB
        maxFiles: 30,
    }));

    logger.add(new winston.transports.File({
        filename: path.join(logDir, 'combined.log'),
        maxsize: 10 * 1024 * 1024, // 10MB
        maxFiles: 30,
    }));
}

/**
 * Creates a child logger with request context.
 * Use in route handlers: const log = createRequestLogger(req);
 */
export function createRequestLogger(req: { tenantId?: string; user?: { id: string; companyId: string } }, requestId?: string) {
    return logger.child({
        tenantId: req.tenantId || req.user?.companyId,
        userId: req.user?.id,
        requestId,
    });
}

export default logger;
