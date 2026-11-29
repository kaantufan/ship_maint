import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockAuthAPI, tCalls } = vi.hoisted(() => ({
    mockAuthAPI: { register: vi.fn(), registerConfig: vi.fn() },
    tCalls: [] as Array<[string, unknown]>,
}));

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
        t: (key: string, fallback?: unknown) => { tCalls.push([key, fallback]); return typeof fallback === 'string' ? fallback : key; },
        i18n: { language: 'en' },
    }),
}));

import Register, { selfRegistrationLegalUrls } from './Register';

// The consent checkbox must name both documents it accepts, so its accessible
// name mirrors the full visible label instead of only the opening clause.
const LEGAL_CONSENT_NAME = 'register.acceptLegal register.termsLink register.and register.privacyLink';

// The page shows a loading state until GET /register/config answers.
async function renderPage() {
    render(<MemoryRouter><Register /></MemoryRouter>);
    await screen.findByRole('form');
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
        tCalls.length = 0;
        mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'evaluation', plan: 'evaluation' });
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

    it('always renders the evaluation form without a client-side enable flag', async () => {
        await renderPage();

        expect(screen.getByRole('heading', { name: 'register.title' })).toBeInTheDocument();
        expect(screen.getByRole('form', { name: 'register.formLabel' })).toBeInTheDocument();
        expect(screen.queryByText('Registration is invite-only')).not.toBeInTheDocument();
        expect(screen.getByText('register.evaluationSummary')).toBeInTheDocument();
    });

    it('uses password-manager semantics, explicit labels, logical layout, and keyboard order', async () => {
        await renderPage();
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
        await renderPage();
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
            termsVersion: '2026-11-14',
            acceptedPrivacy: true,
            privacyVersion: '2026-11-14',
            marketingConsent: true,
        }));
        expect(screen.getByRole('heading', { name: 'register.pendingTitle' })).toBeInTheDocument();
        expect(screen.getByText('register.queuedTruth')).toBeInTheDocument();
        expect(screen.getByText('register.inboxGuidance')).toBeInTheDocument();
    });

    it('names both silent causes after the generic 202 and returns to the form to change the code', async () => {
        await renderPage();
        const user = await completeForm();
        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        expect(await screen.findByText('register.noEmailHint')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'register.tryDifferentCode' }));

        const subdomain = await screen.findByLabelText('register.subdomain');
        expect(subdomain).toHaveValue('pilot-co');
        await waitFor(() => expect(subdomain).toHaveFocus());
        expect(screen.getByLabelText('register.email')).toHaveValue('pilot@example.com');
    });

    it('requires legal consent and restores focus to the error summary', async () => {
        await renderPage();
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
        await renderPage();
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
        await renderPage();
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

    it('swaps to the unavailable state when the server says registration is disabled, without backend detail', async () => {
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
        await renderPage();
        const user = await completeForm();

        await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

        expect(await screen.findByRole('heading', { name: 'register.unavailableTitle' })).toBeInTheDocument();
        expect(screen.getByText('register.unavailable')).toBeInTheDocument();
        expect(screen.queryByRole('form')).not.toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('Registration is currently unavailable.');
    });

    describe('registration mode from GET /register/config', () => {
        it('shows a loading state first and no form until the config answers', async () => {
            let resolveConfig!: (value: unknown) => void;
            mockAuthAPI.registerConfig.mockReturnValue(new Promise((resolve) => { resolveConfig = resolve; }));
            render(<MemoryRouter><Register /></MemoryRouter>);

            expect(screen.getByRole('status')).toHaveTextContent('common.loading');
            expect(screen.queryByRole('form')).not.toBeInTheDocument();
            resolveConfig({ mode: 'evaluation', plan: 'evaluation' });
            expect(await screen.findByRole('form', { name: 'register.formLabel' })).toBeInTheDocument();
        });

        it('open: shows the free-plan copy with the catalog limits and the free call to action', async () => {
            mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'open', plan: 'free' });
            await renderPage();

            expect(screen.getByRole('heading', { name: 'register.openTitle' })).toBeInTheDocument();
            expect(screen.getByRole('form', { name: 'register.openFormLabel' })).toBeInTheDocument();
            expect(screen.getByText('register.openSummary')).toBeInTheDocument();
            expect(screen.queryByText('register.evaluationSummary')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'register.openCreateAccount' })).toBeInTheDocument();
        });

        it('open: passes the Free plan limits from the commercial catalog into the summary', async () => {
            mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'open', plan: 'free' });
            await renderPage();

            expect(tCalls).toContainEqual(['register.openSummary', { users: 3, facilities: 1, storageMiB: 250, aiAssists: 10 }]);
        });

        it('open: the generic 202 still ends on the unchanged check-your-inbox screen', async () => {
            mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'open', plan: 'free' });
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.openCreateAccount' }));

            expect(await screen.findByRole('heading', { name: 'register.pendingTitle' })).toBeInTheDocument();
            expect(screen.getByText('register.queuedTruth')).toBeInTheDocument();
        });

        it('disabled: shows the unavailable state up front with a sign-in link and no form', async () => {
            mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'disabled', plan: null });
            render(<MemoryRouter><Register /></MemoryRouter>);

            expect(await screen.findByRole('heading', { name: 'register.unavailableTitle' })).toBeInTheDocument();
            expect(screen.getByText('register.unavailable')).toBeInTheDocument();
            expect(screen.getByRole('link', { name: 'register.signIn' })).toHaveAttribute('href', '/login');
            expect(screen.queryByRole('form')).not.toBeInTheDocument();
        });

        it.each([
            ['a failed call', () => mockAuthAPI.registerConfig.mockRejectedValue(new Error('network'))],
            ['an unknown mode', () => mockAuthAPI.registerConfig.mockResolvedValue({ mode: 'beta', plan: null })],
        ])('falls back to the unchanged evaluation form on %s and lets the submit decide', async (_label, arrange) => {
            arrange();
            await renderPage();

            expect(screen.getByRole('form', { name: 'register.formLabel' })).toBeInTheDocument();
            expect(screen.getByText('register.evaluationSummary')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'register.createAccount' })).toBeInTheDocument();
        });
    });

    describe('POST /register error outcomes', () => {
        const fail = (code: string, details?: unknown) => mockAuthAPI.register.mockRejectedValue({
            response: { data: { success: false, error: { code, message: 'English backend text' }, ...(details ? { details } : {}) } },
        });

        it.each([
            ['INVALID_SYNTAX', 'register.emailUndeliverable.INVALID_SYNTAX'],
            ['DISPOSABLE_DOMAIN', 'register.emailUndeliverable.DISPOSABLE_DOMAIN'],
            ['DOMAIN_NOT_FOUND', 'register.emailUndeliverable.DOMAIN_NOT_FOUND'],
            ['DOMAIN_NO_MAIL', 'register.emailUndeliverable.DOMAIN_NO_MAIL'],
            ['MAILBOX_NOT_FOUND', 'register.emailUndeliverable.MAILBOX_NOT_FOUND'],
            ['PREVIOUSLY_BOUNCED', 'register.emailUndeliverable.PREVIOUSLY_BOUNCED'],
            ['SOME_FUTURE_REASON', 'register.emailUndeliverable.generic'],
        ])('EMAIL_UNDELIVERABLE %s shows a field error on the e-mail and keeps every input', async (reason, copy) => {
            fail('EMAIL_UNDELIVERABLE', { reason });
            await renderPage();
            const user = await completeForm({ marketing: true });

            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            const emailError = await screen.findByText(copy);
            expect(emailError).toHaveAttribute('role', 'alert');
            const email = screen.getByLabelText('register.email');
            expect(email).toHaveAttribute('aria-invalid', 'true');
            expect(email).toHaveAttribute('aria-describedby', emailError.id);
            expect(email).toHaveFocus();
            expect(email).toHaveValue('pilot@example.com');
            expect(screen.getByLabelText('register.companyName')).toHaveValue('Pilot Co');
            expect(screen.getByLabelText('register.subdomain')).toHaveValue('pilot-co');
            expect(screen.getByLabelText('register.password')).toHaveValue('StrongPass123');
            expect(screen.getByRole('checkbox', { name: LEGAL_CONSENT_NAME })).toBeChecked();
            expect(screen.getByRole('checkbox', { name: 'register.marketingConsent' })).toBeChecked();
            expect(screen.getByTestId('turnstile')).toHaveAttribute('data-reset-key', '1');
            expect(document.body).not.toHaveTextContent('English backend text');

            await user.type(email, 'x');
            expect(screen.queryByText(copy)).not.toBeInTheDocument();
        });

        it('EMAIL_UNDELIVERABLE without details falls back to the generic e-mail copy', async () => {
            fail('EMAIL_UNDELIVERABLE');
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            expect(await screen.findByText('register.emailUndeliverable.generic')).toBeInTheDocument();
        });

        it('REGISTRATION_TEMPORARILY_LIMITED (429) explains the global limit and keeps the form', async () => {
            fail('REGISTRATION_TEMPORARILY_LIMITED');
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            const alert = await screen.findByRole('alert');
            expect(alert).toHaveTextContent('register.temporarilyLimited');
            expect(screen.getByLabelText('register.email')).toHaveValue('pilot@example.com');
            expect(screen.getByRole('button', { name: 'register.createAccount' })).toBeEnabled();
        });

        it.each([
            ['REGISTRATION_RATE_LIMITED', 'register.rateLimited'],
            ['TURNSTILE_FAILED', 'errors.TURNSTILE_FAILED'],
            ['REGISTRATION_FAILED', 'register.failedToast'],
            ['INVALID_REGISTRATION', 'register.failedToast'],
        ])('%s shows %s as a form error', async (code, copy) => {
            fail(code);
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            expect(await screen.findByRole('alert')).toHaveTextContent(copy);
            expect(screen.getByTestId('turnstile')).toHaveAttribute('data-reset-key', '1');
        });

        it('LEGAL_CONSENT_REQUIRED clears the consent box so it is given again', async () => {
            fail('LEGAL_CONSENT_REQUIRED');
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            expect(await screen.findByRole('alert')).toHaveTextContent('register.legalOutdated');
            expect(screen.getByRole('checkbox', { name: LEGAL_CONSENT_NAME })).not.toBeChecked();
        });

        it.each([
            ['INVALID_ORGANIZATION_CODE', 'register-subdomain', 'register.subdomainRejected'],
            ['INVALID_PASSWORD_POLICY', 'register-password', 'auth.passwordPolicy'],
        ])('%s is shown on its own field', async (code, fieldId, copy) => {
            fail(code);
            await renderPage();
            const user = await completeForm();
            await user.click(screen.getByRole('button', { name: 'register.createAccount' }));

            expect(await screen.findByText(copy)).toHaveAttribute('id', `${fieldId}-error`);
            expect(document.getElementById(fieldId)).toHaveFocus();
        });
    });
});
