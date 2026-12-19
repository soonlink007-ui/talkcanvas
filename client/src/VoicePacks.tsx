import { useEffect, useRef, useState } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { extractVoicePack, type VoicePackFeatures } from "./voicePack";
const FIELDS = actionFields<typeof Actions>();

// Voice pack: extract a voice once (seconds, in the browser — see
// voicePack.ts), keep it as one file in Assets Audio/Voice, then just
// pick a pack and type. The original recording is never needed again
// and the extraction is never repeated; the part that takes time is
// each synthesis on the cloud machine, and the card says so plainly.
type Pack = ApiResponse<typeof api, "getAudioState">["voice_packs"][number];
export type VoiceSpeech = { id: number; title: string; status: string; error: string; url: string | null };

const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function PackTitle({ info }: { info: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-center gap-1.5">
        <h3 className="text-sm font-bold">Voice packs · Choose a voice to speak text</h3>
        <button type="button" aria-label="About voice packs" aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${open ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>?</button>
      </div>
      {open && <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{info}</p>}
    </>
  );
}

export function VoicePacks({ packs, selectedId, speeches, current, getBuffer, onChanged, setMsg, setErr }: {
  packs: Pack[];
  selectedId: number | null;
  speeches: VoiceSpeech[];
  current: { id: number; title: string; url: string | null } | null;
  getBuffer: () => AudioBuffer | null;
  onChanged: () => Promise<void>;
  setMsg: (s: string) => void;
  setErr: (s: string) => void;
}) {
  const [name, setName] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [consent, setConsent] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [previewId, setPreviewId] = useState<number | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => { previewRef.current?.pause(); }, []);
  // A sensible pack name follows the picked sound until the user types.
  const namedFor = useRef<number | null>(null);
  useEffect(() => {
    if (current && namedFor.current !== current.id) {
      namedFor.current = current.id;
      setName(`${current.title} voice`.slice(0, 80));
      setReferenceText("");
    }
  }, [current]);
  const selected = packs.find((p) => p.id === selectedId) ?? packs[0] ?? null;
  const latest = speeches[0];

  const pick = async (id: number) => {
    if (id === selected?.id) return;
    setErr("");
    try { await api.selectVoicePack({ id }); await onChanged(); }
    catch { setErr("This voice pack was not selected. Tap it again."); }
  };
  const make = async () => {
    if (!current?.url) { setErr("First select a sound of you or a family member speaking in the sound list above."); return; }
    if (!name.trim()) { setErr("Name the voice pack first."); return; }
    if (!consent) { setErr("Tick consent first: a voice can be extracted only with the speaker’s consent."); return; }
    setBusy("Extracting the voice; this takes a few seconds…"); setErr("");
    const started = Date.now();
    try {
      let buf = getBuffer();
      if (!buf) {
        const ctx = new AudioContext();
        try { buf = await ctx.decodeAudioData(await (await fetch(current.url)).arrayBuffer()); }
        finally { void ctx.close(); }
      }
      const voice = await extractVoicePack(buf);
      const r = await api.createVoicePack({
        name: name.trim(), sourceTitle: current.title.slice(0, 80),
        referenceText: referenceText.trim(), duration: voice.duration,
        sampleRate: voice.sampleRate, features: voice.features,
        audioBase64: bytesToBase64(new Uint8Array(await voice.blob.arrayBuffer())),
        mimeType: "audio/wav", consent: true,
      });
      await onChanged();
      const took = Math.max(1, Math.round((Date.now() - started) / 1000));
      setMsg(`Voice pack “${r.pack.name}” is ready. Extraction took about ${took} seconds: the clearest ${Math.round(voice.duration)} seconds of speech from “${current.title}” were cleaned and sealed into the pack${voice.features.pitchMedianHz ? `, pitch about ${voice.features.pitchMedianHz} Hz` : ""}. It is one file in the Voice subfolder under Audio in Assets, kept permanently, and is now selected. You no longer need to keep the original or extract it each time: choose this voice pack and enter text to speak.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "Voice pack could not be created. Please try again."); }
    finally { setBusy(""); }
  };
  const read = async () => {
    if (!selected) { setErr("Make or choose a voice pack first."); return; }
    if (!text.trim()) { setErr("Write the text for this voice first."); return; }
    setBusy("Sending to Muse…"); setErr("");
    try {
      const r = await api.requestVoicePackSpeech({ packId: selected.id, text: text.trim() });
      await onChanged();
      setMsg(r.ok
        ? `Muse is using voice pack “${selected.name}” on the cloud machine to speak this text, without the original or another extraction. Synthesis is the slow step: installing the tools on the cloud machine for the first time may take a while, and later speech is much faster. The result is a new sound-list item and is not selected automatically; the voice pack stays ready to reuse.`
        : "The speech task was not sent. The voice pack is still here; please try again.");
    } catch (e) { setErr(e instanceof Error ? e.message : "The speech task was not sent. Please try again."); }
    finally { setBusy(""); }
  };
  const download = async (pack: Pack) => {
    setErr("");
    try {
      const { pack: whole } = await api.exportVoicePack({ id: pack.id });
      const blob = new Blob([JSON.stringify(whole)], { type: "application/json" });
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = `${pack.name.replace(/[\\/:*?"<>|]/g, "") || "Voice pack"}.Voice pack.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(`Voice pack “${pack.name}” downloaded as one file. Use Import voice pack later to bring the whole pack back.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "This voice pack could not be exported. Please try again."); }
  };
  const importPack = async (file: File) => {
    setBusy("Importing voice pack…"); setErr("");
    try {
      const raw = JSON.parse(await file.text()) as {
        format?: string; name?: string; sourceTitle?: string; referenceText?: string;
        duration?: number; sampleRate?: number; consentAt?: string;
        features?: VoicePackFeatures; mimeType?: string; audioBase64?: string;
      };
      if (raw.format !== "talkcanvas-voice-pack" || !raw.audioBase64 || !raw.features || !raw.duration || !raw.sampleRate) {
        throw new Error("This file is not a TalkCanvas voice pack. Choose a downloaded “.voicepack.json” file.");
      }
      if (!raw.consentAt) throw new Error("This voice pack has no consent record and cannot be imported. Make a new one from a sound.");
      const r = await api.createVoicePack({
        name: (raw.name || "Imported voice pack").slice(0, 80),
        sourceTitle: (raw.sourceTitle ?? "").slice(0, 80),
        referenceText: (raw.referenceText ?? "").slice(0, 1000),
        duration: raw.duration, sampleRate: raw.sampleRate, features: raw.features,
        audioBase64: raw.audioBase64, mimeType: raw.mimeType || "audio/wav", consent: true,
      });
      await onChanged();
      setMsg(`Voice pack “${r.pack.name}” is back in Audio / Voice in Assets and selected. Enter text to speak.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "This voice pack was not imported. Please try again."); }
    finally { setBusy(""); }
  };
  const togglePreview = (pack: Pack) => {
    if (!pack.reference_url) return;
    if (previewId === pack.id) { previewRef.current?.pause(); setPreviewId(null); return; }
    previewRef.current?.pause();
    const el = new Audio(pack.reference_url);
    previewRef.current = el;
    el.onended = () => setPreviewId((cur) => (cur === pack.id ? null : cur));
    void el.play().then(() => setPreviewId(pack.id)).catch(() => setErr("The reference voice in the pack did not play. Please try again."));
  };
  const remove = async (pack: Pack) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id: pack.id });
      if (previewId === pack.id) { previewRef.current?.pause(); setPreviewId(null); }
      await onChanged();
      setMsg(`Voice pack “${pack.name}” was deleted to the Temporary folder (trash); sounds already spoken are still here; ${trashDaysText(r.retention_days)}. Open it in the Temporary folder in Assets to restore it, or tick it and use Put in the right folder to return it to Audio / Voice.`);
    } catch { setErr("This voice pack was not deleted. Please try again."); }
  };

  return (
    <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
      <PackTitle info="Is extraction fast? Making a voice pack takes only a few seconds: the board picks the clearest speech in the selected sound on the phone (up to 30 seconds), cleans it, measures features such as pitch and seals them into the pack, with no model training. Speaking text is the slow synthesis step; installing synthesis tools on the cloud machine for the first time may take a while, and later speech is much faster. Honestly, current voice synthesis tools recognise a person from a short reference clip (pure feature data works for only one model and is useless in another tool), so the pack contains that processed reference clip and the measured features — but the original file no longer needs to be kept or extracted again. Choose a voice pack and enter text. A voice pack is one file in the Voice subfolder under Audio in Assets, kept permanently, downloadable as a whole backup and importable again; one deleted to the Temporary folder can be ticked and returned to Audio / Voice with Put in the right folder. Use only your own or family voices, always with the speaker’s consent, never to impersonate a real person or celebrity or deceive anyone. If cloud tools cannot be installed or run, the reason is stated honestly; generic speech pitch-shifted is never passed off as this voice." />
      {packs.length === 0
        ? <p className="mt-1.5 text-sm text-[var(--dim)]">No voice packs yet. Select a sound of you or a family member speaking in the sound list above (quiet, ideally a few dozen seconds), and make one below in seconds. Later, choose the pack directly to speak text without the original.</p>
        : (
          <div role="radiogroup" aria-label="Choose one voice pack"
            className="mt-1.5 max-h-[220px] space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] p-1.5 [-webkit-overflow-scrolling:touch]">
            {packs.map((pack) => {
              const picked = pack.id === selected?.id;
              return (
                <div key={pack.id} className={`flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5 ${picked ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                  <label className="flex min-w-0 flex-1 basis-[260px] cursor-pointer items-center gap-2">
                    <input type="radio" name="voice-pack" aria-label={`Select voice pack: ${pack.name}`}
                      checked={picked} onChange={() => void pick(pack.id)}
                      className={`h-6 w-6 shrink-0 cursor-pointer appearance-none rounded-full border-2 bg-[var(--surface)] ${picked ? "border-[var(--accent)]" : "border-[var(--dim)]"}`}
                      style={picked ? { background: "radial-gradient(circle, var(--accent) 0 5px, var(--surface) 6px)" } : undefined} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{pack.favorite ? "★ " : ""}{pack.name}
                        {picked && <span className="ml-2 text-xs font-bold text-[var(--accent)]">Selected voice</span>}</span>
                      <span className="block truncate text-xs leading-5 text-[var(--dim)]">
                        Voice pack · reference {Math.round(pack.duration)} seconds
                        {pack.features.pitchMedianHz ? ` · pitch about ${pack.features.pitchMedianHz} Hz` : ""}
                        {pack.source_title ? ` · extracted from “${pack.source_title}”` : ""}
                        {` · ${fmtWhen(pack.created_at)}`}
                      </span>
                    </span>
                  </label>
                  {pack.reference_url && (
                    <button type="button" className={btn}
                      aria-label={`${previewId === pack.id ? "Stop preview" : "Preview reference voice"}: ${pack.name}`}
                      onClick={() => togglePreview(pack)}>{previewId === pack.id ? "Stop" : "Preview"}</button>
                  )}
                  <button type="button" className={btn} aria-label={`Download voice pack: ${pack.name}`}
                    onClick={() => void download(pack)}>Download pack</button>
                  <DeleteButton label="Delete" ariaLabel={`DeleteVoice pack “${pack.name}》`} onDelete={() => remove(pack)} />
                </div>
              );
            })}
          </div>
        )}
      {selected && (
        <>
          <textarea aria-label="Text for the selected voice pack" value={text} rows={2} {...FIELDS.requestVoicePackSpeech.text}
            placeholder={`Text for “${selected.name}” to speak, such as a game line`}
            onChange={(e) => setText(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
          <button type="button" disabled={!!busy} onClick={() => void read()}
            className="mt-1.5 h-11 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white disabled:opacity-50 dark:bg-[#eef2f8] dark:text-[#1b2537]">
            Speak this with the selected voice pack
          </button>
        </>
      )}
      {latest && latest.status === "pending" && (
        <p role="status" className="mt-1.5 text-sm font-bold">Muse is synthesising “{latest.title}” on the cloud machine… Installing tools the first time is slower; when ready it can be previewed in the sound list.</p>
      )}
      {latest && latest.status === "failed" && latest.error && (
        <p role="alert" className="mt-1.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">“{latest.title}” could not be spoken: {latest.error}</p>
      )}
      {latest && latest.status !== "pending" && latest.status !== "failed" && latest.url && (
        <div className="mt-1.5">
          <p className="text-xs font-bold text-[var(--dim)]">Most recently spoken: {latest.title}</p>
          <audio controls src={latest.url} preload="none" aria-label={`Preview most recently spoken: ${latest.title}`} className="mt-1 h-11 w-full" />
        </div>
      )}
      <div className="mt-3 border-t border-[var(--border)] pt-2.5">
        <h4 className="text-sm font-bold">Making a voice pack</h4>
        {current?.url ? (
          <>
            <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">Extract from “{current.title}” in the sound list in a few seconds. The original is untouched, and the pack still works if the original is later deleted.</p>
            <input aria-label="Voice pack name" value={name} {...FIELDS.createVoicePack.name}
              placeholder="Voice pack name, such as: My voice"
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
            <input aria-label="Words spoken in the recording, optional" value={referenceText} {...FIELDS.createVoicePack.referenceText}
              placeholder="Words spoken in the recording (optional; synthesis is more accurate with them)"
              onChange={(e) => setReferenceText(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
            <label className="mt-2 flex items-start gap-2 text-sm font-semibold">
              <input type="checkbox" aria-label="This sound is mine or a family member’s, the speaker has consented to this use, and it will not impersonate anyone else" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
              <span>This sound is mine or a family member’s, the speaker has consented to this use, and it will not impersonate anyone else</span>
            </label>
            <button type="button" disabled={!!busy} onClick={() => void make()}
              className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
              {busy || "Extract the selected sound’s voice and make a voice pack"}
            </button>
          </>
        ) : (
          <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">Select a sound of you or a family member speaking in the sound list above, and a voice pack can be made from it here. Existing packs need no original; choose one above to speak.</p>
        )}
        <label className={`${btn} mt-2 inline-flex h-10 cursor-pointer items-center`}>
          Import voice pack
          <input type="file" aria-label="Import voice pack" className="sr-only" accept=".json,application/json"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importPack(f); }} />
        </label>
      </div>
    </div>
  );
}
