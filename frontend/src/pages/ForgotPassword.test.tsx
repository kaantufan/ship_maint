import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createInstance, type i18n } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import de from '../i18n/locales/de.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ko from '../i18n/locales/ko.json';
import pt from '../i18n/locales/pt.json';
import ru from '../i18n/locales/ru.json';
import zh from '../i18n/locales/zh.json';
import ar from '../i18n/locales/ar.json';

const { mockAuthAPI } = vi.hoisted(() => ({
    mockAuthAPI: { forgotPassword: vi.fn() },
}));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: any) => (
            <div {...props}>{children}</div>
        ),
    },
}));

import ForgotPassword from './ForgotPassword';

const locales = { en, tr, de, es, fr, ja, ko, pt, ru, zh, ar } as const;

async function renderPage(language: 'en' | 'tr', hostname = 'tenant.neryth.com'): Promise<i18n> {
    const originalWindow = window;
    const testWindow = Object.create(originalWindow) as Window;
    Object.defineProperty(testWindow, 'location', {
        configurable: true,
        value: { ...originalWindow.location, hostname },
    });
    vi.stubGlobal('window', testWindow);
    const instance = createInstance();
    await instance.use(initReactI18next).init({
        resources: {
            en: { translation: en },
            tr: { translation: tr },
        },
        lng: language,
        fallbackLng: 'en',
        interpolation: { escapeValue: false },
    });

    render(
        <I18nextProvider i18n={instance}>
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <ForgotPassword />
            </MemoryRouter>
        </I18nextProvider>,
    );
    return instance;
}

describe('ForgotPassword delivery truth', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.forgotPassword.mockResolvedValue({ accepted: true });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('requires and submits a normalized organization only on the shared application host', async () => {
        await renderPage('en', 'app.neryth.com');

        fireEvent.change(screen.getByLabelText(en.auth.organization), {
            target: { value: '  ACME-Maritime  ' },
        });
        fireEvent.change(screen.getByLabelText(en.forgotPassword.emailLabel), {
            target: { value: 'person@example.com' },
        });
        fireEvent.click(screen.getByRole('button', { name: en.forgotPassword.sendLink }));

        await waitFor(() => expect(mockAuthAPI.forgotPassword).toHaveBeenCalledWith(
            'person@example.com',
            'acme-maritime',
        ));
    });

    it('hides organization on tenant hosts', async () => {
        await renderPage('en', 'acme.neryth.com');

        expect(screen.queryByLabelText(en.auth.organization)).not.toBeInTheDocument();
    });

    it('keeps the successful English response enumeration-safe without claiming delivery', async () => {
        await renderPage('en');

        fireEvent.change(screen.getByLabelText(en.forgotPassword.emailLabel), {
            target: { value: 'person@example.com' },
        });
        fireEvent.click(screen.getByRole('button', { name: en.forgotPassword.sendLink }));

        await waitFor(() => expect(mockAuthAPI.forgotPassword).toHaveBeenCalledWith('person@example.com'));
        expect(await screen.findByRole('heading', { name: en.forgotPassword.checkEmailTitle })).toBeInTheDocument();
        expect(screen.getByText(en.forgotPassword.checkEmailDesc)).toBeInTheDocument();
        expect(en.forgotPassword.checkEmailDesc).toBe(
            'If an account exists for that email, the password reset request was accepted and submission was initiated. Delivery and inbox placement are not guaranteed. Check Spam or Junk.',
        );
        expect(document.body.textContent).not.toMatch(/we(?:'ve| have) sent|email (?:was )?sent|delivered to|inbox (?:placement )?(?:is )?confirmed/i);
    });

    it('uses the same enumeration-safe contract in the real Turkish resource', async () => {
        await renderPage('tr');

        fireEvent.change(screen.getByLabelText(tr.forgotPassword.emailLabel), {
            target: { value: 'kisi@example.com' },
        });
        fireEvent.click(screen.getByRole('button', { name: tr.forgotPassword.sendLink }));

        expect(await screen.findByRole('heading', { name: tr.forgotPassword.checkEmailTitle })).toBeInTheDocument();
        expect(screen.getByText(tr.forgotPassword.checkEmailDesc)).toBeInTheDocument();
        expect(tr.forgotPassword.checkEmailDesc).toBe(
            'Bu e-posta adresiyle eşleşen bir hesap varsa şifre sıfırlama talebi kabul edildi ve iletim süreci başlatıldı. Teslimat veya gelen kutusuna ulaşma garanti edilmez. Spam ya da Gereksiz klasörünü kontrol edin.',
        );
        expect(document.body.textContent).not.toMatch(/bağlantı(?:yı)? gönderdik|e-?posta gönderildi|gelen kutusuna ulaştı(?:ğı)? doğrulandı/i);
    });

    it('keeps all locale bundles on the truthful active-copy and credential-sharing contract', () => {
        const dormantTruthKeys = [
            'confirmationSent',
            'verificationEmailSent',
            'passwordResetSent',
            'resendSuccess',
            'confirmationEmailNotice',
        ] as const;

        for (const [language, resource] of Object.entries(locales)) {
            expect(resource.forgotPassword.subtitle, `${language} subtitle`).not.toMatch(/^Enter your email and we will send/i);
            expect(resource.forgotPassword.checkEmailTitle, `${language} success title`).not.toBe('Check your email');
            expect(resource.forgotPassword.checkEmailDesc, `${language} success description`).not.toContain('{{email}}');
            expect(resource.forgotPassword.emailSent.length, `${language} dormant reset status`).toBeGreaterThan(15);
            expect(resource.personnel.credentials.warnBody, `${language} credential warning`).not.toContain('{{email}}');
            expect(resource.personnel.credentials.warnBody.length, `${language} credential warning`).toBeGreaterThan(20);
            for (const key of dormantTruthKeys) {
                const owner = key === 'confirmationSent' ? resource.accessManagement : resource.personnel;
                expect(owner[key as keyof typeof owner], `${language} ${key}`).toBeTruthy();
            }
        }

        expect(en.personnel.credentials.warnBody).toBe(
            'Copy and save these credentials now, then share them only through an approved secure channel.',
        );
        expect(tr.personnel.credentials.warnBody).toBe(
            'Bu kimlik bilgilerini şimdi kopyalayıp kaydedin ve yalnızca onaylı, güvenli bir kanal üzerinden paylaşın.',
        );
        expect([
            en.accessManagement.confirmationSent,
            en.personnel.verificationEmailSent,
            en.personnel.passwordResetSent,
            en.personnel.resendSuccess,
            en.personnel.confirmationEmailNotice,
            en.forgotPassword.emailSent,
        ].join(' ')).not.toMatch(/email (?:has been |was )?sent|email resent|will be sent|sent to|delivered to|inbox confirmed/i);
        expect([
            tr.accessManagement.confirmationSent,
            tr.personnel.verificationEmailSent,
            tr.personnel.passwordResetSent,
            tr.personnel.resendSuccess,
            tr.personnel.confirmationEmailNotice,
            tr.forgotPassword.emailSent,
        ].join(' ')).not.toMatch(/e-?posta(?:sı)? gönderildi|yeniden gönderildi|gönderilecek|e-postasına gönderildi|gelen kutusuna ulaştı/i);
    });
});
