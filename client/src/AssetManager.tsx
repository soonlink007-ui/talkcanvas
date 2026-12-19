// Assets: the old My drawings and storage management in one place, built for a game
// project's pile of characters, items and monsters. Interaction follows the
// open-source @cubone/react-file-manager (MIT) — nested folders with
// breadcrumbs, multi-select, drag to a folder, grid/list, search — written
// here instead of installed, because this board's works carry tags, folder
// retention, favourites and their own export formats, and the phone layout
// is one screen. Retention is a folder property: the system Temporary folder
// defaults to 7 days, folders the user makes default to permanent.
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { trashDaysText } from "./DeleteButton";
import { emptyPixel, emptySketch, normalizePixelDoc, normalizeSketchDoc } from "./drawing";
import { makeExport, zipBlob } from "./exporters";
import {
glbBlob,
normalizeThreeDoc,
objBlob,
sceneSize,
stlBlob,
threemfBlob,
type ThreeDoc,
} from "./threeScene";

const FIELDS = actionFields<typeof Actions>();

export type AssetDrawing = ApiResponse<typeof api, "listDrawings">["drawings"][number];
type Folder = ApiResponse<typeof api, "listFolders">["folders"][number];
type Storage = ApiResponse<typeof api, "getStorage">;
type EmptyTempPreview = ApiResponse<typeof api, "previewEmptyTempFolder">;
type TransferPlanItem = ApiResponse<typeof api, "previewTransferDrawings">["items"][number];
type FolderPlan = ApiResponse<typeof api, "previewFolderTransfer">;
// Same-name clashes waiting for the user, asked about one dialog at a
// time: Replace this one or do not replace, with a tick for "Handle later duplicate names the same way".
// Nothing has moved yet while these are being answered.
type PendingConflict =
  | {
      kind: "works"; op: "copy" | "move"; ids: number[]; destId: number | null; destLabel: string;
      conflicts: TransferPlanItem[]; index: number;
      decisions: { id: number; action: "replace" | "skip" }[];
    }
  | {
      kind: "folder"; op: "copy" | "move"; folderId: number; destId: number | null; destLabel: string;
      plan: FolderPlan; index: number;
      decisions: { id: number; action: "replace" | "skip" }[];
    };
type Location = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; id: number };
type Modal =
  | { kind: "create"; parentId: number | null }
  // Pick where checked works (folderId null) or one whole folder goes.
  | { kind: "destination"; op: "copy" | "move"; ids: number[]; folderId: number | null }
  | { kind: "tags"; ids: number[]; bulk: boolean }
  | { kind: "work"; id: number }
  | { kind: "folder"; id: number }
  | { kind: "emptyTemp"; selective: boolean }
  | null;

const TYPES: [string, string][] = [
  ["sketch", "Sketch"], ["pixel", "Pixel 2D"], ["three", "3D"], ["pixel3d", "Pixel 3D"],
  ["image", "AI Image"], ["photo", "photo"], ["liveframe", "live frame"], ["video", "video"], ["audio", "audio"],
];
const typeLabel = (t: string) => TYPES.find(([v]) => v === t)?.[1] ?? t;
// A Voice pack files under Audio (its asset type), but the row says what it is.
const workLabel = (d: { mode: string; asset_type: string }) => d.mode === "voicepack" ? "Voice pack" : typeLabel(d.asset_type);
// The nine system default folders, in the same order as the content tabs.
const DEFAULT_FOLDER_AREAS = ["sketch", "pixel", "three", "pixel3d", "image", "photo", "video", "audio", "liveframe"];
const PRESET_TAGS = ["Characters", "Items", "Monsters", "scene"];
const retentionLabel = (days: number) => (days > 0 ? `${days} days until automatic deletion` : "kept permanently");

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function safeName(name: string, fallback = "work") {
  return name.replace(/[\\/:*?"<>|]/g, "").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80) || fallback;
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function fetchBlob(url: string): Promise<Blob> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("File could not be downloaded");
  return r.blob();
}

function extOf(blob: Blob, fallback: string) {
  const t = blob.type.toLowerCase();
  if (t.includes("jpeg")) return "jpg";
  if (t.includes("png")) return "png";
  if (t.includes("webp")) return "webp";
  if (t.includes("gif")) return "gif";
  if (t.includes("webm")) return "webm";
  if (t.includes("mp4")) return "mp4";
  if (t.includes("mpeg")) return "mp3";
  if (t.includes("wav")) return "wav";
  if (t.includes("ogg")) return "ogg";
  if (t.includes("flac")) return "flac";
  return fallback;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = url;
  });
}

type AssetFile = { name: string; blob: Blob };

/** Every work downloads in its own formats: layered sketch PNG+SVG, pixel
 *  PNG+GIF, 3D GLB/OBJ for a game plus STL/3MF for printing, each with the
 *  editable JSON; pictures, video and audio come down as themselves. */
async function filesFor(d: AssetDrawing): Promise<AssetFile[]> {
  const base = safeName(d.title);
  if (d.mode === "video") {
    if (!d.video?.url) throw new Error(d.video?.status === "pending" ? "Video is still generating" : "This video could not be generated");
    const blob = await fetchBlob(d.video.url);
    return [{ name: `${base}.${extOf(blob, "mp4")}`, blob }];
  }
  if (d.mode === "voicepack") {
    // One file, the whole pack: reference clip, measured features and
    // the consent record, importable back in Audio as it was.
    const { pack } = await api.exportVoicePack({ id: d.id });
    return [{ name: `${base}.Voice pack.json`, blob: new Blob([JSON.stringify(pack)], { type: "application/json" }) }];
  }
  if (d.mode === "audio") {
    if (!d.audio_url) throw new Error("This audio is not ready yet");
    const blob = await fetchBlob(d.audio_url);
    let ext = extOf(blob, "mp3");
    try {
      const { drawing } = await api.getDrawing({ id: d.id });
      const stored = drawing ? (JSON.parse(drawing.document) as { storedFormat?: string }).storedFormat : "";
      if (stored && /^[a-z0-9]{2,5}$/i.test(stored)) ext = stored.toLowerCase();
    } catch { /* the blob type already said enough */ }
    return [{ name: `${base}.${ext}`, blob }];
  }
  if (d.mode === "image" || d.mode === "photo" || d.mode === "liveframe") {
    if (!d.imageUrl) {
      // A prompt kept before it had ever generated a picture is still a
      // real AI history record: download its words, not an error.
      const { drawing } = await api.getDrawing({ id: d.id });
      const doc = drawing ? JSON.parse(drawing.document) as { ai?: boolean; prompt?: string; style?: string; size?: string } : null;
      if (!drawing || !doc?.ai) throw new Error("This image has not been saved yet");
      return [
        { name: `${base}.txt`, blob: new Blob([`Prompt: ${doc.prompt ?? ""}\nStyle: ${doc.style ?? ""}\nSize: ${doc.size ?? ""}\n`], { type: "text/plain;charset=utf-8" }) },
        { name: `${base}.json`, blob: new Blob([drawing.document], { type: "application/json" }) },
      ];
    }
    const blob = await fetchBlob(d.imageUrl);
    return [{ name: `${base}.${extOf(blob, "png")}`, blob }];
  }
  const { drawing } = await api.getDrawing({ id: d.id });
  if (!drawing) throw new Error("This work was not found");
  const json = { name: `${base}.json`, blob: new Blob([drawing.document], { type: "application/json" }) };
  const doc = JSON.parse(drawing.document) as Record<string, unknown>;
  if (d.mode === "sketch") {
    const sketch = normalizeSketchDoc(doc);
    const images = new Map<number, HTMLImageElement>();
    for (const id of new Set(sketch.layers.flatMap((l) => (l.image ? [l.image.drawingId] : [])))) {
      const { drawing: original } = await api.getDrawing({ id }).catch(() => ({ drawing: null }));
      const img = original?.imageUrl ? await loadImage(original.imageUrl) : null;
      if (img) images.set(id, img);
    }
    const source = {
      mode: "sketch" as const, title: d.title, sketch, sketchImages: images,
      pixel: emptyPixel(32), white: true, pixelSize: "large" as const,
    };
    const png = await makeExport(source, "png");
    const svg = await makeExport(source, "svg");
    return [{ name: `${base}.png`, blob: png.blob }, { name: `${base}.svg`, blob: svg.blob }, json];
  }
  if (d.mode === "pixel") {
    const pixel = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
    const source = {
      mode: "pixel" as const, title: d.title, sketch: emptySketch(), sketchImages: new Map(),
      pixel, white: false, pixelSize: "large" as const,
    };
    const png = await makeExport(source, "png");
    const gif = await makeExport(source, "gif");
    return [{ name: `${base}.png`, blob: png.blob }, { name: `${base}.gif`, blob: gif.blob }, json];
  }
  if (d.mode === "three") {
    const three = normalizeThreeDoc(doc as Partial<ThreeDoc>);
    const size = sceneSize(three);
    const longest = Math.max(size.x, size.y, size.z) || 1;
    const printMm = 100 / longest;
    const files: AssetFile[] = [
      { name: `${base}.glb`, blob: glbBlob(three, 1) },
      { name: `${base}.obj`, blob: objBlob(three, 1) },
      { name: `${base}.stl`, blob: stlBlob(three, d.title, printMm) },
      { name: `${base}.3mf`, blob: threemfBlob(three, d.title, printMm) },
      json,
    ];
    if (d.imageUrl) {
      const shot = await fetchBlob(d.imageUrl).catch(() => null);
      if (shot) files.push({ name: `${base}.png`, blob: shot });
    }
    return files;
  }
  if (d.imageUrl) {
    const blob = await fetchBlob(d.imageUrl);
    return [{ name: `${base}.${extOf(blob, "png")}`, blob }, json];
  }
  return [json];
}

function ModalBox({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label={title}>
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">×</button>
        </div>
        <div className="pb-4">{children}</div>
      </div>
    </div>
  );
}

function FolderIcon({ temp }: { temp?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-9 w-9 shrink-0 ${temp ? "text-[var(--dim)]" : "text-[#d99a26]"}`} fill="currentColor" aria-hidden="true">
      <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h5l2 2.5h8A1.5 1.5 0 0 1 21 8v10.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13z" opacity="0.55" />
      <path d="M3 9h18v9.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5V9z" />
    </svg>
  );
}

export function AssetManager(p: {
  drawings: AssetDrawing[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  storage: Storage | undefined;
  notice: string;
  onNotice: (text: string) => void;
  onOpen: (d: AssetDrawing) => void;
  onView: (d: AssetDrawing) => void;
  onRenamed: (id: number, title: string) => void;
  onNew: (mode: "sketch" | "pixel" | "three") => void;
  onDeleted: (ids: number[]) => void;
  /** Flush autosaves first, so a download or delete never uses a stale copy. */
  beforeChange: () => Promise<void>;
  /** Bumped by the red expiry reminder shortcut: land straight in the Temporary folder. */
  openTempNonce: number;
}) {
  const queryClient = useQueryClient();
  const foldersQuery = useQuery({ queryKey: ["folders"], queryFn: () => api.listFolders({}), refetchInterval: 15000 });
  const folders = foldersQuery.data?.folders ?? [];
  const [location, setLocation] = useState<Location>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [sort, setSort] = useState<"recent" | "oldest" | "name" | "type" | "big" | "small">("recent");
  // Works open one per row: all holds every work in every folder, so big
  // thumbnails mean endless dragging once there are hundreds. Grid stays
  // one tap away for looking at pictures large.
  const [view, setView] = useState<"grid" | "list">("list");
  const [selected, setSelected] = useState<number[]>([]);
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [folderName, setFolderName] = useState("");
  const [withExamples, setWithExamples] = useState(true);
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [customTag, setCustomTag] = useState("");
  const [renameInput, setRenameInput] = useState("");
  const [confirm, setConfirm] = useState("");
  const [emptyPreview, setEmptyPreview] = useState<EmptyTempPreview | null>(null);
  const [managingTemp, setManagingTemp] = useState(false);
  const [pending, setPending] = useState<PendingConflict | null>(null);
  const [applyAll, setApplyAll] = useState(false);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const temp = folders.find((f) => f.kind === "temp");
  const defaultFolders = DEFAULT_FOLDER_AREAS.flatMap((area) => {
    const folder = folders.find((f) => f.kind === "default" && f.area === area);
    return folder ? [folder] : [];
  });
  const tempWorks = temp ? p.drawings.filter((d) => d.folder_id === temp.id) : [];
  const storageMap = useMemo(
    () => new Map((p.storage?.items ?? []).map((i) => [i.id, i])),
    [p.storage],
  );
  const bytesOf = (id: number) => storageMap.get(id)?.bytes ?? 0;
  const currentFolder = location.kind === "folder" ? folderMap.get(location.id) ?? null : null;
  const here: Location = location.kind === "folder" && !currentFolder ? { kind: "all" } : location;

  const childrenOf = (parentId: number | null) =>
    folders.filter((f) => f.kind === "project" && f.parent_id === parentId);
  const pathOf = (id: number | null): Folder[] => {
    const out: Folder[] = [];
    const seen = new Set<number>();
    for (let at = id == null ? undefined : folderMap.get(id); at && !seen.has(at.id); at = at.parent_id == null ? undefined : folderMap.get(at.parent_id)) {
      seen.add(at.id);
      out.unshift(at);
    }
    return out;
  };
  const descendantIds = (id: number): number[] => {
    const out = [id];
    for (let i = 0; i < out.length; i++) {
      folders.filter((f) => f.parent_id === out[i]).forEach((f) => out.push(f.id));
    }
    return out;
  };
  const worksIn = (id: number) => {
    const ids = new Set(descendantIds(id));
    return p.drawings.filter((d) => d.folder_id != null && ids.has(d.folder_id));
  };

  const searching = query.trim().length > 0;
  const shownFolders: Folder[] = searching
    ? []
    : here.kind === "all"
      ? [...(temp ? [temp] : []), ...defaultFolders, ...childrenOf(null)]
      : here.kind === "folder" && currentFolder && currentFolder.kind !== "temp"
        ? childrenOf(currentFolder.id)
        : [];
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const scope = (searching && !managingTemp) || here.kind === "all"
      ? p.drawings
      : here.kind === "unfiled"
        ? p.drawings.filter((d) => d.folder_id == null)
        : p.drawings.filter((d) => d.folder_id === (here.kind === "folder" ? here.id : -1));
    // A work's name is its filename (downloads are named from the title),
    // so Name (file name) is one order: Chinese by pinyin, numbers by value
    // (Level 2 before Level 10). By type groups in tab order, name inside a type.
    // The type filter above stays its own thing: filter first, then sort.
    const byName = (a: AssetDrawing, b: AssetDrawing) =>
      a.title.localeCompare(b.title, "en-GB", { numeric: true, sensitivity: "base" })
      || b.updated_at.localeCompare(a.updated_at);
    const typeAt = (t: string) => {
      const at = TYPES.findIndex(([v]) => v === t);
      return at < 0 ? TYPES.length : at;
    };
    return scope
      .filter((d) => typeFilter === "all" || d.asset_type === typeFilter)
      .filter((d) => tagFilter === "all" || d.tags.includes(tagFilter))
      .filter((d) => !q || d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)))
      .sort((a, b) =>
        sort === "recent" ? b.updated_at.localeCompare(a.updated_at)
        : sort === "oldest" ? a.updated_at.localeCompare(b.updated_at)
        : sort === "name" ? byName(a, b)
        : sort === "type" ? typeAt(a.asset_type) - typeAt(b.asset_type) || byName(a, b)
        : sort === "big" ? bytesOf(b.id) - bytesOf(a.id)
        : bytesOf(a.id) - bytesOf(b.id));
    // bytesOf reads the storage map above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.drawings, here, searching, managingTemp, query, typeFilter, tagFilter, sort, storageMap]);
  const allTags = useMemo(
    () => [...new Set(p.drawings.flatMap((d) => d.tags))].sort(),
    [p.drawings],
  );
  const selectedWorks = p.drawings.filter((d) => selected.includes(d.id));
  const selectedAllTemp = !!temp && selectedWorks.length > 0 && selectedWorks.every((d) => d.folder_id === temp.id);
  const expired = (p.storage?.items ?? []).filter(
    (i) => i.expires_at != null && new Date(i.expires_at).getTime() < Date.now(),
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["drawings"] });
    void queryClient.invalidateQueries({ queryKey: ["storage"] });
    void queryClient.invalidateQueries({ queryKey: ["folders"] });
  };
  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work. Please try again.");
    } finally {
      setBusy("");
      refresh();
    }
  };

  const go = (next: Location) => {
    setLocation(next);
    setSelected([]);
    setConfirm("");
    setManagingTemp(false);
  };
  useEffect(() => {
    if (p.openTempNonce > 0 && temp) {
      setQuery(""); setTypeFilter("all"); setTagFilter("all");
      setLocation({ kind: "folder", id: temp.id }); setSelected([]); setConfirm("");
    }
    // Only the shortcut press (or the folder first loading) should jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.openTempNonce, temp?.id]);
  const destLabelOf = (folderId: number | null) =>
    folderId == null ? "Unfiled" : folderMap.get(folderId)?.name ?? "folder";
  const skippedText = (skipped: { title: string; reason: string }[]) => {
    if (!skipped.length) return "";
    const shownSkipped = skipped.slice(0, 3).map((x) => `“${x.title}”${x.reason}`).join(", ");
    return `; ${skipped.length} unchanged: ${shownSkipped}${skipped.length > 3 ? " and others" : ""}`;
  };
  const executeWorks = async (
    op: "copy" | "move", ids: number[], destId: number | null, destLabel: string,
    decisions: { id: number; action: "replace" | "skip" }[],
  ) => {
    setBusy(op === "copy" ? "Copying…" : "Moving…");
    const r = await api.transferDrawings({ operation: op, ids, folderId: destId, decisions });
    if (r.replaced_ids.length) p.onDeleted(r.replaced_ids);
    setPending(null);
    setModal(null);
    setSelected([]);
    p.onNotice(
      `${op === "copy" ? "Copy" : "Move"} ${r.done.length} items to “${destLabel}”`
      + (r.replaced_ids.length
        ? `; ${r.replaced_ids.length} replaced old files went to the Temporary folder, ${trashDaysText(r.retention_days)}`
        : "")
      + skippedText(r.skipped),
    );
  };
  // Copy and Move follow one rule: pick the destination folder first, then every
  // same-name file already there gets its own dialog asking whether to
  // replace that one (with a tick to treat the rest the same way).
  const startWorksTransfer = (op: "copy" | "move", ids: number[], destId: number | null) =>
    act("Checking the destination for duplicate names…", async () => {
      await p.beforeChange();
      const destLabel = destLabelOf(destId);
      const plan = await api.previewTransferDrawings({ operation: op, ids, folderId: destId });
      const conflicts = plan.items.filter((i) => i.status === "conflict");
      setModal(null);
      if (!conflicts.length) {
        await executeWorks(op, ids, destId, destLabel, []);
        return;
      }
      setApplyAll(false);
      setPending({ kind: "works", op, ids, destId, destLabel, conflicts, index: 0, decisions: [] });
    });
  const executeFolder = async (
    op: "copy" | "move", folderId: number, destId: number | null, destLabel: string,
    decisions: { id: number; action: "replace" | "skip" }[] = [],
  ) => {
    setBusy(op === "copy" ? "Copying the whole folder…" : "Moving the whole folder…");
    const r = await api.transferFolder({ operation: op, folderId, parentId: destId, decisions });
    if (r.replaced_ids.length) p.onDeleted(r.replaced_ids);
    setPending(null);
    setModal(null);
    p.onNotice(r.done
      ? (r.merge
          ? `Content from “${r.title}” was merged into the same-named folder under “${destLabel}”: ${r.work_count} items`
          : `“${r.title}”, its subfolders and ${r.work_count} items were ${op === "copy" ? "copied" : "moved"} to “${destLabel}”`)
        + (r.skipped_works ? `; ${r.skipped_works} unchanged (unreplaced duplicates, deleted, or still generating)` : "")
        + (r.source_kept ? "; unreplaced items remain in the original folder" : "")
        + (r.replaced_ids.length
          ? `; ${r.replaced_ids.length} replaced old files went to the Temporary folder, ${trashDaysText(r.retention_days)}`
          : "")
      : r.reason || "This folder was not changed");
  };
  const startFolderTransfer = (op: "copy" | "move", folderId: number, destId: number | null) =>
    act("Checking the destination for duplicate names…", async () => {
      await p.beforeChange();
      const destLabel = destId == null ? "Top level" : destLabelOf(destId);
      const plan = await api.previewFolderTransfer({ operation: op, folderId, parentId: destId });
      setModal(null);
      if (plan.status === "skip") {
        p.onNotice(plan.reason);
        return;
      }
      if (plan.status === "ready") {
        await executeFolder(op, folderId, destId, destLabel);
        return;
      }
      setApplyAll(false);
      setPending({ kind: "folder", op, folderId, destId, destLabel, plan, index: 0, decisions: [] });
    });
  const chooseConflict = (action: "replace" | "skip") => {
    if (!pending) return;
    const conflicts = pending.kind === "works" ? pending.conflicts : pending.plan.conflicts;
    const current = conflicts[pending.index];
    if (!current) return;
    const decisions = [...pending.decisions, { id: current.id, action }];
    if (applyAll) {
      conflicts.slice(pending.index + 1).forEach((c) => decisions.push({ id: c.id, action }));
    }
    if (!applyAll && pending.index + 1 < conflicts.length) {
      setApplyAll(false);
      setPending({ ...pending, index: pending.index + 1, decisions });
      return;
    }
    void act(pending.op === "copy" ? "Copying…" : "Moving…", () => pending.kind === "works"
      ? executeWorks(pending.op, pending.ids, pending.destId, pending.destLabel, decisions)
      : executeFolder(pending.op, pending.folderId, pending.destId, pending.destLabel, decisions));
  };
  const moveToDefaults = (ids: number[]) => act("Moving items to default folders by area…", async () => {
    await p.beforeChange();
    const retrieved = ids.some((id) => p.drawings.find((d) => d.id === id)?.trashed_at);
    const r = await api.moveDrawingsToDefaultFolders({ ids });
    setModal(null);
    setSelected([]);
    const where = [...new Set(r.moved.map((m) => m.folder_name))].join(", ");
    p.onNotice(
      `${r.moved.length} items were put in the right folders for their areas${where ? `: ${where}` : ""}`
      + (retrieved ? "; deleted items were restored" : "")
      + (r.moved.length ? ". Open those folders to work on the content or move it to your own folders" : "")
      + (r.skipped_ids.length ? `; ${r.skipped_ids.length} had no matching area and stayed put` : ""),
    );
  });
  const restore = (ids: number[]) => act("Restoring…", async () => {
    const r = await api.restoreDrawings({ ids });
    setSelected([]);
    setModal(null);
    p.onNotice(`${r.restored.length} works restored in the Temporary folder; move them to a default/custom folder or favourite them to keep them longer`);
  });
  const removeMany = (ids: number[]) => act("Deleting…", async () => {
    await p.beforeChange();
    const r = await api.deleteMany({ ids });
    p.onDeleted(r.deleted);
    setSelected([]);
    setConfirm("");
    setModal(null);
    p.onNotice(`${r.deleted.length} works deleted to the Temporary folder (trash)${r.deleted.length < ids.length ? "; favourites and items already in trash stayed put" : ""}; ${trashDaysText(r.retention_days)}`);
  });

  const manageTemp = () => {
    if (!temp) return;
    setQuery("");
    setTypeFilter("all");
    setTagFilter("all");
    setLocation({ kind: "folder", id: temp.id });
    setSelected([]);
    setConfirm("");
    setModal(null);
    setEmptyPreview(null);
    setManagingTemp(true);
    // The popup explains itself in one short line; a notice repeating it
    // would only push rows off the screen.
    p.onNotice("");
  };
  const openEmptyTemp = (ids?: number[]) => act(ids ? "Checking selected temporary content…" : "Checking what is in the Temporary folder…", async () => {
    await p.beforeChange();
    setEmptyPreview(await api.previewEmptyTempFolder(ids ? { ids } : {}));
    setModal({ kind: "emptyTemp", selective: !!ids });
  });
  const emptyTemp = () => {
    const preview = emptyPreview;
    if (!preview?.delete_ids.length) return;
    const selective = modal?.kind === "emptyTemp" && modal.selective;
    return act(selective ? "Permanently deleting selected temporary content…" : "Clearing the Temporary folder…", async () => {
      await p.beforeChange();
      const r = await api.emptyTempFolder({ ids: preview.delete_ids });
      p.onDeleted(r.deleted);
      setSelected([]);
      setConfirm("");
      setModal(null);
      setEmptyPreview(null);
      const kept = preview.kept_open_count + preview.kept_referenced_count;
      p.onNotice(
        `${selective ? "Selected temporary content permanently deleted:" : "Temporary folder permanently cleared:"} ${r.deleted.length} items, about ${formatBytes(r.bytes)} freed`
        + (kept ? `; ${kept} in use or referenced by kept work remained` : "")
        + (r.skipped_ids.length ? `; ${r.skipped_ids.length} changed after confirmation and were not deleted` : "")
        + (r.failed_ids.length ? `; ${r.failed_ids.length} could not be deleted and can be retried` : ""),
      );
    });
  };

  /** Zip works under their folder paths; `root` keeps one folder's own tree. */
  const zipWorks = async (
    works: AssetDrawing[],
    pathFor: (d: AssetDrawing) => string[],
    directories: string[] = [],
  ) => {
    const used = new Set<string>();
    const unique = (path: string) => {
      if (!used.has(path)) { used.add(path); return path; }
      const dot = path.lastIndexOf(".");
      const stem = dot > 0 ? path.slice(0, dot) : path;
      const ext = dot > 0 ? path.slice(dot) : "";
      for (let n = 2; ; n++) {
        const next = `${stem} (${n})${ext}`;
        if (!used.has(next)) { used.add(next); return next; }
      }
    };
    const files: AssetFile[] = directories.map((name) => ({ name: `${name}/`, blob: new Blob([]) }));
    const skipped: string[] = [];
    for (const d of works) {
      try {
        const dir = pathFor(d).map((n) => safeName(n, "folder")).join("/");
        (await filesFor(d)).forEach((f) => files.push({ name: unique(dir ? `${dir}/${f.name}` : f.name), blob: f.blob }));
      } catch (e) {
        skipped.push(`${d.title} (${e instanceof Error ? e.message : "could not be downloaded"})`);
      }
    }
    return { blob: await zipBlob(files), skipped, count: works.length - skipped.length };
  };
  const folderPathNames = (d: AssetDrawing) =>
    d.folder_id == null ? ["Unfiled"] : pathOf(d.folder_id).map((f) => f.name);
  const downloadOne = (d: AssetDrawing) => act("Making the file…", async () => {
    await p.beforeChange();
    const files = await filesFor(d);
    const first = files[0];
    if (files.length === 1 && first) downloadBlob(first.blob, first.name);
    else downloadBlob(await zipBlob(files), `${safeName(d.title)}.zip`);
    p.onNotice(`“${d.title}” downloaded${files.length > 1 ? ` (${files.map((f) => f.name.split(".").pop()?.toUpperCase()).join(", ")} in the archive)` : ""}`);
  });
  const downloadSelected = () => act("Packing…", async () => {
    await p.beforeChange();
    const { blob, skipped, count } = await zipWorks(selectedWorks, folderPathNames);
    if (!count) throw new Error(skipped[0] ?? "No work can be downloaded");
    downloadBlob(blob, "TalkCanvas-assets.zip");
    p.onNotice(`${count} works packed and downloaded with folder structure${skipped.length ? `; not included: ${skipped.join(", ")}` : ""}`);
  });
  const downloadFolder = (folder: Folder) => act("Packing folder…", async () => {
    await p.beforeChange();
    const ids = descendantIds(folder.id);
    const relative = (id: number) => {
      const path = pathOf(id);
      const at = path.findIndex((f) => f.id === folder.id);
      return (at >= 0 ? path.slice(at) : [folder]).map((f) => f.name);
    };
    const directories = ids.map((id) => relative(id).map((n) => safeName(n, "folder")).join("/"));
    const { blob, skipped, count } = await zipWorks(
      worksIn(folder.id),
      (d) => relative(d.folder_id ?? folder.id),
      directories,
    );
    downloadBlob(blob, `${safeName(folder.name, "folder")}.zip`);
    p.onNotice(`Whole folder “${folder.name}” downloaded: ${count} works with subfolder structure${skipped.length ? `; not included: ${skipped.join(", ")}` : ""}`);
  });

  // expires_at comes from the server (favourites, permanent folders and
  // protected Background originals have none; a photo or recording left open
  // still expires). The last 24 hours is urgent and shows red, like the
  // scrolling reminder in the Info bar.
  const retentionInfo = (d: AssetDrawing): { line: string; urgent: boolean } | null => {
    const days = d.folder_id == null ? 0 : folderMap.get(d.folder_id)?.retention_days ?? 0;
    const stored = storageMap.get(d.id);
    // In the bin the deletion is what counts, favourite or not, and the
    // card says so first — this is the shot deleted as not good enough,
    // waiting here in case the next ones are worse.
    if (d.trashed_at) {
      if (days <= 0) return { line: "Deleted · in trash, not automatically deleted", urgent: false };
      if (stored && !stored.expires_at) return { line: "Deleted · still used in a Sketch Background layer, not automatically deleted yet", urgent: false };
      const expiresAt = stored?.expires_at
        ? new Date(stored.expires_at).getTime()
        : new Date(d.trashed_at).getTime() + days * 86_400_000;
      const leftMs = expiresAt - Date.now();
      const urgent = leftMs <= 86_400_000;
      return {
        line: leftMs <= 0 ? "Deleted · ⚠ expired; cleanup will really delete it"
          : urgent ? `Deleted · ⚠ ${Math.max(1, Math.ceil(leftMs / 3_600_000))} hours until automatic deletion`
          : `Deleted · ${Math.min(days, Math.ceil(leftMs / 86_400_000))} days until automatic deletion`,
        urgent,
      };
    }
    if (d.favorite) return { line: "Favourite · not automatically deleted", urgent: false };
    if (days <= 0) return null;
    if (stored && !stored.expires_at) return { line: "In use · not automatically deleted", urgent: false };
    const expiresAt = stored?.expires_at
      ? new Date(stored.expires_at).getTime()
      : new Date(d.updated_at).getTime() + days * 86_400_000;
    const leftMs = expiresAt - Date.now();
    const urgent = leftMs <= 86_400_000;
    return {
      line: leftMs <= 0 ? "⚠ Expired; cleanup will delete it"
        : urgent ? `⚠ ${Math.max(1, Math.ceil(leftMs / 3_600_000))} hours until automatic deletion`
        : `${Math.min(days, Math.ceil(leftMs / 86_400_000))} days until automatic deletion`,
      urgent,
    };
  };
  const retentionLine = (d: AssetDrawing): string | null => retentionInfo(d)?.line ?? null;

  const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-xs font-bold text-[var(--text)] disabled:opacity-35";
  const chip = (active: boolean) =>
    `rounded-lg px-3 py-2 text-sm font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
  const selectClass = "h-10 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm font-semibold text-[var(--text)]";

  const dropProps = (folderId: number | null) => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const ids = e.dataTransfer.getData("text/plain").split(",").map(Number).filter((n) => n > 0);
      if (ids.length) void startWorksTransfer("move", ids, folderId);
    },
  });
  const dragProps = (d: AssetDrawing) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      const ids = selected.includes(d.id) && selected.length ? selected : [d.id];
      e.dataTransfer.setData("text/plain", ids.join(","));
      e.dataTransfer.effectAllowed = "move";
    },
  });

  const when = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const openWork = (d: AssetDrawing) => {
    setRenameInput(d.title);
    setConfirm("");
    setError("");
    setModal({ kind: "work", id: d.id });
  };
  const openFolderSettings = (f: Folder) => {
    setRenameInput(f.name);
    setConfirm("");
    setError("");
    setModal({ kind: "folder", id: f.id });
  };
  const openTags = (ids: number[], bulk: boolean) => {
    setTagDraft(bulk ? [] : [...(p.drawings.find((d) => d.id === ids[0])?.tags ?? [])]);
    setCustomTag("");
    setError("");
    setModal({ kind: "tags", ids, bulk });
  };
  const destinations = (() => {
    const out: { id: number | null; label: string; depth: number; note: string }[] = [];
    if (temp) out.push({ id: temp.id, label: temp.name, depth: 0, note: `Built in · ${retentionLabel(temp.retention_days)}` });
    const walkChildren = (parentId: number, depth: number) => {
      childrenOf(parentId).forEach((f) => {
        out.push({ id: f.id, label: f.name, depth, note: retentionLabel(f.retention_days) });
        walkChildren(f.id, depth + 1);
      });
    };
    defaultFolders.forEach((f) => {
      out.push({ id: f.id, label: f.name, depth: 0, note: `default folder · ${retentionLabel(f.retention_days)}` });
      walkChildren(f.id, 1);
    });
    childrenOf(null).forEach((f) => {
      out.push({ id: f.id, label: f.name, depth: 0, note: retentionLabel(f.retention_days) });
      walkChildren(f.id, 1);
    });
    out.push({ id: null, label: "Unfiled", depth: 0, note: "Not automatically deleted" });
    return out;
  })();

  const folderItem = (f: Folder) => {
    const works = worksIn(f.id);
    const meta = `${works.length} works · ${formatBytes(works.reduce((a, d) => a + bytesOf(d.id), 0))} · ${retentionLabel(f.retention_days)}`;
    return (
      <div key={f.id} {...dropProps(f.id)}
        className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-2.5">
        <button type="button" aria-label={`Open folder ${f.name}`} onClick={() => go({ kind: "folder", id: f.id })}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <FolderIcon temp={f.kind === "temp"} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold">
              {f.name}{f.kind !== "project" && <span className="ml-1.5 text-[10px] font-bold text-[var(--dim)]">{f.kind === "temp" ? "Built in" : "default folder"}</span>}
            </span>
            <span className="block truncate text-[11px] text-[var(--dim)]">{meta}</span>
          </span>
        </button>
        <button type="button" aria-label={`${f.name} folder actions`} className={btn} onClick={() => openFolderSettings(f)}>Actions</button>
      </div>
    );
  };
  const unfiledItem = () => {
    const works = p.drawings.filter((d) => d.folder_id == null);
    return (
      <div {...dropProps(null)} className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-2.5">
        <button type="button" aria-label="OpenUnfiled" onClick={() => go({ kind: "unfiled" })}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <FolderIcon temp />
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold">Unfiled</span>
            <span className="block truncate text-[11px] text-[var(--dim)]">
              {works.length} works · {formatBytes(works.reduce((a, d) => a + bytesOf(d.id), 0))} · earlier work, not automatically deleted
            </span>
          </span>
        </button>
      </div>
    );
  };

  const workThumb = (d: AssetDrawing, className: string) => (
    <button type="button" aria-label={d.trashed_at ? `Restore and open ${d.title}` : `Open ${d.title}`} onClick={() => p.onOpen(d)}
      className={`relative block shrink-0 overflow-hidden bg-white ${className}`}>
      {d.imageUrl
        ? <img src={d.imageUrl} alt="" className={`h-full w-full object-contain ${d.trashed_at ? "opacity-55" : ""}`} />
        : <span className="flex h-full w-full items-center justify-center bg-[var(--bg)] text-xs font-bold text-[var(--dim)]">{workLabel(d)}</span>}
      {d.mode === "video" && (
        <span className="absolute inset-0 flex items-center justify-center text-2xl text-white drop-shadow" aria-hidden="true">▶</span>
      )}
    </button>
  );
  const workMeta = (d: AssetDrawing) => {
    const retention = retentionInfo(d);
    const line = retention?.line;
    return (
      <div className="min-w-0">
        <p className="truncate text-sm font-bold">{d.favorite ? "★ " : ""}{d.title}</p>
        <p className="truncate text-[11px] text-[var(--dim)]">
          {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
          {d.is_draft ? " · draft" : ""}{d.origin === "sunny" ? " · Muse" : ""}
        </p>
        {(searching || here.kind === "all") && (
          <p className="truncate text-[11px] text-[var(--dim)]">{folderPathNames(d).join(" / ")}</p>
        )}
        {d.tags.length > 0 && (
          <p className="mt-0.5 flex flex-wrap gap-1">
            {d.tags.map((t) => <span key={t} className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] font-bold">{t}</span>)}
          </p>
        )}
        {line && (
          <p className={`mt-0.5 text-[11px] font-bold ${retention?.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : line.includes("automatically deleted") ? "text-[#c2540a] dark:text-[#ffb37a]" : "text-[var(--dim)]"}`}>{line}</p>
        )}
      </div>
    );
  };
  // One work per row, like Manage Temporary folder: at most three short lines, so
  // hundreds of works stay a quick drag. all and search hold every folder
  // at once, so the third line names the folder the work actually sits in,
  // with the retention warning right after it.
  const workRowMeta = (d: AssetDrawing) => {
    const retention = retentionInfo(d);
    const where = searching || here.kind === "all" ? folderPathNames(d).join(" / ") : "";
    return (
      <div className="min-w-0">
        <p className="truncate text-sm font-bold leading-5">{d.favorite ? "★ " : ""}{d.title}</p>
        <p className="truncate text-[11px] leading-4 text-[var(--dim)]">
          {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
          {d.is_draft ? " · draft" : ""}{d.origin === "sunny" ? " · Muse" : ""}
          {d.tags.length > 0 ? ` · ${d.tags.join(" ")}` : ""}
        </p>
        {(where || retention) && (
          <p className="truncate text-[11px] leading-4 text-[var(--dim)]">
            {where}
            {retention && (
              <span className={`font-bold ${retention.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : retention.line.includes("automatically deleted") ? "text-[#c2540a] dark:text-[#ffb37a]" : ""}`}>
                {where ? " · " : ""}{retention.line}
              </span>
            )}
          </p>
        )}
      </div>
    );
  };
  const workItem = (d: AssetDrawing) => {
    const checked = selected.includes(d.id);
    // Last 24 hours: red frame and tint, so the files the reminder sent
    // the user here for stand out at a glance.
    const urgent = retentionInfo(d)?.urgent;
    const frame = urgent
      ? "bg-[#fdecec] ring-2 ring-[#e23b3b] dark:bg-[#3a1d22]"
      : `bg-[var(--surface)] ${checked ? "ring-2 ring-[var(--accent)]" : ""}`;
    const checkbox = (
      <input type="checkbox" aria-label={`Select ${d.title}`} checked={checked} className="h-5 w-5 shrink-0"
        onChange={(e) => setSelected(e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id))} />
    );
    const actions = (
      <div className={view === "list" ? "flex shrink-0 flex-col gap-1 sm:flex-row sm:gap-1.5" : "flex shrink-0 gap-1.5"}>
        {d.trashed_at
          ? <button type="button" aria-label={`Restore ${d.title}`} disabled={!!busy} onClick={() => void restore([d.id])}
              className="rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[var(--on-accent)] disabled:opacity-35">Restore</button>
          : <button type="button" aria-label={`Download ${d.title}`} className={btn} disabled={!!busy} onClick={() => void downloadOne(d)}>Download</button>}
        <button type="button" aria-label={`Manage ${d.title}`} className={btn} onClick={() => openWork(d)}>Manage</button>
      </div>
    );
    return view === "grid" ? (
      <div key={d.id} {...dragProps(d)} className={`overflow-hidden rounded-2xl ${frame}`}>
        <div className="relative">
          {workThumb(d, "aspect-[4/3] w-full")}
          <span className="absolute left-1.5 top-1.5 flex rounded-lg bg-[var(--surface)]/90 p-1">{checkbox}</span>
        </div>
        <div className="space-y-1.5 p-2.5">
          {workMeta(d)}
          {actions}
        </div>
      </div>
    ) : (
      <div key={d.id} {...dragProps(d)} className={`flex items-center gap-2 rounded-xl px-2 py-1.5 ${frame}`}>
        {checkbox}
        {workThumb(d, "h-12 w-12 rounded-lg")}
        <div className="min-w-0 flex-1">{workRowMeta(d)}</div>
        {actions}
      </div>
    );
  };

  // Manage Temporary folder is for picking, not looking: one compact row per work
  // (checkbox, a small picture just to tell them apart, name and the facts
  // that identify it), so far more fit on one screen than big thumbnails.
  const tempManageItem = (d: AssetDrawing) => {
    const checked = selected.includes(d.id);
    const retention = retentionInfo(d);
    return (
      <label key={d.id}
        className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 ${retention?.urgent ? "bg-[#fdecec] ring-2 ring-[#e23b3b] dark:bg-[#3a1d22]" : `bg-[var(--surface)] ${checked ? "ring-2 ring-[var(--accent)]" : ""}`}`}>
        <input type="checkbox" aria-label={`Select in management: ${d.title}`} checked={checked} className="h-5 w-5 shrink-0"
          onChange={(e) => setSelected(e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id))} />
        <span className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-white">
          {d.imageUrl
            ? <img src={d.imageUrl} alt="" className={`h-full w-full object-contain ${d.trashed_at ? "opacity-55" : ""}`} />
            : <span className="flex h-full w-full items-center justify-center bg-[var(--bg)] px-0.5 text-center text-[10px] font-bold leading-tight text-[var(--dim)]">{workLabel(d)}</span>}
          {d.mode === "video" && <span className="absolute inset-0 flex items-center justify-center text-sm text-white drop-shadow" aria-hidden="true">▶</span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold leading-5">{d.favorite ? "★ " : ""}{d.title}</span>
          <span className="block truncate text-[11px] leading-4 text-[var(--dim)]">
            {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
            {d.is_draft ? " · draft" : ""}{d.origin === "sunny" ? " · Muse" : ""}
            {d.tags.length > 0 ? ` · ${d.tags.join(" ")}` : ""}
          </span>
          {retention && (
            <span className={`block truncate text-[11px] font-bold leading-4 ${retention.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : retention.line.includes("automatically deleted") ? "text-[#c2540a] dark:text-[#ffb37a]" : "text-[var(--dim)]"}`}>{retention.line}</span>
          )}
        </span>
      </label>
    );
  };

  const total = p.storage?.total_bytes ?? 0;
  const modalWork = modal?.kind === "work" ? p.drawings.find((d) => d.id === modal.id) : undefined;
  const modalFolder = modal?.kind === "folder" ? folderMap.get(modal.id) : undefined;

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-5xl px-3 py-3" style={selectedWorks.length > 0 && !managingTemp ? { paddingBottom: 190 } : undefined}>
        <div className="rounded-2xl bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-sm font-bold">Total used {formatBytes(total)}</p>
            <p className="text-sm text-[var(--dim)]">{p.drawings.length} works · stored on the cloud machine; downloads</p>
            {temp && (
              <div className="grid w-full grid-cols-2 gap-1.5 sm:ml-auto sm:w-auto sm:grid-cols-[auto_auto_auto]">
                <button type="button" className={`${btn} col-span-2 justify-self-start whitespace-nowrap !px-2 !text-[11px] sm:col-span-1`} onClick={() => openFolderSettings(temp)}>
                  Temporary folder · {retentionLabel(temp.retention_days)}
                </button>
                <button type="button" disabled={!!busy || tempWorks.length === 0}
                  className="min-h-11 rounded-lg bg-[#fdecec] px-2 py-1.5 text-[11px] font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
                  onClick={() => void openEmptyTemp()}>
                  Clear Temporary folder contents
                </button>
                <button type="button" className={`${btn} min-h-11 !px-2 !text-[11px]`} onClick={manageTemp}>Manage Temporary folder contents</button>
              </div>
            )}
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--bg)]" aria-hidden="true">
            <div className={`h-full ${total > 1.7 * 1024 ** 3 ? "bg-[#e23b3b]" : "bg-[var(--accent)]"}`}
              style={{ width: `${Math.min(100, Math.max(1, (total / (2 * 1024 ** 3)) * 100))}%` }} />
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            The Temporary folder is the trash: new and casual work starts here, and content deleted in any area goes here whole, marked Deleted. Within 7 days by default it can be reopened or moved to another folder; only then is it automatically deleted. Below are nine default folders matching the tabs — Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio and Live Video — permanent by default. Retention belongs to each folder; your own folders are also permanent by default and all can be changed. Favourites never deleted are never automatically deleted. The 2 GB line is a reminder, not a hard server limit.
          </p>
          {expired.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-semibold">
                {expired.length} expired, {formatBytes(expired.reduce((a, i) => a + i.bytes, 0))} in total; automatic cleanup runs daily.
              </p>
              {confirm === "cleanup" ? (
                <button type="button" disabled={!!busy} onClick={() => void act("Cleaning up…", async () => {
                    await p.beforeChange();
                    // Already expired, so this is the daily cleanup run by
                    // hand — really deleted, never binned for another round.
                    const r = await api.cleanupExpired({});
                    p.onDeleted(r.deleted);
                    setSelected([]);
                    setConfirm("");
                    p.onNotice(`${r.deleted.length} expired items really cleaned up`);
                  })}
                  className="h-10 rounded-lg bg-[#e23b3b] px-3 text-sm font-bold text-white">Really clean up these {expired.length} items</button>
              ) : (
                <button type="button" className={btn} onClick={() => setConfirm("cleanup")}>Clean up now</button>
              )}
            </div>
          )}
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {([["sketch", "New Sketch"], ["pixel", "New Pixel"], ["three", "New 3D"]] as const).map(([m, label]) => (
            <button key={m} type="button" className="h-10 rounded-xl bg-[var(--surface)] text-sm font-bold" onClick={() => p.onNew(m)}>{label}</button>
          ))}
        </div>

        <nav aria-label="Folder path" className="mt-3 flex flex-wrap items-center gap-1 text-sm">
          {here.kind !== "all" && (
            <button type="button"
              className="mr-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-bold text-[var(--on-accent)]"
              onClick={() => go(currentFolder?.parent_id != null
                ? { kind: "folder", id: currentFolder.parent_id }
                : { kind: "all" })}>
              ‹ Back one level
            </button>
          )}
          <button type="button" aria-current={here.kind === "all" ? "page" : undefined}
            className={`rounded-lg px-2.5 py-1.5 font-bold ${here.kind === "all" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`}
            onClick={() => go({ kind: "all" })}>All</button>
          {here.kind === "unfiled" && (
            <>
              <span className="text-[var(--dim)]" aria-hidden="true">/</span>
              <span {...dropProps(null)} className="rounded-lg bg-[#1b2537] px-2.5 py-1.5 font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">Unfiled</span>
            </>
          )}
          {currentFolder && pathOf(currentFolder.id).map((f) => (
            <span key={f.id} className="flex items-center gap-1">
              <span className="text-[var(--dim)]" aria-hidden="true">/</span>
              <button type="button" {...dropProps(f.id)} aria-current={f.id === currentFolder.id ? "page" : undefined}
                className={`max-w-40 truncate rounded-lg px-2.5 py-1.5 font-bold ${f.id === currentFolder.id ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`}
                onClick={() => go({ kind: "folder", id: f.id })}>{f.name}</button>
            </span>
          ))}
          {currentFolder && (
            <span className="ml-1 text-xs font-bold text-[var(--dim)]">{retentionLabel(currentFolder.retention_days)}</span>
          )}
        </nav>

        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" className="h-10 rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]"
            onClick={() => {
              setFolderName("");
              setWithExamples(!currentFolder || currentFolder.kind === "temp");
              setError("");
              setModal({ kind: "create", parentId: currentFolder && currentFolder.kind !== "temp" ? currentFolder.id : null });
            }}>
            {currentFolder && currentFolder.kind !== "temp" ? "New subfolder" : "New folder"}
          </button>
          {currentFolder && (
            <>
              <button type="button" className={`${btn} h-10 !bg-[var(--surface)]`} disabled={!!busy}
                onClick={() => void downloadFolder(currentFolder)}>Download whole folder</button>
              <button type="button" className={`${btn} h-10 !bg-[var(--surface)]`}
                onClick={() => openFolderSettings(currentFolder)}>
                {currentFolder.kind === "temp" ? "Retention" : "Folder settings"}
              </button>
            </>
          )}
        </div>


        <div className="mt-2.5 space-y-1.5">
          <input type="search" aria-label="Search work by name or tag" value={query} placeholder={managingTemp ? "Search names or tags in the Temporary folder" : "Search names or tags in all folders"}
            onChange={(e) => { setQuery(e.target.value); setSelected([]); }}
            className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]" />
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <select aria-label="Filter by type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={selectClass}>
              <option value="all">All types</option>
              {TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <select aria-label="Filter by tag" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} className={selectClass}>
              <option value="all">All tags</option>
              {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={selectClass}>
              <option value="recent">Recently modified</option>
              <option value="oldest">Oldest modified</option>
              <option value="name">By name (file name)</option>
              <option value="type">By type</option>
              <option value="big">Size: large to small</option>
              <option value="small">Size: small to large</option>
            </select>
            <div className="grid grid-cols-2 gap-1.5" aria-label="Display">
              {([["list", "One per row"], ["grid", "Grid"]] as const).map(([v, label]) => (
                <button key={v} type="button" aria-pressed={view === v} className={chip(view === v)} onClick={() => setView(v)}>{label}</button>
              ))}
            </div>
          </div>
        </div>

        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {error && !modal && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
        {p.notice && <p role="status" className="mt-2 text-sm font-semibold">{p.notice}</p>}
        {foldersQuery.isError && (
          <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4 text-center">
            <p className="text-sm font-semibold">Folders could not be loaded; work is still here.</p>
            <button type="button" className={`${btn} mt-2`} onClick={() => void foldersQuery.refetch()}>Try again</button>
          </div>
        )}

        {(shownFolders.length > 0 || (here.kind === "all" && !searching)) && (
          <section aria-label="folder" className="mt-3">
            <h3 className="text-sm font-bold text-[var(--dim)]">Folders</h3>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              {shownFolders.map(folderItem)}
              {here.kind === "all" && !searching && unfiledItem()}
            </div>
            <p className="mt-1 text-[11px] text-[var(--dim)]">Tick work below for Copy, Move and Delete at the bottom; use a folder’s Actions to copy, move or delete it with all its content. On a computer, work can also be dragged into folders.</p>
          </section>
        )}

        <section aria-label="work" className="mt-3">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">
              {searching
                ? `${shown.length} search results${managingTemp ? "" : " · including all folders"}`
                : `${shown.length} works${here.kind === "all" ? " · including all folders" : ""}`}
            </h3>
            {shown.length > 0 && (
              <button type="button" className={btn}
                onClick={() => setSelected(selected.length === shown.length ? [] : shown.map((d) => d.id))}>
                {selected.length === shown.length ? "Clear selection" : "Select all here"}
              </button>
            )}
          </div>
          {p.loading && <p className="py-10 text-center text-[var(--dim)]">Loading work…</p>}
          {p.error && (
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-4 text-center">
              <p className="text-sm font-semibold">Work could not be loaded.</p>
              <button type="button" className={`${btn} mt-2`} onClick={p.onRetry}>Try again</button>
            </div>
          )}
          {!p.loading && !p.error && shown.length === 0 && (
            <p className="py-8 text-center text-sm text-[var(--dim)]">
              {searching || typeFilter !== "all" || tagFilter !== "all"
                ? "No matching work. Try another word or reset filters to all."
                : here.kind === "folder"
                  ? "No work in this folder yet. Select work elsewhere and tap Move to put it here."
                  : "No work yet. New and casual work starts in the Temporary folder."}
            </p>
          )}
          <div className={view === "grid" ? "mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" : "mt-1.5 space-y-1.5"}>
            {shown.map(workItem)}
          </div>
        </section>

        {selectedWorks.length > 0 && !managingTemp && (
          <div className="fixed inset-x-0 bottom-0 z-10 pb-safe">
            <div className="mx-auto max-w-5xl px-3 pb-2">
              <div className="rounded-2xl bg-[var(--surface)] p-2.5 shadow-lg ring-1 ring-[var(--border)]">
                <p className="text-sm font-bold">selected {selectedWorks.length} items · {formatBytes(selectedWorks.reduce((a, d) => a + bytesOf(d.id), 0))}</p>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                  <button type="button" className="h-11 rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!!busy}
                    onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: selected, folderId: null }); }}>Copy</button>
                  <button type="button" className="h-11 rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!!busy}
                    onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: selected, folderId: null }); }}>Move</button>
                  <button type="button" className="h-11 rounded-lg bg-[#fdecec] text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]" disabled={!!busy}
                    onClick={() => void removeMany(selected)}>Delete</button>
                  <button type="button" className={`${btn} h-11`} onClick={() => { setSelected([]); setConfirm(""); }}>Clear selection</button>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button type="button" className={`${btn} h-9`} disabled={!!busy}
                    onClick={() => void downloadSelected()}>Download ZIP</button>
                  {selectedAllTemp && (
                    <button type="button" className={`${btn} h-9`} disabled={!!busy}
                      onClick={() => void moveToDefaults(selectedWorks.map((d) => d.id))}>Put in the right folder</button>
                  )}
                  <button type="button" className={`${btn} h-9`} onClick={() => openTags(selected, true)}>Add tags</button>
                  <button type="button" className={`${btn} h-9`} disabled={!!busy} onClick={() => void act("Favouriting…", async () => {
                    await api.setFavoriteMany({ ids: selected, favorite: true });
                    p.onNotice(`${selected.length} works favourited; they will not be automatically deleted`);
                  })}>Favourite</button>
                  <button type="button" className={`${btn} h-9`} disabled={!!busy} onClick={() => void act("Removing favourites…", async () => {
                    await api.setFavoriteMany({ ids: selected, favorite: false });
                    p.onNotice("Favourite removed; the folder retention now applies");
                  })}>Remove favourite</button>
                  {selectedWorks.some((d) => d.trashed_at) && (
                    <button type="button" className="h-9 rounded-lg bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]" disabled={!!busy}
                      onClick={() => void restore(selectedWorks.filter((d) => d.trashed_at).map((d) => d.id))}>Restore deleted</button>
                  )}
                  {selectedAllTemp && (
                    <button type="button" disabled={!!busy} onClick={() => void openEmptyTemp(selectedWorks.map((d) => d.id))}
                      className="h-9 rounded-lg bg-[#fdecec] px-3 text-xs font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]">Permanently delete selected</button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {managingTemp && currentFolder?.kind === "temp" && (
        <div className="fixed inset-0 z-[15] flex items-end bg-black/45" role="dialog" aria-label="Manage Temporary folder contents">
          <div className="flex max-h-[94dvh] w-full flex-col rounded-t-3xl bg-[var(--bg)] text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-3xl sm:rounded-3xl">
            <div className="shrink-0 px-4 pb-2 pt-4">
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 text-lg font-bold">Manage Temporary folder contents</h2>
                <button type="button" className={btn} onClick={() => { setQuery(""); go({ kind: "all" }); }}>Done</button>
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
                One per row; tap a row to tick it. Then put ticked items in the right folders for their areas in one tap (kept permanently). Tap Done and open those folders to move them to your own folders. Unwanted selected items can be permanently deleted. {selectedWorks.length} selected.
              </p>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" disabled={!selectedWorks.length || !!busy}
                  className="h-11 rounded-xl bg-[var(--accent)] px-2 text-sm font-bold text-[var(--on-accent)] disabled:opacity-35"
                  onClick={() => void moveToDefaults(selectedWorks.map((d) => d.id))}>
                  Put in the right folder
                </button>
                <button type="button" disabled={!selectedWorks.length || !!busy}
                  className="h-11 rounded-xl bg-[#fdecec] px-2 text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
                  onClick={() => void openEmptyTemp(selectedWorks.map((d) => d.id))}>
                  Permanently delete selected
                </button>
              </div>
              <div className="mt-2 flex gap-1.5">
                <input type="search" aria-label="Search Temporary folder management" value={query} placeholder="Search names or tags"
                  onChange={(e) => { setQuery(e.target.value); setSelected([]); }}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]" />
                {shown.length > 0 && (
                  <button type="button" className={`${btn} h-11 !bg-[var(--surface)]`}
                    onClick={() => setSelected(selected.length === shown.length ? [] : shown.map((d) => d.id))}>
                    {selected.length === shown.length ? "Clear selection" : "Select all temporary content"}
                  </button>
                )}
              </div>
              {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
              {error && !modal && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
              {p.notice && <p role="status" className="mt-2 text-sm font-semibold">{p.notice}</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-safe">
              <p className="py-1 text-sm font-bold text-[var(--dim)]">{shown.length} temporary items</p>
              {shown.length === 0
                ? <p className="py-10 text-center text-sm text-[var(--dim)]">{searching ? "No matching content in the Temporary folder." : "The Temporary folder has no content now."}</p>
                : <div className="space-y-1.5 pb-4">{shown.map(tempManageItem)}</div>}
            </div>
          </div>
        </div>
      )}

      {modal?.kind === "create" && (
        <ModalBox title={modal.parentId == null ? "New folder" : "New subfolder"} onClose={() => setModal(null)}>
          <label className="block text-sm font-bold" htmlFor="asset-folder-name">
            {modal.parentId == null ? "Folder name, such as a game name" : "Subfolder name"}
          </label>
          <input id="asset-folder-name" {...FIELDS.createFolder.name} value={folderName} autoFocus
            placeholder={modal.parentId == null ? "For example: Forest Adventure" : "For example: Hero"}
            onChange={(e) => setFolderName(e.target.value)}
            className="mt-1.5 h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
          {modal.parentId == null && (
            <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={withExamples} className="h-5 w-5"
                onChange={(e) => setWithExamples(e.target.checked)} />
              Also create Characters, Items, Monsters and Scenes subfolders
            </label>
          )}
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">Your folders are kept permanently by default; Folder settings can later change them to 7 days, 30 days and so on. Subfolders can contain more folders.</p>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          <button type="button" disabled={!!busy}
            className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            onClick={() => {
              if (!folderName.trim()) { setError("Name the folder first."); return; }
              void act("Creating folder…", async () => {
                const r = await api.createFolder({
                  name: folderName.trim(), parentId: modal.parentId,
                  withExamples: modal.parentId == null && withExamples,
                });
                setModal(null);
                go({ kind: "folder", id: r.folder.id });
                p.onNotice(`“${r.folder.name}” created and kept permanently`);
              });
            }}>Create</button>
        </ModalBox>
      )}

      {modal?.kind === "destination" && (() => {
        const verb = modal.op === "copy" ? "Copy" : "Move";
        const folder = modal.folderId == null ? null : folderMap.get(modal.folderId);
        // A folder goes to the top level or into another folder — never
        // into the Temporary folder, Unfiled, itself or its own subfolders.
        const excluded = new Set(modal.folderId == null ? [] : descendantIds(modal.folderId));
        const choices = modal.folderId == null
          ? destinations
          : [
              { id: null, label: "Top level", depth: 0, note: "Inside All" },
              ...destinations.filter((d) => d.id != null && d.id !== temp?.id && !excluded.has(d.id)),
            ];
        return (
          <ModalBox
            title={folder ? `${verb} whole “${folder.name}” to` : `${verb} ${modal.ids.length} works to`}
            onClose={() => setModal(null)}>
            <p className="mb-2 text-xs leading-5 text-[var(--dim)]">
              {folder
                ? `${verb} it with subfolders and all content. If the destination has a same-named subfolder, content is merged into it; `
                : modal.op === "copy" ? "The original stays put and an independent copy goes to the destination. " : ""}
              Duplicate file names are asked about one by one.
            </p>
            <div className="space-y-1">
              {choices.map((d) => (
                <button key={d.id ?? "root"} type="button" disabled={!!busy}
                  aria-label={`${verb} to ${d.label}`}
                  style={{ paddingLeft: `${12 + d.depth * 18}px` }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-xl bg-[var(--bg)] pr-3 text-left"
                  onClick={() => void (modal.folderId == null
                    ? startWorksTransfer(modal.op, modal.ids, d.id)
                    : startFolderTransfer(modal.op, modal.folderId, d.id))}>
                  <FolderIcon temp={d.id == null || folderMap.get(d.id)?.kind === "temp"} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">{d.label}</span>
                  <span className="shrink-0 text-[11px] text-[var(--dim)]">{d.note}</span>
                </button>
              ))}
            </div>
            {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
            {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          </ModalBox>
        );
      })()}

      {pending && (() => {
        const verb = pending.op === "copy" ? "Copy" : "Move";
        const conflicts = pending.kind === "works" ? pending.conflicts : pending.plan.conflicts;
        const current = conflicts[pending.index];
        if (!current) return null;
        const where = pending.kind === "folder" ? pending.plan.conflicts[pending.index]?.where : undefined;
        const more = pending.index + 1 < conflicts.length;
        const source = p.drawings.find((d) => d.id === current.id);
        return (
          <div className="fixed inset-0 z-30 flex items-center bg-black/45 px-4" role="alertdialog" aria-label="Destination has a duplicate file name">
            <div className="mx-auto w-full max-w-md rounded-3xl bg-[var(--surface)] px-4 py-4 text-[var(--text)]">
              <h2 className="text-lg font-bold">
                Destination has a duplicate file name
                {conflicts.length > 1 && (
                  <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{pending.index + 1} / {conflicts.length}</span>
                )}
              </h2>
              <p className="mt-2 break-all text-base font-bold leading-6">“{current.title}”</p>
              <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
                {pending.kind === "folder"
                  ? `The destination has a same-named folder and content will merge into it; during the merge, “${where ?? pending.plan.title}”`
                  : `“${pending.destLabel}”`}
                 already has{current.conflict_count > 1 ? ` ${current.conflict_count}` : " one"} file with the same name
                {source ? ` (the one to ${verb.toLowerCase()} is ${workLabel(source)})` : ""}. Replace it?
                The replaced old file goes to the Temporary folder, {trashDaysText(temp?.retention_days ?? 7)}.
              </p>
              {more && (
                <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" aria-label="Handle later duplicate names the same way" checked={applyAll} className="h-5 w-5 shrink-0"
                    onChange={(e) => setApplyAll(e.target.checked)} />
                  Handle later duplicate names the same way ({conflicts.length - pending.index - 1} remaining)
                </label>
              )}
              {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
              {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
              <div className="mt-4 grid grid-cols-2 gap-1.5">
                <button type="button" disabled={!!busy} onClick={() => chooseConflict("skip")}
                  className={`${btn} h-12 !text-sm`}>Do not replace; skip this one</button>
                <button type="button" disabled={!!busy} onClick={() => chooseConflict("replace")}
                  className="h-12 rounded-xl bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50">
                  Replace this one
                </button>
              </div>
              <button type="button" disabled={!!busy} className={`${btn} mt-1.5 h-10 w-full`}
                onClick={() => { setPending(null); p.onNotice(`This ${verb.toLowerCase()} was cancelled; nothing changed`); }}>
                Cancel whole {verb}
              </button>
            </div>
          </div>
        );
      })()}

      {modal?.kind === "tags" && (
        <ModalBox title={modal.bulk ? `Add tags to ${modal.ids.length} works` : "tag"} onClose={() => setModal(null)}>
          <div className="flex flex-wrap gap-1.5">
            {[...new Set([...PRESET_TAGS, ...allTags, ...tagDraft])].map((t) => (
              <button key={t} type="button" aria-pressed={tagDraft.includes(t)} className={chip(tagDraft.includes(t))}
                onClick={() => setTagDraft(tagDraft.includes(t) ? tagDraft.filter((x) => x !== t) : [...tagDraft, t])}>{t}</button>
            ))}
          </div>
          <div className="mt-3 flex gap-1.5">
            <input aria-label="Custom tag" value={customTag} placeholder="Your own tag, such as: Level 1"
              onChange={(e) => setCustomTag(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
            <button type="button" className={`${btn} h-11 px-3.5`} onClick={() => {
              const t = customTag.trim();
              if (!t) { setError("Write a tag first."); return; }
              setTagDraft([...new Set([...tagDraft, t])]);
              setCustomTag("");
              setError("");
            }}>Add</button>
          </div>
          {modal.bulk && <p className="mt-2 text-xs text-[var(--dim)]">Bulk tagging adds to existing tags without removing them.</p>}
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          <button type="button" disabled={!!busy}
            className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            onClick={() => {
              if (modal.bulk && !tagDraft.length) { setError("Choose a tag or write your own first."); return; }
              void act("Saving tags…", async () => {
                await api.setDrawingTags({ ids: modal.ids, tags: tagDraft, mode: modal.bulk ? "add" : "replace" });
                setModal(null);
                p.onNotice("Tags saved");
              });
            }}>Save tags</button>
        </ModalBox>
      )}

      {modal?.kind === "work" && modalWork && (
        <ModalBox title={modalWork.title} onClose={() => setModal(null)}>
          <p className="text-sm text-[var(--dim)]">
            {workLabel(modalWork)} · {formatBytes(bytesOf(modalWork.id))} · {folderPathNames(modalWork).join(" / ")}
            {retentionInfo(modalWork)
              ? <> · <span className={retentionInfo(modalWork)?.urgent ? "font-bold text-[#c62f2f] dark:text-[#ff8a8a]" : ""}>{retentionLine(modalWork)}</span></>
              : " · not automatically deleted"}
          </p>
          {modalWork.tags.length > 0 && <p className="mt-1 text-sm">Tags: {modalWork.tags.join(", ")}</p>}
          {modalWork.trashed_at && (
            <p className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm leading-6">
              This is in the Temporary folder trash with its content unchanged. Restore and open it, move it to another folder, or favourite it to restore it; if left there, it is really deleted only when the period ends.
            </p>
          )}
          <label className="mt-3 block text-sm font-bold" htmlFor="asset-work-name">name</label>
          <div className="mt-1.5 flex gap-1.5">
            <input id="asset-work-name" {...FIELDS.renameDrawing.title} value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
            <button type="button" className={`${btn} h-11 px-3.5`} disabled={!!busy} onClick={() => {
              if (!renameInput.trim()) { setError("Name cannot be empty."); return; }
              void act("Renaming…", async () => {
                await p.beforeChange();
                const r = await api.renameDrawing({ id: modalWork.id, title: renameInput.trim() });
                p.onRenamed(modalWork.id, r.title);
                p.onNotice(`Renamed: ${r.title}`);
              });
            }}>Rename</button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]"
              onClick={() => { setModal(null); p.onOpen(modalWork); }}>{modalWork.trashed_at ? "Restore and open" : "Open"}</button>
            {modalWork.trashed_at && (
              <button type="button" className={`${btn} h-11`} disabled={!!busy}
                onClick={() => void restore([modalWork.id])}>Restore without opening</button>
            )}
            <button type="button" className={`${btn} h-11`} disabled={!!busy}
              onClick={() => void downloadOne(modalWork)}>Download</button>
            <button type="button" className={`${btn} h-11`} disabled={!!busy} onClick={() => void act("Saving favourite…", async () => {
              await api.setFavorite({ id: modalWork.id, favorite: !modalWork.favorite });
              p.onNotice(modalWork.favorite ? "Favourite removed; the folder retention now applies" : modalWork.trashed_at ? "Favourited and restored from trash; not automatically deleted" : "Favourited; not automatically deleted");
            })}>{modalWork.favorite ? "Remove favourite" : "Favourite and keep"}</button>
            <button type="button" className={`${btn} h-11`} onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: [modalWork.id], folderId: null }); }}>Copy to folder</button>
            <button type="button" className={`${btn} h-11`} onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: [modalWork.id], folderId: null }); }}>{modalWork.folder_id === temp?.id ? "Move to another folder" : "Move to folder"}</button>
            <button type="button" className={`${btn} h-11`} onClick={() => openTags([modalWork.id], false)}>Edit tags</button>
            {(modalWork.imageUrl || modalWork.video?.url) && (
              <button type="button" className={`${btn} h-11`} onClick={() => { setModal(null); p.onView(modalWork); }}>
                {modalWork.mode === "video" ? "Play video" : "View large image"}
              </button>
            )}
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            Downloads use formats by type: Sketch PNG and SVG; Pixel 2D PNG and GIF; Pixel 3D and 3D GLB, OBJ, STL and 3MF, all with editable JSON. Photos, AI images, video and audio are original files.
          </p>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {modalWork.trashed_at ? (confirm === "forever" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("Deleting forever…", async () => {
                await p.beforeChange();
                await api.deleteForever({ id: modalWork.id });
                p.onDeleted([modalWork.id]);
                setSelected(selected.filter((id) => id !== modalWork.id));
                setModal(null);
                p.onNotice(`“${modalWork.title}” deleted forever and cannot be restored`);
              })}>Delete forever now; cannot be restored</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("forever")}>Delete forever without waiting</button>
          )) : confirm === "work" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("Deleting…", async () => {
                await p.beforeChange();
                const r = await api.deleteDrawing({ id: modalWork.id });
                p.onDeleted([modalWork.id]);
                setSelected(selected.filter((id) => id !== modalWork.id));
                setModal(null);
                p.onNotice(`“${modalWork.title}” deleted to the Temporary folder (trash) and can be restored; ${trashDaysText(r.retention_days)}`);
              })}>Delete to trash{modalWork.favorite ? " (this is a favourite)" : ""}</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("work")}>Delete this work</button>
          )}
        </ModalBox>
      )}

      {modal?.kind === "folder" && modalFolder && (
        <ModalBox title={modalFolder.name} onClose={() => setModal(null)}>
          <p className="text-sm text-[var(--dim)]">
            {modalFolder.kind === "temp" ? "Built in · trash: new work starts here and deleted work waits here for restoration" : modalFolder.kind === "default" ? `Default folder · matches the “${modalFolder.name}” tab; cannot be renamed or deleted` : pathOf(modalFolder.id).map((f) => f.name).join(" / ")}
            {" · "}{worksIn(modalFolder.id).length}  works
          </p>
          {modalFolder.kind === "project" && (
            <>
              <label className="mt-3 block text-sm font-bold" htmlFor="asset-folder-rename">name</label>
              <div className="mt-1.5 flex gap-1.5">
                <input id="asset-folder-rename" {...FIELDS.renameFolder.name} value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
                <button type="button" className={`${btn} h-11 px-3.5`} disabled={!!busy} onClick={() => {
                  if (!renameInput.trim()) { setError("Name cannot be empty."); return; }
                  void act("Renaming…", async () => {
                    await api.renameFolder({ id: modalFolder.id, name: renameInput.trim() });
                    p.onNotice("Folder renamed");
                  });
                }}>Rename</button>
              </div>
            </>
          )}
          <h3 className="mt-4 text-sm font-bold">Whole folder</h3>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
              onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: [], folderId: modalFolder.id }); }}>
              Copy whole folder to…
            </button>
            {modalFolder.kind === "project" ? (
              <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
                onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: [], folderId: modalFolder.id }); }}>
                Move whole folder to…
              </button>
            ) : (
              <p className="flex items-center text-xs leading-5 text-[var(--dim)]">
                {modalFolder.kind === "temp" ? "The Temporary folder is built in and cannot be moved or deleted" : "Default folders match tabs and cannot be moved or deleted"}
              </p>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            Choose a destination first for the folder, subfolders and all content. A copy is independent and the original stays put; same-named destination subfolders are merged, with duplicate files asked about one by one.
          </p>
          <h3 className="mt-4 text-sm font-bold">Retention (this folder’s property)</h3>
          {modalFolder.kind === "default" ? (
            <p className="mt-1.5 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold">Kept permanently, not automatically deleted.</p>
          ) : (<>
          <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Retention">
            {([[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "Permanent"]] as const).map(([days, label]) => (
              <button key={days} type="button" aria-pressed={modalFolder.retention_days === days}
                className={chip(modalFolder.retention_days === days)} disabled={!!busy}
                onClick={() => void act("Saving retention…", async () => {
                  await api.setFolderRetention({ id: modalFolder.id, days });
                  p.onNotice(`“${modalFolder.name}” is now ${retentionLabel(days)}; favourites are still not deleted`);
                })}>{label}</button>
            ))}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            Work directly in this folder is automatically deleted after the period: never-deleted work counts from last modification (favourites and open work are exempt), while deleted Temporary folder trash counts from deletion, favourites included, and is really deleted only if not restored or moved out. Subfolders have their own periods.
          </p>
          </>)}
          <button type="button" className="mt-3 h-11 w-full rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
            onClick={() => void downloadFolder(modalFolder)}>Download whole folder (keep structure)</button>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {modalFolder.kind === "project" && (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#fdecec] text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
              onClick={() => void act("Deleting whole folder…", async () => {
                await p.beforeChange();
                const inside = location.kind === "folder" && descendantIds(modalFolder.id).includes(location.id);
                const r = await api.deleteFolderWithContents({ id: modalFolder.id });
                p.onDeleted(r.deleted_ids);
                setSelected([]);
                setModal(null);
                if (inside) go(modalFolder.parent_id == null ? { kind: "all" } : { kind: "folder", id: modalFolder.parent_id });
                p.onNotice(`“${modalFolder.name}” and its subfolders were deleted; ${r.deleted_ids.length} items inside went to the Temporary folder, ${trashDaysText(r.retention_days)}`);
              })}>
              Delete whole folder (with content)
            </button>
          )}
          {modalFolder.kind === "project" && (confirm === "folder" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("Deleting folder…", async () => {
                await api.deleteFolder({ id: modalFolder.id });
                setModal(null);
                go(modalFolder.parent_id == null ? { kind: "all" } : { kind: "folder", id: modalFolder.parent_id });
                p.onNotice("Folder deleted; work and subfolders moved up one level, nothing lost");
              })}>Really delete folder; move work up</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("folder")}>Delete this folder</button>
          ))}
        </ModalBox>
      )}
      {modal?.kind === "emptyTemp" && emptyPreview && (
        <ModalBox title={modal.selective ? "Permanently delete selected temporary content" : "Clear Temporary folder contents"} onClose={() => { setModal(null); setEmptyPreview(null); }}>
          {emptyPreview.delete_count > 0 ? (
            <>
              <p className="text-base font-bold leading-7">
                {emptyPreview.delete_count} items will be permanently deleted, freeing about {formatBytes(emptyPreview.bytes)}. They cannot be restored.
              </p>
              <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
                {emptyPreview.trashed_count} were already deleted and {emptyPreview.ordinary_count} are temporary content not deleted
                {emptyPreview.favorite_count > 0 ? `; ${emptyPreview.favorite_count} favourites inside will also be permanently deleted` : ""}.
                Other folders and Unfiled stay put{modal.selective ? ", as does unticked temporary content" : ", and new content arriving after confirmation will not be deleted this time"}.
                {emptyPreview.unavailable_count > 0 ? `Another ${emptyPreview.unavailable_count} items are no longer in the Temporary folder and stay put.` : ""}
              </p>
            </>
          ) : (
            <p className="text-base font-bold leading-7">{modal.selective ? "None of the selected content can be safely permanently deleted now." : "No temporary content can be safely cleared now."}</p>
          )}
          {(emptyPreview.kept_open_count > 0 || emptyPreview.kept_referenced_count > 0) && (
            <p className="mt-3 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm leading-6">
              {modal.selective ? "Among the selection, " : "In the Temporary folder, "}{emptyPreview.kept_open_count + emptyPreview.kept_referenced_count} items will remain: 
              {emptyPreview.kept_open_count > 0 ? `${emptyPreview.kept_open_count} open, in use or processing` : ""}
              {emptyPreview.kept_open_count > 0 && emptyPreview.kept_referenced_count > 0 ? "; " : ""}
              {emptyPreview.kept_referenced_count > 0 ? `${emptyPreview.kept_referenced_count} originals referenced by kept work or its undo records` : ""}.
              This will not clear the current canvas or leave project work missing images; clear again when they are no longer in use.
            </p>
          )}
          {!modal.selective && (
            <button type="button" className={`${btn} mt-3 h-11 w-full !text-sm`} disabled={!!busy} onClick={manageTemp}>
              Manage Temporary folder contents
            </button>
          )}
          {busy && <p role="status" className="mt-3 text-sm font-bold">{busy}</p>}
          {error && <p role="alert" className="mt-3 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {emptyPreview.delete_count > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-1.5">
              <button type="button" className={`${btn} h-12 !text-sm`} disabled={!!busy}
                onClick={() => { setModal(null); setEmptyPreview(null); }}>Cancel</button>
              <button type="button" className="h-12 rounded-xl bg-[#e23b3b] px-3 text-sm font-bold text-white disabled:opacity-50"
                disabled={!!busy} onClick={() => void emptyTemp()}>
                {modal.selective ? "Confirmdelete permanently" : "Confirmallclear"} {emptyPreview.delete_count} items
              </button>
            </div>
          ) : (
            <button type="button" className={`${btn} mt-4 h-12 w-full !text-sm`}
              onClick={() => { setModal(null); setEmptyPreview(null); }}>Got it</button>
          )}
        </ModalBox>
      )}
    </div>
  );
}
