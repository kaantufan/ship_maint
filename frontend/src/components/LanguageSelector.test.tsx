import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LanguageSelector from './LanguageSelector';

const changeLanguage = vi.fn().mockResolvedValue(undefined);

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        i18n: {
            language: 'en',
            changeLanguage,
        },
    }),
}));

describe('LanguageSelector accessibility', () => {
    it('exposes the popup state and all maintained languages as radio menu items', async () => {
        const user = userEvent.setup();
        render(<LanguageSelector />);

        const trigger = screen.getByRole('button', { name: /English/i });
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await user.click(trigger);

        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(screen.getAllByRole('menuitemradio')).toHaveLength(11);
        expect(screen.getByRole('menuitemradio', { name: /العربية/ })).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByRole('menuitemradio', { name: /English/ })).toHaveAttribute('aria-checked', 'true');
    });

    it('closes on Escape and restores focus to the language trigger', async () => {
        const user = userEvent.setup();
        render(<LanguageSelector variant="compact" />);

        const trigger = screen.getByRole('button', { name: /English/i });
        await user.click(trigger);
        const arabic = screen.getByRole('menuitemradio', { name: /العربية/ });
        arabic.focus();
        expect(arabic).toHaveFocus();

        await user.keyboard('{Escape}');

        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('selects Arabic exactly once without persisting a second UI action', async () => {
        const user = userEvent.setup();
        render(<LanguageSelector />);

        await user.click(screen.getByRole('button', { name: /English/i }));
        await user.click(screen.getByRole('menuitemradio', { name: /العربية/ }));

        expect(changeLanguage).toHaveBeenCalledTimes(1);
        expect(changeLanguage).toHaveBeenCalledWith('ar');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /English/i })).toHaveFocus();
    });
});
