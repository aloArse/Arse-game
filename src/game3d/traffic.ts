// ==================== Living city: traffic + pedestrians ====================
// Cars drive the road grid, pedestrians walk the sidewalks — and panic
// when a superhuman fight lands nearby. Fully procedural, instanced pools.
//
// v6: vehicle variety (sedan/taxi/bus/truck/police/ambulance/firetruck),
// traffic lights at intersections, emergency dispatch to incident sites,
// parked cars along the curbs. Sirens + lightbars for responders.

import * as THREE from "three";

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

export type VKind = "sedan" | "taxi" | "bus" | "truck" | "moto" | "police" | "ambulance" | "firetruck" | "parked";

export interface Car {
  mesh: THREE.Group;
  kind: VKind;
  axis: 0 | 1;          // 0 = drive along X, 1 = along Z
  dir: 1 | -1;
  lane: number;         // world coordinate of the road it drives on
  speed: number;
  t: number;            // position along the road
  alarm: number;
  emergency: boolean;   // responder running hot (siren on)
  dispatched: boolean;  // driving to an incident
  targetX: number; targetZ: number;
  parkT: number;        // time left parked at the incident
  lightbar?: { a: THREE.Mesh; b: THREE.Mesh };
  homeT: number;        // original t (return point after dispatch)
  turnAt: number | null; // upcoming intersection coordinate where this car will turn
  turnCd: number;       // cooldown after a turn (no immediate re-turn)
}

interface Ped {
  mesh: THREE.Group;
  homeX: number; homeZ: number;
  x: number; z: number;
  dir: number;
  speed: number;
  phase: number;
  alarm: number;
  legL?: THREE.Mesh; legR?: THREE.Mesh; armL?: THREE.Mesh; armR?: THREE.Mesh;
}

/** global traffic-light cycle: [X green 8s, X yellow 2s, Z green 8s, Z yellow 2s] */
export function lightPhase(t: number): number {
  const c = t % 20;
  return c < 8 ? 0 : c < 10 ? 1 : c < 18 ? 2 : 3;
}
/** is the given axis allowed to go? */
export function axisGreen(axis: 0 | 1, phase: number): boolean {
  const xGreen = phase === 0;
  return axis === 0 ? xGreen : !xGreen;
}

function carTexture(color: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 32;
  const g = c.getContext("2d")!;
  g.fillStyle = color; g.fillRect(0, 0, 64, 32);
  g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(14, 4, 36, 10);
  g.fillStyle = "rgba(180,220,255,0.5)"; g.fillRect(16, 5, 14, 8); g.fillRect(34, 5, 14, 8);
  return new THREE.CanvasTexture(c);
}

/** build one vehicle of the given kind */
function buildVehicle(kind: VKind): { group: THREE.Group; lightbar?: { a: THREE.Mesh; b: THREE.Mesh } } {
  const g = new THREE.Group();
  const isEmergency = kind === "police" || kind === "ambulance" || kind === "firetruck";
  let color = "#b9b9c4";
  let L = 4.6, W = 2.2, H = 1.5, cabinW = 2.0, cabinL = 2.6;
  if (kind === "taxi") color = "#e8c22a";
  if (kind === "bus") { color = "#3a6fd0"; L = 9.5; W = 2.5; H = 2.6; cabinL = 0; }
  if (kind === "truck") { color = "#8a8f9c"; L = 7.5; W = 2.6; H = 2.2; cabinL = 1.8; }
  if (kind === "police") color = "#1c2438";
  if (kind === "ambulance") color = "#e8ecf2";
  if (kind === "firetruck") color = "#c22a1e";

  if (kind === "moto") {
    // ---- motorcycle: slim fairing + rider (articulated lean) ----
    L = 2.3; W = 0.9; H = 1.0; cabinL = 0;
    const cBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.55, 0.5),
      new THREE.MeshStandardMaterial({ color: Math.random() < 0.5 ? 0xc22a1e : 0x2277cc, roughness: 0.3, metalness: 0.5 }),
    );
    cBody.position.y = 0.82;
    g.add(cBody);
    const tank = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.3, 0.44),
      new THREE.MeshStandardMaterial({ color: 0x181a20, roughness: 0.35, metalness: 0.4 }),
    );
    tank.position.set(0.15, 1.05, 0);
    g.add(tank);
    const bars = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.5, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x22262e, metalness: 0.5, roughness: 0.4 }),
    );
    bars.position.set(0.75, 1.25, 0);
    g.add(bars);
    // rider
    const rider = new THREE.Group();
    const rMat = new THREE.MeshStandardMaterial({ color: [0x2a3040, 0x50442e, 0x384860][Math.floor(Math.random() * 3)], roughness: 0.85 });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.36, 4, 8), rMat);
    torso.position.set(-0.28, 1.35, 0);
    torso.rotation.x = 0.5; // leaning forward
    rider.add(torso);
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xe8e2d4, roughness: 0.25, metalness: 0.1 }),
    );
    helmet.position.set(0.18, 1.62, 0);
    rider.add(helmet);
    for (const la of [0.14, -0.14]) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.3, 3, 6), rMat);
      leg.position.set(-0.15, 0.85, la * 1.6);
      leg.rotation.x = 1.1;
      rider.add(leg);
    }
    g.add(rider);
    // headlights + wheels, then return (skip car path)
    const mh = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 5), new THREE.MeshBasicMaterial({ color: 0xfff2c8 }));
    mh.position.set(0.98, 0.95, 0);
    g.add(mh);
    const mt = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.3), new THREE.MeshBasicMaterial({ color: 0xff3a3a }));
    mt.position.set(-0.85, 0.9, 0);
    g.add(mt);
    const wgeo2 = new THREE.CylinderGeometry(0.34, 0.34, 0.14, 10);
    const wmat2 = new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.9 });
    for (const wx of [0.8, -0.8]) {
      const w = new THREE.Mesh(wgeo2, wmat2);
      w.rotation.x = Math.PI / 2;
      w.position.set(wx, 0.34, 0);
      g.add(w);
    }
    return { group: g };
  }

  const tex = carTexture(color);
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(L, H, W),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4, metalness: 0.35 }),
  );
  body.position.y = 0.85 + (kind === "bus" || kind === "truck" ? 0.5 : 0);
  g.add(body);

  if (cabinL > 0) {
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(cabinL, kind === "truck" ? 1.5 : 1.1, cabinW),
      new THREE.MeshStandardMaterial({ color: 0x18202e, roughness: 0.15, metalness: 0.5 }),
    );
    cabin.position.set(kind === "truck" ? L / 2 - 1.2 : -0.2, body.position.y + (kind === "truck" ? 1.1 : 0.55) + H / 2 - 0.2, 0);
    g.add(cabin);
  }

  // taxi roof sign
  if (kind === "taxi") {
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 0.3, 0.4),
      new THREE.MeshStandardMaterial({ color: 0xe8c22a, emissive: 0xe8c22a, emissiveIntensity: 0.7 }),
    );
    sign.position.set(0, body.position.y + H / 2 + 0.5, 0);
    g.add(sign);
  }

  // emergency lightbar (flashing red/blue)
  let lightbar: { a: THREE.Mesh; b: THREE.Mesh } | undefined;
  if (isEmergency) {
    const mk = (c: number) => new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.22, W * 0.7),
      new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 1.6 }),
    );
    const a = mk(0xff2222); a.position.set(-0.5, body.position.y + H / 2 + (cabinL > 0 ? 0.7 : 0.55), 0);
    const b = mk(0x2244ff); b.position.set(0.5, a.position.y, 0);
    g.add(a, b);
    lightbar = { a, b };
    // side stripe for ambulances / firetrucks
    if (kind !== "police") {
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(L * 0.9, 0.28, W + 0.04),
        new THREE.MeshStandardMaterial({ color: 0xd92a2a, emissive: 0xd92a2a, emissiveIntensity: 0.35 }),
      );
      stripe.position.y = body.position.y;
      g.add(stripe);
    }
  }

  // lights
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.4, 1.7),
    new THREE.MeshBasicMaterial({ color: 0xfff2c8 }),
  );
  head.position.set(L / 2 + 0.02, body.position.y, 0);
  g.add(head);
  const tail = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 0.32, 1.6),
    new THREE.MeshBasicMaterial({ color: 0xff3a3a }),
  );
  tail.position.set(-L / 2 - 0.02, body.position.y + 0.05, 0);
  g.add(tail);

  // wheels
  const nAxles = kind === "bus" || kind === "truck" ? 3 : 2;
  const wgeo = new THREE.CylinderGeometry(0.42, 0.42, 0.34, 10);
  const wmat = new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.9 });
  for (let a = 0; a < nAxles; a++) {
    const wx = L / 2 - 1.5 - a * (L - 3.4) / Math.max(1, nAxles - 1);
    for (const wz of [W / 2 - 0.05, -(W / 2 - 0.05)]) {
      const w = new THREE.Mesh(wgeo, wmat);
      w.rotation.x = Math.PI / 2;
      w.position.set(wx, 0.42, wz);
      g.add(w);
    }
  }
  return { group: g, lightbar };
}

export class Traffic {
  group = new THREE.Group();
  cars: Car[] = [];
  peds: Ped[] = [];
  private half: number;
  private roads: number[] = [];
  private flashT = 0;
  private lightPhase = 0;

  constructor(scene: THREE.Scene, cityHalf: number, cell: number, quality: number) {
    this.half = cityHalf;
    for (let r = -cityHalf + cell / 2; r <= cityHalf; r += cell) this.roads.push(r);

    // ---- vehicle population: mix of civvy + emergency + parked ----
    const mix: VKind[] = [];
    const nCars = Math.round(34 * quality);
    for (let i = 0; i < nCars; i++) {
      const r = Math.random();
      mix.push(r < 0.44 ? "sedan" : r < 0.6 ? "taxi" : r < 0.7 ? "bus" : r < 0.8 ? "truck" : "moto");
    }
    // responders cruise even when idle
    for (const k of ["police", "police", "ambulance", "firetruck"] as VKind[]) mix.push(k);
    for (const kind of mix) this.addCar(kind, false);
    // parked cars along curbs (never move — cheap)
    const nParked = Math.round(14 * quality);
    for (let i = 0; i < nParked; i++) this.addCar(Math.random() < 0.8 ? "sedan" : "taxi", true);

    // ---- pedestrians (simple articulated walkers; the smart crowd lives in npc.ts) ----
    const nPeds = Math.round(50 * quality);
    const shirt = [0xd94f6a, 0x4f9fd9, 0xd9c04f, 0x6ad98a, 0xc47fd0, 0xe08a50, 0x8ab6c4];
    for (let i = 0; i < nPeds; i++) {
      const g = new THREE.Group();
      const sx = shirt[i % shirt.length];
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.34, 0.62, 4, 8),
        new THREE.MeshStandardMaterial({ color: sx, roughness: 0.8 }),
      );
      body.position.y = 1.28;
      g.add(body);
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0xd8b094, roughness: 0.85 }),
      );
      head.position.y = 1.95;
      g.add(head);
      const legMat = new THREE.MeshStandardMaterial({ color: 0x2a3040, roughness: 0.9 });
      const mkLimb = (len: number, r: number): THREE.Mesh =>
        new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 3, 6), legMat);
      const legL = mkLimb(0.5, 0.12); legL.position.set(0.15, 0.55, 0);
      const legR = mkLimb(0.5, 0.12); legR.position.set(-0.15, 0.55, 0);
      const armL = mkLimb(0.42, 0.09); armL.position.set(0.42, 1.35, 0);
      const armR = mkLimb(0.42, 0.09); armR.position.set(-0.42, 1.35, 0);
      armL.material = new THREE.MeshStandardMaterial({ color: sx, roughness: 0.8 });
      armR.material = armL.material as THREE.MeshStandardMaterial;
      g.add(legL, legR, armL, armR);
      this.group.add(g);
      const road = this.roads[Math.floor(Math.random() * this.roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.9;
      const side = Math.random() > 0.5 ? 9.5 : -9.5;
      const px = Math.random() > 0.5 ? road + side : along;
      const pz = px === road + side ? along : road + side;
      this.peds.push({
        mesh: g, homeX: px, homeZ: pz, x: px, z: pz,
        dir: Math.random() > 0.5 ? 1 : -1,
        speed: 1.5 + Math.random() * 0.9,
        phase: Math.random() * 9, alarm: 0,
        legL, legR, armL, armR,
      });
    }

    scene.add(this.group);
  }

  private addCar(kind: VKind, parked: boolean): void {
    const { group, lightbar } = buildVehicle(kind);
    const axis: 0 | 1 = Math.random() > 0.5 ? 0 : 1;
    const dir: 1 | -1 = Math.random() > 0.5 ? 1 : -1;
    const road = this.roads[Math.floor(Math.random() * this.roads.length)];
    const t = (Math.random() - 0.5) * this.half * 2;
    this.group.add(group);

    if (parked) {
      // static along the curb: offset OUTSIDE the driving lane (±9.6 from road center)
      const off = 9.6 * (Math.random() > 0.5 ? 1 : -1);
      if (axis === 0) { group.position.set(t, 0, road + off); group.rotation.y = dir > 0 ? 0 : Math.PI; }
      else { group.position.set(road + off, 0, t); group.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
      this.cars.push({
        mesh: group, kind, axis, dir,
        lane: axis === 0 ? road + off : road + off,
        speed: 0, t: axis === 0 ? group.position.x : group.position.z,
        alarm: 0, emergency: false, dispatched: false,
        targetX: 0, targetZ: 0, parkT: 0, lightbar, homeT: 0,
        turnAt: null, turnCd: 0,
      });
      return;
    }

    const lane = road + (dir > 0 ? 4.2 : -4.2);
    const speed = kind === "bus" || kind === "truck" ? 12 + Math.random() * 6 : 16 + Math.random() * 14;
    this.cars.push({
      mesh: group, kind, axis, dir, lane, speed, t,
      alarm: 0, emergency: false, dispatched: false,
      targetX: 0, targetZ: 0, parkT: 0, lightbar, homeT: t,
      turnAt: null, turnCd: Math.random() * 6,
    });
  }

  /** scare everyone near a world position (explosion / hero landing) */
  panicAt(x: number, z: number, radius = 34): void {
    for (const p of this.peds) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < radius) { p.alarm = Math.max(p.alarm, 4 + (1 - d / radius) * 4); }
    }
    for (const c of this.cars) {
      if (c.speed === 0) continue; // parked
      const cx = c.axis === 0 ? c.t : c.lane;
      const cz = c.axis === 0 ? c.lane : c.t;
      if (Math.hypot(cx - x, cz - z) < radius * 1.4) c.alarm = Math.max(c.alarm, 3);
    }
  }

  /** send an emergency vehicle screaming to an incident */
  dispatch(kind: "police" | "ambulance" | "firetruck", x: number, z: number): boolean {
    // prefer an idle responder of the kind; otherwise convert the nearest civvy car
    let best: Car | null = null;
    let bestD = 1e9;
    for (const c of this.cars) {
      if (c.speed === 0 || c.dispatched || c.emergency) continue;
      const cx = c.axis === 0 ? c.t : c.lane;
      const cz = c.axis === 0 ? c.lane : c.t;
      const d = Math.hypot(cx - x, cz - z);
      const match = c.kind === kind ? 0 : (c.kind === "police" || c.kind === "ambulance" || c.kind === "firetruck") ? 400 : 900;
      if (d + match < bestD) { bestD = d + match; best = c; }
    }
    if (!best) return false;
    best.kind = kind;
    best.dispatched = true;
    best.emergency = true;
    best.targetX = x;
    best.targetZ = z;
    best.homeT = best.t;
    return true;
  }

  /** siren loudness near a position (0..1) + stereo pan */
  sirenNear(px: number, pz: number): { level: number; pan: number } {
    let level = 0, pan = 0;
    for (const c of this.cars) {
      if (!c.emergency) continue;
      const cx = c.axis === 0 ? c.t : c.lane;
      const cz = c.axis === 0 ? c.lane : c.t;
      const d = Math.hypot(cx - px, cz - pz);
      if (d < 150) {
        level = Math.max(level, 1 - d / 150);
        pan = clamp((cx - px) / 70, -1, 1);
      }
    }
    return { level, pan };
  }

  update(dt: number, heroPos: THREE.Vector3, phase: number): void {
    const h = this.half + 30;
    this.flashT += dt;
    this.lightPhase = phase;

    for (const c of this.cars) {
      if (c.speed === 0) continue; // parked forever
      const cx = c.axis === 0 ? c.t : c.lane;
      const cz = c.axis === 0 ? c.lane : c.t;

      // ---- dispatched responder: navigate to the incident ----
      if (c.dispatched) {
        const dTot = Math.abs(c.targetX - cx) + Math.abs(c.targetZ - cz);
        if (dTot < 8) {
          c.parkT += dt;
          c.speed = 0;
          if (c.parkT > 14) {
            c.dispatched = false;
            c.emergency = false;
            c.parkT = 0;
          }
        } else {
          // steer along the dominant axis toward the target
          const dx = c.targetX - cx, dz = c.targetZ - cz;
          const wantAxis: 0 | 1 = Math.abs(dx) > Math.abs(dz) ? 0 : 1;
          if (wantAxis !== c.axis) {
            // turn at the nearest perpendicular road
            const near = this.nearestRoad(c.axis === 0 ? cz : cx);
            const at = c.axis === 0 ? cx : cz;
            if (Math.abs(at - near) < 3) {
              c.axis = wantAxis;
              c.lane = near + (c.dir > 0 ? 4.2 : -4.2);
              c.t = near;
              c.dir = (wantAxis === 0 ? dx : dz) > 0 ? 1 : -1;
            } else {
              c.dir = (at < near ? 1 : -1) as 1 | -1;
            }
          } else {
            c.dir = (wantAxis === 0 ? dx : dz) > 0 ? 1 : -1;
          }
          c.speed = Math.min(30, c.speed + dt * 22);
        }
      } else if (c.alarm > 0) {
        // panic: floor it
        c.alarm -= dt;
        c.speed = Math.min(34, c.speed + dt * 26);
      } else {
        // ---- civilian turning: plan a turn at an intersection ahead ----
        if (c.turnCd > 0) c.turnCd -= dt;
        if (c.turnAt === null && c.turnCd <= 0 && Math.random() < dt * 0.09) {
          const ahead = this.nextCrossRoad(c);
          if (ahead !== null) c.turnAt = ahead;
        }
        if (c.turnAt !== null) {
          const gap = (c.turnAt - c.t) * c.dir;
          if (gap < 0) c.turnAt = null; // passed it (missed the light) — re-plan later
          else if (gap < 4 && axisGreen(c.axis, this.lightPhase)) {
            // execute the turn: swap onto the cross road
            const cross = c.turnAt;
            const oldLane = c.lane;
            // bias the new direction so the lateral jump stays small (right turns)
            const newDir: 1 | -1 = Math.random() < 0.7
              ? (c.t < cross ? -1 : 1)
              : Math.random() > 0.5 ? 1 : -1;
            c.axis = c.axis === 0 ? 1 : 0;
            c.dir = newDir;
            c.lane = cross + (newDir > 0 ? 4.2 : -4.2);
            c.t = oldLane;
            c.turnAt = null;
            c.turnCd = rand(7, 16);
          } else if (gap < 26 && !axisGreen(c.axis, this.lightPhase)) {
            // red ahead while planning to turn: cancel (handled by stop line anyway)
            c.turnAt = null;
          }
        }

        // obey the traffic lights: stop before an intersection on red
        let target = clamp(c.speed, 12, c.kind === "bus" || c.kind === "truck" ? 18 : c.kind === "moto" ? 34 : 30);
        if (!c.emergency) {
          const stopLine = this.nextStopLine(c);
          if (stopLine !== null) {
            const dist = Math.abs(stopLine - c.t);
            if (dist < 13) target = 0;
            else if (dist < 26) target = Math.min(target, 8);
          }
        }
        // ---- collision avoidance: don't rear-end the car ahead in our lane ----
        const leader = this.carAhead(c);
        if (leader) {
          const gap = leader.gap;
          const closing = c.speed - (leader.car.speed || 0);
          if (gap < 5) target = 0;
          else target = Math.min(target, Math.max(0, (gap - 6) * 1.6 + Math.max(0, closing) * -0));
        }
        c.speed += (target - c.speed) * dt * 2.4;
        if (c.speed < 0.02) c.speed = 0;
      }

      if (c.speed > 0) c.t += c.dir * c.speed * dt;
      if (c.t > h) c.t = -h;
      if (c.t < -h) c.t = h;
      const x = c.axis === 0 ? c.t : c.lane;
      const z = c.axis === 0 ? c.lane : c.t;
      c.mesh.position.set(x, 0, z);
      c.mesh.rotation.y = c.axis === 0 ? (c.dir > 0 ? 0 : Math.PI) : (c.dir > 0 ? Math.PI / 2 : -Math.PI / 2);

      // flash the lightbar
      if (c.lightbar) {
        const on = Math.floor(this.flashT * (c.emergency ? 6 : 0)) % 2 === 0;
        (c.lightbar.a.material as THREE.MeshStandardMaterial).emissiveIntensity = c.emergency ? (on ? 2.2 : 0.1) : 0.15;
        (c.lightbar.b.material as THREE.MeshStandardMaterial).emissiveIntensity = c.emergency ? (on ? 0.1 : 2.2) : 0.15;
      }
    }

    // ---- pedestrians ----
    for (const p of this.peds) {
      const dHero = Math.hypot(p.x - heroPos.x, p.z - heroPos.z);
      if (dHero < 18 && heroPos.y < 12) p.alarm = Math.max(p.alarm, 3);
      const fleeing = p.alarm > 0;
      if (fleeing) p.alarm -= dt;
      const spd = fleeing ? p.speed * 3.4 : p.speed;
      if (fleeing && dHero > 0.1) {
        const ux = (p.x - heroPos.x) / dHero, uz = (p.z - heroPos.z) / dHero;
        p.x += ux * spd * dt; p.z += uz * spd * dt;
        p.dir = Math.atan2(ux, uz);
      } else {
        const axis = Math.abs(p.homeX - Math.round(p.homeX / 78) * 78) < 12 ? 0 : 1;
        if (axis === 0) p.z += spd * dt * (Math.sin(p.phase) > 0 ? 1 : -1);
        else p.x += spd * dt * (Math.cos(p.phase) > 0 ? 1 : -1);
        p.dir = axis === 0 ? Math.PI / 2 : 0;
        if (Math.hypot(p.x - p.homeX, p.z - p.homeZ) > 60) { p.x = p.homeX; p.z = p.homeZ; }
      }
      p.phase += dt * (fleeing ? 14 : 6.5);
      p.mesh.position.set(p.x, 0, p.z);
      p.mesh.rotation.y = p.dir;
      const s = Math.sin(p.phase) * (fleeing ? 0.9 : 0.55);
      if (p.legL) p.legL.rotation.x = s;
      if (p.legR) p.legR.rotation.x = -s;
      if (p.armL) p.armL.rotation.x = -s * 0.8;
      if (p.armR) p.armR.rotation.x = s * 0.8;
    }
  }

  /** distance along the road to the next red-light stop line (or null) */
  private nextStopLine(c: Car): number | null {
    if (axisGreen(c.axis, this.lightPhase)) return null;
    // intersections along the driving axis are at road coords of the OTHER axis
    const ahead = c.dir > 0 ? Infinity : -Infinity;
    let best: number | null = null;
    for (const r of this.roads) {
      const gap = (r - c.t) * c.dir;
      if (gap > 4 && gap < (ahead === Infinity || ahead === -Infinity ? Infinity : ahead)) {
        // this road only matters if it crosses our lane — lanes always cross
        best = r - 6 * c.dir;
        break; // roads are sorted ascending; first match in direction is nearest
      }
    }
    return best;
  }

  /** nearest cross-road (perpendicular intersection) 12–120 m ahead, or null */
  private nextCrossRoad(c: Car): number | null {
    let best: number | null = null;
    let bd = 1e9;
    for (const r of this.roads) {
      const gap = (r - c.t) * c.dir;
      if (gap > 12 && gap < 120 && gap < bd) { bd = gap; best = r; }
    }
    return best;
  }

  /** closest vehicle ahead in the same lane (same road + direction) */
  private carAhead(c: Car): { car: Car; gap: number } | null {
    let best: { car: Car; gap: number } | null = null;
    for (const o of this.cars) {
      if (o === c) continue;
      if (o.axis !== c.axis || o.dir !== c.dir) continue;
      if (Math.abs(o.lane - c.lane) > 1) continue;
      const gap = (o.t - c.t) * c.dir;
      if (gap > 0 && (!best || gap < best.gap)) best = { car: o, gap };
    }
    return best;
  }

  private nearestRoad(v: number): number {
    let best = this.roads[0];
    let bd = 1e9;
    for (const r of this.roads) {
      const d = Math.abs(v - r);
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
}

// traffic-light clock — the engine ticks it and feeds the phase to traffic + street signals
let lightClock = 0;
export function tickLightClock(dt: number): number {
  lightClock += dt;
  return lightClock;
}
