// 2D collision for the knight (he always stands on y = 0): keep-in rectangles + push-out from circles and
// oriented boxes derived from the layout. Also builds the invisible proxy meshes the camera ray-tests against.
import * as THREE from 'three';
import { MANIFEST, PLACEMENTS, WALKABLE, EXTRA_COLLIDERS, HALL } from './layout.js';

export function buildColliders() {
  const shapes = []; // { type:'circle', x, z, r, h } | { type:'box', x, z, hx, hz, cos, sin, h, y }
  for (const p of PLACEMENTS) {
    if (p.collide === false) continue;
    const m = MANIFEST[p.id];
    // footprints scale with the X/Z scale (assumed equal), heights with the Y scale
    const s = Array.isArray(p.scale) ? p.scale[0] : p.scale ?? 1;
    const sy = Array.isArray(p.scale) ? p.scale[1] : s;
    const rotY = p.rot ? p.rot[1] : p.rotY || 0;
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    const [px, , pz] = p.pivot ?? [0, 0, 0];
    const list = p.collider ?? m.collider ?? [{ box: [0, 0, m.size[0], m.size[1]] }];
    for (const c of list) {
      const h = (c.h ?? m.size[2]) * sy;
      const [cx, cz, w, d] = c.cyl ? [c.at?.[0] ?? 0, c.at?.[1] ?? 0, 0, 0] : c.box;
      const lx = (cx - px) * s;
      const lz = (cz - pz) * s;
      // local (lx, lz) rotated about Y: x' = lx cos + lz sin, z' = -lx sin + lz cos
      const x = p.pos[0] + lx * cos + lz * sin;
      const z = p.pos[2] - lx * sin + lz * cos;
      const tag = p.pier !== undefined ? `pier:${p.pier}` : undefined; // breakable piers are looked up by tag
      if (c.cyl) shapes.push({ type: 'circle', x, z, r: c.cyl * s, h, y: p.pos[1], tag });
      else shapes.push({ type: 'box', x, z, hx: (w / 2) * s, hz: (d / 2) * s, cos, sin, h, y: p.pos[1], tag });
    }
  }
  for (const c of EXTRA_COLLIDERS) shapes.push({ type: 'box', x: c.box[0], z: c.box[1], hx: c.box[2] / 2, hz: c.box[3] / 2, cos: 1, sin: 0, h: c.h, y: c.y ?? 0, tag: c.tag });
  return shapes;
}

export function createCollision(radius = 0.38) {
  const shapes = buildColliders().filter((s) => s.y < 1.2 && s.y + s.h > 0.45); // only what stands in the knight's way
  // the ash seal across the gate passage: a wall the knight cannot cross while world.setSealed(true)
  const seal = { type: 'box', x: HALL.seal.pos[0], z: HALL.seal.pos[2], hx: HALL.seal.halfWidth + 0.6, hz: 0.25, cos: 1, sin: 0, h: HALL.seal.height, y: 0, tag: 'seal' };
  let sealed = false;

  const clampWalkable = (p) => {
    let best = null;
    let bestD = Infinity;
    for (const [x0, x1, z0, z1] of WALKABLE) {
      const cx = Math.min(Math.max(p.x, x0), x1);
      const cz = Math.min(Math.max(p.z, z0), z1);
      const d = (cx - p.x) ** 2 + (cz - p.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = [cx, cz];
      }
      if (d === 0) return false;
    }
    p.x = best[0];
    p.z = best[1];
    return true;
  };

  const pushOut = (p, list = shapes, rad = radius) => {
    let hit = false;
    const radius = rad;
    for (const s of list) {
      const dx = p.x - s.x;
      const dz = p.z - s.z;
      if (s.type === 'circle') {
        const rr = s.r + radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < rr * rr) {
          const d = Math.sqrt(d2) || 1e-4;
          p.x = s.x + (dx / d) * rr;
          p.z = s.z + (dz / d) * rr;
          hit = true;
        }
      } else {
        // into the box frame
        const lx = dx * s.cos - dz * s.sin;
        const lz = dx * s.sin + dz * s.cos;
        const ex = s.hx + radius;
        const ez = s.hz + radius;
        if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
          const px = ex - Math.abs(lx);
          const pz = ez - Math.abs(lz);
          let nx = lx;
          let nz = lz;
          if (px < pz) nx = Math.sign(lx || 1) * ex;
          else nz = Math.sign(lz || 1) * ez;
          p.x = s.x + nx * s.cos + nz * s.sin;
          p.z = s.z - nx * s.sin + nz * s.cos;
          hit = true;
        }
      }
    }
    return hit;
  };

  // ---- pocket filler (the hall). Piers, rubble, braziers and walls leave slots about a metre wide that a roll can end
  // in and only a careful walk gets out of. Every spot of the hall floor the knight fits into but a disc of FILL.disc m
  // radius does not (= any passage narrower than twice that) is closed with small invisible circles; rebuilt when a
  // pier breaks. The camera occluders are not touched.
  const FILL = { disc: 0.9, cell: 0.25, reach: 0.2 };
  const refill = () => {
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].tag === 'fill') shapes.splice(i, 1);
    const { x0, x1, z0, z1 } = HALL.bounds;
    const solid = shapes.filter((s) => s !== seal && s.x > x0 - 8 && s.x < x1 + 8 && s.z > z0 - 8 && s.z < z1 + 8);
    const nx = Math.floor((x1 - x0) / FILL.cell) + 1;
    const nz = Math.floor((z1 - z0) / FILL.cell) + 1;
    const free = new Uint8Array(nx * nz);
    const big = new Uint8Array(nx * nz);
    const p = { x: 0, z: 0 };
    const inside = (x, z, m) => x >= x0 + m && x <= x1 - m && z >= z0 + m && z <= z1 - m;
    // (the door side is open floor: the wall margin does not apply along z0 inside the gate passage)
    const door = (x) => Math.abs(x - HALL.seal.pos[0]) < HALL.seal.halfWidth + 1.5;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = x0 + i * FILL.cell;
        const z = z0 + j * FILL.cell;
        p.x = x;
        p.z = z;
        free[j * nx + i] = !pushOut(p, solid, radius) ? 1 : 0;
        p.x = x;
        p.z = z;
        const m = FILL.disc - radius;
        big[j * nx + i] = (inside(x, z, m) || (door(x) && z < z0 + 3 && x >= x0 + m && x <= x1 - m)) && !pushOut(p, solid, FILL.disc) ? 1 : 0;
      }
    }
    const k = Math.ceil((FILL.disc - radius) / FILL.cell);
    const lim = (FILL.disc - radius + FILL.cell * 0.5) ** 2;
    let n = 0;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        if (!free[j * nx + i]) continue;
        let open = false;
        for (let dj = -k; dj <= k && !open; dj++) {
          for (let di = -k; di <= k && !open; di++) {
            const a = i + di;
            const b = j + dj;
            if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
            if (big[b * nx + a] && (di * di + dj * dj) * FILL.cell * FILL.cell <= lim) open = true;
          }
        }
        if (!open) {
          shapes.push({ type: 'circle', x: x0 + i * FILL.cell, z: z0 + j * FILL.cell, r: FILL.reach - radius, h: 1.2, y: 0, tag: 'fill' });
          n++;
        }
      }
    }
    return n;
  };
  let fillers = refill();

  // proxy meshes for the camera occlusion ray (never rendered)
  const occluders = [];
  const mat = new THREE.MeshBasicMaterial();
  for (const s of buildColliders()) {
    if (s.h < 1.6) continue; // the camera may look over low props
    const g = s.type === 'circle' ? new THREE.CylinderGeometry(s.r, s.r, s.h, 12) : new THREE.BoxGeometry(s.hx * 2, s.h, s.hz * 2);
    const m = new THREE.Mesh(g, mat);
    m.position.set(s.x, s.y + s.h / 2, s.z);
    if (s.type === 'box') m.rotation.y = Math.atan2(s.sin, s.cos);
    m.updateMatrixWorld(true);
    m.userData.tag = s.tag;
    occluders.push(m);
  }

  return {
    shapes,
    occluders,
    radius,
    get sealed() {
      return sealed;
    },
    /** Close / open the gate passage (the ash seal). The knight is never trapped inside the box: call it when he is clear. */
    setSeal(on) {
      on = !!on;
      if (on === sealed) return;
      sealed = on;
      const i = shapes.indexOf(seal);
      if (on && i < 0) shapes.push(seal);
      else if (!on && i >= 0) shapes.splice(i, 1);
    },
    /** Remove everything tagged `tag` (a broken pier: 'pier:<index>') from the knight's colliders and the camera occluders. */
    removeTagged(tag) {
      let n = 0;
      for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].tag === tag) (shapes.splice(i, 1), n++);
      for (let i = occluders.length - 1; i >= 0; i--) if (occluders[i].userData.tag === tag) occluders.splice(i, 1); // in place: the camera rig holds this array
      if (n) fillers = refill();
      return n;
    },
    /** Add a circle collider at run time (the rubble a broken pier leaves). */
    addCircle(x, z, r, h = 1.2, tag) {
      shapes.push({ type: 'circle', x, z, r, h, y: 0, tag });
      fillers = refill();
    },
    get fillers() {
      return fillers;
    },
    /** Resolve the knight's position in place. Returns true when it was moved. */
    resolve(p) {
      let moved = false;
      for (let i = 0; i < 3; i++) {
        const a = pushOut(p);
        const b = clampWalkable(p);
        moved = moved || a || b;
        if (!a && !b) break;
      }
      return moved;
    },
    /** true when (x, z) is free standing room (layout sanity checks / tests). */
    isFree(x, z) {
      const p = { x, z };
      return !pushOut(p) && !clampWalkable(p);
    },
  };
}
