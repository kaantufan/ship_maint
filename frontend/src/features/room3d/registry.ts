// The static facts about every machine kind the engine can draw: category (for ordering), nominal footprint, default body colour and the
// cost of one copy for the 3D budget. Pure data, no three.js: the layout, the plan and the budget checks read it without loading the engine.
// The geometry itself lives in models/<kind>.ts. There are no display names here: whatever the user reads comes from the caller.

/** Body colours of painted housings: calm neutrals only. Red and amber mean "overdue" and "due soon" and nothing else, so no machine body is red or amber. */
export type AccentKey = 'slate' | 'pale' | 'grey' | 'charcoal';
export const ACCENTS: Readonly<Record<AccentKey, { readonly dark: string; readonly light: string }>> = {
    slate: { dark: '#5a6b80', light: '#98a8bb' },
    pale: { dark: '#7d8a99', light: '#c3cbd6' },
    grey: { dark: '#4f5966', light: '#a3adba' },
    charcoal: { dark: '#39424f', light: '#7b8798' },
};

export type Category = 'power' | 'fluid' | 'heat' | 'electric' | 'special' | 'neutral';
/** Order machines are laid out in: related machines end up side by side. */
export const CATEGORY_ORDER: readonly Category[] = ['power', 'fluid', 'heat', 'electric', 'special', 'neutral'];

export interface KindSpec {
    readonly id: string;
    readonly category: Category;
    /** footprint [width (x), depth (z), height (y)] in metres at scale 1; the builders are checked against these numbers in the tests */
    readonly fp: readonly [number, number, number];
    readonly accent: AccentKey;
}

/** What a system without a (known) kind is drawn as. */
export const NEUTRAL_KIND = 'box';

const K = (id: string, category: Category, fp: readonly [number, number, number], accent: AccentKey): readonly [string, KindSpec] => [id, { id, category, fp, accent }];

export const KINDS: ReadonlyMap<string, KindSpec> = new Map([
    K('dizel', 'power', [8.28, 2.09, 3.09], 'slate'),
    K('jenset', 'power', [4.17, 1.3, 1.95], 'pale'),
    K('motor', 'power', [1.48, 0.7, 0.83], 'slate'),
    K('disli', 'power', [2.31, 0.87, 1.14], 'grey'),
    K('pompa', 'fluid', [2.27, 0.7, 1.05], 'slate'),
    K('yangin', 'fluid', [2.82, 1.27, 1.7], 'grey'),
    K('kompresor', 'fluid', [2.54, 0.84, 1.73], 'slate'),
    K('separator', 'fluid', [1.46, 1, 1.5], 'pale'),
    K('dtank', 'fluid', [1.95, 1.71, 2.55], 'grey'),
    K('ytank', 'fluid', [3.04, 1.32, 1.72], 'grey'),
    K('esanjor', 'fluid', [1.27, 0.5, 1.45], 'pale'),
    K('kazan', 'heat', [3.58, 1.56, 2.44], 'grey'),
    K('chiller', 'heat', [3.69, 1.34, 1.72], 'slate'),
    K('ahu', 'heat', [4.83, 1.67, 1.9], 'pale'),
    K('pano', 'electric', [2.4, 0.71, 2.15], 'grey'),
    K('trafo', 'electric', [1.9, 1.29, 2.09], 'grey'),
    K('nasel', 'special', [7.4, 2.29, 2.55], 'grey'),
    K('konveyor', 'special', [4.29, 1.26, 1.03], 'slate'),
    K('palanga', 'special', [3.4, 1.5, 2.85], 'grey'),
    K(NEUTRAL_KIND, 'neutral', [1.4, 1, 1.1], 'pale'),
]);

/** true when the engine has a dedicated model for `kind` (the neutral box is what everything else becomes) */
export const isModelKind = (kind: string | null | undefined): boolean => !!kind && kind !== NEUTRAL_KIND && KINDS.has(kind);

/** The kind a system is drawn as: its own when the engine has a model for it, otherwise the neutral box. */
export const resolveKind = (kind: string | null | undefined): string => (isModelKind(kind) ? (kind as string) : NEUTRAL_KIND);

// What one copy costs the 3D view: [draw calls, triangles], measured from the real geometry by kit.test.ts (renderer.info of one machine,
// shadow blob and edges included), when it is drawn on its own. layout.ts caps the sum per room (LIMITS.calls, LIMITS.tris); the view itself merges
// the machines of a room into a few meshes, so its real calls per frame do not grow with the sum (host.test.ts checks that).
export const COST: ReadonlyMap<string, readonly [number, number]> = new Map([
    ['dizel', [10, 6718]], ['jenset', [8, 3870]], ['motor', [7, 2334]], ['disli', [7, 1502]], ['pompa', [8, 3674]], ['yangin', [8, 4834]],
    ['kompresor', [9, 4534]], ['separator', [8, 3238]], ['dtank', [8, 3582]], ['ytank', [7, 3574]], ['esanjor', [7, 2682]], ['kazan', [9, 4462]],
    ['chiller', [10, 8254]], ['ahu', [7, 2662]], ['pano', [9, 3370]], ['trafo', [8, 6122]], ['nasel', [9, 6266]], ['konveyor', [9, 3570]], ['palanga', [5, 1910]],
    [NEUTRAL_KIND, [5, 178]],
]);
