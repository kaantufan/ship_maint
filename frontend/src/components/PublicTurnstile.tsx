import { useEffect, useRef } from 'react';
import { createTurnstileOptions } from '../lib/turnstile';

const SCRIPT_ID = 'neryth-turnstile-script';
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

type TurnstileApi = {
    render: (container: string | HTMLElement, options: ReturnType<typeof createTurnstileOptions>) => string;
    reset: (widgetId?: string) => void;
    remove?: (widgetId?: string) => void;
};

function turnstileApi(): TurnstileApi | undefined {
    return (window as Window & { turnstile?: TurnstileApi }).turnstile;
}

interface PublicTurnstileProps {
    action: string;
    onToken: (token: string) => void;
    resetKey: number;
}

export default function PublicTurnstile({ action, onToken, resetKey }: PublicTurnstileProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string>();
    const onTokenRef = useRef(onToken);
    const previousResetKeyRef = useRef(resetKey);
    const siteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();

    useEffect(() => {
        onTokenRef.current = onToken;
    }, [onToken]);

    useEffect(() => {
        if (!siteKey) return undefined;
        let mounted = true;

        const renderWidget = () => {
            const api = turnstileApi();
            if (!mounted || !api || !containerRef.current || widgetIdRef.current) return;
            widgetIdRef.current = api.render(containerRef.current, createTurnstileOptions(
                siteKey,
                action,
                (token) => onTokenRef.current(token),
                () => onTokenRef.current(''),
                () => onTokenRef.current(''),
            ));
        };

        const existingScript = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
        if (turnstileApi()) {
            renderWidget();
        } else if (existingScript) {
            existingScript.addEventListener('load', renderWidget, { once: true });
        } else {
            const script = document.createElement('script');
            script.id = SCRIPT_ID;
            script.src = SCRIPT_URL;
            script.async = true;
            script.defer = true;
            script.addEventListener('load', renderWidget, { once: true });
            document.head.appendChild(script);
        }

        return () => {
            mounted = false;
            existingScript?.removeEventListener('load', renderWidget);
            const api = turnstileApi();
            if (widgetIdRef.current && api?.remove) api.remove(widgetIdRef.current);
            widgetIdRef.current = undefined;
            onTokenRef.current('');
        };
    }, [action, siteKey]);

    useEffect(() => {
        if (previousResetKeyRef.current === resetKey) return;
        previousResetKeyRef.current = resetKey;
        onTokenRef.current('');
        const api = turnstileApi();
        if (widgetIdRef.current && api) api.reset(widgetIdRef.current);
    }, [resetKey]);

    if (!siteKey) return null;

    return <div ref={containerRef} className="min-h-[65px]" data-testid="public-turnstile" />;
}
