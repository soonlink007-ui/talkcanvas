// Compact whole-picture write-backs.
//
// Muse generates a picture in chat, then has to hand it to the board.
// Handing over the editable document item by item (1024 pixel cells with
// a colour each, every stroke point, every voxel, every mesh number)
// is many kilobytes of model output: slow, and a 32x32 pixel picture
// twice blew the output limit and never arrived. These expanders take
// the same picture in a few hundred bytes — a palette plus one string
// per row, SVG-style path strings, box ranges and per-layer rows,
// parametric 3D primitives — and expand it on the server into exactly
// the document the board already opens. Nothing here touches the
// database; actions.ts owns saving, folders and opening the result.

import { z } from "@hatch/space-sdk";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** A colour the board can paint, or a clear error naming where. */
export function checkedColor(value: string, label: string): string {
  if (!COLOR_RE.test(value)) {
    throw new Error(`${label} colour must be #rrggbb (such as #3aa655); it is "${value}"`);
  }
  return value.toLowerCase();
}

const uid = () => Math.random().toString(36).slice(2, 9);
const round1 = (v: number) => Math.round(v * 10) / 10;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

// ---------------------------------------------------------------- Pixel 2D

export const pixelPaletteSchema = z.record(z.string().max(8), z.string().max(20));
export const pixelRowsSchema = z.union([
  z.array(z.string().max(256)).max(256),
  z.string().max(70_000),
]);

/** Rows of single characters + a palette, expanded to size*size cells.
 *  '.' and any character the palette does not define are transparent. */
export function expandPixelArt(
  size: number,
  palette: Record<string, string>,
  rowsInput: string[] | string,
): { cells: (string | null)[]; painted: number } {
  const colors = new Map<string, string>();
  for (const [key, value] of Object.entries(palette)) {
    if ([...key].length !== 1) {
      throw new Error(`palette keys must be a single character (such as "G"); "${key}" is not`);
    }
    colors.set(key, checkedColor(value, `palette "${key}"`));
  }
  let rows = typeof rowsInput === "string" ? rowsInput.split(/\r?\n/) : [...rowsInput];
  // A leading/trailing newline in the one-string form is punctuation,
  // not a row of the picture.
  while (rows.length && rows[0] === "") rows.shift();
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  if (rows.length !== size) {
    throw new Error(`rows must be exactly ${size} lines (size=${size}); it has ${rows.length}`);
  }
  const cells: (string | null)[] = [];
  let painted = 0;
  rows.forEach((row, y) => {
    const chars = [...row];
    if (chars.length !== size) {
      throw new Error(`rows line ${y + 1} must be exactly ${size} characters; it has ${chars.length}: "${row}"`);
    }
    for (const ch of chars) {
      const color = ch === "." ? null : colors.get(ch) ?? null;
      if (color) painted++;
      cells.push(color);
    }
  });
  return { cells, painted };
}

/** The one-frame, one-layer pixel document the board opens, top-level
 *  cells identical to the layer's. */
export function pixelDocument(size: number, cells: (string | null)[]): string {
  return JSON.stringify({
    kind: "pixel",
    size,
    cells,
    frames: [{ id: uid(), layers: [{ id: uid(), name: "Layer 1", visible: true, cells }] }],
    frameIndex: 0,
    layerIndex: 0,
  });
}

// ------------------------------------------------------------------- Sketch

const ptSchema = z.union([
  z.tuple([z.number(), z.number()]),
  z.object({ x: z.number(), y: z.number() }),
]);
type PtInput = z.infer<typeof ptSchema>;
type Pt = { x: number; y: number };
const toPt = (p: PtInput): Pt =>
  Array.isArray(p) ? { x: round1(p[0]), y: round1(p[1]) } : { x: round1(p.x), y: round1(p.y) };

const colorField = z.string().max(20);
const widthField = z.number().min(0.5).max(300).optional();

export const compactShapeSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("path"), d: z.string().min(1).max(30_000), color: colorField, w: widthField, fill: z.boolean().optional() }),
  z.object({ t: z.literal("eraser"), d: z.string().min(1).max(30_000), w: widthField }),
  z.object({ t: z.literal("points"), pts: z.array(ptSchema).min(1).max(3000), color: colorField, w: widthField, fill: z.boolean().optional(), closed: z.boolean().optional() }),
  z.object({ t: z.literal("line"), a: ptSchema, b: ptSchema, color: colorField, w: widthField }),
  z.object({ t: z.literal("arrow"), a: ptSchema, b: ptSchema, color: colorField, w: widthField }),
  z.object({ t: z.literal("rect"), a: ptSchema, b: ptSchema, color: colorField, w: widthField, fill: z.boolean().optional() }),
  z.object({ t: z.literal("ellipse"), a: ptSchema, b: ptSchema, color: colorField, w: widthField, fill: z.boolean().optional() }),
  z.object({ t: z.literal("circle"), at: ptSchema, r: z.number().positive().max(3000), color: colorField, w: widthField, fill: z.boolean().optional() }),
  z.object({ t: z.literal("curve"), a: ptSchema, c: ptSchema, b: ptSchema, color: colorField, w: widthField }),
  z.object({ t: z.literal("text"), at: ptSchema, text: z.string().min(1).max(500), color: colorField, size: z.number().min(8).max(600).optional() }),
]);
export type CompactShape = z.infer<typeof compactShapeSchema>;

/** One SVG-path-subset string (M L H V C S Q T Z, absolute or relative)
 *  sampled into polylines, one per subpath. Curves are sampled on the
 *  server, so a smooth outline costs a handful of control points in
 *  the call instead of hundreds of stroke points. */
function parsePath(d: string, label: string): Pt[][] {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const rest = d.replace(/[MmLlHhVvCcSsQqTtZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g, "");
  if (/[^\s,]/.test(rest)) {
    throw new Error(`${label} path has unrecognised characters "${rest.replace(/[\s,]/g, "").slice(0, 12)}"; only M L H V C S Q T Z and numeric coordinates are supported`);
  }
  const subpaths: Pt[][] = [];
  let path: Pt[] = [];
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  const prev: { cubic: Pt | null; quad: Pt | null } = { cubic: null, quad: null };
  let i = 0;
  const isCmd = (t: string | undefined): t is string => t !== undefined && /^[A-Za-z]$/.test(t);
  const num = (): number => {
    const t = tokens[i];
    if (t === undefined || isCmd(t)) throw new Error(`${label} path is short of coordinates: numbers after a command are missing; check "${d.slice(0, 60)}"`);
    i++;
    const v = Number(t);
    if (!Number.isFinite(v) || Math.abs(v) > 6000) throw new Error(`${label} path coordinate "${t}" is outside the paper`);
    return v;
  };
  const push = (p: Pt) => {
    cur = { x: round1(p.x), y: round1(p.y) };
    const last = path[path.length - 1];
    if (!last || last.x !== cur.x || last.y !== cur.y) path.push(cur);
  };
  const begin = (p: Pt) => {
    if (path.length) subpaths.push(path);
    path = [];
    start = { x: round1(p.x), y: round1(p.y) };
    push(p);
  };
  const sampleCubic = (c1: Pt, c2: Pt, end: Pt) => {
    const from = cur;
    const rough = Math.hypot(c1.x - from.x, c1.y - from.y)
      + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(end.x - c2.x, end.y - c2.y);
    const steps = Math.min(40, Math.max(4, Math.round(rough / 14)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      push({
        x: u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * end.x,
        y: u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * end.y,
      });
    }
    prev.cubic = c2;
    prev.quad = null;
  };
  const sampleQuad = (c: Pt, end: Pt) => {
    const from = cur;
    const rough = Math.hypot(c.x - from.x, c.y - from.y) + Math.hypot(end.x - c.x, end.y - c.y);
    const steps = Math.min(32, Math.max(4, Math.round(rough / 14)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      push({ x: u * u * from.x + 2 * u * t * c.x + t * t * end.x, y: u * u * from.y + 2 * u * t * c.y + t * t * end.y });
    }
    prev.quad = c;
    prev.cubic = null;
  };
  let cmd = "";
  while (i < tokens.length) {
    const t = tokens[i];
    if (isCmd(t)) {
      cmd = t;
      i++;
      if (cmd === "Z" || cmd === "z") {
        if (path.length) push(start);
        prev.cubic = prev.quad = null;
        cmd = "";
        continue;
      }
    } else if (!cmd) {
      throw new Error(`${label} path must start with a command letter (such as M 100 200 L 300 200); it starts "${d.slice(0, 40)}"`);
    }
    const rel = cmd === cmd.toLowerCase();
    const at = (x: number, y: number): Pt => (rel ? { x: cur.x + x, y: cur.y + y } : { x, y });
    switch (cmd.toUpperCase()) {
      case "M": {
        begin(at(num(), num()));
        prev.cubic = prev.quad = null;
        cmd = rel ? "l" : "L"; // further pairs after M are implicit lines
        break;
      }
      case "L":
        push(at(num(), num()));
        prev.cubic = prev.quad = null;
        break;
      case "H": {
        const x = num();
        push({ x: rel ? cur.x + x : x, y: cur.y });
        prev.cubic = prev.quad = null;
        break;
      }
      case "V": {
        const y = num();
        push({ x: cur.x, y: rel ? cur.y + y : y });
        prev.cubic = prev.quad = null;
        break;
      }
      case "C": {
        const c1 = at(num(), num());
        const c2 = at(num(), num());
        sampleCubic(c1, c2, at(num(), num()));
        break;
      }
      case "S": {
        const c1 = prev.cubic ? { x: 2 * cur.x - prev.cubic.x, y: 2 * cur.y - prev.cubic.y } : { ...cur };
        const c2 = at(num(), num());
        sampleCubic(c1, c2, at(num(), num()));
        break;
      }
      case "Q": {
        const c = at(num(), num());
        sampleQuad(c, at(num(), num()));
        break;
      }
      case "T": {
        const c = prev.quad ? { x: 2 * cur.x - prev.quad.x, y: 2 * cur.y - prev.quad.y } : { ...cur };
        sampleQuad(c, at(num(), num()));
        break;
      }
      default:
        throw new Error(`${label} path command "${cmd}" is not supported; only M L H V C S Q T Z`);
    }
  }
  if (path.length) subpaths.push(path);
  const usable = subpaths.filter((p) => p.length >= 1);
  if (!usable.length) throw new Error(`${label} path draws no points`);
  return usable;
}

/** Compact shapes expanded to the board's own shape objects, seq
 *  stamped from seqStart so undo still takes the real last stroke. */
export function expandSketchShapes(inputs: CompactShape[], seqStart: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let seq = seqStart;
  let totalPts = 0;
  inputs.forEach((s, index) => {
    const label = `shapes item ${index + 1}`;
    const add = (shape: Record<string, unknown>) => {
      out.push({ ...shape, seq: seq++ });
    };
    if (s.t === "path" || s.t === "eraser") {
      for (const pts of parsePath(s.d, label)) {
        totalPts += pts.length;
        if (s.t === "eraser") add({ t: "eraser", color: "#000000", w: s.w ?? 24, pts });
        else add({ t: "pen", color: checkedColor(s.color, label), w: s.w ?? (s.fill ? 2 : 6), ...(s.fill ? { fill: true } : {}), pts });
      }
    } else if (s.t === "points") {
      const pts = s.pts.map(toPt);
      if (s.closed && pts.length > 2) {
        const first = pts[0];
        if (first) pts.push({ ...first });
      }
      totalPts += pts.length;
      add({ t: "pen", color: checkedColor(s.color, label), w: s.w ?? (s.fill ? 2 : 6), ...(s.fill ? { fill: true } : {}), pts });
    } else if (s.t === "circle") {
      const c = toPt(s.at);
      add({
        t: "ellipse", color: checkedColor(s.color, label), w: s.w ?? 6, ...(s.fill ? { fill: true } : {}),
        a: { x: round1(c.x - s.r), y: round1(c.y - s.r) }, b: { x: round1(c.x + s.r), y: round1(c.y + s.r) },
      });
    } else if (s.t === "text") {
      add({ t: "text", color: checkedColor(s.color, label), size: s.size ?? 48, at: toPt(s.at), text: s.text });
    } else if (s.t === "curve") {
      add({ t: "curve", color: checkedColor(s.color, label), w: s.w ?? 6, a: toPt(s.a), c: toPt(s.c), b: toPt(s.b) });
    } else {
      add({
        t: s.t, color: checkedColor(s.color, label), w: s.w ?? 6,
        ...("fill" in s && s.fill ? { fill: true } : {}), a: toPt(s.a), b: toPt(s.b),
      });
    }
  });
  if (totalPts > 40_000) {
    throw new Error(`That expands to ${totalPts} points, too many for the board; give fewer path control points and let the server sample the curves`);
  }
  if (!out.length) throw new Error("shapes is empty; there is nothing to draw");
  return out;
}

// ----------------------------------------------------------- Pixel 3D blocks

export const BLOCK_IDS = [
  "grass", "dirt", "stone", "log", "planks", "leaves",
  "sand", "brick", "glass", "snow", "gold", "diamond",
] as const;
export type BlockId = (typeof BLOCK_IDS)[number];
/** Flat colours of the textured blocks, matching the client's palette. */
export const BLOCK_COLORS: Record<BlockId, string> = {
  grass: "#5d9c3a", dirt: "#79553a", stone: "#7d7d7d", log: "#6b5436",
  planks: "#b08d55", leaves: "#3d6b22", sand: "#dcd29b", brick: "#96604f",
  glass: "#cfe8ec", snow: "#f2f7f7", gold: "#f2c531", diamond: "#5fe3d8",
};

export type CompactVoxel = { x: number; y: number; z: number; color: string; block?: BlockId };

const paletteEntrySchema = z.union([
  z.string().max(20),
  z.object({ color: z.string().max(20).optional(), block: z.enum(BLOCK_IDS).optional() }),
]);
export const voxelPaletteSchema = z.record(z.string().max(8), paletteEntrySchema);

const rangeSchema = z.union([
  z.number().int(),
  z.tuple([z.number().int(), z.number().int()]),
]);
export const voxelFillSchema = z.object({
  x: rangeSchema, y: rangeSchema, z: rangeSchema,
  color: z.string().max(20).optional(),
  block: z.enum(BLOCK_IDS).optional(),
  hollow: z.boolean().optional(),
  erase: z.boolean().optional(),
});
export const voxelLayerSchema = z.object({
  y: z.number().int(),
  rows: z.union([z.array(z.string().max(256)).max(256), z.string().max(70_000)]),
  x0: z.number().int().optional(),
  z0: z.number().int().optional(),
});
export const voxelTupleSchema = z.tuple([
  z.number().int(), z.number().int(), z.number().int(), z.string().max(20),
]);

type PaletteEntry = z.infer<typeof paletteEntrySchema>;
function resolveEntry(entry: PaletteEntry, label: string): { color: string; block?: BlockId } {
  if (typeof entry === "string") {
    if ((BLOCK_IDS as readonly string[]).includes(entry)) {
      const block = entry as BlockId;
      return { color: BLOCK_COLORS[block], block };
    }
    return { color: checkedColor(entry, label) };
  }
  if (!entry.color && !entry.block) {
    throw new Error(`${label} needs either color (#rrggbb) or block (${BLOCK_IDS.join("/")})`);
  }
  return {
    color: entry.color ? checkedColor(entry.color, label) : BLOCK_COLORS[entry.block as BlockId],
    ...(entry.block ? { block: entry.block } : {}),
  };
}

export interface VoxelSpace { width: number; depth: number; height: number }

/** Box fills, per-layer character rows and sparse tuples expanded into
 *  voxels, later entries overwriting earlier ones in the same cell.
 *  `base` is the existing scene in add mode, empty in replace mode. */
export function expandVoxels(args: {
  space: VoxelSpace;
  palette?: Record<string, PaletteEntry>;
  fills?: z.infer<typeof voxelFillSchema>[];
  layers?: z.infer<typeof voxelLayerSchema>[];
  voxels?: z.infer<typeof voxelTupleSchema>[];
  base: Map<string, CompactVoxel>;
}): Map<string, CompactVoxel> {
  const { space } = args;
  const cells = new Map(args.base);
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const checkInside = (x: number, y: number, z: number, label: string) => {
    if (x < -space.width / 2 || x > space.width / 2 - 1 || z < -space.depth / 2 || z > space.depth / 2 - 1 || y < 0 || y > space.height - 1) {
      throw new Error(`${label} block (${x},${y},${z}) is outside the current ${space.width}×${space.depth}×${space.height} space (x ${-space.width / 2}..${space.width / 2 - 1}, z ${-space.depth / 2}..${space.depth / 2 - 1}, y 0..${space.height - 1}); expand space first or bring the coordinates in`);
    }
  };
  const put = (x: number, y: number, z: number, entry: { color: string; block?: BlockId }, label: string) => {
    checkInside(x, y, z, label);
    cells.set(key(x, y, z), { x, y, z, color: entry.color, ...(entry.block ? { block: entry.block } : {}) });
    if (cells.size > 6000) {
      throw new Error("That expands past the 6000-block limit and would lag the phone; make big solid parts hollow:true (shell only) or shrink the scene");
    }
  };
  const span = (r: z.infer<typeof rangeSchema>): [number, number] =>
    Array.isArray(r) ? [Math.min(r[0], r[1]), Math.max(r[0], r[1])] : [r, r];

  (args.fills ?? []).forEach((fill, index) => {
    const label = `fills item ${index + 1}`;
    const [x0, x1] = span(fill.x);
    const [y0, y1] = span(fill.y);
    const [z0, z1] = span(fill.z);
    const volume = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
    if (volume > 2_200_000) throw new Error(`${label} range is too large (${volume} cells); shrink the range first`);
    const entry = fill.erase ? null : resolveEntry({ color: fill.color, block: fill.block }, label);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          if (fill.hollow && x !== x0 && x !== x1 && y !== y0 && y !== y1 && z !== z0 && z !== z1) continue;
          if (entry) put(x, y, z, entry, label);
          else {
            checkInside(x, y, z, label);
            cells.delete(key(x, y, z));
          }
        }
      }
    }
  });

  const palette = new Map<string, { color: string; block?: BlockId }>();
  for (const [k, v] of Object.entries(args.palette ?? {})) {
    if ([...k].length !== 1) throw new Error(`palette keys must be a single character (such as "G"); "${k}" is not`);
    palette.set(k, resolveEntry(v, `palette "${k}"`));
  }
  (args.layers ?? []).forEach((layer, index) => {
    const label = `layers layer ${index + 1} (y=${layer.y})`;
    let rows = typeof layer.rows === "string" ? layer.rows.split(/\r?\n/) : [...layer.rows];
    while (rows.length && rows[0] === "") rows.shift();
    while (rows.length && rows[rows.length - 1] === "") rows.pop();
    const x0 = layer.x0 ?? -space.width / 2;
    const z0 = layer.z0 ?? -space.depth / 2;
    rows.forEach((row, dz) => {
      [...row].forEach((ch, dx) => {
        if (ch === "." || ch === " ") return;
        const entry = palette.get(ch);
        if (!entry) return; // undefined character = empty, same as pixel rows
        put(x0 + dx, layer.y, z0 + dz, entry, label);
      });
    });
  });

  (args.voxels ?? []).forEach((v, index) => {
    put(v[0], v[1], v[2], resolveEntry(v[3], `voxels item ${index + 1}`), `voxels item ${index + 1}`);
  });
  return cells;
}

// ------------------------------------------------------------- 3D smooth model

export const primitiveSchema = z.object({
  type: z.enum(["box", "sphere", "cylinder", "cone"]),
  at: z.tuple([z.number(), z.number(), z.number()]),
  size: z.tuple([z.number().positive().max(256), z.number().positive().max(256), z.number().positive().max(256)]),
  color: z.string().max(20),
  rotX: z.number().min(-360).max(360).optional(),
  rotY: z.number().min(-360).max(360).optional(),
  rotZ: z.number().min(-360).max(360).optional(),
  segments: z.number().int().min(6).max(64).optional(),
});
export type Primitive = z.infer<typeof primitiveSchema>;

/** Parametric parts (a body, a head, two ears…) expanded on the server
 *  into one mesh with a colour per vertex. The call carries a line per
 *  part instead of every position/index number of the finished mesh. */
export function buildPrimitiveMesh(primitives: Primitive[]): {
  mesh: { positions: number[]; indices: number[]; colors: string[] };
  minY: number;
  vertices: number;
  triangles: number;
} {
  const positions: number[] = [];
  const indices: number[] = [];
  const colors: string[] = [];
  let minY = Infinity;

  primitives.forEach((prim, index) => {
    const label = `primitives item ${index + 1}`;
    const color = checkedColor(prim.color, label);
    const [sx, sy, sz] = prim.size;
    const seg = prim.segments ?? 24;
    const local: [number, number, number][] = [];
    const faces: [number, number, number][] = [];
    const quad = (a: number, b: number, c: number, d: number) => {
      faces.push([a, b, c], [a, c, d]);
    };
    if (prim.type === "box") {
      const hx = sx / 2, hy = sy / 2, hz = sz / 2;
      for (const y of [-hy, hy]) for (const z of [-hz, hz]) for (const x of [-hx, hx]) local.push([x, y, z]);
      // corners: 0..3 bottom (z-,z+ × x-,x+), 4..7 top
      quad(0, 1, 3, 2); quad(4, 6, 7, 5); quad(0, 4, 5, 1);
      quad(2, 3, 7, 6); quad(0, 2, 6, 4); quad(1, 5, 7, 3);
    } else if (prim.type === "sphere") {
      const rings = Math.max(6, Math.round(seg / 2));
      for (let r = 0; r <= rings; r++) {
        const phi = (r / rings) * Math.PI;
        for (let s = 0; s <= seg; s++) {
          const theta = (s / seg) * Math.PI * 2;
          local.push([
            (sx / 2) * Math.sin(phi) * Math.cos(theta),
            (sy / 2) * Math.cos(phi),
            (sz / 2) * Math.sin(phi) * Math.sin(theta),
          ]);
        }
      }
      for (let r = 0; r < rings; r++) {
        for (let s = 0; s < seg; s++) {
          const a = r * (seg + 1) + s;
          quad(a, a + seg + 1, a + seg + 2, a + 1);
        }
      }
    } else {
      // cylinder / cone around the y axis; size is diameter × height × diameter
      const topScale = prim.type === "cone" ? 0 : 1;
      for (let s = 0; s <= seg; s++) {
        const theta = (s / seg) * Math.PI * 2;
        local.push([(sx / 2) * Math.cos(theta), -sy / 2, (sz / 2) * Math.sin(theta)]);
      }
      for (let s = 0; s <= seg; s++) {
        const theta = (s / seg) * Math.PI * 2;
        local.push([(sx / 2) * topScale * Math.cos(theta), sy / 2, (sz / 2) * topScale * Math.sin(theta)]);
      }
      for (let s = 0; s < seg; s++) quad(s, seg + 1 + s, seg + 2 + s, s + 1);
      const bottomCenter = local.length;
      local.push([0, -sy / 2, 0]);
      for (let s = 0; s < seg; s++) faces.push([bottomCenter, s + 1, s]);
      if (prim.type === "cylinder") {
        const topCenter = local.length;
        local.push([0, sy / 2, 0]);
        for (let s = 0; s < seg; s++) faces.push([topCenter, seg + 1 + s, seg + 2 + s]);
      }
    }
    const rad = (deg: number | undefined) => ((deg ?? 0) * Math.PI) / 180;
    const [ax, ay, az] = [rad(prim.rotX), rad(prim.rotY), rad(prim.rotZ)];
    const offset = positions.length / 3;
    for (const [lx, ly, lz] of local) {
      let [x, y, z] = [lx, ly, lz];
      [y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)];
      [x, z] = [x * Math.cos(ay) + z * Math.sin(ay), -x * Math.sin(ay) + z * Math.cos(ay)];
      [x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)];
      const px = x + prim.at[0];
      const py = y + prim.at[1];
      const pz = z + prim.at[2];
      if (Math.abs(px) > 512 || Math.abs(pz) > 512 || py < -64 || py > 512) {
        throw new Error(`${label} lands outside the scene (${round1(px)},${round1(py)},${round1(pz)}); bring at/size back inside the space`);
      }
      minY = Math.min(minY, py);
      positions.push(round3(px), round3(py), round3(pz));
      colors.push(color);
    }
    for (const [a, b, c] of faces) indices.push(offset + a, offset + b, offset + c);
  });

  const vertices = positions.length / 3;
  if (!vertices) throw new Error("primitives is empty; there are no model parts to build");
  if (vertices > 60_000 || indices.length / 3 > 80_000) {
    throw new Error(`That expands to ${vertices} vertices and ${indices.length / 3} triangles, past the board limit (60,000 vertices, 80,000 triangles); lower segments or use fewer parts`);
  }
  return {
    mesh: { positions, indices, colors },
    minY: Number.isFinite(minY) ? minY : 0,
    vertices,
    triangles: indices.length / 3,
  };
}
