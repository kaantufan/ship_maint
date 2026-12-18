import { afterEach, describe, expect, it, vi } from 'vitest';
import { countDraw, stubCanvas, THREE } from './__tests__/helpers';
import { createKit, instantiate } from './kit';
import { MODELS } from './models';
import { COST, KINDS, NEUTRAL_KIND, isModelKind, resolveKind } from './registry';
import { buildRoom } from './rooms';
import { TEMPLATES } from './templates';

afterEach(() => vi.restoreAllMocks());

const kinds = [...KINDS.keys()];
const kit = createKit(THREE);

/** one placed copy as the host builds it: the machine group plus its shadow blob */
function oneCopy(kind: string) {
    const inst = instantiate(THREE, kit.proto(kind, MODELS.get(kind)!), { accent: KINDS.get(kind)!.accent, theme: 'dark' });
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
    const root = new THREE.Group();
    root.add(inst.group, blob);
    return { inst, ...countDraw(root) };
}

describe('registry', () => {
    it('has a model for every kind and no model without a kind', () => {
        expect([...MODELS.keys()].sort()).toEqual([...kinds].sort());
        expect([...COST.keys()].sort()).toEqual([...kinds].sort());
    });

    it('treats missing and unknown kinds as the neutral box', () => {
        expect(resolveKind(null)).toBe(NEUTRAL_KIND);
        expect(resolveKind('')).toBe(NEUTRAL_KIND);
        expect(resolveKind('toString')).toBe(NEUTRAL_KIND);
        expect(resolveKind('__proto__')).toBe(NEUTRAL_KIND);
        expect(resolveKind('box')).toBe(NEUTRAL_KIND);
        expect(resolveKind('dizel')).toBe('dizel');
        expect(isModelKind('pompa')).toBe(true);
        expect(isModelKind('box')).toBe(false);
        expect(isModelKind(undefined)).toBe(false);
    });
});

describe.each(kinds)('model %s', (kind) => {
    it('matches its footprint, and its draw calls and triangles stay inside the budget', () => {
        const proto = kit.proto(kind, MODELS.get(kind)!);
        const fp = KINDS.get(kind)!.fp;
        proto.fp.forEach((v, i) => expect(Math.abs(v - fp[i]) / fp[i]).toBeLessThan(0.02));
        const { calls, triangles, inst } = oneCopy(kind);
        const [cc, ct] = COST.get(kind)!;
        expect(calls).toBeLessThanOrEqual(12);
        expect(triangles).toBeLessThanOrEqual(9000);
        expect(calls).toBe(cc);
        expect(triangles).toBe(ct);
        inst.dispose();
    });
});

describe('instances', () => {
    it('themes, accents and dimming change the colours of one copy only', () => {
        const a = instantiate(THREE, kit.proto('pano', MODELS.get('pano')!), { accent: 'grey', theme: 'dark' });
        const b = instantiate(THREE, kit.proto('pano', MODELS.get('pano')!), { accent: 'grey', theme: 'dark' });
        const colorsOf = (g: typeof a.group): number[] => {
            const mesh = g.children.find((c) => c instanceof THREE.Mesh && c.name === 'semi') as InstanceType<typeof THREE.Mesh>;
            return [...mesh.geometry.getAttribute('color').array.slice(0, 3)];
        };
        const before = colorsOf(b.group);
        a.setTheme('light');
        a.setAccent('charcoal');
        a.dim(0.5, new THREE.Color('#ffffff'));
        expect(colorsOf(a.group)).not.toEqual(before);
        expect(colorsOf(b.group)).toEqual(before);
        a.dispose(); b.dispose();
    });

    it('shares geometry between copies and caches prototypes', () => {
        expect(kit.proto('motor', MODELS.get('motor')!)).toBe(kit.proto('motor', MODELS.get('motor')!));
        expect(kit.newBuilder('x').hasShapes()).toBe(false);
        kit.disposeAll();
        expect(kit.proto('motor', MODELS.get('motor')!).tris).toBeGreaterThan(0);
    });

    it('an empty builder bakes an empty prototype', () => {
        const p = kit.newBuilder('empty').finish();
        expect(p.fp).toEqual([0, 0, 0]);
        expect(p.flat).toEqual([]);
    });
});

describe('rooms', () => {
    it.each([...TEMPLATES.keys()])('builds the %s room in both themes', (style) => {
        stubCanvas();
        const t = TEMPLATES.get(style)!;
        const room = buildRoom(THREE, kit, { style, w: t.w + 4, d: t.d + 2 }, 'dark');
        const { calls } = countDraw(room.group);
        expect(calls).toBeLessThan(40);
        expect(room.h).toBe(t.h);
        room.setTheme('light');
        room.setTheme('dark');
        expect(room.edgeMats.length).toBe(room.ceiling ? 2 : 1);
        expect(room.lamps.length).toBe(style === 'open' ? 0 : style === 'machinery' ? 3 : style === 'utility' ? 4 : style === 'nacelle' ? 2 : 3);
        room.dispose();
    });
});
