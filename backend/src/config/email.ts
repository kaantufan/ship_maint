import nodemailer from 'nodemailer';
import logger from './logger';

/**
 * Email transport configuration.
 * Uses SMTP env vars. In dev mode (no SMTP_HOST), logs emails to console.
 * 
 * Required env vars for production:
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM
 * 
 * Optional:
 *   SMTP_SECURE (default: true for port 465, false otherwise)
 * 
 * Production: Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM
 * Recommended providers: Resend, SendGrid, AWS SES
 */

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;
// Three worst-case attempts plus 1s/2s backoff remain below the outbox's
// 60-second processing lease, preventing a second worker from reclaiming a
// credential email while the first transport is still active.
export const SMTP_OPERATION_TIMEOUT_MS = 5_000;

const isDevMode = !process.env.SMTP_HOST;

let transporter: nodemailer.Transporter;

if (isDevMode) {
    // Dev mode: use Ethereal test account or console logging
    logger.info('📧 Email: No SMTP_HOST configured — emails will be logged to console');
    transporter = nodemailer.createTransport({
        jsonTransport: true, // Returns email as JSON for logging
    });
} else {
    const port = parseInt(process.env.SMTP_PORT || '587', 10);
    transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: process.env.SMTP_SECURE === 'true' || port === 465,
        // Bound the real transport operation instead of racing the returned
        // Promise. A Promise.race timeout leaves Nodemailer running and can
        // produce a late reset email after application-side compensation.
        connectionTimeout: SMTP_OPERATION_TIMEOUT_MS,
        greetingTimeout: SMTP_OPERATION_TIMEOUT_MS,
        socketTimeout: SMTP_OPERATION_TIMEOUT_MS,
        dnsTimeout: SMTP_OPERATION_TIMEOUT_MS,
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
    });
    logger.info(`📧 Email: SMTP transport configured (${process.env.SMTP_HOST}:${port})`);
}

export const emailFrom = process.env.EMAIL_FROM || process.env.SMTP_FROM || 'Neryth <noreply@neryth.io>';

export async function sendMail(options: {
    to: string;
    subject: string;
    html: string;
    text?: string;
}): Promise<boolean> {
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const info = await transporter.sendMail({
                from: emailFrom,
                ...options,
            });

            if (isDevMode) {
                const parsed = JSON.parse(info.message);
                logger.info('📧 [DEV] Email sent:', {
                    to: parsed.to,
                    subject: parsed.subject,
                });
            } else {
                logger.info('📧 Email sent:', { to: options.to, subject: options.subject, messageId: info.messageId });
            }

            return true;
        } catch (error) {
            logger.error(`📧 Email send failed (attempt ${attempt}/${MAX_RETRIES}):`, {
                to: options.to, subject: options.subject, error,
            });

            if (attempt < MAX_RETRIES) {
                const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }

    logger.error('📧 Email send exhausted all retries:', { to: options.to, subject: options.subject });
    return false;
}

export { transporter, isDevMode };
