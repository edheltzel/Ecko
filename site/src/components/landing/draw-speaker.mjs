import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { optimize } from 'svgo';

const kit = process.env.ANATOMY_KIT || join(homedir(), '.agents/skills/anatomy/kit');
const [K, G, A] = await Promise.all(
  ['iso-kit', 'lathe', 'audit'].map((name) => import(pathToFileURL(join(kit, name + '.mjs')).href)),
);
const width = 600;
const height = 464;
const P = K.fitProjection(K.boxCorners({ x: -165, y: -100, w: 330, d: 130 }, 0, 220), width, height, {
  pad: 22,
  azimuth: 64,
  elevation: 21,
});
const R = A.recorder(P);
const at = (p) => K.iso(p, P);
const front = (x, z) => G.frameOf([x, 0, z], [0, 1, 0], [1, 0, 0], [0, 0, -1]);
const path = (points, closed) => K.pathOf(points.map(at), closed);
const many = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
const line = (d, tone = 'lo', className) => K.lineSvg(d, { tone, className });
const ring = (frame, y, r, tone, className) => line(G.circleOf(frame, y, r, P), tone, className);
const onFace = (x, y, z, w, h, r) =>
  path(
    K.roundedPlan({ x: x - w / 2, y: z - h / 2, w, d: h, r }, 4).map(([u, v]) => [u, y, v]),
    true,
  );

function place(part, center, shape, paths, { tone = 'mid', inner = '', material } = {}) {
  const name = R.nameFor(part);
  const svg = K.solidSvg(paths, { tone, inner, className: material, crease: 'lo' });
  R.put({ name, at: center, shapes: [R.solid({ ...shape, name })], svg });
}

function plate(name, x, z, w, h, r, y, depth, details) {
  const F = front(x, z);
  const plan = K.roundedPlan({ x: -w / 2, y: -h / 2, w, d: h, r }, r > 6 ? 7 : 4);
  place(
    name,
    [x, y + depth / 2, z],
    A.prism(F, plan, y, y + depth),
    G.prismOf(F, plan, y, y + depth, P),
    details,
  );
}

function disc(name, F, y, to, r, details) {
  place(
    name,
    G.pointOf(F, (y + to) / 2, 0, 0),
    A.disc(F, y, to, r),
    G.disc(y, to, r, F, P, { steps: Math.max(12, Math.min(68, Math.ceil(r * 2))) }),
    details,
  );
}

function screw(x, z, y, r = 2.5) {
  const F = front(x, z);
  const slot = path([G.pointOf(F, y + 1, r, -0.8), G.pointOf(F, y + 1, r, Math.PI - 0.8)]);
  disc('screw', F, y, y + 1, r, { inner: line(slot, 'mid') });
}

for (const x of [-134, 134])
  for (const y of [-78, -17]) {
    for (const [name, start, end, r] of [
      ['pad', 0, 4, 12],
      ['foot', 4, 10, 13],
      ['collar', 10, 12, 14],
    ]) {
      const shape = A.cylinder(x, y, r, start, end - start, { ground: start === 0 });
      place(name, [x, y, (start + end) / 2], shape, K.cylinder(x, y, r, start, end - start, P, 24), {
        tone: 'lo',
      });
    }
  }

const rim = K.roundedPlan({ x: -165, y: -100, w: 330, d: 200, r: 10 }, 7);
const [vx, , vz] = G.viewOf(P);
const facing = rim.map(([x, z], i) => {
  const [nextX, nextZ] = rim[(i + 1) % rim.length];
  return (nextZ - z) * vx + (nextX - x) * vz > 0;
});
const contour = rim.slice(facing.lastIndexOf(false) + 1).concat(rim.slice(0, facing.indexOf(false) + 1));
const seams = [-92, -7].map((y) => path(contour.map(([x, z]) => [x, y, 112 - z]))).join('');
plate('case', 0, 112, 330, 200, 10, -98, 98, { inner: line(seams) });
plate('back', 0, 112, 326, 196, 9, -100, 2, { tone: 'lo' });
plate('baffle', 0, 112, 326, 196, 9, 0, 5, { inner: line(onFace(0, 5, 112, 317, 187, 6)) });
for (const x of [-153, 153]) for (const z of [24, 200]) screw(x, z, 5, 2);

for (const y of [-78, -21])
  for (const z of [35, 183]) {
    const F = G.frameAlong([165, y, z], [1, 0, 0]);
    const slot = path([G.pointOf(F, 1, 3, 0), G.pointOf(F, 1, 3, Math.PI)]);
    disc('side screw', F, 0, 1, 3, { inner: line(slot) });
  }
for (let i = 0; i < 12; i++) {
  const plan = { x: 165, y: -82, w: 2.4, d: 65, r: 1.2 };
  const z = 52 + i * 10;
  place('sink', [166.2, -49.5, z + 1.5], A.slab(plan, z, 3, {}, 3), K.slabOf(plan, z, 3, P, 3), {
    tone: 'lo',
  });
}
for (let i = 0; i < 12; i++) {
  const plan = { x: -126 + i * 12, y: -75, w: 5, d: 52, r: 2.5 };
  place('louvre', [plan.x + 2.5, -49, 213], A.slab(plan, 212, 1.6, {}, 3), K.slabOf(plan, 212, 1.6, P, 3), {
    tone: 'lo',
  });
}
const rail = { x: 40, y: -68, w: 100, d: 37, r: 5 };
place('switch rail', [90, -49.5, 213], A.slab(rail, 212, 2), K.slabOf(rail, 212, 2, P, 8, 1.5));
for (let i = 0; i < 3; i++) {
  const x = 48 + i * 29;
  const plan = { x, y: -61, w: 25, d: 23, r: 4 };
  const mark = path([
    [x + 6, -49.5, 219],
    [x + 19, -49.5, 219],
  ]);
  const plus = path([
    [x + 12.5, -56, 219],
    [x + 12.5, -43, 219],
  ]);
  const pause =
    path([
      [x + 9, -55, 219],
      [x + 9, -44, 219],
    ]) +
    path([
      [x + 16, -55, 219],
      [x + 16, -44, 219],
    ]);
  const glyph = '<path class="glyph" d="' + [mark, pause, mark + plus][i] + '"/>';
  place('key', [x + 12.5, -49.5, 216.5], A.slab(plan, 214, 5), K.slabOf(plan, 214, 5, P, 8, 1), {
    inner: glyph,
  });
}

const speaker = front(-62, 112);
disc('basket', speaker, 5, 8, 87, { inner: ring(speaker, 8, 84) + ring(speaker, 8, 76) });
for (let i = 0; i < 8; i++) {
  const [x, , z] = G.pointOf(speaker, 8, 80, (i * Math.PI) / 4 + Math.PI / 8);
  disc('socket', front(x, z), 8, 8.6, 3.8, { tone: 'lo' });
  screw(x, z, 8.6);
}
disc('flange', speaker, 8, 12, 74, { tone: 'hi', inner: ring(speaker, 12, 72, 'mid') });
const profile = [
  [12, 70],
  [16, 70],
  [19, 67],
  [19, 61],
  [18, 57],
  [14, 23],
  [14, 0],
  [12, 0],
];
const ridges = many(7, (i) => ring(speaker, 14 + (4 + i * 4) / 8.5, 27 + i * 4, 'lo', 'ripple'));
const ribs = many(56, (i) =>
  path([G.pointOf(speaker, 19, 61, (i * Math.PI) / 28), G.pointOf(speaker, 19, 67, (i * Math.PI) / 28)]),
);
place('diaphragm', [-62, 16, 112], A.lathe(speaker, profile), G.lathe(profile, speaker, P, { steps: 80 }), {
  material: 'cone',
  tone: 'hi',
  inner: ridges + ring(speaker, 19, 61, 'mid') + ring(speaker, 19, 67, 'hi') + line(ribs),
});
const radius = (s) => 23 * Math.sqrt(Math.max(0, 1 - ((s - 14) / 13) ** 2));
const slope = (s) => (-((23 / 13) ** 2) * (s - 14)) / Math.max(radius(s), 1e-6);
const cap = Array.from({ length: 21 }, (_, i) => {
  const s = 14 + 13 * Math.sin((Math.PI * i) / 40);
  return [s, radius(s), 1];
});
place(
  'dust cap',
  [-62, 20, 112],
  A.solid(speaker, cap, { radius }),
  G.solidOf(cap, speaker, P, { steps: 44, smooth: { radius, slope } }),
  { tone: 'hi' },
);

plate('rack', 89, 112, 118, 174, 6, 5, 3, { inner: line(onFace(89, 8, 112, 112, 168, 4)) });
for (const x of [37, 141]) for (const z of [32, 192]) screw(x, z, 8, 1.7);
plate('bezel', 89, 156, 100, 62, 5, 8, 3);
const grid =
  many(9, (i) =>
    path([
      [53 + i * 9, 12, 131],
      [53 + i * 9, 12, 181],
    ]),
  ) +
  many(5, (i) =>
    path([
      [45, 12, 136 + i * 10],
      [133, 12, 136 + i * 10],
    ]),
  );
const wave = Array.from({ length: 121 }, (_, i) => {
  const x = i / 120;
  const envelope = Math.sin(Math.PI * x) ** 2 * (0.68 + 0.32 * Math.cos(8 * Math.PI * x));
  return [45 + x * 88, 12, 156 + 20 * envelope * Math.sin(26 * Math.PI * x)];
});
const trace = line(path(wave), 'lit', 'wave');
const scan = '<path class="iso-line scan" pathLength="1" d="' + path(wave) + '"/>';
plate('scope', 89, 156, 88, 50, 2, 11, 1, { material: 'glass', inner: line(grid, 'faint') + trace + scan });
for (let i = 0; i < 12; i++)
  plate('meter', 45 + 8 * i, 115, 5, 5, 0.8, 8, 1, { material: i < 8 ? 'meter' : 'meter dim' });
const knob = front(70, 75);
const ticks = many(41, (i) => {
  const angle = Math.PI * (0.75 + (i * 1.5) / 40);
  return path([G.pointOf(knob, 10, 29, angle), G.pointOf(knob, 10, i % 5 ? 26 : 24.5, angle)]);
});
disc('scale', knob, 8, 10, 30, { inner: ring(knob, 10, 29) + line(ticks, 'mid') });
disc('bearing', knob, 10, 12, 22);
const knurl = G.ribsOf(knob, 12, 24, 19, 64, P, { fade: [0.05, 0.5] });
disc('knob', knob, 12, 24, 19, { tone: 'hi', inner: K.fadedSvg(knurl, { tone: 'mid' }) });
const indicator = path([G.pointOf(knob, 25, 8, 5.2), G.pointOf(knob, 25, 16, 5.2)]);
disc('dial', knob, 24, 25, 17, { inner: ring(knob, 25, 16) + ring(knob, 25, 8) + line(indicator, 'hi') });
for (const z of [62, 89]) {
  const jack = front(122, z);
  disc('jack', jack, 8, 10, 9);
  disc('ferrule', jack, 10, 13, 7, { inner: ring(jack, 13, 5) });
  disc('opening', jack, 13, 13.3, 4, { material: 'glass' });
}
const holes = Array.from({ length: 69 }, (_, i) =>
  at([45 + (i % 23) * 4, 8.6, 36 + Math.floor(i / 23) * 3]),
);
plate('grille', 89, 39, 98, 11, 3, 8, 0.6, { inner: K.dotsSvg(holes, { size: 1 }) });

A.settle(R, P);
R.items.sort((a, b) => a.key - b.key);
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" class="speaker" aria-hidden="true" viewBox="0 0 ' +
  width +
  ' ' +
  height +
  '">\n' +
  R.items.map((item) => item.svg).join('\n') +
  '\n</svg>\n';
const { data } = optimize(svg, { plugins: ['convertPathData'] });
console.log(R.items.length, 'parts;', data.length, 'bytes');
A.auditOrExit(R, P);
if (!process.exitCode) writeFileSync(new URL('./speaker.svg', import.meta.url), data + '\n');
