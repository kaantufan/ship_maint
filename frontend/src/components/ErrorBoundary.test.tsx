import type { ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-i18next', () => ({
    withTranslation: () => (Component: ComponentType<Record<string, unknown>>) => (props: Record<string, unknown>) => <Component {...props} t={(key: string) => key} />,
}));

import ErrorBoundary from './ErrorBoundary';

function Thrower(): never {
    throw new Error('render failed');
}

describe('ErrorBoundary report', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('sends the error to the backend error report with its context', () => {
        window.history.replaceState(null, '', '/impersonate#code=one-time-code');
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        render(<ErrorBoundary><Thrower /></ErrorBoundary>);

        expect(fetchMock).toHaveBeenCalledWith('/api/error-report', expect.objectContaining({ method: 'POST' }));
        const payload = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
        expect(payload).toMatchObject({ type: 'FRONTEND_ERROR', message: 'render failed', endpoint: '/impersonate' });
        expect(payload.metadata.url).toMatch(/\/impersonate$/);
        expect(JSON.stringify(payload)).not.toContain('one-time-code');
        // No build SHA is set in tests, so no release key is sent.
        expect(payload.metadata).not.toHaveProperty('release');
    });
});
