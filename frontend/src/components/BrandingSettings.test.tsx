import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { brandingState, mutations, toast } = vi.hoisted(() => {
    const createMutation = () => ({ isPending: false, mutate: vi.fn() });
    return {
        brandingState: {
            isLoading: false,
            branding: {
                appTitle: 'FleetCare',
                primaryColor: '#101010',
                secondaryColor: '#202020',
                accentColor: '#303030',
                logoUrl: 'https://cdn.example.test/logo.png' as string | null,
                faviconUrl: 'https://cdn.example.test/favicon.png' as string | null,
                loginBgImage: 'https://cdn.example.test/login.jpg' as string | null,
                supportEmail: 'support@example.test' as string | null,
                supportUrl: 'https://support.example.test' as string | null,
            },
        },
        mutations: {
            updateBranding: createMutation(),
            uploadLogo: createMutation(),
            uploadFavicon: createMutation(),
            uploadLoginBg: createMutation(),
            deleteLogo: createMutation(),
            resetAll: createMutation(),
        },
        toast: { success: vi.fn(), error: vi.fn() },
    };
});

vi.mock('../hooks/useBranding', () => ({
    useBranding: () => brandingState,
    useBrandingMutations: () => mutations,
}));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (
            options?.size ? `${key}:${options.size}` : key
        ),
    }),
}));
vi.mock('./NerythLogo', () => ({
    default: ({ size }: { size: number }) => <span>neryth-logo-{size}</span>,
}));

import BrandingSettings from './BrandingSettings';

function getUploader(label: string) {
    return screen.getByRole('button', {
        name: `${label}: settings_branding_dropzone`,
    }).closest('.space-y-2') as HTMLElement;
}

function mutationOptions(mock: ReturnType<typeof vi.fn>, call = 0) {
    return mock.mock.calls[call][1] as {
        onSuccess: () => void;
        onError: () => void;
    };
}

describe('BrandingSettings', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        brandingState.isLoading = false;
        brandingState.branding = {
            appTitle: 'FleetCare',
            primaryColor: '#101010',
            secondaryColor: '#202020',
            accentColor: '#303030',
            logoUrl: 'https://cdn.example.test/logo.png',
            faviconUrl: 'https://cdn.example.test/favicon.png',
            loginBgImage: 'https://cdn.example.test/login.jpg',
            supportEmail: 'support@example.test',
            supportUrl: 'https://support.example.test',
        };
        Object.values(mutations).forEach((mutation) => {
            mutation.isPending = false;
        });
    });

    it('renders a bounded loading state before tenant branding is available', () => {
        brandingState.isLoading = true;
        const { container } = render(<BrandingSettings />);

        expect(container.querySelector('.animate-spin')).toBeInTheDocument();
        expect(screen.queryByText('settings.brandingTitle')).toBeNull();
    });

    it('renders persisted identity assets and trims editable contact data before saving', async () => {
        render(<BrandingSettings />);

        expect(screen.getAllByText('FleetCare').length).toBeGreaterThan(0);
        expect(screen.getByAltText('settings_branding_logoLabel')).toHaveAttribute(
            'src',
            brandingState.branding.logoUrl!,
        );
        expect(screen.getByAltText('settings_branding_faviconLabel')).toHaveAttribute(
            'src',
            brandingState.branding.faviconUrl!,
        );
        expect(screen.getByAltText('settings_branding_loginBg')).toHaveAttribute(
            'src',
            brandingState.branding.loginBgImage!,
        );

        const save = screen.getByRole('button', { name: 'common.save' });
        expect(save).toBeDisabled();
        fireEvent.change(screen.getByPlaceholderText('Neryth'), {
            target: { value: '  Neryth Maritime  ' },
        });
        fireEvent.change(screen.getByPlaceholderText('settings_branding_supportEmailPlaceholder'), {
            target: { value: '  help@example.test  ' },
        });
        fireEvent.change(screen.getByPlaceholderText('settings_branding_supportUrlPlaceholder'), {
            target: { value: '  https://help.example.test  ' },
        });
        expect(save).toBeEnabled();
        fireEvent.click(save);

        expect(mutations.updateBranding.mutate).toHaveBeenCalledWith({
            appTitle: 'Neryth Maritime',
            supportEmail: 'help@example.test',
            supportUrl: 'https://help.example.test',
        }, expect.any(Object));
        mutationOptions(mutations.updateBranding.mutate).onSuccess();
        expect(toast.success).toHaveBeenCalledWith('settings_branding_saved');

        mutationOptions(mutations.updateBranding.mutate).onError();
        expect(toast.error).toHaveBeenCalledWith('common.couldNotSave');
        await waitFor(() => expect(screen.getAllByText('Neryth Maritime').length).toBeGreaterThan(0));
    });

    it('rejects blank titles and normalizes cleared support fields to null', () => {
        render(<BrandingSettings />);
        const title = screen.getByPlaceholderText('Neryth');
        const email = screen.getByPlaceholderText('settings_branding_supportEmailPlaceholder');
        const url = screen.getByPlaceholderText('settings_branding_supportUrlPlaceholder');
        const save = screen.getByRole('button', { name: 'common.save' });

        fireEvent.change(title, { target: { value: '   ' } });
        expect(save).toBeDisabled();
        expect(title).toHaveValue('   ');

        fireEvent.change(title, { target: { value: 'FleetCare 2' } });
        fireEvent.change(email, { target: { value: '   ' } });
        fireEvent.change(url, { target: { value: '' } });
        fireEvent.click(save);
        expect(mutations.updateBranding.mutate).toHaveBeenCalledWith({
            appTitle: 'FleetCare 2',
            supportEmail: null,
            supportUrl: null,
        }, expect.any(Object));
    });

    it('resynchronizes local fields when a different tenant branding record arrives', () => {
        const { rerender } = render(<BrandingSettings />);
        fireEvent.change(screen.getByPlaceholderText('Neryth'), {
            target: { value: 'Unsaved local title' },
        });

        brandingState.branding = {
            ...brandingState.branding,
            appTitle: 'New Tenant',
            supportEmail: null,
            supportUrl: null,
        };
        rerender(<BrandingSettings />);

        expect(screen.getByPlaceholderText('Neryth')).toHaveValue('New Tenant');
        expect(screen.getByPlaceholderText('settings_branding_supportEmailPlaceholder')).toHaveValue('');
        expect(screen.getByPlaceholderText('settings_branding_supportUrlPlaceholder')).toHaveValue('');
    });

    it('validates file size and uploads logo files from picker and drag-drop', () => {
        render(<BrandingSettings />);
        const logoUploader = getUploader('settings_branding_logoLabel');
        const fileInput = logoUploader.querySelector<HTMLInputElement>('input[type="file"]')!;
        const inputClick = vi.spyOn(fileInput, 'click').mockImplementation(() => undefined);
        const dropzone = within(logoUploader).getByRole('button', {
            name: 'settings_branding_logoLabel: settings_branding_dropzone',
        });
        fireEvent.keyDown(dropzone, { key: 'Enter' });
        fireEvent.keyDown(dropzone, { key: ' ' });
        fireEvent.keyDown(dropzone, { key: 'Escape' });
        fireEvent.click(dropzone);
        expect(inputClick).toHaveBeenCalledTimes(3);

        const oversized = new File(
            [new Uint8Array(5 * 1024 * 1024 + 1)],
            'oversized.png',
            { type: 'image/png' },
        );
        fireEvent.change(fileInput, { target: { files: [oversized] } });
        expect(toast.error).toHaveBeenCalledWith('settings_branding_fileTooLarge:5');
        expect(mutations.uploadLogo.mutate).not.toHaveBeenCalled();

        const logo = new File(['logo'], 'logo.png', { type: 'image/png' });
        fireEvent.dragOver(dropzone);
        expect(dropzone).toHaveClass('border-n-accent');
        fireEvent.dragLeave(dropzone);
        expect(dropzone).not.toHaveClass('border-n-accent');
        fireEvent.drop(dropzone, {
            dataTransfer: { files: [logo] },
        });
        expect(mutations.uploadLogo.mutate).toHaveBeenCalledWith(logo, expect.any(Object));
        mutationOptions(mutations.uploadLogo.mutate).onSuccess();
        expect(toast.success).toHaveBeenCalledWith('settings_branding_logoUploaded');
        mutationOptions(mutations.uploadLogo.mutate).onError();
        expect(toast.error).toHaveBeenCalledWith('settings_branding_uploadFailed');

        fireEvent.drop(dropzone, {
            dataTransfer: { files: [] },
        });
        expect(mutations.uploadLogo.mutate).toHaveBeenCalledTimes(1);
    });

    it('uploads favicon and login background assets and exposes mutation feedback', () => {
        render(<BrandingSettings />);
        const favicon = new File(['icon'], 'favicon.webp', { type: 'image/webp' });
        const background = new File(['background'], 'login.jpg', { type: 'image/jpeg' });

        fireEvent.change(
            getUploader('settings_branding_faviconLabel')
                .querySelector<HTMLInputElement>('input[type="file"]')!,
            { target: { files: [favicon] } },
        );
        expect(mutations.uploadFavicon.mutate).toHaveBeenCalledWith(favicon, expect.any(Object));
        mutationOptions(mutations.uploadFavicon.mutate).onSuccess();
        mutationOptions(mutations.uploadFavicon.mutate).onError();
        expect(toast.success).toHaveBeenCalledWith('settings_branding_faviconUploaded');
        expect(toast.error).toHaveBeenCalledWith('settings_branding_uploadFailed');

        fireEvent.change(
            getUploader('settings_branding_loginBg').querySelector<HTMLInputElement>('input[type="file"]')!,
            { target: { files: [background] } },
        );
        expect(mutations.uploadLoginBg.mutate).toHaveBeenCalledWith(background, expect.any(Object));
        mutationOptions(mutations.uploadLoginBg.mutate).onSuccess();
        mutationOptions(mutations.uploadLoginBg.mutate).onError();
        expect(toast.success).toHaveBeenCalledWith('settings_branding_backgroundUploaded');
        expect(toast.error).toHaveBeenCalledWith('settings_branding_uploadFailed');
    });

    it('deletes the current logo and reports both server outcomes', () => {
        render(<BrandingSettings />);
        fireEvent.click(screen.getByRole('button', {
            name: 'common.delete settings_branding_logoLabel',
        }));

        expect(mutations.deleteLogo.mutate).toHaveBeenCalledWith(undefined, expect.any(Object));
        mutationOptions(mutations.deleteLogo.mutate).onSuccess();
        mutationOptions(mutations.deleteLogo.mutate).onError();
        expect(toast.success).toHaveBeenCalledWith('common.deleted');
        expect(toast.error).toHaveBeenCalledWith('common.couldNotDelete');
    });

    it('confirms, cancels, succeeds, and recovers from tenant branding reset', async () => {
        render(<BrandingSettings />);
        const reset = screen.getByRole('button', { name: 'settings.reset' });
        fireEvent.click(reset);
        let dialog = await screen.findByRole('dialog', { name: 'settings.resetBranding' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'settings.resetBranding',
        })).not.toBeInTheDocument());

        fireEvent.click(reset);
        dialog = await screen.findByRole('dialog', { name: 'settings.resetBranding' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'settings.reset' }));
        expect(mutations.resetAll.mutate).toHaveBeenCalledWith(undefined, expect.any(Object));
        mutationOptions(mutations.resetAll.mutate).onError();
        expect(toast.error).toHaveBeenCalledWith('common.couldNotUpdate');
        expect(dialog).toBeInTheDocument();

        mutationOptions(mutations.resetAll.mutate).onSuccess();
        expect(toast.success).toHaveBeenCalledWith('settings_branding_resetDone');
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'settings.resetBranding',
        })).not.toBeInTheDocument());
    });

    it('shows mutation-pending states and falls back to the product mark without custom assets', () => {
        brandingState.branding = {
            ...brandingState.branding,
            appTitle: '',
            logoUrl: null,
            faviconUrl: null,
            loginBgImage: null,
        };
        mutations.updateBranding.isPending = true;
        mutations.resetAll.isPending = true;
        mutations.uploadLogo.isPending = true;
        render(<BrandingSettings />);

        expect(screen.getByText('neryth-logo-18')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'settings.reset' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();
        expect(getUploader('settings_branding_logoLabel').querySelector('.animate-spin'))
            .toBeInTheDocument();
        expect(within(getUploader('settings_branding_logoLabel'))
            .queryByText('settings_branding_dropzone')).toBeNull();
    });
});
