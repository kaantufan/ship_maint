export type DocumentEmbeddingScopeCliOptions = {
    help: boolean;
    companyId: string;
    apply: boolean;
};

function readValue(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    if (index >= 0) return args[index + 1];
    return args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function parseDocumentEmbeddingScopeCliArgs(
    args: string[],
): DocumentEmbeddingScopeCliOptions {
    const known = new Set(['--help', '--apply', '--company-id', '--confirm-company-id']);
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        const name = arg.split('=')[0];
        if (!known.has(name)) throw new Error(`Unknown argument: ${arg}`);
        if ((name === '--company-id' || name === '--confirm-company-id') && !arg.includes('=')) {
            index += 1;
            if (!args[index] || args[index].startsWith('--')) {
                throw new Error(`${name} requires a value`);
            }
        }
    }

    if (args.includes('--help')) return { help: true, companyId: '', apply: false };

    const companyId = readValue(args, '--company-id')?.trim() ?? '';
    if (!companyId) throw new Error('--company-id is required');

    const apply = args.includes('--apply');
    const confirmation = readValue(args, '--confirm-company-id')?.trim();
    if (apply && confirmation !== companyId) {
        throw new Error('APPLY requires --confirm-company-id to exactly match --company-id');
    }

    return { help: false, companyId, apply };
}
