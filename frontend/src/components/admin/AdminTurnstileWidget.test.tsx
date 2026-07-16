import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AdminTurnstileWidget from './AdminTurnstileWidget';

describe('AdminTurnstileWidget', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        document.head.querySelectorAll('script[src*="challenges.cloudflare.com"]').forEach((script) => script.remove());
    });

    it('does not recreate the Cloudflare widget when the login form rerenders', () => {
        const renderWidget = vi.fn(() => 'widget-1');
        const onToken = vi.fn();
        const onError = vi.fn();
        const onExpired = vi.fn();
        vi.stubGlobal('turnstile', {
            render: renderWidget,
            reset: vi.fn(),
            remove: vi.fn(),
        });

        function Host() {
            const [value, setValue] = useState('');
            return (
                <>
                    <input aria-label="email" value={value} onChange={(event) => setValue(event.target.value)} />
                    <AdminTurnstileWidget sitekey="site-key" onToken={onToken} onError={onError} onExpired={onExpired} />
                </>
            );
        }

        render(<Host />);
        expect(renderWidget).toHaveBeenCalledTimes(1);
        fireEvent.change(screen.getByLabelText('email'), { target: { value: 'admin@example.test' } });
        expect(renderWidget).toHaveBeenCalledTimes(1);
    });
});
