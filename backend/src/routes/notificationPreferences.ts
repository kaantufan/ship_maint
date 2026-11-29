/**
 * Notification Preferences Routes
 *
 * GET  /preferences  — Get current user's notification preferences
 * PUT  /preferences  — Update notification preferences
 */
import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import logger from '../config/logger';
import { SECURITY_EVENT_TYPES } from '../services/securityEventOutboxService';

const router = Router();

// ─── Constants ─────────────────────────────────────────────────────

const NOTIFICATION_TYPES = [
    'WO_ASSIGNED',
    'WO_COMPLETED',
    'SLA_WARNING',
    'SLA_BREACH',
    'CERTIFICATE_EXPIRING',
    'SURVEY_DUE',
    'LOW_STOCK',
    'MAINTENANCE_REMINDER',
    'COUNTER_THRESHOLD',
    'APPROVAL_REQUESTED',
    'MATERIAL_REQUEST_SUBMITTED',
    'MATERIAL_REQUEST_APPROVED',
    'MATERIAL_REQUEST_REJECTED',
    'MATERIAL_REQUEST_REOPENED',
    'MATERIAL_REQUEST_CANCELLED',
    'MATERIAL_REQUEST_CONVERTED',
    'PURCHASE_ORDER_APPROVAL_REQUIRED',
    'PURCHASE_ORDER_APPROVED',
    'PURCHASE_ORDER_REJECTED',
    'PURCHASE_ORDER_REOPENED',
    'PURCHASE_ORDER_CANCELLED',
    'PURCHASE_ORDER_PARTIALLY_RECEIVED',
    'PURCHASE_ORDER_RECEIVED',
] as const;

const CHANNELS = ['EMAIL', 'IN_APP'] as const;

/** Critical types that default to enabled for EMAIL */
const EMAIL_DEFAULT_ENABLED = new Set<string>([
    'SLA_WARNING',
    'SLA_BREACH',
    'CERTIFICATE_EXPIRING',
]);

type NotificationType = (typeof NOTIFICATION_TYPES)[number];
type Channel = (typeof CHANNELS)[number];
type NotificationPreferenceInput = {
    channel: string;
    type: string;
    enabled: unknown;
};
type NotificationPreferenceResult = {
    id: string;
    channel: string;
    type: string;
    enabled: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNotificationPreferenceInput(value: unknown): value is NotificationPreferenceInput {
    return isRecord(value)
        && typeof value.channel === 'string'
        && typeof value.type === 'string';
}

/**
 * Build the default preferences set for a user.
 * IN_APP: all types enabled.
 * EMAIL: only critical types enabled.
 */
function buildDefaults(): Array<{ channel: Channel; type: NotificationType; enabled: boolean }> {
    const defaults: Array<{ channel: Channel; type: NotificationType; enabled: boolean }> = [];
    for (const type of NOTIFICATION_TYPES) {
        defaults.push({ channel: 'IN_APP', type, enabled: true });
        defaults.push({ channel: 'EMAIL', type, enabled: EMAIL_DEFAULT_ENABLED.has(type) });
    }
    return defaults;
}

// ─── Routes ────────────────────────────────────────────────────────

/**
 * GET /preferences — Get current user's notification preferences
 * Returns all preferences. If none exist yet, returns the default set.
 */
router.get('/preferences', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const userId = req.user!.id;

        const preferences = await db.notificationPreference.findMany({
            where: { userId },
            select: {
                id: true,
                channel: true,
                type: true,
                enabled: true},
            orderBy: [{ channel: 'asc' }, { type: 'asc' }]});

        if (preferences.length === 0) {
            // Return defaults (not yet persisted)
            const defaults = buildDefaults();
            res.json({
                success: true,
                data: defaults,
                mandatorySecurityTypes: [...SECURITY_EVENT_TYPES],
                isDefault: true});
            return;
        }

        res.json({
            success: true,
            data: preferences,
            mandatorySecurityTypes: [...SECURITY_EVENT_TYPES],
            isDefault: false});
    } catch (error) {
        logger.error('Failed to fetch notification preferences', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch preferences' });
    }
});

/**
 * PUT /preferences — Update notification preferences
 * Body: { preferences: [{ channel, type, enabled }] }
 * Upserts each preference using the unique constraint (userId, channel, type, companyId).
 */
router.put('/preferences', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const userId = req.user!.id;
        const companyId = req.user!.companyId;
        const { preferences } = req.body;

        if (!Array.isArray(preferences) || preferences.length === 0) {
            res.status(400).json({
                error: {
                    code: 'INVALID_NOTIFICATION_PREFERENCES',
                    message: 'preferences must be a non-empty array of { channel, type, enabled }',
                    details: [],
                },
            });
            return;
        }

        if (preferences.some((preference: unknown) => (
            isRecord(preference)
            && typeof preference.type === 'string'
            && new Set<string>(SECURITY_EVENT_TYPES).has(preference.type)
        ))) {
            res.status(400).json({
                error: {
                    code: 'MANDATORY_SECURITY_NOTIFICATION',
                    message: 'Mandatory security notifications cannot be disabled',
                },
            });
            return;
        }

        // Validate and upsert each preference
        const validTypes = new Set<string>(NOTIFICATION_TYPES);
        const validChannels = new Set<string>(CHANNELS);
        const results: NotificationPreferenceResult[] = [];
        const errors: string[] = [];

        for (const pref of preferences) {
            if (!isNotificationPreferenceInput(pref)) {
                errors.push('Invalid preference entry');
                continue;
            }
            const { channel, type, enabled } = pref;

            if (!validChannels.has(channel)) {
                errors.push(`Invalid channel: ${channel}`);
                continue;
            }
            if (!validTypes.has(type)) {
                errors.push(`Invalid type: ${type}`);
                continue;
            }
            if (typeof enabled !== 'boolean') {
                errors.push(`enabled must be boolean for ${channel}/${type}`);
                continue;
            }

            const upserted = await db.notificationPreference.upsert({
                where: {
                    userId_channel_type_companyId: {
                        userId,
                        channel,
                        type,
                        companyId}},
                update: { enabled },
                create: {
                    userId,
                    channel,
                    type,
                    enabled,
                    companyId},
                select: {
                    id: true,
                    channel: true,
                    type: true,
                    enabled: true}});
            results.push(upserted);
        }

        if (errors.length > 0 && results.length === 0) {
            res.status(400).json({
                error: {
                    code: 'INVALID_NOTIFICATION_PREFERENCES',
                    message: 'All notification preferences are invalid',
                    details: errors,
                },
            });
            return;
        }

        logger.info('Notification preferences updated', {
            userId,
            companyId,
            updatedCount: results.length});

        res.json({
            success: true,
            data: results,
            ...(errors.length > 0 ? { warnings: errors } : {})});
    } catch (error) {
        logger.error('Failed to update notification preferences', { error });
        res.status(500).json({ success: false, error: 'Failed to update preferences' });
    }
});

export default router;
