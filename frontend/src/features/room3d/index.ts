// The 3D room: public surface of the engine. React-free; the dashboard component wires these to data, translations and the plan fallback.
//
//   planRoom(systems, sector)      systems + sector -> room (style, size), placed machines, machines that did not fit   (pure)
//   buildPlan(room, items)         the same placement as 2D data to draw as SVG: fallback and accessible equivalent        (pure, no three.js)
//   mountRoom(container, options)  draws the 3D view; loads three.js only after a WebGL2 context was obtained
export { planRoom, roomStyleFor, insideRoom, LIMITS } from './layout';
export type { Limits, PlacedItem, RoomPlan, RoomSystem, UnplacedItem, UnplacedReason } from './layout';
export { buildPlan, placeBadges, PX } from './plan';
export type { PlanItem, PlanModel, Share } from './plan';
export { isModelKind } from './registry';
export { mountRoom } from './mount';
export type { MountOptions, MountResult } from './mount';
export type { RoomSpec } from './rooms';
export type { RoomStyle } from './templates';
export type { Theme } from './three-types';
export type { RoomCallbacks, RoomHandle, RoomItemStatus, RoomState, RoomStates, RoomStats, RoomView, UnavailableReason } from './types';
