import { Router } from 'express';
import { processIncomingMessage, sendTextMessage } from '../../services/whatsappService';
import logger from '../../config/logger';

const router = Router();

// POST /api/webhooks/whatsapp - Incoming WhatsApp messages (Meta Cloud API)
router.post('/whatsapp', async (req, res) => {
  try {
    const body = req.body;

    // Meta sends webhooks in this structure
    const entry = body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;

    // Handle incoming messages
    if (value?.messages && value.messages.length > 0) {
      for (const message of value.messages) {
        logger.info('WhatsApp message received', {
          from: message.from,
          type: message.type,
          body: message.text?.body,
        });

        const reply = await processIncomingMessage(message);
        if (reply) {
          await sendTextMessage(message.from, reply);
        }
      }
    }

    // Handle message status updates (sent, delivered, read)
    if (value?.statuses && value.statuses.length > 0) {
      for (const status of value.statuses) {
        logger.info('WhatsApp message status', {
          messageId: status.id,
          recipientId: status.recipient_id,
          status: status.status,
          timestamp: status.timestamp,
        });
      }
    }

    // Meta requires 200 response within 30 seconds
    res.sendStatus(200);
  } catch (error) {
    logger.error('WhatsApp webhook error', { error });
    // Still return 200 to prevent Meta from retrying
    res.sendStatus(200);
  }
});

// GET /api/webhooks/whatsapp - Meta webhook verification
router.get('/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;

  if (mode === 'subscribe' && token === verifyToken) {
    logger.info('WhatsApp webhook verified');
    res.status(200).send(challenge);
  } else {
    logger.warn('WhatsApp webhook verification failed', { mode, token });
    res.sendStatus(403);
  }
});

export default router;