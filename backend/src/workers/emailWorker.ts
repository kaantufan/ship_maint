import { Worker, Job } from 'bullmq';
import { queueConnection, EmailJobData, QUEUE_NAMES } from '../queues';
import { sendMail } from '../config/email';
import * as emailService from '../services/emailService';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';

// Worker configuration
const WORKER_CONFIG = {
    concurrency: getWorkerConcurrency('email'),
    limiter: {
        max: parseInt(process.env.EMAIL_WORKER_RATE_MAX || '50', 10),
        duration: parseInt(process.env.EMAIL_WORKER_RATE_DURATION || '60000', 10), // 50 emails per minute
    },
};

// Rate limiting per recipient domain (simple in-memory tracking)
const domainRateLimits = new Map<string, { count: number; resetTime: number }>();
const MAX_EMAILS_PER_DOMAIN_PER_HOUR = 30;

interface EmailSendingResult {
    success: boolean;
    messageId?: string;
    to: string;
    templateName: string;
    sentAt: Date;
    error?: string;
    bounceDetected?: boolean;
}

/**
 * Check rate limit for a recipient domain
 */
function checkDomainRateLimit(email: string): boolean {
    const domain = email.split('@')[1];
    if (!domain) return false;

    const now = Date.now();
    const limit = domainRateLimits.get(domain);

    if (!limit || now > limit.resetTime) {
        // Reset or initialize
        domainRateLimits.set(domain, {
            count: 1,
            resetTime: now + 60 * 60 * 1000, // 1 hour
        });
        return true;
    }

    if (limit.count >= MAX_EMAILS_PER_DOMAIN_PER_HOUR) {
        return false;
    }

    limit.count++;
    return true;
}

/**
 * Render email template with data
 */
async function renderEmailTemplate(
    templateName: string,
    templateData: Record<string, any>
): Promise<{ subject: string; html: string; text: string } | null> {
    switch (templateName) {
        case 'verification': {
            const { name, token } = templateData;
            const result = await emailService.sendVerificationEmail(
                templateData.to || '',
                token,
                name
            );
            // Note: sendVerificationEmail sends directly, we return dummy for tracking
            return result ? { subject: 'Verify Your Email', html: '', text: '' } : null;
        }

        case 'welcome': {
            const { name, username, password } = templateData;
            const result = await emailService.sendWelcomeEmail(
                templateData.to || '',
                username,
                password,
                name
            );
            return result ? { subject: 'Welcome', html: '', text: '' } : null;
        }

        case 'password-reset': {
            const { name, resetToken } = templateData;
            const result = await emailService.sendPasswordResetEmail(
                templateData.to || '',
                resetToken,
                name
            );
            return result ? { subject: 'Password Reset', html: '', text: '' } : null;
        }

        case 'work-order-assigned': {
            const { name, woNumber, woTitle, equipmentName, dueDate, facilityName, actionUrl } = templateData;
            const result = await emailService.sendWorkOrderAssignedEmail(
                templateData.to || '',
                name,
                woNumber,
                woTitle,
                equipmentName,
                dueDate,
                facilityName,
                actionUrl
            );
            return result ? { subject: `Work Order #${woNumber} Assigned`, html: '', text: '' } : null;
        }

        case 'work-order-overdue': {
            const { woNumber, woTitle, daysOverdue, priority, facilityName, actionUrl } = templateData;
            const result = await emailService.sendWorkOrderOverdueEmail(
                templateData.to || '',
                woNumber,
                woTitle,
                daysOverdue,
                priority,
                facilityName,
                actionUrl
            );
            return result ? { subject: `OVERDUE: Work Order #${woNumber}`, html: '', text: '' } : null;
        }

        case 'sla-warning': {
            const { woNumber, woTitle, timeRemaining, facilityName, actionUrl } = templateData;
            const result = await emailService.sendSLAWarningEmail(
                templateData.to || '',
                woNumber,
                woTitle,
                timeRemaining,
                facilityName,
                actionUrl
            );
            return result ? { subject: `SLA Warning: WO #${woNumber}`, html: '', text: '' } : null;
        }

        case 'sla-breach': {
            const { woNumber, woTitle, timeOverdue, escalationLevel, facilityName, actionUrl } = templateData;
            const result = await emailService.sendSLABreachEmail(
                templateData.to || '',
                woNumber,
                woTitle,
                timeOverdue,
                escalationLevel,
                facilityName,
                actionUrl
            );
            return result ? { subject: `SLA BREACH: WO #${woNumber}`, html: '', text: '' } : null;
        }

        case 'certificate-expiring': {
            const { certName, expiryDate, certNumber, facilityName, actionUrl } = templateData;
            const result = await emailService.sendCertificateExpiringEmail(
                templateData.to || '',
                certName,
                expiryDate,
                certNumber,
                facilityName,
                actionUrl
            );
            return result ? { subject: `Certificate Expiring: ${certName}`, html: '', text: '' } : null;
        }

        case 'certificate-expired': {
            const { certName, expiryDate, daysExpired, certNumber, facilityName, actionUrl } = templateData;
            const result = await emailService.sendCertificateExpiredEmail(
                templateData.to || '',
                certName,
                expiryDate,
                daysExpired,
                certNumber,
                facilityName,
                actionUrl
            );
            return result ? { subject: `EXPIRED: ${certName}`, html: '', text: '' } : null;
        }

        case 'low-stock': {
            const { partName, currentQty, minThreshold, partNumber, facilityName, actionUrl } = templateData;
            const result = await emailService.sendLowStockEmail(
                templateData.to || '',
                partName,
                currentQty,
                minThreshold,
                partNumber,
                facilityName,
                actionUrl
            );
            return result ? { subject: `Low Stock: ${partName}`, html: '', text: '' } : null;
        }

        case 'stock-out': {
            const { partName, partNumber, facilityName, actionUrl } = templateData;
            const result = await emailService.sendStockOutEmail(
                templateData.to || '',
                partName,
                partNumber,
                facilityName,
                actionUrl
            );
            return result ? { subject: `OUT OF STOCK: ${partName}`, html: '', text: '' } : null;
        }

        case 'maintenance-due': {
            const { maintenanceName, equipmentName, facilityName, reason, actionUrl } = templateData;
            const result = await emailService.sendMaintenanceReminderEmail(
                templateData.to || '',
                maintenanceName,
                equipmentName,
                facilityName,
                reason,
                actionUrl
            );
            return result ? { subject: `Maintenance Due: ${equipmentName}`, html: '', text: '' } : null;
        }

        case 'maintenance-overdue': {
            const { maintenanceName, equipmentName, daysOverdue, facilityName, actionUrl } = templateData;
            const result = await emailService.sendMaintenanceOverdueEmail(
                templateData.to || '',
                maintenanceName,
                equipmentName,
                daysOverdue,
                facilityName,
                actionUrl
            );
            return result ? { subject: `OVERDUE: ${equipmentName} Maintenance`, html: '', text: '' } : null;
        }

        case 'survey-due': {
            const { surveyType, dueDate, daysRemaining, surveyorName, facilityName, actionUrl } = templateData;
            const result = await emailService.sendSurveyDueEmail(
                templateData.to || '',
                surveyType,
                dueDate,
                daysRemaining,
                surveyorName,
                facilityName,
                actionUrl
            );
            return result ? { subject: `Survey Due: ${surveyType}`, html: '', text: '' } : null;
        }

        case 'survey-overdue': {
            const { surveyType, dueDate, daysOverdue, surveyorName, facilityName, actionUrl } = templateData;
            const result = await emailService.sendSurveyOverdueEmail(
                templateData.to || '',
                surveyType,
                dueDate,
                daysOverdue,
                surveyorName,
                facilityName,
                actionUrl
            );
            return result ? { subject: `OVERDUE: ${surveyType} Survey`, html: '', text: '' } : null;
        }

        case 'system-alert': {
            const { alertType, message, severity, details, actionUrl } = templateData;
            const result = await emailService.sendSystemAlertEmail(
                templateData.to || '',
                alertType,
                message,
                severity,
                details,
                actionUrl
            );
            return result ? { subject: `[${severity.toUpperCase()}] ${alertType}`, html: '', text: '' } : null;
        }

        case 'custom': {
            // Custom HTML/text email
            const { subject, html, text } = templateData;
            return { subject, html, text };
        }

        default:
            logger.warn('Unknown email template', { templateName });
            return null;
    }
}

/**
 * Record email delivery result in database for tracking
 */
async function recordEmailDelivery(
    data: EmailJobData,
    result: EmailSendingResult,
    db?: ReturnType<typeof getTenantPrisma>
): Promise<void> {
    try {
        if (data.metadata?.notificationId && db) {
            // Update notification status
            await db.notification.update({
                where: { id: data.metadata.notificationId },
                data: {
                    // Could add email delivery status here
                },
            });
        }
    } catch (error) {
        logger.error('Failed to record email delivery', { error, notificationId: data.metadata?.notificationId });
    }
}

/**
 * Main email processing handler
 */
async function processEmailJob(job: Job<EmailJobData>): Promise<EmailSendingResult> {
    const { to, templateName, templateData, subject, metadata } = job.data;

    logger.info('Processing email job', {
        jobId: job.id,
        to,
        templateName,
        notificationId: metadata?.notificationId,
    });

    await job.updateProgress(20);

    // Check domain rate limit
    if (!checkDomainRateLimit(to)) {
        logger.warn('Domain rate limit exceeded, delaying email', { to, domain: to.split('@')[1] });
        // Throw error to trigger retry with delay
        throw new Error(`Rate limit exceeded for domain: ${to.split('@')[1]}`);
    }

    await job.updateProgress(40);

    try {
        // Render email template
        const rendered = await renderEmailTemplate(templateName, templateData);

        if (!rendered) {
            throw new Error(`Failed to render template: ${templateName}`);
        }

        // For built-in templates, the email was already sent during render
        // For custom templates, send manually
        if (templateName === 'custom') {
            const success = await sendMail({
                to,
                subject: subject || rendered.subject || 'No Subject',
                html: rendered.html,
                text: rendered.text,
            });

            if (!success) {
                throw new Error('Email sending failed');
            }
        }

        await job.updateProgress(80);

        // Record delivery if we have tenant context
        if (metadata?.companyId) {
            const db = getTenantPrisma(metadata.companyId);
            await recordEmailDelivery(job.data, {
                success: true,
                to,
                templateName,
                sentAt: new Date(),
            }, db);
        }

        await job.updateProgress(100);

        logger.info('Email sent successfully', {
            jobId: job.id,
            to,
            templateName,
        });

        return {
            success: true,
            to,
            templateName,
            sentAt: new Date(),
        };

    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';

        logger.error('Email sending failed', {
            jobId: job.id,
            to,
            templateName,
            error: errorMessage,
        });

        // Check for bounce-related errors
        const bounceKeywords = ['bounce', 'undeliverable', 'recipient rejected', 'mailbox unavailable'];
        const isBounce = bounceKeywords.some(keyword => errorMessage.toLowerCase().includes(keyword));

        if (isBounce) {
            logger.warn('Bounce detected', { to, error: errorMessage });

            // Record bounce for tracking
            if (metadata?.companyId) {
                try {
                    getTenantPrisma(metadata.companyId);
                    // Could update user record with bounce info
                } catch {
                    // Ignore recording errors
                }
            }

            return {
                success: false,
                to,
                templateName,
                sentAt: new Date(),
                error: errorMessage,
                bounceDetected: true,
            };
        }

        throw error; // Re-throw for retry
    }
}

/**
 * Create and configure the email processing worker
 */
export function createEmailWorker(): Worker<EmailJobData> {
    const worker = new Worker<EmailJobData>(
        QUEUE_NAMES.EMAIL_NOTIFICATION,
        processEmailJob,
        {
            connection: queueConnection,
            concurrency: WORKER_CONFIG.concurrency,
            limiter: WORKER_CONFIG.limiter,
            autorun: false,
        }
    );

    // Event handlers
    worker.on('completed', (job, result) => {
        logger.info('Email worker job completed', {
            jobId: job.id,
            to: job.data.to,
            template: job.data.templateName,
            success: result.success,
        });
    });

    worker.on('failed', (job, err) => {
        logger.error('Email worker job failed', {
            jobId: job?.id,
            to: job?.data.to,
            template: job?.data.templateName,
            error: err.message,
            attempts: job?.attemptsMade,
        });
    });

    worker.on('error', (err) => {
        logger.error('Email worker error', { error: err.message });
    });

    worker.on('stalled', (jobId) => {
        logger.warn('Email job stalled', { jobId });
    });

    // Clean up rate limit map periodically
    setInterval(() => {
        const now = Date.now();
        for (const [domain, limit] of domainRateLimits.entries()) {
            if (now > limit.resetTime) {
                domainRateLimits.delete(domain);
            }
        }
    }, 60 * 60 * 1000); // Every hour

    return worker;
}

// Export for testing
export {
    processEmailJob,
    WORKER_CONFIG,
    checkDomainRateLimit,
    renderEmailTemplate,
    MAX_EMAILS_PER_DOMAIN_PER_HOUR,
};
