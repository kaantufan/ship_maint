// Public value types of the engine (the data going in and out of the 3D room). Nothing here knows about three.js or React.
import type { PlacedItem } from './layout';
import type { RoomSpec } from './rooms';
import type { Theme } from './three-types';

/** The status of one system: 'overdue' and 'soon' get a pin with `count` (jobs) on it, 'ok' none. */
export type RoomState = 'overdue' | 'soon' | 'ok';
export interface RoomItemStatus { state: RoomState; count?: number }
/** item id -> status. An id that is missing counts as 'ok'. */
export type RoomStates = Readonly<Record<string, RoomItemStatus>>;

/** Why the 3D view could not be shown: no usable WebGL2 context, the engine code failed to load, or the renderer could not start. */
export type UnavailableReason = 'webgl' | 'load' | 'renderer';

export interface RoomView {
    room: RoomSpec;
    items: readonly PlacedItem[];
    states: RoomStates;
    /** the selected item gets a highlighted outline and pin; null for none */
    selectedId: string | null;
    /** no camera animation and no calm pulse (the view stays 3D, it just stops moving on its own) */
    reducedMotion: boolean;
    theme?: Theme;
}

export interface RoomCallbacks {
    /** a machine or a pin was tapped (id), or the empty floor was (null) */
    onSelect?: (id: string | null) => void;
    /** the user turned or zoomed the room (true) or the default view is back (false): the caller shows its reset button accordingly */
    onViewChange?: (changed: boolean) => void;
    /** the WebGL context was lost: switch to the plan. It may come back (onContextRestored). */
    onContextLost?: () => void;
    onContextRestored?: () => void;
}

export interface RoomStats {
    /** draw calls and triangles of the last frame, as counted by the renderer */
    calls: number;
    triangles: number;
    frames: number;
    items: number;
    /** pixel ratio in use (at most 1.5; 1 when the first frames were too slow) */
    pixelRatio: number;
}

export interface RoomHandle {
    /** change any part of the view; only what changed is redone, and a frame is drawn if something visible did */
    update(next: Partial<RoomView>): void;
    /** back to the default three-quarter view */
    resetView(): void;
    stats(): RoomStats;
    /** release everything (renderer, GPU resources, listeners, elements). Safe to call twice. */
    dispose(): void;
}
