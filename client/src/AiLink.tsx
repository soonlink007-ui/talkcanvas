// AI Image and Sketch one-way link switch: a prompt cannot be recovered from strokes, so
// content only ever travels AI Image → Sketch. Off by default, one board-wide
// switch on the server, with the state written out in words as well as
// the track position. The picture goes into the layer chosen here —
// Background at the very bottom by default. No popup, and only the chosen
// layer changes: just its old content is filed in the Temporary folder,
// every other layer — Background included — stays in the original work.
import { LinkLayerSelect, type SketchLayerOption } from "./PhotoLink";

export function AiLinkPanel({ on, busy, message, layers, layerId, onToggle, onLayerChange }: {
  on: boolean;
  busy: boolean;
  message: string;
  layers: SketchLayerOption[];
  layerId: string | null;
  onToggle: () => void;
  onLayerChange: (layerId: string | null) => void;
}) {
  return (
    <div className="mt-3 rounded-2xl bg-[var(--bg)] p-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-bold">
          AI Image and Sketch one-way link
          <span className={`ml-2 ${on ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
            {on ? "On" : "Off (default)"}
          </span>
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="AI Image and Sketch one-way link"
          title={on
            ? "One-way link on: AI Image goes straight to the selected Sketch layer, with old content filed in the Temporary folder first"
            : "One-way link off (default): generating or choosing AI history never changes Sketch"}
          disabled={busy}
          onClick={onToggle}
          className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-[var(--surface)] px-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
        >
          <span>{busy ? "…" : on ? "On" : "Off"}</span>
          <span
            aria-hidden="true"
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
          >
            <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[24px]" : "left-1"}`} />
          </span>
        </button>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        {on
          ? "When on, the current AI image, newly generated images and any history item you choose go straight to the Sketch layer selected below (Background at the very bottom by default), with no confirmation popup. Linking replaces only that layer; every other layer, including Background, stays untouched. If the selected layer had content, only that layer's old content is put in the Temporary folder, not the whole sketch. It can be found there for 7 days by default; move it to another folder or favourite it to keep it longer. This lets you place an AI image above the Background. Changes in Sketch never flow back into the AI image, prompt or generation history."
          : "Because an AI image has a prompt and strokes cannot turn back into a prompt, linking only runs AI Image → Sketch. When off, generating or choosing history never changes Sketch. You can still tap “Put on board and keep drawing” or “Translucent tracing” to send it to the layer selected below (Background at the very bottom by default), with no popup: only that layer changes, every other layer including Background stays untouched, and only that layer's old content goes to the Temporary folder, so an AI image can sit above the Background."}
      </p>
      <p className="mt-1.5 text-sm font-semibold leading-6">
        Sketch linking is either Photos or AI Image, and both switches are off by default. While off, generating and choosing history in AI Image never changes Sketch. Turning this on automatically turns off the photo link if it was on.
      </p>
      <LinkLayerSelect
        kind="AI Image"
        layers={layers}
        layerId={layerId}
        busy={busy}
        onChange={onLayerChange}
        fieldClass="bg-[var(--surface)]"
      />
      {message && <p role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6">{message}</p>}
    </div>
  );
}
