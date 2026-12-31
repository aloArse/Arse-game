// ---------- Persistent game settings (localStorage-backed, pub/sub) ----------

export type Quality = "auto" | "low" | "medium" | "high" | "ultra";

export interface Settings {
  master: number;      // 0..1
  sfx: number;         // 0..1
  music: number;       // 0..1
  quality: Quality;
  shake: boolean;      // camera shake
  showFps: boolean;
  loadout: string[];   // ability ids for the on-screen cluster (max 6)
  skin: string;        // active skin id
  sensMove: number;    // left-stick sensitivity 0.5..1.6
  sensFlight: number;  // right flight-pad sensitivity 0.5..1.6
  autoAim: boolean;    // magnetism toward the nearest enemy
  hudScale: number;    // 0.8..1.2 HUD element scale
}

export const DEFAULT_LOADOUT = ["strike", "blast", "dash", "slam", "cyclone", "bolt"];

const DEFAULTS: Settings = {
  master: 0.85,
  sfx: 1,
  music: 0.55,
  quality: "auto",
  shake: true,
  showFps: false,
  loadout: [...DEFAULT_LOADOUT],
  skin: "classic",
  sensMove: 1,
  sensFlight: 1,
  autoAim: true,
  hudScale: 1,
};

const KEY = "arse.settings.v1";

function clampRange(v: unknown, d: number, lo: number, hi: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(hi, Math.max(lo, n));
}

function clamp01(v: unknown, d: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(1, Math.max(0, n));
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const p = JSON.parse(raw) as Partial<Settings>;
    const q: Quality = p.quality === "auto" || p.quality === "low" || p.quality === "medium" || p.quality === "high" || p.quality === "ultra" ? p.quality : "auto";
    // one-time migration: the old default "high" was never an explicit
    // choice — move it to the new adaptive default
    let out: Quality = q;
    if (out === "high") {
      try {
        if (!localStorage.getItem("arse.autoq.v1")) { out = "auto"; localStorage.setItem("arse.autoq.v1", "1"); }
      } catch { /* private mode */ }
    }
    const loadout = Array.isArray(p.loadout)
      ? p.loadout.filter((x) => typeof x === "string").slice(0, 6)
      : [];
    return {
      master: clamp01(p.master, DEFAULTS.master),
      sfx: clamp01(p.sfx, DEFAULTS.sfx),
      music: clamp01(p.music, DEFAULTS.music),
      quality: out,
      shake: p.shake !== false,
      showFps: p.showFps === true,
      loadout: loadout.length ? loadout : [...DEFAULT_LOADOUT],
      skin: typeof p.skin === "string" ? p.skin : "classic",
      sensMove: clampRange(p.sensMove, DEFAULTS.sensMove, 0.5, 1.6),
      sensFlight: clampRange(p.sensFlight, DEFAULTS.sensFlight, 0.5, 1.6),
      autoAim: p.autoAim !== false,
      hudScale: clampRange(p.hudScale, DEFAULTS.hudScale, 0.8, 1.2),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

type Listener = (s: Settings) => void;

class SettingsStore {
  private s: Settings = typeof localStorage !== "undefined" ? load() : { ...DEFAULTS };
  private ls = new Set<Listener>();

  get(): Settings { return this.s; }

  set(patch: Partial<Settings>): void {
    this.s = { ...this.s, ...patch };
    if (this.s.loadout.length > 6) this.s.loadout = this.s.loadout.slice(0, 6);
    try { localStorage.setItem(KEY, JSON.stringify(this.s)); } catch { /* private mode */ }
    for (const l of this.ls) l(this.s);
  }

  reset(): void { this.set({ ...DEFAULTS }); }

  subscribe(fn: Listener): () => void {
    this.ls.add(fn);
    return () => this.ls.delete(fn);
  }
}

export const settings = new SettingsStore();

/** quality → renderer tuning */
export function qualityProfile(q: Quality): {
  pixelRatio: number; bloom: boolean; particle: number; clouds: number; traffic: number; shadows: boolean;
} {
  switch (q) {
    case "low":
      return { pixelRatio: 1, bloom: false, particle: 0.45, clouds: 0.4, traffic: 0.35, shadows: false };
    case "medium":
      return { pixelRatio: 1.35, bloom: true, particle: 0.75, clouds: 0.7, traffic: 0.6, shadows: false };
    case "ultra":
      return { pixelRatio: 2.5, bloom: true, particle: 1.3, clouds: 1.2, traffic: 1.25, shadows: true };
    case "auto":
      // placeholder until the boot probe resolves a tier; slightly conservative
      return { pixelRatio: 1.6, bloom: true, particle: 1, clouds: 1, traffic: 1, shadows: true };
    default:
      return { pixelRatio: 2, bloom: true, particle: 1, clouds: 1, traffic: 1, shadows: true };
  }
}
