// History: one interface every creation area jumps to from the same
// bottom-bar button (Full screen used to sit there). The one thing it has to make
// plain is where each work lives: the Temporary folder, whose contents are
// deleted automatically when their time runs out, or another folder.
// Tapping a work opens it back in its own area — including a before linking sketch
// or something deleted into the bin, which is how it is picked back.
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import type { AssetDrawing } from "./AssetManager";

type Storage = ApiResponse<typeof api, "getStorage">;
const TYPES: Record<string, string> = {
  sketch: "Sketch", pixel: "Pixel 2D", three: "3D", pixel3d: "Pixel 3D",
  image: "AI Image", photo: "photo", liveframe: "live frame", video: "video", audio: "audio",
};
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const leftText = (expiresAt: string | null | undefined) => {
  if (!expiresAt) return "Not automatically deleted";
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "Expired; the next cleanup will delete it";
  const hours = Math.ceil(ms / 3_600_000);
  return hours < 24 ? `${hours} hours until automatic deletion` : `${Math.ceil(hours / 24)} days until automatic deletion`;
};

export function HistoryPanel({ drawings, storage, onOpen, onGoAssets, fromLabel, onBack }: {
  drawings: AssetDrawing[];
  storage: Storage | undefined;
  onOpen: (d: AssetDrawing) => void;
  onGoAssets: () => void;
  /** The canvas area this was opened from; Back goes straight back there. */
  fromLabel: string;
  onBack: () => void;
}) {
  const foldersQuery = useQuery({ queryKey: ["folders"], queryFn: () => api.listFolders({}), refetchInterval: 15000 });
  const folders = foldersQuery.data?.folders ?? [];
  const temp = folders.find((f) => f.kind === "temp");
  const folderName = (id: number | null) => id == null ? "Unfiled" : folders.find((f) => f.id === id)?.name ?? "folder";
  const expires = new Map((storage?.items ?? []).map((i) => [i.id, i.expires_at]));
  const inTemp = temp ? drawings.filter((d) => d.folder_id === temp.id) : [];
  const elsewhere = temp ? drawings.filter((d) => d.folder_id !== temp.id) : drawings;

  const row = (d: AssetDrawing, temporary: boolean) => (
    <button
      key={d.id}
      type="button"
      aria-label={`Open ${d.title}`}
      onClick={() => onOpen(d)}
      className="flex w-full items-center gap-3 rounded-2xl bg-[var(--surface)] p-2.5 text-left"
    >
      {d.imageUrl
        ? <img src={d.imageUrl} alt="" className={`h-14 w-14 shrink-0 rounded-lg bg-white object-cover ${d.trashed_at ? "opacity-50" : ""}`} />
        : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-xs font-bold text-[var(--dim)]">{d.mode === "voicepack" ? "Voice pack" : TYPES[d.asset_type] ?? d.asset_type}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold">{d.favorite ? "★ " : ""}{d.title}</span>
        <span className="mt-0.5 block text-xs text-[var(--dim)]">
          {d.mode === "voicepack" ? "Voice pack" : TYPES[d.asset_type] ?? d.asset_type} · {when(d.updated_at)}
          {d.trashed_at ? " · Deleted; open to restore" : ""}
        </span>
        <span className={`mt-0.5 block text-xs font-semibold ${temporary && expires.get(d.id) ? "text-[#c62f2f] dark:text-[#ff8a8a]" : "text-[var(--dim)]"}`}>
          {temporary
            ? leftText(expires.get(d.id))
            : `${folderName(d.folder_id)} · ${leftText(expires.get(d.id))}`}
        </span>
      </span>
    </button>
  );

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={`Back to ${fromLabel}`}
            onClick={onBack}
            className="h-10 shrink-0 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)]"
          >
            ‹ Back to {fromLabel}
          </button>
          <h2 className="min-w-0 flex-1 whitespace-nowrap text-lg font-bold">History</h2>
          <button type="button" onClick={onGoAssets} className="h-10 shrink-0 whitespace-nowrap rounded-xl bg-[var(--surface)] px-2 text-sm font-bold">
            Organise in Assets
          </button>
        </div>
        <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
          Sketch, Pixel 2D, 3D and Pixel 3D all have the same History button at the right of the bottom bar. There are two piles here:
          above are items in the Temporary folder, automatically deleted when they expire (things kept before linking or resetting, items deleted to trash, and casual photos are all here; open one to choose it back and continue);
          below are items in other folders and Unfiled. Folders you create are kept permanently by default. To keep something temporary, move it to another folder or favourite it in Assets.
        </p>

        <h3 className="mt-4 text-base font-bold">
          Temporary folder · deleted on expiry
          <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{inTemp.length} items{temp && temp.retention_days > 0 ? ` · kept ${temp.retention_days} days` : ""}</span>
        </h3>
        <div className="mt-2 space-y-2">
          {inTemp.length ? inTemp.map((d) => row(d, true))
            : <p className="rounded-2xl bg-[var(--surface)] p-3 text-sm text-[var(--dim)]">The Temporary folder is empty.</p>}
        </div>

        <h3 className="mt-5 text-base font-bold">
          Other folders
          <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{elsewhere.length} items</span>
        </h3>
        <div className="mt-2 space-y-2 pb-4">
          {elsewhere.length ? elsewhere.map((d) => row(d, false))
            : <p className="rounded-2xl bg-[var(--surface)] p-3 text-sm text-[var(--dim)]">No work is in other folders yet. Create a project folder in Assets and move things you want to keep there.</p>}
        </div>
      </div>
    </div>
  );
}
