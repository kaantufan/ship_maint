import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import { MotionConfig } from 'framer-motion';
import App from './App';
import './i18n';
import './index.css';
import { initSentry } from './utils/sentry';
import { purgeLegacyApiCache } from './utils/cacheSecurity';
import { appQueryClient } from './services/queryClient';

function renderApplication() {
    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <QueryClientProvider client={appQueryClient}>
                {/* A11Y-16: honour prefers-reduced-motion for every framer-motion animation */}
                <MotionConfig reducedMotion="user">
                    <App />
                </MotionConfig>
                <Toaster
                    position="top-right"
                    toastOptions={{
                        duration: 4000,
                        style: {
                            background: '#363636',
                            color: '#fff',
                        },
                        success: {
                            iconTheme: {
                                primary: '#22c55e',
                                secondary: '#fff',
                            },
                        },
                        // A11Y-10: errors stay long enough to read and are announced assertively.
                        error: {
                            duration: 8000,
                            ariaProps: { role: 'alert', 'aria-live': 'assertive' },
                            iconTheme: {
                                primary: '#ef4444',
                                secondary: '#fff',
                            },
                        },
                    }}
                />
            </QueryClientProvider>
        </React.StrictMode>
    );
}

async function bootstrapApplication() {
    // A previous service worker cached authenticated API responses by URL only.
    // Purge that cross-session cache before any React query can issue a request.
    const reloadWithoutLegacyWorker = await purgeLegacyApiCache();
    if (reloadWithoutLegacyWorker) {
        window.location.reload();
        return;
    }

    // The CMMS shell must never wait for optional monitoring code. Initialize
    // Sentry in the background after scheduling the first React render.
    renderApplication();
    void initSentry()
        .catch((error: unknown) => {
            console.error('[ErrorTracking] Failed to initialize Sentry', error);
        });
}

void bootstrapApplication().catch((error: unknown) => {
    // Fail closed: an older NetworkFirst worker must not render cached tenant
    // data if its cache cannot be deleted or the worker cannot be disabled.
    console.error('[Security] Failed to purge legacy API cache', error);
});
