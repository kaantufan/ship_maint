import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../config/database';
import { ingestSystemKbDocument } from '../services/ai/systemKbIngestionService';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const file = arg('--file');
  const slug = arg('--slug');
  const language = arg('--language') || 'en';
  const version = arg('--version');
  const title = arg('--title') || slug;
  if (!file || !slug || !version || !title) throw new Error('Usage: --file <local-markdown> --slug <slug> --version <version> --title <title> [--language <lang>]');
  if (/^[a-z][a-z+.-]*:\/\//i.test(file)) throw new Error('SYSTEM_KB_LOCAL_FILE_REQUIRED');
  const absolute = path.resolve(file);
  const markdown = await readFile(absolute, 'utf8');
  const result = await ingestSystemKbDocument(prisma, { slug, language, version, title, markdown });
  console.log(JSON.stringify({ ...result, source: 'local-file', file: path.basename(absolute) }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'System KB ingestion failed');
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
