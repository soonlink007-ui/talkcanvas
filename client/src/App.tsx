import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
BOARD,
MAX_PIXEL_SIZE,
MAX_SKETCH_H,
MAX_SKETCH_LAYERS,
MAX_SKETCH_W,
PIXEL_EXPAND,
SKETCH_EXPAND,
activeFrame,
activeLayer,
blankCells,
canvasToPngBase64,
clonePixel,
currentSketchLayer,
emptyPixel,
emptySketch,
expandPixel,
expandSketch,
floodFill,
newSketchLayer,
normalizePixelDoc,
normalizeSketchDoc,
paintPixel,
paintSketch,
pixelCellsCanvas,
pixelExportCanvas,
resizePixel,
sketchExportCanvas,
sketchIsEmpty,
sketchLayerCanvas,
sketchLayerEmpty,
syncPixel,
syncSketch,
uid,
withActiveCells,
type PixelDoc,
type PixelView,
type Pt,
type Shape,
type SketchDoc,
type SketchLayer,
} from "./drawing";
import { LayerButton, LayerPanel } from "./Layers";
import { gifBlob, makeExport, type ExportFormat } from "./exporters";
import {
ditherFill,
lineCells,
mirrorCells,
pixelPerfectCells,
replaceColor,
type Cell,
type DitherPattern,
type Symmetry,
} from "./pixelTools";
import { PixelToolsSheet } from "./PixelToolsSheet";
import { ThreeBoard, type BlockChoice, type BoardCamera, type ThreeSelection, type ThreeTool } from "./ThreeBoard";
import { DeviceSettings, boardDeviceId, inferredDevice, type DeviceControl } from "./Devices";
import { parseStl, smoothVoxels, voxelizeImage, voxelizeMesh } from "./meshTools";
import { blockThumb } from "./voxelBlocks";
import { EARPHONE_NAME } from "./earphoneModel";
import { PhotoBoard, decodeImageFile, encodeImageCanvas } from "./PhotoBoard";
import { AiLinkPanel } from "./AiLink";
import { HistoryPanel } from "./History";
import { grabLayerRegion, pointInRegion, recolourRegion, rectRegion, regionBounds, type SketchSelection } from "./sketchSelection";
import { AudioBoard } from "./AudioBoard";
import { LiveVideo } from "./LiveVideo";
import { ColorButton } from "./ColorWheel";
import { HelpPanel } from "./Help";
import { AssetManager } from "./AssetManager";
import {
BLOCKS,
FLOOR_EXPAND,
HEIGHT_EXPAND,
MAX_SPACE,
MAX_VOXELS,
emptyThree,
glbBlob,
normalizeThreeDoc,
objBlob,
pixelToVoxels,
placedModelMesh,
sceneSize,
shownView,
stlBlob,
threeBounds,
threePrecisionSteps,
threemfBlob,
type SceneModel,
type SceneObject,
type ThreeDoc,
} from "./threeScene";

const FIELDS = actionFields<typeof Actions>();
setFailureNoticeText(() => "That did not work. Please try again.");

type Mode = "sketch" | "pixel" | "three";
type SketchTool = "pen" | "line" | "rect" | "ellipse" | "curve" | "arrow" | "text" | "eraser" | "select" | "move";
type PixelTool = "pen" | "line" | "fill" | "picker" | "eraser" | "move" | "dither" | "replace";
type Summary = ApiResponse<typeof api, "listDrawings">["drawings"][number];
type FullDrawing = NonNullable<ApiResponse<typeof api, "getDrawing">["drawing"]>;
type AiState = ApiResponse<typeof api, "getAiState">;
type AiImage = NonNullable<AiState["current"]>;
/** One AI Image → Sketch transfer. The linkage is one-way because strokes
 *  cannot travel back into a prompt; manual buttons and the switch use
 *  exactly the same road: no popup, only the chosen layer changes,
 *  just its old content goes to the Temporary folder, every other layer
 *  (Background included) stays in the original work. */
type AiSketchTransfer = {
  image: AiImage;
  mode: "draw" | "trace";
  goToSketch: boolean;
  source: "manual" | "link";
  // Undefined uses the saved AI layer setting; null is Background.
  layerId?: string | null;
};
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
type Meta = { id: number | null; title: string };
/** Undo/redo stacks as the server keeps them: whole document JSON per step. */
type SavedHistory = { past: string[]; future: string[] };
type MuseResult = { sourceId: number; polishedId: number; note: string | null; showing: "sunny" | "original" };
type SaveState = { state: "idle" | "saving" | "saved" | "error"; at?: string };
type AiStyle = "pixel" | "product" | "three" | "illustration";
type AiSize = "square" | "portrait" | "landscape";
type AnyFormat = ExportFormat | "stl" | "obj" | "glb" | "3mf";
type VideoSourceKind = Mode | "ai" | "drawing";
type VideoSource = { kind: VideoSourceKind; id: number | null };

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const WIDTHS = [
  { v: 4, label: "Fine" }, { v: 8, label: "Medium" }, { v: 14, label: "Thick" }, { v: 24, label: "Extra thick" },
];

const ICONS: Record<string, ReactNode> = {
  pen: <path d="M4 20l1.2-4.2L16.5 4.5a2.12 2.12 0 0 1 3 3L8.2 18.8 4 20z" />,
  line: (<><path d="M6 18L18 6" /><circle cx="5" cy="19" r="1.6" /><circle cx="19" cy="5" r="1.6" /></>),
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  curve: <path d="M3 19C7 7 17 7 21 19" />,
  arrow: <path d="M4 20L19 5M10.5 5H19v8.5" />,
  text: <path d="M5 5h14M12 5v14M9 19h6" />,
  eraser: <path d="M7 20h13M5.5 15.5L14 4l6 6-7.5 10H8l-2.5-4.5z" />,
  pixel: (<><rect x="4" y="4" width="7" height="7" /><rect x="13" y="13" width="7" height="7" /><path d="M13 4h7v7M4 13v7h7" /></>),
  fill: <path d="M5 11l6.5-6.5L18 11l-6.5 6.5H8L5 11zM19 16c1.2 1.6 2 2.7 2 3.7A2 2 0 0 1 17 19.7c0-1 .8-2.1 2-3.7z" />,
  picker: <path d="M14.5 3.5l6 6-9.5 9.5H5v-6l9.5-9.5zM12 6l6 6" />,
  move: <path d="M12 3v18M3 12h18M12 3L9 6m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3m-3 3 3 3M21 12l-3-3m3 3-3 3" />,
  tools: <path d="M4 8h16v12H4zM9 8V5h6v3M4 13h16M10 13v2h4v-2" />,
  rotate: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 3v4h-4" />,
  cube: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9" />,
  moveBlock: (<><path d="M12 8l5 2.8v5.4L12 19l-5-2.8v-5.4L12 8zM7 10.8l5 2.8 5-2.8M12 13.6V19" /><path d="M12 2.5V7M9.5 5L12 2.5 14.5 5M2.5 12H6M5 9.5L2.5 12 5 14.5M21.5 12H18M19 9.5L21.5 12 19 14.5" /></>),
  object: (<><circle cx="8" cy="15" r="5" /><path d="M14 4h6v7h-6z" /></>),
  select: (<><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" strokeDasharray="3 2.4" /><path d="M9 15l6-6M11 9h4v4" /></>),
};

function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

const SKETCH_TOOLS: { id: SketchTool; label: string; icon: string; hint: string }[] = [
  { id: "pen", label: "Brush", icon: "pen", hint: "Slide a finger over the paper and sketch freely; it autosaves when done" },
  { id: "line", label: "Line", icon: "line", hint: "Hold and drag a straight line" },
  { id: "rect", label: "Rectangle", icon: "rect", hint: "Hold and drag out a rectangle" },
  { id: "ellipse", label: "Circle", icon: "ellipse", hint: "Hold and drag out a circle or ellipse" },
  { id: "curve", label: "Curve", icon: "curve", hint: "" },
  { id: "arrow", label: "Arrow", icon: "arrow", hint: "Hold and drag an arrow to point something out to Muse" },
  { id: "text", label: "Text", icon: "text", hint: "Tap where the words should go" },
  { id: "eraser", label: "Eraser", icon: "eraser", hint: "Erase wherever you slide" },
  { id: "select", label: "Grab", icon: "select", hint: "Box or lasso the current layer, then grab it as a layer, move, delete or recolour it" },
  { id: "move", label: "Move", icon: "move", hint: "Hold and drag the paper to bring off-screen content back; two fingers also zoom and pan. This is only this device’s view" },
];
const PIXEL_TOOLS: { id: PixelTool; label: string; icon: string; hint: string }[] = [
  { id: "pen", label: "Brush", icon: "pixel", hint: "Tap cells to colour them; hold and slide to draw continuously" },
  { id: "line", label: "Line", icon: "line", hint: "Hold and drag a pixel line with no extra corners" },
  { id: "fill", label: "Fill", icon: "fill", hint: "Tap an area to fill the whole area with colour" },
  { id: "picker", label: "Pick colour", icon: "picker", hint: "Tap a cell to pick up its colour" },
  { id: "eraser", label: "Eraser", icon: "eraser", hint: "Tap cells to erase them" },
  { id: "move", label: "Move", icon: "move", hint: "After zooming in, hold and drag to look elsewhere" },
];
const PIXEL_HINTS: Partial<Record<PixelTool, string>> = {
  dither: "Tap an area to dither-fill it with the chosen pattern",
  replace: "Tap a colour to replace all of it in the current layer with the current colour",
};
const THREE_TOOLS: { id: ThreeTool; label: string; icon: string; hint: string }[] = [
  { id: "rotate", label: "Rotate", icon: "rotate", hint: "Drag with one finger to rotate; two fingers zoom and pan" },
  { id: "pan", label: "Pan", icon: "move", hint: "Hold and drag the whole view to bring off-screen castles and landscapes back; this is only this device’s view" },
  { id: "voxel", label: "Block", icon: "cube", hint: "Tap grass to place a block or a block face to build up; dragging rotates" },
  { id: "select", label: "Select", icon: "moveBlock", hint: "Select first, then recolour, delete or move; one finger does not rotate" },
  { id: "erase", label: "Delete", icon: "eraser", hint: "Tap a block to delete it; dragging rotates" },
  { id: "paint", label: "Replace block", icon: "fill", hint: "Tap a block to replace it with the one selected below" },
  { id: "line", label: "Lines", icon: "curve", hint: "Drag a line on the plane; adjust height in Tools at bottom left" },
  { id: "object", label: "Object", icon: "object", hint: "Tap an object to select it, then tap the ground to move it; add objects in Tools at bottom left" },
];
/** Pixel 3D and 3D are two tabs on one scene: blocks there, smooth things here. */
const PIXEL3D_TOOLS = THREE_TOOLS.filter((t) => ["rotate", "pan", "voxel", "select", "erase", "paint"].includes(t.id));
const SMOOTH3D_TOOLS = THREE_TOOLS.filter((t) => ["rotate", "pan", "select", "line", "object"].includes(t.id));
/** The upper bottom row is tools in all four tabs. These are only the
 *  defaults picked over from the toolbox; the user can pick their own
 *  in “Tools” and the choice is remembered in shared settings. */
type CommonArea = "sketch" | "pixel" | "pixel3d" | "smooth3d";
/** How many Custom toolbar buttons show at once; picking more is fine, the rest scroll sideways. */
const COMMON_TOOL_VISIBLE = 6;
const COMMON_DEFAULTS: Record<CommonArea, string[]> = {
  sketch: ["pen", "line", "eraser", "select", "move"],
  pixel: ["pen", "fill", "picker", "eraser", "move"],
  pixel3d: ["rotate", "pan", "voxel", "select", "erase"],
  smooth3d: ["rotate", "pan", "select", "line", "object"],
};
/** Functions from the same toolbox that can also be picked into that row. */
const COMMON_FUNCTION_IDS: Record<CommonArea, string[]> = {
  sketch: ["fn:width", "fn:solid", "fn:fit", "fn:expand", "fn:layers", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  pixel: ["fn:fit", "fn:expand", "fn:toolbox", "fn:layers", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  pixel3d: ["fn:camera", "fn:floor", "fn:height", "fn:symmetry", "fn:copytop", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  smooth3d: ["fn:camera", "fn:floor", "fn:height", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
};


// Version rule: current v4.6, +0.1 every update. The full English release history and acceptance checklist live in Help.tsx; keep them in sync with every feature change.
const APP_VERSION = "v4.6";
const APP_UPDATED = "2026-12-19";

function todayLabel() {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function timeLabel(iso: string) {
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, "0")).join(":");
}
function defaultTitle(mode: Mode) {
  return `${mode === "sketch" ? "Sketch draft" : mode === "pixel" ? "Pixel 2D draft" : "3D draft"} ${todayLabel()}`;
}

// ---- This device’s view: temporary display settings belonging only to this screen ----
// The same project on a monitor, an iPad and a small phone is one cloud
// document; what differs is where each screen looks. Tab, pan/zoom and
// the 3D camera are temporary per-device parameters in board_devices on
// the server — never in the document, never in shared settings, expired
// after a day offline — so dragging the castle across a phone moves
// nothing for anybody else and touches no project content.
/** The sheet always covers the canvas: at 1x it is exactly the whole
 *  sheet, zoomed in it can be dragged until any edge, never lost. */
function clampView(v: PixelView, w: number, h: number): PixelView {
  const scale = Math.min(6, Math.max(1, v.scale));
  if (scale === 1) return { scale: 1, x: 0, y: 0 };
  return {
    scale,
    x: Math.min(0, Math.max(w - w * scale, v.x)),
    y: Math.min(0, Math.max(h - h * scale, v.y)),
  };
}
function zoomViewAt(v: PixelView, factor: number, cx: number, cy: number, w: number, h: number): PixelView {
  const scale = Math.min(6, Math.max(1, v.scale * factor));
  return clampView({
    scale,
    x: cx - ((cx - v.x) / v.scale) * scale,
    y: cy - ((cy - v.y) / v.scale) * scale,
  }, w, h);
}

// ---- Clear and reset to default: the original size, measured on this device ----
// The yardstick is the board area this screen is actually giving the
// canvas right now (CSS pixels, the same box the canvas is fitted into),
// not a guessed device model: a phone, an iPad and a monitor each get
// the room they can really show, and rotating or resizing first simply
// measures the new area. The caps keep a huge monitor from handing the
// phone that syncs the same work something it cannot carry; Expand all around /
// Expand floor / Add height can always grow past the starting size afterwards.
/** Sketch: the board area's real pixels, screen density included, so the
 *  fresh sheet has this screen's own shape at its own sharpness (a tall
 *  phone gets a tall sheet, a monitor a wide one), scaled down whole —
 *  shape kept — if it would pass the sheet maximum. Rounded to tens. */
function factorySketchSize(availW: number, availH: number, dpr: number) {
  const density = Math.min(3, Math.max(1, Number.isFinite(dpr) && dpr > 0 ? dpr : 1));
  let width = availW * density;
  let height = availH * density;
  const fit = Math.min(1, MAX_SKETCH_W / width, MAX_SKETCH_H / height);
  width *= fit;
  height *= fit;
  const round10 = (v: number, max: number) => Math.min(max, Math.max(300, Math.round(v / 10) * 10));
  return { width: round10(width, MAX_SKETCH_W), height: round10(height, MAX_SKETCH_H) };
}
/** Pixel 2D is a square grid, so the short side decides: about 12 CSS
 *  pixels a cell (a fingertip can still hit one), in steps of 8 — a
 *  phone lands back on 32, a big screen starts roomier, never past 96. */
function factoryPixelSize(availW: number, availH: number) {
  return Math.min(96, Math.max(16, Math.round(Math.min(availW, availH) / 12 / 8) * 8));
}
/** Pixel 3D/3D share one room, so one number for length, width and height:
 *  the short side at about 12.5 CSS pixels a block, in steps of 8 — a
 *  phone lands back on 32×32×32, a big screen up to 64×64×64. Even and
 *  inside 32..128, as the server requires of any space. */
function factoryThreeSpace(availW: number, availH: number) {
  const n = Math.min(64, Math.max(32, Math.round(Math.min(availW, availH) / 12.5 / 8) * 8));
  return { width: n, depth: n, height: n };
}

// ---- Info bar: the single line at the very top ----
// Normally it cycles through the version, the open drawing, the autosave
// time and storage: each line slides in from the right, rests long enough to
// read, then flows out to the left. A job in progress (video / AI image /
// a slow sync) takes the line over the same way and stays put; when the job
// finishes its line flows out to the left and the everyday lines come back
// in from the right. Long lines pan sideways while they rest so the whole
// description can be read without the row ever growing.
type InfoItem = {
  id: string;
  text: string;
  tone?: "normal" | "task" | "done" | "error" | "expiry";
  strong?: boolean;
  urgent?: boolean;
  dwellMs?: number;
  /** Fixed shortcut beside the scrolling line (the line itself moves). */
  action?: { label: string; onClick: () => void };
};
type ShownInfo = {
  item: InfoItem;
  source: "normal" | "priority";
  phase: "enter" | "dwell" | "exit";
  cycle: number;
};

function infoTaskText(label: string, detail: string, ongoing = true) {
  const clean = detail.replace(/\s+/g, " ").trim().replace(/[.…]+$/, "");
  if (!clean) return ongoing ? `${label}…` : label;
  const shown = clean.length > 72 ? clean.slice(0, 72) : clean;
  return `${label}: ${shown}${ongoing || clean.length > 72 ? "…" : ""}`;
}

function InfoArea({
  normalItems,
  priorityItems,
  className,
}: {
  normalItems: InfoItem[];
  priorityItems: InfoItem[];
  className: string;
}) {
  const propsRef = useRef({ normalItems, priorityItems });
  propsRef.current = { normalItems, priorityItems };
  const [shown, setShown] = useState<ShownInfo | null>(() => {
    const item = priorityItems[0] ?? normalItems[0];
    return item
      ? { item, source: priorityItems[0] ? "priority" : "normal", phase: "dwell", cycle: 0 }
      : null;
  });
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const cycleRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [overflow, setOverflow] = useState(0);

  const chooseNext = (after: ShownInfo | null): ShownInfo | null => {
    const { normalItems: normal, priorityItems: priority } = propsRef.current;
    const source = priority.length ? "priority" : "normal";
    const items = priority.length ? priority : normal;
    if (!items.length) return null;
    let item = items[0];
    if (!items[0]?.urgent && after?.source === source && items.length > 1) {
      const at = items.findIndex((i) => i.id === after.item.id);
      item = items[at >= 0 ? (at + 1) % items.length : 0];
    }
    if (!item) return null;
    cycleRef.current += 1;
    return { item, source, phase: "enter", cycle: cycleRef.current };
  };

  // New work (or finished work) interrupts whatever is resting: the line on
  // screen flows out to the left first, then the next one comes in.
  const priorityKey = priorityItems.map((i) => `${i.id}:${i.urgent ? 1 : 0}`).join("|");
  useEffect(() => {
    const current = shownRef.current;
    if (!current) {
      setShown(chooseNext(null));
      return;
    }
    if (current.phase === "exit") return;
    const priority = propsRef.current.priorityItems;
    const shouldExit = priority.length
      ? current.source === "normal"
        || !priority.some((i) => i.id === current.item.id)
        || Boolean(priority[0]?.urgent && priority[0].id !== current.item.id)
      : current.source === "priority";
    if (shouldExit) setShown({ ...current, phase: "exit" });
    // Runs when the set of jobs changes; everything else is read from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priorityKey]);

  useEffect(() => {
    if (!shown) return;
    if (shown.phase === "enter") {
      const t = setTimeout(
        () => setShown((s) => (s && s.cycle === shown.cycle ? { ...s, phase: "dwell" } : s)),
        560,
      );
      return () => clearTimeout(t);
    }
    if (shown.phase === "exit") {
      const t = setTimeout(() => setShown(chooseNext(shown)), 460);
      return () => clearTimeout(t);
    }
    const priority = propsRef.current.priorityItems;
    // One job on its own stays in the Info bar until it is done.
    if (shown.source === "priority" && priority.length === 1 && priority[0]?.id === shown.item.id) return;
    const dwell = shown.item.dwellMs ?? (shown.source === "priority" ? 4600 : 3000);
    const t = setTimeout(
      () => setShown((s) => (s && s.cycle === shown.cycle && s.phase === "dwell" ? { ...s, phase: "exit" } : s)),
      dwell + Math.min(5000, overflow * 14),
    );
    return () => clearTimeout(t);
    // chooseNext reads the latest items from a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, overflow, priorityKey]);

  const liveItem = shown
    ? (shown.source === "priority" ? priorityItems : normalItems).find((i) => i.id === shown.item.id) ?? shown.item
    : null;

  useLayoutEffect(() => {
    const measure = () => {
      const box = containerRef.current;
      const text = textRef.current;
      if (!box || !text) return;
      const extra = text.scrollWidth - box.clientWidth;
      setOverflow(extra > 4 ? extra + 4 : 0);
    };
    measure();
    const box = containerRef.current;
    if (!box) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [liveItem?.text, liveItem?.action?.label, shown?.cycle]);

  return (
    <div role="region" aria-label="Info bar" className={`flex items-center gap-1.5 ${className}`}>
      <div ref={containerRef} className="relative h-full min-w-0 flex-1 overflow-hidden">
      {shown && liveItem && (
        <div key={shown.cycle} className={`info-area-item info-area-${shown.phase}`}>
          <span
            ref={textRef}
            className={`info-area-text ${overflow && shown.phase !== "enter" ? "info-area-text-pan" : ""} ${
              liveItem.tone === "error" || liveItem.tone === "expiry"
                ? "text-[#c62f2f] dark:text-[#ff8a8a]"
                : liveItem.strong || liveItem.tone === "task" || liveItem.tone === "done"
                  ? "text-[var(--text)]"
                  : "text-[var(--dim)]"
            } ${liveItem.strong || liveItem.tone === "task" || liveItem.tone === "done" || liveItem.tone === "expiry" ? "font-bold" : "font-semibold"}`}
            style={{
              "--info-overflow": `${-overflow}px`,
              "--info-pan-duration": `${Math.max(3.2, Math.min(10, 2.2 + overflow / 65))}s`,
            } as CSSProperties}
          >
            {liveItem.tone === "task" && (
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden="true" />
            )}
            {liveItem.tone === "expiry" && (
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#e23b3b]" aria-hidden="true" />
            )}
            {liveItem.tone === "done" && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#2e9e5b]" aria-hidden="true" />
            )}
            <span>{liveItem.text}</span>
          </span>
        </div>
      )}
      </div>
      {liveItem?.action && (
        <button type="button" onClick={liveItem.action.onClick}
          className="h-6 min-h-0 shrink-0 rounded-md bg-[#e23b3b] px-2 text-xs font-bold text-white">
          {liveItem.action.label}
        </button>
      )}
    </div>
  );
}


/** Drop points that sit almost on the line between their neighbours. */
function slimPts(pts: Pt[]): Pt[] {
  if (pts.length < 3) return pts;
  const out: Pt[] = [pts[0] as Pt];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1] as Pt;
    const b = pts[i] as Pt;
    const c = pts[i + 1] as Pt;
    const dx = c.x - a.x;
    const dy = c.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const off = Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) / len;
    if (off > 1.6 || Math.hypot(b.x - a.x, b.y - a.y) > 60) out.push(b);
  }
  out.push(pts[pts.length - 1] as Pt);
  return out;
}

export function App() {
  const queryClient = useQueryClient();
  const [mode, setModeState] = useState<Mode>("sketch");
  const [boardLoaded, setBoardLoaded] = useState(false);
  const [sketchTool, setSketchTool] = useState<SketchTool>("pen");
  const [pixelTool, setPixelTool] = useState<PixelTool>("pen");
  const [threeTool, setThreeTool] = useState<ThreeTool>("voxel");
  const [color, setColor] = useState("#1b2537");
  const [commonTools, setCommonTools] = useState<Record<CommonArea, string[]>>(COMMON_DEFAULTS);
  const [width, setWidth] = useState(8);
  const [filled, setFilled] = useState(false);
  const [notice, setNotice] = useState("");
  const [openTempNonce, setOpenTempNonce] = useState(0);
  const [showExpiryReminder, setShowExpiryReminder] = useState(false);
  const [sheet, setSheet] = useState<null | "export" | "gallery" | "text" | "pixelTools" | "layers" | "ai" | "video" | "settings" | "photo" | "audio" | "live" | "help" | "history">(null);
  // History is opened from one of the four canvas areas and is not a tab
  // of its own: remember where it was opened from so that tab stays lit
  // and "‹ Back" lands back on exactly that area, work untouched.
  const [historyFrom, setHistoryFrom] = useState<{ mode: Mode; view: "voxel" | "smooth" | "model"; label: string } | null>(null);
  const [viewer, setViewer] = useState<Summary | null>(null);
  const [sunnyResult, setMuseResult] = useState<MuseResult | null>(null);
  const [saveStates, setSaveStates] = useState<Record<Mode, SaveState>>({
    sketch: { state: "idle" }, pixel: { state: "idle" }, three: { state: "idle" },
  });
  // Info bar: a just-finished job's line, the prompts of jobs in flight, and
  // whether a sync has lasted long enough to be worth announcing.
  const [infoFlash, setInfoFlash] = useState<InfoItem | null>(null);
  const [aiTaskPrompt, setAiTaskPrompt] = useState("");
  const [videoTaskPrompt, setVideoTaskPrompt] = useState("");
  const [showSyncTask, setShowSyncTask] = useState(false);
  const [liveCapturing, setLiveCapturing] = useState(false);
  // photo and Sketch link: one board-wide switch on the server, off by default,
  // shown only in Photos. No popup: only the chosen layer changes,
  // just its old content is filed in the Temporary folder.
  const [photoLink, setPhotoLinkState] = useState(false);
  const [photoLinkLayerId, setPhotoLinkLayerId] = useState<string | null>(null);
  const [photoLinkBusy, setPhotoLinkBusy] = useState(false);
  const [photoLinkMsg, setPhotoLinkMsg] = useState("");
  // AI Image and Sketch one-way link: AI Image → Sketch only, one board-wide switch on the
  // server, off by default. No popup either: only the chosen layer
  // changes, whichever road the picture arrived by.
  const [aiLink, setAiLinkState] = useState(false);
  const [aiLinkLayerId, setAiLinkLayerId] = useState<string | null>(null);
  const [aiLinkBusy, setAiLinkBusy] = useState(false);
  const [aiLinkMsg, setAiLinkMsg] = useState("");

  const [sketch, setSketchState] = useState<SketchDoc>(() => emptySketch());
  const [sketchPast, setSketchPast] = useState<SketchDoc[]>([]);
  const [sketchFuture, setSketchFuture] = useState<SketchDoc[]>([]);
  const [sketchMeta, setSketchMetaState] = useState<Meta>({ id: null, title: "" });
  // Original pictures behind Background layers, by drawing id. The layer only
  // points at one; strokes and eraser marks live in the layer itself.
  const [sketchImages, setSketchImagesState] = useState<ReadonlyMap<number, HTMLImageElement>>(new Map());
  const [draft, setDraftState] = useState<Shape | null>(null);
  const [curvePts, setCurvePtsState] = useState<Pt[]>([]);
  const [textAt, setTextAt] = useState<Pt | null>(null);
  const [textValue, setTextValue] = useState("");
  // Grab outline and drag preview are this screen's editing state only.
  const [sketchSelection, setSketchSelectionState] = useState<SketchSelection | null>(null);
  const [sketchSelectKind, setSketchSelectKind] = useState<"rect" | "lasso">("rect");
  const [sketchSelectionMoving, setSketchSelectionMoving] = useState(false);
  const [sketchSelectionBusy, setSketchSelectionBusy] = useState("");
  const [sketchSelectionDraft, setSketchSelectionDraftState] = useState<Pt[] | null>(null);
  const [sketchMovePreview, setSketchMovePreviewState] = useState<{ dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const [pixel, setPixelState] = useState<PixelDoc>(() => emptyPixel(32));
  const [pixelPast, setPixelPast] = useState<PixelDoc[]>([]);
  const [pixelFuture, setPixelFuture] = useState<PixelDoc[]>([]);
  const [pixelMeta, setPixelMetaState] = useState<Meta>({ id: null, title: "" });
  const [view, setView] = useState<PixelView>({ scale: 1, x: 0, y: 0 });
  const [sketchView, setSketchView] = useState<PixelView>({ scale: 1, x: 0, y: 0 });
  // Multiple devices: this screen's id, and the last heartbeat's device list /
  // control choice / cloud versions.
  const [thisDeviceId] = useState(boardDeviceId);
  const [deviceState, setDeviceState] = useState<DeviceControl | null>(null);
  const [symmetry, setSymmetry] = useState<Symmetry>({ x: false, y: false });
  const [pixelPerfect, setPixelPerfect] = useState(true);
  const [onion, setOnion] = useState(true);
  const [ditherPattern, setDitherPattern] = useState<DitherPattern>("checker");

  const [three, setThreeState] = useState<ThreeDoc>(() => emptyThree());
  const [threePast, setThreePast] = useState<ThreeDoc[]>([]);
  const [threeFuture, setThreeFuture] = useState<ThreeDoc[]>([]);
  const [threeMeta, setThreeMetaState] = useState<Meta>({ id: null, title: "" });
  const [lineHeight, setLineHeight] = useState(1);
  const [blockChoice, setBlockChoice] = useState<BlockChoice>("grass");
  const [threeSymmetry, setThreeSymmetry] = useState(false);
  const [voxelRes, setVoxelRes] = useState(24);
  const [threeBusy, setThreeBusy] = useState("");
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  // Select is this screen's editing state only; the operation chosen after
  // it is the content commit that syncs and can be undone.
  const [threeSelection, setThreeSelection] = useState<ThreeSelection | null>(null);
  const [selectionMultiple, setSelectionMultiple] = useState(false);
  const [selectionMoving, setSelectionMoving] = useState(false);
  const [cameraReset, setCameraReset] = useState(0);
  // Tiny bottom-left readout: the point currently under the finger/mouse.
  // It is neither project content nor a saved device parameter.
  const [coordinate, setCoordinateState] = useState<{ mode: Mode; x: number; y: number; z?: number } | null>(null);
  const coordinateRef = useRef<typeof coordinate>(null);
  // The readout size is this screen's temporary display parameter: it
  // rides in board_devices.views with pan/zoom/camera, never in a work.
  const [coordinateFontSize, setCoordinateFontSize] = useState(10);
  const setCoordinate = (next: { mode: Mode; x: number; y: number; z?: number }) => {
    const old = coordinateRef.current;
    if (old?.mode === next.mode && old.x === next.x && old.y === next.y && old.z === next.z) return;
    coordinateRef.current = next;
    setCoordinateState(next);
  };

  // Clear and reset to default asks first, naming the exact size this screen would get.
  // Keyed by area, so a confirmation opened in Sketch never follows the
  // user into another tab and offers to clear that one instead.
  const [resetConfirming, setResetConfirming] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  // Why keeping the old work failed, shown inside the dialog itself: the
  // canvas notice sits dimmed behind the backdrop, and the dialog stays
  // open so the same Confirm can simply be tried again.
  const [resetError, setResetError] = useState("");
  const [box, setBox] = useState({ w: 360, h: 420 });
  const [isLarge, setIsLarge] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 768px) and (min-height: 560px)").matches,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The Reset confirmation is a dialog over whatever is on screen, so
  // Escape is the same as its Cancel — except while the old work is being
  // filed away, when neither choice can be taken back mid-step.
  useEffect(() => {
    if (!resetConfirming || resetBusy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setResetConfirming(null);
      setResetError("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetConfirming, resetBusy]);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const [exportFormat, setExportFormat] = useState<AnyFormat>("png");
  const [exportName, setExportName] = useState("");
  const [exportWhite, setExportWhite] = useState(true);
  const [exportPixelSize, setExportPixelSize] = useState<"original" | "large">("large");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportSizing, setExportSizing] = useState<"print" | "game">("print");
  const [exportMm, setExportMm] = useState(100);

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiStyle, setAiStyle] = useState<AiStyle>("illustration");
  const [aiSize, setAiSize] = useState<AiSize>("square");
  const [aiError, setAiError] = useState("");
  const [compareId, setCompareId] = useState<number | null>(null);
  const [convertSize, setConvertSize] = useState(32);
  const [videoPrompt, setVideoPrompt] = useState("");
  const [videoPromptOpen, setVideoPromptOpen] = useState(false);
  const [videoError, setVideoError] = useState("");
  const [videoJobId, setVideoJobId] = useState<number | null>(null);
  const [videoSource, setVideoSource] = useState<VideoSource>({ kind: "sketch", id: null });
  const [cameraVersion, setCameraVersion] = useState(0);
  const [retentionDays, setRetentionDays] = useState(7);

  const videoPageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<Mode>("sketch");
  const sketchRef = useRef<SketchDoc>(sketch);
  const pixelRef = useRef<PixelDoc>(pixel);
  const threeRef = useRef<ThreeDoc>(three);
  const sketchImagesRef = useRef<ReadonlyMap<number, HTMLImageElement>>(new Map());
  const sketchImagesLoadingRef = useRef<Set<number>>(new Set());
  // Pictures just put on the board: once one arrives, save again so the
  // thumbnail Muse reads already shows it.
  const sketchImagesPendingSaveRef = useRef<Set<number>>(new Set());
  const metaRefs = useRef<Record<Mode, Meta>>({
    sketch: { id: null, title: "" }, pixel: { id: null, title: "" }, three: { id: null, title: "" },
  });
  const draftRef = useRef<Shape | null>(null);
  const sketchSelectionRef = useRef<SketchSelection | null>(null);
  const sketchSelectionDraftRef = useRef<Pt[] | null>(null);
  const sketchMovePreviewRef = useRef<{ dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null>(null);
  const sketchSelectionDragRef = useRef<{ kind: "rect" | "lasso" | "move"; start: Pt } | null>(null);
  const strokeRef = useRef<{ before: PixelDoc; last: Cell; start: Cell; points: Cell[]; tool: PixelTool } | null>(null);
  const panRef = useRef<{ at: Pt; view: PixelView } | null>(null);
  const canvasPointersRef = useRef(new Map<number, Pt>());
  const pinchRef = useRef<{ d: number; mid: Pt } | null>(null);
  const dragStart = useRef<Pt | null>(null);
  const screenshotRef = useRef<(() => string) | null>(null);
  const restoredRef = useRef(false);
  // One serial sync queue for everything that changes server state, so
  // requests can never land out of order and undo a newer operation.
  const syncChain = useRef<Promise<unknown>>(Promise.resolve());
  const thumbChain = useRef<Promise<unknown>>(Promise.resolve());
  const autosaveTokens = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const autosaveVersions = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const autosaveTimers = useRef<Partial<Record<Mode, ReturnType<typeof setTimeout>>>>({});
  const autosaveDirty = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const autosaveRetries = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const boardPendingRef = useRef<Parameters<typeof api.updateBoardState>[0] | null>(null);
  const boardQueuedRef = useRef(false);
  const aiDirtyRef = useRef(false);
  const aiPendingRef = useRef<{ prompt: string; style: AiStyle; size: AiSize } | null>(null);
  const aiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videoDirtyRef = useRef(false);
  const videoPendingRef = useRef<{ prompt: string; source: VideoSource } | null>(null);
  const videoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const curvePtsRef = useRef<Pt[]>([]);
  const cameraRef = useRef<BoardCamera>({ yaw: 0.75, pitch: 0.58, distance: 34, tx: 0, ty: 3, tz: 0 });
  // Cross-device sync bookkeeping: the cloud version this screen already
  // holds per mode, writes in flight, a finger currently down, and modes
  // whose undo stack just arrived from another screen (never echo it back
  // over the newer stack the editing screen is about to save).
  const syncedRef = useRef<Record<Mode, { id: number | null; updatedAt: string | null }>>({
    sketch: { id: null, updatedAt: null }, pixel: { id: null, updatedAt: null }, three: { id: null, updatedAt: null },
  });
  const autosaveInFlightRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const remoteSyncingRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const historyFromRemoteRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const pointerDownRef = useRef(0);
  const lastInteractionRef = useRef(Date.now());
  const sheetRef = useRef<typeof sheet>(null);
  sheetRef.current = sheet;
  const deviceStateRef = useRef<DeviceControl | null>(null);
  deviceStateRef.current = deviceState;
  const heartbeatRef = useRef<() => Promise<void>>(async () => undefined);
  const heartbeatBusyRef = useRef(false);
  // The first heartbeat asks for this device's kept temporary view
  // instead of overwriting it with defaults.
  const viewsSettledRef = useRef(false);
  const seenMuseRef = useRef<Set<number> | null>(null);
  // Undo history lives on the server now; these only track the sync of it.
  // Not ready until the board restore has said what each mode opened with,
  // so an empty first render can never overwrite a saved stack.
  const historyReadyRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const historyPayloadRef = useRef<Record<Mode, SavedHistory>>({
    sketch: { past: [], future: [] }, pixel: { past: [], future: [] }, three: { past: [], future: [] },
  });
  const historyTimers = useRef<Partial<Record<Mode, ReturnType<typeof setTimeout>>>>({});
  const pendingVideoInfoRef = useRef<Map<number, string>>(new Map());
  const photoLinkRef = useRef(false);
  const photoLinkBusyRef = useRef(false);
  const aiLinkRef = useRef(false);
  const aiLinkBusyRef = useRef(false);
  // Generation and history picks hand their picture to the transfer
  // defined with the sketch helpers below, without a render-order knot.
  const aiToSketchRef = useRef<(transfer: AiSketchTransfer) => void>(() => undefined);
  // The current photo version this screen last saw, so a linked photo
  // edited in place can have its Background picture read fresh.
  const photoSeenRef = useRef("");

  const setMode = (next: Mode) => { modeRef.current = next; setModeState(next); };
  const setPhotoLink = (next: boolean) => { photoLinkRef.current = next; setPhotoLinkState(next); };
  /** Every photo operation that can link returns the same result. The
   *  linkage has already run (only the replaced layer filed, if any);
   *  this only shows what happened and refreshes the lists. */
  const handlePhotoLinkResult = (link: PhotoLinkResult) => {
    if (link.message) setPhotoLinkMsg(link.message);
    if (link.changed) {
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
    }
  };
  const setAiLink = (next: boolean) => { aiLinkRef.current = next; setAiLinkState(next); };
  const setSketch = (next: SketchDoc) => { const synced = syncSketch(next); sketchRef.current = synced; setSketchState(synced); };
  const setPixel = (next: PixelDoc) => { pixelRef.current = next; setPixelState(next); };
  const setThree = (next: ThreeDoc) => { threeRef.current = next; setThreeState(next); };
  const setDraft = (next: Shape | null) => { draftRef.current = next; setDraftState(next); };
  const setSketchSelection = (next: SketchSelection | null) => { sketchSelectionRef.current = next; setSketchSelectionState(next); };
  const setSketchSelectionDraft = (next: Pt[] | null) => { sketchSelectionDraftRef.current = next; setSketchSelectionDraftState(next); };
  const setSketchMovePreview = (next: { dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null) => { sketchMovePreviewRef.current = next; setSketchMovePreviewState(next); };
  const clearSketchSelection = () => {
    setSketchSelection(null);
    setSketchSelectionDraft(null);
    setSketchMovePreview(null);
    setSketchSelectionMoving(false);
    sketchSelectionDragRef.current = null;
  };
  const setCurvePts = (next: Pt[]) => { curvePtsRef.current = next; setCurvePtsState(next); };
  const setMeta = (m: Mode, next: Meta) => {
    metaRefs.current[m] = next;
    if (m === "sketch") setSketchMetaState(next);
    else if (m === "pixel") setPixelMetaState(next);
    else setThreeMetaState(next);
  };

  const drawings = useQuery({
    queryKey: ["drawings"],
    queryFn: () => api.listDrawings({}),
    refetchInterval: (q) =>
      q.state.data?.drawings.some((d) => d.video?.status === "pending") ? 2000 : 5000,
  });
  const board = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoardState({}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const ai = useQuery({ queryKey: ["ai"], queryFn: () => api.getAiState({}), refetchInterval: 5000 });
  const videoState = useQuery({ queryKey: ["video"], queryFn: () => api.getVideoState({}), refetchInterval: 4000 });
  const photoState = useQuery({ queryKey: ["photo"], queryFn: () => api.getPhotoState({}), refetchInterval: 4000 });
  const audioState = useQuery({ queryKey: ["audio"], queryFn: () => api.getAudioState({}), refetchInterval: 4000 });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["drawings"] });
  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = syncChain.current.then(task, task);
    syncChain.current = run.catch(() => undefined);
    return run;
  };
  // Board patches (mode, open drawing, settings) merge latest-wins and go
  // through the same queue as autosaves; a failure retries without ever
  // overwriting a newer patch.
  const rememberBoard = (patch: Parameters<typeof api.updateBoardState>[0]) => {
    boardPendingRef.current = { ...boardPendingRef.current, ...patch };
    if (boardQueuedRef.current) return;
    boardQueuedRef.current = true;
    void enqueue(async () => {
      boardQueuedRef.current = false;
      const pending = boardPendingRef.current;
      if (!pending) return;
      boardPendingRef.current = null;
      try {
        await api.updateBoardState(pending);
      } catch {
        boardPendingRef.current = { ...pending, ...(boardPendingRef.current ?? {}) };
        setTimeout(() => rememberBoard({}), 900);
      }
    });
  };

  // ---- autosave: every stroke lands in the space data, debounced ----
  const documentFor = (m: Mode) =>
    m === "sketch"
      ? JSON.stringify({ ...syncSketch(sketchRef.current), curvePts: curvePtsRef.current })
      : m === "pixel"
        ? JSON.stringify(pixelRef.current)
        : JSON.stringify(threeRef.current);
  const pngFor = (m: Mode) => {
    if (m === "three") return screenshotRef.current?.().split(",")[1] ?? "";
    return canvasToPngBase64(
      m === "sketch"
        ? sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current })
        : pixelExportCanvas(pixelRef.current),
    );
  };
  /** A small preview for filing old work away: a full photo-backed sheet
   *  as PNG can be several megabytes and must never block the save. */
  const previewFor = (m: Mode) => {
    if (m === "three") {
      const png = pngFor(m);
      return png.length <= 1_500_000 ? png : "";
    }
    const full = m === "sketch"
      ? sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current })
      : pixelExportCanvas(pixelRef.current);
    const scale = Math.min(1, 512 / Math.max(full.width, full.height));
    if (scale >= 1) return canvasToPngBase64(full);
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(full.width * scale));
    small.height = Math.max(1, Math.round(full.height * scale));
    small.getContext("2d")?.drawImage(full, 0, 0, small.width, small.height);
    return canvasToPngBase64(small);
  };
  const modeEmpty = (m: Mode) =>
    m === "sketch"
      ? sketchIsEmpty(sketchRef.current)
      : m === "pixel"
        ? pixelRef.current.frames.every((f) => f.layers.every((l) => l.cells.every((c) => !c)))
        : threeRef.current.voxels.length === 0 && threeRef.current.objects.length === 0 && threeRef.current.lines.length === 0 && !threeRef.current.model && !threeRef.current.smooth;

  // Every operation that changes a document marks it dirty and bumps its
  // version. The queue sends only the latest state (strokes never pile up),
  // an empty board saves like any other, failures retry, and "Autosaved"
  // shows only after the server confirms the newest version.
  const queueThumbnail = (m: Mode, version: number, id: number, captured = "") => {
    thumbChain.current = thumbChain.current.then(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (autosaveVersions.current[m] !== version || autosaveDirty.current[m]) return;
        const pngBase64 = captured || pngFor(m);
        if (!pngBase64) return;
        try {
          await api.updateThumbnail({ id, pngBase64 });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 900));
        }
      }
    }).catch(() => undefined);
  };
  const queueAutosave = (m: Mode, delay: number) => {
    const timer = autosaveTimers.current[m];
    if (timer) clearTimeout(timer);
    autosaveTimers.current[m] = setTimeout(() => void enqueue(() => flushAutosave(m)), delay);
  };
  /** Another screen saved the same work a moment earlier and this save
   *  landed on top of it: the server rescued that version, and it goes
   *  on top of the undo stack here too, so Undo shows it instead of it
   *  being silently gone. */
  const keepRescued = (m: Mode, document: string | null) => {
    if (!document) return;
    try {
      const doc = JSON.parse(document) as Record<string, unknown>;
      if (m === "sketch" && doc.kind === "sketch") setSketchPast((p) => [...p.slice(-79), normalizeSketchDoc(doc)]);
      else if (m === "pixel" && doc.kind === "pixel") setPixelPast((p) => [...p.slice(-79), normalizePixelDoc(doc as { size: number; cells: (string | null)[] })]);
      else if (m === "three" && doc.kind === "three") setThreePast((p) => [...p.slice(-79), normalizeThreeDoc(doc as Partial<ThreeDoc>)]);
      else return;
      setNotice("Another device just changed this too. The latest save wins; its version remains in Undo.");
    } catch { /* the server kept it in the history either way */ }
  };
  const flushAutosave = async (m: Mode): Promise<void> => {
    if (!autosaveDirty.current[m]) return;
    autosaveDirty.current[m] = false;
    const version = autosaveVersions.current[m];
    const token = autosaveTokens.current[m];
    // 3D can only be photographed while it is on screen, so grab it now.
    const captured = m === "three" ? pngFor(m) : "";
    autosaveInFlightRef.current[m] = true;
    try {
      const saved = await api.autosaveDrawing({
        id: metaRefs.current[m].id,
        mode: m,
        title: metaRefs.current[m].title || defaultTitle(m),
        document: documentFor(m),
        pngBase64: "",
        baseUpdatedAt: syncedRef.current[m].id === metaRefs.current[m].id ? syncedRef.current[m].updatedAt : null,
      });
      autosaveRetries.current[m] = 0;
      if (autosaveTokens.current[m] !== token) return;
      syncedRef.current[m] = { id: saved.id, updatedAt: saved.saved_at };
      keepRescued(m, saved.rescued_document);
      setMeta(m, { id: saved.id, title: saved.title });
      setSaveStates((st) => ({
        ...st,
        [m]: autosaveDirty.current[m]
          ? { state: "saving" as const, at: st[m].at }
          : { state: "saved" as const, at: saved.saved_at },
      }));
      queueThumbnail(m, version, saved.id, captured);
    } catch {
      if (autosaveTokens.current[m] !== token) return;
      autosaveDirty.current[m] = true;
      autosaveRetries.current[m] = Math.min(5, autosaveRetries.current[m] + 1);
      setSaveStates((st) => ({ ...st, [m]: { state: "error" as const, at: st[m].at } }));
      queueAutosave(m, 600 * autosaveRetries.current[m]);
    } finally {
      autosaveInFlightRef.current[m] = false;
    }
  };
  const scheduleAutosave = (m: Mode, delay = 120) => {
    autosaveVersions.current[m] += 1;
    autosaveDirty.current[m] = true;
    setSaveStates((st) => ({ ...st, [m]: { state: "saving" as const, at: st[m].at } }));
    queueAutosave(m, delay);
  };
  const runAutosave = (m: Mode): Promise<void> => {
    const timer = autosaveTimers.current[m];
    if (timer) clearTimeout(timer);
    return enqueue(() => flushAutosave(m));
  };
  const flushAllAutosaves = async () => {
    for (const m of ["sketch", "pixel", "three"] as Mode[]) await flushAutosave(m);
  };

  const commitSketch = (next: SketchDoc) => {
    setSketchPast((p) => [...p.slice(-79), sketchRef.current]);
    setSketchFuture([]);
    setSketch(next);
    scheduleAutosave("sketch");
  };
  /** Selection and opacity save like everything else, but are not undo steps. */
  const changeSketch = (next: SketchDoc) => {
    setSketch(next);
    scheduleAutosave("sketch");
  };
  const mapSketchLayer = (doc: SketchDoc, id: string, fn: (layer: SketchLayer) => SketchLayer): SketchDoc => ({
    ...doc,
    layers: doc.layers.map((l) => (l.id === id ? fn(l) : l)),
  });
  /** Every pen, shape, text and eraser mark lands in the current layer only. */
  const addSketchShape = (shape: Shape) => {
    const doc = sketchRef.current;
    const seq = Math.max(0, ...doc.layers.flatMap((l) => l.shapes.map((x) => x.seq ?? 0))) + 1;
    commitSketch(mapSketchLayer(doc, doc.currentLayer, (l) => ({
      ...l, visible: true, shapes: [...l.shapes, { ...shape, seq }],
    })));
  };
  const uniqueLayerName = (names: string[], base = "Layer") => {
    if (base !== "Layer" && !names.includes(base)) return base;
    for (let n = base === "Layer" ? 1 : 2; ; n++) {
      const name = `${base} ${n}`;
      if (!names.includes(name)) return name;
    }
  };
  const commitPixel = (next: PixelDoc, before = pixelRef.current) => {
    setPixelPast((p) => [...p.slice(-79), before]);
    setPixelFuture([]);
    setPixel(next);
    scheduleAutosave("pixel");
  };
  const commitThree = (next: ThreeDoc, opts: { linked?: boolean } = {}) => {
    // link: remember which side the last edit left out of date, instead of
    // recomputing a mesh on every block tap. A linked board applies it when
    // the other tab is opened (or the switch is turned back on); an unlinked
    // board keeps both sides exactly as they are. Objects and lines need no
    // pending mark: linked they show on both sides, unlinked only in 3D.
    const cur = threeRef.current;
    let settled = next;
    if (opts.linked !== false) {
      if (next.voxels !== cur.voxels && next.smooth === cur.smooth) settled = { ...next, syncPending: "smooth" };
      else if (next.model !== cur.model && next.voxels === cur.voxels && next.model && (next.voxelsFromModel || !next.voxels.length)) {
        settled = { ...next, syncPending: "voxels" };
      } else if (next.smooth !== cur.smooth && next.voxels === cur.voxels) settled = { ...next, syncPending: null };
    }
    setThreePast((p) => [...p.slice(-79), threeRef.current]);
    setThreeFuture([]);
    setThree(settled);
    scheduleAutosave("three");
  };

  const historyDocs = <T,>(list: string[] | undefined, make: (doc: Record<string, unknown>) => T | null): T[] =>
    (list ?? []).flatMap((entry) => {
      try {
        const v = make(JSON.parse(entry) as Record<string, unknown>);
        return v ? [v] : [];
      } catch { return []; }
    });

  // `remote` is another screen's edit arriving by sync: the content is
  // replaced whole, but this screen keeps its tab, its pan/zoom, the layer
  // or frame it was looking at and (for 3D) whether it shows blocks or the
  // smooth thing — those were never the other screen's to move.
  const applyDrawing = (drawing: FullDrawing, opts: { keepHistory?: boolean; activate?: boolean; history?: SavedHistory; remote?: boolean } = {}): Mode | null => {
    try {
      const doc = JSON.parse(drawing.document) as Record<string, unknown>;
      if (doc.kind === "pixel") {
        if (opts.keepHistory) setPixelPast((p) => [...p.slice(-79), pixelRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "pixel" ? normalizePixelDoc(d as { size: number; cells: (string | null)[] }) : null;
          setPixelPast(historyDocs(opts.history?.past, make));
          setPixelFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.pixel = true;
        let next = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
        if (opts.remote) {
          historyFromRemoteRef.current.pixel = true;
          const frameId = pixelRef.current.frames[pixelRef.current.frameIndex]?.id;
          const layerId = pixelRef.current.frames[pixelRef.current.frameIndex]?.layers[pixelRef.current.layerIndex]?.id;
          const fi = next.frames.findIndex((f) => f.id === frameId);
          if (fi >= 0) {
            const li = next.frames[fi]?.layers.findIndex((l) => l.id === layerId) ?? -1;
            next = syncPixel({ ...next, frameIndex: fi, layerIndex: li >= 0 ? li : next.layerIndex });
          }
        }
        setPixel(next);
        syncedRef.current.pixel = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("pixel", { id: drawing.id, title: drawing.title });
        if (!opts.remote && opts.activate !== false) setView({ scale: 1, x: 0, y: 0 });
        if (opts.activate !== false) setMode("pixel");
        return "pixel";
      }
      if (doc.kind === "three") {
        if (opts.keepHistory) setThreePast((p) => [...p.slice(-79), threeRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "three" ? normalizeThreeDoc(d as Partial<ThreeDoc>) : null;
          setThreePast(historyDocs(opts.history?.past, make));
          setThreeFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.three = true;
        const next = normalizeThreeDoc(doc as Partial<ThreeDoc>);
        if (opts.remote) historyFromRemoteRef.current.three = true;
        setThree(opts.remote ? { ...next, view: threeRef.current.view } : next);
        syncedRef.current.three = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("three", { id: drawing.id, title: drawing.title });
        if (!opts.remote) setSelectedObject(null);
        if (opts.activate !== false) setMode("three");
        return "three";
      }
      if (doc.kind === "sketch" && (Array.isArray(doc.shapes) || Array.isArray(doc.layers))) {
        if (opts.keepHistory) setSketchPast((p) => [...p.slice(-79), sketchRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "sketch" ? normalizeSketchDoc(d) : null;
          setSketchPast(historyDocs(opts.history?.past, make));
          setSketchFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.sketch = true;
        // Old flat sketches migrate here: Background underneath, strokes above.
        const next = normalizeSketchDoc(doc);
        if (opts.remote) {
          historyFromRemoteRef.current.sketch = true;
          if (next.layers.some((l) => l.id === sketchRef.current.currentLayer)) {
            next.currentLayer = sketchRef.current.currentLayer;
          }
        }
        setSketch(next);
        // The sheet may have changed size under this screen (expansion, or
        // another device's Clear and reset to default): keep this screen's own zoom, but
        // never leave it staring at where the old paper used to be.
        setSketchView((v) => clampView(v, next.width, next.height));
        syncedRef.current.sketch = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("sketch", { id: drawing.id, title: drawing.title });
        if (!opts.remote) setCurvePts(Array.isArray(doc.curvePts) ? (doc.curvePts as Pt[]).slice(0, 2) : []);
        if (opts.activate !== false) setMode("sketch");
        return "sketch";
      }
      return null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (restoredRef.current || !board.data) return;
    restoredRef.current = true;
    const data = board.data;
    (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
      const drawing = data[m];
      if (drawing && applyDrawing(drawing, { activate: false, history: data.histories[m] })) {
        setSaveStates((s) => ({ ...s, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      } else historyReadyRef.current[m] = true;
    });
    setMode(data.active_mode);
    setRetentionDays(data.retention_days);
    setPhotoLink(data.photo_link);
    setAiLink(data.ai_link);
    setPhotoLinkLayerId(data.photo_link_layer_id);
    setAiLinkLayerId(data.ai_link_layer_id);
    try {
      const st = JSON.parse(data.settings || "{}") as Record<string, unknown>;
      const pick = <T,>(v: unknown, allowed: T[], fn: (v: T) => void) => {
        if (allowed.includes(v as T)) fn(v as T);
      };
      pick(st.sketchTool, SKETCH_TOOLS.map((t) => t.id), setSketchTool);
      pick(st.pixelTool, [...PIXEL_TOOLS.map((t) => t.id), "dither", "replace"] as PixelTool[], setPixelTool);
      pick(st.threeTool, THREE_TOOLS.map((t) => t.id), setThreeTool);
      if (typeof st.color === "string" && /^#[0-9a-f]{6}$/i.test(st.color)) setColor(st.color);
      pick(st.width, WIDTHS.map((w) => w.v), setWidth);
      if (typeof st.filled === "boolean") setFilled(st.filled);
      if (typeof st.pixelPerfect === "boolean") setPixelPerfect(st.pixelPerfect);
      if (typeof st.onion === "boolean") setOnion(st.onion);
      const sym = st.symmetry as { x?: unknown; y?: unknown } | undefined;
      if (sym) setSymmetry({ x: sym.x === true, y: sym.y === true });
      pick(st.ditherPattern, ["dots", "checker", "dense"] as DitherPattern[], setDitherPattern);
      if (typeof st.lineHeight === "number") setLineHeight(Math.min(MAX_SPACE, Math.max(0, st.lineHeight)));
      pick(st.blockChoice, [...BLOCKS.map((b) => b.id), "color"] as BlockChoice[], setBlockChoice);
      if (typeof st.threeSymmetry === "boolean") setThreeSymmetry(st.threeSymmetry);
      pick(st.voxelRes, [16, 24, 32], setVoxelRes);
      // Pan/zoom and the camera are temporary per-device parameters on
      // the server, not shared settings; old shared copies are ignored.
      if (typeof st.selectedObject === "string") setSelectedObject(st.selectedObject);
      const common = st.commonTools as Partial<Record<CommonArea, unknown>> | undefined;
      if (common) {
        const allowed: Record<CommonArea, string[]> = {
          sketch: [...SKETCH_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.sketch], pixel: [...PIXEL_TOOLS.map((t) => t.id), "dither", "replace", ...COMMON_FUNCTION_IDS.pixel],
          pixel3d: [...PIXEL3D_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.pixel3d], smooth3d: [...SMOOTH3D_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.smooth3d],
        };
        setCommonTools((old) => {
          const next = { ...old };
          (Object.keys(allowed) as CommonArea[]).forEach((area) => {
            const raw = common[area];
            if (!Array.isArray(raw)) return;
            const picked = [...new Set(raw.filter((v): v is string => typeof v === "string" && allowed[area].includes(v)))];
            if (picked.length) next[area] = picked;
          });
          return next;
        });
      }
    } catch { /* settings are a convenience; the drawings above are the real state */ }
    setBoardLoaded(true);
    // Restore runs once, from the first board response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.data]);

  useEffect(() => {
    if (board.isError && !restoredRef.current) {
      restoredRef.current = true;
      historyReadyRef.current = { sketch: true, pixel: true, three: true };
      setBoardLoaded(true);
      setNotice("The draft could not be loaded. Keep drawing; autosave will retry.");
    }
  }, [board.isError]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // Tools, colour and symmetry sync; pan/zoom and the 3D camera do not —
  // they are this screen's own view of the one shared project.
  useEffect(() => {
    if (!boardLoaded) return;
    const t = setTimeout(() => {
      rememberBoard({
        settings: JSON.stringify({
          sketchTool, pixelTool, threeTool, color, width, filled, symmetry, pixelPerfect,
          onion, ditherPattern, lineHeight, blockChoice, threeSymmetry, voxelRes, selectedObject, commonTools,
        }),
      });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardLoaded, sketchTool, pixelTool, threeTool, color, width, filled, symmetry,
    pixelPerfect, onion, ditherPattern, lineHeight, blockChoice, threeSymmetry, voxelRes, selectedObject, commonTools]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [isLarge, sheet]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px) and (min-height: 560px)");
    const update = () => setIsLarge(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // Fetch the original picture behind each Background layer once and keep it cached;
  // layers can be reordered, hidden and erased without refetching anything.
  // The one exception is a linked photo edited in place while link is on:
  // its id stays the same, so the picture is read fresh (no-store, the
  // blob key does not change) instead of the sketch keeping the old one
  // until a reopen — which is how the hidden linkage used to behave.
  const loadSketchImage = (id: number, fresh = false) => {
    if (sketchImagesLoadingRef.current.has(id)) return;
    sketchImagesLoadingRef.current.add(id);
    void api.getDrawing({ id }).then(async ({ drawing }) => {
      if (!drawing?.imageUrl) {
        sketchImagesLoadingRef.current.delete(id);
        return;
      }
      const src = fresh
        ? await fetch(drawing.imageUrl, { cache: "no-store" })
          .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("Photos"))))
          .then((b) => URL.createObjectURL(b))
          .catch(() => drawing.imageUrl ?? "")
        : drawing.imageUrl;
      const img = new Image();
      img.onload = () => {
        sketchImagesLoadingRef.current.delete(id);
        const next = new Map(sketchImagesRef.current);
        next.set(id, img);
        sketchImagesRef.current = next;
        setSketchImagesState(next);
        if (sketchImagesPendingSaveRef.current.delete(id)) scheduleAutosave("sketch");
        else if (metaRefs.current.sketch.id != null && sketchRef.current.layers.some((l) => l.image?.drawingId === id)) {
          // A picture that arrived by linkage or sync: the preview in
          // Assets should show the sketch as it now is, without writing
          // the document back over anybody's newer stroke.
          queueThumbnail("sketch", autosaveVersions.current.sketch, metaRefs.current.sketch.id);
        }
      };
      img.onerror = () => sketchImagesLoadingRef.current.delete(id);
      img.src = src;
    }).catch(() => sketchImagesLoadingRef.current.delete(id));
  };
  const sketchImageKey = sketch.layers.flatMap((l) => (l.image ? [l.image.drawingId] : [])).join(",");
  useEffect(() => {
    sketchImageKey.split(",").filter(Boolean).map(Number).forEach((id) => {
      if (!sketchImagesRef.current.has(id)) loadSketchImage(id);
    });
    // loadSketchImage is stable enough for this cache fill.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchImageKey]);
  const currentPhotoId = photoState.data?.current?.id ?? null;
  const currentPhotoAt = photoState.data?.current?.updated_at ?? "";
  useEffect(() => {
    if (currentPhotoId == null) return;
    const key = `${currentPhotoId}:${currentPhotoAt}`;
    if (photoSeenRef.current === key) return;
    const first = !photoSeenRef.current;
    photoSeenRef.current = key;
    if (first || !photoLinkRef.current) return;
    if (sketchRef.current.layers.some((l) => l.image?.drawingId === currentPhotoId)) {
      loadSketchImage(currentPhotoId, true);
    }
    // loadSketchImage reads the refs, not this render's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPhotoId, currentPhotoAt]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !boardLoaded) return;
    if (mode === "sketch") {
      const pts = sketchSelectionDraft
        ?? (sketchSelection ? sketchSelection.pts.map((p) => ({ x: p.x + (sketchMovePreview?.dx ?? 0), y: p.y + (sketchMovePreview?.dy ?? 0) })) : null);
      paintSketch(canvas, sketch, curvePts, sketchImages, draft, sketchView, pts ? {
        pts,
        image: sketchMovePreview?.image,
        x: sketchMovePreview ? sketchMovePreview.x + sketchMovePreview.dx : undefined,
        y: sketchMovePreview ? sketchMovePreview.y + sketchMovePreview.dy : undefined,
        opacity: sketchMovePreview?.opacity,
      } : null);
    }
    else if (mode === "pixel") paintPixel(canvas, pixel, view, onion);
    // sheet: coming back from Photos etc. remounts the canvas, and with
    // nothing else changed it must still be painted (a linked photo
    // otherwise only showed after a reopen).
  }, [mode, sheet, sketch, draft, curvePts, pixel, view, sketchView, box, sketchImages, onion, boardLoaded, sketchSelection, sketchSelectionDraft, sketchMovePreview]);

  useEffect(() => {
    if (sketchTool !== "select" || (sketchSelection && sketchSelection.layerId !== sketch.currentLayer)) clearSketchSelection();
    // clearSketchSelection only resets local editing state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchTool, sketch.currentLayer, sketchSelection?.layerId]);

  // Muse can rewrite the prompt from chat; pick it up unless the user is typing.
  useEffect(() => {
    if (!ai.data) return;
    if (!aiLinkBusyRef.current) {
      setAiLink(ai.data.ai_link);
      setAiLinkLayerId(ai.data.ai_link_layer_id);
    }
    if (aiDirtyRef.current) return;
    setAiPrompt(ai.data.prompt);
    if (["pixel", "product", "three", "illustration"].includes(ai.data.style)) setAiStyle(ai.data.style as AiStyle);
    if (["square", "portrait", "landscape"].includes(ai.data.size)) setAiSize(ai.data.size as AiSize);
  }, [ai.data]);

  useEffect(() => {
    if (!videoState.data || videoDirtyRef.current) return;
    setVideoPrompt(videoState.data.prompt);
    const kind = videoState.data.source_kind;
    if (["sketch", "pixel", "three", "ai", "drawing"].includes(kind)) {
      setVideoSource({ kind: kind as VideoSourceKind, id: videoState.data.source_id });
    }
  }, [videoState.data]);

  // Undo stacks sync to the server a beat after they change (through the
  // same serial queue as autosaves, so a brand-new drawing has its id by
  // then). Newest 40 steps, byte-capped — the in-page stack stays deeper.
  const syncHistory = (m: Mode, past: unknown[], future: unknown[]) => {
    if (!historyReadyRef.current[m]) return;
    // A stack that just arrived from another screen is not echoed back:
    // the editing screen saves its own newest stack a beat later, and an
    // echo of the slightly older copy could land on top of it.
    if (historyFromRemoteRef.current[m]) { historyFromRemoteRef.current[m] = false; return; }
    const p = past.slice(-40).map((d) => JSON.stringify(d));
    const f = future.slice(0, 40).map((d) => JSON.stringify(d));
    const total = () => p.reduce((a, s) => a + s.length, 0) + f.reduce((a, s) => a + s.length, 0);
    while (total() > 1_500_000 && p.length > 1) p.shift();
    while (total() > 1_500_000 && f.length > 0) f.pop();
    historyPayloadRef.current[m] = { past: p, future: f };
    const queue = (delay: number) => {
      const timer = historyTimers.current[m];
      if (timer) clearTimeout(timer);
      historyTimers.current[m] = setTimeout(() => void enqueue(async () => {
        const id = metaRefs.current[m].id;
        if (id == null) return; // the id arriving re-runs the effect
        try {
          await api.saveUndoHistory({ id, ...historyPayloadRef.current[m] });
        } catch {
          queue(2500);
        }
      }), delay);
    };
    queue(200);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("sketch", sketchPast, sketchFuture), [sketchPast, sketchFuture, sketchMeta.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("pixel", pixelPast, pixelFuture), [pixelPast, pixelFuture, pixelMeta.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("three", threePast, threeFuture), [threePast, threeFuture, threeMeta.id]);

  /** A sketch with no saved stack (drawn before v1.7, Muse write-back, or
   *  the stack already walked to its bottom) still undoes stroke by stroke:
   *  the strokes themselves are the record. Newest `seq` first across the
   *  visible layers; seq-less old work peels the current layer's last
   *  stroke, then the topmost visible layer's. Hidden layers are left
   *  alone, so an undo always changes something you can see. */
  const peelSketch = (doc: SketchDoc): SketchDoc | null => {
    const visible = doc.layers.filter((l) => l.visible && l.shapes.length);
    if (!visible.length) return null;
    let best: { layerId: string; index: number; seq: number } | null = null;
    visible.forEach((l) => l.shapes.forEach((shape, index) => {
      if (typeof shape.seq === "number" && (!best || shape.seq > best.seq)) {
        best = { layerId: l.id, index, seq: shape.seq };
      }
    }));
    const target = best
      ?? (() => {
        const layer = visible.find((l) => l.id === doc.currentLayer) ?? visible[visible.length - 1];
        return layer ? { layerId: layer.id, index: layer.shapes.length - 1, seq: 0 } : null;
      })();
    if (!target) return null;
    return mapSketchLayer(doc, target.layerId, (l) => ({
      ...l, shapes: l.shapes.filter((_, i) => i !== target.index),
    }));
  };

  const undo = () => {
    if (mode === "sketch") {
      const prev = sketchPast[sketchPast.length - 1] ?? peelSketch(sketchRef.current);
      if (!prev) return;
      if (sketchPast.length) setSketchPast(sketchPast.slice(0, -1));
      setSketchFuture((f) => [sketchRef.current, ...f]);
      setSketch(prev);
      setCurvePts([]);
    } else if (mode === "pixel") {
      const prev = pixelPast[pixelPast.length - 1];
      if (!prev) return;
      setPixelPast(pixelPast.slice(0, -1));
      setPixelFuture((f) => [pixelRef.current, ...f]);
      setPixel(prev);
    } else {
      const prev = threePast[threePast.length - 1];
      if (!prev) return;
      setThreePast(threePast.slice(0, -1));
      setThreeFuture((f) => [threeRef.current, ...f]);
      // Undoing a stroke never flips the link switch itself.
      setThree({ ...prev, syncViews: threeRef.current.syncViews });
    }
    scheduleAutosave(mode);
  };
  const redo = () => {
    if (mode === "sketch") {
      const next = sketchFuture[0];
      if (!next) return;
      setSketchFuture(sketchFuture.slice(1));
      setSketchPast((p) => [...p, sketchRef.current]);
      setSketch(next);
    } else if (mode === "pixel") {
      const next = pixelFuture[0];
      if (!next) return;
      setPixelFuture(pixelFuture.slice(1));
      setPixelPast((p) => [...p, pixelRef.current]);
      setPixel(next);
    } else {
      const next = threeFuture[0];
      if (!next) return;
      setThreeFuture(threeFuture.slice(1));
      setThreePast((p) => [...p, threeRef.current]);
      setThree({ ...next, syncViews: threeRef.current.syncViews });
    }
    scheduleAutosave(mode);
  };

  const isEmpty = modeEmpty(mode);
  const meta = mode === "sketch" ? sketchMeta : mode === "pixel" ? pixelMeta : threeMeta;
  const switchMode = (next: Mode) => {
    setMode(next);
    rememberBoard({ activeMode: next });
  };


  // ---- SketchGrab: outline first, operation second ----
  // The outline is local. A grab uploads the real transparent pixels of
  // the current layer as an image work, then one ordinary sketch commit
  // inserts it directly above its source (with a cut in the source for
  // move/recolour), so undo, autosave and every device see the same edit.
  const nextSketchSeq = (doc: SketchDoc) => Math.max(0, ...doc.layers.flatMap((l) => l.shapes.map((x) => x.seq ?? 0))) + 1;
  const cacheSketchImage = async (id: number, dataUrl: string) => {
    const img = new Image();
    await new Promise<void>((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => resolve();
      img.src = dataUrl;
    });
    if (!img.naturalWidth) return;
    const next = new Map(sketchImagesRef.current);
    next.set(id, img);
    sketchImagesRef.current = next;
    setSketchImagesState(next);
  };
  const uploadSketchPixels = async (canvas: HTMLCanvasElement, title: string, editLog: string[]) => {
    const dataUrl = canvas.toDataURL("image/png");
    const uploaded = await api.uploadPhoto({
      title: title.slice(0, 80),
      document: JSON.stringify({
        kind: "photo", width: canvas.width, height: canvas.height,
        originalFormat: "PNG", storedFormat: "PNG", editLog, sunnyStatus: "idle",
      }),
      imageBase64: dataUrl.split(",")[1] ?? "",
      mimeType: "image/png",
      openInPhoto: false,
    });
    await cacheSketchImage(uploaded.photo.id, dataUrl);
    return uploaded.photo.id;
  };
  const finishSketchGrab = async (
    selection: SketchSelection,
    canvas: HTMLCanvasElement,
    bounds: { x: number; y: number; width: number; height: number },
    options: { cut: boolean; dx?: number; dy?: number; busy: string; done: string },
  ) => {
    const before = sketchRef.current;
    if (before.layers.length >= MAX_SKETCH_LAYERS) {
      setNotice(`Already ${MAX_SKETCH_LAYERS} layers. Delete one before grabbing.`);
      return false;
    }
    setSketchSelectionBusy(options.busy);
    try {
      const sourceName = before.layers.find((l) => l.id === selection.layerId)?.name ?? "current layer";
      const drawingId = await uploadSketchPixels(canvas, `Grab · ${sourceName}`, ["SketchGrab"]);
      const doc = sketchRef.current;
      const at = doc.layers.findIndex((l) => l.id === selection.layerId);
      const source = doc.layers[at];
      if (!source || doc.layers.length >= MAX_SKETCH_LAYERS) {
        setNotice("The grabbed image was saved, but the original layer is gone, so it was not put into the drawing.");
        return false;
      }
      const layers = doc.layers.map((l) => l.id === selection.layerId && options.cut
        ? { ...l, visible: true, shapes: [...l.shapes, { t: "cut" as const, pts: selection.pts, seq: nextSketchSeq(doc) }] }
        : l);
      const layer = newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name), "Grab"), {
        opacity: source.opacity,
        image: {
          drawingId,
          x: bounds.x + (options.dx ?? 0),
          y: bounds.y + (options.dy ?? 0),
          width: bounds.width,
          height: bounds.height,
        },
      });
      layers.splice(at + 1, 0, layer);
      setDraft(null);
      clearSketchSelection();
      commitSketch({ ...doc, layers, currentLayer: layer.id });
      void invalidate();
      setNotice(options.done);
      return true;
    } catch {
      setNotice("The grab was not saved. The drawing is unchanged; try again.");
      return false;
    } finally {
      setSketchSelectionBusy("");
    }
  };
  const grabbedSketchRegion = () => {
    const selection = sketchSelectionRef.current;
    const doc = sketchRef.current;
    const layer = selection ? doc.layers.find((l) => l.id === selection.layerId) : undefined;
    if (!selection || !layer) return null;
    if (layer.image && !sketchImagesRef.current.has(layer.image.drawingId)) {
      setNotice("This layer’s original image has not loaded yet. Wait a moment and grab again.");
      return null;
    }
    const grabbed = grabLayerRegion(doc, layer, selection.pts, sketchImagesRef.current);
    if (!grabbed) setNotice("This layer is empty in the selection, so there is nothing to grab. Check the selected layer.");
    return grabbed ? { selection, layer, ...grabbed } : null;
  };
  const grabSketchToLayer = async () => {
    const grabbed = grabbedSketchRegion();
    if (!grabbed) return;
    await finishSketchGrab(grabbed.selection, grabbed.canvas, grabbed.bounds, {
      cut: false, busy: "Grabbing into a new layer…",
      done: "Grabbed into a new layer just above the original. The original is untouched; Undo removes it.",
    });
  };
  const recolourSketchSelection = async () => {
    const grabbed = grabbedSketchRegion();
    if (!grabbed) return;
    await finishSketchGrab(grabbed.selection, recolourRegion(grabbed.canvas, color), grabbed.bounds, {
      cut: true, busy: "Recolouring the selection…",
      done: "Selection changed to the current colour; everywhere else is untouched. Undo brings it back.",
    });
  };
  const deleteSketchSelection = () => {
    const selection = sketchSelectionRef.current;
    const doc = sketchRef.current;
    if (!selection || !doc.layers.some((l) => l.id === selection.layerId)) return;
    clearSketchSelection();
    commitSketch(mapSketchLayer(doc, selection.layerId, (l) => ({
      ...l, visible: true, shapes: [...l.shapes, { t: "cut" as const, pts: selection.pts, seq: nextSketchSeq(doc) }],
    })));
    setNotice("Selection deleted from the current layer only; Undo restores it.");
  };

  // ---- 2D pointer handling ----
  const pointOf = (e: ReactPointerEvent<HTMLCanvasElement>): Pt => {
    const rect = e.currentTarget.getBoundingClientRect();
    const logical = mode === "sketch"
      ? { w: sketchRef.current.width, h: sketchRef.current.height }
      : { w: BOARD, h: BOARD };
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * logical.w),
      y: Math.round(((e.clientY - rect.top) / rect.height) * logical.h),
    };
  };
  const cellOf = (p: Pt): Cell | null => {
    const size = pixelRef.current.size;
    const x = Math.floor((p.x - view.x) / view.scale / (BOARD / size));
    const y = Math.floor((p.y - view.y) / view.scale / (BOARD / size));
    return x >= 0 && y >= 0 && x < size && y < size ? [x, y] : null;
  };

  /** Canvas pixels to sheet pixels, through this screen's own pan/zoom. */
  const sheetPoint = (raw: Pt): Pt => ({
    x: Math.round((raw.x - sketchView.x) / sketchView.scale + sketchRef.current.originX),
    y: Math.round((raw.y - sketchView.y) / sketchView.scale + sketchRef.current.originY),
  });
  const viewSize = () => (mode === "sketch"
    ? { w: sketchRef.current.width, h: sketchRef.current.height }
    : { w: BOARD, h: BOARD });
  const report2dCoordinate = (raw: Pt) => {
    if (mode === "sketch") {
      const at = sheetPoint(raw);
      setCoordinate({ mode, x: at.x, y: at.y });
    } else if (mode === "pixel") {
      const cell = cellOf(raw);
      if (cell) setCoordinate({ mode, x: cell[0], y: cell[1] });
    }
  };
  const setLocalView = (next: PixelView) => {
    const { w, h } = viewSize();
    if (mode === "sketch") setSketchView(clampView(next, w, h));
    else setView(clampView(next, w, h));
  };

  const paintStroke = () => {
    const s = strokeRef.current;
    if (!s) return;
    const cells = [...activeLayer(s.before).cells];
    const value = s.tool === "eraser" ? null : color;
    const points = pixelPerfect ? pixelPerfectCells(s.points) : s.points;
    mirrorCells(points, s.before.size, symmetry).forEach(([x, y]) => {
      cells[y * s.before.size + x] = value;
    });
    setPixel(withActiveCells(s.before, cells));
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointers */ }
    const raw = pointOf(e);
    report2dCoordinate(raw);
    canvasPointersRef.current.set(e.pointerId, raw);
    if (canvasPointersRef.current.size === 2) {
      // A second finger means look, not draw: the stroke it interrupted
      // is put back exactly as it was, then pinch zooms and the pair
      // travelling together pans.
      setDraft(null);
      setSketchSelectionDraft(null);
      setSketchMovePreview(null);
      sketchSelectionDragRef.current = null;
      dragStart.current = null;
      panRef.current = null;
      if (strokeRef.current) { setPixel(strokeRef.current.before); strokeRef.current = null; }
      const [a, b] = [...canvasPointersRef.current.values()];
      pinchRef.current = a && b
        ? { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
        : null;
      return;
    }
    if (canvasPointersRef.current.size > 2) return;
    const p = mode === "sketch" ? sheetPoint(raw) : raw;
    if (mode === "pixel") {
      if (pixelTool === "move") {
        panRef.current = { at: p, view };
        return;
      }
      const cell = cellOf(p);
      if (!cell) return;
      if (pixelTool === "picker") {
        const picked = pixelRef.current.cells[cell[1] * pixelRef.current.size + cell[0]];
        if (picked) {
          setColor(picked);
          setPixelTool("pen");
          setNotice("Colour picked up. Keep drawing.");
        } else setNotice("This cell is empty and has no colour.");
        return;
      }
      if (pixelTool === "fill" || pixelTool === "dither") {
        let doc = pixelRef.current;
        mirrorCells([cell], doc.size, symmetry).forEach(([x, y]) => {
          doc = pixelTool === "fill"
            ? withActiveCells(doc, floodFill(doc, x, y, color))
            : ditherFill(doc, x, y, color, ditherPattern);
        });
        commitPixel(doc);
        return;
      }
      if (pixelTool === "replace") {
        const next = replaceColor(pixelRef.current, cell[0], cell[1], color);
        if (next) {
          commitPixel(next);
          setNotice("All matching colour replaced");
        } else setNotice("This cell is empty. Tap a colour.");
        return;
      }
      strokeRef.current = { before: pixelRef.current, last: cell, start: cell, points: [cell], tool: pixelTool };
      paintStroke();
      return;
    }
    if (sketchTool === "move") {
      panRef.current = { at: raw, view: sketchView };
      return;
    }
    // Drawing into a hidden layer would look like nothing happened.
    const current = currentSketchLayer(sketchRef.current);
    if (!current.visible) {
      changeSketch(mapSketchLayer(sketchRef.current, current.id, (l) => ({ ...l, visible: true })));
      setNotice(`“${current.name}” was hidden and is now shown; this is the layer being drawn.`);
    }
    if (sketchTool === "select") {
      if (sketchSelectionBusy) return;
      const selection = sketchSelectionRef.current;
      if (sketchSelectionMoving && selection) {
        if (!pointInRegion(p, selection.pts)) {
          setNotice("Hold inside the orange selection and drag to move what was grabbed.");
          return;
        }
        const grabbed = grabbedSketchRegion();
        if (!grabbed) return;
        sketchSelectionDragRef.current = { kind: "move", start: p };
        setDraft({ t: "cut", pts: selection.pts });
        setSketchMovePreview({
          dx: 0, dy: 0, image: grabbed.canvas,
          x: grabbed.bounds.x, y: grabbed.bounds.y, opacity: grabbed.layer.opacity,
        });
        return;
      }
      setSketchSelection(null);
      setSketchSelectionMoving(false);
      setSketchMovePreview(null);
      sketchSelectionDragRef.current = { kind: sketchSelectKind, start: p };
      setSketchSelectionDraft(sketchSelectKind === "rect" ? rectRegion(p, p) : [p]);
      return;
    }
    if (sketchTool === "text") {
      setTextAt(p);
      setTextValue("");
      setSheet("text");
      return;
    }
    if (sketchTool === "curve") {
      const pts = [...curvePts, p];
      if (pts.length < 3) { setCurvePts(pts); scheduleAutosave("sketch"); }
      else {
        const [a, bend, b] = pts as [Pt, Pt, Pt];
        const c = { x: Math.round(2 * bend.x - (a.x + b.x) / 2), y: Math.round(2 * bend.y - (a.y + b.y) / 2) };
        addSketchShape({ t: "curve", color, w: width, a, c, b });
        setCurvePts([]);
      }
      return;
    }
    dragStart.current = p;
    if (sketchTool === "pen" || sketchTool === "eraser") {
      setDraft({ t: sketchTool, color, w: sketchTool === "eraser" ? width * 4 : width, pts: [p] });
    } else {
      setDraft({ t: sketchTool, color, w: width, fill: filled, a: p, b: p });
    }
  };

  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const raw = pointOf(e);
    report2dCoordinate(raw);
    if (canvasPointersRef.current.has(e.pointerId)) canvasPointersRef.current.set(e.pointerId, raw);
    if (canvasPointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...canvasPointersRef.current.values()];
      if (a && b) {
        const { w, h } = viewSize();
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const before = pinchRef.current;
        const zoomed = zoomViewAt(mode === "sketch" ? sketchView : view, d / before.d, mid.x, mid.y, w, h);
        setLocalView({ ...zoomed, x: zoomed.x + (mid.x - before.mid.x), y: zoomed.y + (mid.y - before.mid.y) });
        pinchRef.current = { d, mid };
      }
      return;
    }
    const p = mode === "sketch" ? sheetPoint(raw) : raw;
    if (mode === "pixel") {
      if (panRef.current) {
        const { at, view: v } = panRef.current;
        setView(clampView({ scale: v.scale, x: v.x + (raw.x - at.x), y: v.y + (raw.y - at.y) }, BOARD, BOARD));
        return;
      }
      const s = strokeRef.current;
      if (!s) return;
      const cell = cellOf(p);
      if (!cell || (cell[0] === s.last[0] && cell[1] === s.last[1])) return;
      if (s.tool === "line") s.points = lineCells(s.start, cell);
      else s.points = [...s.points, ...lineCells(s.last, cell).slice(1)];
      s.last = cell;
      paintStroke();
      return;
    }
    if (panRef.current) {
      const { at, view: v } = panRef.current;
      setSketchView(clampView({ scale: v.scale, x: v.x + (raw.x - at.x), y: v.y + (raw.y - at.y) }, sketchRef.current.width, sketchRef.current.height));
      return;
    }
    const selectionDrag = sketchSelectionDragRef.current;
    if (selectionDrag) {
      if (selectionDrag.kind === "rect") setSketchSelectionDraft(rectRegion(selectionDrag.start, p));
      else if (selectionDrag.kind === "lasso") {
        const pts = sketchSelectionDraftRef.current ?? [selectionDrag.start];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 4) setSketchSelectionDraft([...pts, p]);
      } else {
        const preview = sketchMovePreviewRef.current;
        const doc = sketchRef.current;
        if (preview) {
          setSketchMovePreview({
            ...preview,
            dx: Math.min(doc.originX + doc.width - preview.x - preview.image.width, Math.max(doc.originX - preview.x, p.x - selectionDrag.start.x)),
            dy: Math.min(doc.originY + doc.height - preview.y - preview.image.height, Math.max(doc.originY - preview.y, p.y - selectionDrag.start.y)),
          });
        }
      }
      return;
    }
    const d = draftRef.current;
    if (!d || !dragStart.current) return;
    if (d.t === "pen" || d.t === "eraser") {
      const last = d.pts[d.pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 4) setDraft({ ...d, pts: [...d.pts, p] });
    } else if (d.t === "line" || d.t === "rect" || d.t === "ellipse" || d.t === "arrow") {
      setDraft({ ...d, b: p });
    }
  };

  const onUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    report2dCoordinate(pointOf(e));
    const wasPinch = pinchRef.current != null;
    canvasPointersRef.current.delete(e.pointerId);
    if (wasPinch) {
      if (canvasPointersRef.current.size < 2) pinchRef.current = null;
      return;
    }
    if (mode === "pixel") {
      panRef.current = null;
      const s = strokeRef.current;
      strokeRef.current = null;
      if (s) {
        setPixelPast((p) => [...p.slice(-79), s.before]);
        setPixelFuture([]);
        scheduleAutosave("pixel");
      }
      return;
    }
    const selectionDrag = sketchSelectionDragRef.current;
    if (selectionDrag) {
      sketchSelectionDragRef.current = null;
      if (selectionDrag.kind === "move") {
        const selection = sketchSelectionRef.current;
        const preview = sketchMovePreviewRef.current;
        if (!selection || !preview || (preview.dx === 0 && preview.dy === 0)) {
          setDraft(null);
          setSketchMovePreview(null);
          return;
        }
        void finishSketchGrab(selection, preview.image, {
          x: preview.x, y: preview.y, width: preview.image.width, height: preview.image.height,
        }, {
          cut: true, dx: preview.dx, dy: preview.dy, busy: "Moving the selection…",
          done: "Selection moved and its old place is empty; Undo brings it back.",
        }).then((ok) => {
          if (!ok) { setDraft(null); setSketchMovePreview(null); }
        });
        return;
      }
      const rawPts = sketchSelectionDraftRef.current ?? [];
      const pts = selectionDrag.kind === "lasso" ? slimPts(rawPts) : rawPts;
      const bounds = pts.length ? regionBounds(pts, sketchRef.current) : { width: 0, height: 0 };
      setSketchSelectionDraft(null);
      if (pts.length >= 3 && bounds.width >= 8 && bounds.height >= 8) {
        setSketchSelection({ layerId: sketchRef.current.currentLayer, pts });
        setNotice("Selected. Now choose grab as layer, move, delete or recolour.");
      } else {
        setSketchSelection(null);
        setNotice("The selection is too small. Hold and drag it larger.");
      }
      return;
    }
    if (panRef.current) { panRef.current = null; return; }
    const d = draftRef.current;
    dragStart.current = null;
    setDraft(null);
    if (!d) return;
    if ((d.t === "line" || d.t === "rect" || d.t === "ellipse" || d.t === "arrow") && Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) < 6) return;
    addSketchShape(d.t === "pen" || d.t === "eraser" ? { ...d, pts: slimPts(d.pts) } : d);
  };

  const zoom = (factor: number) => {
    setView((v) => zoomViewAt(v, factor, BOARD / 2, BOARD / 2, BOARD, BOARD));
  };
  const zoomSketch = (factor: number) => {
    const { width, height } = sketchRef.current;
    setSketchView((v) => zoomViewAt(v, factor, width / 2, height / 2, width, height));
  };
  /** A mouse wheel zooms where it points, on the big screens. */
  const onCanvasWheel = (e: { clientX: number; clientY: number; deltaY: number; currentTarget: HTMLCanvasElement }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = viewSize();
    const at = { x: ((e.clientX - rect.left) / rect.width) * w, y: ((e.clientY - rect.top) / rect.height) * h };
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    if (mode === "sketch") setSketchView((v) => zoomViewAt(v, factor, at.x, at.y, w, h));
    else setView((v) => zoomViewAt(v, factor, at.x, at.y, w, h));
  };

  // ---- formal save (autosave already keeps Muse in sync; no send flow) ----
  const save = useMutation({
    mutationFn: async () => {
      const m = modeRef.current;
      const timer = autosaveTimers.current[m];
      if (timer) clearTimeout(timer);
      return enqueue(async () => {
        autosaveDirty.current[m] = false;
        try {
          const saved = await api.saveDrawing({
            id: metaRefs.current[m].id,
            title: (metaRefs.current[m].title || defaultTitle(m)).slice(0, 60),
            document: documentFor(m),
            pngBase64: pngFor(m),
            baseUpdatedAt: syncedRef.current[m].id === metaRefs.current[m].id ? syncedRef.current[m].updatedAt : null,
          });
          syncedRef.current[m] = { id: saved.id, updatedAt: saved.saved_at };
          keepRescued(m, saved.rescued_document);
          setMeta(m, { id: saved.id, title: saved.title });
          return { mode: m };
        } catch (e) {
          autosaveDirty.current[m] = true;
          queueAutosave(m, 900);
          throw e;
        }
      });
    },
    onSuccess: (r) => {
      if (!autosaveDirty.current[r.mode]) {
        setSaveStates((s) => ({ ...s, [r.mode]: { state: "saved" as const, at: new Date().toISOString() } }));
      }
      setNotice("Saved. To ask Muse to change it, just speak in chat.");
    },
    onError: () => setNotice("Not saved. Please try again. The drawing is still on the board and autosave will retry."),
    onSettled: invalidate,
  });

  const openDrawing = useMutation({
    mutationFn: async (input: { id: number; keepHistory?: boolean; successNotice?: string; result?: MuseResult }) => {
      // Nothing unsaved may be replaced: flush first, and stop if it failed.
      await enqueue(flushAllAutosaves);
      if ((["sketch", "pixel", "three"] as Mode[]).some((m) => autosaveDirty.current[m])) {
        throw new Error("A drawing is not saved yet and is retrying. Open it after it saves.");
      }
      const [got, history] = await Promise.all([
        api.getDrawing({ id: input.id }),
        input.keepHistory ? Promise.resolve(undefined) : api.getUndoHistory({ id: input.id }).catch(() => undefined),
      ]);
      return { ...got, history, input };
    },
    onSuccess: ({ drawing, history, input }) => {
      if (!drawing) {
        setNotice("This drawing was not found.");
        return;
      }
      const m = applyDrawing(drawing, { keepHistory: input.keepHistory, history });
      if (!m) {
        setNotice("This has only an image. Tap View large image.");
        return;
      }
      autosaveTokens.current[m] += 1;
      autosaveVersions.current[m] += 1;
      autosaveDirty.current[m] = false;
      rememberBoard({
        activeMode: m,
        ...(m === "sketch" ? { sketchId: drawing.id } : m === "pixel" ? { pixelId: drawing.id } : { threeId: drawing.id }),
      });
      setSaveStates((s) => ({ ...s, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      if (input.result) setMuseResult(input.result);
      setSheet(null);
      setNotice(input.successNotice ?? (drawing.origin === "sunny" ? "Muse edited this; your further changes will automatically save as yours." : "Opened. Keep drawing."));
    },
    onError: (e) => setNotice(e instanceof Error && e.message.includes("not saved") ? e.message : "Could not open it. Please try again."),
  });

  // A version Muse writes back from chat lands straight on the control
  // device. Every other screen gets the same content by sync, in the area
  // it belongs to, without being carried off the tab it is on.
  useEffect(() => {
    if (!drawings.data) return;
    const rows = drawings.data.drawings.filter((d) => !d.trashed_at && d.origin === "sunny" && d.source_id != null && ["sketch", "pixel", "three"].includes(d.mode));
    if (!seenMuseRef.current) {
      seenMuseRef.current = new Set(rows.map((d) => d.id));
      return;
    }
    const fresh = rows.filter((d) => !seenMuseRef.current?.has(d.id));
    if (!fresh.length) return;
    if (!deviceState) return; // the first heartbeat says who is being controlled
    rows.forEach((d) => seenMuseRef.current?.add(d.id));
    const found = fresh[0];
    if (!found || found.source_id == null) return;
    if (deviceState.control.device_id !== thisDeviceId) {
      const who = deviceState.devices.find((d) => d.id === deviceState.control.device_id);
      setNotice(`Muse finished editing and the content has synchronised${who ? ` (currently controlling ${who.name}; this device will not jump there)` : ""}`);
      return;
    }
    // Sync may have brought the content already; then landing it is just
    // showing its tab, not opening it over itself (which would put a
    // no-change step on the undo stack).
    if (metaRefs.current[found.mode as Mode]?.id === found.id) {
      setMode(found.mode as Mode);
      setSheet(null);
      setMuseResult({ sourceId: found.source_id, polishedId: found.id, note: found.note, showing: "sunny" });
      setNotice("Muse finished editing; it is on the board.");
      return;
    }
    openDrawing.mutate({
      id: found.id,
      keepHistory: true,
      successNotice: "Muse finished editing; it is on the board.",
      result: { sourceId: found.source_id, polishedId: found.id, note: found.note, showing: "sunny" },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings.data, deviceState?.control.device_id]);

  const handleDeleted = (ids: number[]) => {
    ids.forEach((id) => {
      // Deleting what is open blanks that board too, so the next stroke
      // cannot resurrect the deleted drawing.
      (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
        if (metaRefs.current[m].id !== id) return;
        autosaveTokens.current[m] += 1;
        autosaveVersions.current[m] += 1;
        autosaveDirty.current[m] = false;
        setMeta(m, { id: null, title: "" });
        setSaveStates((st) => ({ ...st, [m]: { state: "idle" as const } }));
        if (m === "sketch") { setSketch(emptySketch()); setCurvePts([]); setSketchPast([]); setSketchFuture([]); }
        else if (m === "pixel") { setPixel(emptyPixel(pixelRef.current.size)); setPixelPast([]); setPixelFuture([]); }
        else { setThree(emptyThree()); setSelectedObject(null); setThreePast([]); setThreeFuture([]); }
      });
      // A Background original deleted into the bin keeps its layer: the file is
      // still there, cleanup protects an original still in use, and
      // fetching it back must find the sketch exactly as it was.
      if (videoSource.id === id) setVideoSource({ kind: "sketch", id: null });
    });
    void queryClient.invalidateQueries({ queryKey: ["ai"] });
  };
  const newDrawing = async (m: Mode) => {
    await runAutosave(m);
    if (autosaveDirty.current[m]) {
      setNotice("The previous drawing is not saved yet and is retrying. Create a new one after it saves.");
      return;
    }
    autosaveTokens.current[m] += 1;
    setMeta(m, { id: null, title: "" });
    setSaveStates((s) => ({ ...s, [m]: { state: "idle" as const } }));
    if (m === "sketch") {
      commitSketch(emptySketch());
      setCurvePts([]);
    } else if (m === "pixel") {
      commitPixel(emptyPixel(pixelRef.current.size));
      setView({ scale: 1, x: 0, y: 0 });
    } else {
      commitThree(emptyThree(), { linked: false });
      setSelectedObject(null);
    }
    switchMode(m);
    setSheet(null);
    setMuseResult(null);
    setNotice("New sheet. The previous one is in Assets, and Undo can also restore it.");
  };


  // ---- Multi-device heartbeat and content synchronisation ----
  // One cloud project, several screens. Every two seconds this screen
  // says it is here, which tab it is on and where it is looking (its own
  // pan/zoom and 3D camera, saved per device on the server), and gets
  // back the online list, the control choice and the cloud version of
  // each editable area. Behind in an area, it fetches just that document
  // — never while a finger is down, a stroke is unsaved or a save is in
  // flight, so the stroke being drawn is never replaced under the hand.
  // photo/audio/AI Image/video/live frame already poll their own state the same way.
  const syncRemoteMode = async (m: Mode, remote: DeviceControl["sync"][Mode], serverNow: string) => {
    if (remoteSyncingRef.current[m] || autosaveDirty.current[m] || autosaveInFlightRef.current[m] || pointerDownRef.current > 0) return;
    if (!remote) {
      const localId = metaRefs.current[m].id;
      if (localId != null && syncedRef.current[m].id === localId) {
        handleDeleted([localId]);
        syncedRef.current[m] = { id: null, updatedAt: null };
      }
      return;
    }
    if (syncedRef.current[m].id === remote.id && syncedRef.current[m].updatedAt === remote.updated_at) {
      if (metaRefs.current[m].title !== remote.title) setMeta(m, { id: remote.id, title: remote.title });
      return;
    }
    // Give the editing screen's undo stack (saved a beat after its
    // autosave) time to land, so the stack that arrives is the newest.
    if (new Date(serverNow).getTime() - new Date(remote.updated_at).getTime() < 600) return;
    remoteSyncingRef.current[m] = true;
    try {
      const keepHistory = remote.origin === "sunny" && syncedRef.current[m].id !== remote.id;
      const [{ drawing }, history] = await Promise.all([
        api.getDrawing({ id: remote.id }),
        keepHistory ? Promise.resolve(undefined) : api.getUndoHistory({ id: remote.id }).catch(() => undefined),
      ]);
      if (!drawing || autosaveDirty.current[m] || autosaveInFlightRef.current[m] || pointerDownRef.current > 0) return;
      if (applyDrawing(drawing, { activate: false, remote: true, keepHistory, history })) {
        setSaveStates((st) => ({ ...st, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      }
    } catch { /* the next heartbeat tries again */ }
    finally { remoteSyncingRef.current[m] = false; }
  };
  heartbeatRef.current = async () => {
    if (heartbeatBusyRef.current) return;
    heartbeatBusyRef.current = true;
    try {
      const areas = ["ai", "photo", "video", "audio", "live", "gallery", "settings", "help"] as const;
      const open = sheetRef.current;
      const area = open && (areas as readonly string[]).includes(open)
        ? open as typeof areas[number]
        : modeRef.current === "three"
          ? (shownView(threeRef.current) === "voxel" ? "pixel3d" as const : "three" as const)
          : modeRef.current;
      const title = area === "photo" ? photoState.data?.current?.title ?? ""
        : area === "audio" ? audioState.data?.current?.title ?? ""
        : area === "ai" ? ai.data?.current?.title ?? ""
        : metaRefs.current[modeRef.current].title;
      const next = await api.heartbeatBoardDevice({
        id: thisDeviceId,
        ...inferredDevice(),
        area,
        currentTitle: title.slice(0, 80),
        sketchId: metaRefs.current.sketch.id,
        pixelId: metaRefs.current.pixel.id,
        threeId: metaRefs.current.three.id,
        visible: document.visibilityState !== "hidden",
        views: viewsSettledRef.current
          ? { sketch: sketchView, pixel: view, camera: cameraRef.current, coordinateFontSize }
          : null,
        lastInteractionAt: lastInteractionRef.current,
      });
      setDeviceState(next);
      if (!viewsSettledRef.current) {
        viewsSettledRef.current = true;
        const kept = next.devices.find((d) => d.id === thisDeviceId)?.views;
        if (kept) {
          setSketchView(clampView(kept.sketch, sketchRef.current.width, sketchRef.current.height));
          setView(clampView(kept.pixel, BOARD, BOARD));
          cameraRef.current = kept.camera;
          setCoordinateFontSize(kept.coordinateFontSize);
          setCameraVersion((v) => v + 1);
        }
      }
      setRetentionDays(next.sync.retention_days);
      // One switch for the whole board; a screen in the middle of flipping
      // it keeps its own answer until the server replies.
      if (!photoLinkBusyRef.current) {
        setPhotoLink(next.sync.photo_link);
        setPhotoLinkLayerId(next.sync.photo_link_layer_id);
      }
      if (!aiLinkBusyRef.current) {
        setAiLink(next.sync.ai_link);
        setAiLinkLayerId(next.sync.ai_link_layer_id);
      }
      (["sketch", "pixel", "three"] as Mode[]).forEach((m) => void syncRemoteMode(m, next.sync[m], next.server_now));
    } catch { /* offline for a beat; the next heartbeat says it all again */ }
    finally { heartbeatBusyRef.current = false; }
  };
  useEffect(() => {
    if (!boardLoaded) return;
    void heartbeatRef.current();
    const t = setInterval(() => void heartbeatRef.current(), 2000);
    const again = () => void heartbeatRef.current();
    document.addEventListener("visibilitychange", again);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", again); };
  }, [boardLoaded]);
  useEffect(() => {
    if (boardLoaded && viewsSettledRef.current) void heartbeatRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordinateFontSize]);
  // Switching tab says so at once, not up to two seconds later.
  useEffect(() => {
    if (boardLoaded) void heartbeatRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sheet]);
  useEffect(() => {
    const down = () => { pointerDownRef.current += 1; lastInteractionRef.current = Date.now(); };
    const up = () => { pointerDownRef.current = Math.max(0, pointerDownRef.current - 1); lastInteractionRef.current = Date.now(); };
    const touched = () => { lastInteractionRef.current = Date.now(); };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", touched);
    window.addEventListener("wheel", touched, { passive: true });
    const released = () => { pointerDownRef.current = 0; };
    window.addEventListener("blur", released);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", touched);
      window.removeEventListener("wheel", touched);
      window.removeEventListener("blur", released);
    };
  }, []);

  // ---- video zone: any drawing + an action prompt, generated in the background ----
  const syncVideo = (prompt: string, source: VideoSource) => {
    videoDirtyRef.current = true;
    videoPendingRef.current = { prompt, source };
    if (videoTimerRef.current) clearTimeout(videoTimerRef.current);
    videoTimerRef.current = setTimeout(() => void enqueue(flushVideo), 250);
  };
  const flushVideo = async () => {
    const pending = videoPendingRef.current;
    if (!pending) return;
    videoPendingRef.current = null;
    try {
      await api.updateVideoState({
        prompt: pending.prompt, sourceKind: pending.source.kind, sourceId: pending.source.id,
      });
      if (!videoPendingRef.current) videoDirtyRef.current = false;
    } catch {
      videoPendingRef.current = videoPendingRef.current ?? pending;
      videoTimerRef.current = setTimeout(() => void enqueue(flushVideo), 1000);
    }
  };
  const chooseVideoSource = (source: VideoSource) => {
    setVideoSource(source);
    setVideoError("");
    syncVideo(videoPrompt, source);
  };
  const imageUrlToCanvas = async (url: string): Promise<HTMLCanvasElement> => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("This image could not be read. Choose another or try again."));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")?.drawImage(img, 0, 0);
    return canvas;
  };
  const canvasToVideoImage = (source: HTMLCanvasElement, pixelated: boolean) => {
    const scale = Math.min(1, 720 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The picture is not ready. Please try again.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = !pixelated;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (png.length <= 900_000) return { imageBase64: png.split(",")[1] ?? "", mimeType: "image/png" as const };
    return { imageBase64: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] ?? "", mimeType: "image/jpeg" as const };
  };
  const videoSourceImage = async () => {
    const kind = videoSource.kind;
    if (kind === "sketch" || kind === "pixel" || kind === "three") {
      await runAutosave(kind);
      if (autosaveDirty.current[kind]) throw new Error("The original is not saved yet and is retrying. Generate after it saves.");
      let canvas: HTMLCanvasElement;
      if (kind === "sketch") canvas = sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current });
      else if (kind === "pixel") canvas = pixelExportCanvas(pixelRef.current);
      else {
        const shot = screenshotRef.current?.();
        if (shot) canvas = await imageUrlToCanvas(shot);
        else {
          const id = metaRefs.current.three.id;
          const { drawing } = id ? await api.getDrawing({ id }) : { drawing: null };
          if (!drawing?.imageUrl) throw new Error("The 3D picture has not been saved yet. Switch to 3D for a look, then come back to generate.");
          canvas = await imageUrlToCanvas(drawing.imageUrl);
        }
      }
      return {
        ...canvasToVideoImage(canvas, kind === "pixel"),
        sourceId: metaRefs.current[kind].id,
        sourceTitle: metaRefs.current[kind].title || defaultTitle(kind),
      };
    }
    if (kind === "ai") {
      const current = ai.data?.current;
      if (!current?.imageUrl) throw new Error("No AI image yet. Generate one in AI Image first.");
      return { ...canvasToVideoImage(await imageUrlToCanvas(current.imageUrl), false), sourceId: current.id, sourceTitle: current.title };
    }
    if (!videoSource.id) throw new Error("Choose a drawing below first.");
    await enqueue(flushAllAutosaves);
    await thumbChain.current;
    const { drawing } = await api.getDrawing({ id: videoSource.id });
    if (!drawing) throw new Error("This drawing was not found. Choose another.");
    if (drawing.imageUrl) {
      return { ...canvasToVideoImage(await imageUrlToCanvas(drawing.imageUrl), drawing.mode === "pixel"), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    const doc = JSON.parse(drawing.document) as Record<string, unknown>;
    if (doc.kind === "sketch" && (Array.isArray(doc.shapes) || Array.isArray(doc.layers))) {
      return { ...canvasToVideoImage(sketchExportCanvas(normalizeSketchDoc(doc), { white: true, images: sketchImagesRef.current }), false), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    if (doc.kind === "pixel") {
      const px = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
      return { ...canvasToVideoImage(pixelExportCanvas(px), true), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    throw new Error("This drawing has no image yet. Open it for a look, then come back to generate.");
  };
  const startVideo = useMutation({
    mutationFn: async () => {
      const prompt = videoPrompt.trim();
      setVideoTaskPrompt(prompt);
      const image = await videoSourceImage();
      return api.requestVideo({ prompt, ...image });
    },
    onSuccess: (r) => {
      setVideoJobId(r.id);
      setVideoError("");
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["video"] });
    },
    onError: (e) => setVideoError(e instanceof Error ? e.message : "The video task was not sent. Please try again."),
  });
  const openVideo = () => {
    setVideoError("");
    setDrawerOpen(false);
    // Opening the video area always lands on the newest finished video.
    setVideoJobId(null);
    setVideoPromptOpen(false);
    chooseVideoSource({ kind: modeRef.current, id: null });
    setSheet("video");
  };
  const videos = (drawings.data?.drawings ?? [])
    .filter((d) => d.mode === "video" && !d.trashed_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const pendingVideos = videos.filter((d) => d.video?.status === "pending");
  // A video that was generating and no longer is gets a finishing line in the
  // Info bar; it rests there a few seconds, then flows out on its own.
  useEffect(() => {
    if (!drawings.data) return;
    const current = new Map(pendingVideos.map((v) => [v.id, v.video?.prompt || v.title]));
    for (const [id, prompt] of pendingVideoInfoRef.current) {
      if (current.has(id)) continue;
      const row = videos.find((v) => v.id === id);
      if (row?.video?.status === "done") {
        setInfoFlash({ id: `video-done-${id}`, text: infoTaskText("Video generated", prompt, false), tone: "done", urgent: true });
      } else if (row?.video?.status === "failed") {
        setInfoFlash({ id: `video-failed-${id}`, text: infoTaskText("Video could not be generated", row.video.error || prompt, false), tone: "error", urgent: true });
      }
    }
    pendingVideoInfoRef.current = current;
    // videos and pendingVideos are derived from this response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings.data]);
  useEffect(() => {
    if (!infoFlash) return;
    const t = setTimeout(() => setInfoFlash((f) => (f?.id === infoFlash.id ? null : f)), 6500);
    return () => clearTimeout(t);
  }, [infoFlash]);
  const latestDoneVideo = videos.find((d) => d.video?.status === "done" && d.video.url) ?? null;
  // A version still generating never takes the big screen: it is only a small
  // note, and the newest finished video stays on top where it can be watched.
  const shownVideo = videos.find((d) => d.id === videoJobId && d.video?.status === "done" && d.video.url) ?? latestDoneVideo;
  const failedNewestVideo = videos[0]?.video?.status === "failed" ? videos[0] : null;
  const liveViewer = viewer ? (drawings.data?.drawings.find((d) => d.id === viewer.id) ?? viewer) : null;
  // Source thumbnails, rendered from the live documents so edits show at once.
  const sketchThumb = useMemo(
    () => (sheet === "video" ? sketchExportCanvas(sketch, { white: true, images: sketchImages }).toDataURL("image/png") : null),
    [sheet, sketch, sketchImages],
  );
  const pixelThumb = useMemo(
    () => (sheet === "video" ? pixelExportCanvas(pixel).toDataURL("image/png") : null),
    [sheet, pixel],
  );
  const threeThumb = useMemo(
    () => (sheet === "video" && mode === "three" ? screenshotRef.current?.() ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, mode, three],
  );
  const videoSourceInfo = (() => {
    const kind = videoSource.kind;
    if (kind === "sketch" || kind === "pixel" || kind === "three") {
      const m = kind === "sketch" ? sketchMeta : kind === "pixel" ? pixelMeta : threeMeta;
      return {
        title: m.title || defaultTitle(kind),
        thumb: kind === "sketch" ? sketchThumb : kind === "pixel" ? pixelThumb
          : threeThumb ?? drawings.data?.drawings.find((d) => d.id === threeMeta.id)?.imageUrl ?? null,
        empty: modeEmpty(kind),
        note: modeEmpty(kind) ? "This is still empty. Draw a figure first or choose another source above." : "",
      };
    }
    if (kind === "ai") {
      const current = ai.data?.current;
      return {
        title: current?.title ?? "AI Image",
        thumb: current?.imageUrl ?? null,
        empty: !current,
        note: current ? "" : "No AI image yet. Generate one in AI Image first.",
      };
    }
    const picked = drawings.data?.drawings.find((d) => d.id === videoSource.id && !d.trashed_at) ?? null;
    return {
      title: picked?.title ?? "My drawing",
      thumb: picked?.imageUrl ?? null,
      empty: !picked,
      note: picked ? "" : "Choose a drawing below.",
    };
  })();

  // ---- storage: sizes, favourites, retention, cleanup ----
  const storage = useQuery({
    queryKey: ["storage"],
    queryFn: () => api.getStorage({}),
    // The Info bar shows the space in use, so this stays on and refreshes gently.
    refetchInterval: 30000,
    staleTime: 15000,
  });
  const retentionMutation = useMutation({
    mutationFn: (days: number) => api.updateRetention({ days }),
    onSuccess: (r) => {
      setRetentionDays(r.retention_days);
      setNotice(r.retention_days ? `Temporary folder keeps items for ${r.retention_days} days; favourites are not automatically deleted` : "Temporary folder is now kept permanently");
    },
    onError: () => setNotice("Retention days were not saved. Please try again."),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ["storage"] }); void queryClient.invalidateQueries({ queryKey: ["folders"] }); },
  });

  // ---- export ----
  const threeExportSize = useMemo(
    () => (sheet === "export" && mode === "three" ? sceneSize(three) : { x: 0, y: 0, z: 0 }),
    [sheet, mode, three],
  );
  const openExport = (format: AnyFormat = "png") => {
    if (isEmpty) {
      setNotice("The board is still empty. Draw something first.");
      return;
    }
    setExportFormat(format);
    setExportName(meta.title || defaultTitle(mode).replace("draft", "").trim());
    setExportWhite(mode !== "pixel");
    setExportError("");
    setSheet("export");
  };

  const doExport = async (how: "share" | "download") => {
    setExportBusy(true);
    setExportError("");
    try {
      const title = exportName.trim() || "My drawing";
      let blob: Blob;
      let ext: string = exportFormat;
      let fallback: string | undefined;
      if (mode === "three") {
        // One size choice, honoured by every format: printing sizes the
        // longest side in millimetres, a game makes one block one metre.
        // STL and 3MF are millimetres, GLB is metres by definition.
        const size = sceneSize(threeRef.current);
        const longest = Math.max(size.x, size.y, size.z) || 1;
        const mmPerUnit = exportSizing === "print" ? Math.max(5, exportMm || 100) / longest : 1000;
        if (exportFormat === "stl") blob = stlBlob(threeRef.current, title, mmPerUnit);
        else if (exportFormat === "3mf") blob = threemfBlob(threeRef.current, title, mmPerUnit);
        else if (exportFormat === "obj") blob = objBlob(threeRef.current, exportSizing === "game" ? 1 : mmPerUnit);
        else if (exportFormat === "glb") blob = glbBlob(threeRef.current, mmPerUnit / 1000);
        else {
          ext = "png";
          const url = screenshotRef.current?.();
          if (!url) throw new Error("The 3D screenshot could not be created. Please try again.");
          blob = await (await fetch(url)).blob();
        }
      } else {
        const made = await makeExport(
          {
            mode,
            title,
            sketch: sketchRef.current,
            sketchImages: sketchImagesRef.current,
            pixel: pixelRef.current,
            white: exportWhite,
            pixelSize: exportPixelSize,
          },
          exportFormat as ExportFormat,
        );
        blob = made.blob;
        ext = made.ext;
        fallback = made.fallback;
      }
      const name = `${title.replace(/[\\/:*?"<>|]/g, "") || "My drawing"}.${ext}`;
      const download = () => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      };
      if (how === "share") {
        const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
        if (navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: name });
            setSheet(null);
            setNotice(fallback ?? `${name} shared`);
            return;
          } catch {
            setSheet(null);
            return;
          }
        }
        download();
        setSheet(null);
        setNotice(fallback ? `${fallback}, sharing cannot open here, so downloaded ${name}` : `Sharing cannot open here, so downloaded ${name}`);
        return;
      }
      download();
      setSheet(null);
      setNotice(fallback ? `${fallback}, downloaded ${name}` : `Downloaded ${name}`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "filecould not be created. Please try again.");
    } finally {
      setExportBusy(false);
    }
  };

  // ---- AI image ----
  const syncAi = (prompt: string, style: AiStyle, size: AiSize) => {
    aiDirtyRef.current = true;
    aiPendingRef.current = { prompt, style, size };
    if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
    aiTimerRef.current = setTimeout(() => void enqueue(flushAi), 250);
  };
  const flushAi = async () => {
    const pending = aiPendingRef.current;
    if (!pending) return;
    aiPendingRef.current = null;
    try {
      await api.updateAiPrompt(pending);
      if (!aiPendingRef.current) aiDirtyRef.current = false;
    } catch {
      aiPendingRef.current = aiPendingRef.current ?? pending;
      aiTimerRef.current = setTimeout(() => void enqueue(flushAi), 1000);
    }
  };
  const generateAi = useMutation({
    mutationFn: async () => {
      const prompt = aiPrompt.trim();
      setAiTaskPrompt(prompt);
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return { ...(await api.generateAiImage({ prompt, style: aiStyle, size: aiSize })), prompt };
    },
    onSuccess: (r) => {
      setAiError("");
      setCompareId(null);
      setInfoFlash({
        id: `ai-done-${r.image.id}`,
        text: infoTaskText("AI image generated", r.prompt, false),
        tone: "done",
        urgent: true,
      });
      setNotice(r.message
        ? `A new image is ready. ${r.message}`
        : "A new image is ready. Earlier ones remain in history below, unoverwritten.");
      // one-way linkOn: the new picture goes straight to Sketch; a sketch
      // layer only; just its old content is filed first, no popup.
      if (aiLinkRef.current) {
        aiToSketchRef.current({ image: r.image, mode: "draw", goToSketch: false, source: "link" });
      }
    },
    onError: (e) => setAiError(e instanceof Error ? e.message : "The AI image could not be generated. The prompt is saved; try again later."),
    onSettled: () => {
      aiDirtyRef.current = false;
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      invalidate();
    },
  });
  // The current words are captured in the mutation variables at the
  // click itself: onMutate changes the screen optimistically before the
  // request runs, so reading state inside mutationFn would file the
  // picked record's prompt (or an empty one) as the "previous" content.
  const clearAi = useMutation({
    mutationFn: async (current: { prompt: string; style: AiStyle; size: AiSize }) => {
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return api.clearAiPrompt({ current });
    },
    onMutate: (current) => {
      // Prompt and picture leave together, at once: leaving the old effect
      // on screen until the next poll would look like the clear did half
      // the job. History is untouched, in the cache and on the server.
      const previous = queryClient.getQueryData<AiState>(["ai"]);
      const prompt = current.prompt;
      aiDirtyRef.current = true;
      setAiPrompt("");
      setCompareId(null);
      setAiError("");
      queryClient.setQueryData<AiState>(["ai"], (old) => (old ? { ...old, prompt: "", current: null } : old));
      return { previous, prompt };
    },
    onSuccess: (r) => {
      aiDirtyRef.current = false;
      setNotice(r.message
        ? `Prompt and current result cleared. ${r.message}`
        : "Prompt and current result cleared; generated images remain in history below.");
    },
    onError: (_e, _v, context) => {
      aiDirtyRef.current = false;
      if (context?.previous) queryClient.setQueryData<AiState>(["ai"], context.previous);
      if (context) setAiPrompt(context.prompt);
      setAiError("Could not clear it. Tap Clear prompt again.");
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["ai"] }),
  });
  const restoreAi = useMutation({
    mutationFn: async ({ id, current }: { id: number; current: { prompt: string; style: AiStyle; size: AiSize } }) => {
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return api.restoreAiVersion({ id, current });
    },
    onMutate: ({ id, current }) => {
      const previous = queryClient.getQueryData<AiState>(["ai"]);
      const image = previous?.history.find((h) => h.id === id);
      const prompt = current.prompt;
      if (previous && image) {
        aiDirtyRef.current = true;
        setAiPrompt(image.prompt);
        if (["pixel", "product", "three", "illustration"].includes(image.style)) setAiStyle(image.style as AiStyle);
        if (["square", "portrait", "landscape"].includes(image.size)) setAiSize(image.size as AiSize);
        setCompareId(null);
        setAiError("");
        queryClient.setQueryData<AiState>(["ai"], {
          ...previous,
          prompt: image.prompt,
          style: image.style,
          size: image.size,
          current: image,
        });
      }
      return { previous, prompt, current };
    },
    onSuccess: (r) => {
      aiDirtyRef.current = false;
      setNotice(r.message
        ? `This item is selected and its prompt came back with it. ${r.message}`
        : "This item is selected and its prompt came back with it.");
      if (aiLinkRef.current && r.image.imageUrl) {
        aiToSketchRef.current({ image: r.image, mode: "draw", goToSketch: false, source: "link" });
      }
    },
    onError: (_e, _v, context) => {
      aiDirtyRef.current = false;
      if (context?.previous) queryClient.setQueryData<AiState>(["ai"], context.previous);
      if (context) {
        setAiPrompt(context.prompt);
        setAiStyle(context.current.style);
        setAiSize(context.current.size);
      }
      setAiError("This item was not selected and current content did not change. Please try again.");
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["ai"] }),
  });
  const aiPromptTrimmed = aiPrompt.trim();
  const sameAiCount = aiPromptTrimmed
    ? (ai.data?.history.filter((h) => !h.saved_current && h.prompt === aiPromptTrimmed && h.style === aiStyle && h.size === aiSize).length ?? 0)
    : 0;
  const aiGenerateLabel = generateAi.isPending
    ? "Muse is generating; wait a moment…"
    : sameAiCount
      ? "Generate another from this prompt"
      : "Generate with AI";

  // Every AI history record is the generated picture and the prompt it
  // was made from together (style, size and time ride along), so the
  // same prompt drawn again is another record with its own picture.
  // Picking one needs no popup: the server first files the current
  // prompt/style/size/picture in the Temporary folder as its own AI history
  // record (un-generated edits included), then the picked record becomes
  // current at once. Only the record already current in full is a no-op.
  const aiHistoryState = (image: AiImage) => ({
    alreadyCurrent: ai.data?.current?.id === image.id
      && aiPrompt.trim() === image.prompt.trim()
      && aiStyle === image.style && aiSize === image.size,
  });
  const aiCurrentNow = () => ({ prompt: aiPrompt, style: aiStyle, size: aiSize });
  const chooseAiHistory = (image: AiImage) => {
    if (aiHistoryState(image).alreadyCurrent) return;
    setAiError("");
    restoreAi.mutate({ id: image.id, current: aiCurrentNow() });
  };

  /** An AI Image or photo arrives as a real layer at the very bottom. Tracing
   *  keeps a drawing layer selected above it; keep drawing selects the picture
   *  layer itself, so the pen and eraser work on it straight away. */
  const putImageLayer = (drawingId: number, opacity: number, trace: boolean) => {
    const doc = sketchRef.current;
    const existing = doc.layers.find((l) => l.image?.drawingId === drawingId);
    if (!existing && doc.layers.length >= MAX_SKETCH_LAYERS) {
      setNotice(`Already ${MAX_SKETCH_LAYERS} layers. Delete one before putting an image in.`);
      return null;
    }
    const rest = doc.layers.filter((l) => l.id !== existing?.id);
    const layer = existing
      ? { ...existing, visible: true, opacity }
      : newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name), "Background"), {
          opacity,
          image: { drawingId, x: doc.originX, y: doc.originY, width: doc.width, height: doc.height },
        });
    let layers = [layer, ...rest];
    let current = layer;
    if (trace) {
      const was = currentSketchLayer(doc);
      const drawing = (was.id !== layer.id && !was.image ? rest.find((l) => l.id === was.id) : undefined)
        ?? [...rest].reverse().find((l) => !l.image);
      if (drawing) current = drawing;
      else if (layers.length < MAX_SKETCH_LAYERS) {
        current = newSketchLayer(uniqueLayerName(layers.map((l) => l.name)));
        layers = [...layers, current];
      }
    }
    if (!sketchImagesRef.current.has(drawingId)) sketchImagesPendingSaveRef.current.add(drawingId);
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: current.id });
    return { layer, current };
  };
  /** The sketch the server just filed and rewrote (linkage or tracing),
   *  read back with its undo stack instead of waiting for a heartbeat. */
  const refreshSketchFromServer = async (id: number) => {
    const [{ drawing }, history] = await Promise.all([
      api.getDrawing({ id }),
      api.getUndoHistory({ id }).catch(() => null),
    ]);
    if (drawing) applyDrawing(drawing, { activate: false, history: history ?? undefined });
  };
  /** Linkage runs on the server, so the sketch this screen is holding has
   *  to be the saved one first — never file an older copy as the history
   *  and then let a late autosave write over the linked one. */
  const sketchSavedForLink = async () => {
    if (metaRefs.current.sketch.id == null && !sketchIsEmpty(sketchRef.current)) scheduleAutosave("sketch");
    await runAutosave("sketch");
    return !autosaveDirty.current.sketch;
  };
  // AI Image → Sketch, the only direction this linkage runs. The switch, a new
  // generation, a picked history record and the two hand buttons all come
  // through here. No popup: the server files a sketch with anything in
  // it in the Temporary folder first, then puts the picture in the chosen
  // layer, even if this screen was behind another device's strokes.
  const runAiToSketch = async (transfer: AiSketchTransfer) => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    const failed = (text: string) => {
      setAiLinkMsg(text);
      setNotice(text);
    };
    try {
      if (!(await sketchSavedForLink())) {
        failed("Sketch is not saved yet, so the AI image will not be sent over while it retries. Try again when the top says saved.");
        return;
      }
      const r = await api.putAiOnSketch({
        id: transfer.image.id, mode: transfer.mode,
        ...(transfer.layerId !== undefined ? { layerId: transfer.layerId } : {}),
      });
      if (!r.ok) {
        failed(r.message || "The AI image was not sent to Sketch and Sketch is unchanged. Please try again.");
        return;
      }
      if (!sketchImagesRef.current.has(transfer.image.id)) {
        sketchImagesPendingSaveRef.current.add(transfer.image.id);
      }
      if (r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      clearSketchSelection();
      setTextAt(null);
      setAiLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      if (transfer.goToSketch) {
        switchMode("sketch");
        setSheet(null);
      }
    } catch (e) {
      failed(e instanceof Error ? e.message : "The AI image was not sent to Sketch and Sketch is unchanged. Please try again.");
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
  };
  const requestAiToSketch = (transfer: AiSketchTransfer) => {
    if (aiLinkBusyRef.current) return;
    if (curvePtsRef.current.length > 0) {
      const text = "Sketch has an unfinished curve. Finish or cancel it in Sketch before linking the AI image; nothing changed this time.";
      setAiLinkMsg(text);
      setNotice(text);
      return;
    }
    // No local guess: the server holds the saved sketch and layer
    // setting, files just the replaced layer's old content if any,
    // and answers done or already there.
    void runAiToSketch(transfer);
  };
  aiToSketchRef.current = requestAiToSketch;
  const putAiOnBoard = (image: AiImage, mode: "draw" | "trace") =>
    requestAiToSketch({ image, mode, goToSketch: true, source: "manual" });
  const toggleAiLink = async () => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    let current: AiImage | null = null;
    try {
      const r = await api.setAiLink({ on: !aiLinkRef.current });
      setAiLink(r.ai_link);
      setPhotoLink(r.photo_link);
      setAiLinkMsg(r.ai_link && !ai.data?.current?.imageUrl
        ? `${r.message}. There is no AI image yet; generating one will send it to the selected Sketch layer.`
        : r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      current = r.ai_link && ai.data?.current?.imageUrl ? ai.data.current : null;
    } catch (e) {
      const text = e instanceof Error ? e.message : "The switch did not change; AI Image and Sketch are unchanged. Try again.";
      setAiLinkMsg(text);
      setNotice(text);
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
    // Turning it on sends the picture already current down the same
    // direct road as every other transfer.
    if (current) requestAiToSketch({ image: current, mode: "draw", goToSketch: false, source: "link" });
  };
  const changeAiLinkLayer = async (layerId: string | null) => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    let transfer: AiSketchTransfer | null = null;
    try {
      if (!(await sketchSavedForLink())) {
        const text = "Sketch is not saved yet, so the link layer stays put. Choose it when the top says saved.";
        setAiLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setAiLinkLayer({ layerId });
      setAiLinkLayerId(r.ai_link_layer_id);
      setAiLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      const current = ai.data?.current ?? null;
      if (aiLinkRef.current && current?.imageUrl) {
        transfer = { image: current, mode: "draw", goToSketch: false, source: "link", layerId: r.ai_link_layer_id };
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : "The link layer was not selected; AI Image and Sketch are unchanged. Try again.";
      setAiLinkMsg(text);
      setNotice(text);
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
    // On, the current picture follows the new choice at once; the old
    // layer's old content is filed first, no popup.
    if (transfer) requestAiToSketch(transfer);
  };
  const togglePhotoLink = async () => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        const text = "Sketch is not saved yet, so the switch stays put. Change it when the top says saved.";
        setPhotoLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setPhotoLink({ on: !photoLinkRef.current });
      setPhotoLink(r.photo_link);
      setAiLink(r.ai_link);
      if (r.link.changed && r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      handlePhotoLinkResult(r.link);
      setPhotoLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["photo"] });
    } catch (e) {
      const text = e instanceof Error ? e.message : "The switch did not change; Sketch and photo are unchanged. Try again.";
      setPhotoLinkMsg(text);
      setNotice(text);
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };
  const changePhotoLinkLayer = async (layerId: string | null) => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        const text = "Sketch is not saved yet, so the link layer stays put. Choose it when the top says saved.";
        setPhotoLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setPhotoLinkLayer({ layerId });
      setPhotoLinkLayerId(r.photo_link_layer_id);
      if (r.link.changed && r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      handlePhotoLinkResult(r.link);
      setPhotoLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["photo"] });
    } catch (e) {
      const text = e instanceof Error ? e.message : "The link layer was not selected; photo and Sketch are unchanged. Try again.";
      setPhotoLinkMsg(text);
      setNotice(text);
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };
  /** Sketchtracing by hand: the same server path as linkage, so the sketch as
   *  it was goes to the Temporary folder first and can be picked back. */
  const tracePhoto = async (id: number, edit = false) => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        setPhotoLinkMsg(`Sketch is not saved yet. Wait until the top says saved, then tap “${edit ? "Edit current photo in Sketch" : "Sketchtracing"}”.`);
        return;
      }
      // Editing follows the switch: on, the linked photo itself in its
      // chosen layer; off, the same hand tracing road, never a hidden link.
      const r = await api.putPhotoOnSketch({ id, mode: edit && photoLinkRef.current ? "link" : "trace" });
      handlePhotoLinkResult(r.link);
      if (!r.link.changed && r.link.message) {
        setPhotoLinkMsg(r.link.message);
        return;
      }
      if (r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      switchMode("sketch");
      setSheet(null);
      const text = r.link.message || (edit
        ? "This photo is in the selected Sketch layer; use lines, shapes, text and eraser here."
        : "This photo is in the selected Sketch layer. Trace over it.");
      setPhotoLinkMsg(text);
      setNotice(text);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
    } catch (e) {
      setPhotoLinkMsg(e instanceof Error ? e.message : "The photo was not sent over and Sketch is unchanged. Try again.");
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };

  /** Import in Sketch: the file is decoded on this device, stored as a real
   *  image work without stealing Photos's current photo, then put at the
   *  bottom as a Background layer with the drawing layer still selected. */
  const importSketchImage = async (file: File) => {
    const ext = (file.name.split(".").pop() ?? "").toLowerCase();
    if (ext === "pdf" || file.type === "application/pdf") {
      setNotice("A PDF cannot become a board layer directly. Export or screenshot that page as PNG/JPG, then tap Import.");
      return;
    }
    if (["pptx", "ppt"].includes(ext)) {
      setNotice("PPTX is a presentation and cannot be imported directly. Export or screenshot that slide as PNG/JPG, then tap Import.");
      return;
    }
    setImportBusy(true);
    try {
      const canvas = await decodeImageFile(file);
      const enc = encodeImageCanvas(canvas);
      const format = (ext.toUpperCase() || file.type.split("/")[1]?.toUpperCase() || "image");
      const title = (file.name.replace(/\.[^.]+$/, "") || "Imported image").slice(0, 80);
      const uploaded = await api.uploadPhoto({
        title,
        document: JSON.stringify({
          kind: "photo", width: canvas.width, height: canvas.height,
          originalName: file.name, originalFormat: format, storedFormat: enc.stored,
          editLog: ["SketchImport"], sunnyStatus: "idle",
        }),
        imageBase64: enc.imageBase64,
        mimeType: enc.mimeType,
        openInPhoto: false,
      });
      await cacheSketchImage(uploaded.photo.id, `data:${enc.mimeType};base64,${enc.imageBase64}`);
      const put = putImageLayer(uploaded.photo.id, 1, true);
      if (!put) return;
      setDrawerOpen(false);
      void invalidate();
      setNotice(ext === "gif"
        ? `GIF first frame imported as Background layer “${put.layer.name}”; now drawing on “${put.current.name}”.`
        : `${format} imported as Background layer “${put.layer.name}”; now drawing on “${put.current.name}”. To grab part of the image, select the Background layer first.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "This image could not be imported. Try PNG or JPG.");
    } finally {
      setImportBusy(false);
    }
  };

  const aiToPixel = (image: AiImage) => {
    if (!image.imageUrl) return;
    const img = new Image();
    img.onload = async () => {
      const size = convertSize;
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      const cells = Array.from({ length: size * size }, (_, i) => {
        if ((data[i * 4 + 3] ?? 255) < 128) return null;
        return `#${[data[i * 4] ?? 0, data[i * 4 + 1] ?? 0, data[i * 4 + 2] ?? 0]
          .map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      });
      await runAutosave("pixel");
      if (autosaveDirty.current.pixel) {
        setAiError("Pixel 2D is not saved yet and is retrying. Convert after it saves.");
        return;
      }
      autosaveTokens.current.pixel += 1;
      setMeta("pixel", { id: null, title: `${image.title} pixel version`.slice(0, 60) });
      commitPixel(normalizePixelDoc({ size, cells }));
      switchMode("pixel");
      setSheet(null);
      setNotice(`Converted to ${size}×${size} Pixel 2D. Keep editing.`);
    };
    img.onerror = () => setAiError("This image could not be read or converted to Pixel 2D.");
    img.src = image.imageUrl;
  };

  const addObject = (type: SceneObject["type"]) => {
    const object: SceneObject = {
      id: uid(),
      type,
      x: ((threeRef.current.objects.length % 5) - 2) * 1.6,
      y: type === "box" ? 0.6 : type === "sphere" ? 0.7 : 0.75,
      z: 0,
      scale: 1,
      color,
    };
    commitThree({ ...threeRef.current, objects: [...threeRef.current.objects.slice(-39), object] });
    setSelectedObject(object.id);
  };
  const patchObject = (patch: Partial<SceneObject>) => {
    if (!selectedObject) return;
    commitThree({
      ...threeRef.current,
      objects: threeRef.current.objects.map((o) => o.id === selectedObject ? { ...o, ...patch } : o),
    });
  };
  const currentObject = three.objects.find((o) => o.id === selectedObject) ?? null;

  // ---- Pixel 3D <-> 3D: one scene, blocks and smooth things kept side by side ----
  const threeView = shownView(three);
  // Pixel 3D counts blocks; the smooth 3D side is a continuous mesh whose
  // vertex coordinates are stored to 0.001 of a block, so its readout
  // shows the same room at that real precision (32 blocks = 32000 steps).
  const threePrecision = threePrecisionSteps(three.space);
  useEffect(() => {
    if (threeTool !== "select") setSelectionMoving(false);
    if (!threeSelection) return;
    if (threeSelection.kind === "voxels") {
      if (threeView !== "voxel") { setThreeSelection(null); setSelectionMoving(false); return; }
      const standing = new Set(three.voxels.map((v) => `${v.x},${v.y},${v.z}`));
      const cells = threeSelection.cells.filter((c) => standing.has(`${c.x},${c.y},${c.z}`));
      if (cells.length !== threeSelection.cells.length) {
        setThreeSelection(cells.length ? { kind: "voxels", cells } : null);
        if (!cells.length) setSelectionMoving(false);
      }
    } else {
      if (threeView === "voxel") { setThreeSelection(null); setSelectionMoving(false); return; }
      const ids = threeSelection.ids.filter((id) => three.objects.some((o) => o.id === id));
      if (ids.length !== threeSelection.ids.length) {
        setThreeSelection(ids.length ? { kind: "objects", ids } : null);
        if (!ids.length) setSelectionMoving(false);
      }
    }
  }, [three, threeSelection, threeTool, threeView]);
  const selectionCount = threeSelection?.kind === "voxels" ? threeSelection.cells.length : threeSelection?.kind === "objects" ? threeSelection.ids.length : 0;
  const chooseSelectionMultiple = (multiple: boolean) => {
    setSelectionMultiple(multiple);
    setSelectionMoving(false);
    if (!multiple && threeSelection?.kind === "voxels" && threeSelection.cells.length > 1) {
      const last = threeSelection.cells[threeSelection.cells.length - 1];
      setThreeSelection(last ? { kind: "voxels", cells: [last] } : null);
    }
    if (!multiple && threeSelection?.kind === "objects" && threeSelection.ids.length > 1) {
      const last = threeSelection.ids[threeSelection.ids.length - 1];
      setThreeSelection(last ? { kind: "objects", ids: [last] } : null);
    }
  };
  const recolourSelection = () => {
    if (!threeSelection) return;
    const doc = threeRef.current;
    if (threeSelection.kind === "voxels") {
      const selected = new Set(threeSelection.cells.map((c) => `${c.x},${c.y},${c.z}`));
      commitThree({ ...doc, voxels: doc.voxels.map((v) => (selected.has(`${v.x},${v.y},${v.z}`) ? { x: v.x, y: v.y, z: v.z, color } : v)) });
      setNotice(`${selectionCount} blocks changed to the current colour; Undo goes back.`);
    } else {
      commitThree({ ...doc, objects: doc.objects.map((o) => (threeSelection.ids.includes(o.id) ? { ...o, color } : o)) });
      setNotice(`${selectionCount} objects changed to the current colour; Undo goes back.`);
    }
    setSelectionMoving(false);
  };
  const deleteSelection = () => {
    if (!threeSelection) return;
    const doc = threeRef.current;
    if (threeSelection.kind === "voxels") {
      const selected = new Set(threeSelection.cells.map((c) => `${c.x},${c.y},${c.z}`));
      commitThree({ ...doc, voxels: doc.voxels.filter((v) => !selected.has(`${v.x},${v.y},${v.z}`)) });
      setNotice(`${selectionCount} blocks deleted; Undo restores the whole group.`);
    } else {
      commitThree({ ...doc, objects: doc.objects.filter((o) => !threeSelection.ids.includes(o.id)) });
      if (selectedObject && threeSelection.ids.includes(selectedObject)) setSelectedObject(null);
      setNotice(`${selectionCount} objects deleted; Undo restores the whole group.`);
    }
    setThreeSelection(null);
    setSelectionMoving(false);
  };
  const setThreeView = (view: ThreeDoc["view"]) => {
    if (threeRef.current.view === view) return;
    setThree({ ...threeRef.current, view });
    scheduleAutosave("three");
  };
  const smoothNow = () => {
    const doc = threeRef.current;
    if (!doc.voxels.length) {
      setNotice("No blocks yet. Build something in Pixel 3D first.");
      return;
    }
    const smooth = smoothVoxels(doc.voxels);
    if (!smooth) {
      setNotice("These blocks could not be smoothed. Add a few more and try again.");
      return;
    }
    commitThree({ ...doc, smooth, view: "smooth" });
    setThreeTool("rotate");
    setNotice("Smoothed into a realistic object. Blocks remain in Pixel 3D.");
  };
  const voxelizeModelNow = (resolution = voxelRes) => {
    const doc = threeRef.current;
    if (!doc.model) {
      setNotice("No model in 3D yet. Put in the earphone holder or import an STL.");
      return;
    }
    const voxels = voxelizeMesh(placedModelMesh(doc.model), resolution, doc.model.color);
    if (!voxels.length) {
      setNotice("This model could not be voxelised.");
      return;
    }
    commitThree({ ...doc, voxels, voxelsFromModel: true, view: "voxel" });
    setThreeTool("voxel");
    setNotice(`${doc.model.name} became ${voxels.length} blocks. The original model remains; edit block by block.`);
  };
  // Apply the one pending link update: the side edited last wins. A block
  // work that did not come from the model is never overwritten by the model.
  const applyPendingSync = (doc: ThreeDoc): ThreeDoc => {
    if (!doc.syncViews || !doc.syncPending) return doc;
    if (doc.syncPending === "smooth") {
      const smooth = doc.voxels.length ? smoothVoxels(doc.voxels) : null;
      return { ...doc, smooth: doc.voxels.length ? smooth ?? doc.smooth : null, syncPending: null };
    }
    if (doc.model && (doc.voxelsFromModel || !doc.voxels.length)) {
      const voxels = voxelizeMesh(placedModelMesh(doc.model), voxelRes, doc.model.color);
      if (voxels.length) return { ...doc, voxels, voxelsFromModel: true, smooth: null, syncPending: null };
    }
    return { ...doc, syncPending: null };
  };
  const syncThreeNow = () => {
    const synced = applyPendingSync(threeRef.current);
    if (synced !== threeRef.current) commitThree(synced, { linked: false });
    return threeRef.current;
  };
  const toggleSyncViews = () => {
    const doc = threeRef.current;
    if (doc.syncViews) {
      setThree({ ...doc, syncViews: false });
      scheduleAutosave("three");
      setNotice("Link off. Each side changes separately and the other stays unchanged.");
      return;
    }
    // Turning it back on catches the other side up with the last edit;
    // that catch-up is one undoable step, never a silent loss.
    const synced = applyPendingSync({ ...doc, syncViews: true });
    if (synced.syncPending !== doc.syncPending || synced.voxels !== doc.voxels || synced.smooth !== doc.smooth) {
      commitThree(synced, { linked: false });
    } else {
      setThree(synced);
      scheduleAutosave("three");
    }
    setNotice("Link on. Change either side and the other follows.");
  };
  const showPixel3d = () => {
    switchMode("three");
    if (threeTool === "line" || threeTool === "object") setThreeTool("voxel");
    const doc = syncThreeNow();
    if (doc.syncViews && !doc.voxels.length && doc.model) voxelizeModelNow();
    else setThreeView("voxel");
  };
  const showSmooth3d = () => {
    switchMode("three");
    if (threeTool === "voxel" || threeTool === "erase" || threeTool === "paint") setThreeTool("rotate");
    const doc = syncThreeNow();
    if (shownView(doc) !== "voxel") return;
    if (doc.smooth) setThreeView("smooth");
    else if (doc.syncViews && doc.voxels.length) smoothNow();
    else if (doc.model) setThreeView("model");
    else setThreeView("smooth");
  };
  const placeEarphone = () => {
    const model: SceneModel = {
      kind: "earphone", name: EARPHONE_NAME,
      x: 0, y: 0, z: 0, scale: 1, rotY: 0, tilt: false, color: "#3a4356",
    };
    commitThree({ ...threeRef.current, model, view: "model" });
    setThreeTool("rotate");
    setCameraReset(cameraReset + 1);
    setNotice("Earphone holder put into 3D. Drag to rotate it; tell Muse what to change, or voxelise it and edit block by block.");
  };
  const patchModel = (patch: Partial<SceneModel>) => {
    const doc = threeRef.current;
    if (!doc.model) return;
    commitThree({ ...doc, model: { ...doc.model, ...patch } });
  };
  const importStl = async (file: File) => {
    setThreeBusy("Reading model…");
    try {
      const mesh = parseStl(await file.arrayBuffer());
      const model: SceneModel = {
        kind: "mesh", name: file.name.replace(/\.stl$/i, "").slice(0, 60) || "Imported model", mesh,
        x: 0, y: 0, z: 0, scale: 1, rotY: 0, tilt: false, color: "#8a97a8",
      };
      commitThree({ ...threeRef.current, model, view: "model" });
      setThreeTool("rotate");
      setNotice(`${model.name} put into 3D. Rotate it or voxelise it into pixel style.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "This model could not be read.");
    } finally {
      setThreeBusy("");
    }
  };
  const photoToVoxels = async (src: string) => {
    setThreeBusy("Turning the photo into blocks…");
    try {
      const voxels = await voxelizeImage(src, voxelRes);
      if (!voxels.length) {
        setNotice("Nothing in this image could become blocks.");
        return;
      }
      commitThree({ ...threeRef.current, voxels, voxelsFromModel: false, view: "voxel" });
      setThreeTool("voxel");
      setNotice(`Photo became ${voxels.length} blocks, front only; build the back yourself.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "This image could not be converted.");
    } finally {
      setThreeBusy("");
    }
  };
  const copyTopLayer = () => {
    const doc = threeRef.current;
    if (!doc.voxels.length) return;
    const top = Math.max(...doc.voxels.map((v) => v.y));
    if (top >= doc.space.height - 1) {
      setNotice("Already at the current height. Tap Add height to keep copying upward.");
      return;
    }
    const layer = doc.voxels.filter((v) => v.y === top).map((v) => ({ ...v, y: top + 1 }));
    if (doc.voxels.length + layer.length > MAX_VOXELS) {
      setNotice(`At most ${MAX_VOXELS} blocks, so the phone stays responsive.`);
      return;
    }
    commitThree({ ...doc, voxels: [...doc.voxels, ...layer] });
    setNotice("Top layer copied once more.");
  };

  // Growing a board is a project-content edit, so it autosaves, syncs to
  // every device and can be undone. It deliberately does not touch this
  // screen's pan/zoom or camera, or any other device's temporary view.
  const expandSketchNow = () => {
    const next = expandSketch(sketchRef.current);
    if (next === sketchRef.current) {
      setNotice(`Sketch is already at the maximum ${MAX_SKETCH_W}×${MAX_SKETCH_H}; larger would slow the phone.`);
      return;
    }
    commitSketch(next);
    setNotice(`Paper expanded all around to ${next.width}×${next.height}; original coordinates and positions did not move.`);
  };
  const expandPixelNow = () => {
    const next = expandPixel(pixelRef.current);
    if (next === pixelRef.current) {
      setNotice(`Pixel 2D is already at the maximum ${MAX_PIXEL_SIZE}×${MAX_PIXEL_SIZE} cells; larger would slow the phone.`);
      return;
    }
    commitPixel(next);
    setNotice(`Cells added all around, now ${next.size}×${next.size}; every frame and layer stays in the middle.`);
  };
  const expandThreeFloor = () => {
    const doc = threeRef.current;
    const margin = Math.min(
      FLOOR_EXPAND,
      Math.floor((MAX_SPACE - doc.space.width) / 2),
      Math.floor((MAX_SPACE - doc.space.depth) / 2),
    );
    if (margin <= 0) {
      setNotice(`Floor is already at the maximum ${MAX_SPACE}×${MAX_SPACE} cells.`);
      return;
    }
    const space = { ...doc.space, width: doc.space.width + margin * 2, depth: doc.space.depth + margin * 2 };
    commitThree({ ...doc, space }, { linked: false });
    setNotice(`Floor expanded all around, now ${space.width}×${space.depth}×${space.height} cells (length×width×height); blocks and model did not move.`);
  };
  const expandThreeHeight = () => {
    const doc = threeRef.current;
    if (doc.space.height >= MAX_SPACE) {
      setNotice(`Height is already at the maximum ${MAX_SPACE} cells.`);
      return;
    }
    const space = { ...doc.space, height: Math.min(MAX_SPACE, doc.space.height + HEIGHT_EXPAND) };
    commitThree({ ...doc, space }, { linked: false });
    setNotice(`Height added, now ${space.width}×${space.depth}×${space.height} cells (length×width×height); blocks and model did not move.`);
  };

  const hint =
    mode === "sketch"
      ? sketchTool === "select" && sketchSelectionMoving
        ? "Hold inside the orange selection and drag; release to place the whole piece"
        : sketchTool === "select" && sketchSelectKind === "lasso"
          ? "Lasso: draw around what to grab and release to close"
          : sketchTool === "curve"
        ? ["Curve: tap the start", "Tap where it bends", "Finally tap the end"][curvePts.length] ?? ""
        : (SKETCH_TOOLS.find((t) => t.id === sketchTool)?.hint ?? "")
      : mode === "pixel"
        ? (PIXEL_HINTS[pixelTool] ?? PIXEL_TOOLS.find((t) => t.id === pixelTool)?.hint ?? "")
        : threeTool === "select" && selectionMoving
          ? "Hold the selection and drag; release to place it. Red does not fit"
          : threeTool === "select" && selectionMultiple
            ? "Multi-select: tap to add or remove, drag a box around many; then choose an action"
            : (THREE_TOOLS.find((t) => t.id === threeTool)?.hint ?? "");

  const aspect = mode === "sketch" ? sketch.width / sketch.height : 1;
  const availW = Math.max(200, box.w - (isLarge ? 16 : 4));
  const availH = Math.max(200, box.h - (isLarge ? 16 : 4));
  const canvasW = Math.min(availW, availH * aspect);
  const canvasH = canvasW / aspect;

  // Clear and reset to default, one per area: one tap instead of clearing layer by
  // layer, but the old work is never deleted on the spot. Non-empty
  // content is first autosaved whole and put in Assets's Temporary folder
  // (its own row, title, layers/frames/scene, tags, favourite and undo
  // history intact, retention counted from now — seven days by default,
  // longer if moved into another folder or favourited); only when that
  // has succeeded does a fresh blank work open, sized from the board
  // area this device is giving the canvas now. Continuing to draw the
  // new one can therefore never lose the old one, and Undo on the new
  // work still steps back to the previous document as well. An empty
  // area simply re-sizes in place, filing no blank work away. Other
  // works, the tools, the colour and the link switch are not touched;
  // only this screen's own pan/zoom or camera goes back to the whole board.
  const resetArea = mode === "sketch" ? "Sketch" : mode === "pixel" ? "Pixel 2D" : threeView === "voxel" ? "Pixel 3D" : "3D";
  const resetKey = mode === "three" ? `three-${threeView === "voxel" ? "voxel" : "smooth"}` : mode;
  // One dialog for every way in, in all four areas — Reset in the upper
  // toolbar row or the toolbox, Clear and reset to default under the size row. It never
  // sends the user back into the Tools interface: on a phone the drawer
  // gets out of the way first (it is an overlay, so the board area the
  // fresh size is measured from does not move), the dialog pops up over
  // the canvas, and either choice lands on the canvas with no close step
  // left to do. A large screen keeps its side panels — the canvas is
  // already in reach beside them, and closing one would move the very
  // board area being measured.
  const openResetConfirm = () => {
    if (!isLarge) setDrawerOpen(false);
    setResetError("");
    setResetConfirming(resetKey);
  };
  const closeResetConfirm = () => { setResetConfirming(null); setResetError(""); };
  const commonArea: CommonArea = mode === "sketch" ? "sketch" : mode === "pixel" ? "pixel" : threeView === "voxel" ? "pixel3d" : "smooth3d";
  const areaToolList: { id: string; label: string; icon: string }[] =
    commonArea === "sketch" ? SKETCH_TOOLS : commonArea === "pixel" ? [...PIXEL_TOOLS, { id: "dither", label: "Dither", icon: "fill" }, { id: "replace", label: "Recolour", icon: "picker" }] : commonArea === "pixel3d" ? PIXEL3D_TOOLS : SMOOTH3D_TOOLS;
  // The little box only: ticking puts the tool/function into the upper
  // toolbar row, unticking takes it out. It never runs the tool — using
  // it is the name beside the box, ticked or not.
  const toggleCommonTool = (id: string, label: string) => {
    const picked = commonTools[commonArea];
    if (picked.includes(id)) {
      if (picked.length <= 1) { setNotice("Keep at least one item in the Custom toolbar."); return; }
      setCommonTools({ ...commonTools, [commonArea]: picked.filter((v) => v !== id) });
      setNotice(`${label} removed from the Custom toolbar above; its toolbox name still works.`);
    } else {
      // No cap: past six the row simply scrolls sideways, leftmost six first.
      setCommonTools({ ...commonTools, [commonArea]: [...picked, id] });
      setNotice(picked.length >= COMMON_TOOL_VISIBLE
        ? `${label} added to the Custom toolbar; swipe that row sideways for more.`
        : `${label} added to the Custom toolbar above.`);
    }
  };
  const activeCommonTool = mode === "sketch" ? sketchTool : mode === "pixel" ? pixelTool : threeTool;
  // The toolbox is the home of every tool and function: as much as fits
  // lives in the popup, tappable directly there, and any tool added
  // later goes into the popup first and only reaches the upper row when
  // the user picks it. Everything the user can pick into the upper row: this area's tools
  // plus the toolbox functions people reach for while working. The
  // defaults are tools; picking is theirs and is remembered.
  const commonFunctions: { id: string; label: string; icon: string; active?: boolean; run: () => void }[] = [
    ...(commonArea === "sketch" ? [
      { id: "fn:width", label: "Line width", icon: "line", run: () => {
        const i = WIDTHS.findIndex((w) => w.v === width);
        const next = WIDTHS[(i + 1) % WIDTHS.length] ?? { v: 8, label: "Medium" };
        setWidth(next.v); setNotice(`Line width changed to ${next.label}.`);
      } },
      { id: "fn:solid", label: "Solid", icon: "rect", active: filled, run: () => setFilled(!filled) },
      { id: "fn:fit", label: "Fit", icon: "select", run: () => setSketchView({ scale: 1, x: 0, y: 0 }) },
      { id: "fn:expand", label: "Expand", icon: "move", run: expandSketchNow },
    ] : commonArea === "pixel" ? [
      { id: "fn:fit", label: "Fit", icon: "select", run: () => setView({ scale: 1, x: 0, y: 0 }) },
      { id: "fn:expand", label: "Expand", icon: "move", run: expandPixelNow },
      { id: "fn:toolbox", label: "toolbox", icon: "tools", run: () => { setDrawerOpen(false); setSheet("pixelTools"); } },
    ] : [
      { id: "fn:camera", label: "Reset view", icon: "rotate", run: () => setCameraReset(cameraReset + 1) },
      { id: "fn:floor", label: "Expand floor", icon: "move", run: expandThreeFloor },
      { id: "fn:height", label: "Add height", icon: "arrow", run: expandThreeHeight },
      ...(commonArea === "pixel3d" ? [
        { id: "fn:symmetry", label: "Symmetrical building", icon: "cube", active: threeSymmetry, run: () => setThreeSymmetry(!threeSymmetry) },
        { id: "fn:copytop", label: "Copy layer", icon: "cube", run: copyTopLayer },
      ] : []),
    ]),
    ...(mode !== "three" ? [{ id: "fn:layers", label: "Layer", icon: "tools", run: () => { setDrawerOpen(false); setSheet("layers"); } }] : []),
    { id: "fn:reset", label: "Reset", icon: "rotate", run: openResetConfirm },
    { id: "fn:save", label: "Save", icon: "tools", run: () => (isEmpty ? setNotice("The board is still empty. Draw something first.") : save.mutate()) },
    { id: "fn:export", label: "Export", icon: "arrow", run: () => openExport() },
    { id: "fn:video", label: "Video", icon: "arrow", run: () => { setDrawerOpen(false); openVideo(); } },
    { id: "fn:settings", label: "Settings", icon: "tools", run: () => { setDrawerOpen(false); setSheet("settings"); } },
  ];
  const areaTools: { id: string; label: string; icon: string; active: boolean; run: () => void }[] = [
    ...areaToolList.map((t) => ({
      ...t,
      active: activeCommonTool === t.id,
      run: () => {
        if (mode === "sketch") {
          setSketchTool(t.id as SketchTool);
          if (curvePtsRef.current.length) { setCurvePts([]); scheduleAutosave("sketch"); }
        } else if (mode === "pixel") setPixelTool(t.id as PixelTool);
        else setThreeTool(t.id as ThreeTool);
      },
    })),
    ...commonFunctions.map((f) => ({ ...f, active: f.active ?? false })),
  ];
  // The name only: use the tool/function right away, whether or not it is
  // ticked into the upper row, and never change that row. On a phone the
  // drawer then gets out of the way so the tool is in hand on the canvas
  // (Reset too: its dialog pops up over the canvas, not back inside the
  // Tools interface) — except the small
  // settings people may tap more than once (Line width/Solid/Symmetrical building).
  const useToolboxItem = (t: (typeof areaTools)[number]) => {
    t.run();
    if (!isLarge && !["fn:width", "fn:solid", "fn:symmetry"].includes(t.id)) setDrawerOpen(false);
  };
  const freshSketch = factorySketchSize(availW, availH, typeof window === "undefined" ? 1 : window.devicePixelRatio);
  const freshPixel = factoryPixelSize(availW, availH);
  const freshSpace = factoryThreeSpace(availW, availH);
  const freshPrecision = threePrecisionSteps(freshSpace);
  const factoryReset = async () => {
    if (resetBusy) return;
    const m = mode;
    const empty = modeEmpty(m) && (m !== "sketch" || curvePtsRef.current.length === 0);
    setResetError("");
    setResetBusy(true);
    try {
      if (!empty) {
        // The newest strokes first, then the whole old work into the
        // Temporary folder with a preview of exactly what is on screen. Any
        // failure stops here: nothing is cleared until the old work is
        // safely filed where Assets can find it again.
        if (metaRefs.current[m].id == null) scheduleAutosave(m);
        await runAutosave(m);
        const id = metaRefs.current[m].id;
        if (autosaveDirty.current[m] || id == null) {
          setResetError("Old content is not saved yet, so nothing will be cleared while it retries. Tap Confirm clear and reset to default again shortly.");
          setNotice("Old content is not saved yet, so nothing will be cleared while it retries.");
          return;
        }
        // The preview must never block keeping the work itself: a huge
        // photo-backed sheet can outgrow the PNG limit (or a canvas can
        // refuse to export), and then the old thumbnail simply stays.
        let preview = "";
        try {
          const png = previewFor(m);
          if (png.length <= 1_500_000) preview = png;
        } catch { preview = ""; }
        await api.keepInTempBeforeReset({ id, mode: m, pngBase64: preview });
        autosaveTokens.current[m] += 1;
        setMeta(m, { id: null, title: "" });
        setSaveStates((st) => ({ ...st, [m]: { state: "idle" as const } }));
        void queryClient.invalidateQueries({ queryKey: ["drawings"] });
        void queryClient.invalidateQueries({ queryKey: ["storage"] });
      }
      setResetConfirming(null);
      setDrawerOpen(false);
      if (m === "sketch") {
        const layer = newSketchLayer("Layer 1");
        commitSketch(syncSketch({
          kind: "sketch", width: freshSketch.width, height: freshSketch.height, originX: 0, originY: 0,
          shapes: [], layers: [layer], currentLayer: layer.id, background: null,
        }));
        setCurvePts([]);
        clearSketchSelection();
        setTextAt(null);
        setSketchView({ scale: 1, x: 0, y: 0 });
        setNotice(empty
          ? `Sketch reset: new paper ${freshSketch.width}×${freshSketch.height}`
          : `Sketch cleared: ${freshSketch.width}×${freshSketch.height}; old work is in the Temporary folder`);
        return;
      }
      if (m === "pixel") {
        commitPixel(emptyPixel(freshPixel));
        setView({ scale: 1, x: 0, y: 0 });
        setNotice(empty
          ? `Pixel 2D reset: ${freshPixel}×${freshPixel} cells`
          : `Pixel 2D cleared: ${freshPixel}×${freshPixel} cells; old work is in the Temporary folder`);
        return;
      }
      // Pixel 3D and 3D are one scene in one room, exactly as clear already
      // treats them: blocks, smoothed mesh, original model, objects and
      // lines go together, whichever tab asked. The tab itself stays put.
      commitThree({
        ...emptyThree(),
        space: freshSpace,
        view: threeView === "voxel" ? "voxel" : "smooth",
        syncViews: threeRef.current.syncViews,
      }, { linked: false });
      setSelectedObject(null);
      setThreeSelection(null);
      setSelectionMoving(false);
      setCameraReset(cameraReset + 1);
      setNotice(empty
        ? `${resetArea} reset: ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} cells`
        : `${resetArea} cleared: ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} cells; old work is in the Temporary folder`);
    } catch {
      setResetError("Old content was not saved to the Temporary folder, so nothing was cleared. Please try again.");
      setNotice("Old content was not saved to the Temporary folder, so nothing was cleared. Please try again.");
    } finally {
      setResetBusy(false);
    }
  };
  const saveState = saveStates[mode];
  const saveText =
    saveState.state === "saving"
      ? "Autosaving…"
      : saveState.state === "error"
        ? "Autosave failed; drawing is still here and retrying"
        : saveState.at
          ? `Autosaved ${timeLabel(saveState.at)}`
          : "Draw a stroke to autosave";

  // Info bar lines. Everyday lines take turns; a job in progress goes first and
  // stays. A sync only speaks up when it is slow, so ordinary strokes (saved
  // in well under a second) never interrupt the rotation.
  const syncing = save.isPending
    || Object.values(saveStates).some((s) => s.state === "saving" || s.state === "error");
  useEffect(() => {
    if (!syncing) {
      setShowSyncTask(false);
      return;
    }
    const t = setTimeout(() => setShowSyncTask(true), 900);
    return () => clearTimeout(t);
  }, [syncing]);
  const priorityInfoItems: InfoItem[] = [];
  if (infoFlash) priorityInfoItems.push(infoFlash);
  if (startVideo.isPending || (videoJobId != null && !videos.some((v) => v.id === videoJobId))) {
    priorityInfoItems.push({
      id: "video-new",
      text: infoTaskText(
        startVideo.isPending ? "Sending the video task to Muse" : "Generating video",
        videoTaskPrompt || videoPrompt,
      ),
      tone: "task",
    });
  }
  pendingVideos.forEach((v) => priorityInfoItems.push({
    id: v.id === videoJobId && !startVideo.isPending ? "video-new" : `video-${v.id}`,
    text: infoTaskText("Generating video", v.video?.prompt || v.title),
    tone: "task",
  }));
  if (generateAi.isPending) {
    priorityInfoItems.push({
      id: "ai-generating",
      text: infoTaskText("Generating AI image", aiTaskPrompt || aiPrompt),
      tone: "task",
    });
  }
  const photoDocInfo = (() => { try { return photoState.data?.current ? JSON.parse(photoState.data.current.document) as { sunnyStatus?: string; sunnyRequest?: string } : null; } catch { return null; } })();
  const audioDocInfo = (() => { try { return audioState.data?.current ? JSON.parse(audioState.data.current.document) as { sunnyStatus?: string; sunnyRequest?: string } : null; } catch { return null; } })();
  if (liveCapturing) priorityInfoItems.push({ id: "live", text: "Capturing live pictures: one frame every 1.5 seconds to the Temporary folder, at most the latest 100…", tone: "task" });
  if (photoDocInfo?.sunnyStatus === "pending") priorityInfoItems.push({ id: "photo-edit", text: infoTaskText("Muse is editing the photo", photoDocInfo.sunnyRequest ?? ""), tone: "task" });
  if (audioDocInfo?.sunnyStatus === "pending") priorityInfoItems.push({ id: "audio-edit", text: infoTaskText("Processing audio", audioDocInfo.sunnyRequest ?? ""), tone: "task" });
  if (showSyncTask && syncing) {
    priorityInfoItems.push({
      id: "syncing",
      text: Object.values(saveStates).some((s) => s.state === "error")
        ? "Synchronising: autosave failed, drawing is still here and retrying…"
        : "Synchronising: saving the latest drawing…",
      tone: "task",
    });
  }
  const retentionText = (storage.data?.retention_days ?? retentionDays)
    ? `Temporary folder ${storage.data?.retention_days ?? retentionDays} days`
    : "Temporary folderkept permanently";
  // Expiry reminder: one unified red line when anything is in its last 24 hours,
  // never one per file, shown once an hour for a few seconds rather than
  // sitting in the rotation. Favourites, permanent folders and protected
  // originals have no expires_at and never count here.
  const expiringSoon = (storage.data?.items ?? []).filter(
    (i) => i.expires_at != null && new Date(i.expires_at).getTime() - Date.now() <= 86_400_000,
  );
  const hasExpiring = expiringSoon.length > 0;
  useEffect(() => {
    if (!hasExpiring) { setShowExpiryReminder(false); return; }
    let hide: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const last = Number(localStorage.getItem("talkcanvas-expiry-reminder-at") ?? 0) || 0;
      if (Date.now() - last < 3_600_000) return;
      localStorage.setItem("talkcanvas-expiry-reminder-at", String(Date.now()));
      setShowExpiryReminder(true);
      hide = setTimeout(() => setShowExpiryReminder(false), 15_000);
    };
    check();
    const t = setInterval(check, 30_000);
    return () => { clearInterval(t); if (hide) clearTimeout(hide); };
  }, [hasExpiring]);
  if (showExpiryReminder && hasExpiring) {
    priorityInfoItems.unshift({
      id: "expiry", tone: "expiry", urgent: true, dwellMs: 14_000,
      text: `Expiry reminder: ${expiringSoon.length} files will be automatically deleted within 24 hours. Use the button beside this to handle them in the Temporary folder; red outlines mark them`,
      action: {
        label: "Go to Temporary folder",
        onClick: () => { setShowExpiryReminder(false); setOpenTempNonce((n) => n + 1); setSheet("gallery"); },
      },
    });
  }
  const normalInfoItems: InfoItem[] = [
    { id: "version", text: APP_VERSION, strong: true, dwellMs: 2400 },
    {
      id: "current",
      text: `${mode === "sketch" ? "Sketch" : mode === "pixel" ? "Pixel 2D" : threeView === "voxel" ? "Pixel 3D" : "3D"} · ${meta.title || defaultTitle(mode)}`
        + (mode === "sketch" ? ` · canvas ${sketch.width}×${sketch.height} · current layer ${currentSketchLayer(sketch).name} (${sketch.layers.length} layers) · Sketch link ${photoLink ? "Photos" : aiLink ? "AI one-way" : "Off"}` : "")
        + (mode === "pixel" ? ` · canvas ${pixel.size}×${pixel.size} cells · frame ${pixel.frameIndex + 1} · current layer ${activeLayer(pixel).name}` : "")
        + (mode === "three" ? ` · space ${three.space.width}×${three.space.depth}×${three.space.height} cells (length×width×height) · ${three.voxels.length} blocks · link ${three.syncViews ? "On" : "Off"}` : ""),
    },
    { id: "save", text: saveText, tone: saveState.state === "error" ? "error" : "normal" },
    ...(deviceState?.devices.length
      ? [{
          id: "devices",
          text: `${deviceState.devices.length} devices online · controlling ${deviceState.devices.find((d) => d.id === deviceState.control.device_id)?.name ?? "not decided yet"}`
            + `${deviceState.control.device_id === thisDeviceId ? " (this device)" : ""} · content synchronises across devices; change the choice in Settings`,
        }]
      : []),
    ...(drawings.data ? [{ id: "count", text: `Assets ${drawings.data.drawings.length}  works` }] : []),
    { id: "photo", text: photoState.data?.current ? `Photos · ${photoState.data.current.title}` : "Photos · no photo yet; take or upload one" },
    { id: "audio", text: audioState.data?.current ? `Audio · ${audioState.data.current.title}` : "Audio · no audio yet" },
    {
      id: "storage",
      text: storage.data ? `Storage used ${formatBytes(storage.data.total_bytes)} · ${retentionText}` : retentionText,
    },
  ];

  const toolBtn = (active: boolean) =>
    `flex ${isLarge ? "h-12 gap-0.5 rounded-xl text-xs" : "h-9 gap-0 rounded-lg text-[10px] leading-tight"} flex-col items-center justify-center font-semibold ${
      active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"
    }`;
  const smallBtn = `rounded-lg bg-[var(--bg)] ${isLarge ? "px-3 py-1.5 text-sm" : "px-2.5 py-1 text-xs"} font-semibold text-[var(--text)] disabled:opacity-35`;
  const ctxBtn = `${isLarge ? "h-9 text-sm" : "h-8 text-xs"} rounded-lg font-bold`;
  const ctxLabel = `${isLarge ? "text-sm" : "text-xs"} font-semibold text-[var(--dim)]`;
  const currentThreeBounds = threeBounds(three.space);
  const chipBtn = (active: boolean) =>
    `rounded-lg px-3 py-2 text-sm font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
  // AI style/size: label and options share one row, so the chips stay slim.
  const optionChip = (active: boolean) =>
    `min-w-0 whitespace-nowrap rounded-lg px-1 py-2 text-[13px] font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;

  // Clear and reset to default sits with each area's size row (the one Tools drawer on a phone, the
  // side panel on a large screen). One tap only pops the dialog up,
  // which names where the old work is kept, for how long, and the exact
  // size this screen's board area gives; nothing is cleared until Confirm,
  // and nothing at all if keeping the old work fails.
  const freshSizeText = mode === "sketch"
    ? `New paper ${freshSketch.width}×${freshSketch.height}`
    : mode === "pixel"
      ? `${freshPixel}×${freshPixel} cells`
      : `New space ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} cells${threeView === "voxel" ? "" : `, bottom-left precision ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}`}`;
  // An empty area is the first-use case: nothing to lose, the same tap
  // simply sizes the blank board to this device before work starts.
  const resetEmpty = isEmpty && (mode !== "sketch" || curvePts.length === 0);
  // Retention is the Temporary folder's own rule (seven days unless the user
  // changed it), and a favourite is always exempt — say whichever is true.
  const resetFavorite = drawings.data?.drawings.find((d) => d.id === meta.id)?.favorite === true;
  const resetKeepText = resetFavorite
    ? "Old content will not be deleted immediately: this whole item first goes into the Temporary folder in Assets. It is favourited, so it will not be automatically deleted and can be restored any time"
    : retentionDays > 0
      ? `Old content will not be deleted immediately: this whole item first goes into the Temporary folder in Assets and is automatically deleted only if not moved out after ${retentionDays} days; move it to another folder (your own are permanent by default) or favourite it to keep it`
      : "Old content will not be deleted immediately: this whole item first goes into the Temporary folder in Assets. The Temporary folder does not currently delete automatically, so it can be restored at any time";
  const resetConfirmText = mode === "sketch"
    ? resetEmpty
      ? `Sketch is empty (${sketch.width}×${sketch.height}), ideal for reset: new paper ${freshSketch.width}×${freshSketch.height} measured from this device’s current canvas area, one “Layer 1”, and this device’s view fitted to the whole sheet. With content later, this first files the old work whole in the Temporary folder in Assets, then clears all layers in one tap.`
      : `Clear all layers, Background and strokes from the open sketch (${sketch.width}×${sketch.height}, ${sketch.layers.length} layers) in one tap. ${resetKeepText}; drawing the new one will not overwrite it. Only after saving does it open new paper ${freshSketch.width}×${freshSketch.height} measured from this device’s current canvas area, with one “Layer 1” and this device’s view fitted. Undo also returns to before clearing. Other work stays put.`
    : mode === "pixel"
      ? resetEmpty
        ? `Pixel 2D is empty (${pixel.size}×${pixel.size} cells), ideal for reset: ${freshPixel}×${freshPixel} cells measured from this device’s current canvas area, one frame and layer, and this device’s view fitted. With content later, this first files the old work whole in the Temporary folder in Assets, then clears all frames and layers in one tap.`
        : `Clear all frames and layers from the open Pixel 2D (${pixel.size}×${pixel.size} cells, ${pixel.frames.length} frames) in one tap. ${resetKeepText}; drawing the new one will not overwrite it. Only after saving does it open ${freshPixel}×${freshPixel} cells measured from this device’s current canvas area, one frame and layer, with this device’s view fitted. Undo also returns to before clearing. Other work stays put.`
      : resetEmpty
        ? `Pixel 3D and 3D are one scene and space, currently empty (${three.space.width}×${three.space.depth}×${three.space.height} cells), ideal for reset: space becomes ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} cells measured from this device’s current canvas area (3D bottom-left precision ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}), this device’s camera resets, and the link switch stays put. With content later, the old scene first goes whole into the Temporary folder in Assets, then clears in one tap.`
        : `Pixel 3D and 3D are one scene and space: clear blocks, smooth version, original model, objects and lines from the open scene (${three.space.width}×${three.space.depth}×${three.space.height} cells) in one tap. ${resetKeepText}; building the new one will not overwrite it. Only after saving does it open ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} cells measured from this device’s current canvas area (3D bottom-left precision ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}), reset this device’s camera, and leave the link switch put. Undo also returns to before clearing. Other work stays put.`;
  const factoryResetRow = (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-label={`${resetArea} clear and reset to default`}
        aria-haspopup="dialog"
        className={`${ctxBtn} border border-[#c62f2f] bg-[var(--surface)] px-3 text-[#c62f2f] dark:border-[#ff8a8a] dark:text-[#ff8a8a]`}
        onClick={openResetConfirm}
      >
        Clear and reset to default
      </button>
      <span className="min-w-[11rem] flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
        {resetEmpty ? "This is empty; reset from this device’s canvas area" : `Old work goes to the Temporary folder first, then clear ${mode === "three" ? "this scene (Pixel 3D and 3D together)" : "the current drawing"} and size it for this device`}: {freshSizeText}
      </span>
    </div>
  );
  // The confirmation itself: a dialog in the middle of the screen, the
  // same in Sketch / Pixel 2D / Pixel 3D / 3D, with what will happen written out
  // and the two choices under it. Nothing behind it can be tapped, the
  // backdrop does not dismiss it (a stray tap should not decide either
  // way), and while the old work is being filed both choices wait.
  const resetDialog = resetConfirming === resetKey ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4 py-6">
      <section
        role="alertdialog"
        aria-modal="true"
        aria-label={`${resetArea} clear and reset to default confirmation`}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-[var(--surface)] p-4 text-[var(--text)] shadow-[0_16px_50px_rgba(0,0,0,0.35)]"
        onKeyDown={(e) => {
          // Tab stays between the two choices while the dialog is up.
          if (e.key !== "Tab") return;
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (!first || !last) return;
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}
      >
        <h2 className="text-lg font-bold">{resetArea}Reset</h2>
        <p className="mt-2 text-sm font-semibold leading-6">{resetConfirmText}</p>
        {resetError && (
          <p role="alert" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm font-bold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{resetError}</p>
        )}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            autoFocus
            aria-label={`Cancel ${resetArea} clear and reset to default`}
            disabled={resetBusy}
            className="h-12 min-w-0 flex-1 rounded-xl bg-[var(--bg)] text-base font-bold text-[var(--text)] disabled:opacity-40"
            onClick={closeResetConfirm}
          >
            Cancel
          </button>
          <button
            type="button"
            aria-label={`Confirm ${resetArea} clear and reset to default`}
            disabled={resetBusy}
            className="h-12 min-w-0 flex-[1.7] rounded-xl bg-[#c62f2f] px-2 text-base font-bold text-white disabled:opacity-50"
            onClick={() => void factoryReset()}
          >
            {resetBusy ? (resetEmpty ? "Resetting…" : "Saving old content…") : "Confirm clear and reset to default"}
          </button>
        </div>
      </section>
    </div>
  ) : null;

  const selectionControls = mode === "three" && threeTool === "select" ? (
    <section aria-label="Selection and selected actions" className={isLarge ? "space-y-2 rounded-xl bg-[var(--bg)] p-2.5" : "space-y-1.5 bg-[var(--surface)] px-1.5 pt-1.5"}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>Select</span>
        <button type="button" aria-label="SelectSingle selection" aria-pressed={!selectionMultiple} className={`${ctxBtn} px-3 ${!selectionMultiple ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`} onClick={() => chooseSelectionMultiple(false)}>Single selection</button>
        <button type="button" aria-label="SelectMulti-selection" aria-pressed={selectionMultiple} className={`${ctxBtn} px-3 ${selectionMultiple ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`} onClick={() => chooseSelectionMultiple(true)}>Multi-selection</button>
        <span role="status" className="text-xs font-bold text-[var(--dim)]">
          {selectionCount} selected {threeView === "voxel" ? "blocks" : "objects"}
        </span>
        <span className="min-w-[11rem] flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
          {selectionMoving ? "Hold a selected item and drag; orange is the landing point, red does not fit" : selectionMultiple ? "Tap to add or remove; drag a box around many" : "Tap one to select it; tap empty ground to cancel"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>Then</span>
        <button type="button" aria-label="Recolour selection" disabled={!selectionCount} className={`${ctxBtn} inline-flex items-center gap-1.5 bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={recolourSelection}>
          <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-black/20" style={{ background: color }} />
          recolour
        </button>
        <button type="button" aria-label="Delete selected" disabled={!selectionCount} className={`${ctxBtn} bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={deleteSelection}>Delete</button>
        <button
          type="button"
          aria-label={selectionMoving ? "Cancel move selected" : "Move selected"}
          aria-pressed={selectionMoving}
          disabled={!selectionCount}
          className={`${ctxBtn} px-3 disabled:opacity-35 ${selectionMoving ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)]"}`}
          onClick={() => setSelectionMoving(!selectionMoving)}
        >
          {selectionMoving ? "CancelMove" : "Move"}
        </button>
        <button type="button" aria-label="Clear selection" disabled={!selectionCount} className={`${ctxBtn} bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={() => { setThreeSelection(null); setSelectionMoving(false); }}>Clear</button>
      </div>
    </section>
  ) : null;

  const sketchSelectionControls = mode === "sketch" && sketchTool === "select" ? (
    <section aria-label="Sketch Grab and selection actions" className={isLarge ? "space-y-2 rounded-xl bg-[var(--bg)] p-2.5" : "space-y-1.5 bg-[var(--surface)] px-2 pt-1.5"}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>Grab</span>
        <button type="button" aria-label="Grab with box" aria-pressed={sketchSelectKind === "rect"} className={`${ctxBtn} px-3 ${sketchSelectKind === "rect" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setSketchSelectKind("rect"); setSketchSelectionMoving(false); }}>Box</button>
        <button type="button" aria-label="Grab with lasso" aria-pressed={sketchSelectKind === "lasso"} className={`${ctxBtn} px-3 ${sketchSelectKind === "lasso" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setSketchSelectKind("lasso"); setSketchSelectionMoving(false); }}>Lasso</button>
        <span role="status" className="min-w-[11rem] flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
          {sketchSelectionBusy || (sketchSelection
            ? `Part of “${currentSketchLayer(sketch).name}” selected, inside the orange dashed line`
            : `Grabs only current layer “${currentSketchLayer(sketch).name}”; describe complex grabs to Muse`)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>Then</span>
        <button type="button" aria-label="Grab as new layer" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={() => void grabSketchToLayer()}>Grab layer</button>
        <button
          type="button"
          aria-label={sketchSelectionMoving ? "Cancel moving selection" : "Move selection"}
          aria-pressed={sketchSelectionMoving}
          disabled={!sketchSelection || Boolean(sketchSelectionBusy)}
          className={`${ctxBtn} px-2.5 disabled:opacity-35 ${sketchSelectionMoving ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--bg)]"}`}
          onClick={() => setSketchSelectionMoving(!sketchSelectionMoving)}
        >
          {sketchSelectionMoving ? "CancelMove" : "Move"}
        </button>
        <button type="button" aria-label="Delete selection" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={deleteSketchSelection}>Delete</button>
        <button type="button" aria-label="Recolour selection" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} inline-flex items-center gap-1.5 bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={() => void recolourSketchSelection()}>
          <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-black/20" style={{ background: color }} />
          recolour
        </button>
        <button type="button" aria-label="Clear selection" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={clearSketchSelection}>Clear</button>
      </div>
    </section>
  ) : null;

  // Sketch with no stack still undoes its own visible strokes (peelSketch).
  const canUndo = mode === "sketch"
    ? sketchPast.length > 0 || sketch.layers.some((l) => l.visible && l.shapes.length > 0)
    : mode === "pixel" ? pixelPast.length > 0 : threePast.length > 0;
  const canRedo = mode === "sketch" ? sketchFuture.length > 0 : mode === "pixel" ? pixelFuture.length > 0 : threeFuture.length > 0;
  const sketchCurrent = currentSketchLayer(sketch);
  const pixelCurrent = activeLayer(pixel);
  const clearLabel = mode === "three" ? "Clear" : "Clear current layer";
  const clearDisabled = mode === "sketch"
    ? sketchLayerEmpty(sketchCurrent) && curvePts.length === 0
    : mode === "pixel"
      ? pixelCurrent.cells.every((c) => !c)
      : isEmpty;
  const clearBoard = () => {
    if (mode === "sketch") {
      const doc = sketchRef.current;
      const name = currentSketchLayer(doc).name;
      commitSketch(mapSketchLayer(doc, doc.currentLayer, (l) => ({ ...l, shapes: [], image: null, photoLink: undefined })));
      setCurvePts([]);
      setNotice(`“${name}” cleared; other layers stayed put. Undo restores it.`);
      return;
    }
    if (mode === "pixel") {
      const name = activeLayer(pixelRef.current).name;
      commitPixel(withActiveCells(pixelRef.current, blankCells(pixelRef.current.size)));
      setNotice(`“${name}” cleared; other layers and frames stayed put. Undo restores it.`);
      return;
    }
    commitThree({ ...emptyThree(), space: threeRef.current.space, syncViews: threeRef.current.syncViews }, { linked: false });
    setSelectedObject(null);
    setNotice("Cleared. Undo restores it.");
  };

  // ---- Layer: the same operations in Sketch and Pixel 2D ----
  const selectSketchLayer = (id: string) => {
    const doc = sketchRef.current;
    const layer = doc.layers.find((l) => l.id === id);
    if (!layer) return;
    setCurvePts([]);
    changeSketch({ ...doc, currentLayer: id });
    setNotice(`Now drawing on “${layer.name}”.`);
  };
  const addSketchLayer = () => {
    const doc = sketchRef.current;
    if (doc.layers.length >= MAX_SKETCH_LAYERS) return;
    const layer = newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name)));
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const layers = [...doc.layers];
    layers.splice(at + 1, 0, layer);
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: layer.id });
    setNotice(`Added “${layer.name}” just above the previous layer; now drawing on it.`);
  };
  const deleteSketchLayer = () => {
    const doc = sketchRef.current;
    if (doc.layers.length <= 1) return;
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const name = currentSketchLayer(doc).name;
    const layers = doc.layers.filter((l) => l.id !== doc.currentLayer);
    const current = layers[Math.min(at, layers.length - 1)] ?? layers[0];
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: current?.id ?? "" });
    setNotice(`“${name}” deleted. Undo restores it.`);
  };
  const moveSketchLayer = (dir: 1 | -1) => {
    const doc = sketchRef.current;
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= doc.layers.length) return;
    const layers = [...doc.layers];
    const [layer] = layers.splice(at, 1);
    if (!layer) return;
    layers.splice(to, 0, layer);
    commitSketch({ ...doc, layers });
  };
  const editPixelLayers = (fn: (doc: PixelDoc) => void, history = true) => {
    const next = clonePixel(pixelRef.current);
    fn(next);
    const synced = syncPixel(next);
    if (history) commitPixel(synced);
    else { setPixel(synced); scheduleAutosave("pixel"); }
  };
  const sketchLayerRows = useMemo(
    () => (sheet === "layers" && mode === "sketch"
      ? sketch.layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          thumb: sketchLayerCanvas(l, sketch, sketchImages, 0.12).toDataURL("image/png"),
          badge: l.image ? "Has original" : sketchLayerEmpty(l) ? "Empty" : "",
        }))
      : []),
    [sheet, mode, sketch, sketchImages],
  );
  const pixelLayerRows = useMemo(
    () => (sheet === "layers" && mode === "pixel"
      ? activeFrame(pixel).layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          thumb: pixelCellsCanvas(l.cells, pixel.size, Math.max(1, Math.round(128 / pixel.size)), true).toDataURL("image/png"),
          badge: l.cells.every((c) => !c) ? "Empty" : "",
        }))
      : []),
    [sheet, mode, pixel],
  );
  const layerPanel = mode === "pixel" ? (
    <LayerPanel
      layers={pixelLayerRows}
      currentId={pixelCurrent.id}
      maxLayers={8}
      thumbClass="h-11 w-11 [image-rendering:pixelated]"
      note={`Layers in frame ${pixel.frameIndex + 1}, top layer first; upper layers cover lower ones. Tap a layer to select it. Brush, fill, eraser and clear change only the selected layer; frames and animation are in the toolbox.`}
      currentNote="Clear affects only the current layer; other layers and frames stay put."
      onSelect={(id) => {
        const at = activeFrame(pixelRef.current).layers.findIndex((l) => l.id === id);
        if (at < 0) return;
        editPixelLayers((d) => { d.layerIndex = at; }, false);
        setNotice(`Now drawing on “${activeFrame(pixelRef.current).layers[at]?.name ?? ""}”.`);
      }}
      onToggleVisible={(id) => editPixelLayers((d) => {
        const l = activeFrame(d).layers.find((x) => x.id === id);
        if (l) l.visible = !l.visible;
      })}
      onAdd={() => editPixelLayers((d) => {
        const f = activeFrame(d);
        if (f.layers.length >= 8) return;
        f.layers.splice(d.layerIndex + 1, 0, {
          id: uid(), name: uniqueLayerName(f.layers.map((l) => l.name)), visible: true, cells: blankCells(d.size),
        });
        d.layerIndex += 1;
      })}
      onDelete={() => editPixelLayers((d) => {
        const f = activeFrame(d);
        if (f.layers.length <= 1) return;
        f.layers.splice(d.layerIndex, 1);
        d.layerIndex = Math.min(d.layerIndex, f.layers.length - 1);
      })}
      onMove={(dir) => editPixelLayers((d) => {
        const f = activeFrame(d);
        const to = d.layerIndex + dir;
        if (to < 0 || to >= f.layers.length) return;
        const [layer] = f.layers.splice(d.layerIndex, 1);
        if (!layer) return;
        f.layers.splice(to, 0, layer);
        d.layerIndex = to;
      })}
      onRename={(name) => editPixelLayers((d) => { activeLayer(d).name = name; })}
    />
  ) : (
    <LayerPanel
      layers={sketchLayerRows}
      currentId={sketch.currentLayer}
      maxLayers={MAX_SKETCH_LAYERS}
      note="Top layer first; upper layers cover lower ones. Tap a layer to select it. Brush, shapes, text, eraser and clear change only the selected layer."
      currentNote={sketchCurrent.image
        ? "The current layer has an original image: brush strokes cover this layer and the eraser can erase what this layer shows; the original file itself is unchanged and Undo brings it back. Clearing the current layer removes its image and strokes; other layers stay put."
        : "Clear affects only the current layer; other layers stay put."}
      opacity={sketchCurrent.opacity}
      onSelect={selectSketchLayer}
      onToggleVisible={(id) => commitSketch(mapSketchLayer(sketchRef.current, id, (l) => ({ ...l, visible: !l.visible })))}
      onAdd={addSketchLayer}
      onDelete={deleteSketchLayer}
      onMove={moveSketchLayer}
      onRename={(name) => commitSketch(mapSketchLayer(sketchRef.current, sketchRef.current.currentLayer, (l) => ({ ...l, name })))}
      onOpacity={(opacity) => changeSketch(mapSketchLayer(sketchRef.current, sketchRef.current.currentLayer, (l) => ({ ...l, opacity, visible: true })))}
    />
  );
  const compactColors = <ColorButton compact color={color} onColor={(c) => { setColor(c); if (threeView === "voxel") setBlockChoice("color"); }} />;
  // link switch: small, in the bottom toolbar on a phone (both Pixel 3D and 3D),
  // at the top of the 3D panel on a large screen. Default on.
  const syncSwitch = (
    <button
      type="button"
      role="switch"
      aria-checked={three.syncViews}
      aria-label="link"
      title={three.syncViews ? "Link on: change either side and the other follows" : "Link off: each side changes separately"}
      onClick={toggleSyncViews}
      className="flex h-9 w-[46px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl bg-[var(--bg)] font-bold text-[var(--text)]"
    >
      <span className="text-[10px] leading-none">Link</span>
      <span aria-hidden="true" className={`relative h-4 w-7 rounded-full transition-colors ${three.syncViews ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${three.syncViews ? "left-[14px]" : "left-0.5"}`} />
      </span>
    </button>
  );

  const boardArea = (
    <div className="relative h-full min-h-0 min-w-0">
        <div ref={wrapRef} className={`flex h-full w-full items-center justify-center ${isLarge ? "p-2" : "p-0.5"}`}>
          {!boardLoaded ? (
            <p className="text-sm font-semibold text-[var(--dim)]">Loading your draft…</p>
          ) : mode === "three" ? (
            <ThreeBoard
              doc={three}
              tool={threeTool}
              color={color}
              block={blockChoice}
              symmetry={threeSymmetry}
              lineHeight={lineHeight}
              selectedId={selectedObject}
              selection={threeSelection}
              selectionMultiple={selectionMultiple}
              selectionMoving={selectionMoving}
              resetSignal={cameraReset}
              viewSignal={cameraVersion}
              screenshotRef={screenshotRef}
              cameraRef={cameraRef}
              onCameraChange={() => setCameraVersion((v) => v + 1)}
              onSelect={setSelectedObject}
              onSelectionChange={setThreeSelection}
              onSelectionMovingChange={setSelectionMoving}
              onCommit={commitThree}
              onNotice={setNotice}
              onCoordinate={(at) => setCoordinate({ mode: "three", ...at })}
            />
          ) : (
            <canvas
              key={mode}
              ref={canvasRef}
              width={mode === "sketch" ? sketch.width : BOARD}
              height={mode === "sketch" ? sketch.height : BOARD}
              style={{ width: canvasW, height: canvasH }}
              className="touch-none rounded-md bg-white shadow-[0_2px_14px_rgba(27,37,55,0.22)]"
              role="application"
              aria-label={mode === "sketch" ? "Canvas. Sketch with a finger, use Move to drag the paper, and pinch to zoom and pan" : "Pixel 2D canvas. Tap cells to colour them, use Move to drag the view, and pinch to zoom and pan"}
              onWheel={onCanvasWheel}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            />
          )}
        </div>
        <p
          role="status"
          className={`pointer-events-none absolute left-1/2 top-3 max-w-[92%] -translate-x-1/2 truncate rounded-full px-3 py-1 text-xs font-semibold ${
            notice ? "bg-[#1b2537] text-white" : "bg-white/85 text-[#5b6b80]"
          }`}
        >
          {notice || hint}
        </p>
        <p
          aria-label="Action coordinates and current size"
          style={{ fontSize: coordinateFontSize, lineHeight: 1.25 }}
          className="pointer-events-none absolute bottom-1.5 left-1.5 max-w-[96%] bg-transparent px-1.5 py-0.5 font-mono font-semibold text-[#2b3a4f]"
        >
          {mode === "sketch"
            ? `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"}/${sketch.width}×${sketch.height}`
            : mode === "pixel"
              ? `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"}/${pixel.size}×${pixel.size}`
              : `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"},z:${coordinate?.mode === mode ? coordinate.z ?? "—" : "—"}/${threeView === "voxel" ? `${three.space.width}×${three.space.depth}×${three.space.height}` : `${threePrecision.width}×${threePrecision.depth}×${threePrecision.height}`}`}
        </p>
    </div>
  );
  const toolControls = (
    <>
        {mode === "sketch" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-5 gap-1"}>
            {SKETCH_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={t.label}
                aria-pressed={sketchTool === t.id}
                className={toolBtn(sketchTool === t.id)}
                onClick={() => { setSketchTool(t.id); if (curvePtsRef.current.length) { setCurvePts([]); scheduleAutosave("sketch"); } if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </div>
        )}
        {mode === "pixel" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-8 gap-1"}>
            {PIXEL_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={t.label}
                aria-pressed={pixelTool === t.id}
                className={toolBtn(pixelTool === t.id)}
                onClick={() => { setPixelTool(t.id); if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
            <button type="button" aria-label="Pixel toolbox" className={toolBtn(pixelTool === "dither" || pixelTool === "replace")} onClick={() => { setDrawerOpen(false); setSheet("pixelTools"); }}>
              <Icon name="tools" />
              toolbox
            </button>
          </div>
        )}
        {mode === "three" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : threeView === "voxel" ? "grid grid-cols-6 gap-1" : "grid grid-cols-5 gap-1"}>
            {(threeView === "voxel" ? PIXEL3D_TOOLS : SMOOTH3D_TOOLS).map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={`3D ${t.label}`}
                aria-pressed={threeTool === t.id}
                className={toolBtn(threeTool === t.id)}
                onClick={() => { setThreeTool(t.id); if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </div>
        )}
        <section aria-label="Toolbox: tap a name to use it directly; tick it to put it in the Custom toolbar above" className="mt-2 space-y-1.5">
          <p className="text-xs font-bold text-[var(--dim)]">Toolbox <span className="font-semibold">· Tap a name to use it directly without adding it to the toolbar first. Tick the small box on the right to put it in the Custom toolbar above, and tap the box again to remove it. Choose as many as you like; that row shows the leftmost {COMMON_TOOL_VISIBLE} by default and swipes sideways for more</span></p>
          <div className="flex flex-wrap gap-1">
            {areaTools.map((t) => {
              const picked = commonTools[commonArea].includes(t.id);
              return (
                <div key={t.id} className="flex h-9 max-w-full overflow-hidden rounded-lg border border-[var(--border)]">
                  <button
                    type="button"
                    aria-label={`Use ${t.label} directly`}
                    aria-pressed={t.active}
                    onClick={() => useToolboxItem(t)}
                    className={`flex min-w-0 items-center gap-0.5 whitespace-nowrap px-1.5 text-xs font-bold ${t.active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`}
                  >
                    <Icon name={t.icon} />{t.label}
                  </button>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={picked}
                    aria-label={picked ? `Remove ${t.label} from the Custom toolbar above` : `Put ${t.label} in the Custom toolbar above`}
                    onClick={() => toggleCommonTool(t.id, t.label)}
                    className="flex w-8 shrink-0 items-center justify-center border-l border-[var(--border)] bg-[var(--surface)]"
                  >
                    <span aria-hidden="true" className={`flex h-4 w-4 items-center justify-center rounded-[4px] border text-[11px] font-black leading-none ${picked ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--dim)] text-transparent"}`}>✓</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
    </>
  );
  const colorControls = (
    <div className="flex items-center gap-2">
      <ColorButton color={color} onColor={setColor} />
      <span className="text-xs font-semibold text-[var(--dim)]">{color.toUpperCase()} · Open the circle, slide to the colour and lift</span>
    </div>
  );
  const blockHotbar = (
    <div className="flex gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Block bar; swipe sideways to choose a block">
      {BLOCKS.map((b) => (
        <button
          key={b.id}
          type="button"
          aria-label={`block ${b.label}`}
          aria-pressed={blockChoice === b.id}
          onClick={() => { setBlockChoice(b.id); if (threeTool === "rotate") setThreeTool("voxel"); }}
          className={`flex shrink-0 items-center rounded-lg border-2 text-[10px] font-bold h-9 gap-1 px-1.5 ${blockChoice === b.id ? "border-[var(--accent)] bg-[var(--surface)]" : "border-transparent bg-black/15 text-white dark:bg-white/10"}`}
        >
          <img src={blockThumb(b.id)} alt="" className={`h-6 w-6 [image-rendering:pixelated]`} />
          {b.label}
        </button>
      ))}
      <button
        type="button"
        aria-label="Solid-colour block"
        aria-pressed={blockChoice === "color"}
        onClick={() => { setBlockChoice("color"); if (threeTool === "rotate") setThreeTool("voxel"); }}
        className={`flex shrink-0 items-center rounded-lg border-2 text-[10px] font-bold h-9 gap-1 px-1.5 ${blockChoice === "color" ? "border-[var(--accent)] bg-[var(--surface)]" : "border-transparent bg-black/15 text-white dark:bg-white/10"}`}
      >
        <span className={"h-6 w-6 border border-black/25"} style={{ background: color }} />
        Solid
      </button>
    </div>
  );
  const contextControls = (
    <div className="space-y-2">
        {mode === "sketch" && (
          <>
            {isLarge && sketchSelectionControls}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>Line width</span>
              {WIDTHS.map((w) => (
                <button
                  key={w.v}
                  type="button"
                  aria-label={`Line width ${w.label}`}
                  aria-pressed={width === w.v}
                  onClick={() => setWidth(w.v)}
                  className={`flex ${isLarge ? "h-9 flex-1" : "h-8 w-11"} items-center justify-center rounded-lg ${width === w.v ? "bg-[#1b2537] dark:bg-[#eef2f8]" : "bg-[var(--bg)]"}`}
                >
                  <span className={`rounded-full ${width === w.v ? "bg-white dark:bg-[#1b2537]" : "bg-[var(--text)]"}`} style={{ width: 26, height: Math.max(2, w.v / 2) }} />
                </button>
              ))}
              <button type="button" aria-pressed={filled} onClick={() => setFilled(!filled)} className={`${ctxBtn} ${isLarge ? "flex-1" : "px-3"} ${filled ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}>
                Solid
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>This device view {Math.round(sketchView.scale * 100)}%</span>
              <button type="button" aria-label="Zoom paper out" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoomSketch(1 / 1.6)}>−</button>
              <button type="button" aria-label="Zoom paper in" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoomSketch(1.6)}>＋</button>
              <button type="button" aria-label="Reset paper view" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setSketchView({ scale: 1, x: 0, y: 0 })}>Fit</button>
              <span className="min-w-[11rem] flex-1 text-[11px] font-semibold text-[var(--dim)]">After zooming in, drag with Move or two fingers to bring off-screen content back</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>canvas {sketch.width}×{sketch.height}</span>
              <button
                type="button"
                aria-label="Expand Sketch all around"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={sketch.width >= MAX_SKETCH_W || sketch.height >= MAX_SKETCH_H}
                onClick={expandSketchNow}
              >
                Expand all around
              </button>
              <span className="min-w-[11rem] flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
                +{SKETCH_EXPAND} on every side; original coordinates and Background position stay put · maximum {MAX_SKETCH_W}×{MAX_SKETCH_H}
              </span>
            </div>
            {factoryResetRow}
            {!isLarge && <LayerButton name={sketchCurrent.name} onClick={() => setSheet("layers")} className="h-9 w-full" />}
          </>
        )}

        {mode === "pixel" && (
          <>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>canvas {pixel.size}×{pixel.size} cells</span>
            <button
              type="button"
              aria-label="Expand Pixel 2D all around"
              className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
              disabled={pixel.size >= MAX_PIXEL_SIZE}
              onClick={expandPixelNow}
            >
              Expand all around
            </button>
            <span className="min-w-[11rem] flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
              +{PIXEL_EXPAND} cells on every side; all frames and layers stay in the middle · maximum {MAX_PIXEL_SIZE}×{MAX_PIXEL_SIZE} cells
            </span>
          </div>
          {factoryResetRow}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>Grid presets</span>
            {[16, 32, 64].map((s) => (
              <button
                key={s}
                type="button"
                aria-label={`${s} by ${s} grid`}
                aria-pressed={pixel.size === s}
                onClick={() => {
                  if (s !== pixelRef.current.size) {
                    commitPixel(resizePixel(pixelRef.current, s));
                    setView({ scale: 1, x: 0, y: 0 });
                    setNotice(`Changed to ${s}×${s}; Undo changes it back.`);
                  }
                }}
                className={`${ctxBtn} ${isLarge ? "flex-1" : "px-2.5"} ${pixel.size === s ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
              >
                {s}×{s}
              </button>
            ))}
            <button type="button" aria-label="Zoom out" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoom(1 / 1.6)}>−</button>
            <button type="button" aria-label="Zoom in" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoom(1.6)}>＋</button>
            <button type="button" aria-label="Reset pixel view" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setView({ scale: 1, x: 0, y: 0 })}>Fit</button>
            <span className="text-[11px] font-semibold leading-4 text-[var(--dim)]">This device’s view {Math.round(view.scale * 100)}% · drag with Move or two fingers · smaller presets crop edges, Undo restores them</span>
          </div>
          {!isLarge && <LayerButton name={pixelCurrent.name} onClick={() => setSheet("layers")} className="h-9 w-full" />}
          </>
        )}

        {mode === "three" && threeTool === "line" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>Line height {lineHeight}</span>
            <button type="button" aria-label="Lower line height" className={`${isLarge ? "h-9 w-11 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => setLineHeight(Math.max(0, lineHeight - 1))}>−</button>
            <button type="button" aria-label="Raise line height" className={`${isLarge ? "h-9 w-11 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => setLineHeight(Math.min(three.space.height, lineHeight + 1))}>＋</button>
            <button
              type="button"
              className={`${ctxBtn} bg-[var(--bg)] ${isLarge ? "flex-1" : "px-2.5"} disabled:opacity-35`}
              disabled={!three.lines.length}
              onClick={() => commitThree({
                ...threeRef.current,
                lines: threeRef.current.lines.map((l, i) => i === threeRef.current.lines.length - 1 ? { ...l, height: Math.min(threeRef.current.space.height, l.height + 1) } : l),
              })}
            >
              Raise last line
            </button>
            <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setCameraReset(cameraReset + 1)}>Reset view</button>
          </div>
        )}
        {mode === "three" && threeTool === "object" && (
          <>
            <div className={isLarge ? "grid grid-cols-3 gap-1.5" : "flex flex-wrap gap-1.5"}>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("box")}>Add block</button>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("sphere")}>Add sphere</button>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("cylinder")}>Add cylinder</button>
            </div>
            {currentObject && (
              <div className="grid grid-cols-5 gap-1">
                {([
                  ["Left", () => patchObject({ x: Math.max(currentThreeBounds.minX, currentObject.x - 0.5) })],
                  ["Right", () => patchObject({ x: Math.min(currentThreeBounds.maxX, currentObject.x + 0.5) })],
                  ["Forward", () => patchObject({ z: Math.min(currentThreeBounds.maxZ, currentObject.z + 0.5) })],
                  ["Back", () => patchObject({ z: Math.max(currentThreeBounds.minZ, currentObject.z - 0.5) })],
                  ["Raise", () => patchObject({ y: Math.min(three.space.height, currentObject.y + 0.5) })],
                  ["Lower", () => patchObject({ y: Math.max(0.3, currentObject.y - 0.5) })],
                  ["Zoom out", () => patchObject({ scale: Math.max(0.4, currentObject.scale - 0.2) })],
                  ["Zoom in", () => patchObject({ scale: Math.min(3, currentObject.scale + 0.2) })],
                  ["Recolour", () => patchObject({ color })],
                  ["Delete object", () => {
                    commitThree({ ...threeRef.current, objects: threeRef.current.objects.filter((o) => o.id !== currentObject.id) });
                    setSelectedObject(null);
                  }],
                ] as [string, () => void][]).map(([label, fn]) => (
                  <button key={label} type="button" aria-label={`Object ${label}`} className={`${isLarge ? "h-9 text-xs" : "h-8 text-[11px]"} rounded-lg bg-[var(--bg)] font-bold`} onClick={fn}>{label}</button>
                ))}
              </div>
            )}
          </>
        )}
        {mode === "three" && (
          <div className="space-y-2.5">
            {isLarge && selectionControls}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>space {three.space.width}×{three.space.depth}×{three.space.height} cells (length×width×height)</span>
              <button
                type="button"
                aria-label="Expand floor"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={three.space.width >= MAX_SPACE || three.space.depth >= MAX_SPACE}
                onClick={expandThreeFloor}
              >
                Expand floor
              </button>
              <button
                type="button"
                aria-label="Add height"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={three.space.height >= MAX_SPACE}
                onClick={expandThreeHeight}
              >
                Add height
              </button>
              <span className="w-full text-[11px] font-semibold leading-4 text-[var(--dim)]">
                Pixel 3D and 3D share one space; Expand floor adds +{FLOOR_EXPAND} cells all around and Add height +{HEIGHT_EXPAND} cells, with blocks and model unmoved · maximum {MAX_SPACE}×{MAX_SPACE}×{MAX_SPACE} cells
              </span>
              {threeView !== "voxel" && (
                <span className="w-full text-[11px] font-semibold leading-4 text-[var(--dim)]">
                  3D is not stacked blocks: model vertex coordinates are stored to 0.001 cell, so the bottom left shows actual precision (cells×1000, only there and not repeated in the bottom bar). That is coordinate resolution, not how many points can be stacked; model detail depends on triangle count (at most 60,000 vertices and 80,000 triangles, imported STL under 30,000 faces), and detail smoothed from blocks remains at block level.
                </span>
              )}
            </div>
            {factoryResetRow}
            {isLarge && (
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-xs font-semibold leading-5 text-[var(--dim)]">
                  {three.syncViews ? "Link on: change either side and the other follows" : "Link off: each side changes separately; changing one leaves the other unchanged"}
                </p>
              </div>
            )}
            <div className="flex gap-1" aria-label="Pixel and smooth switch">
              <button type="button" aria-pressed={threeView === "voxel"} className={`${ctxBtn} flex-1 ${threeView === "voxel" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={showPixel3d}>
                Pixel blocks
              </button>
              <button type="button" aria-pressed={threeView === "smooth"} className={`${ctxBtn} flex-1 ${threeView === "smooth" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={showSmooth3d}>
                Smooth realistic
              </button>
              {three.model && (
                <button type="button" aria-pressed={threeView === "model"} className={`${ctxBtn} flex-1 ${threeView === "model" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setThreeView("model"); setThreeTool("rotate"); }}>
                  Original model
                </button>
              )}
            </div>
            <p className="text-xs font-semibold text-[var(--dim)]">
              {threeView === "voxel"
                ? `Pixel 3D · ${three.voxels.length}/${MAX_VOXELS} blocks${three.model ? ` · original model “${three.model.name}” remains` : ""}`
                : threeView === "smooth"
                  ? `Smooth version · ${three.voxels.length} blocks remain; switch back to pixel blocks to keep editing`
                  : `Original model · ${three.model?.name ?? ""}; tell Muse what to change or voxelise it yourself`}
            </p>
            {threeBusy && <p role="status" className="text-xs font-bold text-[var(--accent)]">{threeBusy}</p>}
            {threeView === "voxel" && (
              <>
                {blockHotbar}
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" aria-pressed={threeSymmetry} className={`${ctxBtn} px-2.5 ${threeSymmetry ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => setThreeSymmetry(!threeSymmetry)}>
                    Symmetrical building
                  </button>
                  <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} disabled={!three.voxels.length} onClick={copyTopLayer}>
                    Copy top layer
                  </button>
                  <button
                    type="button"
                    className={`${ctxBtn} bg-[var(--bg)] px-2.5`}
                    onClick={() => {
                      const voxels = pixelToVoxels(pixelRef.current);
                      if (!voxels.length) setNotice("Pixel 2D is empty. Draw a figure there first.");
                      else {
                        commitThree({ ...threeRef.current, voxels, voxelsFromModel: false, view: "voxel" });
                        setNotice("Pixel 2D is standing up. Drag to rotate it and keep building.");
                      }
                    }}
                  >
                    Make Pixel 2D 3D
                  </button>
                </div>
                <button type="button" className="h-10 w-full rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!three.voxels.length} onClick={smoothNow}>
                  Smooth into realistic object
                </button>
              </>
            )}
            <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={ctxLabel}>Voxel detail</span>
                {([[16, "coarse 16"], [24, "medium 24"], [32, "fine 32"]] as [number, string][]).map(([res, label]) => (
                  <button
                    key={res}
                    type="button"
                    aria-label={`Voxel detail ${label}`}
                    aria-pressed={voxelRes === res}
                    className={`${ctxBtn} px-2.5 ${voxelRes === res ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
                    onClick={() => setVoxelRes(res)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={placeEarphone}>
                  Put in earphone holder
                </button>
                <label className={`${ctxBtn} inline-flex cursor-pointer items-center bg-[var(--bg)] px-2.5`}>
                  Import STL model
                  <input
                    type="file"
                    accept=".stl,model/stl"
                    aria-label="Import STL model file"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void importStl(f); e.target.value = ""; }}
                  />
                </label>
                <label className={`${ctxBtn} inline-flex cursor-pointer items-center bg-[var(--bg)] px-2.5`}>
                  Photo to blocks
                  <input
                    type="file"
                    accept="image/*"
                    aria-label="Choose a photo to turn into pixel blocks"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void photoToVoxels(URL.createObjectURL(f)); e.target.value = ""; }}
                  />
                </label>
                {photoState.data?.current?.imageUrl && (
                  <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => void photoToVoxels(photoState.data?.current?.imageUrl ?? "")}>
                    Turn Photos image into blocks
                  </button>
                )}
              </div>
              {three.model && (
                <>
                  <button type="button" className="h-10 w-full rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" onClick={() => voxelizeModelNow()}>
                    Voxelise “{three.model.name}” into pixel style
                  </button>
                  <div className="grid grid-cols-5 gap-1">
                    {([
                      ["Left", () => patchModel({ x: Math.max(currentThreeBounds.minX, (three.model?.x ?? 0) - 1) })],
                      ["Right", () => patchModel({ x: Math.min(currentThreeBounds.maxX, (three.model?.x ?? 0) + 1) })],
                      ["Forward", () => patchModel({ z: Math.min(currentThreeBounds.maxZ, (three.model?.z ?? 0) + 1) })],
                      ["Back", () => patchModel({ z: Math.max(currentThreeBounds.minZ, (three.model?.z ?? 0) - 1) })],
                      ["Turn left", () => patchModel({ rotY: (three.model?.rotY ?? 0) + Math.PI / 12 })],
                      ["Turn right", () => patchModel({ rotY: (three.model?.rotY ?? 0) - Math.PI / 12 })],
                      ["Zoom in", () => patchModel({ scale: Math.min(4, (three.model?.scale ?? 1) * 1.15) })],
                      ["Zoom out", () => patchModel({ scale: Math.max(0.2, (three.model?.scale ?? 1) / 1.15) })],
                      ["Recolour", () => patchModel({ color })],
                      [three.model.tilt ? "Stand up" : "Lay down", () => patchModel({ tilt: !three.model?.tilt })],
                    ] as [string, () => void][]).map(([label, fn]) => (
                      <button key={label} type="button" aria-label={`Model ${label}`} className={`${isLarge ? "h-9 text-xs" : "h-8 text-[11px]"} rounded-lg bg-[var(--bg)] font-bold`} onClick={fn}>{label}</button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={`${ctxBtn} bg-[var(--bg)] px-2.5`}
                    onClick={() => {
                      commitThree({ ...threeRef.current, model: null, view: threeRef.current.voxels.length ? "voxel" : "smooth" });
                      setNotice("Model removed; Undo restores it.");
                    }}
                  >
                    Remove model
                  </button>
                </>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setCameraReset(cameraReset + 1)}>Reset view</button>
                <span className="min-w-[11rem] flex-1 text-[11px] font-semibold text-[var(--dim)]">
                  Export below: STL/3MF for printing, GLB/OBJ for games, adjustable size
                </span>
              </div>
            </div>
          </div>
        )}
    </div>
  );
  const actionControls = (
        <div className={isLarge ? "flex flex-col gap-2" : "flex gap-2"}>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => (isEmpty ? setNotice("The board is still empty. Draw something first.") : save.mutate())}
            className={`${isLarge ? "h-12 px-6 text-base" : "h-9 px-4 text-sm"} rounded-xl bg-[var(--bg)] font-bold disabled:opacity-50`}
          >
            {save.isPending ? "Savemedium…" : "Save"}
          </button>
          <div className="flex min-w-0 flex-1 gap-2">
            {mode === "sketch" && (
              <label className={`${isLarge ? "h-12 text-base" : "h-9 text-sm"} flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg)] px-3 font-bold ${importBusy ? "opacity-50" : ""}`}>
                {importBusy ? "Importmedium…" : "Import"}
                <input
                  type="file"
                  aria-label="Import image into Sketch"
                  className="sr-only"
                  disabled={importBusy}
                  accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,image/avif,image/x-icon,image/heic,image/heif,image/tiff,.png,.jpg,.jpeg,.jfif,.webp,.gif,.bmp,.svg,.avif,.ico,.heic,.heif,.tif,.tiff,.pdf,.pptx,.ppt"
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importSketchImage(f); }}
                />
              </label>
            )}
            <button type="button" onClick={() => openExport()} className={`${isLarge ? "h-12 text-base" : "h-9 text-sm"} min-w-0 flex-1 rounded-xl bg-[var(--accent)] px-3 font-bold text-[var(--on-accent)]`}>
              Export
            </button>
          </div>
          <button type="button" onClick={openVideo} className={`${isLarge ? "h-12 text-base" : "h-9 px-4 text-sm"} rounded-xl bg-[var(--bg)] font-bold`}>
            Video
          </button>
        </div>
  );
  const pixelToolsPanel = (
    <PixelToolsSheet
      doc={pixel}
      color={color}
      symmetry={symmetry}
      pixelPerfect={pixelPerfect}
      onion={onion}
      ditherPattern={ditherPattern}
      onColor={setColor}
      onSymmetry={setSymmetry}
      onPixelPerfect={setPixelPerfect}
      onOnion={setOnion}
      onDitherPattern={setDitherPattern}
      onPickTool={(tool) => { setPixelTool(tool); setSheet(null); }}
      onCommit={commitPixel}
      onChange={(doc) => { setPixel(doc); scheduleAutosave("pixel"); }}
      onExportGif={() => openExport("gif")}
      onNotice={setNotice}
    />
  );


  // The bottom options, one set for all four areas: on a phone two short
  // rows (colour + this area's frequent options, then Tools / Layer or the
  // current tool / Undo / Redo / Full screen), on a large screen — computer,
  // iPad, iPad Pro — the same buttons in one row. Every button is h-9 so
  // the two phone rows take little screen. 3D precision is NOT here: it
  // lives only in the content area's bottom-left readout.
  const bottomBtn = "h-9 shrink-0 rounded-lg bg-[var(--bg)] px-2 text-[13px] font-bold disabled:opacity-35";
  const bottomColor = mode === "three" ? compactColors : <ColorButton color={color} onColor={setColor} compact />;
  const pickedTools = commonTools[commonArea].flatMap((id) => areaTools.filter((t) => t.id === id));
  // Custom toolbar: no cap on picks. Up to six share the row; past six each
  // button is exactly a sixth of the row, so the leftmost six show by
  // default and the rest are a sideways swipe away.
  const commonToolBtn = (active: boolean) =>
    `flex h-9 items-center justify-center gap-0.5 whitespace-nowrap rounded-lg px-0.5 text-[11px] font-bold ${pickedTools.length > COMMON_TOOL_VISIBLE ? "w-[calc((100%_-_30px)/6)] shrink-0" : `min-w-0 flex-1 ${isLarge ? "max-w-[76px]" : ""}`} ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`;
  const bottomFrequent = (
    <div
      aria-label="Custom toolbar, leftmost six shown by default; swipe sideways for more"
      className={`flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${isLarge ? "max-w-[486px]" : ""}`}
    >
      {pickedTools.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-label={`Custom toolbar ${t.label}`}
          aria-pressed={t.active}
          className={commonToolBtn(t.active)}
          onClick={t.run}
        >
          <Icon name={t.icon} />{t.label}
        </button>
      ))}
    </div>
  );
  const bottomMiddle = mode === "three" ? (
    <>
      <span role="status" className={`truncate text-center text-xs font-bold text-[var(--dim)] ${isLarge ? "w-16 shrink-0" : "min-w-0 flex-1"}`}>
        {THREE_TOOLS.find((t) => t.id === threeTool)?.label ?? ""}
      </span>
      {syncSwitch}
    </>
  ) : (
    <>
      <LayerButton
        name={mode === "pixel" ? pixelCurrent.name : sketchCurrent.name}
        onClick={() => { setDrawerOpen(false); setSheet("layers"); }}
        className={`h-9 min-w-0 flex-1 ${isLarge ? "max-w-56" : ""}`}
      />
    </>
  );
  const toolsButton = (
    <button
      type="button"
      aria-label={`${resetArea} tools`}
      aria-expanded={drawerOpen}
      onClick={() => setDrawerOpen(!drawerOpen)}
      className="h-9 shrink-0 rounded-lg bg-[#1b2537] px-3 text-[13px] font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
    >
      Tools {drawerOpen ? "▾" : "▴"}
    </button>
  );
  const openHistory = () => {
    setHistoryFrom({ mode, view: threeView, label: resetArea });
    setDrawerOpen(false);
    setSheet("history");
  };
  const returnFromHistory = () => {
    const from = historyFrom;
    setSheet(null);
    if (!from) return;
    if (from.mode !== mode) switchMode(from.mode);
    if (from.mode === "three" && threeView !== from.view) setThreeView(from.view);
  };
  const bottomActions = (
    <>
      <button type="button" className={bottomBtn} onClick={undo} disabled={!canUndo}>Undo</button>
      <button type="button" className={bottomBtn} onClick={redo} disabled={!canRedo}>Redo</button>
      <button
        type="button"
        aria-label="History"
        className={bottomBtn}
        onClick={openHistory}
      >
        History
      </button>
    </>
  );

  // Every area is a tab panel in this one screen — the tab bar never leaves,
  // so no area (AI Image included) can trap the user on a sub-page.
  const aiPanel = (
    // No AI Image heading (the tab bar already says it): the current picture
    // sits right under the tab bar at full width, its own actions tight under
    // it, then the prompt and generation controls, and every picture ever
    // generated as a thumbnail grid below. With no current picture, nothing
    // is reserved at the top.
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl">
        {ai.data?.current?.imageUrl && (
          <img src={ai.data.current.imageUrl} alt={ai.data.current.prompt} className="block h-auto w-full bg-white" />
        )}
        <div className="px-3 pb-3 pt-1.5">
          <div className="rounded-2xl bg-[var(--surface)] p-3">
          {ai.data?.current?.imageUrl && (
            <div>
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" disabled={aiLinkBusy} className={`${chipBtn(false)} disabled:opacity-50`} onClick={() => ai.data?.current && putAiOnBoard(ai.data.current, "draw")}>
                  Put on board and keep drawing
                </button>
                <button type="button" disabled={aiLinkBusy} className={`${chipBtn(false)} disabled:opacity-50`} onClick={() => ai.data?.current && putAiOnBoard(ai.data.current, "trace")}>
                  Translucent tracing
                </button>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <span className={ctxLabel}>Convert to pixels</span>
                {[16, 32, 64].map((n) => (
                  <button key={n} type="button" aria-label={`Convert to ${n} pixels`} aria-pressed={convertSize === n} className={chipBtn(convertSize === n)} onClick={() => setConvertSize(n)}>
                    {n}
                  </button>
                ))}
                <button
                  type="button"
                  className="h-10 flex-1 rounded-lg bg-[#1b2537] text-sm font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
                  onClick={() => ai.data?.current && aiToPixel(ai.data.current)}
                >
                  Convert to Pixel 2D
                </button>
              </div>
            </div>
          )}
          <AiLinkPanel
            on={aiLink}
            busy={aiLinkBusy}
            message={aiLinkMsg}
            layers={sketch.layers.map((l) => ({ id: l.id, name: l.name }))}
            layerId={aiLinkLayerId}
            onToggle={() => void toggleAiLink()}
            onLayerChange={(id) => void changeAiLinkLayer(id)}
          />

          <div className="mt-4 flex min-h-9 items-center gap-2">
            <label className="min-w-0 flex-1 text-sm font-semibold text-[var(--dim)]" htmlFor="ai-prompt">prompt</label>
            <button
              type="button"
              disabled={(!aiPrompt && !ai.data?.current) || clearAi.isPending || generateAi.isPending}
              onClick={() => clearAi.mutate(aiCurrentNow())}
              className="h-9 shrink-0 rounded-lg bg-[var(--bg)] px-3 text-sm font-bold text-[#c93232] disabled:opacity-35 dark:text-[#ff8a8a]"
            >
              {clearAi.isPending ? "Clearing…" : "Clear prompt"}
            </button>
          </div>
          <textarea
            id="ai-prompt"
            {...FIELDS.updateAiPrompt.prompt}
            value={aiPrompt}
            rows={3}
            disabled={clearAi.isPending}
            placeholder="For example: a little pixel robot in a red scarf, standing in snow"
            onChange={(e) => {
              setAiPrompt(e.target.value);
              syncAi(e.target.value, aiStyle, aiSize);
            }}
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base text-[var(--text)] disabled:opacity-60"
          />
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            {sameAiCount
              ? `This prompt has generated ${sameAiCount} images. Generating again gives another result like drawing a card; earlier ones stay unoverwritten in history below.`
              : "The prompt synchronises automatically, and you can also tell Muse in chat. No popup: before choosing history, generating again or clearing, the current prompt and image first go automatically to the Temporary folder, so nothing is lost and it can be chosen back from history below within 7 days by default; clearing also puts away the current result above."}
          </p>

          <div className="mt-3 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 text-sm font-semibold text-[var(--dim)]">Style</span>
              <div className="grid min-w-0 flex-1 grid-cols-4 gap-1.5">
                {([["pixel", "Pixel 2D"], ["product", "Product sketch"], ["three", "3D render"], ["illustration", "Illustration"]] as [AiStyle, string][]).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={aiStyle === v}
                    className={optionChip(aiStyle === v)}
                    onClick={() => { setAiStyle(v); syncAi(aiPrompt, v, aiSize); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 text-sm font-semibold text-[var(--dim)]">size</span>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5">
                {([["square", "Square"], ["portrait", "Portrait"], ["landscape", "Landscape"]] as [AiSize, string][]).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={aiSize === v}
                    className={optionChip(aiSize === v)}
                    onClick={() => { setAiSize(v); syncAi(aiPrompt, aiStyle, v); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {aiError && <p role="alert" className="mt-3 text-sm font-semibold text-[#e23b3b]">{aiError}</p>}
          <button
            type="button"
            disabled={!aiPromptTrimmed || generateAi.isPending || clearAi.isPending}
            onClick={() => generateAi.mutate()}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
          >
            {generateAi.isPending && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />}
            {aiGenerateLabel}
          </button>

          {compareId != null && ai.data?.current?.imageUrl && (
            <div className="mt-5">
              <p className="text-sm font-bold">Compare</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {([
                  ["For comparison", ai.data.history.find((h) => h.id === compareId)],
                  ["Current image", ai.data.current],
                ] as [string, AiImage | undefined][]).map(([label, image]) => (
                  <figure key={label}>
                    {image?.imageUrl && (
                      <img src={image.imageUrl} alt={`${label}: ${image.prompt}`} className="aspect-square w-full rounded-lg bg-white object-cover" />
                    )}
                    <figcaption className="mt-1 text-xs text-[var(--dim)]">
                      <span className="font-bold text-[var(--text)]">{label}</span> {image?.prompt}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

          {ai.data && ai.data.history.length > 0 && (
            <div className="mt-5 border-t border-[var(--border)] pt-3">
              <p className="text-sm font-bold">Generation history · {ai.data.history.length} items</p>
              <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
                Each item keeps generated content with its prompt at the time. Tap one to switch directly with no popup: the current prompt and image first go automatically to the Temporary folder, so nothing is lost and it can be chosen back within 7 days by default; move it in Assets to another folder or favourite it to keep it longer.
              </p>
              <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                {ai.data.history.map((image) => {
                  const selected = ai.data?.current?.id === image.id;
                  const historyState = aiHistoryState(image);
                  return (
                    <div
                      key={image.id}
                      className={`min-w-0 rounded-xl bg-[var(--bg)] p-1.5 ${selected ? "ring-2 ring-[var(--accent)]" : ""}`}
                    >
                      <button
                        type="button"
                        aria-label={`Select this AI history image: ${image.prompt}`}
                        aria-pressed={selected}
                        disabled={historyState.alreadyCurrent || restoreAi.isPending || clearAi.isPending || generateAi.isPending}
                        onClick={() => chooseAiHistory(image)}
                        className="relative block w-full overflow-hidden rounded-lg disabled:cursor-default"
                      >
                        {image.imageUrl ? (
                          <img src={image.imageUrl} alt="" loading="lazy" className="block aspect-square w-full bg-white object-cover" />
                        ) : (
                          <span className="flex aspect-square w-full items-center justify-center bg-white px-1 text-center text-[11px] font-semibold text-[#5b6b80]">{image.saved_current ? "Prompt before replacement" : "Image unreadable"}</span>
                        )}
                        {selected && (
                          <span className="absolute left-1 top-1 rounded-md bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-bold leading-4 text-[var(--on-accent)]">Selected</span>
                        )}
                      </button>
                      <p className="mt-1.5 line-clamp-2 min-h-8 text-[11px] font-semibold leading-4">{image.prompt}</p>
                      <p className="mt-0.5 text-[10px] leading-4 text-[var(--dim)]">
                        {new Date(image.created_at).toLocaleString("en-GB", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                        {image.saved_current ? " · kept before replacement" : ""}
                      </p>
                      {ai.data?.current?.imageUrl && image.imageUrl && (
                        <button
                          type="button"
                          aria-label={`Compare this AI history image with the current image: ${image.prompt}`}
                          disabled={selected}
                          onClick={() => setCompareId(image.id)}
                          className="mt-1 h-8 w-full rounded-lg bg-[var(--surface)] text-xs font-bold text-[var(--text)] disabled:opacity-40"
                        >
                          {selected ? "Current image" : "Compare"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
  const videoPanel = (
        <div ref={videoPageRef} className="h-full overflow-y-auto bg-[var(--bg)] pb-safe text-[var(--text)]">
          <div className="mx-auto max-w-3xl px-3 py-3">

            {pendingVideos.length > 0 && (
              <p role="status" className="mt-2 flex items-start gap-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm leading-6">
                <span className="mt-2 h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden="true" />
                <span>
                  <span className="font-bold">New version generating{pendingVideos.length > 1 ? ` (${pendingVideos.length})` : ""}.</span>
                  Sent to Muse; it usually takes a while. Go back and keep drawing, and this will update when ready.
                  {shownVideo ? "The finished previous version is below for now." : ""}
                </span>
              </p>
            )}
            {failedNewestVideo && (
              <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6 text-[#e23b3b]">
                Latest version could not be generated: {failedNewestVideo.video?.error || "The action prompt is still here; please try again."}
                {shownVideo ? "Below is the finished previous version." : ""}
              </p>
            )}

            {shownVideo?.video?.url && (
              <div className="mt-3">
                <h3 className="text-base font-bold">
                  {shownVideo.id === latestDoneVideo?.id ? "Latest finished video" : "Viewing this version"}
                </h3>
                <div className="mt-2">
                  <VideoPlayer key={shownVideo.id} url={shownVideo.video.url} title={shownVideo.title} poster={shownVideo.imageUrl} />
                </div>
              </div>
            )}

            <div className="mt-4">
              <div className="flex items-center gap-2">
                <h3 className="flex-1 text-sm font-bold text-[var(--dim)]">Action prompt</h3>
                {videoPromptOpen && (
                  <button type="button" className={smallBtn} onClick={() => setVideoPromptOpen(false)}>Close</button>
                )}
              </div>
              {videoPromptOpen ? (
                <textarea
                  {...FIELDS.requestVideo.prompt}
                  id="video-prompt"
                  aria-label="Action prompt"
                  value={videoPrompt}
                  rows={4}
                  autoFocus
                  placeholder="For example: make the child run and wave at the end"
                  onChange={(e) => { setVideoPrompt(e.target.value); syncVideo(e.target.value, videoSource); }}
                  className="mt-1.5 max-h-44 w-full overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                />
              ) : (
                <button
                  type="button"
                  aria-label="Edit action prompt"
                  onClick={() => setVideoPromptOpen(true)}
                  className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left"
                >
                  <span className={`line-clamp-2 text-base leading-6 ${videoPrompt.trim() ? "text-[var(--text)]" : "text-[var(--dim)]"}`}>
                    {videoPrompt.trim() || "Tap here to write the action, such as: make the child run and wave at the end"}
                  </span>
                  <span className="mt-1 block text-xs font-bold text-[var(--accent)]">Tap here to edit the prompt</span>
                </button>
              )}
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">Edit it yourself or tell Muse what to change; this updates after Muse edits it, then tap Generate again.</p>
            </div>

            <h3 className="mt-6 text-base font-bold">{videos.length ? "Generate again" : "Make a video"}</h3>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">Choose a drawing and animate it with the prompt above. Successful regeneration replaces that drawing’s old video and keeps only the latest; favourited videos are not automatically deleted.</p>

            <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">Source drawing</h3>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {([["sketch", "Current Sketch"], ["pixel", "Current Pixel"], ["three", "Current 3D"], ["ai", "AI Image"], ["drawing", "Assets"]] as [VideoSourceKind, string][]).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={videoSource.kind === kind}
                  className={chipBtn(videoSource.kind === kind)}
                  onClick={() => chooseVideoSource({ kind, id: kind === "drawing" ? videoSource.id : null })}
                >
                  {label}
                </button>
              ))}
            </div>
            {videoSource.kind === "drawing" && (
              <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                {(drawings.data?.drawings ?? []).filter((d) => !d.trashed_at && d.mode !== "video" && d.mode !== "audio").map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    aria-label={`Choose ${d.title} for video`}
                    aria-pressed={videoSource.id === d.id}
                    className={`overflow-hidden rounded-lg border-2 bg-white ${videoSource.id === d.id ? "border-[#e4572e]" : "border-[var(--border)]"}`}
                    onClick={() => chooseVideoSource({ kind: "drawing", id: d.id })}
                  >
                    {d.imageUrl
                      ? <img src={d.imageUrl} alt="" className="aspect-square w-full object-contain [image-rendering:pixelated]" />
                      : <span className="flex aspect-square w-full items-center justify-center px-1 text-center text-[10px] text-[#5b6b80]">{d.title}</span>}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3 flex items-start gap-3 rounded-2xl bg-[var(--surface)] p-3">
              {videoSourceInfo.thumb
                ? <img src={videoSourceInfo.thumb} alt={`Source drawing: ${videoSourceInfo.title}`} className="h-28 w-24 shrink-0 rounded-lg bg-white object-contain [image-rendering:pixelated]" />
                : <span className="flex h-28 w-24 shrink-0 items-center justify-center rounded-lg bg-white px-2 text-center text-xs text-[#5b6b80]">No image yet</span>}
              <div className="min-w-0 flex-1">
                <p className="font-bold">{videoSourceInfo.title}</p>
                <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
                  {videoSourceInfo.note || "Generate from this drawing’s latest version. Video is short and moderate resolution by default to save space."}
                </p>
              </div>
            </div>

            {videoError && <p role="alert" className="mt-2 text-sm font-semibold text-[#e23b3b]">{videoError}</p>}
            <button
              type="button"
              disabled={startVideo.isPending}
              onClick={() => {
                if (videoSourceInfo.empty) { setVideoError(videoSourceInfo.note || "Choose a drawing first."); return; }
                if (!videoPrompt.trim()) { setVideoError("Write an action first, such as making the child run."); return; }
                startVideo.mutate();
              }}
              className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            >
              {startVideo.isPending ? "Sending to Muse…" : videos.length ? "Generate again from prompt" : "Generate video"}
            </button>

            {videos.length > 0 && (
              <p className="mt-2 pb-4 text-xs leading-5 text-[var(--dim)]">Only the latest video for one drawing is kept; favourites are not automatically deleted and sit with other drawings’ videos in Assets.</p>
            )}
          </div>
        </div>
  );
  const settingsPanel = (
<div className="h-full overflow-y-auto pb-safe"><div className="mx-auto max-w-3xl px-3 py-3">
      <DeviceSettings state={deviceState} thisId={thisDeviceId} onState={setDeviceState} />
      <section aria-label="Coordinate text" className="mt-2 rounded-2xl bg-[var(--surface)] p-3">
        <p className="text-sm font-bold">Bottom-left coordinate size</p>
        <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
          Action coordinates and current size at bottom left in Sketch, Pixel 2D, 3D and Pixel 3D (coordinates first, size after) are very small by default; enlarge them if hard to read. This size is only a temporary display setting on this device, never written into work or changed on other devices.
        </p>
        <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6" role="group" aria-label="Choose coordinate size">
          {[8, 10, 12, 14, 16, 18].map((size) => (
            <button
              key={size}
              type="button"
              aria-label={`Coordinate size ${size} pixels${size === 10 ? ", default" : ""}`}
              aria-pressed={coordinateFontSize === size}
              className={chipBtn(coordinateFontSize === size)}
              onClick={() => setCoordinateFontSize(size)}
            >
              {size}{size === 10 ? " default" : ""}
            </button>
          ))}
        </div>
        <p role="status" className="mt-2 font-mono font-semibold text-[var(--dim)]" style={{ fontSize: coordinateFontSize, lineHeight: 1.35 }}>
          Preview: x:3,y:5,z:-2/32×32×32
        </p>
      </section>
      <div className="mt-2 rounded-2xl bg-[var(--surface)] p-3">
          <p className="text-sm font-bold">How long the Temporary folder keeps items</p>
          <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
            The Temporary folder is the trash: new and casual work starts here, and content deleted in any area goes here whole, marked Deleted. Within 7 days by default it can be restored from Assets or moved to another folder; only then is it automatically deleted. Retention belongs to each folder: your own are permanent by default and can be changed individually in Assets to 7 days, 30 days or permanent. Favourites never deleted, open drawings and Background originals are not automatically deleted.
          </p>
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {([3, 7, 14, 30, 90, 0] as number[]).map((d) => (
              <button
                key={d}
                type="button"
                aria-label={d ? `Keep for ${d} days` : "Do not automatically delete"}
                aria-pressed={retentionDays === d}
                disabled={retentionMutation.isPending}
                className={chipBtn(retentionDays === d)}
                onClick={() => retentionMutation.mutate(d)}
              >
                {d ? `${d} days` : "Do not automatically delete"}
              </button>
            ))}
          </div>
          <button type="button" className="mt-4 h-11 w-full rounded-xl bg-[var(--bg)] text-base font-bold" onClick={() => setSheet("gallery")}>
            Assets: folders, size, favourites, downloads and cleanup
          </button>
</div></div></div>
  );
  const openAsset = (d: Summary) => {
        // Opening something out of the Temporary folder bin is fetching it
        // back. A live frame is copied into Photos first (the copy is the
        // retrieval), then the frame itself comes out of the bin too.
        void (async () => {
          if (d.trashed_at && d.mode !== "liveframe") {
            await api.restoreDrawings({ ids: [d.id] }).catch(() => undefined);
            void queryClient.invalidateQueries({ queryKey: ["drawings"] });
            void queryClient.invalidateQueries({ queryKey: ["storage"] });
          }
          if (d.mode === "photo") void api.openPhoto({ id: d.id }).then((r) => { void queryClient.invalidateQueries({ queryKey: ["photo"] }); setSheet("photo"); handlePhotoLinkResult(r.link); });
          else if (d.mode === "liveframe") void api.openLiveFrameInPhoto({ id: d.id })
            .then(async (r) => {
              if (d.trashed_at) await api.restoreDrawings({ ids: [d.id] }).catch(() => undefined);
              void queryClient.invalidateQueries({ queryKey: ["photo"] }); void queryClient.invalidateQueries({ queryKey: ["drawings"] }); setSheet("photo"); handlePhotoLinkResult(r.link);
            })
            .catch((e: unknown) => setNotice(e instanceof Error ? e.message : "This frame was not put into Photos. Please try again."));
          else if (d.mode === "audio") void api.openAudio({ id: d.id }).then(() => { void queryClient.invalidateQueries({ queryKey: ["audio"] }); setSheet("audio"); });
          else if (d.mode === "voicepack") void api.selectVoicePack({ id: d.id }).then(() => { void queryClient.invalidateQueries({ queryKey: ["audio"] }); setSheet("audio"); });
          else if (d.mode === "image") {
            // An AI record opened from Assets is picked straight back
            // into AI Image (current content auto-filed in the Temporary folder
            // first, no popup); other image works keep the viewer.
            const { drawing } = await api.getDrawing({ id: d.id }).catch(() => ({ drawing: null }));
            let isAi = false;
            try { isAi = !!drawing && (JSON.parse(drawing.document) as { ai?: boolean }).ai === true; } catch { /* viewer below */ }
            if (isAi) { setSheet("ai"); restoreAi.mutate({ id: d.id, current: aiCurrentNow() }); }
            else setViewer(d.trashed_at ? { ...d, trashed_at: null } : d);
          }
          else if (d.mode === "video") setViewer(d.trashed_at ? { ...d, trashed_at: null } : d);
          else openDrawing.mutate({ id: d.id });
        })();
  };
  const galleryPanel = (
    <AssetManager
      drawings={drawings.data?.drawings ?? []}
      loading={drawings.isPending}
      error={drawings.isError}
      onRetry={() => void drawings.refetch()}
      storage={storage.data}
      notice={notice}
      onNotice={setNotice}
      onOpen={openAsset}
      onView={setViewer}
      onRenamed={(id, title) => {
        (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
          if (metaRefs.current[m].id === id) setMeta(m, { id, title });
        });
      }}
      onNew={(m) => void newDrawing(m)}
      onDeleted={handleDeleted}
      beforeChange={() => enqueue(flushAllAutosaves)}
      openTempNonce={openTempNonce}
    />
  );
  // Large image / playback is a panel under the tab bar too, never a full-screen
  // sub-page: closing it lands back in the area it was opened from.
  const viewerPanel = liveViewer ? (
    <div className="h-full overflow-y-auto bg-[#121926] pb-safe text-white">
          <div className="mx-auto max-w-2xl px-3 py-3">
            <div className="flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{liveViewer.title}</h2>
              {!liveViewer.video && liveViewer.imageUrl && (
                <a href={liveViewer.imageUrl} download={`${liveViewer.title}.png`} className="flex h-9 shrink-0 items-center rounded-lg bg-white/15 px-3 text-sm font-bold">
                  Download image
                </a>
              )}
            <button type="button" aria-label="Close large image" onClick={() => setViewer(null)} className="h-9 shrink-0 rounded-lg bg-white/15 px-3 text-sm font-bold">Close</button>
            </div>
            {liveViewer.note && <p className="mt-2 text-sm text-white/70">{liveViewer.note}</p>}
            {liveViewer.video ? (
              <div className="mt-3">
                <p className="mb-2 text-sm text-white/70">Action: {liveViewer.video.prompt}</p>
                {liveViewer.video.status === "done" && liveViewer.video.url ? (
                  <VideoPlayer key={liveViewer.id} url={liveViewer.video.url} title={liveViewer.title} poster={liveViewer.imageUrl} />
                ) : liveViewer.video.status === "failed" ? (
                  <p role="alert" className="rounded-xl bg-white/10 px-3 py-3 text-sm font-semibold leading-6">{liveViewer.video.error || "Video could not be generated. Go back and generate it again."}</p>
                ) : (
                  <p role="status" className="rounded-xl bg-white/10 px-3 py-3 text-sm leading-6">Muse is generating the video; this will update when ready.</p>
                )}
              </div>
            ) : (
              liveViewer.imageUrl && <img src={liveViewer.imageUrl} alt={liveViewer.title} className="mt-3 w-full rounded-xl bg-white [image-rendering:pixelated]" />
            )}
          </div>
        </div>
  ) : null;
  const areaPanel =
    viewerPanel ?? (
    sheet === "ai" ? aiPanel
    : sheet === "video" ? videoPanel
    : sheet === "settings" ? settingsPanel
    : sheet === "gallery" ? galleryPanel
    : sheet === "history" ? (
      <HistoryPanel drawings={drawings.data?.drawings ?? []} storage={storage.data} onOpen={openAsset} onGoAssets={() => setSheet("gallery")} fromLabel={historyFrom?.label ?? resetArea} onBack={returnFromHistory} />
    )
    : sheet === "photo" ? (
      <PhotoBoard
        onTrace={(id) => void tracePhoto(id)}
        onEditInSketch={(id) => void tracePhoto(id, true)}
        sketchLayers={sketch.layers.map((l) => ({ id: l.id, name: l.name }))}
        photoLinkLayerId={photoLinkLayerId}
        onPhotoLinkLayerChange={(id) => void changePhotoLinkLayer(id)}
        onVideo={(id) => { chooseVideoSource({ kind: "drawing", id }); setVideoError(""); setSheet("video"); }}
        photoLink={photoLink}
        photoLinkBusy={photoLinkBusy}
        photoLinkMessage={photoLinkMsg}
        onTogglePhotoLink={() => void togglePhotoLink()}
        onPhotoLinkResult={(link) => { handlePhotoLinkResult(link); }}
        onOpenTemp={() => { setOpenTempNonce((n) => n + 1); setSheet("gallery"); }}
      />
    )
    : sheet === "help" ? <HelpPanel version={APP_VERSION} />
    : sheet === "audio" ? <AudioBoard />
    : sheet === "live" ? (
      <LiveVideo onCapturing={setLiveCapturing} onGoPhoto={() => setSheet("photo")} onGoVideo={() => setSheet("video")} onPhotoLinkResult={(link) => { handlePhotoLinkResult(link); }} />
    )
    : null);

  // The one-row tab bar scrolls sideways; keep the open tab in sight by
  // moving only the bar itself, never the page under it.
  useEffect(() => {
    const bar = tabBarRef.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !tab) return;
    const left = tab.offsetLeft - bar.offsetLeft;
    if (left < bar.scrollLeft) bar.scrollTo({ left: Math.max(0, left - 4) });
    else if (left + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: left + tab.offsetWidth - bar.clientWidth + 4 });
    }
  }, [mode, sheet]);

  return (
    <OneScreen maxWidth={isLarge ? "100%" : "56rem"} className="bg-[var(--bg)] text-[var(--text)]">
      {(
        <>
          {/* Info bar: the topmost line, above the mode and video buttons. */}
          <div className={isLarge ? "flex items-center gap-2 px-3 pt-3" : "px-2.5 pt-1"}>
            <InfoArea
              normalItems={normalInfoItems}
              priorityItems={priorityInfoItems}
              className={isLarge ? "h-8 min-w-0 flex-1 text-sm" : "h-6 text-xs"}
            />
            {isLarge && (
              <>
                <button type="button" className={smallBtn} disabled={clearDisabled} onClick={clearBoard}>{clearLabel}</button>
              </>
            )}
          </div>
          <div className={`relative z-10 shrink-0 bg-[var(--bg)] ${isLarge ? "px-3 pt-2" : "px-2 pt-1"}`}>
            <div ref={tabBarRef} className="flex flex-nowrap gap-1 overflow-x-auto overscroll-x-contain rounded-xl bg-[var(--surface)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="TalkCanvas areas; swipe sideways for more">
              {([
                ["sketch", "Sketch", () => switchMode("sketch"), mode === "sketch"],
                ["pixel", "Pixel 2D", () => switchMode("pixel"), mode === "pixel"],
                ["three", "3D", showSmooth3d, mode === "three" && threeView !== "voxel"],
                ["pixel3d", "Pixel 3D", showPixel3d, mode === "three" && threeView === "voxel"],
              ] as [string, string, () => void, boolean][]).map(([id, label, open, active]) => {
                // History is not a tab: the area it was opened from keeps
                // its lit tab, so it never looks like nowhere is selected.
                const selected = sheet === "history" && historyFrom
                  ? id === (historyFrom.mode === "three" ? (historyFrom.view === "voxel" ? "pixel3d" : "three") : historyFrom.mode)
                  : !areaPanel && active;
                return (
                <button key={id} type="button" role="tab" aria-selected={selected}
                  onClick={() => { setViewer(null); setSheet(null); open(); }}
                  className={`${isLarge ? "h-10 flex-1 px-3 text-sm" : "h-9 px-3.5 text-[13px]"} shrink-0 whitespace-nowrap rounded-lg font-bold ${selected ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "text-[var(--dim)]"}`}>
                  {label}
                </button>
                );
              })}
              {([
                ["ai", "AI Image"], ["photo", "Photos"], ["video", "Video"], ["audio", "Audio"],
                ["live", "Live Video"], ["gallery", "Assets"], ["settings", "Settings"], ["help", "Help"],
              ] as ["ai" | "photo" | "video" | "audio" | "live" | "gallery" | "settings" | "help", string][]).map(([a, label]) => (
                <button key={a} type="button" role="tab" aria-selected={sheet === a} aria-label={label}
                  onClick={() => { setViewer(null); if (a === "video") openVideo(); else setSheet(a); }}
                  className={`${isLarge ? "h-10 flex-1 px-3 text-sm" : "h-9 px-3.5 text-[13px]"} shrink-0 whitespace-nowrap rounded-lg font-bold ${sheet === a ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <OneScreen.Fill className="relative min-h-0 overflow-hidden">
        {areaPanel ? <div role="tabpanel" className="h-full min-h-0">{areaPanel}</div> : isLarge ? (
          <div className={`grid h-full min-h-0 grid-rows-[minmax(0,1fr)] gap-2 px-3 pb-2 ${drawerOpen ? "grid-cols-[116px_minmax(0,1fr)_248px] min-[1024px]:grid-cols-[152px_minmax(0,1fr)_308px]" : "grid-cols-[minmax(0,1fr)_248px] min-[1024px]:grid-cols-[minmax(0,1fr)_308px]"}`}>
            {drawerOpen && (
            <aside aria-label="Toolbar" className="min-h-0 space-y-3 overflow-y-auto rounded-2xl bg-[var(--surface)] p-2.5">
              <div className="flex items-center gap-1">
                <h2 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">{resetArea}Tools</h2>
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2`} onClick={() => setDrawerOpen(false)}>Close</button>
              </div>
              {toolControls}
              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                {actionControls}
                <button type="button" className="h-11 w-full rounded-xl bg-[var(--bg)] text-sm font-bold" onClick={openHistory}>
                  History
                </button>
                <button type="button" className="h-11 w-full rounded-xl bg-[var(--bg)] text-sm font-bold" onClick={() => setSheet("settings")}>
                  Settings
                </button>
              </div>
            </aside>
            )}
            {boardArea}
            <aside aria-label="Palette and panel" className="min-h-0 space-y-4 overflow-y-auto rounded-2xl bg-[var(--surface)] p-3">
              <section className="space-y-2.5">
                <h2 className="text-sm font-bold text-[var(--dim)]">Palette</h2>
                {colorControls}
                {contextControls}
              </section>
              {mode === "pixel" && (
                <section>
                  <h2 className="text-sm font-bold text-[var(--dim)]">Frames and pixel tools</h2>
                  {pixelToolsPanel}
                </section>
              )}
              <section className="space-y-2 border-t border-[var(--border)] pt-3">
                <div className="flex min-h-9 items-center gap-2">
                  <h2 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">AI prompt</h2>
                  <button
                    type="button"
                    disabled={(!aiPrompt && !ai.data?.current) || clearAi.isPending || generateAi.isPending}
                    onClick={() => clearAi.mutate(aiCurrentNow())}
                    className="h-9 shrink-0 rounded-lg bg-[var(--bg)] px-2.5 text-sm font-bold text-[#c93232] disabled:opacity-35 dark:text-[#ff8a8a]"
                  >
                    {clearAi.isPending ? "Clearing…" : "Clear prompt"}
                  </button>
                </div>
                <textarea
                  {...FIELDS.updateAiPrompt.prompt}
                  aria-label="AI prompt"
                  value={aiPrompt}
                  rows={3}
                  disabled={clearAi.isPending}
                  placeholder="For example: a little pixel robot in a red scarf"
                  onChange={(e) => { setAiPrompt(e.target.value); syncAi(e.target.value, aiStyle, aiSize); }}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base text-[var(--text)]"
                />
                {aiError && <p role="alert" className="text-sm font-semibold text-[#e23b3b]">{aiError}</p>}
                <button
                  type="button"
                  disabled={!aiPromptTrimmed || generateAi.isPending || clearAi.isPending}
                  onClick={() => generateAi.mutate()}
                  className="h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
                >
                  {aiGenerateLabel}
                </button>
                {sameAiCount > 0 && (
                  <p className="text-xs leading-5 text-[var(--dim)]">This prompt has generated {sameAiCount} images; generating again will not overwrite earlier ones.</p>
                )}
                {ai.data?.current?.imageUrl && (
                  <img src={ai.data.current.imageUrl} alt={ai.data.current.prompt} className="w-full rounded-xl bg-white" />
                )}
                <button type="button" className="h-10 w-full rounded-lg bg-[var(--bg)] text-sm font-bold" onClick={() => setSheet("ai")}>
                  Style, result and history thumbnails
                </button>
              </section>
            </aside>
          </div>
        ) : boardArea}
      </OneScreen.Fill>

      {sunnyResult && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-xl bg-[#fff1ea] px-3 py-2 text-[#1b2537] dark:bg-[#3a241c] dark:text-[#eef2f8]">
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-bold">{sunnyResult.showing === "sunny" ? "Muse finished editing." : "This is your original."}</span>
            {sunnyResult.note ? ` ${sunnyResult.note}` : ""}
          </p>
          <button
            type="button"
            className="shrink-0 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[var(--on-accent)]"
            onClick={() => openDrawing.mutate({
              id: sunnyResult.showing === "sunny" ? sunnyResult.sourceId : sunnyResult.polishedId,
              keepHistory: true,
              result: { ...sunnyResult, showing: sunnyResult.showing === "sunny" ? "original" : "sunny" },
            })}
          >
            {sunnyResult.showing === "sunny" ? "View original" : "View edit"}
          </button>
          <button type="button" aria-label="Close Muse edit notice" className="shrink-0 rounded-lg bg-black/10 px-2 py-1.5 text-xs font-bold dark:bg-white/15" onClick={() => setMuseResult(null)}>
            Close
          </button>
        </div>
      )}

      {!areaPanel && (
        <>
          {/* Bottom options, same in all four areas: a phone gets two
              short rows, a large screen one row. Selection operations
              appear above only while selecting. */}
          {!isLarge && (mode === "three" ? selectionControls : sketchSelectionControls)}
          {isLarge ? (
            <div className="relative z-20 flex shrink-0 items-center gap-1.5 bg-[var(--surface)] px-3 py-1.5" aria-label="Bottom options">
              {toolsButton}
              {bottomFrequent}
              {bottomColor}
              <div className="min-w-0 flex-1" />
              {bottomMiddle}
              {bottomActions}
            </div>
          ) : (
            <div className="relative z-20 shrink-0 space-y-1 bg-[var(--surface)] px-2 pb-1.5 pt-1" aria-label="Bottom options">
              <div className="flex items-center gap-1.5">
                {bottomFrequent}
              </div>
              <div className="flex items-center gap-1.5">
                {toolsButton}
                {bottomColor}
                {bottomMiddle}
                {bottomActions}
              </div>
            </div>
          )}
          {!isLarge && drawerOpen && (
            <div className="fixed inset-x-0 bottom-0 z-30 max-h-[58dvh] overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-2.5 pb-safe pt-2 shadow-[0_-8px_30px_rgba(27,37,55,0.28)]">
              <div className="mb-1.5 flex items-center">
                <h2 className="flex-1 text-sm font-bold">{resetArea}Tools<span className="ml-2 text-[10px] font-semibold text-[var(--dim)]">TalkCanvas {APP_VERSION} · {APP_UPDATED}</span></h2>
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setDrawerOpen(false)}>
                  Close
                </button>
              </div>
              <div className="space-y-1.5 pb-2">
                {toolControls}
                {colorControls}
                {contextControls}
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={smallBtn} onClick={undo} disabled={!canUndo}>Undo</button>
                  <button type="button" className={smallBtn} onClick={redo} disabled={!canRedo}>Redo</button>
                  <button type="button" className={smallBtn} disabled={clearDisabled} onClick={clearBoard}>{clearLabel}</button>
                  <button
                    type="button"
                    className={smallBtn}
                    onClick={openHistory}
                  >
                    History
                  </button>
                  <button type="button" className={smallBtn} onClick={() => { setDrawerOpen(false); setSheet("settings"); }}>
                    Settings
                  </button>
                </div>
                {actionControls}
              </div>
            </div>
          )}
        </>
      )}

      {sheet === "export" && (
        <Sheet title="Export" onClose={() => setSheet(null)}>
          <label className="block text-sm font-semibold text-[var(--dim)]" htmlFor="export-name">File name</label>
          <input
            id="export-name"
            value={exportName}
            maxLength={80}
            onChange={(e) => setExportName(e.target.value)}
            className="mt-1 h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
          />
          <p className="mt-4 text-sm font-semibold text-[var(--dim)]">format</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {(mode === "three"
              ? [["png", "PNG screenshot"], ["stl", "STL"], ["3mf", "3MF"], ["obj", "OBJ"], ["glb", "GLB"]]
              : [["png", "PNG"], ["jpg", "JPG"], ["jpeg", "JPEG"], ["webp", "WebP"], ["gif", "GIF"], ["bmp", "BMP"], ["svg", "SVG"], ["pdf", "PDF"], ["pptx", "PPTX"]]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-label={`Export ${label}`}
                aria-pressed={exportFormat === value}
                className={chipBtn(exportFormat === value)}
                onClick={() => setExportFormat(value as AnyFormat)}
              >
                {label}
              </button>
            ))}
          </div>
          {mode !== "three" && (
            <>
              <p className="mt-4 text-sm font-semibold text-[var(--dim)]">Background</p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button type="button" aria-pressed={!exportWhite} className={chipBtn(!exportWhite)} onClick={() => setExportWhite(false)}>Transparent</button>
                <button type="button" aria-pressed={exportWhite} className={chipBtn(exportWhite)} onClick={() => setExportWhite(true)}>White</button>
              </div>
              <p className="mt-1.5 text-xs text-[var(--dim)]">JPG, JPEG, BMP, PDF and PPTX cannot be transparent, so white is used.</p>
            </>
          )}
          {mode === "pixel" && (
            <>
              <p className="mt-4 text-sm font-semibold text-[var(--dim)]">Pixel size</p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button type="button" aria-pressed={exportPixelSize === "original"} className={chipBtn(exportPixelSize === "original")} onClick={() => setExportPixelSize("original")}>
                  original {pixel.size}×{pixel.size}
                </button>
                <button type="button" aria-pressed={exportPixelSize === "large"} className={chipBtn(exportPixelSize === "large")} onClick={() => setExportPixelSize("large")}>
                  Sharp enlarged version
                </button>
              </div>
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                Enlargement stays sharp and pixels remain square. {pixel.frames.length > 1 ? `GIF will animate ${pixel.frames.length} frames.` : ""}
              </p>
            </>
          )}
          {mode === "sketch" && exportFormat === "svg" && (
            <p className="mt-3 text-xs text-[var(--dim)]">SVG keeps strokes and shapes as vectors where possible, so enlargement stays sharp.</p>
          )}
          {mode === "three" && (
            <>
              <p className="mt-3 text-xs text-[var(--dim)]">
                Exporting the currently shown {threeView === "voxel" ? "Pixel blocks" : threeView === "smooth" ? "smooth version" : "Original model"}.
                STL and 3MF are for 3D printers (3MF with colour); coloured GLB and OBJ go straight into Unity, Godot and Blender for games; PNG is a screenshot of the current view.
              </p>
              {exportFormat !== "png" && (
                <>
                  <p className="mt-4 text-sm font-semibold text-[var(--dim)]">size</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <button type="button" aria-pressed={exportSizing === "print"} className={chipBtn(exportSizing === "print")} onClick={() => setExportSizing("print")}>
                      3D printing (millimetres)
                    </button>
                    <button type="button" aria-pressed={exportSizing === "game"} className={chipBtn(exportSizing === "game")} onClick={() => setExportSizing("game")}>
                      Game (1 cell = 1 metre)
                    </button>
                  </div>
                  {exportSizing === "print" ? (
                    <>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-[var(--dim)]">Longest side</span>
                        {[50, 100, 150, 200].map((mm) => (
                          <button key={mm} type="button" aria-label={`Longest side ${mm} millimetres`} aria-pressed={exportMm === mm} className={chipBtn(exportMm === mm)} onClick={() => setExportMm(mm)}>
                            {mm}mm
                          </button>
                        ))}
                        <input
                          type="number"
                          aria-label="Longest side in millimetres"
                          min={5}
                          max={1000}
                          value={exportMm}
                          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setExportMm(v); }}
                          className="h-10 w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 text-sm font-bold text-[var(--text)]"
                        />
                        <span className="text-xs font-semibold text-[var(--dim)]">mm</span>
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
                        Printed size about {(() => {
                          const longest = Math.max(threeExportSize.x, threeExportSize.y, threeExportSize.z) || 1;
                          const k = Math.max(5, exportMm || 100) / longest;
                          return `${(threeExportSize.x * k).toFixed(0)} × ${(threeExportSize.y * k).toFixed(0)} × ${(threeExportSize.z * k).toFixed(0)}  mm (width×height×depth)`;
                        })()}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
                      In game about {threeExportSize.x.toFixed(1)} × {threeExportSize.y.toFixed(1)} × {threeExportSize.z.toFixed(1)} metres (width×height×depth), with colours
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {exportError && <p role="alert" className="mt-3 text-sm font-semibold text-[#e23b3b]">{exportError}</p>}
          <button type="button" disabled={exportBusy} onClick={() => void doExport("share")} className="mt-5 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {exportBusy ? "Making the file…" : "Share file"}
          </button>
          <button type="button" disabled={exportBusy} onClick={() => void doExport("download")} className="mt-2 h-12 w-full rounded-xl bg-[var(--bg)] text-base font-bold disabled:opacity-50">
            Download to phone
          </button>
        </Sheet>
      )}

      {sheet === "pixelTools" && (
        <Sheet title="Pixel toolbox" onClose={() => setSheet(null)}>
          {pixelToolsPanel}
        </Sheet>
      )}

      {sheet === "layers" && mode !== "three" && (
        <Sheet title={mode === "pixel" ? "Pixel 2DLayer" : "SketchLayer"} onClose={() => setSheet(null)}>
          {layerPanel}
        </Sheet>
      )}

      {sheet === "text" && (
        <Sheet title="Write a label" onClose={() => setSheet(null)}>
          <input
            aria-label="Label text"
            value={textValue}
            maxLength={60}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
            placeholder="For example: this should bend here"
            className="h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
          />
          <button
            type="button"
            className="mt-4 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]"
            onClick={() => {
              if (textAt && textValue.trim()) {
                addSketchShape({
                  t: "text", color, size: width <= 4 ? 36 : width <= 8 ? 48 : width <= 14 ? 64 : 88, at: textAt, text: textValue.trim(),
                });
              }
              setSheet(null);
            }}
          >
            Write on paper
          </button>
        </Sheet>
      )}

      {resetDialog}
    </OneScreen>
  );
}


function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Sample frames out of the MP4 in the browser and encode a looping GIF. */
async function videoToGif(url: string): Promise<Blob> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("Video could not be read, so no GIF can be made."));
  });
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (!duration || !video.videoWidth) throw new Error("Video could not be read, so no GIF can be made.");
  const frames = Math.min(30, Math.max(8, Math.round(duration * 4)));
  const w = 320;
  const h = Math.max(1, Math.round((320 * video.videoHeight) / video.videoWidth));
  const canvases: HTMLCanvasElement[] = [];
  for (let i = 0; i < frames; i++) {
    video.currentTime = Math.min(duration - 0.05, (duration * i) / frames + 0.01);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      video.onseeked = () => { clearTimeout(timer); resolve(); };
    });
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(video, 0, 0, w, h);
    canvases.push(canvas);
  }
  return gifBlob(canvases, Math.max(5, Math.round((duration * 100) / frames)));
}

/** Real WebM: replay the MP4 through a canvas and record it (silent). */
async function videoToWebm(url: string): Promise<Blob> {
  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error("This browser cannot convert to WebM. Use MP4 or GIF.");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("Video could not be read or converted to WebM."));
  });
  const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Video could not be read or converted to WebM.");
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => (chunks.length
      ? resolve(new Blob(chunks, { type: "video/webm" }))
      : reject(new Error("WebM could not be made. Use MP4 or GIF.")));
    recorder.onerror = () => reject(new Error("WebM could not be made. Use MP4 or GIF."));
  });
  const draw = () => {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (!video.ended) requestAnimationFrame(draw);
  };
  video.onended = () => setTimeout(() => recorder.state !== "inactive" && recorder.stop(), 150);
  recorder.start(250);
  await video.play();
  draw();
  return done;
}

function VideoPlayer({ url, title, poster }: { url: string; title: string; poster?: string | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  // The list refetches every few seconds; keeping the first URL for this
  // video means a refreshed address can never reset the player mid-tap.
  const [src] = useState(url);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [opening, setOpening] = useState(false);
  const [playError, setPlayError] = useState("");
  const [loop, setLoop] = useState(true);
  // Never autoplays: the cover and the big play button show first, and it
  // only moves (with sound) when the play button is tapped. After that the
  // native controls stay uncovered, so nothing can block them.
  const [muted, setMuted] = useState(false);
  const play = async (withMuted = muted) => {
    const el = ref.current;
    if (!el) return;
    setPlayError("");
    setOpening(true);
    el.muted = withMuted;
    el.volume = 1;
    if (el.readyState === 0) el.load();
    try {
      await el.play();
      setStarted(true);
    } catch (e) {
      // Show the real reason and uncover the native controls to try there.
      setStarted(true);
      setPlayError(`Could not play: ${e instanceof Error ? e.message : "the browser would not play it"}. Try the play button at bottom left of the video, or download it first.`);
    } finally {
      setOpening(false);
    }
  };
  const togglePlay = () => (playing ? ref.current?.pause() : void play());
  const toggleSound = () => {
    const el = ref.current;
    if (!el) return;
    el.muted = !muted;
    el.volume = 1;
    setMuted(!muted);
    if (muted && el.paused) void play(false);
  };
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [format, setFormat] = useState<"mp4" | "gif" | "webm">("mp4");
  const [fileName, setFileName] = useState(title.replace(/[\\/:*?"<>|]/g, "") || "My video");
  const webmOk = typeof MediaRecorder !== "undefined"
    && ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].some((t) => MediaRecorder.isTypeSupported(t));
  const btn = "h-9 rounded-lg bg-[var(--bg)] px-3 text-xs font-bold text-[var(--text)] disabled:opacity-50";
  const save = async (how: "download" | "share") => {
    setBusy(how);
    setError("");
    setDone("");
    try {
      const blob = format === "mp4" ? await (await fetch(url)).blob()
        : format === "gif" ? await videoToGif(url)
        : await videoToWebm(url);
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "My video"}.${format}`;
      if (how === "share") {
        const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
        if (navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: name });
            setDone(`${name} shared`);
            return;
          } catch { return; }
        }
        downloadBlob(blob, name);
        setDone(`Sharing cannot open here, so downloaded ${name}; send it to chat from phone files`);
        return;
      }
      downloadBlob(blob, name);
      setDone(`Downloaded ${name} to the phone`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "filecould not be created. Please try again.");
    } finally {
      setBusy("");
    }
  };
  return (
    <div>
      <div className="relative">
        <video
          ref={ref}
          src={src}
          controls
          loop={loop}
          poster={poster ?? undefined}
          playsInline
          preload="auto"
          aria-label={title}
          onPlay={() => { setPlaying(true); setStarted(true); setPlayError(""); }}
          onPause={() => setPlaying(false)}
          onError={() => {
            const code = ref.current?.error?.code;
            setStarted(true);
            setPlayError(code === 4
              ? "This browser cannot play this video format. Download the MP4 first."
              : "Video could not be loaded. Check the network and play again, or download it first.");
          }}
          className="w-full rounded-xl bg-black"
        />
        {!started && (
          <button
            type="button"
            aria-label="Play video"
            onClick={togglePlay}
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/25"
          >
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow-lg">
              <svg viewBox="0 0 24 24" className="ml-1.5 h-10 w-10" fill="currentColor" aria-hidden="true">
                <path d="M7 4.5v15l13-7.5-13-7.5z" />
              </svg>
            </span>
            <span className="rounded-full bg-black/65 px-3 py-1 text-sm font-bold text-white">{opening ? "Opening video…" : "Tap here to play"}</span>
          </button>
        )}
      </div>
      {playError && <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{playError}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className="h-11 rounded-xl bg-[var(--accent)] px-5 text-base font-bold text-[var(--on-accent)]"
          onClick={togglePlay}
        >
          {playing ? "Pause" : opening ? "Opening…" : "Play"}
        </button>
        <button
          type="button"
          aria-pressed={!muted}
          className={`h-11 rounded-xl px-4 text-base font-bold ${muted ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`}
          onClick={toggleSound}
        >
          {muted ? "Sound on" : "Mute"}
        </button>
        <button type="button" aria-pressed={loop} className={btn} onClick={() => setLoop(!loop)}>
          Loop{loop ? " · On" : " · Off"}
        </button>
      </div>
      <div className="mt-3 rounded-xl bg-[var(--surface)] p-3 text-[var(--text)]">
        <h3 className="text-base font-bold">Download (MP4 / GIF / WebM)</h3>
        <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="videoformat">
          {([["mp4", "MP4"], ["gif", "GIF animation"], ...(webmOk ? [["webm", "WebM"]] as const : [])] as ["mp4" | "gif" | "webm", string][]).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-label={`format ${label}`}
              aria-pressed={format === v}
              className={`rounded-lg px-3 py-2 text-sm font-bold ${format === v ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
              onClick={() => setFormat(v)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
          GIF is handy as a small animation in chat; {webmOk ? "WebM conversion plays through the video duration and has no sound; " : "this browser cannot convert to WebM; "}
          MOV and animated WebP cannot really be made in the browser, so no fake options are offered; use MP4 or GIF.
        </p>
        <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="video-file-name">File name</label>
        <input
          id="video-file-name"
          value={fileName}
          maxLength={80}
          onChange={(e) => setFileName(e.target.value)}
          className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
        />
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void save("download")}
          className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
        >
          {busy === "download" ? (format === "webm" ? "Converting WebM; wait for the video to finish playing…" : "Making the file…") : `Download (${format.toUpperCase()})`}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void save("share")}
          className="mt-2 h-11 w-full rounded-xl bg-[var(--bg)] text-base font-bold disabled:opacity-50"
        >
          {busy === "share" ? "Making the file…" : "Share to chat"}
        </button>
        {done && <p role="status" className="mt-2 text-sm font-semibold">{done}</p>}
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#e23b3b]">{error}</p>}
      </div>
    </div>
  );
}

/** Bottom sheet for a tool (Layer, Export, toolbox); areas are tab panels. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label={title}>
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">
            ×
          </button>
        </div>
        <div className="pb-4">{children}</div>
      </div>
    </div>
  );
}
