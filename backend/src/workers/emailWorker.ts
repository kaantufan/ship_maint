import { Job, UnrecoverableError, Worker } from 'bullmq';
import { queueConnection, type EmailJobData, QUEUE_NAMES } from '../queues';
import {
    EmailSubmissionError,
    sendMail,
    type EmailSubmissionResult,
} from '../config/email';
import {
    renderEmailTemplate as renderRegisteredEmailTemplate,
    type EmailTemplateId,
    type EmailTemplateResult,
} from '../templates/emailTemplates';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';
import { safeEmailDomain, safeEmailErrorMetadata } from '../utils/emailSafety';

const WORKER_CONFIG = {
    concurrency: getWorkerConcurrency('email'),
    limiter: {
        max: Number.parseInt(process.env.EMAIL_WORKER_RATE_MAX || '50', 10),
        duration: Number.parseInt(process.env.EMAIL_WORKER_RATE_DURATION || '60000', 10),
    },
};

const domainRateLimits = new Map<string, { count: number; resetTime: number }>();
const MAX_EMAILS_PER_DOMAIN_PER_HOUR = 30;
const APP_NAME = process.env.APP_NAME || 'Neryth';
const APP_URL = process.env.APP_URL || 'http://localhost:5173';

const WORKER_TEMPLATE_IDS: Readonly<Record<string, EmailTemplateId>> = {
    verification: 'EMAIL_VERIFICATION',
    welcome: 'WELCOME',
    'password-reset': 'PASSWORD_RESET',
    'work-order-assigned': 'WO_ASSIGNED',
    'work-order-completed': 'WO_COMPLETED',
    'work-order-overdue': 'WO_OVERDUE',
    'sla-warning': 'SLA_WARNING',
    'sla-breach': 'SLA_BREACH',
    'certificate-expiring': 'CERTIFICATE_EXPIRING',
    'certificate-expired': 'CERTIFICATE_EXPIRED',
    'low-stock': 'LOW_STOCK',
    'stock-out': 'STOCK_OUT',
    'maintenance-due': 'MAINTENANCE_REMINDER',
    'maintenance-overdue': 'MAINTENANCE_OVERDUE',
    'maintenance-approved': 'MAINTENANCE_APPROVED',
    'maintenance-rejected': 'MAINTENANCE_REJECTED',
    'running-hours-due': 'RUNNING_HOURS_DUE',
    'running-hours-overdue': 'RUNNING_HOURS_OVERDUE',
    'survey-due': 'SURVEY_DUE',
    'survey-overdue': 'SURVEY_OVERDUE',
    'scheduled-report': 'SCHEDULED_REPORT',
    'counter-threshold': 'COUNTER_THRESHOLD',
    'system-alert': 'SYSTEM_ALERT',
};

interface EmailWorkerResult extends EmailSubmissionResult {
    templateName: string;
    submittedAt: Date;
}

function recipientDomain(email: string): string | undefined {
    return safeEmailDomain(email);
}

function checkDomainRateLimit(email: string): boolean {
    const domain = recipientDomain(email);
    if (!domain) return false;

    const now = Date.now();
    const limit = domainRateLimits.get(domain);
    if (!limit || now > limit.resetTime) {
        domainRateLimits.set(domain, { count: 1, resetTime: now + 60 * 60 * 1000 });
        return true;
    }
    if (limit.count >= MAX_EMAILS_PER_DOMAIN_PER_HOUR) return false;
    limit.count += 1;
    return true;
}

function renderEmailTemplate(
    templateName: string,
    templateData: Record<string, unknown>,
): EmailTemplateResult | null {
    const templateId = WORKER_TEMPLATE_IDS[templateName];
    if (!templateId) return null;
    const normalizedData: Record<string, unknown> = { ...templateData };
    if (templateName === 'verification') {
        normalizedData.userName = templateData.userName ?? templateData.name;
        normalizedData.expiresIn = templateData.expiresIn ?? '24 hours';
        if (typeof templateData.token === 'string' && templateData.token.length > 0) {
            normalizedData.verificationUrl = `${APP_URL}/verify-email?token=${encodeURIComponent(templateData.token)}`;
            delete normalizedData.token;
            delete normalizedData.code;
        }
    } else if (templateName === 'welcome') {
        normalizedData.userName = templateData.userName ?? templateData.name;
        normalizedData.companyName = templateData.companyName ?? APP_NAME;
        normalizedData.loginUrl = templateData.loginUrl ?? `${APP_URL}/login`;
    } else if (templateName === 'password-reset') {
        normalizedData.userName = templateData.userName ?? templateData.name;
        normalizedData.resetUrl = templateData.resetUrl
            ?? `${APP_URL}/reset-password?token=${String(templateData.resetToken ?? '')}`;
        normalizedData.expiresIn = templateData.expiresIn ?? '1 hour';
    } else if (templateName === 'work-order-assigned') {
        normalizedData.userName = templateData.userName ?? templateData.name;
    }
    return renderRegisteredEmailTemplate(templateId, normalizedData);
}

function renderJob(jobData: EmailJobData): EmailTemplateResult {
    if (jobData.templateName === 'custom') {
        const { subject, html, text } = jobData.templateData;
        if (typeof html !== 'string') {
            throw new UnrecoverableError('EMAIL_TEMPLATE_INVALID');
        }
        return {
            subject: jobData.subject || (typeof subject === 'string' ? subject : 'No Subject'),
            html,
            text: typeof text === 'string' ? text : '',
        };
    }

    const rendered = renderEmailTemplate(jobData.templateName, jobData.templateData);
    if (!rendered) {
        throw new UnrecoverableError('EMAIL_TEMPLATE_UNKNOWN');
    }
    return rendered;
}

function isSubmissionError(error: unknown): error is EmailSubmissionError {
    if (error instanceof EmailSubmissionError) return true;
    return Boolean(
        error
        && typeof error === 'object'
        && (error as { name?: unknown }).name === 'EmailSubmissionError'
        && typeof (error as { retryable?: unknown }).retryable === 'boolean',
    );
}

async function processEmailJob(job: Job<EmailJobData>): Promise<EmailWorkerResult> {
    const { to, templateName, metadata } = job.data;
    const domain = recipientDomain(to);
    if (!domain) {
        logger.warn('Email recipient invalid', {
            jobId: job.id,
            templateName,
            notificationId: metadata?.notificationId,
            companyId: metadata?.companyId,
            errorCode: 'EMAIL_RECIPIENT_INVALID',
        });
        throw new UnrecoverableError('EMAIL_RECIPIENT_INVALID');
    }
    logger.info('Processing email submission job', {
        jobId: job.id,
        templateName,
        notificationId: metadata?.notificationId,
        companyId: metadata?.companyId,
        recipientDomain: domain,
    });

    await job.updateProgress(20);
    if (!checkDomainRateLimit(to)) {
        logger.warn('Email recipient domain rate limit reached', {
            jobId: job.id,
            recipientDomain: domain,
        });
        throw new Error('EMAIL_DOMAIN_RATE_LIMITED');
    }

    await job.updateProgress(40);
    const rendered = renderJob(job.data);

    try {
        const submission = await sendMail({
            to,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
        }, { maxAttempts: 1 });

        await job.updateProgress(100);
        logger.info('Email submission accepted by transport', {
            jobId: job.id,
            templateName,
            notificationId: metadata?.notificationId,
            companyId: metadata?.companyId,
            recipientDomain: domain,
            state: submission.state,
            acceptedRecipientCount: submission.acceptedRecipientCount,
            rejectedRecipientCount: submission.rejectedRecipientCount,
            messageId: submission.messageId,
        });
        return {
            ...submission,
            templateName,
            submittedAt: new Date(),
        };
    } catch (error) {
        if (isSubmissionError(error)) {
            const safeError = safeEmailErrorMetadata(error);
            logger.error('Email transport submission failed', {
                jobId: job.id,
                templateName,
                notificationId: metadata?.notificationId,
                companyId: metadata?.companyId,
                recipientDomain: domain,
                ...safeError,
                state: error.state,
                retryable: error.retryable,
                attemptCount: error.attemptCount,
                acceptedRecipientCount: error.acceptedRecipientCount,
                rejectedRecipientCount: error.rejectedRecipientCount,
                providerResponseCode: error.providerResponseCode,
            });
            if (!error.retryable) {
                throw new UnrecoverableError(error.code);
            }
        } else {
            logger.error('Email worker submission boundary failed', {
                jobId: job.id,
                templateName,
                notificationId: metadata?.notificationId,
                companyId: metadata?.companyId,
                recipientDomain: domain,
                ...safeEmailErrorMetadata(error),
            });
        }
        throw error;
    }
}

export function createEmailWorker(): Worker<EmailJobData> {
    const worker = new Worker<EmailJobData>(
        QUEUE_NAMES.EMAIL_NOTIFICATION,
        processEmailJob,
        {
            connection: queueConnection,
            concurrency: WORKER_CONFIG.concurrency,
            limiter: WORKER_CONFIG.limiter,
            autorun: false,
        },
    );

    worker.on('completed', (job, result) => {
        logger.info('Email worker job completed', {
            jobId: job.id,
            templateName: job.data.templateName,
            notificationId: job.data.metadata?.notificationId,
            state: result.state,
            acceptedRecipientCount: result.acceptedRecipientCount,
            rejectedRecipientCount: result.rejectedRecipientCount,
        });
    });
    worker.on('failed', (job, error) => {
        logger.error('Email worker job failed', {
            jobId: job?.id,
            templateName: job?.data.templateName,
            notificationId: job?.data.metadata?.notificationId,
            attemptsMade: job?.attemptsMade,
            ...safeEmailErrorMetadata(error),
        });
    });
    worker.on('error', (error) => {
        logger.error('Email worker runtime error', safeEmailErrorMetadata(error));
    });
    worker.on('stalled', (jobId) => {
        logger.warn('Email worker job stalled', { jobId });
    });

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [domain, limit] of domainRateLimits.entries()) {
            if (now > limit.resetTime) domainRateLimits.delete(domain);
        }
    }, 60 * 60 * 1000);
    cleanupTimer.unref();

    return worker;
}

export {
    processEmailJob,
    WORKER_CONFIG,
    checkDomainRateLimit,
    renderEmailTemplate,
    MAX_EMAILS_PER_DOMAIN_PER_HOUR,
};
