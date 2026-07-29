import { memo, useEffect, useRef } from 'react';
import { createAdminTurnstileOptions } from '../../lib/turnstile';

interface AdminTurnstileWidgetProps {
    sitekey: string;
    onToken: (token: string) => void;
    onError: () => void;
    onExpired: () => void;
}

export default memo(function AdminTurnstileWidget({ sitekey, onToken, onError, onExpired }: AdminTurnstileWidgetProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string | undefined>(undefined);

    useEffect(() => {
        let mounted = true;

        const renderWidget = () => {
            if (!mounted || !containerRef.current || !window.turnstile || widgetIdRef.current) return;
            widgetIdRef.current = window.turnstile.render(
                containerRef.current,
                createAdminTurnstileOptions(sitekey, onToken, onError, onExpired),
            );
        };

        if (window.turnstile) {
            renderWidget();
        } else {
            const script = document.createElement('script');
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            script.onload = renderWidget;
            document.head.appendChild(script);
        }

        return () => {
            mounted = false;
            const turnstile = window.turnstile as typeof window.turnstile & { remove?: (widgetId?: string) => void };
            if (widgetIdRef.current && turnstile?.remove) turnstile.remove(widgetIdRef.current);
            widgetIdRef.current = undefined;
        };
    }, [onError, onExpired, onToken, sitekey]);

    return <div className="flex justify-center"><div ref={containerRef} /></div>;
});
