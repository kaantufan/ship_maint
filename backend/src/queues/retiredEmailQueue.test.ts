import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUEUE_NAMES, RETIRED_QUEUE_NAMES } from './index';

interface ProductionSource {
  relativePath: string;
  content: string;
}

const PRODUCTION_SOURCE_EXTENSIONS = new Set(['.ts', '.js', '.cjs', '.mjs']);

function readProductionSources(directory: string, root = directory): ProductionSource[] {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === '__tests__' ? [] : readProductionSources(entryPath, root);
      }
      if (
        !entry.isFile()
        || !PRODUCTION_SOURCE_EXTENSIONS.has(path.extname(entry.name))
        || /\.(?:test|spec)\.(?:ts|js|cjs|mjs)$/.test(entry.name)
      ) return [];
      return [{
        relativePath: path.relative(root, entryPath),
        content: fs.readFileSync(entryPath, 'utf8'),
      }];
    });
}

describe('retired BullMQ email queue boundary', () => {
  it('is absent from the active registry and cannot be constructed from production source', () => {
    const productionSources = readProductionSources(path.resolve(__dirname, '..'));
    const productionContent = productionSources.map((source) => source.content).join('\n');
    const retiredQueueNameSources = productionSources.filter(({ content }) => content.includes('RETIRED_QUEUE_NAMES'));

    expect(Object.values(QUEUE_NAMES)).not.toContain(RETIRED_QUEUE_NAMES.EMAIL_NOTIFICATION);
    for (const retiredSymbol of [
      'scheduleEmail',
      'EmailJobData',
      'createEmailWorker',
      'logEmailQueueCompleted',
      'logEmailQueueFailed',
    ]) {
      expect(productionContent).not.toMatch(new RegExp(`\\b${retiredSymbol}\\b`));
    }
    expect(productionContent).not.toMatch(/\bemailWorker\b/i);
    expect(productionSources.some(({ relativePath }) => (
      /(?:^|[/\\])emailWorker(?:\.(?:ts|js|cjs|mjs))?(?:[/\\]|$)/i.test(relativePath)
    ))).toBe(false);
    expect(retiredQueueNameSources.map((source) => source.relativePath)).toEqual(['queues/index.ts']);
    expect(retiredQueueNameSources[0].content).toContain(
      'Historical queue identifier retained only for read-only production inventory.',
    );
  });
});
