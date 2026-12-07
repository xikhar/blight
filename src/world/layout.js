// ---------------------------------------------------------------------------
// SIEGE GATEHOUSE layout (data only).
//
// World frame: +Y up, metres. The knight spawns at the camp end of the causeway and walks toward +Z,
// where the gatehouse stands. With the default camera (behind the knight, looking +Z) screen-LEFT is +X.
//
//   z < 2        siege camp plateau (carts, palisades, fires)
//   z 2 .. 40    cobbled causeway, 8 m wide. Right of it (-X) the dry moat; left of it (+X) a rock shelf
//                with the trebuchet, reached through the gaps in the left parapet
//   z 41 .. 47   gatehouse (gate arch between two towers), curtain walls running off along X
//   z 46.3 .. 86.3  the burned great hall behind the gate (roofless; the boss arena, see HALL below)
//
// Assets: public/assets/<id>.glb, +Y up, origin at the centre of the base, front facing +Z, real metres.
// MANIFEST sizes are the measured GLB sizes [width X, depth Z, height Y]; `sink` buries the base (m, times scale).
// A placement is { id, pos:[x,y,z], rotY, scale } with optional
//   scale: [sx, sy, sz]      non-uniform (the towers are widened here, not re-exported)
//   rot: [x, y, z]           Euler YXZ replacing rotY
//   pivot: [x, y, z]         local point that sits on pos (door hinges, the trebuchet arm's axle hole)
//   collide: false / collider: [...]   skip or override the manifest collider
// MANIFEST `tint` multiplies the GLB's base colour in the scene (pale rubble / rock pulled down to the walls' value).
// Castle pieces use rotY = PI so their front faces the knight.
// ---------------------------------------------------------------------------

export const MANIFEST = {
  // octagonal, 6.8 m across as generated: placed with scale [1.3, 1.1, 1.3] at the gate
  tower: { size: [6.77, 6.77, 20], kind: 'stone', sink: 0.25, collider: [{ cyl: 3.5 }] },
  // the masonry either side of the gateway; the measured opening is 4.42 m wide, vault apex about 5.6 m
  gate_arch: { size: [10, 6, 14], kind: 'stone', sink: 0.08, collider: [{ box: [3.62, 0, 2.8, 6] }, { box: [-3.62, 0, 2.8, 6] }], lintel: 5.4 },
  portcullis: { size: [4.72, 0.32, 5], kind: 'iron', collider: [] },
  gate_door_broken: { size: [2.69, 0.46, 5], kind: 'wood', collider: [{ box: [0, 0, 2.69, 0.3] }] },
  curtain_wall: { size: [12, 3, 10], kind: 'stone', sink: 0.2 },
  wall_ruined: { size: [10, 3.8, 7.92], kind: 'stone', sink: 0.2 },
  bridge_parapet: { size: [6, 0.8, 1.2], kind: 'stone', sink: 0.06 },
  // two sills along Z at x = +-1 and a cross sill along X under the buttress legs; the A-frames above are air
  trebuchet_frame: { size: [5.96, 7.17, 8], kind: 'wood', sink: 0.06, collider: [{ box: [-1, 0, 0.9, 7.2], h: 1.2 }, { box: [1, 0, 0.9, 7.2], h: 1.2 }, { box: [0, 0, 6, 0.55], h: 1.2 }] },
  trebuchet_arm: { size: [12, 1.34, 3.03], kind: 'wood', collider: [] },
  battering_ram: { size: [5, 0.98, 0.93], kind: 'wood', sink: 0.05 },
  cart: { size: [3.2, 1.86, 1.31], kind: 'wood', sink: 0.03 },
  cart_broken: { size: [2.69, 1.1, 1.8], kind: 'wood', sink: 0.05 },
  barrel: { size: [0.79, 0.79, 1], kind: 'wood', sink: 0.02, collider: [{ cyl: 0.4 }] },
  crate: { size: [0.83, 0.81, 0.8], kind: 'wood', sink: 0.02 },
  palisade: { size: [3.53, 0.46, 2.6], kind: 'wood', sink: 0.14, collider: [{ box: [0, 0, 3.5, 0.5] }] },
  // panel at the front, prop legs trailing behind
  mantlet: { size: [1.95, 1.69, 2.4], kind: 'wood', sink: 0.04, collider: [{ box: [0, 0.2, 1.95, 0.9] }] },
  rubble_pile: { size: [2.93, 3, 0.99], kind: 'stone', sink: 0.14, tint: 0.68, collider: [{ cyl: 1.15 }] },
  rock_outcrop: { size: [5.73, 5.99, 3.66], kind: 'rock', sink: 0.35, tint: 0.78, collider: [{ cyl: 2.5 }] },
  campfire: { size: [1.2, 1.16, 0.39], kind: 'char', sink: 0.03, collider: [{ cyl: 0.5 }] },
  debris_planks: { size: [2.5, 1.54, 0.62], kind: 'wood', sink: 0.05, collider: [] }, // walked over
  // ---- burned great hall kit (Tripo H3.5, see assets_src/hall_*/info.json)
  hall_pier: { size: [2.73, 2.7, 12], kind: 'stone', sink: 0.06, tint: 1.25, collider: [{ cyl: 1.1 }] }, // shaft 1.45 m, plinth 2.7 m
  hall_brazier: { size: [1.23, 1.25, 1.7], kind: 'iron', sink: 0.02, tint: 1.3, collider: [{ cyl: 0.5 }] },
  hall_throne: { size: [2.23, 2.23, 3.4], kind: 'stone', sink: 0.03, tint: 1.25, collider: [{ box: [0, 0, 2.2, 2.2] }] },
  hall_truss: { size: [9, 2.7, 3.42], kind: 'char', sink: 0.08, tint: 1.15, collider: [{ box: [0, 0, 8.2, 1.7], h: 2.4 }] },
  // one bay of the hall wall: 11.455 m wide as generated (placed with x scale 1.051 = 12.04 m pitch), 2.02 m thick, 16 m to the broken top
  hall_wall_bay: { size: [11.455, 2.02, 16], kind: 'stone', sink: 0.12, tint: 1.2, collider: [{ box: [0, 0, 11.455, 2.02] }] },
};

const PI = Math.PI;
/** Placement helper. The manifest `sink` is applied here (times the Y scale) so bases never float. */
const P = (id, x, y, z, rotY = 0, scale = 1, extra = {}) => {
  const sy = Array.isArray(scale) ? scale[1] : scale;
  return { id, pos: [x, y - (extra.rot || extra.pivot ? 0 : (MANIFEST[id].sink ?? 0) * sy), z], rotY, scale, ...extra };
};
// deterministic variation for the repeats
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const jit = (a) => (rnd() - 0.5) * 2 * a;

// ---- key dimensions (shared with ground.js / collision)
export const BRIDGE = { z0: 2, z1: 40, halfWidth: 4, deckDrop: 15 };
export const GATE = { z: 44, halfOpening: 2.21, towerX: 8.6, towerZ: 43, towerScale: [1.3, 1.1, 1.3], wallZ: 44.6 };
export const SHELF = { x0: 3.4, x1: 16.4, z0: 1.6, z1: 42.3 }; // overlaps the camp plateau (no seam) and runs up to the tower foot / breach rubble
// camera sits a little to the knight's right and looks slightly up: the concept's framing (gate right of centre)
export const SPAWN = { pos: [0, 0, 5], yaw: 0, cameraYaw: PI * 1.045, cameraPitch: -0.03 };

const placements = [];
// cart_broken was generated lying on its side (underside toward +Z); CB sets it back on its wheels, slumped
// `lean` rad onto the broken one. yaw 0 = long axis along X.
const CB = (x, z, yaw, scale = 1, lean = 0.2) => ({ id: 'cart_broken', pos: [x, -0.04, z], rot: [PI / 2 - lean, yaw, 0], pivot: [0, 0.9, 0.47], scale, collider: [{ box: [0, 0.47, 2.69, 1.7], h: 1.2 }] });

// ---- gatehouse
placements.push(
  P('gate_arch', 0, 0, GATE.z, PI),
  P('tower', GATE.towerX, 0, GATE.towerZ, PI, GATE.towerScale),
  P('tower', -GATE.towerX, 0, GATE.towerZ, PI * 0.5, GATE.towerScale),
  // half-raised portcullis hanging in the outer arch (bottom spikes 2.6 m up, the top is inside the masonry)
  P('portcullis', 0, 2.6, GATE.z - 2.05, PI, 1, { collide: false }),
  // smashed gate leaves on their hinges (pivot = hinge edge): the left one thrown back against the jamb,
  // the right one hanging ajar; a fragment lies in the ward
  P('gate_door_broken', 2.12, -0.05, GATE.z - 0.9, PI + 1.36, 1, { pivot: [-1.35, 0, 0] }),
  P('gate_door_broken', -2.12, -0.05, GATE.z - 0.7, 0, 1, { rot: [0.05, -1.02, 0.06], pivot: [-1.35, 0, 0] }),
  P('gate_door_broken', -0.9, 0.16, GATE.z + 5.6, 0, 0.8, { rot: [-PI / 2 + 0.05, 0.5, 0], collide: false }),
);

// ---- curtain walls (12 m modules, front face 1.5 m ahead of wallZ). Left (+X): the breach next to the tower, then wall.
// Towers stand on the joints and at the ends, so no module shows a free end.
placements.push(P('wall_ruined', 19.1, 0, GATE.wallZ + 0.3, PI, 1.25));
for (let i = 0; i < 4; i++) placements.push(P('curtain_wall', 31.3 + i * 12, 0, GATE.wallZ, PI));
for (let i = 0; i < 5; i++) placements.push(P('curtain_wall', -19.0 - i * 12, 0, GATE.wallZ, PI));
placements.push(
  P('tower', 37.3, 0, GATE.wallZ - 0.6, PI * 0.25, [1.2, 1.0, 1.2]),
  P('tower', 61.3, 0, GATE.wallZ - 0.4, PI * 0.75, [1.25, 1.06, 1.25], { collide: false }),
  P('tower', 74.2, 0, GATE.wallZ + 0.4, PI, [1.35, 1.12, 1.35], { collide: false }),
  P('tower', -37.0, 0, GATE.wallZ - 0.6, PI * 1.25, [1.25, 1.04, 1.25], { collide: false }),
  P('tower', -61.0, 0, GATE.wallZ - 0.4, PI * 0.5, [1.2, 1.0, 1.2], { collide: false }),
  P('tower', -74.0, 0, GATE.wallZ + 0.4, PI * 1.75, [1.35, 1.14, 1.35], { collide: false }),
);

// ---- causeway parapets: 6 m modules along both sides. Left gaps: at the camp end (L0) and mid bridge (L3),
// both open onto the trebuchet shelf; right gap (R5) is a knocked-out stretch over the moat, closed by rubble.
const gaps = new Set(['L0', 'L3', 'R5']);
for (let i = 0; i < 7; i++) {
  const z = BRIDGE.z0 - 1 + 3 + i * 6;
  if (!gaps.has(`L${i}`)) placements.push(P('bridge_parapet', BRIDGE.halfWidth + 0.4, 0, z, PI / 2, 1));
  if (!gaps.has(`R${i}`)) placements.push(P('bridge_parapet', -BRIDGE.halfWidth - 0.4, 0, z, -PI / 2, 1));
}
placements.push(
  P('rubble_pile', BRIDGE.halfWidth + 0.7, 0, 19.3, 0.7, 0.75, { collide: false }),
  P('rubble_pile', BRIDGE.halfWidth + 0.9, 0, 25.4, 2.9, 0.6, { collide: false }),
  P('rubble_pile', -BRIDGE.halfWidth - 0.5, 0, 33.2, 2.1, 0.95),
  P('rubble_pile', -BRIDGE.halfWidth - 0.3, 0, 35.3, 4.0, 0.8),
  // short return wall where the causeway meets the camp (right side; the left side is open ground)
  P('bridge_parapet', -BRIDGE.halfWidth - 3.2, 0, BRIDGE.z0 - 1.3, -0.1, 1),
);

// ---- trebuchet on the left shelf. The arm hangs on the axle (7.41 m up) by its own axle hole, long end raised
// away from the castle, counterweight down toward it.
export const TREB = { x: 11.2, z: 22.6, yaw: -0.62 };
placements.push(
  P('trebuchet_frame', TREB.x, 0, TREB.z, TREB.yaw),
  P('trebuchet_arm', TREB.x, 7.41 - 0.06, TREB.z, 0, 1, { rot: [0, TREB.yaw + PI / 2, 0.5], pivot: [-1.99, 2.55, 0], collide: false }),
);

// ---- props on the causeway, composed on the concept as seen from the spawn camera
placements.push(
  // near left: cart, barrels, crate where the first parapet is missing
  P('cart', 3.5, 0, 5.6, PI - 0.55),
  P('barrel', 2.0, 0, 3.5, 0.2),
  P('barrel', 2.7, 0.39, 4.25, 0, 1, { rot: [PI / 2, 0.9, 0] }),
  P('crate', 1.75, 0, 2.35, 0.35, 1.05),
  // left, by the parapet: tipped cart with a fire burning behind it
  CB(2.55, 10.8, 0.5, 1, 0.34),
  P('campfire', 2.9, 0, 13.3, 0.3),
  P('debris_planks', 1.2, 0, 8.3, 1.1, 0.9),
  // near right: mantlet stuck with arrows, crate, the ram lying along the road with its head toward the camp
  P('mantlet', -3.25, 0, 6.9, 0, 0.92, { rot: [-0.2, PI - 0.55, 0.03], pivot: [0, 0.03, 0.8] }),
  P('crate', -3.0, 0, 8.6, -0.3),
  P('battering_ram', -1.85, 0, 10.4, -PI / 2 + 0.2),
  P('debris_planks', -0.9, 0, 14.6, 2.6, 0.9),
  // mid bridge: abandoned cart, barrels, stacked crates
  P('cart', -2.5, 0, 18.4, PI * 0.38),
  P('barrel', -3.2, 0, 15.6, 1.0),
  P('barrel', -3.15, 0, 21.2, 2.0, 0.92),
  P('barrel', -2.4, 0.36, 21.9, 0, 0.92, { rot: [PI / 2, 2.2, 0] }),
  P('crate', 3.0, 0, 16.8, 0.8, 1.1),
  P('crate', 3.05, 0.86, 16.9, 1.3, 0.8, { collide: false }),
  P('crate', 2.95, 0, 17.9, 0.15, 0.9),
  P('debris_planks', 1.5, 0, 27.0, 0.4),
  P('mantlet', 2.9, 0, 29.6, -PI * 0.78, 1),
  P('campfire', -2.9, 0, 29.4, 1.2, 0.9),
  P('barrel', 3.3, 0, 32.6, 0.5),
  P('barrel', 2.6, 0, 33.2, 1.7, 0.95),
  // in front of the gate: wreckage of the assault
  P('rubble_pile', 2.9, 0, 38.2, 0.3, 0.7),
  P('debris_planks', -1.2, 0, 36.6, 1.9, 1.1),
  P('debris_planks', 1.0, 0, 40.4, 0.2),
  CB(-2.6, 38.4, PI * 0.7, 0.95, -0.25),
);

// ---- the trebuchet shelf (left bank): crew's kit, a stake line and rocks along its outer edge
placements.push(
  P('palisade', 6.4, 0, 8.4, 0, 1.05, { rot: [0.1, PI / 2 + 0.3, 0.05] }),
  P('palisade', 7.3, 0, 11.6, 0, 0.95, { rot: [-0.08, PI / 2 + 0.05, -0.04] }),
  P('cart', 12.6, 0, 11.2, PI * 0.15),
  P('barrel', 7.6, 0, 18.2, 0.3),
  P('barrel', 8.3, 0, 18.7, 1.4, 1.05),
  P('crate', 7.3, 0, 19.3, 0.6, 1.1),
  P('rubble_pile', 13.8, 0, 17.0, 1.0, 0.8),
  P('campfire', 8.2, 0, 30.2, 0.7, 1.1),
  P('mantlet', 6.6, 0, 33.4, 0.25),
  P('mantlet', 10.4, 0, 34.4, -0.2, 1.05),
  P('debris_planks', 11.2, 0, 29.4, 2.0, 1.2),
  P('crate', 9.6, 0, 31.4, 1.1),
  P('battering_ram', 13.2, 0, 31.6, 0.5, 0.9),
  // the breach: rubble and timber spilling from the ruined wall down to the shelf
  P('rubble_pile', 17.2, 0.2, 41.2, 0.4, 1.5, { collide: false }),
  P('rubble_pile', 21.0, 0.5, 42.0, 2.3, 1.7, { collide: false }),
  P('rubble_pile', 13.6, 0, 38.9, 3.6, 1.1),
  P('debris_planks', 18.6, 1.2, 41.6, 0, 1.6, { rot: [0.35, 1.2, 0.1], collide: false }),
  P('debris_planks', 15.2, 0.5, 40.2, 0, 1.3, { rot: [-0.2, 2.9, 0.25], collide: false }),
  P('rock_outcrop', 15.9, -1.1, 40.4, 2.8, 0.8, { collider: [{ cyl: 2.0 }] }),
  P('rock_outcrop', -14.2, -1.5, 40.2, 0.2, 1.1, { collide: false }),
  P('rock_outcrop', -6.4, -2.6, 38.6, 4.1, 0.75, { collide: false }),
  P('rock_outcrop', 6.2, -2.4, 39.2, 1.3, 0.6, { collide: false }),
);
for (let i = 0; i < 9; i++) {
  const z = 4.5 + i * 3.6;
  if (i % 4 === 2) placements.push(P('rock_outcrop', 18.9 + jit(0.4), -0.9 + jit(0.3), z, rnd() * 6.3, 0.9 + rnd() * 0.4, { collider: [{ cyl: 2.9 }] }));
  else placements.push(P('palisade', 17.0 + jit(0.35), 0, z, 0, 0.95 + rnd() * 0.2, { rot: [jit(0.12), PI / 2 + jit(0.14), jit(0.07)] }));
}
placements.push(P('rock_outcrop', 22.5, -1.4, 20, 1.0, 1.5, { collide: false }), P('rock_outcrop', 23.5, -1.8, 31, 4.4, 1.7, { collide: false }), P('rock_outcrop', 20.2, -0.6, 37.6, 2.0, 1.0, { collider: [{ cyl: 2.9 }] }));
// the stake line carries on to the breach, and closes the camp's corner beside the shelf
placements.push(
  P('palisade', 17.1, 0, 36.9, 0, 1.05, { rot: [0.06, PI / 2 - 0.1, 0.05] }),
  P('palisade', 17.3, 0, 1.3, 0, 1.0, { rot: [-0.06, PI / 2 + 0.2, 0.04] }),
  P('palisade', 19.6, 0, 3.1, 0, 1.05, { rot: [0.1, 0.12, -0.03] }),
  P('palisade', 22.2, 0, 3.0, 0, 0.95, { rot: [0.12, -0.2, 0.05] }),
);

// ---- siege camp behind the knight
placements.push(
  P('palisade', -7.4, 0, 0.3, 0, 1, { rot: [0.1, -0.2, 0.03] }),
  P('palisade', -10.9, 0, 0.8, 0, 0.95, { rot: [0.16, 0.1, -0.05] }),
  P('palisade', -14.4, 0, 0.6, 0, 1.1, { rot: [0.08, -0.08, 0.04] }),
  P('palisade', -18.0, 0, 0.9, 0, 1.0, { rot: [0.13, 0.12, 0] }),
  P('palisade', -21.4, 0, 0.5, 0, 1.05, { rot: [0.1, -0.1, -0.04] }),
  P('cart', 7.5, 0, -4.2, PI * 0.8),
  P('barrel', 5.0, 0, -2.2, 0.4),
  P('barrel', 5.8, 0, -2.6, 1.9, 1.05),
  P('crate', 4.6, 0, -5.8, 0.2, 1.15),
  P('crate', 5.6, 0, -6.2, 1.0),
  P('mantlet', -5.5, 0, -2.5, PI * 0.9, 1.1),
  P('mantlet', -8.2, 0, -3.3, PI * 1.08, 1.0),
  P('campfire', -6.5, 0, -8.5, 0.8, 1.1),
  P('battering_ram', -11, 0, -6.5, 0.3, 1.1),
  CB(-13.5, -12.5, 2.4, 1.05, 0.28),
  P('debris_planks', 2.2, 0, -7.5, 0.9, 1.1),
  P('debris_planks', -3.4, 0, -13, 2.2),
  P('barrel', -9.2, 0, -10.6, 0.3),
  P('barrel', -9.9, 0, -9.9, 2.3, 0.95),
  P('crate', -8.2, 0, -11.2, 0.6),
  P('campfire', 9.5, 0, -14.5, 2.0),
  P('cart', 12.5, 0, -17.5, PI * 0.2, 1),
  P('crate', 11.0, 0, -15.6, 0.4, 1.1),
  P('barrel', 14.4, 0, -15.2, 0.9),
  P('mantlet', 15.5, 0, -6.5, PI * 1.1),
  P('rubble_pile', 4.5, 0, -19, 1.2, 1.1),
  P('palisade', 16.5, 0, -1.5, 0, 1, { rot: [0.12, 0.3, 0.04] }),
);
// camp perimeter: leaning stake rows with rock outcrops closing the plateau off (the world bounds sit just inside)
for (let i = 0; i < 14; i++) {
  const x = -22.4 + i * 3.42;
  placements.push(P('palisade', x, 0, -27.6 + jit(0.4), 0, 0.95 + rnd() * 0.2, { rot: [jit(0.1) - 0.08, PI + jit(0.12), jit(0.06)] }));
}
for (let i = 0; i < 8; i++) {
  const z = -25.6 + i * 3.42;
  placements.push(P('palisade', -22.8 + jit(0.3), 0, z, 0, 0.95 + rnd() * 0.2, { rot: [jit(0.1) - 0.08, -PI / 2 + jit(0.12), jit(0.06)] }));
  placements.push(P('palisade', 22.8 + jit(0.3), 0, z, 0, 0.95 + rnd() * 0.2, { rot: [jit(0.1) - 0.08, PI / 2 + jit(0.12), jit(0.06)] }));
}
placements.push(
  P('rock_outcrop', 26.6, -0.6, -28.2, 0.9, 1.5, { collider: [{ cyl: 2.9 }] }),
  P('rock_outcrop', -27.6, -0.4, -22, 2.4, 1.6, { collider: [{ cyl: 2.9 }] }),
  P('rock_outcrop', -25.5, -1.2, 2.5, 4.0, 1.3, { collider: [{ cyl: 2.9 }] }),
  P('rock_outcrop', -30, -0.3, -8, 1.1, 1.9, { collide: false }),
  P('rock_outcrop', 31, -0.3, -12, 5.2, 2.0, { collide: false }),
  P('rock_outcrop', 26.2, -0.8, 0.2, 3.0, 1.3, { collider: [{ cyl: 2.9 }] }),
  P('rock_outcrop', 2, -0.6, -32.5, 0.3, 1.7, { collide: false }),
);
// rocks down in the moat and under the castle walls
placements.push(
  P('rock_outcrop', -12, -15.2, 16, 0.5, 1.8, { collide: false }),
  P('rock_outcrop', -16, -15.4, 28, 3.5, 2.0, { collide: false }),
  P('rock_outcrop', -30, -15.0, 12, 5.0, 2.2, { collide: false }),
  P('rock_outcrop', 30, -15.0, 22, 1.9, 2.0, { collide: false }),
  P('rock_outcrop', -24, -2.4, 40.4, 1.2, 1.4, { collide: false }),
  P('rock_outcrop', -41, -2.0, 40.6, 5.5, 1.6, { collide: false }),
  P('rock_outcrop', 31, -2.2, 40.6, 0.8, 1.5, { collide: false }),
  P('rock_outcrop', 46, -2.0, 40.8, 3.9, 1.7, { collide: false }),
);

// the ravine's banks and floor: outcrops stepping down both sides so it reads as broken rock, not a trench
for (let i = 0; i < 9; i++) {
  const x = -13 - i * 8.5 + jit(2.5);
  placements.push(P('rock_outcrop', x, -7 - rnd() * 4, 35 + jit(1.5), rnd() * 6.3, 1.7 + rnd() * 0.9, { collide: false, noShadow: true }));
  placements.push(P('rock_outcrop', x - 3, -9.5 - rnd() * 4, 6.5 + jit(1.5), rnd() * 6.3, 1.6 + rnd() * 0.9, { collide: false, noShadow: true }));
  if (i % 2 === 0) placements.push(P('rock_outcrop', x - 2, -14.5 - rnd() * 2, 12 + rnd() * 16, rnd() * 6.3, 1.8 + rnd() * 1.2, { collide: false, noShadow: true }));
}
for (let i = 0; i < 5; i++) {
  const x = 27 + i * 10 + jit(3);
  placements.push(P('rock_outcrop', x, -7 - rnd() * 4, 35 + jit(1.5), rnd() * 6.3, 1.7 + rnd() * 0.9, { collide: false, noShadow: true }));
  placements.push(P('rock_outcrop', x, -9.5 - rnd() * 4, 7 + jit(1.5), rnd() * 6.3, 1.6 + rnd() * 0.9, { collide: false, noShadow: true }));
}

// ---- THE BURNED GREAT HALL (boss arena) behind the gate: a roofless hall, walls on four sides, six stone piers
// on a ring, a dais under the sealed inner gate at the far end, wreckage pushed to the edges.
//   clear flat floor   x -20.1 .. 20.1, z 46.4 .. 86.5   (40.2 x 40.1 m between the wall faces)
//   knight can stand   x -19.7 .. 19.7, z 46.3 .. 86.1   (inset by his radius; WALKABLE below)
//   centre C           (0, 66.3); nothing but the piers inside r = 15 m of it
// WARD keeps its old name for ground.js / older callers; HALL is the full description the gameplay code reads.
export const WARD = { x: 20.0, z0: 46.3, z1: 86.3, backZ: 88.0, innerGateZ: 89.9, sideX: 21.6 };
const HC = [0, 66.3];
// piers: ring r = 16.5 m around C, every 60 deg, measured FROM THE HALL'S LONG AXIS (+Z) so the centre line from the
// gate to the dais stays open (the design doc's "starting at 30 deg"; measured from +X two piers would stand in the
// doorway and on the boss). Shaft 1.45 m, plinth 2.7 m, collider radius 1.1 m.
const PIER_R = 16.5; // (the doc's 16 m, plus 0.5 because these plinths are 2.7 m wide: the r = 15 m ring stays clear for the knight)
const PIERS = [30, 90, 150, 210, 270, 330].map((deg, i) => {
  const a = (deg * PI) / 180;
  return { index: i, x: +(HC[0] + PIER_R * Math.sin(a)).toFixed(2), z: +(HC[1] + PIER_R * Math.cos(a)).toFixed(2), radius: 1.1, height: 12, breakable: i === 1 || i === 2 || i === 4 };
});
export const HALL = {
  centre: [0, 0, HC[1]],
  // the fighting floor (wall face to wall face) and where the knight's centre can go
  floor: { x0: -20.1, x1: 20.1, z0: 46.4, z1: 86.5 },
  bounds: { x0: -19.7, x1: 19.7, z0: 46.3, z1: 86.1 },
  clearRadius: 15, // m around the centre with no props (the piers stand at 16.5)
  wallTop: 16, // m: the hall bays' broken top (the gatehouse side is two stacked curtain courses, 17.4 m)
  trussHeight: 14.2, // underside of the charred tie beams; nothing hangs below 12 m
  piers: PIERS, // { index, x, z, radius, height, breakable }: world.breakPier(index) swaps one for rubble
  door: { x: 0, halfWidth: GATE.halfOpening, z0: 41, z1: 47 }, // the gate passage (4.42 m wide)
  triggerZ: 50.0, // crossing this line (z increasing) starts the encounter
  seal: { pos: [0, 0, 46.6], halfWidth: GATE.halfOpening, height: 5.7 }, // ash curtain across the passage: world.setSealed(bool)
  checkpoint: { pos: [-1.45, 0, 42.3], spawn: [0.35, 0, 42.3], yaw: 0, radius: 2.2 }, // brazier in the gate passage; spawn = where to put the knight
  bossRest: [0, 0, 80.5], // where the boss waits: on the inlaid circle in front of the dais, 30.5 m from the trigger
  dais: { x0: -7.6, x1: 7.6, z0: 82.6, z1: 86.5, height: 0.5, stepDepth: 0.7 }, // raised platform (solid for the knight)
  innerGate: { x: 0, z: 89.9, scale: 1.25 }, // sealed portcullis behind the dais (the way on after the fight)
  braziers: [], // filled below: { pos, lit }
};
export const CHECKPOINT = HALL.checkpoint;

// which wall kit the hall uses: 'bay' = the Tripo great-hall bay (12 x 16 m, lancet windows) in front of a plain
// curtain course; 'stack' = two stacked curtain_wall courses (fallback while hall_wall_bay.glb is missing / rejected)
export const HALL_WALL = 'bay';
{
  const SX = WARD.sideX;
  const up = 7.4; // the upper course sits on the lower wall-walk (merlons buried in it)
  const wall = (x, z, rotY, kit = HALL_WALL) => {
    if (kit === 'bay') {
      // the bay's own slab is 2 m thick: put its face where the curtain face was (1.5 m in front of the centre line)
      const nx = Math.sin(rotY), nz = Math.cos(rotY);
      placements.push(P('hall_wall_bay', x + nx * 0.5, 0, z + nz * 0.5, rotY, [12.04 / 11.455, 1, 1], { hall: true }));
    } else {
      placements.push(P('curtain_wall', x, 0, z, rotY, 1, { hall: true }), P('curtain_wall', x, up + 0.2, z, rotY, 1, { hall: true, noKnight: true }));
    }
  };
  // side walls: four 12 m spans a side, faces at x = +-20.1; the last span runs on past the back wall
  for (let i = 0; i < 4; i++) {
    wall(-SX, 52.2 + i * 12, PI / 2);
    wall(SX, 52.2 + i * 12, -PI / 2);
  }
  // back wall either side of the inner gate (face at z = 86.5), the outer spans end inside / beyond the corner towers
  const gs = HALL.innerGate.scale;
  for (const s of [-1, 1]) {
    wall(s * (5 * gs + 6), WARD.backZ, PI);
    wall(s * (5 * gs + 18), WARD.backZ, PI);
    // inner skin of the gatehouse wall, facing into the hall, between the gate towers and the side walls
    wall(s * 15.6, 44.9, 0, 'stack'); // (curtain courses: their backs are what shows above the gatehouse from outside)
  }
  placements.push(
    P('gate_arch', 0, 0, WARD.innerGateZ, PI, gs, { collider: [{ box: [0, 0.4, 10, 5.2] }], hall: true }),
    P('portcullis', 0, 0.05, WARD.innerGateZ - 2.05 * gs, PI, gs, { collide: false, hall: true }),
    P('tower', -SX, 0, 88.6, PI * 0.75, [1.3, 1.22, 1.3], { hall: true }),
    P('tower', SX, 0, 88.6, PI * 1.25, [1.3, 1.28, 1.3], { hall: true }),
  );
  // the piers
  for (const p of PIERS) placements.push(P('hall_pier', p.x, 0, p.z, p.index * 1.05, 1, { hall: true, pier: p.index, tintRGB: [1, 1, 1] }));
  // what a broken pier leaves behind: hidden until world.breakPier(i)
  for (const p of PIERS) if (p.breakable) placements.push(P('rubble_pile', p.x, 0, p.z, p.index * 2.1, 1.25, { hall: true, pierRubble: p.index, hidden: true, collide: false }));

  // great braziers: flanking the dais, by the middle piers, either side of the door. { lit } ones burn.
  const BZ = [[-6.4, 81.2, 1], [6.4, 81.2, 1], [-18.75, 66.3, 1], [18.75, 66.3, 1], [-17.6, 49.4, 1], [17.6, 49.4, 0]];
  BZ.forEach(([x, z, lit], i) => {
    placements.push(P('hall_brazier', x, 0, z, i * 1.3, 1, { hall: true }));
    HALL.braziers.push({ pos: [x, 1.42, z], lit: !!lit });
  });
  // the checkpoint brazier in the gate passage (smaller), against the right-hand jamb
  placements.push(P('hall_brazier', CHECKPOINT.pos[0], 0, CHECKPOINT.pos[2], 0.6, 0.72, { hall: true, checkpoint: true, collider: [{ cyl: 0.42 }] }));

  // the dais furniture: two high seats either side of the inner gate, one of them thrown down
  placements.push(
    P('hall_throne', -5.2, HALL.dais.height, 85.0, PI, 1, { hall: true, collide: false }),
    P('hall_throne', 5.4, HALL.dais.height + 0.55, 84.7, 0, 1, { rot: [-1.32, PI + 0.5, 0.12], hall: true, collide: false }),
  );
  // collapsed roof: charred trusses lying along the walls, out of the fight ring
  placements.push(
    P('hall_truss', -17.0, 0, 58.4, PI / 2 + 0.12, 1, { hall: true }),
    P('hall_truss', 16.6, 0, 76.4, -PI / 2 - 0.2, 1.05, { hall: true }),
    P('hall_truss', -13.2, 0, 84.2, 0.16, 0.9, { hall: true }),
    P('hall_truss', 13.4, 0, 49.0, PI - 0.1, 0.85, { hall: true }),
  );
  const CHAR = [0.34, 0.31, 0.29];
  const SOOT = [0.62, 0.6, 0.58];
  // fallen masonry and burned timber against the walls and in the corners (everything is at least 15.5 m from C)
  placements.push(
    P('rubble_pile', -17.6, 0, 53.4, 0.4, 1.5, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', -18.2, 0.2, 62.6, 2.2, 1.3, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', -18.0, 0, 72.6, 5.0, 1.7, { hall: true }),
    P('rubble_pile', -17.2, 0.1, 79.6, 3.1, 1.3, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', 18.0, 0, 55.6, 1.3, 1.6, { hall: true }),
    P('rubble_pile', 18.3, 0.2, 61.2, 4.1, 1.2, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', 17.9, 0, 71.0, 0.9, 1.4, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', 17.4, 0.1, 82.8, 2.7, 1.7, { hall: true }),
    P('rubble_pile', 10.6, 0, 84.9, 1.9, 1.2, { hall: true, tintRGB: SOOT }),
    P('rubble_pile', -10.2, 0, 85.2, 4.4, 1.1, { hall: true }),
    P('rubble_pile', 9.0, 0, 47.6, 3.3, 1.0, { hall: true }),
    P('rubble_pile', -8.4, 0, 47.4, 0.2, 1.1, { hall: true, tintRGB: SOOT }),
    P('debris_planks', -16.2, 0, 55.4, 0.3, 1.5, { hall: true, tintRGB: CHAR }),
    P('debris_planks', -17.4, 0.5, 66.0, 0, 1.6, { rot: [0.3, 1.5, 0.2], hall: true, tintRGB: CHAR, collide: false }),
    P('debris_planks', -16.6, 0, 76.2, 2.0, 1.4, { hall: true, tintRGB: CHAR }),
    P('debris_planks', 16.8, 0, 58.6, 1.0, 1.5, { hall: true, tintRGB: CHAR }),
    P('debris_planks', 17.2, 0.4, 68.4, 0, 1.5, { rot: [-0.25, 2.6, 0.2], hall: true, tintRGB: CHAR, collide: false }),
    P('debris_planks', 16.2, 0, 80.2, 2.7, 1.3, { hall: true, tintRGB: CHAR }),
    P('debris_planks', 4.6, 0, 47.2, 0.7, 1.2, { hall: true, tintRGB: CHAR }),
    P('debris_planks', -12.6, 0, 48.0, 2.4, 1.3, { hall: true, tintRGB: CHAR }),
    P('gate_door_broken', -3.4, 0.16, 48.6, 0, 0.8, { rot: [-PI / 2 + 0.05, 0.5, 0], collide: false, hall: true }),
    // what is left of the garrison's last barricade, against the back wall beside the dais (z > 84.5)
    CB(-12.6, 85.0, 0.25, 1.05, 0.3),
    P('barrel', -15.0, 0, 85.3, 0.4, 1.05, { hall: true, tintRGB: SOOT }),
    P('barrel', -9.2, 0.39, 85.5, 0, 1, { rot: [PI / 2, 0.6, 0], hall: true, tintRGB: CHAR }),
    P('crate', 12.4, 0, 85.3, 0.3, 1.2, { hall: true, tintRGB: SOOT }),
    P('crate', 12.5, 0.96, 85.35, 0.9, 0.85, { collide: false, hall: true, tintRGB: CHAR }),
    P('palisade', 15.2, 0, 85.2, 0, 0.9, { rot: [0.3, 0.25, 0.06], hall: true, tintRGB: SOOT }),
    P('mantlet', 9.0, 0, 85.4, PI * 0.95, 1, { hall: true, tintRGB: SOOT }),
    P('battering_ram', 12.2, 0, 47.6, 0.12, 0.95, { hall: true }),
    P('cart', -15.6, 0, 48.4, 0.3, 1, { hall: true, tintRGB: SOOT }),
  );
}
// static colliders that are not asset placements: { box: [cx, cz, w, d], h, y } in world metres
// the dais with its front step is one solid block for the knight (he does not climb it)
export const EXTRA_COLLIDERS = [{ box: [0, (HALL.dais.z0 - HALL.dais.stepDepth + HALL.dais.z1 + 0.4) / 2, HALL.dais.x1 - HALL.dais.x0 + 2 * HALL.dais.stepDepth, HALL.dais.z1 + 0.4 - HALL.dais.z0 + HALL.dais.stepDepth], h: HALL.dais.height + 0.05, y: 0, tag: 'dais' }];

// ---- litter of the assault: small heaps of fallen stone, splintered planks (all walked over)
{
  const litter = (x, z) => {
    const r = rnd();
    if (r < 0.55) placements.push(P('rubble_pile', x, 0, z, rnd() * 6.3, 0.2 + rnd() * 0.22, { collide: false, noShadow: true }));
    else placements.push(P('debris_planks', x, 0, z, rnd() * 6.3, 0.55 + rnd() * 0.5, { noShadow: true }));
  };
  for (let i = 0; i < 26; i++) litter(jit(3.3), 3 + rnd() * 38);
  for (let i = 0; i < 12; i++) litter((rnd() < 0.5 ? -1 : 1) * (2.6 + rnd() * 0.9), 4 + rnd() * 36); // drifts against the parapets
  for (let i = 0; i < 30; i++) litter(jit(20), -25 + rnd() * 26);
  for (let i = 0; i < 12; i++) litter(4.5 + rnd() * 10.5, 4 + rnd() * 36);
  // hall: only in the strip along the walls (the fight floor stays clear)
  for (let i = 0; i < 26; i++) {
    const side = Math.floor(rnd() * 4);
    const t = rnd();
    const d = 0.8 + rnd() * 2.6;
    if (side === 0) litter(-19.6 + d, 47 + t * 38);
    else if (side === 1) litter(19.6 - d, 47 + t * 38);
    else if (side === 2) litter(-19 + t * 38, 86.0 - d);
    else litter((t < 0.5 ? -1 : 1) * (4 + rnd() * 15), 46.9 + d * 0.6);
  }
}

export const PLACEMENTS = placements;

// ---- where the knight may stand: union of axis-aligned rectangles [x0, x1, z0, z1] (already inset by his radius)
export const WALKABLE = [
  [-22.3, 22.3, -27.1, 2.4], // camp plateau (stake rows + rocks stand on its edge)
  [-BRIDGE.halfWidth + 0.45, BRIDGE.halfWidth - 0.45, 0, 42], // causeway between the parapets
  [SHELF.x0, SHELF.x1, SHELF.z0, SHELF.z1], // trebuchet shelf (the left parapet's colliders close it off except at the gaps)
  [-GATE.halfOpening + 0.42, GATE.halfOpening - 0.42, 40, 49], // through the gate arch
  [HALL.bounds.x0, HALL.bounds.x1, HALL.bounds.z0, HALL.bounds.z1], // the great hall floor (walls, piers, dais have their own colliders)
];

// ---- fires: flame + thin smoke + embers + flickering light (the campfire placements)
export const FIRES = placements.filter((p) => p.id === 'campfire').map((p) => ({ pos: [p.pos[0], 0.25, p.pos[2]], size: p.scale, flame: true, light: true }));
// the hall's braziers burn in their baskets (1.4 m up); the checkpoint brazier is its own switchable fire (hall.js)
for (const b of HALL.braziers) if (b.lit) FIRES.push({ pos: b.pos, size: 1.15, flame: true, light: true, brazier: true });
export const CHECKPOINT_FIRE = { pos: [CHECKPOINT.pos[0], 1.05, CHECKPOINT.pos[2]], size: 0.6, flame: true, light: true, brazier: true, checkpoint: true };
FIRES.push(CHECKPOINT_FIRE);
// big soft plumes close behind the gatehouse and walls: { pos, size (m at the base), height, alpha }
export const SMOKE_PLUMES = [
  { pos: [-33, 5, 70], size: 5.5, height: 46, alpha: 1.0 }, // beyond the hall's west wall: rises behind the right tower
  { pos: [34, 6, 82], size: 6, height: 44, alpha: 0.85 },
  { pos: [-30, 6, 53], size: 6, height: 42, alpha: 0.9 },
  { pos: [-58, 4, 56], size: 7, height: 46, alpha: 0.85 },
  { pos: [27, 5, 56], size: 6, height: 44, alpha: 0.9 },
  { pos: [56, 3, 60], size: 7, height: 46, alpha: 0.8 },
  { pos: [19.5, 3, 46], size: 3, height: 24, alpha: 0.8 }, // smouldering breach
  { pos: [-34, -1, -42], size: 6, height: 36, alpha: 0.8 }, // burnt camp behind the knight
];
// tall columns far off (they stand in front of the matte layers and lean with the wind)
export const SMOKE_COLUMNS = [
  { pos: [44, 14, 118], size: 9, height: 110 },
  { pos: [-66, 10, 112], size: 11, height: 120 },
  { pos: [96, 8, 104], size: 10, height: 105 },
  { pos: [-130, 6, 80], size: 12, height: 100 },
];
// low drifting ground smoke / mist: boxes [x0, x1, y, z0, z1] filled with big flat puffs that slide with the wind
export const MIST = [
  { box: [-5, 5, 0.5, 2, 42], count: 34, size: 5.5, alpha: 0.4 }, // across the causeway
  { box: [-70, -6, -9, 4, 34], count: 70, size: 15, alpha: 0.75 }, // the moat (right)
  { box: [20, 80, -9, 6, 34], count: 46, size: 15, alpha: 0.75 }, // the moat (left, beyond the shelf)
  { box: [-70, 70, 2.0, 35, 42], count: 40, size: 11, alpha: 0.4 }, // at the foot of the walls
  { box: [-22, 22, 0.6, -26, 2], count: 34, size: 6.5, alpha: 0.35 }, // camp
  { box: [3, 16, 0.6, 3, 40], count: 20, size: 5.5, alpha: 0.35 }, // shelf
  { box: [-18, 18, 0.4, 48, 85], count: 20, size: 7, alpha: 0.055 }, // the hall floor
  { box: [-17, 17, 9, 50, 84], count: 12, size: 9, alpha: 0.07 }, // haze hanging under the missing roof
];
// loose ember sources with no visible fire (scattered glow across the scene)
export const EMBER_FIELDS = [
  { pos: [-8, 0.3, 36], radius: 5 },
  { pos: [-7, -1, 22], radius: 5 },
  { pos: [18.5, 1.0, 43], radius: 4 },
  { pos: [1, 0.2, 2], radius: 4 },
  { pos: [0, 0.3, 46], radius: 3 },
  { pos: [-22, 6, 47], radius: 6 },
  { pos: [-17.0, 1.2, 58.4], radius: 3 }, // smouldering trusses in the hall
  { pos: [16.6, 1.2, 76.4], radius: 3 },
  { pos: [-13.2, 1.0, 84.2], radius: 2.5 },
  { pos: [13.4, 1.0, 49.0], radius: 2.5 },
  { pos: [0, 15, 66], radius: 14 }, // sparks still falling from the roof timbers
  { pos: [0, 0.3, 20], radius: 4 },
  { pos: [2, 0.3, 34], radius: 4 },
  { pos: [-10, 0.3, -12], radius: 6 },
];

// ---- torn banners: [x, yTop, z, facing rotY, width, length]
const TOWER_FACE = 3.05 * GATE.towerScale[0] + 0.22; // octagon flat (apothem) + a gap for the cloth
// tex: 'red' = the castle's house (oxblood, gold lion), 'blue' = the besiegers (faded blue, gold tower);
// standard: true = flown from a pole planted in the ground instead of hung on a wall; burnt: scorched darker
export const BANNERS = [
  { pos: [GATE.towerX, 16.6, GATE.towerZ - TOWER_FACE], rotY: PI, size: [1.8, 5.6], tex: 'red' },
  { pos: [-GATE.towerX, 16.6, GATE.towerZ - TOWER_FACE], rotY: PI, size: [1.8, 5.6], tex: 'red' },
  { pos: [-25, 8.2, GATE.wallZ - 1.5 - 0.2], rotY: PI, size: [1.5, 4.4], tex: 'red' },
  { pos: [-49, 8.2, GATE.wallZ - 1.5 - 0.2], rotY: PI, size: [1.5, 4.4], tex: 'red' },
  // the besiegers' standards in the camp and on the shelf
  { pos: [-4.6, 5.6, -3.2], rotY: 0.5, size: [1.1, 3.2], tex: 'blue', standard: true },
  { pos: [6.3, 5.2, 1.2], rotY: -0.4, size: [1.0, 3.0], tex: 'blue', standard: true },
  { pos: [-13.5, 5.8, -15.5], rotY: 1.2, size: [1.1, 3.3], tex: 'blue', standard: true },
  { pos: [13.9, 5.4, 26.0], rotY: -0.9, size: [1.0, 3.0], tex: 'blue', standard: true },
  // the hall: the house's banners still hang, scorched, between the piers and either side of the inner gate
  { pos: [-20.1 + 0.15, 14.4, 52.2], rotY: PI / 2, size: [1.5, 7.4], tex: 'red', burnt: 0.75 },
  { pos: [-20.1 + 0.15, 14.4, 76.2], rotY: PI / 2, size: [1.5, 6.2], tex: 'red', burnt: 0.6 },
  { pos: [20.1 - 0.15, 14.4, 52.2], rotY: -PI / 2, size: [1.5, 6.6], tex: 'red', burnt: 0.65 },
  { pos: [20.1 - 0.15, 14.4, 76.2], rotY: -PI / 2, size: [1.5, 7.4], tex: 'red', burnt: 0.8 },
  { pos: [-12.25, 14.2, 86.5 - 0.15], rotY: PI, size: [1.5, 7.6], tex: 'red', burnt: 0.85 },
  { pos: [12.25, 14.2, 86.5 - 0.15], rotY: PI, size: [1.5, 7.6], tex: 'red', burnt: 0.7 },
];

// ---- mid-distance castle massing: the same Tripo GLBs, instanced with a cheap fog-graded material and no shadows
// (far.js). Entries are { id, x, z, rotY, scale }; they stand on the terrain (y is taken from the height field).
const far = [];
/** A run of 12 m curtain modules from (x0, z0) to (x1, z1), front toward the camp, with a tower on the far joint. */
const wallRun = (x0, z0, x1, z1, s = 1, tower = [1.25, 1.1, 1.25], ruinedEvery = 0) => {
  const len = Math.hypot(x1 - x0, z1 - z0);
  let rotY = Math.atan2(-(z1 - z0), x1 - x0);
  if (Math.cos(rotY) > 0) rotY += PI;
  const n = Math.max(1, Math.round(len / (12 * s)));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const ruined = ruinedEvery && i % ruinedEvery === ruinedEvery - 1;
    far.push({ id: ruined ? 'wall_ruined' : 'curtain_wall', x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, rotY, scale: ruined ? [(len / n / 10) * 1.02, s * 1.25, s * 1.25] : [(len / n / 12) * 1.02, s, s] });
  }
  if (tower) far.push({ id: 'tower', x: x1, z: z1, rotY: rnd() * 6.3, scale: tower });
};
// the outer wall carries on past the last real towers and swings back
wallRun(76, 45.5, 106, 51); wallRun(106, 51, 142, 60, 1, [1.35, 1.2, 1.35], 3); wallRun(142, 60, 188, 74, 1, [1.4, 1.25, 1.4]);
wallRun(-76, 45.5, -102, 52, 1, [1.3, 1.15, 1.3], 2); wallRun(-102, 52, -138, 62); wallRun(-138, 62, -186, 78, 1, [1.4, 1.2, 1.4], 3);
// walls from the hall's back corners up to the inner castle (everything behind the hall stands 17 m further back
// than it did behind the old ward)
const DZ = 17;
wallRun(-23, 93, -38, 93 + DZ, 1.1, [1.75, 1.6, 1.75]); wallRun(23, 93, 32, 97 + DZ, 1.1, [1.8, 1.7, 1.8]);
// inner castle: taller walls and towers
wallRun(-38, 93 + DZ, 32, 97 + DZ, 1.5, null); wallRun(32, 97 + DZ, 64, 106 + DZ, 1.45, [1.7, 1.5, 1.7], 3); wallRun(64, 106 + DZ, 98, 126 + DZ, 1.4, [1.8, 1.55, 1.8]);
wallRun(-38, 93 + DZ, -72, 102 + DZ, 1.45, [1.75, 1.45, 1.75]); wallRun(-72, 102 + DZ, -112, 122 + DZ, 1.4, [1.8, 1.5, 1.8], 3);
// flanking walls outside the hall's side walls, so a camera high in the hall sees castle, not open ground, over them
wallRun(-34, 50, -40, 92, 1.25, [1.6, 1.5, 1.6]); wallRun(34, 50, 41, 92, 1.25, [1.6, 1.55, 1.6]);
// the keep: a great gatehouse block between drum towers, a taller donjon behind
far.push(
  { id: 'gate_arch', x: -2, z: 122 + DZ, rotY: PI, scale: [2.7, 2.6, 2.7] },
  { id: 'tower', x: -17, z: 117 + DZ, rotY: 0.4, scale: [2.1, 2.3, 2.1] },
  { id: 'tower', x: 13, z: 117 + DZ, rotY: 2.1, scale: [2.1, 2.45, 2.1] },
  { id: 'tower', x: -19, z: 134 + DZ, rotY: 1.2, scale: [2.0, 2.2, 2.0] },
  { id: 'tower', x: 15, z: 136 + DZ, rotY: 4.0, scale: [2.2, 2.6, 2.2] },
  { id: 'tower', x: 2, z: 142 + DZ, rotY: 0.9, scale: [2.6, 3.3, 2.6] },
  { id: 'gate_arch', x: 34, z: 126 + DZ, rotY: PI + 0.3, scale: [1.9, 1.7, 1.9] },
  { id: 'gate_arch', x: -40, z: 124 + DZ, rotY: PI - 0.25, scale: [1.8, 1.5, 1.8] },
  { id: 'tower', x: -52, z: 130 + DZ, rotY: 3.0, scale: [1.8, 1.9, 1.8] },
  { id: 'tower', x: 50, z: 134 + DZ, rotY: 5.0, scale: [1.9, 2.0, 1.9] },
  { id: 'tower', x: -84, z: 140 + DZ, rotY: 2.0, scale: [2.0, 1.7, 2.0] },
  { id: 'tower', x: 110, z: 150 + DZ, rotY: 1.0, scale: [2.2, 1.8, 2.2] },
);
export const FAR_CASTLE = far;
