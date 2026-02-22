/**
 * useInstallPrompt — Captures the beforeinstallprompt event and provides
 * a way to show a custom install banner from anywhere in the app.
 *
 * Usage:
 *   const { canInstall, promptInstall, isInstalled, platform } = useInstallPrompt();
 *   if (canInstall) <button onClick={promptInstall}>Install</button>
 */
import { useState, useEffect, useCallback } from 'react';

interface BeforeInstallPromptEvent extends Event {
    readonly platforms: string[];
    readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
    prompt(): Promise<void>;
}

type Platform = 'standalone' | 'browser' | 'ios' | 'android' | 'unknown';

function detectPlatform(): Platform {
    // Check if already installed as standalone
    if (window.matchMedia('(display-mode: standalone)').matches) return 'standalone';
    if ((navigator as any).standalone === true) return 'standalone'; // iOS Safari

    const ua = navigator.userAgent.toLowerCase();
    if (/iphone|ipad|ipod/.test(ua)) return 'ios';
    if (/android/.test(ua)) return 'android';
    return 'browser';
}

export function useInstallPrompt() {
    const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
    const [isInstalled, setIsInstalled] = useState(false);
    const [platform, setPlatform] = useState<Platform>('unknown');

    useEffect(() => {
        setPlatform(detectPlatform());

        // Already running as PWA
        if (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone) {
            setIsInstalled(true);
            return;
        }

        const handleBeforeInstall = (e: Event) => {
            e.preventDefault();
            setDeferredPrompt(e as BeforeInstallPromptEvent);
        };

        const handleAppInstalled = () => {
            setIsInstalled(true);
            setDeferredPrompt(null);
            setPlatform('standalone');
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstall);
        window.addEventListener('appinstalled', handleAppInstalled);

        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
            window.removeEventListener('appinstalled', handleAppInstalled);
        };
    }, []);

    const promptInstall = useCallback(async (): Promise<boolean> => {
        if (!deferredPrompt) return false;
        try {
            await deferredPrompt.prompt();
            const { outcome } = await deferredPrompt.userChoice;
            setDeferredPrompt(null);
            return outcome === 'accepted';
        } catch {
            return false;
        }
    }, [deferredPrompt]);

    return {
        canInstall: !!deferredPrompt && !isInstalled,
        isInstalled,
        platform,
        isIOS: platform === 'ios',
        promptInstall,
    };
}
