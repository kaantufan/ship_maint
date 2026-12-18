// Room shells: the size, walls and floor of each room style. Pure data: the layout and the plan read it without three.js.
// Coordinates are metres, the floor centre is (0, 0), x runs left to right, z towards the viewer, rotation is degrees about the vertical axis.
// The base size is what a room starts at; layout.ts grows it when the machines do not fit.

export type RoomStyle = 'machinery' | 'utility' | 'nacelle' | 'workshop' | 'open';
export type Wall = 'back' | 'left' | 'right';

export interface Template {
    readonly id: RoomStyle;
    readonly w: number;
    readonly d: number;
    /** wall height, 0 for no walls at all */
    readonly h: number;
    readonly floor: 'plate' | 'concrete';
    readonly walls: readonly Wall[];
}

export const TEMPLATES: ReadonlyMap<RoomStyle, Template> = new Map<RoomStyle, Template>([
    ['machinery', { id: 'machinery', w: 16, d: 7, h: 4.4, floor: 'plate', walls: ['back', 'left', 'right'] }],
    ['utility', { id: 'utility', w: 14, d: 8, h: 3.6, floor: 'concrete', walls: ['back', 'left', 'right'] }],
    ['nacelle', { id: 'nacelle', w: 13, d: 4.6, h: 3.4, floor: 'plate', walls: ['back', 'left', 'right'] }],
    ['workshop', { id: 'workshop', w: 14, d: 9, h: 4.6, floor: 'concrete', walls: ['back', 'left'] }],
    ['open', { id: 'open', w: 16, d: 10, h: 0, floor: 'concrete', walls: [] }],
]);

/** the template of a style; an unknown one falls back to the open floor */
export const templateOf = (style: string): Template => TEMPLATES.get(style as RoomStyle) ?? (TEMPLATES.get('open') as Template);
