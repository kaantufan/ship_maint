import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUEUE_NAMES, RETIRED_QUEUE_NAMES } from './index';

function readProductionTypeScriptSources(directory: string): string {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === '__tests__' ? [] : [readProductionTypeScriptSources(entryPath)];
      }
      if (
        !entry.isFile()
        || !entry.name.endsWith('.ts')
        || entry.name.endsWith('.test.ts')
        || entry.name.endsWith('.spec.ts')
      ) return [];
      return [fs.readFileSync(entryPath, 'utf8')];
    })
    .join('\n');
}

describe('retired BullMQ email queue boundary', () => {
  it('is absent from the active registry and cannot be constructed from production source', () => {
    const productionSources = readProductionTypeScriptSources(path.join(process.cwd(), 'src'));

    expect(Object.values(QUEUE_NAMES)).not.toContain(RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION);
    expect(productionSources).not.toMatch(/\bscheduleEmail\b/);
    expect(productionSources).not.toMatch(/\bcreateEmailWorker\b/);
    expect(productionSources).not.toMatch(/\blogEmailQueueCompleted\b/);
    expect(productionSources).not.toMatch(/\blogEmailQueueFailed\b/);
    expect(productionSources).not.toMatch(/from ['"].*\/emailWorker['"]/);
  });
});
