interface NerythLogoProps {
    className?: string;
    /** Symbol side in px; with state="intro" it is the lockup height (symbol + name). */
    size?: number;
    /** Overrides the ink (defaults to currentColor, so the parent's text colour decides). */
    color?: string;
    /** static: seated mark. intro: halves slide together once, then the name appears (lockup).
     *  loading: halves open and close while a load is in progress.
     *  offline / syncing / online: connection openness 1 / 0.5 / 0. The halves ease to the new
     *  position (360 ms, 1100 ms toward syncing) and rest there; no motion while the state holds. */
    state?: 'static' | 'intro' | 'loading' | 'offline' | 'syncing' | 'online';
}

// Splice geometry (final-splice/splice.json, 64 x 64): two halves, the second is the first turned 180 degrees.
const HALF_A = 'M6 58L6 6L18 6L35 26.4L26.64 34.76L18 24.4L18 53L13 58Z';
const HALF_B = 'M58 6L58 58L46 58L29 37.6L37.36 29.24L46 39.6L46 11L51 6Z';
// Outlined name from final-splice/wordmark.svg, placed as in lockup-horizontal.svg (translate(74 11) scale(.875)).
const WORD: Array<[number, string]> = [
    [0, 'M0 42V2H8L28 28V2H36V42H28L8 16V42Z'],
    [41, 'M30.6 29.5H8C8.8 33.9 12 36.3 16.7 36.3C20.2 36.3 22.8 35 25.1 32.7L29.6 37.2C26.5 40.8 22.3 42.6 16.5 42.6C6.5 42.6 0 36.1 0 27C0 18.1 6.6 11.4 15.6 11.4C25.2 11.4 31 18.2 31 27C31 28 30.8 29 30.6 29.5Z M8 24H23.3C22.7 20.1 19.8 17.6 15.6 17.6C11.7 17.6 8.8 20 8 24Z'],
    [77, 'M0 42V12H7.6V17.3C9.4 13.8 13.3 11.6 18.5 11.6V19.6H16.8C11.5 19.6 8 23.1 8 29.2V42Z'],
    [97, 'M0 12H8.7L16.8 32.8L24.6 12H33L20.1 44C17.3 51 13.4 54 6.7 54H2L5.5 47H6.5C9.7 47 11.4 45.6 12.5 42.8L12.9 41.8Z'],
    [132, 'M0 12H5V7L8 4H13V12H21V18.8H13V30.8C13 34 14.5 35.2 17.5 35.2H21V42H16.2C8.6 42 5 38.5 5 31.3V18.8H0Z'],
    [158, 'M0 42V2H8V15.5C10.2 12.9 13.6 11.4 17.6 11.4C25.1 11.4 30 16.4 30 25V42H22V25.8C22 21 19.8 18.5 15.6 18.5C11 18.5 8 21.7 8 26.5V42Z'],
];

/**
 * Neryth logo: the Splice mark (two cut halves forming an N). Motion lives in index.css
 * (transform/opacity keyframes, off under prefers-reduced-motion); only `loading` repeats.
 * The connection states keep their geometry under reduced motion and show it without the glide.
 */
export default function NerythLogo({ className = '', size = 24, color, state = 'static' }: NerythLogoProps) {
    const fill = color ?? 'currentColor';
    const common = { fill, className: `splice-logo ${className}`.trim(), 'data-state': state } as const;

    if (state === 'intro') {
        return (
            <svg {...common} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 238.5 64"
                 width={(size * 238.5) / 64} height={size} role="img" aria-label="Neryth">
                <path className="splice-a" d={HALF_A} />
                <path className="splice-b" d={HALF_B} />
                <g className="splice-word">
                    <g transform="translate(74 11) scale(0.875)">
                        {WORD.map(([x, d]) => <path key={x} transform={`translate(${x} 0)`} d={d} />)}
                    </g>
                </g>
            </svg>
        );
    }

    return (
        <svg {...common} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"
             width={size} height={size} aria-hidden="true">
            <path className="splice-a" d={HALF_A} />
            <path className="splice-b" d={HALF_B} />
        </svg>
    );
}
