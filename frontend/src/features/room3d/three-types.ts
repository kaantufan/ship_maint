// Type-only view of the vendored three.js bundle. Nothing here is loaded at runtime: the bundle is fetched by mount.ts after a WebGL2
// context exists, and the rest of the engine receives it as an argument.
import type * as ThreeModule from './vendor/three.module.min.js';

/** The module namespace of the vendored bundle. */
export type Three = typeof ThreeModule;
export type Theme = 'dark' | 'light';

export type {
    BufferGeometry, CanvasTexture, Color, Euler, Group, Intersection, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
    Object3D, PerspectiveCamera, Quaternion, Vector2, Vector3, WebGLRenderer,
} from './vendor/three.module.min.js';
