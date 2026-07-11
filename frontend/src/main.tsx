import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import App from './App';
import './i18n';
import './index.css';
import { initSentry } from './utils/sentry';
import { purgeLegacyApiCache } from './utils/cacheSecurity';

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 30, // 30 seconds — keep data fresh across page navigations
            retry: 1,
            refetchOnWindowFocus: true, // refetch when user returns to tab
        }
    }
});

function renderApplication() {
    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <QueryClientProvider client={queryClient}>
                <App />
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
                        error: {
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
