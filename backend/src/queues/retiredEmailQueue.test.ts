import { describe, expect, it } from 'vitest';
import { QUEUE_NAMES, RETIRED_QUEUE_NAMES, scheduleEmail } from './index';

describe('retired BullMQ email queue boundary', () => {
  it('is absent from the active worker registry and rejects every new producer call', async () => {
    expect(Object.values(QUEUE_NAMES)).not.toContain(RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION);
    await expect(scheduleEmail({
      to: 'recipient@example.test',
      templateName: 'verification',
      templateData: {},
    })).rejects.toThrow('LEGACY_EMAIL_QUEUE_RETIRED');
  });
});
