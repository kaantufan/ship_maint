import { cva } from './utils';

/**
 * Neryth 4.0 Typography System
 * Linear/Vercel/Stripe-inspired dense, dramatic hierarchy
 */

// ============================================
// TYPOGRAPHY VARIANTS
// ============================================

export const typographyVariants = cva({
    base: '',
    variants: {
        variant: {
            // Display - Hero/Welcome headings (36px, -0.04em)
            display: 'text-4xl font-bold tracking-tighter leading-none',

            // H1 - Page titles (30px, -0.02em)
            h1: 'text-3xl font-semibold tracking-tight leading-tight',

            // H2 - Section headers (20px, -0.02em)
            h2: 'text-xl font-semibold tracking-tight leading-snug',

            // H3 - Card/Modal titles (18px, -0.01em)
            h3: 'text-lg font-medium tracking-tight leading-snug',

            // H4 - Subsection titles (16px)
            h4: 'text-base font-medium tracking-tight leading-snug',

            // Body - Main text (14px)
            body: 'text-sm font-normal leading-relaxed',

            // Body Small - Secondary text (13px)
            'body-sm': 'text-[13px] font-normal leading-relaxed',

            // Small - Labels, captions (12px, uppercase, +0.02em)
            small: 'text-xs font-medium tracking-wide uppercase',

            // Micro - Compact labels (11px, uppercase, +0.04em)
            micro: 'text-[11px] font-medium tracking-wider uppercase',

            // Metric - KPI numbers (30px, tabular-nums)
            metric: 'text-3xl font-bold tracking-tighter tabular-nums leading-none',

            // Metric Small - Small metrics (24px)
            'metric-sm': 'text-2xl font-bold tracking-tight tabular-nums leading-none',

            // Code - Technical text (13px, monospace)
            code: 'text-xs font-mono leading-relaxed',
        },
        color: {
            default: 'text-n-text-0',
            secondary: 'text-n-text-1',
            muted: 'text-n-muted',
            accent: 'text-n-accent',
            success: 'text-n-ok',
            warning: 'text-n-warn',
            danger: 'text-n-crit',
        },
        weight: {
            light: 'font-light',
            normal: 'font-normal',
            medium: 'font-medium',
            semibold: 'font-semibold',
            bold: 'font-bold',
        },
        align: {
            left: 'text-left',
            center: 'text-center',
            right: 'text-right',
        },
        truncate: {
            true: 'truncate',
            false: '',
        },
    },
    defaultVariants: {
        variant: 'body',
        color: 'default',
        weight: 'normal',
        align: 'left',
        truncate: 'false',
    },
});

// Type for variant props
export type TypographyVariantProps = {
    variant?: keyof typeof typographyVariants;
    color?: 'default' | 'secondary' | 'muted' | 'accent' | 'success' | 'warning' | 'danger';
    weight?: 'light' | 'normal' | 'medium' | 'semibold' | 'bold';
    align?: 'left' | 'center' | 'right';
    truncate?: boolean;
};

// ============================================
// QUICK ACCESS CLASSES
// ============================================

export const text = {
    // Display
    display: 'text-4xl font-bold tracking-tighter leading-none text-n-text-0',
    displaySecondary: 'text-4xl font-bold tracking-tighter leading-none text-n-text-1',

    // Headings
    h1: 'text-3xl font-semibold tracking-tight leading-tight text-n-text-0',
    h2: 'text-xl font-semibold tracking-tight leading-snug text-n-text-0',
    h3: 'text-lg font-medium tracking-tight leading-snug text-n-text-0',
    h4: 'text-base font-medium tracking-tight leading-snug text-n-text-0',

    // Body
    body: 'text-sm font-normal leading-relaxed text-n-text-1',
    bodySecondary: 'text-[13px] font-normal leading-relaxed text-n-muted',

    // Labels
    label: 'text-xs font-medium tracking-wide uppercase text-n-muted',
    labelSmall: 'text-[11px] font-medium tracking-wider uppercase text-n-muted',

    // Metrics
    metric: 'text-3xl font-bold tracking-tighter tabular-nums leading-none text-n-text-0',
    metricSmall: 'text-2xl font-bold tracking-tight tabular-nums leading-none text-n-text-0',
    metricMuted: 'text-3xl font-bold tracking-tighter tabular-nums leading-none text-n-muted',

    // Code
    code: 'text-xs font-mono leading-relaxed text-n-accent',
    codeMuted: 'text-xs font-mono leading-relaxed text-n-muted',
};

// ============================================
// SPACING UTILITIES (Linear-style 8px grid)
// ============================================

export const spacing = {
    // Base units
    px: {
        0.5: 'px-1',      // 4px
        1: 'px-2',        // 8px
        1.5: 'px-3',      // 12px
        2: 'px-4',        // 16px
        2.5: 'px-5',      // 20px
        3: 'px-6',        // 24px
        4: 'px-8',        // 32px
        5: 'px-10',       // 40px
        6: 'px-12',       // 48px
    },
    py: {
        0.5: 'py-1',
        1: 'py-2',
        1.5: 'py-3',
        2: 'py-4',
        2.5: 'py-5',
        3: 'py-6',
        4: 'py-8',
    },
    gap: {
        0.5: 'gap-1',
        1: 'gap-2',
        1.5: 'gap-3',
        2: 'gap-4',
        2.5: 'gap-5',
        3: 'gap-6',
        4: 'gap-8',
    },
};

// ============================================
// LAYOUT UTILITIES
// ============================================

export const layout = {
    // Container widths
    container: 'max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8',
    containerNarrow: 'max-w-[960px] mx-auto px-4 sm:px-6 lg:px-8',
    containerWide: 'max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8',

    // Page sections
    section: 'py-6 lg:py-8',
    sectionLg: 'py-8 lg:py-12',

    // Card grid layouts
    grid1: 'grid grid-cols-1 gap-4',
    grid2: 'grid grid-cols-1 sm:grid-cols-2 gap-4',
    grid3: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4',
    grid4: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4',

    // Bento layouts
    bento: 'grid grid-cols-1 md:grid-cols-3 md:grid-rows-2 gap-4 auto-rows-fr',
};

// ============================================
// SURFACE/CARD UTILITIES
// ============================================

export const surface = {
    // Backgrounds
    bgPrimary: 'bg-[rgb(var(--n-bg-0))]',
    bgSecondary: 'bg-[rgb(var(--n-bg-1))]',

    // Panels (cards, modals)
    panel: 'bg-[rgb(var(--n-panel))]',
    panelAlt: 'bg-[rgb(var(--n-panel-alt))]',

    // Border styles
    border: 'border border-[rgb(var(--n-border))]',
    borderSoft: 'border border-[rgb(var(--n-border))]/30',

    // Border radius
    radius: {
        xs: 'rounded',        // 4px
        sm: 'rounded-md',     // 6px
        md: 'rounded-lg',     // 8px
        lg: 'rounded-xl',     // 12px
        xl: 'rounded-2xl',    // 16px
        '2xl': 'rounded-3xl', // 24px
        full: 'rounded-full',
    },
};

// ============================================
// GLOW/SHADOW UTILITIES
// ============================================

export const glow = {
    sm: 'shadow-[0_0_16px_rgba(var(--n-accent),0.15)]',
    md: 'shadow-[0_0_24px_rgba(var(--n-accent),0.25)]',
    lg: 'shadow-[0_0_40px_rgba(var(--n-accent),0.35)]',
    accent: 'shadow-[0_0_24px_rgba(var(--n-accent),0.3)]',
};

export const shadow = {
    sm: 'shadow-sm',
    panel: 'shadow-[0_1px_4px_rgba(0,0,0,0.06),0_1px_2px_rgba(0,0,0,0.04)]',
    panelHover: 'shadow-[0_8px_24px_rgba(var(--n-accent),0.14),0_2px_8px_rgba(12,18,31,0.08)]',
    elevated: 'shadow-[0_12px_40px_-4px_rgba(0,0,0,0.14)]',
    dropdown: 'shadow-[0_12px_36px_-8px_rgba(0,0,0,0.12),0_0_0_1px_rgba(0,0,0,0.04)]',
};
