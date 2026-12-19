// Photos and Sketch link switch: one board-wide switch, off by default, shown only
// in Photos as a full row — no linkage switch lives in Sketch itself (the AI
// one is only in AI Image, and the two are mutually exclusive). It used
// to be hidden — a Background layer pointed at the photo itself, so editing the
// photo changed the sketch under it, usually only visible after a reopen.
// Now the state is written out in words as well as the track position, so
// nobody has to guess whether a photo operation will touch the drawing.

export type SketchLayerOption = { id: string; name: string };

/** The layer choice beside a linkage switch, shared by Photos and AI Image.
 *  Empty is the default Background at the very bottom; the rest are the layers
 *  of the sketch open now, bottom to top. A saved id that sketch no
 *  longer has reads as Background, exactly what the server does with it. */
export function LinkLayerSelect({ kind, layers, layerId, busy, onChange, fieldClass }: {
  kind: "photo" | "AI Image";
  layers: SketchLayerOption[];
  layerId: string | null;
  busy: boolean;
  onChange: (layerId: string | null) => void;
  fieldClass: string;
}) {
  const value = layerId && layers.some((l) => l.id === layerId) ? layerId : "";
  const label = `${kind === "photo" ? "Photo" : kind} link layer in Sketch`;
  return (
    <div className="mt-3">
      <label className="block text-sm font-bold" htmlFor={kind === "photo" ? "photo-link-layer" : "ai-link-layer"}>
        {label}
      </label>
      <select
        id={kind === "photo" ? "photo-link-layer" : "ai-link-layer"}
        aria-label={label}
        value={value}
        disabled={busy}
        onChange={(e) => onChange(e.target.value || null)}
        className={`mt-1.5 h-11 w-full rounded-xl border border-[var(--border)] px-3 text-base font-semibold text-[var(--text)] disabled:opacity-50 ${fieldClass}`}
      >
        <option value="">Background (very bottom, default)</option>
        {layers.map((layer, i) => (
          <option key={layer.id} value={layer.id}>
            Layer {i + 1}{i === 0 ? " (very bottom)" : i === layers.length - 1 ? " (very top)" : ""} · {layer.name}
          </option>
        ))}
      </select>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        The default is Background, the very bottom layer; you can also choose another existing layer in the current sketch. Linking replaces only the selected layer and leaves every other layer, including Background, untouched; tracing makes the selected layer translucent. No confirmation popup is needed: if the selected layer had content, only that layer's old content goes to the Temporary folder, not the whole sketch. It can be found there for 7 days by default, and Undo in the original work also goes back. This lets you place {kind} above the Background. If linking is on and you change this, the current {kind} is linked again at once using the new layer.
      </p>
    </div>
  );
}

function Track({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
    >
      <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[24px]" : "left-1"}`} />
    </span>
  );
}

/** The full row in Photos: state in words, what each side does, the layer
 *  the photo links into, and the way back to the history filed in the
 *  Temporary folder. */
export function PhotoLinkPanel({ on, busy, message, layers, layerId, onToggle, onLayerChange, onOpenTemp }: {
  on: boolean;
  busy: boolean;
  message: string;
  layers: SketchLayerOption[];
  layerId: string | null;
  onToggle: () => void;
  onLayerChange: (layerId: string | null) => void;
  onOpenTemp: () => void;
}) {
  return (
    <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-bold">
          Photos and Sketch link
          <span className={`ml-2 ${on ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
            {on ? "On" : "Off (default)"}
          </span>
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Photos and Sketch link"
          disabled={busy}
          onClick={onToggle}
          className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-[var(--bg)] px-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
        >
          <span>{busy ? "…" : on ? "On" : "Off"}</span>
          <Track on={on} />
        </button>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        {on
          ? "When on, newly taken, uploaded or opened photos and new versions edited by Muse go straight to the Sketch layer selected below (Background at the very bottom by default), with no confirmation popup. Linking replaces only that layer; every other layer, including Background, stays untouched. If the selected layer had content, only that layer's old content is put in the Temporary folder, not the whole sketch. It can be found there for 7 days by default; move it to another folder or favourite it to keep it longer. Editing the same photo already in the selected layer updates that layer while strokes stay put."
          : "When off, taking, uploading or editing photos never changes Sketch, and a photo already placed there stays as it was. To send a photo over, tap “Edit current photo in Sketch” or “Sketch tracing”; it goes to the layer selected below (Background at the very bottom by default), with no popup. Only that layer changes, every other layer including Background stays untouched, and only that layer's old content goes to the Temporary folder."}
      </p>
      <p className="mt-1.5 text-sm font-semibold leading-6">
        Sketch linking is either Photos or AI Image, and both switches are off by default. Turning on the photo link automatically turns off the AI Image one-way link if it was on; turning on the AI link likewise turns this one off.
      </p>
      <LinkLayerSelect
        kind="photo"
        layers={layers}
        layerId={layerId}
        busy={busy}
        onChange={onLayerChange}
        fieldClass="bg-[var(--bg)]"
      />
      {message && <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold leading-6">{message}</p>}
      <button
        type="button"
        onClick={onOpenTemp}
        className="mt-2 h-10 rounded-lg bg-[var(--bg)] px-3 text-sm font-bold text-[var(--text)]"
      >
        Choose it back from the Temporary folder
      </button>
    </div>
  );
}
