// Presentation-only runtime. No production credentials, storage or network.
const snapshot = { phase: 'SIGNED_OUT', errorCode: null };
const runtime = { signIn: async () => { throw new Error('PRESENTATION_PREVIEW_ONLY'); } };
export const useMobileRuntime = () => ({ runtime, snapshot });
