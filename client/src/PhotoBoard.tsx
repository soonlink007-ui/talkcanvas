import { useEffect, useRef, useState, type PointerEvent as RPE } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { makePhotoExport, type PhotoExportFormat } from "./exporters";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { PhotoLinkPanel, type SketchLayerOption } from "./PhotoLink";
const FIELDS = actionFields<typeof Actions>();

type Doc = {
  kind: "photo"; width: number; height: number; originalName?: string;
  originalFormat?: string; storedFormat?: string; editLog?: string[];
  sunnyRequest?: string; sunnyRequestAt?: number; sunnyStatus?: string; sunnyError?: string;
};
type Tool = "none" | "crop" | "mosaic" | "blur";
type CropRect = { x: number; y: number; w: number; h: number };
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
const btn = "rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-3 py-2 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
const FILTERS: [string, string][] = [
  ["Original", ""], ["Black and white", "grayscale(1)"], ["Vintage", "sepia(0.65) contrast(0.92)"],
  ["Vivid", "saturate(1.7) contrast(1.05)"], ["Warm", "sepia(0.35) saturate(1.25)"],
  ["Cool", "hue-rotate(18deg) saturate(1.1)"], ["Soft", "contrast(0.88) brightness(1.06)"],
];
const FORMATS: [PhotoExportFormat, string][] = [
  ["jpg", "JPG"], ["jpeg", "JPEG"], ["png", "PNG"], ["webp", "WebP"], ["gif", "GIF"],
  ["bmp", "BMP"], ["svg", "SVG"], ["tiff", "TIFF"], ["avif", "AVIF"], ["heic", "HEIC"], ["pdf", "PDF"],
];

function clone(c: HTMLCanvasElement) {
  const n = document.createElement("canvas"); n.width = c.width; n.height = c.height;
  n.getContext("2d")?.drawImage(c, 0, 0); return n;
}
export function encodeImageCanvas(c: HTMLCanvasElement) {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  let alpha = false;
  if (ctx) {
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 16) if ((d[i] ?? 255) < 250) { alpha = true; break; }
  }
  const mimeType = alpha ? "image/png" as const : "image/jpeg" as const;
  return { imageBase64: c.toDataURL(mimeType, 0.92).split(",")[1] ?? "", mimeType, stored: alpha ? "PNG" : "JPEG" };
}
export async function decodeImageFile(file: File): Promise<HTMLCanvasElement> {
  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  let src: ImageBitmap | HTMLImageElement | null = null;
  // from-image: a phone-camera shot keeps the way up it was taken (EXIF).
  if (ext !== "svg") { try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { src = null; } }
  if (!src) {
    const url = URL.createObjectURL(file);
    try {
      src = await new Promise<HTMLImageElement>((res, rej) => {
        const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error("decode"));
        img.src = url;
      });
    } catch {
      URL.revokeObjectURL(url);
      if (["heic", "heif"].includes(ext) || /hei[cf]/i.test(file.type))
        throw new Error("This browser cannot decode HEIC/HEIF, so it could not be converted. Export or share it as JPG from your photo library and upload that, or upload a screenshot.");
      if (["tif", "tiff"].includes(ext))
        throw new Error("This browser cannot decode TIFF. Convert it to JPG or PNG first.");
      throw new Error(`This format (${ext.toUpperCase() || file.type || "unknown"}) cannot be read by the browser. JPG/JPEG/JFIF, PNG, WebP, GIF, BMP, SVG, AVIF and ICO are supported; HEIC/HEIF and TIFF require browser support and are converted automatically when possible.`);
    }
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const w0 = "naturalWidth" in src ? src.naturalWidth || 1024 : src.width;
  const h0 = "naturalHeight" in src ? src.naturalHeight || 1024 : src.height;
  const scale = Math.min(1, 2048 / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * scale)); c.height = Math.max(1, Math.round(h0 * scale));
  c.getContext("2d")?.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export function PhotoBoard({ onTrace, onEditInSketch, sketchLayers, photoLinkLayerId, onPhotoLinkLayerChange, onVideo, photoLink, photoLinkBusy, photoLinkMessage, onTogglePhotoLink, onPhotoLinkResult, onOpenTemp }: {
  onTrace: (id: number) => void; onEditInSketch: (id: number) => void;
  sketchLayers: SketchLayerOption[]; photoLinkLayerId: string | null;
  onPhotoLinkLayerChange: (layerId: string | null) => void;
  onVideo: (id: number) => void;
  photoLink: boolean; photoLinkBusy: boolean; photoLinkMessage: string;
  onTogglePhotoLink: () => void; onPhotoLinkResult: (link: PhotoLinkResult) => void; onOpenTemp: () => void;
}) {
  // Link results return to App: no popup, only the selected layer changes and its old content is filed separately;
  // whether linked or blocked by the 12-layer limit, the message shows in the switch row.
  const noteLink = (link: PhotoLinkResult) => onPhotoLinkResult(link);
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["photo"], queryFn: () => api.getPhotoState({}), refetchInterval: 3000 });
  const current = state.data?.current ?? null;
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [tool, setTool] = useState<Tool>("none");
  // Keep the crop box and original untouched: on release, Cancel / Confirm crop appears below;
  // only confirmation crops. It used to apply on release with no confirm button, leaving
  // no confirmation to find and no chance to check the box.
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [adj, setAdj] = useState({ b: 100, c: 100, s: 100 });
  const [filter, setFilter] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [request, setRequest] = useState("");
  const [format, setFormat] = useState<PhotoExportFormat>("jpg");
  const [fileName, setFileName] = useState("");
  // Undo snapshots live on the server (newest 12 steps); only the counts
  // come here, so Undo survives reload and reopen instead of going grey.
  const [hist, setHist] = useState<{ past: number; future: number }>({ past: 0, future: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const knownRef = useRef("");
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const dragRef = useRef<{ x: number; y: number; pts: { x: number; y: number }[] } | null>(null);
  const [draft, setDraft] = useState(0);
  // Take photo: in-page camera first; if this browser won't open it, the panel
  // offers the phone's own camera app (capture input) instead.
  const [camera, setCamera] = useState<"off" | "starting" | "on" | "failed">("off");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [cameraErr, setCameraErr] = useState("");
  const cameraRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  useEffect(() => () => { streamRef.current?.getTracks().forEach((t) => t.stop()); }, []);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Handles must not cover the photo: the v2.8 drag handle blocked much of it,
  // so the right side could not be seen or cropped. v3.0 removed it for small handles in the gaps
  // on both sides (18px in the 8px border + 12px page margin, with
  // 1px still left and zero overlap). Scrolling the interface mainly uses
  // two fingers on the photo; one finger never scrolls the interface and is
  // reserved for crop, mosaic and local blur (the photo is touch-none; a second finger
  // cancels a one-finger drag so it never crops by mistake, while a crop awaiting confirmation
  // stays). The tool hint above the photo also has Cancel/Exit.
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const twoFingerRef = useRef<{ lastY: number } | null>(null);
  // Small handle: drag with one finger to scroll one-to-one; tap to move down a section.
  const handleDragRef = useRef<{ id: number; startY: number; startScroll: number; moved: boolean } | null>(null);
  const onHandleDown = (e: RPE<HTMLButtonElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    handleDragRef.current = { id: e.pointerId, startY: e.clientY, startScroll: el.scrollTop, moved: false };
  };
  const onHandleMove = (e: RPE<HTMLButtonElement>) => {
    const d = handleDragRef.current;
    const el = scrollRef.current;
    if (!d || !el || d.id !== e.pointerId) return;
    if (Math.abs(e.clientY - d.startY) > 4) d.moved = true;
    el.scrollTop = d.startScroll - (e.clientY - d.startY);
  };
  const onHandleUp = (e: RPE<HTMLButtonElement>) => {
    if (handleDragRef.current?.id === e.pointerId && e.type === "pointercancel") handleDragRef.current = null;
  };
  const onHandleClick = () => {
    const d = handleDragRef.current;
    handleDragRef.current = null;
    const el = scrollRef.current;
    if (!el || d?.moved) return;
    el.scrollBy({ top: Math.round(el.clientHeight * 0.72), behavior: "smooth" });
  };
  // A just taken, uploaded or opened photo scrolls the interface to the top at once.
  const scrollTopForRef = useRef<number | null>(null);
  // The prompt below the photo is one text shared by user and Muse: typing autosaves (setPhotoPrompt),
  // and polling brings in Muse’s chat wording without replacing typing or just-saved text.
  const promptIdRef = useRef<number | null>(null);
  const promptAtRef = useRef(0);
  const promptDirtyRef = useRef(false);
  const promptPendingRef = useRef<{ id: number; value: string } | null>(null);
  const promptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushPrompt = async () => {
    if (promptTimerRef.current) { clearTimeout(promptTimerRef.current); promptTimerRef.current = null; }
    const pending = promptPendingRef.current;
    if (!pending) return;
    promptPendingRef.current = null;
    try {
      const r = await api.setPhotoPrompt({ id: pending.id, prompt: pending.value });
      if (promptIdRef.current === pending.id) {
        promptAtRef.current = Math.max(promptAtRef.current, r.prompt_at);
        if (!promptPendingRef.current) promptDirtyRef.current = false;
      }
    } catch {
      promptPendingRef.current ??= pending;
      setErr("The prompt was not saved. The words are still in the box; editing again will retry.");
    }
  };
  const onPromptChange = (value: string) => {
    if (!current) return;
    setRequest(value);
    promptDirtyRef.current = true;
    promptPendingRef.current = { id: current.id, value };
    if (promptTimerRef.current) clearTimeout(promptTimerRef.current);
    promptTimerRef.current = setTimeout(() => { void flushPrompt(); }, 500);
  };
  useEffect(() => () => { void flushPrompt(); }, []);
  useEffect(() => {
    if (!current) { promptIdRef.current = null; return; }
    let server = ""; let at = 0;
    try {
      const d = JSON.parse(current.document) as Doc;
      server = d.sunnyRequest ?? ""; at = d.sunnyRequestAt ?? 0;
    } catch { /* treat unreadable data as an empty box */ }
    if (promptIdRef.current !== current.id) {
      void flushPrompt();
      promptIdRef.current = current.id; promptAtRef.current = at; promptDirtyRef.current = false;
      setRequest(server);
      return;
    }
    // Bring in Muse’s new wording; stale polls and current typing stay untouched.
    if (promptDirtyRef.current || at < promptAtRef.current) return;
    promptAtRef.current = at;
    setRequest((prev) => (prev === server ? prev : server));
  }, [current]);
  useEffect(() => {
    if (!base || !current || scrollTopForRef.current !== current.id) return;
    scrollTopForRef.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [base, current]);

  useEffect(() => {
    if (!current?.imageUrl) return;
    const key = `${current.id}:${current.updated_at}`;
    if (knownRef.current === key) return;
    knownRef.current = key;
    const img = new Image();
    const counts = state.data?.history ?? { past: 0, future: 0 };
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d")?.drawImage(img, 0, 0);
      setBase(c); setHist(counts); setAdj({ b: 100, c: 100, s: 100 }); setFilter(""); setCropRect(null);
      try {
        const d = JSON.parse(current.document) as Doc;
        setDoc({ ...d, width: c.width, height: c.height });
      } catch { setDoc({ kind: "photo", width: c.width, height: c.height }); }
      setFileName(current.title.replace(/[\\/:*?"<>|]/g, "") || "My photo");
    };
    img.onerror = () => setErr("This photo could not be read. Choose another or upload it again.");
    // The current picture keeps one blob key across edits and undos, so a
    // cached copy would show the wrong step: always read it fresh.
    void fetch(current.imageUrl, { cache: "no-store" })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("photo"))))
      .then((b) => { img.src = URL.createObjectURL(b); })
      .catch(() => { if (current.imageUrl) img.src = current.imageUrl; });
  }, [current]);

  const filterCss = `brightness(${adj.b}%) contrast(${adj.c}%) saturate(${adj.s}%) ${filter}`.trim();
  useEffect(() => {
    const c = canvasRef.current; if (!c || !base) return;
    c.width = base.width; c.height = base.height;
    const ctx = c.getContext("2d"); if (!ctx) return;
    ctx.filter = filterCss; ctx.drawImage(base, 0, 0); ctx.filter = "none";
    const d = dragRef.current;
    const paintCrop = (r: CropRect) => {
      // Darken outside the box and leave inside unchanged, so the kept area is clear.
      ctx.fillStyle = "rgba(10,16,28,0.55)";
      ctx.fillRect(0, 0, base.width, r.y);
      ctx.fillRect(0, r.y + r.h, base.width, base.height - r.y - r.h);
      ctx.fillRect(0, r.y, r.x, r.h);
      ctx.fillRect(r.x + r.w, r.y, base.width - r.x - r.w, r.h);
      const lw = Math.max(3, base.width / 260);
      ctx.setLineDash([]);
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 2.2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = "#e4572e"; ctx.lineWidth = lw;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    };
    if (d && d.pts.length) {
      const last = d.pts[d.pts.length - 1] ?? d;
      if (tool === "crop") {
        paintCrop({ x: Math.min(d.x, last.x), y: Math.min(d.y, last.y), w: Math.abs(last.x - d.x), h: Math.abs(last.y - d.y) });
      } else if (tool !== "none") {
        ctx.strokeStyle = "#e4572e"; ctx.lineWidth = Math.max(3, base.width / 300); ctx.setLineDash([14, 10]);
        ctx.strokeRect(Math.min(d.x, last.x), Math.min(d.y, last.y), Math.abs(last.x - d.x), Math.abs(last.y - d.y));
      }
    } else if (tool === "crop" && cropRect) {
      paintCrop(cropRect);
    }
  }, [base, filterCss, draft, tool, cropRect]);

  const save = (canvas: HTMLCanvasElement, nextDoc: Doc, commitEdit = false) => {
    if (!current) return;
    const id = current.id; const enc = encodeImageCanvas(canvas);
    const full = { ...nextDoc, width: canvas.width, height: canvas.height, storedFormat: enc.stored };
    setDoc(full);
    chainRef.current = chainRef.current.then(async () => {
      try {
        const r = await api.autosavePhoto({ id, document: JSON.stringify(full), imageBase64: enc.imageBase64, mimeType: enc.mimeType, commit: commitEdit });
        knownRef.current = `${id}:${r.saved_at}`; setHist(r.history); noteLink(r.link); setMsg("Autosaved; Muse can see the latest version");
      } catch { setErr("Autosave failed. The photo is still on screen; another edit or reopening will retry."); }
    });
  };
  const commit = (canvas: HTMLCanvasElement, label: string) => {
    if (!base || !doc) return;
    // Optimistic count; the save response carries the server's real one.
    setHist((h) => ({ past: Math.min(12, h.past + 1), future: 0 }));
    setBase(canvas); setAdj({ b: 100, c: 100, s: 100 }); setFilter(""); setCropRect(null);
    save(canvas, { ...doc, editLog: [...(doc.editLog ?? []).slice(-39), label], sunnyStatus: doc.sunnyStatus === "pending" ? "pending" : "idle" }, true);
  };
  const undoRedo = (dir: "undo" | "redo") => {
    if (!current || (dir === "undo" ? !hist.past : !hist.future)) return;
    const id = current.id;
    // Through the save chain: an edit still uploading lands first, so the
    // step walks the real history, never a stale one.
    chainRef.current = chainRef.current.then(async () => {
      try {
        const r = await api.photoHistoryStep({ id, dir });
        setHist(r.history); noteLink(r.link);
        if (!r.ok) return;
        knownRef.current = "";
        await qc.invalidateQueries({ queryKey: ["photo"] });
        setMsg(dir === "undo" ? "Undid one step; Redo brings it back" : "Redid one step");
      } catch { setErr("That step did not work. The photo is unchanged; try again."); }
    });
  };
  const shotTitle = () => {
    const d = new Date();
    return `Take photo ${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const upload = async (file: File, fromCamera = false) => {
    setBusy(fromCamera ? "Putting the photo just taken into Photos…" : "Reading the photo and converting its format…"); setErr(""); setMsg("");
    try {
      const c = await decodeImageFile(file); const enc = encodeImageCanvas(c);
      const ext = ((file.name.split(".").pop() ?? "").toUpperCase() || file.type.split("/")[1]?.toUpperCase() || "image");
      const d: Doc = { kind: "photo", width: c.width, height: c.height, originalName: file.name, originalFormat: ext, storedFormat: enc.stored, editLog: fromCamera ? ["Take photo"] : [], sunnyStatus: "idle" };
      const saved = await api.uploadPhoto({ title: fromCamera ? shotTitle() : (file.name.replace(/\.[^.]+$/, "") || "My photo").slice(0, 80), document: JSON.stringify(d), imageBase64: enc.imageBase64, mimeType: enc.mimeType });
      noteLink(saved.link); knownRef.current = ""; scrollTopForRef.current = saved.photo.id; scrollRef.current?.scrollTo({ top: 0 });
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg(fromCamera ? "Photo taken and put in Photos, first in the Temporary folder (deleted after 7 days; favourite it or move it to a project folder to keep it). If you do not like it, use Delete below the photo; it goes to the Temporary folder trash and can be restored. You can also edit with the tools below or tell Muse what to change."
        : ext === "GIF" ? "GIF converted to a still image (first frame). Tell Muse what to change."
        : `${ext} uploaded${enc.stored !== ext ? `, converted to ${enc.stored}` : ""}. Tell Muse what to change.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "The photo was not uploaded. Please try again."); }
    finally { setBusy(""); }
  };
  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    if (cameraRef.current) cameraRef.current.srcObject = null;
    setCamera("off"); setCameraErr("");
  };
  const startCamera = async (nextFacing: "environment" | "user" = facing) => {
    setErr(""); setMsg(""); setCameraErr(""); setFacing(nextFacing); setCamera("starting");
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      const v = cameraRef.current;
      if (!v) { stream.getTracks().forEach((t) => t.stop()); throw new Error("no preview"); }
      streamRef.current = stream; v.srcObject = stream; await v.play();
      setCamera("on");
    } catch (e) {
      streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
      setCamera("failed");
      setCameraErr(e instanceof DOMException && e.name === "NotAllowedError"
        ? "Camera permission was not given. Allow it and tap Take photo again, or use the phone camera below."
        : "The camera here did not open (this browser does not support it, or this device has no camera). Use the phone camera below or upload a photo.");
    }
  };
  const takePhoto = async () => {
    const v = cameraRef.current;
    if (!v || !v.videoWidth) { setCameraErr("The picture is not ready yet. Wait a moment and take it again."); return; }
    setBusy("Putting the photo just taken into Photos…"); setErr(""); setMsg("");
    try {
      const scale = Math.min(1, 2048 / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(v.videoWidth * scale)); c.height = Math.max(1, Math.round(v.videoHeight * scale));
      c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
      const enc = encodeImageCanvas(c);
      const d: Doc = { kind: "photo", width: c.width, height: c.height, originalFormat: "phoneCamera", storedFormat: enc.stored, editLog: ["Take photo"], sunnyStatus: "idle" };
      const saved = await api.uploadPhoto({ title: shotTitle(), document: JSON.stringify(d), imageBase64: enc.imageBase64, mimeType: enc.mimeType });
      noteLink(saved.link); knownRef.current = ""; scrollTopForRef.current = saved.photo.id; stopCamera(); scrollRef.current?.scrollTo({ top: 0 });
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg("Photo taken and put in Photos, first in the Temporary folder (deleted after 7 days; favourite it or move it to a project folder to keep it). If you do not like it, use Delete below the photo; it goes to the Temporary folder trash and can be restored. You can also edit with the tools below or tell Muse what to change.");
    } catch { setErr("This photo was not saved. The camera is still on; take it again."); }
    finally { setBusy(""); }
  };
  const transform = (label: string, fn: (c: HTMLCanvasElement) => HTMLCanvasElement) => { if (base) commit(fn(base), label); };
  const rotate = (deg: 90 | -90) => transform(`Rotate ${deg}°`, (b) => {
    const c = document.createElement("canvas"); c.width = b.height; c.height = b.width;
    const x = c.getContext("2d"); if (x) { x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(b, -b.width / 2, -b.height / 2); }
    return c;
  });
  const flip = (horiz: boolean) => transform(horiz ? "Flip horizontally" : "Flip vertically", (b) => {
    const c = clone(b); const x = c.getContext("2d");
    if (x) { x.clearRect(0, 0, c.width, c.height); x.translate(horiz ? c.width : 0, horiz ? 0 : c.height); x.scale(horiz ? -1 : 1, horiz ? 1 : -1); x.drawImage(b, 0, 0); }
    return c;
  });
  const applyAdjust = () => transform(filter ? "Colour and filter" : "Brightness/contrast/saturation", (b) => {
    const c = document.createElement("canvas"); c.width = b.width; c.height = b.height;
    const x = c.getContext("2d"); if (x) { x.filter = filterCss; x.drawImage(b, 0, 0); } return c;
  });
  const point = (e: RPE<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const w = base?.width ?? 1, h = base?.height ?? 1;
    return {
      x: Math.max(0, Math.min(w, (e.clientX - r.left) / r.width * w)),
      y: Math.max(0, Math.min(h, (e.clientY - r.top) / r.height * h)),
    };
  };
  const twoFingerY = () => {
    const pts = [...pointersRef.current.values()].slice(0, 2);
    return pts.length ? pts.reduce((a, q) => a + q.y, 0) / pts.length : 0;
  };
  const onDown = (e: RPE<HTMLCanvasElement>) => {
    if (!base) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size >= 2) {
      // Two fingers on the photo scroll the whole interface. Any one-finger box is cancelled
      // (a crop awaiting confirmation stays), and remaining fingers do not continue a tool.
      dragRef.current = null;
      twoFingerRef.current = { lastY: twoFingerY() };
      setDraft((v) => v + 1);
      return;
    }
    // One finger is only for tools, never scrolling; with no tool selected it does nothing.
    if (tool === "none") return;
    const p = point(e);
    dragRef.current = { ...p, pts: [p] }; setDraft((v) => v + 1);
  };
  const onMove = (e: RPE<HTMLCanvasElement>) => {
    if (pointersRef.current.has(e.pointerId))
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const two = twoFingerRef.current;
    if (two && pointersRef.current.size >= 2) {
      const el = scrollRef.current;
      const y = twoFingerY();
      if (el) el.scrollTop -= y - two.lastY;
      two.lastY = y;
      return;
    }
    if (dragRef.current && pointersRef.current.size === 1) {
      dragRef.current.pts.push(point(e)); setDraft((v) => v + 1);
    }
  };
  const onUp = (e?: RPE<HTMLCanvasElement>) => {
    if (e) pointersRef.current.delete(e.pointerId);
    if (twoFingerRef.current) {
      // Releasing a two-finger scroll commits no tool; fewer than two fingers ends it,
      // and the remaining finger does not become a selection.
      if (pointersRef.current.size < 2) twoFingerRef.current = null;
      else twoFingerRef.current.lastY = twoFingerY();
      dragRef.current = null; setDraft((v) => v + 1);
      return;
    }
    const d = dragRef.current; dragRef.current = null; setDraft((v) => v + 1);
    if (!d || !base) return;
    if (e?.type === "pointercancel" && tool === "crop") return;
    const last = d.pts[d.pts.length - 1] ?? d;
    const x0 = Math.max(0, Math.min(d.x, last.x)), y0 = Math.max(0, Math.min(d.y, last.y));
    const w = Math.min(base.width - x0, Math.abs(last.x - d.x)), h = Math.min(base.height - y0, Math.abs(last.y - d.y));
    if (w < 12 || h < 12) { if (tool !== "crop") setMsg("Hold and drag out a box, then release"); return; }
    if (tool === "crop") {
      // Release does not crop: the box stays, Cancel / Confirm crop appears below, and only confirmation crops.
      setCropRect({ x: x0, y: y0, w, h }); setErr(""); return;
    }
    const c = clone(base); const x = c.getContext("2d"); if (!x) return;
    if (tool === "mosaic") {
      const small = document.createElement("canvas"); small.width = Math.max(2, Math.round(w / 24)); small.height = Math.max(2, Math.round(h / 24));
      small.getContext("2d")?.drawImage(base, x0, y0, w, h, 0, 0, small.width, small.height);
      x.imageSmoothingEnabled = false; x.drawImage(small, x0, y0, w, h); commit(c, "Local mosaic");
    } else if (tool === "blur") {
      x.save(); x.beginPath(); x.rect(x0, y0, w, h); x.clip(); x.filter = `blur(${Math.max(8, base.width / 90)}px)`; x.drawImage(base, 0, 0); x.restore();
      commit(c, "Local blur");
    }
  };
  const confirmCrop = () => {
    if (!base || !cropRect) return;
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(cropRect.w)); c.height = Math.max(1, Math.round(cropRect.h));
    c.getContext("2d")?.drawImage(base, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, c.width, c.height);
    setTool("none");
    commit(c, "Crop");
    setMsg("Cropped and autosaved; Undo below brings it back if wrong");
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const cancelCrop = () => { setCropRect(null); setTool("none"); setMsg("Crop cancelled; the photo is unchanged"); };
  const chooseTool = (t: Tool) => {
    setCropRect(null);
    if (tool === t) { setTool("none"); return; }
    setTool(t);
    // Tool buttons are far below the photo: return straight to it after tapping (hint and exit are above),
    // without scrolling back up.
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const download = async (how: "download" | "share") => {
    if (!base) return; setBusy("Making the file…"); setErr("");
    try {
      const made = await makePhotoExport(base, format);
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "My photo"}.${made.ext}`;
      if (how === "share") {
        const f = new File([made.blob], name, { type: made.blob.type });
        if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: name }); setMsg(made.fallback ?? `${name} shared`); return; }
      }
      const url = URL.createObjectURL(made.blob); const a = document.createElement("a");
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(made.fallback ? `${made.fallback}, downloaded ${name}` : `Downloaded ${name}`);
    } catch (e) { setErr(e instanceof Error ? e.message : "filecould not be created. Please try again."); }
    finally { setBusy(""); }
  };
  const askMuse = async () => {
    if (!current || !request.trim()) { setErr("Write what to change in the prompt box first, or speak in chat."); return; }
    setBusy("Sending to Muse…"); setErr("");
    try {
      await flushPrompt();
      await chainRef.current;
      const r = await api.requestPhotoEdit({ id: current.id, prompt: request.trim() });
      if (doc) setDoc({ ...doc, sunnyRequest: request.trim(), sunnyStatus: r.status });
      knownRef.current = ""; await qc.invalidateQueries({ queryKey: ["photo"] });
      setMsg(r.ok ? "Muse is editing this photo; the result will appear at the top" : "The image-edit task was not sent. Please try again.");
    } catch { setErr("The image-edit task was not sent. Please try again."); } finally { setBusy(""); }
  };

  // Handy deletion: delete an unsatisfactory photo, but the Temporary folder is trash — the whole photo
  // goes in marked deleted and can be reopened there if later shots are worse;
  // it is truly deleted only after 7 days by default. Wait for autosave before deleting.
  const deleteCurrent = async () => {
    if (!current) return;
    setErr("");
    if (promptPendingRef.current?.id === current.id) { promptPendingRef.current = null; promptDirtyRef.current = false; }
    try {
      await chainRef.current;
      const r = await api.deleteDrawing({ id: current.id });
      knownRef.current = ""; setBase(null); setDoc(null);
      setHist({ past: 0, future: 0 }); setTool("none"); setCropRect(null);
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg(`This photo was deleted to the Temporary folder (trash). If later shots are worse, reopen it in the Temporary folder in Assets; ${trashDaysText(r.retention_days)}.`);
    } catch { setErr("This photo was not deleted. Please try again."); }
  };

  // Order: photo first when there is one (top of content; nothing or blank space otherwise),
  // then capture details and Delete, the photo/Sketch link switch, prompt, functions, and explanation at the bottom.
  return (
    <div ref={scrollRef} className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        {current && base && doc && (
          <>
            {/* Two fingers on the photo scroll the interface; one finger is for tools. Small handles sit in
                the gaps at both sides, nothing floats over the photo, and the hint and 
                Cancel/Exit button are in a separate row above it. */}
            {tool !== "none" && !cropRect && (
              <div className="mb-2 flex items-center gap-2 rounded-2xl bg-[#1b2537] px-3.5 py-2 text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">
                <p role="status" className="min-w-0 flex-1 text-sm font-bold leading-6">
                  {tool === "crop" ? "Crop: drag a box around what to keep, then tap Confirm crop below"
                    : tool === "mosaic" ? "Mosaic: drag a box on the photo; it applies on release"
                    : "Local blur: drag a box on the photo; it applies on release"}. Two fingers on the photo scroll the interface
                </p>
                <button type="button" aria-label={tool === "crop" ? "Cancel crop tool" : "Exit editing tool"}
                  onClick={() => { setCropRect(null); setTool("none"); }}
                  className="h-10 shrink-0 rounded-xl bg-white/15 px-3.5 text-sm font-bold dark:bg-[#1b2537]/10">
                  {tool === "crop" ? "Cancel" : "Exit"}
                </button>
              </div>
            )}
            <div className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2">
            <canvas ref={canvasRef} aria-label="Current photo" role="application"
              className="h-auto w-full touch-none rounded-lg bg-white"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp} onPointerCancel={onUp} />
            {/* Small handles are centred in the gaps on both sides: the strip is the
                8px border + 12px margin, with an 18px handle centred (1px each side),
                also vertically centred; arrows and grip lines make dragging obvious.
                They cover no photo content, so crop can reach both edges. */}
            {([["Left", "-left-[11px]"], ["Right", "-right-[11px]"]] as const).map(([side, pos]) => (
            <button key={side} type="button" aria-label={`${side} small drag handle: hold to scroll the interface; tap to move down a section`}
              className={`absolute ${pos} top-1/2 z-10 flex h-[84px] w-[18px] -translate-y-1/2 touch-none select-none flex-col items-center justify-center gap-1.5 rounded-full bg-[#1b2537] text-white shadow dark:bg-[#eef2f8] dark:text-[#1b2537]`}
              style={{ cursor: "grab" }}
              onPointerDown={onHandleDown} onPointerMove={onHandleMove}
              onPointerUp={onHandleUp} onPointerCancel={onHandleUp} onClick={onHandleClick}>
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 15 7-7 7 7" /></svg>
              <span className="flex flex-col gap-[3px]" aria-hidden="true">
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
              </span>
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 9 7 7 7-7" /></svg>
            </button>
            ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-bold">{current.favorite ? "★ " : ""}{current.title}
                <span className="ml-2 font-semibold text-[var(--dim)]">{base.width}×{base.height}{doc.originalFormat ? ` · original ${doc.originalFormat}` : ""}{current.origin === "sunny" ? " · Muse edit" : ""}</span></p>
              <DeleteButton key={current.id} label={`Delete this photo${current.favorite ? " (favourited)" : ""}`}
                onDelete={deleteCurrent} />
            </div>
            {current.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{current.note}</p>}
            <PhotoLinkPanel on={photoLink} busy={photoLinkBusy} message={photoLinkMessage} layers={sketchLayers} layerId={photoLinkLayerId} onToggle={onTogglePhotoLink} onLayerChange={onPhotoLinkLayerChange} onOpenTemp={onOpenTemp} />
            <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
              <h3 className="text-sm font-bold">Tell Muse what to change</h3>
            {doc.sunnyStatus === "pending" && <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-bold">Muse is editing this photo; the result will appear at the top.</p>}
            {doc.sunnyStatus === "failed" && doc.sunnyError && <p role="alert" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{doc.sunnyError}</p>}
              <textarea aria-label="Prompt for this photo" value={request} rows={2} {...FIELDS.setPhotoPrompt.prompt}
                placeholder="For example: change the background to the seaside and keep the person unchanged; or speak in chat"
                onChange={(e) => onPromptChange(e.target.value)} onBlur={() => void flushPrompt()}
                className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
              <button type="button" disabled={!!busy || doc.sunnyStatus === "pending"} onClick={() => void askMuse()}
                className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {doc.sunnyStatus === "pending" ? "Muse is editing…" : "Ask Muse to edit from this"}
              </button>
            </div>
          </>
        )}
        {!(current && base && doc) && (
          <div className="mb-3 [&>div]:mt-0">
            <PhotoLinkPanel on={photoLink} busy={photoLinkBusy} message={photoLinkMessage} layers={sketchLayers} layerId={photoLinkLayerId} onToggle={onTogglePhotoLink} onLayerChange={onPhotoLinkLayerChange} onOpenTemp={onOpenTemp} />
          </div>
        )}
        <div className={`flex flex-wrap items-center justify-end gap-2 ${current && base && doc ? "mt-3" : ""}`}>
          <button type="button" disabled={camera === "starting" || camera === "on" || !!busy}
            onClick={() => void startCamera()}
            className="h-11 rounded-xl bg-[var(--accent)] px-4 text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {camera === "starting" ? "Opening camera…" : camera === "on" ? "Camera open" : "Take photo"}
          </button>
          <label className="flex h-11 cursor-pointer items-center rounded-xl bg-[#1b2537] px-4 text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">
            Upload photo
            <input type="file" aria-label="Upload photo" className="sr-only"
              accept="image/*,.heic,.heif,.bmp,.svg,.gif,.webp,.avif,.tif,.tiff"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { stopCamera(); void upload(f); } }} />
          </label>
        </div>
        {camera !== "off" && (
          <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
            {(camera === "starting" || camera === "on") && (
              <>
                <video ref={cameraRef} playsInline muted autoPlay aria-label="phoneCamera preview"
                  className="max-h-[62vh] w-full rounded-xl bg-black object-contain" />
                {camera === "starting" && <p role="status" className="mt-2 text-sm font-semibold">Opening camera… If the phone asks permission, tap Allow.</p>}
                {cameraErr && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{cameraErr}</p>}
                <button type="button" disabled={camera !== "on" || !!busy} onClick={() => void takePhoto()}
                  className="mt-3 h-14 w-full rounded-2xl bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)] disabled:opacity-50">
                  Take photo
                </button>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <button type="button" className={`${btn} h-11`} disabled={camera !== "on" || !!busy}
                    onClick={() => void startCamera(facing === "environment" ? "user" : "environment")}>
                    {facing === "environment" ? "Use front camera" : "Use rear camera"}
                  </button>
                  <button type="button" className={`${btn} h-11`} onClick={stopCamera}>Cancel</button>
                </div>
              </>
            )}
            {camera === "failed" && (
              <>
                <p role="alert" className="text-sm font-semibold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{cameraErr}</p>
                <label className="mt-3 flex h-12 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-base font-bold text-[var(--on-accent)]">
                  Take photo with phone camera
                  <input type="file" aria-label="Take photo with phone camera" className="sr-only" accept="image/*" capture="environment"
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { stopCamera(); void upload(f, true); } }} />
                </label>
                <button type="button" className={`${btn} mt-2 h-11 w-full`} onClick={stopCamera}>Close</button>
              </>
            )}
          </div>
        )}
        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        {current && base && doc && (
          <>
            <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">Edit it yourself</h3>
            <button type="button" disabled={photoLinkBusy} onClick={() => onEditInSketch(current.id)}
              className="mt-1.5 h-12 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white disabled:opacity-50 dark:bg-[#eef2f8] dark:text-[#1b2537]">
              Edit current photo in Sketch
            </button>
            <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
              Lines, shapes, text and eraser live in Sketch rather than being duplicated in Photos. The photo enters the layer chosen by the link switch (Background at the very bottom by default); Sketch strokes stay in Sketch layers, do not change the Photos original, and are not visible back in Photos. Photos keeps only crop, rotate, flip, mosaic, local blur and colour adjustment for the photo itself.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([["crop", "Crop"], ["mosaic", "Mosaic"], ["blur", "Local blur"]] as [Tool, string][]).map(([t, l]) => (
                <button key={t} type="button" aria-pressed={tool === t} className={chip(tool === t)} onClick={() => chooseTool(t)}>{l}</button>
              ))}
              <button type="button" className={btn} onClick={() => rotate(-90)}>Rotate left</button>
              <button type="button" className={btn} onClick={() => rotate(90)}>Rotate right</button>
              <button type="button" className={btn} onClick={() => flip(true)}>Flip horizontally</button>
              <button type="button" className={btn} onClick={() => flip(false)}>Flip vertically</button>
              <button type="button" className={btn} disabled={!hist.past} onClick={() => undoRedo("undo")}>Undo</button>
              <button type="button" className={btn} disabled={!hist.future} onClick={() => undoRedo("redo")}>Redo</button>
            </div>
            {tool !== "none" && <p className="mt-1 text-xs text-[var(--dim)]">{tool === "crop" ? "The interface returns to the photo: drag a box around what to keep; Cancel and Confirm crop appear below on release, and only confirmation crops. Drag a new box if it is not right." : "Drag a box on the photo; it applies on release."}</p>}
            <div className="mt-3 space-y-2 rounded-2xl bg-[var(--surface)] p-3">
              {([["b", "Brightness"], ["c", "Contrast"], ["s", "Saturation"]] as ["b" | "c" | "s", string][]).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 text-sm font-bold">
                  <span className="w-16">{l}</span>
                  <input type="range" aria-label={l} min={30} max={200} value={adj[k]} className="min-w-0 flex-1"
                    onChange={(e) => setAdj({ ...adj, [k]: Number(e.target.value) })} />
                  <span className="w-10 text-right text-[var(--dim)]">{adj[k]}%</span>
                </label>
              ))}
              <div className="flex flex-wrap gap-1.5" aria-label="Filters">
                {FILTERS.map(([l, v]) => <button key={l} type="button" aria-pressed={filter === v} className={chip(filter === v)} onClick={() => setFilter(v)}>{l}</button>)}
              </div>
              <button type="button" className="h-11 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" onClick={applyAdjust}>Apply colour / filter</button>
            </div>
            <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
              <h3 className="text-base font-bold">Download</h3>
              <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="photoExportformat">
                {FORMATS.map(([v, l]) => <button key={v} type="button" aria-label={`Export ${l}`} aria-pressed={format === v} className={chip(format === v)} onClick={() => setFormat(v)}>{l}</button>)}
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">Browsers cannot really encode HEIC, so JPG is used explicitly; unsupported AVIF/WebP becomes PNG with a message. SVG embeds the photo in an SVG.</p>
              <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="photo-name">File name</label>
              <input id="photo-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
              <button type="button" disabled={!!busy} onClick={() => void download("download")}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">Download ({format.toUpperCase()})</button>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                <button type="button" className={`${btn} h-11`} onClick={() => void download("share")}>Share</button>
                <button type="button" className={`${btn} h-11`} onClick={() => onVideo(current.id)}>Send to Video</button>
                <button type="button" className={`${btn} h-11`} onClick={() => onTrace(current.id)}>Sketch tracing</button>
              </div>
            </div>
            {(state.data?.photos.length ?? 0) > 1 && (
              <>
                <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">Photos and versions</h3>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5 pb-4 sm:grid-cols-6">
                  {state.data?.photos.map((p) => (
                    <button key={p.id} type="button" aria-label={`Open ${p.title}`} aria-pressed={p.id === current.id}
                      className={`overflow-hidden rounded-lg border-2 bg-white ${p.id === current.id ? "border-[#e4572e]" : "border-[var(--border)]"}`}
                      onClick={() => { scrollTopForRef.current = p.id; void api.openPhoto({ id: p.id }).then((r) => { noteLink(r.link); knownRef.current = ""; return qc.invalidateQueries({ queryKey: ["photo"] }); }); }}>
                      {p.imageUrl && <img src={p.imageUrl} alt="" className="aspect-square w-full object-cover" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {/* Explanation only, below all functions; scroll down to see it. */}
        <p className="mt-5 pb-4 text-sm leading-6 text-[var(--dim)]">When there is a photo, it is at the very top of Photos and appears immediately after taking or uploading it; without one, nothing or blank space is shown above the functions. Below the photo are its capture details and Delete button, then the prompt for this photo. Write what you want changed there (for example “remove passers-by from the background” or “make it brighter”); it autosaves for Muse to see. You can also ask Muse in chat to put a sentence in the box or revise yours, then see and keep editing it. Ask Muse to edit from this reads the current photo and writes the result back here without changing the original; you can also speak in chat or use the tools above. The photo and Sketch link switch is only in Photos, never Sketch, is either Photos or the AI Image one-way link, and both are off by default. When off, taking, uploading, opening or editing photos never changes Sketch, and a photo already there stays as it was. The switch also chooses the Sketch layer: Background at the very bottom by default, or another existing layer. Linking replaces only the selected layer, leaves every other layer including Background untouched, and tracing makes the selected layer translucent; changing the layer while linked links the current photo again. When on, the current, newly taken, uploaded and opened photos and Muse’s new versions go to the selected layer with no confirmation popup. Editing the same photo already there updates that layer while strokes stay put. Photos does not duplicate Sketch annotation or text tools: use Edit current photo in Sketch for lines, shapes, text and eraser. Sketch strokes stay in Sketch layers, do not change the Photos original, and are not visible back in Photos; here are only crop, rotate, flip, mosaic, local blur and colour. When a new photo replaces selected-layer content, only that layer’s old content goes separately to the Temporary folder in Assets, titled with the layer name and “before linking”, for seven days by default, never the whole sketch. Other layers including Background remain in the original work; within the period, Choose it back from the Temporary folder below the switch finds that layer, Undo in the original also returns to before linking, and moving it to another folder or favouriting it keeps it longer. For crop, the interface returns to the photo, you drag a box around what to keep, the outside darkens, and Cancel and Confirm crop appear below. Only Confirm crop really crops; the original is untouched before then, a new box can be dragged, and a wrong crop can be undone. The old drag handle over the right of the photo blocked much of it and interfered with crop, so it is gone: scroll with two fingers on the photo to reveal capture details, prompt and functions, or drag back down. One finger never scrolls and is reserved for crop, mosaic and local blur whether or not a tool is selected; a second finger cancels a one-finger drag without mistaken cropping, while a crop awaiting confirmation stays. Small drag handles are centred in the narrow gaps on both sides, with arrows and grip lines; hold either with one finger to scroll or tap to move down a section. They occupy only border and margin, block none of the photo, and crop can reach both edges. Nothing floats over the photo; the tool hint is in a separate row above it with Cancel or Exit. Delete is not immediate destruction: the Temporary folder is trash. Delete this photo puts the whole photo in Assets’ Temporary folder marked deleted — if a later shot is worse than the first, reopen the deleted one there, or move or favourite it. After seven days without moving or restoring it, it is automatically deleted (or after the actual period changed in Settings). Deleted content from every area enters this trash first. Take photo opens the phone camera directly, or upload from the library. JPG/JPEG, PNG, WebP, GIF, BMP, SVG and AVIF are supported; decodable HEIC/HEIF converts automatically, and unreadable files are explained clearly.</p>
        {current && base && doc && tool === "crop" && cropRect && (
          <div className="fixed inset-x-0 bottom-0 z-40 px-3 pb-safe">
            <div className="mx-auto mb-3 max-w-3xl rounded-2xl bg-[#1b2537] p-3 text-white shadow-[0_10px_36px_rgba(10,16,28,0.45)]">
              <p role="status" className="text-sm font-bold leading-6">
                Box ready ({Math.round(cropRect.w)}×{Math.round(cropRect.h)}); the darkened area outside will be removed. Only Confirm crop really crops; drag a new box if it is not right.
              </p>
              <div className="mt-2 grid grid-cols-[1fr_2fr] gap-2">
                <button type="button" aria-label="Cancel crop" onClick={cancelCrop}
                  className="h-12 rounded-xl bg-white/15 text-base font-bold text-white">Cancel</button>
                <button type="button" aria-label="Confirm crop" onClick={confirmCrop}
                  className="h-12 rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">Confirm crop</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
