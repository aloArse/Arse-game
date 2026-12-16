// ==================== Intelligent NPC city population ====================
// Civilians with destinations + road-graph pathfinding, police that respond
// to incidents, firefighters that spray burning buildings, soldiers that
// hold the zone perimeter — all with LOD, collision avoidance and panic.
//
// Everything is procedural and pooled; far NPCs simulate at reduced rate.

import * as THREE from "three";
import type { FX } from "./fx";

export const NPC_CELL = 78; // must match city CELL

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

export type NpcRole = "civilian" | "cop" | "firefighter" | "soldier";

type NpcState =
  | "walk" | "idle" | "phone" | "talk" | "sit" | "flee"
  | "patrol" | "investigate" | "aim" | "radio"
  | "respond" | "spray" | "guard" | "fire";

interface Limbs {
  hips?: THREE.Group;
  legL?: THREE.Group; legR?: THREE.Group;
  armL?: THREE.Group; armR?: THREE.Group;
  head?: THREE.Group;
  torso?: THREE.Group;
  phoneArm?: THREE.Group; // forearm to raise when on the phone
}

export interface Npc {
  role: NpcRole;
  mesh: THREE.Group;
  x: number; z: number;
  dir: number;
  speed: number;       // m/s current
  baseSpeed: number;
  state: NpcState;
  stateT: number;      // time left in current non-walk state
  path: { x: number; z: number }[]; // sidewalk waypoints
  pathI: number;
  phase: number;       // limb swing phase
  alarm: number;       // panic timer
  threatX: number; threatZ: number;
  incidentX: number; incidentZ: number; // police/fire target
  side: number;        // sidewalk side ±1
  height: number;      // body scale
  skinTone: number;
  hairColor: number;
  talkPartner?: Npc;
  fireT: number;       // soldier/firefighter action cooldown
  radioT: number;
  lodLevel: number;    // 0 full · 1 reduced · 2 far
  lodSkip: number;     // frame skip counter
  limbs: Limbs;
}

/* ---------- road graph: intersections every NPC_CELL ---------- */

interface RoadGraph {
  n: number;
  roads: number[];
  /** node index → grid x,z */
  nodeX(i: number): number;
  nodeZ(i: number): number;
}

function buildGraph(half: number, cell: number): RoadGraph {
  const roads: number[] = [];
  for (let r = -half + cell / 2; r <= half; r += cell) roads.push(r);
  const n = roads.length;
  return {
    n,
    roads,
    nodeX: (i) => roads[clamp(i, 0, n - 1)],
    nodeZ: (j) => roads[clamp(j, 0, n - 1)],
  };
}

/** BFS on the intersection grid — returns node list from (ai,aj) to (bi,bj) */
function findPath(g: RoadGraph, ai: number, aj: number, bi: number, bj: number): { x: number; z: number }[] {
  const n = g.n;
  if (ai === bi && aj === bj) return [];
  const prev = new Int16Array(n * n).fill(-1);
  const seen = new Uint8Array(n * n);
  const q = [ai + aj * n];
  seen[ai + aj * n] = 1;
  const goal = bi + bj * n;
  let found = false;
  for (let qi = 0; qi < q.length && !found; qi++) {
    const cur = q[qi];
    const cx = cur % n, cz = (cur / n) | 0;
    for (let d = 0; d < 4; d++) {
      const nx = cx + (d === 0 ? 1 : d === 1 ? -1 : 0);
      const nz = cz + (d === 2 ? 1 : d === 3 ? -1 : 0);
      if (nx < 0 || nx >= n || nz < 0 || nz >= n) continue;
      const idx = nx + nz * n;
      if (seen[idx]) continue;
      seen[idx] = 1;
      prev[idx] = cur;
      if (idx === goal) { found = true; break; }
      q.push(idx);
    }
  }
  if (!found) return [];
  const out: { x: number; z: number }[] = [];
  let cur = goal;
  while (cur !== -1 && cur !== ai + aj * n) {
    out.push({ x: g.nodeX(cur % n), z: g.nodeZ((cur / n) | 0) });
    cur = prev[cur];
  }
  out.reverse();
  return out;
}

/* ---------- body factory (varied humans) ---------- */

const SKIN_TONES = [0xf3c8a0, 0xe0b088, 0xc89068, 0xa06a42, 0x7c4a2c, 0x5c341e];
const HAIR_COLORS = [0x1c1410, 0x3c2a18, 0x6a4a2a, 0xc8a86a, 0xe8e2d4, 0x8a3a20, 0x50505a];
const SHIRTS = [0xd94f6a, 0x4f9fd9, 0xd9c04f, 0x6ad98a, 0xc47fd0, 0xe08a50, 0x8ab6c4, 0xd9d9e0, 0x384860, 0xa04f4f];
const PANTS = [0x2a3040, 0x3a3a48, 0x50442e, 0x22262e, 0x4a3a50];

function buildHuman(role: NpcRole, female: boolean): { group: THREE.Group; limbs: Limbs; height: number; skinTone: number; hairColor: number } {
  const g = new THREE.Group();
  const skinTone = SKIN_TONES[Math.floor(Math.random() * SKIN_TONES.length)];
  const hairColor = HAIR_COLORS[Math.floor(Math.random() * HAIR_COLORS.length)];
  const height = rand(0.92, 1.08);

  let shirt: number, pants: number;
  if (role === "cop") { shirt = 0x1e2a48; pants = 0x18223a; }
  else if (role === "firefighter") { shirt = 0xc84a2a; pants = 0x2a2028; }
  else if (role === "soldier") { shirt = 0x4a5238; pants = 0x3c442c; }
  else { shirt = SHIRTS[Math.floor(Math.random() * SHIRTS.length)]; pants = PANTS[Math.floor(Math.random() * PANTS.length)]; }

  const skin = new THREE.MeshStandardMaterial({ color: skinTone, roughness: 0.75 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: shirt, roughness: 0.85 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: pants, roughness: 0.9 });

  const torso = new THREE.Group();
  torso.position.y = 1.06;
  g.add(torso);
  const shoulderW = female ? 0.36 : 0.44;
  const chest = new THREE.Mesh(
    female
      ? new THREE.CapsuleGeometry(0.24, 0.4, 4, 8)
      : new THREE.BoxGeometry(shoulderW + 0.1, 0.56, 0.28),
    shirtMat,
  );
  chest.position.y = 0.26;
  torso.add(chest);
  const hips = new THREE.Mesh(
    female ? new THREE.ConeGeometry(0.3, 0.5, 8) : new THREE.BoxGeometry(0.38, 0.22, 0.26),
    female ? shirtMat : pantsMat,
  );
  hips.position.y = -0.06;
  torso.add(hips);

  // firefighter: reflective emissive stripes
  if (role === "firefighter") {
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(shoulderW + 0.12, 0.06, 0.3),
      new THREE.MeshStandardMaterial({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 0.9 }),
    );
    stripe.position.y = 0.36;
    torso.add(stripe);
  }

  // head + hair
  const head = new THREE.Group();
  head.position.y = 0.62;
  torso.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), skin);
  head.add(skull);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.175, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
    new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.95 }),
  );
  hair.position.y = 0.03;
  head.add(hair);
  if (female && Math.random() < 0.5) {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), hair.material as THREE.Material);
    bun.position.set(0, 0.08, -0.16);
    head.add(bun);
  }
  // role headgear
  if (role === "cop") {
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.3), new THREE.MeshStandardMaterial({ color: 0x1a2440, roughness: 0.8 }));
    cap.position.y = 0.14; head.add(cap);
    const brim = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.14), cap.material as THREE.Material);
    brim.position.set(0, 0.1, 0.16); head.add(brim);
  } else if (role === "firefighter") {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.6), new THREE.MeshStandardMaterial({ color: 0xd9402a, roughness: 0.5 }));
    helm.position.y = 0.05; head.add(helm);
  } else if (role === "soldier") {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.19, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), new THREE.MeshStandardMaterial({ color: 0x3c442c, roughness: 0.7, metalness: 0.2 }));
    helm.position.y = 0.06; head.add(helm);
  }

  // limbs: two-segment with elbow/knee for believable swing
  const mkLeg = (side: number): THREE.Group => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.12, 0.02, 0);
    torso.add(hip);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.34, 3, 6), pantsMat);
    thigh.position.y = -0.2;
    hip.add(thigh);
    const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.32, 3, 6), pantsMat);
    shin.position.y = -0.56;
    hip.add(shin);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.22), new THREE.MeshStandardMaterial({ color: 0x1a1a20, roughness: 0.9 }));
    foot.position.set(0, -0.76, 0.05);
    hip.add(foot);
    return hip;
  };
  const mkArm = (side: number): THREE.Group => {
    const sh = new THREE.Group();
    sh.position.set(side * (shoulderW / 2 + 0.06), 0.46, 0);
    torso.add(sh);
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.3, 3, 6), shirtMat);
    upper.position.y = -0.18;
    sh.add(upper);
    const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.28, 3, 6), skin);
    fore.position.y = -0.5;
    sh.add(fore);
    return sh;
  };
  const legL = mkLeg(0.14), legR = mkLeg(-0.14);
  const armL = mkArm(1), armR = mkArm(-1);

  // cop utility belt + soldier rifle
  if (role === "cop") {
    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.28), new THREE.MeshStandardMaterial({ color: 0x10141c, roughness: 0.6 }));
    belt.position.y = 0.02; torso.add(belt);
  }
  if (role === "soldier") {
    const rifle = new THREE.Group();
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.6), new THREE.MeshStandardMaterial({ color: 0x181a20, roughness: 0.5, metalness: 0.4 }));
    barrel.position.z = 0.3;
    rifle.add(barrel);
    rifle.position.set(0.24, 0.3, 0.18);
    torso.add(rifle);
  }

  g.scale.setScalar(height);
  return { group: g, limbs: { torso, head, legL, legR, armL, armR, phoneArm: armR }, height, skinTone, hairColor };
}

/* ================================================================== */

export interface NpcCtx {
  heroPos: THREE.Vector3;
  /** nearest live enemy to a point, or null */
  nearestEnemy(x: number, z: number, maxDist: number): THREE.Vector3 | null;
  /** active fire positions (city rubble fires) */
  fires: THREE.Vector3[];
  fx: FX;
  night: number;
}

export class NpcSystem {
  group = new THREE.Group();
  npcs: Npc[] = [];
  private g: RoadGraph;
  private frame = 0;

  /** how loud the sirens should be near the hero (0..1) + stereo pan */
  sirenLevel = 0;
  sirenPan = 0;

  constructor(scene: THREE.Scene, quality: number, cityHalf: number, cell: number) {
    this.g = buildGraph(cityHalf, cell);
    const nCiv = Math.round(38 * quality);
    const nCops = Math.round(6 * quality);
    const nFire = Math.round(4 * quality);
    const nSold = Math.round(6 * quality);
    this.spawnRole("civilian", nCiv);
    this.spawnRole("cop", nCops);
    this.spawnRole("firefighter", nFire);
    this.spawnRole("soldier", nSold, true); // soldiers start hidden (guard the zone only during waves)
    scene.add(this.group);
  }

  private spawnRole(role: NpcRole, count: number, hidden = false): void {
    for (let i = 0; i < count; i++) {
      const female = role === "civilian" ? Math.random() < 0.5 : Math.random() < 0.3;
      const { group, limbs, height, skinTone, hairColor } = buildHuman(role, female);
      if (hidden) group.visible = false;
      const n = this.g.n;
      const gi = Math.floor(rand(1, n - 2)), gj = Math.floor(rand(1, n - 2));
      const side = Math.random() > 0.5 ? 1 : -1;
      const x = this.g.nodeX(gi) + (Math.random() > 0.5 ? side * 9.5 : rand(-8, 8));
      const z = this.g.nodeZ(gj) + rand(-8, 8);
      const npc: Npc = {
        role, mesh: group, x, z,
        dir: rand(0, Math.PI * 2),
        speed: 0, baseSpeed: role === "cop" ? rand(1.5, 1.9) : rand(1.1, 1.6),
        state: role === "civilian" ? "idle" : role === "cop" ? "patrol" : role === "soldier" ? "guard" : "idle",
        stateT: rand(0.5, 4),
        path: [], pathI: 0,
        phase: Math.random() * 9,
        alarm: 0, threatX: 0, threatZ: 0, incidentX: 0, incidentZ: 0,
        side, height, skinTone, hairColor,
        fireT: rand(0, 2), radioT: rand(0, 8),
        lodLevel: 0, lodSkip: 0,
        limbs,
      };
      this.newDestination(npc);
      this.group.add(group);
      this.npcs.push(npc);
    }
  }

  /** pick a fresh destination + BFS path along sidewalks */
  private newDestination(npc: Npc): void {
    const n = this.g.n;
    const ai = clamp(Math.round((npc.x - this.g.roads[0]) / NPC_CELL), 0, n - 1);
    const aj = clamp(Math.round((npc.z - this.g.roads[0]) / NPC_CELL), 0, n - 1);
    let bi = ai, bj = aj;
    for (let tries = 0; tries < 6; tries++) {
      bi = clamp(ai + Math.round(rand(-4, 4)), 0, n - 1);
      bj = clamp(aj + Math.round(rand(-4, 4)), 0, n - 1);
      if (bi !== ai || bj !== aj) break;
    }
    npc.path = findPath(this.g, ai, aj, bi, bj);
    npc.pathI = 0;
    if (!npc.path.length) { npc.state = "idle"; npc.stateT = rand(2, 6); }
    else if (npc.role === "civilian") npc.state = "walk";
    else if (npc.role === "cop") npc.state = "patrol";
    else if (npc.role === "firefighter") npc.state = "idle";
  }

  /** scare civilians near a world position (explosions, hero landings) */
  panicAt(x: number, z: number, radius = 34): void {
    for (const n of this.npcs) {
      if (n.role !== "civilian" && n.role !== "cop") continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < radius) {
        n.alarm = Math.max(n.alarm, rand(4, 8) + (1 - d / radius) * 3);
        n.threatX = x; n.threatZ = z;
        n.state = "flee";
        n.path = []; n.pathI = 0;
      }
    }
  }

  /** police + firefighters converge on an incident (destruction, crash) */
  reportIncident(x: number, z: number, kind: "crime" | "fire"): void {
    const want = kind === "fire" ? "firefighter" : "cop";
    let assigned = 0;
    // nearest first
    const pool = this.npcs
      .filter((n) => n.role === want && (n.state !== "respond" && n.state !== "investigate" && n.state !== "spray" && n.state !== "aim"))
      .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    for (const n of pool) {
      if (assigned >= (kind === "fire" ? 3 : 2)) break;
      assigned++;
      n.incidentX = x; n.incidentZ = z;
      if (want === "cop") { n.state = "investigate"; n.stateT = 24; }
      else { n.state = "respond"; n.stateT = 30; }
      // path there via the graph
      const nn = this.g.n;
      const ai = clamp(Math.round((n.x - this.g.roads[0]) / NPC_CELL), 0, nn - 1);
      const aj = clamp(Math.round((n.z - this.g.roads[0]) / NPC_CELL), 0, nn - 1);
      const bi = clamp(Math.round((x - this.g.roads[0]) / NPC_CELL), 0, nn - 1);
      const bj = clamp(Math.round((z - this.g.roads[0]) / NPC_CELL), 0, nn - 1);
      n.path = findPath(this.g, ai, aj, bi, bj);
      n.pathI = 0;
    }
  }

  /** show/hide the military cordon (engine calls this on wave start/end) */
  setSoldiers(active: boolean): void {
    for (const n of this.npcs) {
      if (n.role !== "soldier") continue;
      n.mesh.visible = active;
      if (active) {
        const a = Math.random() * Math.PI * 2;
        const r = 121 + rand(18, 60);
        n.x = Math.cos(a) * r; n.z = Math.sin(a) * r;
        n.state = "guard"; n.stateT = 1e9;
      }
    }
  }

  update(dt: number, ctx: NpcCtx): void {
    this.frame++;
    const hero = ctx.heroPos;
    // siren loudness: emergency responders near the hero
    let siren = 0, pan = 0;
    for (const n of this.npcs) {
      if (n.role !== "cop" && n.role !== "firefighter") continue;
      if (n.state === "investigate" || n.state === "respond" || n.state === "spray") {
        const d = Math.hypot(n.x - hero.x, n.z - hero.z);
        if (d < 130) {
          siren = Math.max(siren, 1 - d / 130);
          pan = clamp((n.x - hero.x) / 60, -1, 1);
        }
      }
    }
    this.sirenLevel = siren;
    this.sirenPan = pan;

    for (const n of this.npcs) {
      if (!n.mesh.visible) continue;
      // ---- LOD by distance to hero: process 1-in-N updates, staggered ----
      const dHero = Math.hypot(n.x - hero.x, n.z - hero.z);
      n.lodLevel = dHero < 60 ? 0 : dHero < 140 ? 1 : 2;
      const stride = n.lodLevel === 2 ? 4 : n.lodLevel === 1 ? 2 : 1;
      if (stride > 1) {
        if (n.lodSkip <= 0) n.lodSkip = stride - 1;  // process this one, skip the next (stride-1)
        else { n.lodSkip--; continue; }
      }
      const step = n.lodLevel === 2 ? dt * 4 : n.lodLevel === 1 ? dt * 2 : dt;

      // ---- hero presence scares civilians ----
      if (n.role === "civilian" && dHero < 14 && hero.y < 10 && n.state !== "flee") {
        n.alarm = Math.max(n.alarm, 3);
        n.threatX = hero.x; n.threatZ = hero.z;
        n.state = "flee";
      }

      // ---- state machine ----
      switch (n.state) {
        case "flee": {
          n.alarm -= step;
          const dx = n.x - n.threatX, dz = n.z - n.threatZ;
          const d = Math.hypot(dx, dz) || 1;
          n.speed = n.baseSpeed * 3.6;
          n.x += (dx / d) * n.speed * step;
          n.z += (dz / d) * n.speed * step;
          n.dir = Math.atan2(dx, dz);
          n.phase += step * 15;
          if (n.alarm <= 0) this.newDestination(n);
          break;
        }
        case "walk":
        case "patrol":
        case "investigate":
        case "respond": {
          const tgt = n.path[n.pathI];
          if (!tgt) {
            if (n.state === "investigate" || n.state === "respond") {
              // arrived at the incident
              if (n.role === "cop") {
                const en = ctx.nearestEnemy(n.x, n.z, 50);
                if (en) { n.state = "aim"; n.stateT = 14; }
                else { n.state = "radio"; n.stateT = 4; }
              } else {
                n.state = "spray";
                n.stateT = rand(9, 14);
              }
            } else if (n.state === "walk") {
              // pick an idle activity
              const r = Math.random();
              n.state = r < 0.3 ? "idle" : r < 0.5 ? "phone" : r < 0.62 ? "talk" : "idle";
              n.stateT = rand(3, 9);
            } else this.newDestination(n);
            break;
          }
          const dx = tgt.x - n.x, dz = tgt.z - n.z;
          const d = Math.hypot(dx, dz);
          if (d < 2) {
            n.pathI++;
            // sidewalk side for the next leg
            n.side = Math.random() > 0.5 ? 1 : -1;
            break;
          }
          n.speed = n.baseSpeed * (n.state === "investigate" || n.state === "respond" ? 2.1 : 1);
          // walk along the sidewalk edge of the current road
          const alongX = Math.abs(dx) > Math.abs(dz);
          const lane = alongX ? tgt.z + n.side * 9.5 : tgt.x + n.side * 9.5;
          const ux = dx / d, uz = dz / d;
          n.x += ux * n.speed * step;
          n.z += uz * n.speed * step;
          if (alongX) n.z += Math.sign(lane - n.z) * Math.min(Math.abs(lane - n.z), n.speed * step * 0.8);
          else n.x += Math.sign(lane - n.x) * Math.min(Math.abs(lane - n.x), n.speed * step * 0.8);
          n.dir = Math.atan2(ux, uz);
          n.phase += step * (5 + n.speed);
          if ((n.state === "investigate" || n.state === "respond") && n.stateT > 0) {
            n.stateT -= step;
            if (n.stateT <= 0) this.newDestination(n);
          }
          break;
        }
        case "idle":
        case "phone":
        case "talk":
        case "sit":
        case "radio": {
          n.speed = 0;
          n.stateT -= step;
          if (n.state === "phone" || n.state === "radio") {
            // hold a forearm to the head
            if (n.limbs.phoneArm) n.limbs.phoneArm.rotation.x = -2.1;
          }
          if (n.state === "talk" && n.limbs.armL) {
            n.limbs.armL.rotation.x = -0.7 + Math.sin(n.phase * 1.4) * 0.25;
          }
          n.phase += step * 1.6;
          if (n.stateT <= 0) {
            if (n.limbs.phoneArm) n.limbs.phoneArm.rotation.x = 0;
            if (n.limbs.armL) n.limbs.armL.rotation.x = 0;
            if (n.role === "cop" && n.state === "radio") {
              const en = ctx.nearestEnemy(n.x, n.z, 60);
              if (en) { n.state = "aim"; n.stateT = 14; break; }
            }
            this.newDestination(n);
          }
          break;
        }
        case "aim": {
          n.speed = 0;
          n.stateT -= step;
          const en = ctx.nearestEnemy(n.x, n.z, 70);
          if (en) {
            n.dir = Math.atan2(en.x - n.x, en.z - n.z);
            if (n.limbs.armR) n.limbs.armR.rotation.x = -1.55;
            if (n.limbs.armL) n.limbs.armL.rotation.x = -1.4;
            n.fireT -= step;
            if (n.fireT <= 0 && n.role === "soldier" && n.lodLevel === 0) {
              n.fireT = rand(0.9, 1.6);
              ctx.fx.spark(n.x + Math.sin(n.dir) * 0.6, 1.5, n.z + Math.cos(n.dir) * 0.6,
                0xffe9a0, 2, 16, 0.1, 0.2, 0, 1);
              ctx.fx.bolt(n.x, 1.5, n.z, en.x, en.y, en.z, 0xffd27a);
            }
          }
          if (n.stateT <= 0) {
            if (n.limbs.armR) n.limbs.armR.rotation.x = 0;
            if (n.limbs.armL) n.limbs.armL.rotation.x = 0;
            this.newDestination(n);
          }
          break;
        }
        case "spray": {
          n.speed = 0;
          n.stateT -= step;
          // aim the hose at the nearest fire
          const fire = ctx.fires[0];
          if (fire) {
            n.dir = Math.atan2(fire.x - n.x, fire.z - n.z);
            if (n.limbs.armR) n.limbs.armR.rotation.x = -1.35;
            if (n.limbs.armL) n.limbs.armL.rotation.x = -1.3;
            if (n.lodLevel === 0 && Math.random() < 0.5) {
              // water arc toward the flames
              const t = 0.3 + Math.random() * 0.5;
              const wx = n.x + Math.sin(n.dir) * (6 + t * 10);
              const wz = n.z + Math.cos(n.dir) * (6 + t * 10);
              ctx.fx.jet(n.x, 1.4, n.z, Math.sin(n.dir) * 14, 6, Math.cos(n.dir) * 14,
                0x7ac8ff, 2, 10, 0.5, 0.24, 0.5);
              ctx.fx.jet(wx, 1 + t * 4, wz, 0, -2, 0, 0x9fdcff, 1, 6, 0.4, 0.2, 0.4);
            }
          }
          if (n.stateT <= 0) {
            if (n.limbs.armR) n.limbs.armR.rotation.x = 0;
            if (n.limbs.armL) n.limbs.armL.rotation.x = 0;
            this.newDestination(n);
          }
          break;
        }
        case "guard": {
          n.speed = 0;
          const en = ctx.nearestEnemy(n.x, n.z, 90);
          if (en) {
            n.dir = Math.atan2(en.x - n.x, en.z - n.z);
            n.fireT -= step;
            if (n.fireT <= 0 && n.lodLevel < 2) {
              n.fireT = rand(1.1, 2);
              ctx.fx.bolt(n.x, 1.5, n.z, en.x, en.y, en.z, 0xffd27a);
              ctx.fx.spark(n.x + Math.sin(n.dir) * 0.6, 1.5, n.z + Math.cos(n.dir) * 0.6,
                0xffe9a0, 2, 16, 0.1, 0.2, 0, 1);
            }
          }
          break;
        }
      }

      // ---- keep in bounds ----
      const B = 720;
      n.x = clamp(n.x, -B, B);
      n.z = clamp(n.z, -B, B);

      // ---- apply transforms + LOD animation ----
      n.mesh.position.set(n.x, 0, n.z);
      n.mesh.rotation.y = n.dir;
      if (n.lodLevel === 0) {
        const moving = n.speed > 0.2;
        const s = Math.sin(n.phase) * (n.state === "flee" ? 0.85 : moving ? 0.55 : 0);
        if (n.limbs.legL) n.limbs.legL.rotation.x = s;
        if (n.limbs.legR) n.limbs.legR.rotation.x = -s;
        if (n.limbs.armL && n.state !== "phone" && n.state !== "talk" && n.state !== "aim" && n.state !== "spray" && n.state !== "radio") {
          n.limbs.armL.rotation.x = -s * 0.75;
        }
        if (n.limbs.armR && n.state !== "aim" && n.state !== "spray" && n.state !== "radio") {
          n.limbs.armR.rotation.x = s * 0.75;
        }
        if (n.limbs.torso) n.limbs.torso.position.y = 1.06 + Math.abs(Math.sin(n.phase)) * (moving ? 0.03 : 0.008);
        if (n.state === "flee" && n.limbs.torso) n.limbs.torso.rotation.x = 0.18;
        else if (n.limbs.torso) n.limbs.torso.rotation.x = 0;
        if (n.limbs.head) n.limbs.head.rotation.y = Math.sin(n.phase * 0.4) * 0.14;
      }
    }
  }
}
