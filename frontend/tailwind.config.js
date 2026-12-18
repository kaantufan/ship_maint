/** @type {import('tailwindcss').Config} */

/* Neryth 3.1 — Navy Cinematic Design System
   CSS-variable-driven tokens with automatic light/dark switching.
   Variables defined in index.css (:root = light, .dark = dark). */
const withVar = (name) =>
    `rgb(var(${name}) / <alpha-value>)`;

export default {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    darkMode: 'class',
    theme: {
        extend: {
            colors: {
                // ── Neryth 3.1 Tokens (auto light/dark via CSS vars) ──
                'n-bg': withVar('--n-bg-0'),
                'n-bg-deep': withVar('--n-bg-1'),
                'n-panel': withVar('--n-panel'),
                'n-panel-alt': withVar('--n-panel-alt'),
                'n-border': withVar('--n-border'),
                'n-border-strong': withVar('--n-border-strong'),
                'n-focus': withVar('--n-focus'),
                'n-rail': {
                    DEFAULT: withVar('--n-rail-bg'),
                    raised: withVar('--n-rail-raised'),
                    text: withVar('--n-rail-text'),
                    muted: withVar('--n-rail-muted'),
                    active: withVar('--n-rail-active'),
                },
                // Structural lines and control fills of the 2026 interface language
                'n-hairline': withVar('--n-hairline'),
                'n-hairline-row': withVar('--n-hairline-row'),
                'n-control': withVar('--n-control'),
                'n-control-line': withVar('--n-control-line'),
                'n-hover': withVar('--n-hover'),
                'n-text': withVar('--n-text-0'),
                'n-text-sub': withVar('--n-text-1'),
                'n-muted': withVar('--n-muted'),
                'n-accent': { DEFAULT: withVar('--n-accent'), light: withVar('--n-accent-light'), strong: withVar('--n-accent-strong') },
                'n-warn': withVar('--n-warn'),
                'n-warn-mark': withVar('--n-warn-mark'),
                'n-crit': withVar('--n-crit'),
                'n-crit-text': withVar('--n-crit-text'),
                'n-ok': withVar('--n-ok'),
                'n-ok-strong': withVar('--n-ok-strong'),
                'n-surface': withVar('--n-panel-alt'),

                // ── Sidebar — Glass / Zinc ──
                sidebar: {
                    DEFAULT: '#18181B', // zinc-900
                    hover: '#27272A', // zinc-800
                    active: '#3F3F46', // zinc-700
                    border: '#3F3F46', // zinc-700
                    text: '#A1A1AA', // zinc-400
                    'text-active': '#F4F4F5', // zinc-100
                    accent: withVar('--n-accent'),
                },

                // ── Legacy compat (remapped to navy/steel) ──
                primary: {
                    50: '#EEF5FA',
                    100: '#D4E6F0',
                    200: '#AACDE2',
                    300: '#78AFCF',
                    400: '#4F96BC',
                    500: '#2C6E91',
                    600: '#255E7D',
                    700: '#1D4D68',
                    800: '#163D53',
                    900: '#0F2D3F',
                    950: '#07131F',
                },
                accent: {
                    50: '#EEF8F6',
                    100: '#D3EDE9',
                    200: '#A7DBD3',
                    300: '#74C2B8',
                    400: '#4DAF9F',
                    500: '#2F7D6D',
                    600: '#266B5D',
                    700: '#1D594D',
                    800: '#14473E',
                    900: '#0B352E',
                    950: '#062320',
                },
                // ── Industrial Luxury tokens ──
                navy: {
                    50: withVar('--color-brand-50'),
                    100: withVar('--color-brand-100'),
                    200: withVar('--color-brand-200'),
                    300: withVar('--color-brand-300'),
                    400: withVar('--color-brand-400'),
                    500: withVar('--color-brand-500'),
                    600: withVar('--color-brand-600'),
                    700: withVar('--color-brand-700'),
                    800: withVar('--color-brand-800'),
                    900: withVar('--color-brand-900'),
                    950: withVar('--color-brand-950'),
                },
                surface: {
                    50: '#F0F5FA',
                    100: '#E0EBF3',
                    200: '#C8D9E8',
                    300: '#A8C2D8',
                    400: '#85AABF',
                },
                glass: {
                    light: 'rgba(230,238,245,0.04)',
                    border: 'rgba(230,238,245,0.07)',
                    hover: 'rgba(230,238,245,0.08)',
                },

                // ── V6 Semantic Status Colors ──
                'status-open': '#3B82F6',
                'status-progress': '#06B6D4',
                'status-complete': '#10B981',
                'status-overdue': '#EF4444',
                'status-pending': '#F59E0B',
                'status-draft': '#6B7280',
                'status-cancelled': '#9CA3AF',

                // ── V6 Priority Colors ──
                'priority-critical': '#EF4444',
                'priority-high': '#F97316',
                'priority-medium': '#3B82F6',
                'priority-low': '#6B7280',
            },
            fontFamily: {
                sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
                // v7.5 Nordic: mono signature for labels / table heads / badges
                mono: ['var(--mono)'],
                display: ['var(--font-head)'],
            },
            fontSize: {
                '2xs': ['0.65rem', { lineHeight: '1rem' }],
            },
            spacing: {
                'sidebar': '256px',
                'sidebar-collapsed': '72px',
                'control': 'var(--n-control-h)', // 32px fine pointer, 44px coarse / phone
                'touch': '44px',      // Minimum touch target (WCAG)
                'touch-lg': '48px',   // Large touch target
                'bottom-nav': '64px', // Bottom nav height
            },
            borderRadius: {
                // Semantic radii: controls 12px, containers 16px. The generic sm..4xl scale is left as is
                // (a global remap would move ~330 rounded-lg and ~100 bare rounded uses, small marks included).
                'card': 'var(--n-radius-container)',
                'container': 'var(--n-radius-container)',
                'btn': 'var(--n-radius-control)',
                'input': 'var(--n-radius-control)',
                'control': 'var(--n-radius-control)',
                'sm': '6px',
                'md': '8px',
                'lg': '12px',
                'xl': '16px',
                '2xl': '20px',
                '3xl': '24px',
                '4xl': '28px',
            },
            letterSpacing: {
                tighter: '-0.04em',
                tight: '-0.02em',
                normal: '0',
                wide: '0.02em',
                wider: '0.04em',
            },
            boxShadow: {
                'panel': 'var(--n-shadow-panel)',
                'panel-hover': 'var(--n-shadow-panel-hover)',
                'elevated': 'var(--n-shadow-elevated)',
                'dropdown': 'var(--n-shadow-dropdown)',
                'sidebar': '4px 0 24px rgba(0, 0, 0, 0.4)',
                'subtle': 'var(--n-shadow-subtle)',
                // Cyan/Turquoise glow utilities (Ocean Tech theme)
                'glow-accent': '0 0 32px rgba(34, 211, 238, 0.25)',
                'glow-accent-sm': '0 0 16px rgba(34, 211, 238, 0.20)',
                'glow-accent-md': '0 0 24px rgba(34, 211, 238, 0.30)',
                'glow-accent-lg': '0 0 40px rgba(34, 211, 238, 0.35)',
                'glow-teal': '0 0 24px rgba(52, 211, 153, 0.25)',
                'glow-amber': '0 0 16px rgba(250, 204, 21, 0.25)',
                'glow-crit': '0 0 16px rgba(251, 113, 133, 0.25)',
                // Legacy compat aliases
                'glow-purple': '0 0 32px rgba(28, 111, 212,0.25)',
                'glow-purple-sm': '0 0 16px rgba(28, 111, 212,0.20)',
                'card': 'var(--n-shadow-panel)',
                'card-hover': 'var(--n-shadow-panel-hover)',
                'card-dark': 'var(--n-shadow-panel)',
                'glass': 'var(--n-shadow-subtle)',
                'glass-dark': 'var(--n-shadow-panel)',
                'glass-sm': 'var(--n-shadow-subtle)',
                'glass-md': 'var(--n-shadow-panel)',
                'glass-lg': 'var(--n-shadow-elevated)',
                'glass-glow': 'var(--n-shadow-panel)',
                'stat': 'var(--n-shadow-subtle)',
                'stat-hover': 'var(--n-shadow-panel-hover)',
                'glow-navy': 'var(--n-shadow-subtle)',
                'glow-sm': 'var(--n-shadow-subtle)',
                'glow-cyan': '0 0 24px rgba(28, 111, 212,0.20)',
                'inner-glow': 'inset 0 1px 0 rgba(230,238,245,0.04)',
                'neon': '0 0 32px rgba(28, 111, 212,0.20)',
                'elevated-sm': 'var(--n-shadow-panel-hover)',
            },
            backdropBlur: {
                xs: '2px',
            },
            animation: {
                'fade-in': 'fadeIn 200ms ease-out',
                'slide-up': 'slideUp 200ms ease-out',
                'slide-down': 'slideDown 200ms ease-out',
                'slide-left': 'slideLeft 200ms ease-out',
                'scale-in': 'scaleIn 200ms ease-out',
                'shimmer': 'shimmer 2.2s linear infinite',
                'pulse-slow': 'pulse 3s ease-in-out infinite',
                'glow-pulse': 'glowPulse 3s ease-in-out infinite',
            },
            keyframes: {
                fadeIn: {
                    '0%': { opacity: '0' },
                    '100%': { opacity: '1' },
                },
                slideUp: {
                    '0%': { opacity: '0', transform: 'translateY(8px)' },
                    '100%': { opacity: '1', transform: 'translateY(0)' },
                },
                slideDown: {
                    '0%': { opacity: '0', transform: 'translateY(-6px)' },
                    '100%': { opacity: '1', transform: 'translateY(0)' },
                },
                slideLeft: {
                    '0%': { opacity: '0', transform: 'translateX(-8px)' },
                    '100%': { opacity: '1', transform: 'translateX(0)' },
                },
                scaleIn: {
                    '0%': { opacity: '0', transform: 'scale(0.96)' },
                    '100%': { opacity: '1', transform: 'scale(1)' },
                },
                shimmer: {
                    '0%': { backgroundPosition: '-200% 0' },
                    '100%': { backgroundPosition: '200% 0' },
                },
                glowPulse: {
                    '0%, 100%': { opacity: '0.6' },
                    '50%': { opacity: '1' },
                },
            },
            backgroundImage: {
                'graphite-gradient': 'linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                'graphite-gradient-light': 'linear-gradient(180deg, #F0F5FA 0%, #E0EBF3 100%)',
                'sidebar-gradient': 'linear-gradient(180deg, #06090D 0%, #090D14 100%)',
                // Legacy compat
                'naval-gradient': 'linear-gradient(180deg, #06090D 0%, #0A0E16 100%)',
                'naval-gradient-light': 'linear-gradient(180deg, #F0F5FA 0%, #E0EBF3 100%)',
            },
            transitionTimingFunction: {
                'cinematic': 'cubic-bezier(0.4, 0, 0.2, 1)',
                'maritime': 'cubic-bezier(0.4, 0, 0.2, 1)',
                'smooth': 'cubic-bezier(0.4, 0, 0.2, 1)',
            },
            transitionDuration: {
                '160': '160ms',
                '180': '180ms',
                '220': '220ms',
                '280': '280ms',
                '320': '320ms',
            },
        },
    },
    plugins: [],
}
