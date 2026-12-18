import React, { Component, type ReactNode } from 'react';
import { Warning as AlertTriangle, ArrowsClockwise as RefreshCw, House as Home } from '@phosphor-icons/react';
import { withTranslation, type WithTranslation } from 'react-i18next';
import { frontendReleaseSha } from '../lib/releaseIdentity';

interface ErrorBoundaryProps extends WithTranslation {
    children: ReactNode;
    fallback?: ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
    errorInfo: React.ErrorInfo | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = {
            hasError: false,
            error: null,
            errorInfo: null,
        };
    }

    static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        this.setState({ errorInfo });
        console.error('ErrorBoundary caught an error:', error, errorInfo);

        // Report to backend error tracking (fire and forget)
        try {
            const payload = {
                type: 'FRONTEND_ERROR',
                severity: 'error',
                message: error.message,
                stackTrace: error.stack || '',
                endpoint: window.location.pathname,
                metadata: {
                    componentStack: errorInfo.componentStack?.slice(0, 2000),
                    userAgent: navigator.userAgent,
                    // The fragment can hold a one-time handoff code; never report it.
                    url: window.location.href.split('#')[0],
                    release: frontendReleaseSha() ?? undefined,
                },
            };
            fetch('/api/error-report', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                credentials: 'include',
            }).catch(() => { /* silently ignore reporting failures */ });
        } catch {
            // Don't let error reporting break the error boundary
        }
    }

    handleReset = () => {
        this.setState({ hasError: false, error: null, errorInfo: null });
    };

    handleGoHome = () => {
        this.setState({ hasError: false, error: null, errorInfo: null });
        window.location.href = '/';
    };

    render() {
        if (this.state.hasError) {
            if (this.props.fallback) {
                return this.props.fallback;
            }

            const { t } = this.props;

            return (
                <div className="min-h-screen bg-n-panel-alt flex items-center justify-center p-4">
                    <div className="max-w-md w-full bg-n-panel border border-n-border rounded-lg shadow-elevated p-8 text-center">
                        <div className="w-16 h-16 bg-n-crit/10 rounded-full flex items-center justify-center mx-auto mb-6">
                            <AlertTriangle className="w-8 h-8 text-n-crit" />
                        </div>

                        <h1 className="text-2xl font-bold text-n-text mb-2">
                            {t('errorBoundary.title')}
                        </h1>

                        <p className="text-n-muted mb-6">
                            {t('errorBoundary.body')}
                        </p>

                        {import.meta.env.DEV && this.state.error && (
                            <details className="mb-6 text-left">
                                <summary className="cursor-pointer text-sm font-medium text-n-muted hover:text-n-text-sub">
                                    Error Details (Development)
                                </summary>
                                <pre className="mt-2 p-3 bg-n-panel-alt rounded-lg text-xs text-n-crit overflow-auto max-h-40">
                                    {this.state.error.message}
                                    {'\n\n'}
                                    {this.state.error.stack}
                                </pre>
                            </details>
                        )}

                        <div className="flex gap-3 justify-center">
                            <button
                                onClick={this.handleReset}
                                className="inline-flex items-center gap-2 px-4 py-2.5 bg-n-accent text-[rgb(var(--n-on-accent))] rounded-lg hover:bg-n-accent/90 transition-colors duration-200 font-medium"
                            >
                                <RefreshCw className="w-4 h-4" />
                                {t('common.tryAgain')}
                            </button>

                            <button
                                onClick={this.handleGoHome}
                                className="inline-flex items-center gap-2 px-4 py-2.5 bg-n-panel-alt text-n-text-sub rounded-lg hover:bg-n-panel-alt/80 transition-colors duration-200 font-medium border border-n-border"
                            >
                                <Home className="w-4 h-4" />
                                {t('notFound.homePage')}
                            </button>
                        </div>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}

export default withTranslation()(ErrorBoundary);
