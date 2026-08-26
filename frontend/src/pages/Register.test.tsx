import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockAuthAPI } = vi.hoisted(() => ({ mockAuthAPI: { register: vi.fn() } }));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
vi.mock('../components/PublicTurnstile', () => ({
    default: ({ onToken, resetKey }: { onToken: (token: string) => void; resetKey: number }) => (
        <button type="button" data-testid="turnstile" data-reset-key={resetKey} onClick={() => onToken('turnstile-token')}>
            Complete challenge
        </button>
    ),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: unknown) => typeof fallback === 'string' ? fallback : key,
        i18n: { language: 'en' },
    }),
}));

import Register, { selfRegistrationLegalUrls } from './Register';

// The consent checkbox must name both documents it accepts, so its accessible
// name mirrors the full visible label instead of only the opening clause.
const LEGAL_CONSENT_NAME = 'register.acceptLegal register.termsLink register.and register.privacyLink';

function renderPage() {
    return render(<MemoryRouter><Register /></MemoryRouter>);
}

async function completeForm(options: { marketing?: boolean; challenge?: boolean } = {}) {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('register.companyName'), 'Pilot Co');
    await user.type(screen.getByLabelText('register.subdomain'), 'pilot-co');
    await user.type(screen.getByLabelText('register.fullName'), 'Pilot Admin');
    await user.type(screen.getByLabelText('register.email'), 'pilot@example.com');
    await user.type(screen.getByLabelText('register.password'), 'StrongPass123');
    await user.type(screen.getByLabelText('register.confirmPassword'), 'StrongPass123');
    await user.click(screen.getByRole('checkbox', { name: LEGAL_CONSENT_NAME }));
    if (options.marketing) await user.click(screen.getByRole('checkbox', { name: 'register.marketingConsent' }));
    if (options.challenge !== false) await user.click(screen.getByTestId('turnstile'));
    return user;
}

describe('Register public evaluation surface', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.register.mockResolvedValue({
            success: true,
            data: {
                status: 'PENDING_EMAIL_VERIFICATION',
                delivery: { status: 'QUEUED', accepted: false, delivered: false, inboxPlacement: 'UNKNOWN' },
            },
        });
    });

    it('links to the generated English and Turkish legal slugs', () => {
        expect(selfRegistrationLegalUrls('en-US')).toEqual({
            terms: 'https://neryth.com/en/terms/',
            privacy: 'https://neryth.com/en/privacy/',
        });
        expect(selfRegistrationLegalUrls('tr-TR')).toEqual({
            terms: 'https://neryth.com/tr/kullanim-kosullari/',
            privacy: 'https://neryth.com/tr/gizlilik/',
        });
    });

    it('always renders the evaluation form without a client-side enable flag', () => {
        renderPage();

        expect(screen.getByRole('heading', { name: 'register.title' })).toBeInTheDocument();
        expect(screen.getByRole('form', { name: 'register.formLabel' })).toBeInTheDocument();
        expect(screen.queryByText('Registration is invite-only')).not.toBeInTheDocument();
        expect(screen.getByText('register.evaluationSummary')).toBeInTheDocument();
    });

    it('uses password-manager semantics, explicit labels, logical layout, and keyboard order', () => {
        renderPage();
        const form = screen.getByRole('form', { name: 'register.formLabel' });
        const fields = within(form).getAllByRole('textbox').map((node) => node.id);

        expect(fields).toEqual([
            'register-companyName', 'register-subdomain', 'register-name', 'register-email',
        ]);
        expect(screen.getByLabelText('register.companyName')).toHaveAttribute('autocomplete', 'organization');
        expect(screen.getByLabelText('register.fullName')).toHaveAttribute('autocomplete', 'name');
        expect(screen.getByLabelText('register.email')).toHaveAttribute('autocomplete', 'email');
        expect(screen.getByLabelText('register.password')).toHaveAttribute('autocomplete', 'new-password');
        expect(screen.getByLabelText('register.confirmPassword')).toHaveAttribute('autocomplete', 'new-password');
        expect(screen.getByLabelText('register.companyName')).toHaveAttribute('placeholder', 'register.companyName');
        expect(screen.getByLabelText('register.subdomain')).toHaveAttribute('placeholder', 'register.subdomain');
        expect(screen.getByLabelText('register.fullName')).toHaveAttribute('placeholder', 'register.fullName');
        expect(screen.getByLabelText('register.email')).toHaveAttribute('placeholder', 'register.email');
        expect(screen.getByLabelText('register.password')).toHaveAttribute('placeholder', 'register.password');
        expect(screen.getByLabelText('register.confirmPassword')).toHaveAttribute('placeholder', 'register.confirmPassword');
        expect(screen.getAllByText('*', { selector: '[aria-hidden="true"]' })).toHaveLength(7);
        for (const field of [
            'register.companyName', 'register.subdomain', 'register.fullName',
            'register.email', 'register.password', 'register.confirmPassword',
        ]) expect(screen.getByLabelText(field)).toBeRequired();
        expect(screen.getByRole('checkbox', { name: LEGAL_CONSENT_NAME })).toBeRequired();
        expect(form).toHaveAttribute('dir', 'auto');
        expect(form.className).not.toMatch(/\b(?:ml|mr)-/);
    });

    it('submits exact legal versions, separate optional marketing consent, and the one-shot Turnstile token', async () => {
        renderPage();
        const user = await completeForm({ marketing: true });
        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        await waitFor(() => expect(mockAuthAPI.register).toHaveBeenCalledWith({
            companyName: 'Pilot Co',
            subdomain: 'pilot-co',
            name: 'Pilot Admin',
            email: 'pilot@example.com',
            password: 'StrongPass123',
            turnstileToken: 'turnstile-token',
            acceptedTerms: true,
            termsVersion: '2026-08-24',
            acceptedPrivacy: true,
            privacyVersion: '2026-08-24',
            marketingConsent: true,
        }));
        expect(screen.getByRole('heading', { name: 'register.pendingTitle' })).toBeInTheDocument();
        expect(screen.getByText('register.queuedTruth')).toBeInTheDocument();
        expect(screen.getByText('register.inboxGuidance')).toBeInTheDocument();
    });

    it('requires legal consent and restores focus to the error summary', async () => {
        renderPage();
        const user = await completeForm();
        await user.click(screen.getByRole('checkbox', { name: LEGAL_CONSENT_NAME }));
        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('register.legalRequired');
        expect(alert).toHaveFocus();
        expect(mockAuthAPI.register).not.toHaveBeenCalled();
    });

    it('suppresses double submit while a slow request is pending', async () => {
        let resolveRequest!: (value: unknown) => void;
        mockAuthAPI.register.mockReturnValue(new Promise((resolve) => { resolveRequest = resolve; }));
        renderPage();
        await completeForm();
        const submit = screen.getByRole('button', { name: 'register.createAccount' });

        fireEvent.submit(submit.closest('form')!);
        fireEvent.submit(submit.closest('form')!);

        expect(mockAuthAPI.register).toHaveBeenCalledTimes(1);
        expect(submit).toBeDisabled();
        expect(screen.getByRole('status')).toHaveTextContent('register.creating');
        resolveRequest({
            success: true,
            data: {
                status: 'PENDING_EMAIL_VERIFICATION',
                delivery: { status: 'QUEUED', accepted: false, delivered: false, inboxPlacement: 'UNKNOWN' },
            },
        });
        await waitFor(() => expect(screen.getByRole('heading', { name: 'register.pendingTitle' })).toBeInTheDocument());
    });

    it('uses a generic retryable error, resets Turnstile, and does not disclose account existence', async () => {
        mockAuthAPI.register.mockRejectedValue({
            response: { data: { error: { code: 'REGISTRATION_CONFLICT', message: 'Email already exists' } } },
        });
        renderPage();
        const user = await completeForm();
        expect(screen.getByTestId('turnstile')).toHaveAttribute('data-reset-key', '0');

        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('register.failedToast');
        expect(document.body).not.toHaveTextContent('Email already exists');
        expect(screen.getByTestId('turnstile')).toHaveAttribute('data-reset-key', '1');
        expect(alert).toHaveFocus();
        expect(screen.getByRole('button', { name: 'register.createAccount' })).toBeEnabled();
    });

    it('explains when registration is operationally unavailable without exposing backend detail', async () => {
        mockAuthAPI.register.mockRejectedValue({
            response: {
                data: {
                    error: {
                        code: 'REGISTRATION_DISABLED',
                        message: 'Registration is currently unavailable.',
                    },
                },
            },
        });
        renderPage();
        const user = await completeForm();

        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('register.unavailable');
        expect(alert).not.toHaveTextContent('Registration is currently unavailable.');
    });
});
