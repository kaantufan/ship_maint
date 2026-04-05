/**
 * Neryth 4.0 Color System - Ocean Tech Theme
 * Deep Navy + Cyan/Turquoise
 */

// ============================================
// PRIMARY COLORS (Cyan/Turquoise accent)
// ============================================

export const colors = {
    // Primary Accent (Cyan scale - Ocean Tech)
    accent: {
        50: '#ecfeff',
        100: '#cffafe',
        200: '#a5f3fc',
        300: '#67e8f9',
        400: '#22d3ee',    // Primary Cyan
        500: '#06b6d4',    // Cyan 500
        600: '#0891b2',    // Cyan 600
        700: '#0e7490',
        800: '#155e75',
        900: '#164e63',
        950: '#083344',
    },

    // Semantic Colors
    success: {
        light: '#4ade80',
        DEFAULT: '#22c55e',
        dark: '#16a34a',
    },
    warning: {
        light: '#fbbf24',
        DEFAULT: '#f59e0b',
        dark: '#d97706',
    },
    danger: {
        light: '#f87171',
        DEFAULT: '#ef4444',
        dark: '#dc2626',
    },
    info: {
        light: '#60a5fa',
        DEFAULT: '#3b82f6',
        dark: '#2563eb',
    },

    // Grayscale (for backgrounds, text)
    slate: {
        50: '#f8fafc',
        100: '#f1f5f9',
        200: '#e2e8f0',
        300: '#cbd5e1',
        400: '#94a3b8',
        500: '#64748b',
        600: '#475569',
        700: '#334155',
        800: '#1e293b',
        900: '#0f172a',
        950: '#020617',
    },
};

// ============================================
// CSS VARIABLE MAPPINGS
// ============================================

export const cssVars = {
    // Light mode
    light: {
        '--n-bg-0': '241 244 250',
        '--n-bg-1': '232 237 247',
        '--n-panel': '255 255 255',
        '--n-panel-alt': '246 248 253',
        '--n-border': '209 216 232',
        '--n-text-0': '25 32 50',
        '--n-text-1': '57 67 92',
        '--n-muted': '98 109 136',
        '--n-accent': '139 92 246',
        '--n-accent-light': '167 139 250',
        '--n-warn': '245 158 11',
        '--n-crit': '239 68 68',
        '--n-ok': '34 197 94',
    },

    // Dark mode - Ocean Tech (Deep Navy + Cyan)
    dark: {
        '--n-bg-0': '8 12 24',
        '--n-bg-1': '12 18 35',
        '--n-panel': '15 23 42',
        '--n-panel-alt': '22 32 58',
        '--n-border': '51 65 85',
        '--n-text-0': '248 250 252',
        '--n-text-1': '203 213 225',
        '--n-muted': '100 116 139',
        '--n-accent': '34 211 238',
        '--n-accent-light': '103 232 249',
        '--n-warn': '250 204 21',
        '--n-crit': '251 113 133',
        '--n-ok': '52 211 153',
    },
};

// ============================================
// COLOR UTILITIES
// ============================================

export function rgbToHex(rgb: string): string {
    const [r, g, b] = rgb.split(' ').map(Number);
    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function hexToRgb(hex: string): string {
    const clean = hex.replace('#', '');
    const bigint = parseInt(clean, 16);
    const r = (bigint >> 16) & 255;
    const g = (bigint >> 8) & 255;
    const b = bigint & 255;
    return `${r} ${g} ${b}`;
}

// ============================================
// TAILWIND CLASS HELPERS
// ============================================

export const bg = {
    primary: 'bg-[rgb(var(--n-bg-0))]',
    secondary: 'bg-[rgb(var(--n-bg-1))]',
    panel: 'bg-[rgb(var(--n-panel))]',
    panelAlt: 'bg-[rgb(var(--n-panel-alt))]',
    accent: 'bg-[rgb(var(--n-accent))]',
    accentLight: 'bg-[rgb(var(--n-accent-light))]',
    success: 'bg-[rgb(var(--n-ok))]',
    warning: 'bg-[rgb(var(--n-warn))]',
    danger: 'bg-[rgb(var(--n-crit))]',
};

export const text = {
    primary: 'text-[rgb(var(--n-text-0))]',
    secondary: 'text-[rgb(var(--n-text-1))]',
    muted: 'text-[rgb(var(--n-muted))]',
    accent: 'text-[rgb(var(--n-accent))]',
    accentLight: 'text-[rgb(var(--n-accent-light))]',
    success: 'text-[rgb(var(--n-ok))]',
    warning: 'text-[rgb(var(--n-warn))]',
    danger: 'text-[rgb(var(--n-crit))]',
};

export const border = {
    DEFAULT: 'border-[rgb(var(--n-border))]',
    soft: 'border-[rgb(var(--n-border))]/30',
    accent: 'border-[rgb(var(--n-accent))]',
    success: 'border-[rgb(var(--n-ok))]',
    warning: 'border-[rgb(var(--n-warn))]',
    danger: 'border-[rgb(var(--n-crit))]',
};

export const ring = {
    accent: 'ring-2 ring-[rgb(var(--n-accent))]/20',
    success: 'ring-2 ring-[rgb(var(--n-ok))]/20',
    warning: 'ring-2 ring-[rgb(var(--n-warn))]/20',
    danger: 'ring-2 ring-[rgb(var(--n-crit))]/20',
};
