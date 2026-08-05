export interface InitialAdminCliOptions { email: string; name: string }

export function parseInitialAdminArgs(args: string[]): InitialAdminCliOptions | { help: true } {
    if (args.length === 1 && args[0] === '--help') return { help: true };
    if (args.some((arg) => arg.startsWith('--') && /password/i.test(arg))) {
        throw new Error('Password argv/env flags are forbidden');
    }
    const values = new Map<string, string>();
    for (let index = 0; index < args.length; index += 1) {
        const flag = args[index];
        if (flag !== '--email' && flag !== '--name') throw new Error(`Unknown argument: ${flag}`);
        if (values.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
        const value = args[index + 1];
        if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
        values.set(flag, value);
        index += 1;
    }
    const email = values.get('--email');
    const name = values.get('--name');
    if (!email || !name) throw new Error('--email and --name are required');
    return { email, name };
}

export function readHiddenTty(prompt: string): Promise<string> {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
        throw new Error('A controlling TTY is required; credentials cannot come from argv, environment, or logs');
    }
    return new Promise((resolve, reject) => {
        let value = '';
        const input = process.stdin;
        const finish = (error?: Error) => {
            input.setRawMode?.(false);
            input.pause();
            input.removeListener('data', onData);
            process.stdout.write('\n');
            if (error) reject(error); else resolve(value);
        };
        const onData = (chunk: Buffer | string) => {
            for (const character of chunk.toString('utf8')) {
                if (character === '\u0003') return finish(new Error('Credential prompt cancelled'));
                if (character === '\r' || character === '\n') return finish();
                if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
                else value += character;
            }
        };
        process.stdout.write(prompt);
        input.setRawMode(true);
        input.resume();
        input.on('data', onData);
    });
}
