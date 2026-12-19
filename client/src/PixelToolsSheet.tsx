import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
activeFrame,
blankCells,
clonePixel,
pixelCellsCanvas,
pixelFrameCells,
syncPixel,
uid,
type PixelDoc,
} from "./drawing";
import {
PALETTES,
colorRamp,
outlinePixel,
transformPixel,
type DitherPattern,
type Symmetry,
type Transform,
} from "./pixelTools";

type Props = {
  doc: PixelDoc;
  color: string;
  symmetry: Symmetry;
  pixelPerfect: boolean;
  onion: boolean;
  ditherPattern: DitherPattern;
  onColor: (color: string) => void;
  onSymmetry: (v: Symmetry) => void;
  onPixelPerfect: (v: boolean) => void;
  onOnion: (v: boolean) => void;
  onDitherPattern: (v: DitherPattern) => void;
  onPickTool: (tool: "dither" | "replace") => void;
  onCommit: (doc: PixelDoc) => void;
  onChange: (doc: PixelDoc) => void;
  onExportGif: () => void;
  onNotice: (text: string) => void;
};

const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1 text-xs font-bold text-[var(--text)] disabled:opacity-35";
const activeBtn = "rounded-lg bg-[#1b2537] px-2.5 py-1 text-xs font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]";

function Group({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="border-t border-[var(--border)] py-1">
      <summary className="flex cursor-pointer items-center py-1.5 text-sm font-bold">{title}</summary>
      <div className="space-y-2 pb-2">{children}</div>
    </details>
  );
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" aria-pressed={value} className={value ? activeBtn : btn} onClick={() => onChange(!value)}>
      {label}{value ? " · On" : ""}
    </button>
  );
}

export function PixelToolsSheet(p: Props) {
  const [palette, setPalette] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [preview, setPreview] = useState(p.doc.frameIndex);
  const frame = activeFrame(p.doc);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setPreview((v) => (v + 1) % p.doc.frames.length), 180);
    return () => clearInterval(t);
  }, [playing, p.doc.frames.length]);

  const thumb = (index: number) =>
    pixelCellsCanvas(pixelFrameCells(p.doc, index), p.doc.size, Math.max(1, Math.round(256 / p.doc.size)), true).toDataURL();
  const tile = useMemo(
    () => pixelCellsCanvas(p.doc.cells, p.doc.size, Math.max(1, Math.round(256 / p.doc.size)), true).toDataURL(),
    [p.doc],
  );
  const ramp = colorRamp(p.color);

  const edit = (fn: (doc: PixelDoc) => void, commit = true) => {
    const next = clonePixel(p.doc);
    fn(next);
    (commit ? p.onCommit : p.onChange)(syncPixel(next));
  };

  return (
    <div>
      <Group title="Symmetry, lines and fill" open>
        <div className="flex flex-wrap gap-1.5">
          <Toggle label="Left-right symmetry" value={p.symmetry.x} onChange={(x) => p.onSymmetry({ ...p.symmetry, x })} />
          <Toggle label="Top-bottom symmetry" value={p.symmetry.y} onChange={(y) => p.onSymmetry({ ...p.symmetry, y })} />
          <Toggle label="Pixel perfect" value={p.pixelPerfect} onChange={p.onPixelPerfect} />
        </div>
        <p className="text-xs text-[var(--dim)]">Pixel perfect removes extra corners from diagonal lines; with symmetry on, draw one side and the other follows.</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-bold text-[var(--dim)]">Dither pattern</span>
          {([["dots", "Sparse"], ["checker", "Checker"], ["dense", "Dense"]] as [DitherPattern, string][]).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={p.ditherPattern === v} className={p.ditherPattern === v ? activeBtn : btn} onClick={() => p.onDitherPattern(v)}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={btn} onClick={() => p.onPickTool("dither")}>Dither fill</button>
          <button type="button" className={btn} onClick={() => p.onPickTool("replace")}>Replace colour</button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              p.onCommit(outlinePixel(p.doc, p.color));
              p.onNotice("Outlined the current layer in the current colour");
            }}
          >
            Outline
          </button>
        </div>
      </Group>

      <Group title="Palettes and shades">
        <div className="flex flex-wrap gap-1.5">
          {PALETTES.map((item, i) => (
            <button key={item.name} type="button" aria-pressed={palette === i} className={palette === i ? activeBtn : btn} onClick={() => setPalette(i)}>
              {item.name}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-8 gap-1.5">
          {(PALETTES[palette]?.colors ?? []).map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`${PALETTES[palette]?.name ?? ""}colour ${c}`}
              aria-pressed={p.color === c}
              className={`h-8 rounded-lg border border-[var(--border)] ${p.color === c ? "ring-2 ring-[#e4572e]" : ""}`}
              style={{ backgroundColor: c }}
              onClick={() => p.onColor(c)}
            />
          ))}
        </div>
        <p className="text-xs font-bold text-[var(--dim)]">Shades of the current colour</p>
        <div className="grid grid-cols-7 gap-1.5">
          {ramp.map((c, i) => (
            <button
              key={c}
              type="button"
              aria-label={`Shade ${i + 1} ${c}`}
              className="h-8 rounded-lg border border-[var(--border)]"
              style={{ backgroundColor: c }}
              onClick={() => p.onColor(c)}
            />
          ))}
        </div>
      </Group>

      <Group title="Move, flip and rotate current layer">
        <div className="flex flex-wrap gap-1.5">
          {([
            ["left", "Left one cell"], ["right", "Right one cell"], ["up", "Up one cell"], ["down", "Down one cell"],
            ["flipH", "Flip horizontally"], ["flipV", "Flip vertically"], ["rotate", "Rotate 90°"],
          ] as [Transform, string][]).map(([op, label]) => (
            <button key={op} type="button" className={btn} onClick={() => p.onCommit(transformPixel(p.doc, op))}>{label}</button>
          ))}
        </div>
        <p className="text-xs text-[var(--dim)]">Only the current layer changes. Cells moved off one edge return from the other, handy for tiling patterns.</p>
      </Group>

      <Group title={`Frame animation · ${p.doc.frames.length} frames`}>
        <div className="grid grid-cols-5 gap-1.5">
          {p.doc.frames.map((f, i) => (
            <button
              key={f.id}
              type="button"
              aria-label={`Frame ${i + 1}`}
              aria-pressed={p.doc.frameIndex === i}
              className={`overflow-hidden rounded-lg border-2 ${p.doc.frameIndex === i ? "border-[#e4572e]" : "border-[var(--border)]"}`}
              onClick={() => {
                setPreview(i);
                edit((d) => { d.frameIndex = i; d.layerIndex = Math.min(d.layerIndex, activeFrame(d).layers.length - 1); }, false);
              }}
            >
              <img src={thumb(i)} alt="" className="aspect-square w-full bg-white [image-rendering:pixelated]" />
              <span className="block py-0.5 text-xs font-bold">{i + 1}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length >= 24}
            onClick={() => edit((d) => {
              d.frames.splice(d.frameIndex + 1, 0, { id: uid(), layers: [{ id: uid(), name: "Layer 1", visible: true, cells: blankCells(d.size) }] });
              d.frameIndex += 1;
              d.layerIndex = 0;
            })}
          >
            Add frame
          </button>
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length >= 24}
            onClick={() => edit((d) => {
              const copy = JSON.parse(JSON.stringify(activeFrame(d))) as typeof frame;
              copy.id = uid();
              copy.layers.forEach((l) => { l.id = uid(); });
              d.frames.splice(d.frameIndex + 1, 0, copy);
              d.frameIndex += 1;
            })}
          >
            Copy frame
          </button>
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length <= 1}
            onClick={() => edit((d) => { d.frames.splice(d.frameIndex, 1); d.frameIndex = Math.max(0, d.frameIndex - 1); })}
          >
            Delete frame
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Toggle label="Onion skin" value={p.onion} onChange={p.onOnion} />
          <button type="button" className={playing ? activeBtn : btn} onClick={() => setPlaying(!playing)}>
            {playing ? "Stop" : "Play preview"}
          </button>
          <button type="button" className={btn} onClick={p.onExportGif}>Export GIF animation</button>
        </div>
        <img
          src={thumb(Math.min(preview, p.doc.frames.length - 1))}
          alt="Frame animation preview"
          className="mx-auto aspect-square w-40 rounded-lg border border-[var(--border)] bg-white [image-rendering:pixelated]"
        />
      </Group>

      <Group title="Tiling preview">
        <div className="mx-auto grid w-60 grid-cols-3 overflow-hidden rounded-lg border border-[var(--border)]">
          {Array.from({ length: 9 }, (_, i) => (
            <img key={i} src={tile} alt={i === 0 ? "Pattern repeated as tiles" : ""} className="aspect-square w-full bg-white [image-rendering:pixelated]" />
          ))}
        </div>
        <p className="text-center text-xs text-[var(--dim)]">See whether the pattern joins smoothly in every direction.</p>
      </Group>
    </div>
  );
}
