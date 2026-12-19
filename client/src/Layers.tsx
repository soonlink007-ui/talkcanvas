// The one layer experience shared by Sketch and Pixel 2D: a small button that
// always names the current layer, and a list where the top layer is shown
// first — exactly the way the picture stacks up on the canvas.
import { useEffect, useState } from "react";

export type LayerRow = {
  id: string;
  name: string;
  visible: boolean;
  thumb: string | null;
  badge?: string;
};

function LayersIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-[17px] w-[17px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z" />
      <path d="M3 12.5l9 4.5 9-4.5" />
      <path d="M3 17l9 4.5 9-4.5" />
    </svg>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
      {!visible && <path d="M4 4l16 16" />}
    </svg>
  );
}

/** Small toolbar button: “Layer · current layer name”, so the current layer is never a guess. */
export function LayerButton({
  name,
  onClick,
  className = "",
}: {
  name: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={`Layers, current is ${name}`}
      onClick={onClick}
      className={`flex min-w-0 items-center justify-center gap-1 rounded-xl bg-[var(--bg)] px-2 text-xs font-bold text-[var(--text)] ${className}`}
    >
      <LayersIcon />
      <span className="min-w-0 truncate">Layer · {name}</span>
    </button>
  );
}

export function LayerPanel(p: {
  /** Bottom layer first, the way the document stores them. */
  layers: LayerRow[];
  currentId: string;
  maxLayers: number;
  note: string;
  currentNote?: string;
  thumbClass?: string;
  opacity?: number;
  onSelect: (id: string) => void;
  onToggleVisible: (id: string) => void;
  onAdd: () => void;
  onDelete: () => void;
  onMove: (dir: 1 | -1) => void;
  onRename: (name: string) => void;
  onOpacity?: (opacity: number) => void;
}) {
  const index = p.layers.findIndex((l) => l.id === p.currentId);
  const current = p.layers[index] ?? p.layers[p.layers.length - 1];
  const [nameInput, setNameInput] = useState(current?.name ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setNameInput(current?.name ?? "");
    setConfirmDelete(false);
    // Only a different layer resets the box; typing must never be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.currentId]);

  const btn = "h-10 rounded-lg bg-[var(--bg)] px-2 text-sm font-bold text-[var(--text)] disabled:opacity-35";

  return (
    <div>
      <p className="text-sm leading-6 text-[var(--dim)]">{p.note}</p>

      <div className="mt-3 space-y-1.5" aria-label="Layer list, top layer first">
        {[...p.layers].reverse().map((layer) => {
          const isCurrent = layer.id === p.currentId;
          return (
            <div
              key={layer.id}
              className={`flex items-center gap-1.5 rounded-xl border-2 p-1.5 ${
                isCurrent ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"
              }`}
            >
              <button
                type="button"
                aria-label={`selected layer ${layer.name}`}
                aria-pressed={isCurrent}
                onClick={() => p.onSelect(layer.id)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                {layer.thumb ? (
                  <img
                    src={layer.thumb}
                    alt=""
                    className={`${p.thumbClass ?? "h-12 w-9"} shrink-0 rounded-md border border-[var(--border)] bg-white object-contain ${layer.visible ? "" : "opacity-35"}`}
                  />
                ) : (
                  <span className={`${p.thumbClass ?? "h-12 w-9"} shrink-0 rounded-md border border-[var(--border)] bg-white`} aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">
                    {layer.name}
                    {layer.badge ? <span className="ml-1.5 text-xs font-semibold text-[var(--dim)]">{layer.badge}</span> : null}
                  </span>
                  <span className={`block text-xs ${isCurrent ? "font-bold text-[var(--accent)]" : "text-[var(--dim)]"}`}>
                    {isCurrent ? "Current layer · brush, eraser and clear affect only this layer" : layer.visible ? "Tap to select this layer" : "Hidden; its data is still here"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-label={`${layer.visible ? "Hide " : "Show "}Layer ${layer.name}`}
                aria-pressed={layer.visible}
                onClick={() => p.onToggleVisible(layer.id)}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] ${layer.visible ? "text-[var(--text)]" : "text-[var(--dim)]"}`}
              >
                <EyeIcon visible={layer.visible} />
              </button>
            </div>
          );
        })}
      </div>

      {p.currentNote && <p className="mt-2.5 text-xs leading-5 text-[var(--dim)]">{p.currentNote}</p>}

      <div className="mt-3 grid grid-cols-4 gap-1.5">
        <button
          type="button"
          className="h-10 rounded-lg bg-[var(--accent)] px-1 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40"
          disabled={p.layers.length >= p.maxLayers}
          onClick={p.onAdd}
        >
          Add layer
        </button>
        <button type="button" className={btn} disabled={index >= p.layers.length - 1} onClick={() => p.onMove(1)}>
          Move up
        </button>
        <button type="button" className={btn} disabled={index <= 0} onClick={() => p.onMove(-1)}>
          Move down
        </button>
        <button
          type="button"
          className={btn}
          disabled={p.layers.length <= 1}
          onClick={() => setConfirmDelete(true)}
        >
          DeleteLayer
        </button>
      </div>
      {p.layers.length >= p.maxLayers && (
        <p className="mt-1.5 text-xs text-[var(--dim)]">At most {p.maxLayers}  layers, so the phone stays responsive.</p>
      )}
      {confirmDelete && current && (
        <div className="mt-2 flex gap-1.5">
          <button
            type="button"
            className="h-10 min-w-0 flex-1 truncate rounded-lg bg-[#e23b3b] px-2 text-sm font-bold text-white"
            onClick={() => { setConfirmDelete(false); p.onDelete(); }}
          >
            Really delete layer “{current.name}”
          </button>
          <button type="button" className={`${btn} shrink-0 px-3`} onClick={() => setConfirmDelete(false)}>
            Keep it
          </button>
        </div>
      )}

      {p.opacity != null && p.onOpacity && (
        <div className="mt-3 flex items-center gap-2.5">
          <label htmlFor="layer-opacity" className="shrink-0 text-sm font-semibold text-[var(--dim)]">
            Current layer opacity {Math.round(p.opacity * 100)}%
          </label>
          <input
            id="layer-opacity"
            aria-label="Current layer opacity"
            type="range"
            min={10}
            max={100}
            step={5}
            value={Math.round(p.opacity * 100)}
            onChange={(e) => p.onOpacity?.(Number(e.target.value) / 100)}
            className="min-w-0 flex-1 accent-[var(--accent)]"
          />
        </div>
      )}

      <div className="mt-3 flex gap-1.5">
        <input
          aria-label="currentLayername"
          value={nameInput}
          maxLength={24}
          onChange={(e) => setNameInput(e.target.value)}
          placeholder="Name the current layer"
          className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
        />
        <button
          type="button"
          className={`${btn} shrink-0 px-3`}
          disabled={!nameInput.trim() || nameInput.trim() === current?.name}
          onClick={() => p.onRename(nameInput.trim())}
        >
          Rename
        </button>
      </div>
    </div>
  );
}
