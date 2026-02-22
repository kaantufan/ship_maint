import { prisma } from '../config/database';
import logger from '../config/logger';

const db = prisma as any;

/**
 * Check all certificates across all companies for expiry.
 * Creates notifications for SYSTEM_ADMIN users when certificates are expiring/expired.
 * 
 * Thresholds: 90, 60, 30, 7 days before expiry.
 */
export async function checkCertificateExpiry(): Promise<void> {
    const now = new Date();
    const threshold90 = new Date();
    threshold90.setDate(now.getDate() + 90);

    try {
        // Find all certificates expiring within 90 days or already expired (not already RENEWED/SUSPENDED)
        const certificates = await db.certificate.findMany({
            where: {
                expiryDate: { lte: threshold90 },
                status: { notIn: ['RENEWED', 'SUSPENDED'] },
            },
            include: {
                facility: { select: { id: true, name: true } },
                company: { 
                    select: { 
                        id: true,
                        users: {
                            where: { role: 'SYSTEM_ADMIN', isActive: true },
                            select: { id: true },
                        },
                    },
                },
            },
        });

        let notificationsCreated = 0;

        for (const cert of certificates) {
            const daysUntilExpiry = Math.ceil((cert.expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            const adminUserIds = cert.company.users.map((u: { id: string }) => u.id);

            if (adminUserIds.length === 0) continue;

            // Determine notification type and message
            let notificationType: 'CERTIFICATE_EXPIRING' | 'CERTIFICATE_EXPIRED';
            let title: string;
            let message: string;

            if (daysUntilExpiry <= 0) {
                notificationType = 'CERTIFICATE_EXPIRED';
                title = `⚠️ Certificate Expired: ${cert.name}`;
                message = `Certificate "${cert.name}" (${cert.certificateNo || 'N/A'}) has expired at facility ${cert.facility.name}. Immediate renewal is required.`;

                // Update status to EXPIRED
                await db.certificate.update({
                    where: { id: cert.id },
                    data: { status: 'EXPIRED' },
                });
            } else {
                notificationType = 'CERTIFICATE_EXPIRING';
                title = `Certificate Expiring Soon: ${cert.name}`;
                message = `Certificate "${cert.name}" (${cert.certificateNo || 'N/A'}) expires in ${daysUntilExpiry} days. Facility: ${cert.facility.name}.`;

                // Update status to EXPIRING_SOON
                if (cert.status !== 'EXPIRING_SOON') {
                    await db.certificate.update({
                        where: { id: cert.id },
                        data: { status: 'EXPIRING_SOON' },
                    });
                }
            }

            // Only create notification at key thresholds (90, 60, 30, 7 days) or if expired
            const shouldNotify = daysUntilExpiry <= 0 || [90, 60, 30, 7].some(t => daysUntilExpiry <= t && daysUntilExpiry > t - 1);
            
            if (!shouldNotify) continue;

            // Avoid duplicate notifications: check if one was created today for same cert
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            
            const existingNotification = await db.notification.findFirst({
                where: {
                    companyId: cert.companyId,
                    type: notificationType,
                    createdAt: { gte: todayStart },
                    metadata: {
                        path: ['certificateId'],
                        equals: cert.id,
                    },
                },
            });

            if (existingNotification) continue;

            // Create notifications for all admin users
            await db.notification.createMany({
                data: adminUserIds.map((userId: string) => ({
                    userId,
                    type: notificationType,
                    title,
                    message,
                    metadata: { certificateId: cert.id, facilityId: cert.facilityId, daysUntilExpiry },
                    companyId: cert.companyId,
                })),
            });

            notificationsCreated += adminUserIds.length;
        }

        logger.info(`Certificate expiry check complete`, {
            certificatesChecked: certificates.length,
            notificationsCreated,
        });
    } catch (error) {
        logger.error('Certificate expiry check failed', { error });
        throw error;
    }
}

/**
 * Check all surveys across all companies for due dates.
 * Creates notifications for SYSTEM_ADMIN users when surveys are due soon or overdue.
 * 
 * Thresholds: 60, 30, 7 days before due date.
 */
export async function checkSurveyDue(): Promise<void> {
    const now = new Date();
    const threshold60 = new Date();
    threshold60.setDate(now.getDate() + 60);

    try {
        const surveys = await db.survey.findMany({
            where: {
                dueDate: { lte: threshold60 },
                status: { notIn: ['COMPLETED', 'POSTPONED'] },
            },
            include: {
                facility: { select: { id: true, name: true } },
                company: {
                    select: {
                        id: true,
                        users: {
                            where: { role: 'SYSTEM_ADMIN', isActive: true },
                            select: { id: true },
                        },
                    },
                },
            },
        });

        let notificationsCreated = 0;

        for (const survey of surveys) {
            const daysUntilDue = Math.ceil((survey.dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            const adminUserIds = survey.company.users.map((u: { id: string }) => u.id);

            if (adminUserIds.length === 0) continue;

            let notificationType: 'SURVEY_DUE' | 'SURVEY_OVERDUE';
            let title: string;
            let message: string;

            if (daysUntilDue < 0) {
                notificationType = 'SURVEY_OVERDUE';
                title = `⚠️ Survey Overdue: ${survey.surveyType}`;
                message = `${survey.surveyType} survey is ${Math.abs(daysUntilDue)} days overdue. Facility: ${survey.facility.name}. Class: ${survey.classSociety}.`;

                if (survey.status !== 'OVERDUE') {
                    await db.survey.update({
                        where: { id: survey.id },
                        data: { status: 'OVERDUE' },
                    });
                }
            } else {
                notificationType = 'SURVEY_DUE';
                title = `Survey Due Soon: ${survey.surveyType}`;
                message = `${survey.surveyType} survey is due in ${daysUntilDue} days. Facility: ${survey.facility.name}. Class: ${survey.classSociety}.`;

                if (survey.status !== 'DUE_SOON') {
                    await db.survey.update({
                        where: { id: survey.id },
                        data: { status: 'DUE_SOON' },
                    });
                }
            }

            // Only notify at thresholds or if overdue
            const shouldNotify = daysUntilDue < 0 || [60, 30, 7].some(t => daysUntilDue <= t && daysUntilDue > t - 1);
            if (!shouldNotify) continue;

            // Avoid duplicate notifications
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);

            const existingNotification = await db.notification.findFirst({
                where: {
                    companyId: survey.companyId,
                    type: notificationType,
                    createdAt: { gte: todayStart },
                    metadata: {
                        path: ['surveyId'],
                        equals: survey.id,
                    },
                },
            });

            if (existingNotification) continue;

            await db.notification.createMany({
                data: adminUserIds.map((userId: string) => ({
                    userId,
                    type: notificationType,
                    title,
                    message,
                    metadata: { surveyId: survey.id, facilityId: survey.facilityId, daysUntilDue },
                    companyId: survey.companyId,
                })),
            });

            notificationsCreated += adminUserIds.length;
        }

        logger.info(`Survey due check complete`, {
            surveysChecked: surveys.length,
            notificationsCreated,
        });
    } catch (error) {
        logger.error('Survey due check failed', { error });
        throw error;
    }
}
