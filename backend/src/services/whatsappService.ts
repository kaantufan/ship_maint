/**
 * WhatsApp Business API Service
 * Handles outbound messages (templates, text) and inbound message processing.
 * Uses Meta Cloud API (v18.0+).
 */

import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';

const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v18.0';
const WHATSAPP_PHONE_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const WHATSAPP_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;

// ─── Message Templates ─────────────────────────────────────

interface TemplateParam {
  type: 'text';
  text: string;
}

interface WhatsAppTemplate {
  name: string;
  language: { code: string };
  components?: Array<{
    type: 'body' | 'header' | 'button';
    parameters: TemplateParam[];
  }>;
}

// Pre-defined template configs
const TEMPLATES = {
  WO_ASSIGNED: (woNumber: string, title: string, facility: string) => ({
    name: 'work_order_assigned',
    language: { code: 'en' },
    components: [{
      type: 'body' as const,
      parameters: [
        { type: 'text' as const, text: woNumber },
        { type: 'text' as const, text: title },
        { type: 'text' as const, text: facility },
      ]
    }]
  }),
  WO_STATUS_UPDATED: (woNumber: string, newStatus: string) => ({
    name: 'work_order_status',
    language: { code: 'en' },
    components: [{
      type: 'body' as const,
      parameters: [
        { type: 'text' as const, text: woNumber },
        { type: 'text' as const, text: newStatus },
      ]
    }]
  }),
  SLA_WARNING: (woNumber: string, deadline: string) => ({
    name: 'sla_warning',
    language: { code: 'en' },
    components: [{
      type: 'body' as const,
      parameters: [
        { type: 'text' as const, text: woNumber },
        { type: 'text' as const, text: deadline },
      ]
    }]
  }),
  MAINTENANCE_REMINDER: (assetName: string, dueDate: string) => ({
    name: 'maintenance_reminder',
    language: { code: 'en' },
    components: [{
      type: 'body' as const,
      parameters: [
        { type: 'text' as const, text: assetName },
        { type: 'text' as const, text: dueDate },
      ]
    }]
  }),
};

// ─── Send Functions ─────────────────────────────────────────

async function callWhatsAppAPI(endpoint: string, body: Record<string, any>): Promise<any> {
  if (!WHATSAPP_PHONE_ID || !WHATSAPP_TOKEN) {
    logger.warn('WhatsApp API not configured — message not sent');
    return null;
  }

  const url = `${WHATSAPP_API_URL}/${WHATSAPP_PHONE_ID}/${endpoint}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    logger.error('WhatsApp API error', { status: response.status, body: errorBody });
    throw new Error(`WhatsApp API returned ${response.status}: ${errorBody}`);
  }

  return response.json();
}

/**
 * Send a template message (pre-approved by Meta).
 */
export async function sendTemplate(
  phoneNumber: string,
  template: WhatsAppTemplate
): Promise<any> {
  return callWhatsAppAPI('messages', {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'template',
    template,
  });
}

/**
 * Send a plain text message (for interactive replies).
 */
export async function sendTextMessage(
  phoneNumber: string,
  text: string
): Promise<any> {
  return callWhatsAppAPI('messages', {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'text',
    text: { body: text },
  });
}

/**
 * Send an interactive message with quick-reply buttons.
 */
export async function sendInteractiveButtons(
  phoneNumber: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>
): Promise<any> {
  return callWhatsAppAPI('messages', {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText },
      action: {
        buttons: buttons.map(b => ({
          type: 'reply',
          reply: { id: b.id, title: b.title },
        })),
      },
    },
  });
}

// ─── Inbound Message Processing ─────────────────────────────

interface IncomingMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  interactive?: { button_reply?: { id: string; title: string } };
}

/**
 * Process an incoming WhatsApp message and take action.
 * Returns a reply message string (or null if no reply).
 */
export async function processIncomingMessage(message: IncomingMessage): Promise<string | null> {
  const from = message.from;
  const body = message.text?.body?.trim();
  const buttonReply = message.interactive?.button_reply?.id;

  const action = buttonReply || body;

  if (!action) return null;

  // Find user by phone number
  const user = await findUserByPhone(from);
  if (!user) {
    logger.warn('WhatsApp message from unregistered number', { from });
    return 'Your phone number is not registered in Neryth. Please contact your administrator.';
  }

  // Route the action
  switch (action) {
    case '1':
    case 'accept_wo':
      return handleAcceptWorkOrder(user);
    case '2':
    case 'reject_wo':
      return handleRejectWorkOrder(user);
    case '3':
    case 'status':
      return handleStatusQuery(user);
    default:
      return `Reply with:\n1 - Accept work order\n2 - Reject work order\n3 - Check status`;
  }
}

// ─── Action Handlers ─────────────────────────────────────────

interface UserRef {
  id: string;
  companyId: string;
  name: string;
}

async function findUserByPhone(phone: string): Promise<UserRef | null> {
  // Normalize phone: remove leading + and any spaces
  const normalized = phone.replace(/[^0-9]/g, '');

  // Use shared prisma instance for cross-tenant user lookup
  // This is intentionally cross-tenant: incoming WhatsApp messages don't carry tenant context.
  // We look up the user, then use getTenantPrisma(user.companyId) for all subsequent queries.
  const { prisma } = await import('../config/database');
  const results = await prisma.$queryRaw<UserRef[]>`
    SELECT id, "companyId", name FROM users
    WHERE phone = ${normalized}
       OR phone = ${`+${normalized}`}
       OR phone = ${phone}
    LIMIT 1
  `;
  return results[0] || null;
}

async function handleAcceptWorkOrder(user: UserRef): Promise<string> {
  const prisma = getTenantPrisma(user.companyId);

  // Find the most recent pending assigned work order
  const wo = await prisma.workOrder.findFirst({
    where: {
      assignedToId: user.id,
      status: 'OPEN',
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!wo) {
    return 'No pending work orders found assigned to you.';
  }

  await prisma.workOrder.update({
    where: { id: wo.id },
    data: { status: 'IN_PROGRESS' },
  });

  logger.info('Work order accepted via WhatsApp', { woId: wo.id, userId: user.id });
  return `Work order ${wo.workOrderNumber} accepted and moved to IN PROGRESS.`;
}

async function handleRejectWorkOrder(user: UserRef): Promise<string> {
  const prisma = getTenantPrisma(user.companyId);

  const wo = await prisma.workOrder.findFirst({
    where: {
      assignedToId: user.id,
      status: 'OPEN',
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!wo) {
    return 'No pending work orders found assigned to you.';
  }

  await prisma.workOrder.update({
    where: { id: wo.id },
    data: { status: 'ON_HOLD' as any, notes: (wo.notes || '') + '\n[Rejected via WhatsApp]' },
  });

  logger.info('Work order rejected via WhatsApp', { woId: wo.id, userId: user.id });
  return `Work order ${wo.workOrderNumber} has been put ON HOLD. Your manager will be notified.`;
}

async function handleStatusQuery(user: UserRef): Promise<string> {
  const prisma = getTenantPrisma(user.companyId);

  const workOrders = await prisma.workOrder.findMany({
    where: {
      assignedToId: user.id,
      status: { in: ['OPEN', 'IN_PROGRESS'] },
    },
    select: { workOrderNumber: true, title: true, status: true, priority: true },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });

  if (workOrders.length === 0) {
    return 'You have no active work orders.';
  }

  const lines = workOrders.map(wo =>
    `${wo.workOrderNumber} | ${wo.status} | ${wo.priority} | ${wo.title}`
  );

  return `Your active work orders (${workOrders.length}):\n\n${lines.join('\n')}`;
}

// ─── Notification Integration ────────────────────────────────

/**
 * Send a WhatsApp notification for a specific event type.
 * Called by NotificationDispatcher when WHATSAPP channel is enabled.
 */
export async function sendWhatsAppNotification(
  phoneNumber: string,
  type: string,
  data: Record<string, any>
): Promise<boolean> {
  if (!phoneNumber) return false;

  try {
    switch (type) {
      case 'WO_ASSIGNED':
        await sendTemplate(phoneNumber, TEMPLATES.WO_ASSIGNED(
          data.workOrderNumber || '',
          data.title || '',
          data.facilityName || ''
        ));
        // Follow up with interactive buttons
        await sendInteractiveButtons(
          phoneNumber,
          `You have been assigned work order ${data.workOrderNumber}. What would you like to do?`,
          [
            { id: 'accept_wo', title: 'Accept' },
            { id: 'reject_wo', title: 'Reject' },
            { id: 'status', title: 'My Status' },
          ]
        );
        break;
      case 'WO_COMPLETED':
      case 'WO_STATUS_UPDATED':
        await sendTemplate(phoneNumber, TEMPLATES.WO_STATUS_UPDATED(
          data.workOrderNumber || '',
          data.newStatus || data.status || ''
        ));
        break;
      case 'SLA_WARNING':
      case 'SLA_BREACH':
        await sendTemplate(phoneNumber, TEMPLATES.SLA_WARNING(
          data.workOrderNumber || '',
          data.deadline || ''
        ));
        break;
      case 'MAINTENANCE_REMINDER':
      case 'MAINTENANCE_OVERDUE':
        await sendTemplate(phoneNumber, TEMPLATES.MAINTENANCE_REMINDER(
          data.assetName || data.partName || '',
          data.dueDate || ''
        ));
        break;
      default:
        // For unsupported types, send a generic text message
        await sendTextMessage(phoneNumber, data.message || `Neryth: ${type}`);
        break;
    }
    return true;
  } catch (error) {
    logger.error('WhatsApp notification failed', { phoneNumber, type, error });
    return false;
  }
}

export const WHATSAPP_TEMPLATES = TEMPLATES;
