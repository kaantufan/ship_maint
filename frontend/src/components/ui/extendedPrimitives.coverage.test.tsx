import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pulse as Activity } from '@phosphor-icons/react';
import { Avatar, AvatarGroup } from './avatar';
import FormInput from './FormInput';
import { Card, CardContent, CardFooter, CardHeader, StatCard } from './card';
import KPICard from '../KPICard';
import LanguageSelector from '../LanguageSelector';
import TrialBanner from '../TrialBanner';

const { languageState, changeLanguage } = vi.hoisted(() => ({
    languageState: { value: 'en' },
    changeLanguage: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: {
            language: languageState.value,
            changeLanguage,
        },
    }),
    Trans: ({ i18nKey, count }: { i18nKey: string; count: number }) => (
        <span>{i18nKey}:{count}</span>
    ),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const Motion = React.forwardRef<HTMLDivElement, Record<string, unknown>>(
        ({ children, initial: _initial, animate: _animate, exit: _exit,
            transition: _transition, ...props }, ref) => (
            <div ref={ref} {...props}>{children as React.ReactNode}</div>
        ),
    );
    Motion.displayName = 'Motion';
    return {
        motion: { div: Motion },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    };
});
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="responsive-chart">{children}</div>
    ),
    LineChart: ({ children, data }: {
        children: React.ReactNode;
        data: unknown[];
    }) => <div data-points={data.length}>{children}</div>,
    Line: () => <span>line</span>,
}));

describe('Avatar primitives', () => {
    it('renders images, falls back after errors, and supports every visual variant', () => {
        const { rerender } = render(
            <Avatar
                src="/ada.png"
                alt="Ada Lovelace"
                size="xs"
                variant="square"
                status="online"
                data-testid="avatar"
            />,
        );
        fireEvent.error(screen.getByAltText('Ada Lovelace'));
        expect(screen.getByText('AL')).toBeTruthy();
        expect(screen.getByTestId('avatar').className).toContain('rounded-none');

        rerender(
            <Avatar fallback="Grace Hopper" size="sm" variant="rounded" status="offline" />,
        );
        expect(screen.getByText('GH')).toBeTruthy();
        rerender(<Avatar fallback="Katherine Johnson" size="lg" status="away" />);
        expect(screen.getByText('KJ')).toBeTruthy();
        rerender(<Avatar fallback="Busy User" size="xl" status="busy" />);
        expect(screen.getByText('BU')).toBeTruthy();
        rerender(<Avatar />);
        expect(document.querySelector('svg')).toBeTruthy();
    });

    it('limits avatar groups and exposes all spacing modes', () => {
        const children = [
            <Avatar key="1" fallback="One User" />,
            <Avatar key="2" fallback="Two User" />,
            <Avatar key="3" fallback="Three User" />,
        ];
        const { rerender } = render(
            <AvatarGroup max={2} spacing="tight" data-testid="group">{children}</AvatarGroup>,
        );
        expect(screen.getByText('+1')).toBeTruthy();
        expect(screen.getByTestId('group').className).toContain('-space-x-2');
        rerender(<AvatarGroup spacing="loose">{children}</AvatarGroup>);
        expect(screen.queryByText('+1')).toBeNull();
        rerender(<AvatarGroup spacing="normal">{children}</AvatarGroup>);
        expect(screen.getByText('OU')).toBeTruthy();
    });
});

describe('FormInput', () => {
    it('connects label, hint, icon, focus and consumer handlers', () => {
        const onFocus = vi.fn();
        const onBlur = vi.fn();
        render(
            <FormInput
                id="email"
                label="Email"
                hint="Use your work email"
                required
                icon={<span>icon</span>}
                onFocus={onFocus}
                onBlur={onBlur}
            />,
        );
        const input = screen.getByLabelText(/Email/);
        expect(screen.getByText('Use your work email')).toBeTruthy();
        fireEvent.focus(input);
        expect(onFocus).toHaveBeenCalled();
        expect(document.querySelector('.absolute.bottom-0')).toBeTruthy();
        fireEvent.blur(input);
        expect(onBlur).toHaveBeenCalled();
    });

    it('renders accessible error state and error focus line', () => {
        render(<FormInput label="Name" error="Required" />);
        const input = screen.getByLabelText('Name');
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('alert')).toHaveTextContent('Required');
        fireEvent.focus(input);
        expect(document.querySelector('.absolute.bottom-0')).toBeTruthy();
    });
});

describe('Card primitives and KPI cards', () => {
    it.each([
        ['default', 'default'],
        ['elevated', 'success'],
        ['glass', 'warning'],
        ['interactive', 'danger'],
        ['spotlight', 'info'],
        ['stat', 'default'],
        ['alert', 'success'],
        ['alert', 'warning'],
        ['alert', 'danger'],
        ['alert', 'info'],
        ['alert', 'default'],
    ] as const)('renders card variant %s with accent %s', (variant, accent) => {
        render(<Card variant={variant} accent={accent}>card:{variant}:{accent}</Card>);
        expect(screen.getByText(`card:${variant}:${accent}`)).toBeTruthy();
    });

    it('renders header metadata, child fallback, content and footer', () => {
        const { rerender } = render(
            <Card>
                <CardHeader
                    title="Engine"
                    description="Main propulsion"
                    icon={<span>header-icon</span>}
                    action={<button>action</button>}
                />
                <CardContent>content</CardContent>
                <CardFooter>footer</CardFooter>
            </Card>,
        );
        expect(screen.getByText('Engine')).toBeTruthy();
        expect(screen.getByText('header-icon')).toBeTruthy();
        rerender(<CardHeader>header-child</CardHeader>);
        expect(screen.getByText('header-child')).toBeTruthy();
    });

    it.each([
        [12, 'success', '+12%', 'up'],
        [-4, 'warning', '-4%', 'down'],
        [0, 'danger', '0%', 'flat'],
    ] as const)('renders stat trend %s', (value, iconColor, expected, label) => {
        render(
            <StatCard
                title={`trend-${label}`}
                value={1234}
                trend={{ value, label }}
                icon={<Activity />}
                iconColor={iconColor}
            />,
        );
        expect(screen.getByText(expected)).toBeTruthy();
        expect(screen.getByText('1,234')).toBeTruthy();
    });

    it('renders stat without optional metadata and string value', () => {
        render(<StatCard title="simple" value="N/A" iconColor="info" />);
        expect(screen.getByText('N/A')).toBeTruthy();
    });

    it('covers positive, negative, flat, empty and sparkline KPI states', () => {
        const { rerender } = render(
            <KPICard
                value={10}
                label="Positive"
                delta={{ value: 5, suffix: ' pts' }}
                icon={Activity}
                sparkline={[1, 2, 3]}
            />,
        );
        expect(screen.getByText('+5 pts')).toBeTruthy();
        expect(screen.getByTestId('responsive-chart')).toBeTruthy();

        rerender(<KPICard value="8" label="Negative" delta={{ value: -2 }} />);
        expect(screen.getByText('-2%')).toBeTruthy();
        rerender(<KPICard value={7} label="Flat" delta={{ value: 0 }} sparkline={[1]} />);
        expect(screen.getByText('0%')).toBeTruthy();
        rerender(<KPICard value={0} label="Empty" emptyHint="No readings" sparkline={[1, 2]} />);
        expect(screen.getByText('No readings')).toBeTruthy();
        expect(screen.queryByTestId('responsive-chart')).toBeNull();
        rerender(<KPICard value="0" label="String empty" emptyHint="Still empty" />);
        expect(screen.getByText('Still empty')).toBeTruthy();
    });
});

describe('LanguageSelector and TrialBanner', () => {
    beforeEach(() => {
        languageState.value = 'en';
        changeLanguage.mockReset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('selects languages in default and compact variants and closes outside', () => {
        const { rerender } = render(<LanguageSelector className="language-custom" />);
        fireEvent.click(screen.getByRole('button', { name: /English/ }));
        fireEvent.click(screen.getByText('Türkçe'));
        expect(changeLanguage).toHaveBeenCalledWith('tr');

        languageState.value = 'unknown';
        rerender(<LanguageSelector variant="compact" />);
        fireEvent.click(screen.getByTitle('English'));
        expect(screen.getByText('Português')).toBeTruthy();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByText('Português')).toBeNull();

        fireEvent.click(screen.getByTitle('English'));
        fireEvent.click(screen.getByText('日本語'));
        expect(changeLanguage).toHaveBeenCalledWith('ja');
    });

    it('hides non-trials and renders normal, urgent, expired and dismissed trials', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(
            new Date('2026-07-30T00:00:00.000Z').getTime(),
        );
        const { rerender } = render(<TrialBanner status="active" trialEndsAt={null} />);
        expect(screen.queryByText(/trial\./)).toBeNull();

        rerender(<TrialBanner key="normal" status="trial" trialEndsAt="2026-08-09T00:00:00.000Z" />);
        expect(await screen.findByText('trial.daysLeft:10')).toBeTruthy();
        fireEvent.click(document.querySelector('button') as HTMLButtonElement);
        expect(screen.queryByText('trial.daysLeft:10')).toBeNull();

        rerender(<TrialBanner key="urgent" status="trial" trialEndsAt="2026-08-01T00:00:00.000Z" />);
        expect(await screen.findByText('trial.daysLeft:2')).toBeTruthy();

        rerender(<TrialBanner key="expired" status="trial" trialEndsAt="2026-07-29T00:00:00.000Z" />);
        await waitFor(() => expect(screen.getByText('trial.expired')).toBeTruthy());
        expect(screen.queryByRole('button')).toBeNull();
    });
});
