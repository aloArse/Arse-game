// ==================== Street furniture & props ====================
// Lamps (glow at night), traffic signals synced to the light cycle,
// benches, hydrants, trash cans, bus stops, billboards with procedural
// ads, and swaying park trees. All instanced or pooled for mobile.

import * as THREE from "three";

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();

/** orange/white striped construction barrier texture */
function barrierTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ff7a1e";
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = "#f2f2f2";
  for (let x = -20; x < 140; x += 32) {
    g.beginPath();
    g.moveTo(x, 0); g.lineTo(x + 18, 0); g.lineTo(x + 38, 64); g.lineTo(x + 20, 64);
    g.closePath(); g.fill();
  }
  g.fillStyle = "rgba(20,24,32,0.25)";
  g.fillRect(0, 50, 128, 6);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** street name plate texture (Persian) */
function streetNameTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 72;
  const g = c.getContext("2d")!;
  g.fillStyle = "#0f6b3a";
  g.fillRect(0, 0, 256, 72);
  g.strokeStyle = "#f2f2f2";
  g.lineWidth = 4;
  g.strokeRect(6, 6, 244, 60);
  g.fillStyle = "#f2f2f2";
  g.font = "bold 30px Tahoma, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("خیابان آرس", 128, 30);
  g.font = "bold 20px Tahoma, sans-serif";
  g.fillText("بلوار شهاب ↔", 128, 54);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------- procedural billboard ads ---------- */
const AD_STYLES = 6;
function adTexture(i: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 128;
  const g = c.getContext("2d")!;
  const palettes: [string, string, string][] = [
    ["#0c1230", "#2ee6ff", "#ffd23f"],
    ["#1c0a2a", "#c47fd0", "#f2c14e"],
    ["#30100c", "#ff7a3c", "#ffd23f"],
    ["#0c2a18", "#41e8a0", "#9fd8ff"],
    ["#2a0c14", "#ff5f6e", "#ffe9b8"],
    ["#101424", "#8ab6ff", "#ffffff"],
  ];
  const [bg, c1, c2] = palettes[i % palettes.length];
  g.fillStyle = bg; g.fillRect(0, 0, 256, 128);
  g.fillStyle = c1;
  g.fillRect(0, 0, 256, 8);
  g.fillRect(0, 120, 256, 8);
  // geometric brand shapes
  for (let k = 0; k < 4; k++) {
    g.fillStyle = k % 2 ? c2 : c1;
    g.globalAlpha = 0.5 + Math.random() * 0.4;
    if (i % 3 === 0) g.fillRect(20 + k * 60, 24 + Math.random() * 20, 40, 70 - Math.random() * 30);
    else if (i % 3 === 1) { g.beginPath(); g.arc(48 + k * 56, 64, 14 + Math.random() * 18, 0, 7); g.fill(); }
    else g.fillRect(30 + k * 56, 40, 26, 46);
  }
  g.globalAlpha = 1;
  // fake brand text
  g.font = "bold 26px monospace";
  g.fillStyle = "#ffffff";
  g.fillText(["آرس", "METRO", "NOVA", "SKY+", "ORBIT", "ZERO"][i % 6], 20, 110);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Street {
  group = new THREE.Group();
  /** night 0..1 → lamp glow + signal brightness */
  private lampMats: THREE.MeshStandardMaterial[] = [];
  private signalLamps: { red: THREE.Mesh; green: THREE.Mesh }[] = [];
  private trees: { group: THREE.Group; phase: number }[] = [];
  private ads: THREE.Mesh[] = [];
  private poolMats: THREE.MeshBasicMaterial[] = [];
  /** public counts for QA/tests */
  counts = { bikes: 0, flowerBeds: 0, flowers: 0, grass: 0, cones: 0, barriers: 0, fences: 0, streetSigns: 0, lampPools: 0 };

  constructor(scene: THREE.Scene, quality: number, cityHalf: number, cell: number) {
    const roads: number[] = [];
    for (let r = -cityHalf + cell / 2; r <= cityHalf; r += cell) roads.push(r);

    // ---- shared materials ----
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x33383f, roughness: 0.6, metalness: 0.5 });
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff0c0, emissive: 0xffdf9a, emissiveIntensity: 0.0, roughness: 0.3,
    });
    this.lampMats.push(bulbMat);

    // ---- street lamps (instanced pole + glowing bulb) ----
    const q = clamp(quality, 0.4, 1.25);
    const lampGeo = new THREE.CylinderGeometry(0.12, 0.16, 9, 6);
    const armGeo = new THREE.BoxGeometry(1.8, 0.14, 0.14);
    const bulbGeo = new THREE.SphereGeometry(0.32, 8, 6);
    const nLamps = Math.round(60 * q);
    const lampPoles = new THREE.InstancedMesh(lampGeo, poleMat, nLamps);
    const lampArms = new THREE.InstancedMesh(armGeo, poleMat, nLamps);
    const lampBulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, nLamps);
    const m = new THREE.Matrix4();
    const q4 = new THREE.Quaternion();
    const lampPos: { x: number; z: number }[] = [];
    for (let i = 0; i < nLamps; i++) {
      const ri = Math.floor(Math.random() * roads.length);
      const road = roads[ri];
      const along = (Math.random() - 0.5) * cityHalf * 1.8;
      const side = Math.random() > 0.5 ? 8.5 : -8.5;
      const x = Math.random() > 0.5 ? road + side : along;
      const z = x === road + side ? along : road + side;
      m.compose(new THREE.Vector3(x, 4.5, z), q4, new THREE.Vector3(1, 1, 1));
      lampPoles.setMatrixAt(i, m);
      const ax = x + (x === road + side ? 0 : 1.0), az = z + (x === road + side ? 1.0 : 0);
      m.compose(new THREE.Vector3(ax, 8.9, az), q4, new THREE.Vector3(1, 1, 1));
      lampArms.setMatrixAt(i, m);
      m.compose(new THREE.Vector3(ax, 8.55, az), q4, new THREE.Vector3(1, 1, 1));
      lampBulbs.setMatrixAt(i, m);
      lampPos.push({ x: ax, z: az });
    }
    this.group.add(lampPoles, lampArms, lampBulbs);

    // ---- traffic signals at a subset of intersections ----
    const nSig = Math.round(24 * q);
    const sigHeadMat = new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.7 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff2222, emissiveIntensity: 0.15 });
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x003300, emissive: 0x22ff44, emissiveIntensity: 0.15 });
    const poleGeo2 = new THREE.CylinderGeometry(0.1, 0.13, 6, 6);
    const headGeo = new THREE.BoxGeometry(0.5, 1.1, 0.3);
    for (let i = 0; i < nSig; i++) {
      const a = roads[Math.floor(Math.random() * roads.length)];
      const b = roads[Math.floor(Math.random() * roads.length)];
      const corner = Math.random() > 0.5 ? 10.5 : -10.5;
      const g = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo2, poleMat);
      pole.position.y = 3;
      g.add(pole);
      // one head per axis
      for (const rot of [0, Math.PI / 2]) {
        const head = new THREE.Mesh(headGeo, sigHeadMat);
        head.position.set(0, 5.6, 0);
        head.rotation.y = rot;
        g.add(head);
        const red = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), redMat);
        red.position.set(0, 5.9, 0.18);
        const green = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), greenMat);
        green.position.set(0, 5.3, 0.18);
        g.add(red, green);
        this.signalLamps.push({ red, green });
      }
      g.position.set(a + corner, 0, b + corner * (Math.random() > 0.5 ? 1 : -1));
      this.group.add(g);
    }

    // ---- hydrants, trash cans, benches ----
    const hydGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.85, 8);
    const hydMat = new THREE.MeshStandardMaterial({ color: 0xc22a1e, roughness: 0.5, metalness: 0.3 });
    const canGeo = new THREE.CylinderGeometry(0.34, 0.28, 0.9, 8);
    const canMat = new THREE.MeshStandardMaterial({ color: 0x2e3a2e, roughness: 0.8, metalness: 0.2 });
    const benchGeo = new THREE.BoxGeometry(1.8, 0.12, 0.5);
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 0.85 });
    const nEach = Math.round(26 * q);
    for (let i = 0; i < nEach; i++) {
      // hydrant
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.8;
      const side = 10.8 * (Math.random() > 0.5 ? 1 : -1);
      const hyd = new THREE.Mesh(hydGeo, hydMat);
      hyd.position.set(along, 0.42, road + side);
      this.group.add(hyd);
      // trash can
      const road2 = roads[Math.floor(Math.random() * roads.length)];
      const along2 = (Math.random() - 0.5) * cityHalf * 1.8;
      const can = new THREE.Mesh(canGeo, canMat);
      can.position.set(road2 + 10.2 * (Math.random() > 0.5 ? 1 : -1), 0.45, along2);
      this.group.add(can);
      // bench
      const road3 = roads[Math.floor(Math.random() * roads.length)];
      const along3 = (Math.random() - 0.5) * cityHalf * 1.8;
      const bench = new THREE.Mesh(benchGeo, benchMat);
      bench.position.set(road3 + 11.5 * (Math.random() > 0.5 ? 1 : -1), 0.55, along3);
      bench.rotation.y = Math.random() * Math.PI;
      this.group.add(bench);
    }

    // ---- bus stops (shelter: glass box + roof) ----
    const nStops = Math.round(8 * q);
    const shelterMat = new THREE.MeshStandardMaterial({
      color: 0x9fd8ff, transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.4,
    });
    for (let i = 0; i < nStops; i++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.6;
      const side = 11.8 * (Math.random() > 0.5 ? 1 : -1);
      const g = new THREE.Group();
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.15, 2.4, 4), shelterMat);
      glass.position.y = 1.3;
      g.add(glass);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 4.4), new THREE.MeshStandardMaterial({ color: 0x33383f, metalness: 0.5, roughness: 0.5 }));
      roof.position.y = 2.6;
      g.add(roof);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 3.6), benchMat);
      seat.position.set(0.5, 0.6, 0);
      g.add(seat);
      g.position.set(road + side, 0, along);
      g.rotation.y = side > 0 ? 0 : Math.PI;
      this.group.add(g);
    }

    // ---- billboards on rooftops + roadside ----
    const nAds = Math.round(10 * q);
    for (let i = 0; i < nAds; i++) {
      const tex = adTexture(i % AD_STYLES);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.55,
        roughness: 0.6, side: THREE.DoubleSide,
      });
      const w = 10 + Math.random() * 8;
      const hgt = w * 0.5;
      const bb = new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), mat);
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.7;
      const y = 6 + Math.random() * 10;
      bb.position.set(road + 13 * (Math.random() > 0.5 ? 1 : -1), y, along);
      bb.rotation.y = Math.random() > 0.5 ? 0 : Math.PI / 2;
      // simple frame posts
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, y, 6), poleMat);
      post.position.set(bb.position.x, y / 2, bb.position.z + 0.1);
      this.group.add(bb, post);
      this.ads.push(bb);
    }

    // ---- park trees (trunk + 2 blobs), sway in the wind ----
    const nTrees = Math.round(42 * q);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a4028, roughness: 0.95 });
    const leafMats = [0x2e6a30, 0x3a7a38, 0x27602c, 0x487a2a].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 }));
    for (let i = 0; i < nTrees; i++) {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6), trunkMat);
      trunk.position.y = 1.6;
      g.add(trunk);
      const lm = leafMats[i % leafMats.length];
      const s = 1.6 + Math.random() * 1.1;
      const blob1 = new THREE.Mesh(new THREE.SphereGeometry(s, 7, 6), lm);
      blob1.position.y = 3.4 + s * 0.4;
      g.add(blob1);
      if (Math.random() > 0.5) {
        const blob2 = new THREE.Mesh(new THREE.SphereGeometry(s * 0.7, 6, 5), lm);
        blob2.position.set(s * 0.5, 3.1 + s * 0.4, s * 0.3);
        g.add(blob2);
      }
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.8;
      g.position.set(road + 12.6 * (Math.random() > 0.5 ? 1 : -1), 0, along);
      this.group.add(g);
      this.trees.push({ group: g, phase: Math.random() * 9 });
    }

    // ---- flower beds: dark planter + colored blooms (instanced, per-instance color) ----
    const nBeds = Math.round(22 * q);
    const bedGeo = new THREE.BoxGeometry(1.9, 0.42, 0.95);
    const bedMat = new THREE.MeshStandardMaterial({ color: 0x4a3a30, roughness: 0.9 });
    const beds = new THREE.InstancedMesh(bedGeo, bedMat, nBeds);
    const bloomGeo = new THREE.SphereGeometry(0.15, 6, 5);
    const bloomMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
    const blooms = new THREE.InstancedMesh(bloomGeo, bloomMat, nBeds * 3);
    const bloomCol = new THREE.Color();
    const FLOWER_COLORS = [0xff5f6e, 0xffd23f, 0xff9a3c, 0xe86ab0, 0xf2f2f2, 0xb04fd9];
    for (let i = 0; i < nBeds; i++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.7;
      const side = 11.2 * (Math.random() > 0.5 ? 1 : -1);
      const bx = Math.random() > 0.5 ? road + side : along;
      const bz = bx === road + side ? along : road + side;
      m.compose(new THREE.Vector3(bx, 0.21, bz), q4, new THREE.Vector3(1, 1, 1));
      beds.setMatrixAt(i, m);
      for (let f = 0; f < 3; f++) {
        m.compose(
          new THREE.Vector3(bx + (f - 1) * 0.55, 0.48, bz + (Math.random() - 0.5) * 0.4),
          q4, new THREE.Vector3(1, 0.8 + Math.random() * 0.5, 1),
        );
        blooms.setMatrixAt(i * 3 + f, m);
        bloomCol.setHex(FLOWER_COLORS[Math.floor(Math.random() * FLOWER_COLORS.length)]);
        blooms.setColorAt(i * 3 + f, bloomCol);
      }
      this.counts.flowerBeds++; this.counts.flowers += 3;
    }
    this.group.add(beds, blooms);

    // ---- grass patches near the tree line ----
    const nGrass = Math.round(40 * q);
    const grassGeo = new THREE.CircleGeometry(1.7, 8);
    const grassMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
    const grass = new THREE.InstancedMesh(grassGeo, grassMat, nGrass);
    for (let i = 0; i < nGrass; i++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.7;
      const side = 12.4 * (Math.random() > 0.5 ? 1 : -1);
      const onX = Math.random() > 0.5;
      const gx = onX ? along : road + side + rand(-2, 2);
      const gz = onX ? road + side + rand(-2, 2) : along;
      const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.random() * Math.PI));
      m.compose(new THREE.Vector3(gx, 0.04, gz), rot, new THREE.Vector3(1, 1, 1));
      grass.setMatrixAt(i, m);
      bloomCol.setHSL(0.29 + Math.random() * 0.05, 0.5 + Math.random() * 0.25, 0.28 + Math.random() * 0.14);
      grass.setColorAt(i, bloomCol);
      this.counts.grass++;
    }
    this.group.add(grass);

    // ---- parked bicycles leaning near the curb ----
    const nBikes = Math.round(18 * q);
    const frameColors = [0xc22a1e, 0x2277cc, 0x2a2a2e, 0xe8c22a, 0x3a9a48];
    for (let i = 0; i < nBikes; i++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.6;
      const side = 10.6 * (Math.random() > 0.5 ? 1 : -1);
      const g = new THREE.Group();
      const fm = new THREE.MeshStandardMaterial({ color: frameColors[i % frameColors.length], roughness: 0.4, metalness: 0.5 });
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.08, 0.08), fm);
      frame.position.y = 0.62;
      frame.rotation.z = 0.28; // top tube slope
      g.add(frame);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), fm);
      post.position.set(-0.5, 0.5, 0);
      g.add(post);
      const wgeo3 = new THREE.TorusGeometry(0.33, 0.045, 6, 14);
      for (const wx of [0.48, -0.48]) {
        const w = new THREE.Mesh(wgeo3, new THREE.MeshStandardMaterial({ color: 0x1a1a20, roughness: 0.9 }));
        w.position.set(wx, 0.34, 0);
        w.rotation.y = Math.PI / 2;
        g.add(w);
      }
      const bars = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.34, 0.5), fm);
      bars.position.set(0.5, 0.82, 0);
      g.add(bars);
      g.position.set(Math.random() > 0.5 ? road + side : along, 0, Math.random() > 0.5 ? along : road + side);
      g.rotation.y = Math.random() * Math.PI * 2;
      g.rotation.z = 0.12; // leaning against the lamp post
      this.group.add(g);
      this.counts.bikes++;
    }

    // ---- construction sites: cones + barriers + fence panels ----
    const nSites = Math.round(5 * q);
    const coneGeo = new THREE.ConeGeometry(0.32, 0.75, 8);
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xff7a1e, roughness: 0.6 });
    const cones = new THREE.InstancedMesh(coneGeo, coneMat, nSites * 6);
    const barGeo = new THREE.BoxGeometry(2.3, 0.95, 0.22);
    const barMat = new THREE.MeshStandardMaterial({ map: barrierTexture(), roughness: 0.7 });
    const barriers = new THREE.InstancedMesh(barGeo, barMat, nSites * 2);
    const fenceGeo = new THREE.BoxGeometry(3.1, 1.85, 0.07);
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0x9aa4ae, roughness: 0.5, metalness: 0.4, transparent: true, opacity: 0.55 });
    const fences = new THREE.InstancedMesh(fenceGeo, fenceMat, nSites * 4);
    let ci = 0, bi2 = 0, fi = 0;
    for (let i = 0; i < nSites; i++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      const along = (Math.random() - 0.5) * cityHalf * 1.4;
      const side = Math.random() > 0.5 ? 6.8 : -6.8; // on the road edge
      const sx = Math.random() > 0.5 ? road + side : along;
      const sz = sx === road + side ? along : road + side;
      const alongX = sx === along;
      for (let k = 0; k < 6; k++) {
        const off = (k - 2.5) * 2.2;
        m.compose(
          new THREE.Vector3(alongX ? sx + off : sx, 0.38, alongX ? sz : sz + off),
          q4, new THREE.Vector3(1, 1, 1),
        );
        cones.setMatrixAt(ci++, m);
      }
      for (let k = 0; k < 2; k++) {
        const off = (k - 0.5) * 5;
        _e.set(0, alongX ? 0 : Math.PI / 2, 0);
        _q.setFromEuler(_e);
        m.compose(new THREE.Vector3(alongX ? sx + off : sx + 1.2, 0.6, alongX ? sz + 1.2 : sz + off), _q, new THREE.Vector3(1, 1, 1));
        barriers.setMatrixAt(bi2++, m);
      }
      for (let k = 0; k < 4; k++) {
        const off = (k - 1.5) * 3.2;
        _e.set(0, alongX ? 0 : Math.PI / 2, 0);
        _q.setFromEuler(_e);
        m.compose(new THREE.Vector3(alongX ? sx + off : sx - 2.6, 0.95, alongX ? sz - 2.6 : sz + off), _q, new THREE.Vector3(1, 1, 1));
        fences.setMatrixAt(fi++, m);
      }
    }
    this.group.add(cones, barriers, fences);
    this.counts.cones = ci; this.counts.barriers = bi2; this.counts.fences = fi;

    // ---- street name signs at intersections ----
    const nSS = Math.round(16 * q);
    const sspGeo = new THREE.CylinderGeometry(0.06, 0.08, 2.7, 6);
    const sspoles = new THREE.InstancedMesh(sspGeo, poleMat, nSS);
    const ssnTex = streetNameTexture();
    const ssnMat = new THREE.MeshStandardMaterial({ map: ssnTex, roughness: 0.6, side: THREE.DoubleSide });
    const ssnGeo = new THREE.BoxGeometry(1.55, 0.42, 0.07);
    const ssigns = new THREE.InstancedMesh(ssnGeo, ssnMat, nSS * 2);
    let ssi = 0;
    for (let i = 0; i < nSS; i++) {
      const a = roads[Math.floor(Math.random() * roads.length)];
      const b2 = roads[Math.floor(Math.random() * roads.length)];
      const corner = 10.9 * (Math.random() > 0.5 ? 1 : -1);
      const px = a + corner, pz = b2 + corner * (Math.random() > 0.5 ? 1 : -1);
      m.compose(new THREE.Vector3(px, 1.35, pz), q4, new THREE.Vector3(1, 1, 1));
      sspoles.setMatrixAt(i, m);
      for (const ry of [0, Math.PI / 2]) {
        _e.set(0, ry, 0);
        _q.setFromEuler(_e);
        m.compose(new THREE.Vector3(px, 2.55, pz), _q, new THREE.Vector3(1, 1, 1));
        ssigns.setMatrixAt(ssi++, m);
      }
    }
    this.group.add(sspoles, ssigns);
    this.counts.streetSigns = nSS;

    // ---- night light pools under the street lamps ----
    const poolGeo = new THREE.CircleGeometry(3.9, 12);
    const poolMat = new THREE.MeshBasicMaterial({
      color: 0xffdf9a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.poolMats.push(poolMat);
    const pools = new THREE.InstancedMesh(poolGeo, poolMat, nLamps);
    for (let i = 0; i < lampPos.length; i++) {
      const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
      m.compose(new THREE.Vector3(lampPos[i].x, 0.06, lampPos[i].z), rot, new THREE.Vector3(1, 1, 1));
      pools.setMatrixAt(i, m);
    }
    this.group.add(pools);
    this.counts.lampPools = lampPos.length;

    scene.add(this.group);
  }

  /** engine feeds night (0..1) + traffic-light phase each frame */
  setConditions(night: number, phase: number): void {
    const glow = clamp(night, 0, 1);
    for (const lm of this.lampMats) lm.emissiveIntensity = 0.1 + glow * 2.4;
    for (const pm of this.poolMats) pm.opacity = glow * 0.17;
    for (const ad of this.ads) {
      const mat = ad.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 0.18 + glow * 0.75;
    }
    // phase 0/1 = X axis green → Z signals red; 2/3 = Z green
    const xGreen = phase === 0 || phase === 1;
    for (let i = 0; i < this.signalLamps.length; i++) {
      const sig = this.signalLamps[i];
      const isX = i % 2 === 0; // heads were added per axis in pairs
      const green = isX ? xGreen : !xGreen;
      (sig.green.material as THREE.MeshStandardMaterial).emissiveIntensity = green ? 1.8 : 0.1;
      (sig.red.material as THREE.MeshStandardMaterial).emissiveIntensity = green ? 0.1 : 1.8;
    }
  }

  /** wind sway (0..1) for trees */
  update(dt: number, wind: number): void {
    if (wind <= 0.01) return;
    const t = performance.now() / 1000;
    for (const tr of this.trees) {
      tr.group.rotation.z = Math.sin(t * 0.9 + tr.phase) * 0.035 * wind;
      tr.group.rotation.x = Math.cos(t * 0.7 + tr.phase) * 0.025 * wind;
    }
    void dt;
  }
}
