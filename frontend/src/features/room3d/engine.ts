// The part of the engine that needs three.js: the scene host with the kit, the models and the room shells. mount.ts loads this module together
// with the vendored library, and only after a WebGL2 context exists, so it is its own lazy chunk.
export { createHost } from './host';
