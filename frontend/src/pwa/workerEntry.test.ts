import { beforeEach, describe, expect, it, vi } from 'vitest';

const { addEventListeners, createNerythServiceWorker } = vi.hoisted(() => ({
    addEventListeners: vi.fn(),
    createNerythServiceWorker: vi.fn(),
}));

vi.mock('./serviceWorker', () => ({
    createNerythServiceWorker,
}));

describe('service worker entry', () => {
    beforeEach(() => {
        vi.resetModules();
        addEventListeners.mockReset();
        createNerythServiceWorker.mockReset();
        createNerythServiceWorker.mockReturnValue({ addEventListeners });
    });

    it('installs the generated precache manifest on the Neryth worker', async () => {
        const manifest = [{ url: '/assets/app.js', revision: 'revision-1' }];
        Object.defineProperty(self, '__SW_MANIFEST', {
            configurable: true,
            value: manifest,
        });

        await import('./workerEntry');

        expect(createNerythServiceWorker).toHaveBeenCalledWith(manifest);
        expect(addEventListeners).toHaveBeenCalledOnce();
    });
});
