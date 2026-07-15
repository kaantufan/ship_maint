import { Step, Locale } from 'react-joyride';

export interface TourStep extends Step {
    id: string;
    hideCloseButton?: boolean;
    showSkipButton?: boolean;
    disableBeacon?: boolean;
    disableOverlayClose?: boolean;
    spotlightClicks?: boolean;
}

export const tourSteps = (t: (key: string) => string): TourStep[] => [
    {
        id: 'welcome',
        target: 'body',
        content: t('onboarding.welcome.content'),
        title: t('onboarding.welcome.title'),
        placement: 'center',
        disableBeacon: true,
        disableOverlayClose: false,
        spotlightClicks: false,
    },
    {
        id: 'dashboard',
        target: '[data-tour="dashboard-header"]',
        content: t('onboarding.dashboard.content'),
        title: t('onboarding.dashboard.title'),
        placement: 'bottom',
        disableBeacon: false,
        disableOverlayClose: false,
        spotlightClicks: false,
    },
    {
        id: 'facilities',
        target: '[data-tour="facilities-nav"]',
        content: t('onboarding.facility.content'),
        title: t('onboarding.facility.title'),
        placement: 'right',
        disableBeacon: false,
        disableOverlayClose: false,
        spotlightClicks: false,
    },
    {
        id: 'workOrders',
        target: '[data-tour="new-workorder"]',
        content: t('onboarding.workOrder.content'),
        title: t('onboarding.workOrder.title'),
        placement: 'bottom',
        disableBeacon: false,
        disableOverlayClose: false,
        spotlightClicks: false,
    },
    {
        id: 'finish',
        target: 'body',
        content: t('onboarding.finish.content'),
        title: t('onboarding.finish.title'),
        placement: 'center',
        disableBeacon: true,
        disableOverlayClose: false,
        spotlightClicks: false,
        hideCloseButton: true,
        showSkipButton: false,
    },
];

export const joyrideLocale = (t: (key: string) => string): Locale => ({
    back: t('onboarding.buttons.back'),
    close: t('onboarding.buttons.skip'),
    last: t('onboarding.buttons.finish'),
    next: t('onboarding.buttons.next'),
    nextWithProgress: t('onboarding.buttons.nextProgress'),
    skip: t('onboarding.buttons.skip'),
});

// Namespace only. useOnboarding appends the authenticated company/user
// principal before reading or writing; the old ownerless key is unsupported.
export const ONBOARDING_STORAGE_KEY = 'onboarding';
