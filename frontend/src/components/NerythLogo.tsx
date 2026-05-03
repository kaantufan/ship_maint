import { useState } from 'react';

let _logoCount = 0;

interface NerythLogoProps {
    className?: string;
    size?: number;
    /** Pass a hex/color string to render a flat monochrome silhouette instead of the full metallic version. */
    color?: string;
}

/**
 * Neryth Logo — Metallic "N" mark with gear accents.
 * Rich mode (default): dark navy body, cyan-blue rim highlights, gear details.
 * Mono mode (when `color` prop is passed): flat N silhouette in the given color.
 */
export default function NerythLogo({ className = '', size = 24, color }: NerythLogoProps) {
    const [uid] = useState(() => `nlg${++_logoCount}`);

    /* ── Mono / override mode ── */
    if (color) {
        return (
            <svg width={size} height={size} viewBox="0 0 48 48" fill="none"
                 xmlns="http://www.w3.org/2000/svg" className={className}>
                <rect x="5"  y="4" width="9" height="40" rx="1.5" fill={color} />
                <polygon points="14,4 21,4 41,44 34,44"           fill={color} />
                <rect x="34" y="4" width="9" height="40" rx="1.5" fill={color} />
            </svg>
        );
    }

    /* ── Rich metallic mode ── */
    const b = `${uid}-b`; // body gradient ID
    const r = `${uid}-r`; // rim gradient ID
    const s = `${uid}-s`; // shine gradient ID

    return (
        <svg width={size} height={size} viewBox="0 0 48 48" fill="none"
             xmlns="http://www.w3.org/2000/svg" className={className}>
            <defs>
                {/* Dark navy body: top-left bright → bottom-right deep */}
                <linearGradient id={b} x1="5" y1="4" x2="43" y2="44" gradientUnits="userSpaceOnUse">
                    <stop offset="0%"   stopColor="#1C3A5C" />
                    <stop offset="55%"  stopColor="#0F2440" />
                    <stop offset="100%" stopColor="#071829" />
                </linearGradient>

                {/* Cyan-blue rim: bright top-left → deep blue bottom-right */}
                <linearGradient id={r} x1="5" y1="4" x2="43" y2="44" gradientUnits="userSpaceOnUse">
                    <stop offset="0%"   stopColor="#80CAFF" />
                    <stop offset="45%"  stopColor="#5BADF7" />
                    <stop offset="100%" stopColor="#06B6D4" />
                </linearGradient>

                {/* Top-face gloss shine (vertical fade) */}
                <linearGradient id={s} x1="0" y1="4" x2="0" y2="16" gradientUnits="userSpaceOnUse">
                    <stop offset="0%"   stopColor="#FFFFFF" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0"    />
                </linearGradient>
            </defs>

            {/* ────── N letter body ────── */}
            {/* Left pillar  (x 5–14, y 4–44) */}
            <rect x="5"  y="4" width="9" height="40" rx="1.5" fill={`url(#${b})`} />
            {/* Diagonal     (14,4)→(21,4)→(41,44)→(34,44) */}
            <polygon points="14,4 21,4 41,44 34,44"           fill={`url(#${b})`} />
            {/* Right pillar (x 34–43, y 4–44) */}
            <rect x="34" y="4" width="9" height="40" rx="1.5" fill={`url(#${b})`} />

            {/* ────── Cyan rim highlights ────── */}
            {/* Left pillar — outer left edge */}
            <rect x="5"  y="4" width="2"  height="40" rx="1"   fill={`url(#${r})`} opacity="0.90" />
            {/* Left pillar — top edge */}
            <rect x="5"  y="4" width="9"  height="2"  rx="0.5" fill={`url(#${r})`} opacity="0.95" />
            {/* Diagonal — outer left edge */}
            <line x1="14" y1="4" x2="34" y2="44"
                  stroke={`url(#${r})`} strokeWidth="2" strokeLinecap="round" opacity="0.75" />
            {/* Right pillar — outer right edge */}
            <rect x="41" y="4" width="2"  height="40" rx="1"   fill={`url(#${r})`} opacity="0.90" />
            {/* Right pillar — top edge */}
            <rect x="34" y="4" width="9"  height="2"  rx="0.5" fill={`url(#${r})`} opacity="0.95" />

            {/* ────── Top-face gloss ────── */}
            <rect x="5"  y="4" width="9" height="10" fill={`url(#${s})`} />
            <rect x="34" y="4" width="9" height="10" fill={`url(#${s})`} />
            {/* Inner left-face vertical highlight */}
            <rect x="6" y="5" width="1.5" height="37" rx="0.75" fill="white" opacity="0.07" />

            {/* ────── Gear: base of left pillar ────── */}
            <g transform="translate(9.5,39)" opacity="0.92">
                <circle r="3"   fill="#0A1C30" stroke={`url(#${r})`} strokeWidth="0.9" />
                <circle r="1.2" fill="#5BADF7" />
                {/* 4 cardinal teeth */}
                <rect x="-0.55" y="-4.1"  width="1.1" height="1.6" rx="0.35" fill="#5BADF7" />
                <rect x="-0.55" y="2.5"   width="1.1" height="1.6" rx="0.35" fill="#5BADF7" />
                <rect x="-4.1"  y="-0.55" width="1.6" height="1.1" rx="0.35" fill="#5BADF7" />
                <rect x="2.5"   y="-0.55" width="1.6" height="1.1" rx="0.35" fill="#5BADF7" />
            </g>

            {/* ────── Gear: base of right pillar ────── */}
            <g transform="translate(38.5,39)" opacity="0.92">
                <circle r="3"   fill="#0A1C30" stroke={`url(#${r})`} strokeWidth="0.9" />
                <circle r="1.2" fill="#5BADF7" />
                <rect x="-0.55" y="-4.1"  width="1.1" height="1.6" rx="0.35" fill="#5BADF7" />
                <rect x="-0.55" y="2.5"   width="1.1" height="1.6" rx="0.35" fill="#5BADF7" />
                <rect x="-4.1"  y="-0.55" width="1.6" height="1.1" rx="0.35" fill="#5BADF7" />
                <rect x="2.5"   y="-0.55" width="1.6" height="1.1" rx="0.35" fill="#5BADF7" />
            </g>

            {/* ────── Subtle bottom glow reflection ────── */}
            <ellipse cx="24" cy="44" rx="15" ry="1.5" fill="#06B6D4" opacity="0.18" />
        </svg>
    );
}
