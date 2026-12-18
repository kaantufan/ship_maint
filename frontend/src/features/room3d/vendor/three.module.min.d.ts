// Hand-written declarations for the tree-shaken three.js bundle next to this file (see THIRD_PARTY.md).
// Object3D, Material and BufferAttribute are abstract here: the bundle exports their subclasses only.
// Only the surface that src/features/room3d actually calls is declared. Keep this file in step with the bundle's export list.

export type ColorRepresentation = Color | string | number;

export interface Sphere {
    radius: number;
}

export class Vector2 {
    x: number;
    y: number;
    constructor(x?: number, y?: number);
    set(x: number, y: number): this;
}

export class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
    set(x: number, y: number, z: number): this;
    setScalar(s: number): this;
    copy(v: Vector3): this;
    clone(): Vector3;
    add(v: Vector3): this;
    sub(v: Vector3): this;
    multiplyScalar(s: number): this;
    divideScalar(s: number): this;
    addScaledVector(v: Vector3, s: number): this;
    distanceTo(v: Vector3): number;
    length(): number;
    dot(v: Vector3): number;
    crossVectors(a: Vector3, b: Vector3): this;
    normalize(): this;
    applyMatrix4(m: Matrix4): this;
    project(camera: PerspectiveCamera): this;
}

export class Euler {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number, order?: string);
    set(x: number, y: number, z: number, order?: string): this;
}

export class Quaternion {
    constructor();
    identity(): this;
    setFromEuler(e: Euler): this;
    setFromUnitVectors(from: Vector3, to: Vector3): this;
}

export class Matrix4 {
    elements: number[];
    constructor();
    identity(): this;
    compose(position: Vector3, quaternion: Quaternion, scale: Vector3): this;
    multiply(m: Matrix4): this;
    scale(v: Vector3): this;
    fromArray(array: ArrayLike<number>, offset?: number): this;
    makeRotationX(theta: number): this;
    makeRotationY(theta: number): this;
    makeRotationZ(theta: number): this;
}

export class Color {
    r: number;
    g: number;
    b: number;
    constructor(color?: ColorRepresentation);
    set(color: ColorRepresentation): this;
    copy(color: Color): this;
    lerp(color: Color, alpha: number): this;
}

export abstract class BufferAttribute {
    array: Float32Array;
    count: number;
    needsUpdate: boolean;
    getX(index: number): number;
    getY(index: number): number;
    getZ(index: number): number;
}

export class Float32BufferAttribute extends BufferAttribute {
    constructor(array: ArrayLike<number> | number, itemSize: number);
}

export class BufferGeometry {
    attributes: Record<string, BufferAttribute>;
    index: BufferAttribute | null;
    boundingSphere: Sphere | null;
    constructor();
    setAttribute(name: string, attribute: BufferAttribute): this;
    getAttribute(name: string): BufferAttribute;
    computeBoundingSphere(): void;
    scale(x: number, y: number, z: number): this;
    rotateX(angle: number): this;
    dispose(): void;
}

export class BoxGeometry extends BufferGeometry {
    constructor(width?: number, height?: number, depth?: number);
}
export class PlaneGeometry extends BufferGeometry {
    constructor(width?: number, height?: number);
}
export class SphereGeometry extends BufferGeometry {
    constructor(radius?: number, widthSegments?: number, heightSegments?: number);
}
export class TorusGeometry extends BufferGeometry {
    constructor(radius?: number, tube?: number, radialSegments?: number, tubularSegments?: number);
}
export class LatheGeometry extends BufferGeometry {
    constructor(points: Vector2[], segments?: number);
}
export class EdgesGeometry extends BufferGeometry {
    constructor(geometry: BufferGeometry, thresholdAngle?: number);
}

export class CanvasTexture {
    colorSpace: string;
    wrapS: number;
    wrapT: number;
    anisotropy: number;
    repeat: Vector2;
    constructor(canvas: HTMLCanvasElement);
    dispose(): void;
}

export const SRGBColorSpace: string;
export const RepeatWrapping: number;
export const ACESFilmicToneMapping: number;
export const DoubleSide: number;

export interface MaterialParameters {
    color?: ColorRepresentation;
    transparent?: boolean;
    opacity?: number;
    depthWrite?: boolean;
    visible?: boolean;
    vertexColors?: boolean;
    map?: CanvasTexture | null;
}
export interface MeshStandardMaterialParameters extends MaterialParameters {
    roughness?: number;
    metalness?: number;
    flatShading?: boolean;
}

export abstract class Material {
    transparent: boolean;
    opacity: number;
    depthWrite: boolean;
    visible: boolean;
    needsUpdate: boolean;
    dispose(): void;
}
export class MeshStandardMaterial extends Material {
    color: Color;
    map: CanvasTexture | null;
    constructor(parameters?: MeshStandardMaterialParameters);
}
export class MeshBasicMaterial extends Material {
    color: Color;
    map: CanvasTexture | null;
    constructor(parameters?: MaterialParameters);
}
export class LineBasicMaterial extends Material {
    color: Color;
    constructor(parameters?: MaterialParameters);
}

export abstract class Object3D {
    name: string;
    visible: boolean;
    renderOrder: number;
    frustumCulled: boolean;
    matrixWorldAutoUpdate: boolean;
    readonly isMesh?: boolean;
    readonly position: Vector3;
    readonly rotation: Euler;
    readonly scale: Vector3;
    readonly children: Object3D[];
    readonly userData: Record<string, unknown>;
    readonly matrixWorld: Matrix4;
    add(...objects: Object3D[]): this;
    remove(...objects: Object3D[]): this;
    updateMatrixWorld(force?: boolean): void;
}
export class Group extends Object3D {}
export class Scene extends Object3D {}
export class Mesh extends Object3D {
    geometry: BufferGeometry;
    material: Material | Material[];
    constructor(geometry?: BufferGeometry, material?: Material | Material[]);
}
export class InstancedMesh extends Mesh {
    count: number;
    instanceMatrix: BufferAttribute;
    instanceColor: BufferAttribute | null;
    constructor(geometry: BufferGeometry, material: Material, count: number);
    setMatrixAt(index: number, matrix: Matrix4): void;
    setColorAt(index: number, color: Color): void;
}
export class LineSegments extends Object3D {
    geometry: BufferGeometry;
    material: Material;
    constructor(geometry?: BufferGeometry, material?: Material);
}

export class HemisphereLight extends Object3D {
    color: Color;
    groundColor: Color;
    intensity: number;
    constructor(skyColor?: ColorRepresentation, groundColor?: ColorRepresentation, intensity?: number);
}
export class DirectionalLight extends Object3D {
    color: Color;
    intensity: number;
    target: Object3D;
    constructor(color?: ColorRepresentation, intensity?: number);
}
export class PointLight extends Object3D {
    color: Color;
    intensity: number;
    constructor(color?: ColorRepresentation, intensity?: number, distance?: number, decay?: number);
}

export class PerspectiveCamera extends Object3D {
    fov: number;
    aspect: number;
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    updateProjectionMatrix(): void;
    lookAt(x: number, y: number, z: number): void;
}

export interface Intersection {
    object: Object3D;
    point: Vector3;
    distance: number;
}
export class Raycaster {
    ray: { origin: Vector3; direction: Vector3 };
    constructor();
    set(origin: Vector3, direction: Vector3): void;
    setFromCamera(coords: Vector2, camera: PerspectiveCamera): void;
    intersectObject(object: Object3D, recursive?: boolean): Intersection[];
    intersectObjects(objects: Object3D[], recursive?: boolean): Intersection[];
}

export interface WebGLRendererParameters {
    canvas?: HTMLCanvasElement;
    context?: WebGL2RenderingContext;
    antialias?: boolean;
    alpha?: boolean;
    powerPreference?: string;
}
export class WebGLRenderer {
    toneMapping: number;
    toneMappingExposure: number;
    readonly info: {
        render: { calls: number; triangles: number };
        memory: { geometries: number; textures: number };
    };
    constructor(parameters?: WebGLRendererParameters);
    setClearColor(color: ColorRepresentation, alpha?: number): void;
    setPixelRatio(value: number): void;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    render(scene: Object3D, camera: PerspectiveCamera): void;
    dispose(): void;
    forceContextLoss(): void;
}
