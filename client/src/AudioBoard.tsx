import { useEffect, useRef, useState } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { VoicePacks } from "./VoicePacks";
const FIELDS = actionFields<typeof Actions>();
// Waveform from the open-source wavesurfer.js 7.9.5 (BSD-3-Clause,
// https://wavesurfer.xyz) — used as a library, credit kept in the UI.
import WaveSurfer from "wavesurfer.js";

// Audio: file processing first, Muse (FFmpeg and friends on the cloud
// machine) for the heavy work — separation, pitch, consented voice
// synthesis, game sounds. Browser edits use the Web Audio API; the waveform
// is wavesurfer.js (BSD-3); AudioMass (MIT) / Tone.js (MIT) are design
// references only, no code or interface copied.
type Doc = {
  kind: "audio"; duration: number; originalName?: string; originalFormat?: string;
  storedFormat?: string; audioBlobKey?: string; editLog?: string[]; transcript?: string;
  sunnyRequest?: string; sunnyStatus?: string; sunnyError?: string; sourceNote?: string;
  generationScheme?: string; generationSchemeLabel?: string; generationPrompt?: string;
  generationKind?: "music" | "sfx"; generationRecordingId?: number;
  soundKind?: "original" | "processed" | "generated" | "free";
  derivedFromTitle?: string; processLabel?: string;
  voicePackId?: number; voicePackName?: string; spokenText?: string;
};
// Generation schemes, all inside the little settings icon beside Find free commercial-use audio so
// the audio zone itself stays as simple as it was. Tickable several at
// once: the same description is made independently by each ticked scheme
// and the results sit together in Scheme comparison to hear side by side. Every
// one is a synthesis method the cloud machine really runs — the wording
// says synthesised/-style where it matters, never a real instrument or a model
// that is not there.
type MusicScheme = "melody" | "chiptune" | "piano" | "ambient" | "electronic" | "orchestral";
const MUSIC_SCHEMES: { id: MusicScheme; label: string; desc: string }[] = [
  { id: "melody", label: "Melody synthesis", desc: "Main melody with chords, bass and light drums; ordinary level background music" },
  { id: "chiptune", label: "8-bit chiptune", desc: "Square waves and noise drums, like an old games console" },
  { id: "piano", label: "Piano-style", desc: "Piano-style synthesised voice with arpeggiated chords, lyrical and clean" },
  { id: "ambient", label: "Ambient", desc: "Slowly changing long pads with no strong beat" },
  { id: "electronic", label: "Electronic rhythm", desc: "Synth bass, drum-machine beat and fast arpeggios with strong drive" },
  { id: "orchestral", label: "Orchestral-style arrangement", desc: "String-style long notes with a brass-style melody, big and grand" },
];
type SfxScheme = "realistic" | "retro" | "cartoon" | "ui" | "cinematic";
const SFX_SCHEMES: { id: SfxScheme; label: string; desc: string }[] = [
  { id: "realistic", label: "Realistic synthesis", desc: "Simulates real materials such as metal, wood, water and wind" },
  { id: "retro", label: "8-bit retro", desc: "Short square-wave electronic sounds, old console jumps and coins" },
  { id: "cartoon", label: "Cartoon exaggerated", desc: "Big pitch slides and bouncy comic animation effects" },
  { id: "ui", label: "Interface cue", desc: "Clean short tones for buttons, confirmation and rewards" },
  { id: "cinematic", label: "Cinematic", desc: "Low-frequency impacts and big reverb for explosions and boss entrances" },
];
type GenSettings = { music: MusicScheme[]; sfx: SfxScheme[]; with_recording: boolean };
const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-2.5 py-1.5 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** What a row of the sound list is: the original data, one processing of
 *  some file, or a newly generated / found sound. Rows made before
 *  soundKind existed are told apart by what they already carry. */
function soundBadge(a: { title: string; origin: string; source_id: number | null }, d: Doc | null): string {
  const original = d?.originalName?.startsWith("recording") || a.title.startsWith("recording") ? "original recording" : "uploaded original";
  const made = d?.generationKind === "sfx" ? "Newly generated sound effect" : d?.generationKind === "music" ? "Newly generated music" : "Newly generated sound";
  if (d?.soundKind === "original") return original;
  if (d?.soundKind === "processed") return "Processed";
  if (d?.voicePackName) return `Voice pack “${d.voicePackName}” speech`;
  if (d?.soundKind === "generated") return made;
  if (d?.soundKind === "free") return "Found free commercial-use";
  if (d?.generationScheme) return made;
  if (a.source_id != null) return "Processed";
  if (a.origin === "sunny") return d?.sunnyRequest?.startsWith("free commercial-use") ? "Found free commercial-use" : made;
  return original;
}

function wavBlob(buf: AudioBuffer): Blob {
  const ch = Math.min(2, buf.numberOfChannels), n = buf.length, sr = buf.sampleRate;
  const bytes = new Uint8Array(44 + n * ch * 2), v = new DataView(bytes.buffer);
  const txt = (at: number, t: string) => [...t].forEach((c, i) => bytes.set([c.charCodeAt(0)], at + i));
  txt(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); txt(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) for (const c of chans) {
    v.setInt16(o, Math.max(-1, Math.min(1, c[i] ?? 0)) * 32767, true); o += 2;
  }
  return new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
}
async function toBase64(blob: Blob): Promise<string> { return bytesToBase64(new Uint8Array(await blob.arrayBuffer())); }
async function decodeBytes(data: ArrayBuffer): Promise<AudioBuffer> {
  const ctx = new AudioContext();
  try { return await ctx.decodeAudioData(data); } finally { void ctx.close(); }
}
async function render(buf: AudioBuffer, seconds: number, setup: (ctx: OfflineAudioContext, src: AudioBufferSourceNode) => void, rate = 1) {
  const ctx = new OfflineAudioContext(Math.min(2, buf.numberOfChannels), Math.ceil(seconds * buf.sampleRate), buf.sampleRate);
  const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
  setup(ctx, src); src.start();
  return ctx.startRendering();
}
function sliceBuffer(buf: AudioBuffer, from: number, to: number, remove = false): Promise<AudioBuffer> {
  const sr = buf.sampleRate;
  const parts = remove ? [[0, from], [to, buf.duration]] : [[from, to]];
  const len = Math.max(1, Math.round(parts.reduce((a, [x, y]) => a + Math.max(0, (y ?? 0) - (x ?? 0)), 0) * sr));
  const ctx = new OfflineAudioContext(Math.min(2, buf.numberOfChannels), len, sr);
  let at = 0;
  for (const [x, y] of parts) {
    if ((y ?? 0) <= (x ?? 0)) continue;
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination);
    s.start(at, x, (y ?? 0) - (x ?? 0)); at += (y ?? 0) - (x ?? 0);
  }
  return ctx.startRendering();
}

/** Explanation sits in the small question mark beside the title: hidden by default, tap to show, tap again to close. */
function SectionTitle({ title, info }: { title: string; info?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-center gap-1.5">
        <h3 className="text-sm font-bold">{title}</h3>
        {info && (
          <button type="button" aria-label={`${title} explanation`} aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${open ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>?</button>
        )}
      </div>
      {open && info && <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{info}</p>}
    </>
  );
}

/** wavesurfer.js waveform: tap anywhere to jump there, play from here. */
function Waveform({ url }: { url: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0); const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!hostRef.current) return;
    const ws = WaveSurfer.create({
      container: hostRef.current, url, height: 58, barWidth: 3, barGap: 1.5,
      barRadius: 2, waveColor: "#8fa3ba", progressColor: "#e4572e", cursorColor: "#e4572e",
      cursorWidth: 2, normalize: true, dragToSeek: true,
    });
    wsRef.current = ws;
    ws.on("ready", (d) => setTotal(d));
    ws.on("timeupdate", (t) => setAt(t));
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => setPlaying(false));
    ws.on("finish", () => setPlaying(false));
    ws.on("error", () => setFailed(true));
    return () => { ws.destroy(); wsRef.current = null; };
  }, [url]);
  if (failed) return <audio controls src={url} aria-label="Play current audio" className="mt-2 w-full" />;
  return (
    <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
      <div ref={hostRef} aria-label="Audio waveform; tap to jump there" />
      <div className="mt-1.5 flex items-center gap-2">
        <button type="button" aria-label={playing ? "Pause" : "Play current audio"}
          className="h-11 rounded-xl bg-[var(--accent)] px-5 text-base font-bold text-[var(--on-accent)]"
          onClick={() => void wsRef.current?.playPause()}>
          {playing ? "Pause" : "Play"}
        </button>
        <span className="text-sm font-bold text-[var(--dim)]">{fmtTime(at)} / {fmtTime(total)}</span>
        <span className="min-w-0 flex-1 text-right text-[10px] text-[var(--dim)]">Tap waveform to jump · wavesurfer.js (BSD-3)</span>
      </div>
    </div>
  );
}

export function AudioBoard() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["audio"], queryFn: () => api.getAudioState({}), refetchInterval: 3000 });
  const current = state.data?.current ?? null;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState("");
  const [request, setRequest] = useState("");
  const [sel, setSel] = useState({ from: 0, to: 0 });
  const [volume, setVolume] = useState(100); const [speed, setSpeed] = useState(100);
  const [fade, setFade] = useState(1); const [eq, setEq] = useState({ low: 0, mid: 0, high: 0 });
  const [format, setFormat] = useState("wav"); const [fileName, setFileName] = useState("");
  const [recording, setRecording] = useState(false);
  const [gamePrompt, setGamePrompt] = useState("");
  const [gameKind, setGameKind] = useState<"sfx" | "music" | "free">("sfx");
  const [genSettings, setGenSettings] = useState<GenSettings | null>(null);
  const [genOpen, setGenOpen] = useState(false);
  const knownRef = useRef(""); const bufferRef = useRef<AudioBuffer | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => { previewRef.current?.pause(); }, []);

  useEffect(() => {
    if (!current) return;
    const key = `${current.id}:${current.updated_at}`;
    if (knownRef.current === key) return;
    knownRef.current = key; bufferRef.current = null;
    try {
      const d = JSON.parse(current.document) as Doc; setDoc(d); setRequest(d.sunnyRequest ?? "");
      setSel({ from: 0, to: d.duration || 0 });
    } catch { setDoc({ kind: "audio", duration: 0 }); }
    setFileName(current.title.replace(/[\\/:*?"<>|]/g, "") || "My audio");
    if (current.url) void fetch(current.url).then((r) => r.arrayBuffer()).then(decodeBytes).then((b) => {
      bufferRef.current = b;
      setSel((s) => ({ from: 0, to: s.to || b.duration }));
    }).catch(() => undefined);
  }, [current]);

  // The settings sheet's choices, remembered on the server; taken from
  // the first response so the 3s poll never fights a tick in flight.
  useEffect(() => {
    if (!genSettings && state.data) setGenSettings(state.data.generation_settings);
  }, [genSettings, state.data]);
  const gen: GenSettings = genSettings ?? { music: ["melody"], sfx: ["realistic"], with_recording: true };
  const saveGen = (next: GenSettings) => {
    setGenSettings(next);
    void api.setAudioGenerationSettings(next).catch(() => setErr("Settings were not saved. Tap again."));
  };
  const refresh = async () => { knownRef.current = ""; await qc.invalidateQueries({ queryKey: ["audio"] }); void qc.invalidateQueries({ queryKey: ["drawings"] }); };
  const upload = async (file: File | Blob, name: string) => {
    setBusy("Reading audio…"); setErr("");
    try {
      if (file.size > 60 * 1024 ** 2) throw new Error("This file is over 60 MB. Shorten it before uploading.");
      let duration = 0;
      try { duration = (await decodeBytes(await file.arrayBuffer())).duration; }
      catch { throw new Error("The browser cannot decode this audio. MP3, WAV, M4A, AAC, OGG, FLAC and WebM are supported; convert other formats to MP3 or WAV first."); }
      const ext = (name.split(".").pop() ?? "audio").toUpperCase();
      const d: Doc = { kind: "audio", duration, originalName: name, originalFormat: ext, storedFormat: ext, editLog: [], sunnyStatus: "idle" };
      await api.uploadAudio({ title: (name.replace(/\.[^.]+$/, "") || "My audio").slice(0, 80), document: JSON.stringify(d), audioBase64: await toBase64(file), mimeType: file.type || "audio/mpeg" });
      await refresh(); setMsg(`${name.startsWith("recording") ? "Recording saved" : "Audio uploaded"}, added to the sound list above as the original file and selected. Every later process or generation is saved as a new item; this original data is never overwritten. It starts in the Temporary folder (deleted after 7 days; move it to a project folder or favourite it in Assets to keep it permanently). Tell Muse how to process it, or edit it yourself.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "The audio was not uploaded. Please try again."); }
    finally { setBusy(""); }
  };
  const commit = async (buf: AudioBuffer, label: string) => {
    if (!current || !doc) return;
    setBusy(`${label} in progress, saving as a new file…`); setErr("");
    try {
      const d: Doc = { ...doc, duration: buf.duration, storedFormat: "WAV", editLog: [...(doc.editLog ?? []).slice(-39), label], sunnyStatus: "idle" };
      // Never over the picked file, and never picked for the user:
      // the server adds this as its own row and leaves the pick where
      // the user put it — selecting the new one is the user's call.
      const r = await api.autosaveAudio({ id: current.id, label, document: JSON.stringify(d), audioBase64: await toBase64(wavBlob(buf)), mimeType: "audio/wav" });
      knownRef.current = ""; await refresh();
      listRef.current?.scrollTo({ top: 0 });
      setMsg(`${label} done. “${r.title}” is a new list item and is not selected yet — “${current.title}” is still selected. Tap the circle before the new item to hear or keep editing it.`);
    } catch { setErr(`${label} was not saved. The original audio is still here; please try again.`); }
    finally { setBusy(""); }
  };
  const withBuffer = async (fn: (b: AudioBuffer) => Promise<AudioBuffer>, label: string) => {
    const b = bufferRef.current;
    if (!b) { setErr("Audio is still loading. Wait a moment; if it cannot be read, ask Muse to process it on the cloud machine."); return; }
    try { await commit(await fn(b), label); } catch { setErr(`${label} did not work. The original audio is still here.`); }
  };
  const secondFile = async (file: File, how: "append" | "mix") => {
    const b = bufferRef.current; if (!b) return;
    try {
      const other = await decodeBytes(await file.arrayBuffer());
      const seconds = how === "append" ? b.duration + other.duration : Math.max(b.duration, other.duration);
      const ctx = new OfflineAudioContext(2, Math.ceil(seconds * b.sampleRate), b.sampleRate);
      const a = ctx.createBufferSource(); a.buffer = b; a.connect(ctx.destination); a.start();
      const s = ctx.createBufferSource(); s.buffer = other;
      if (how === "mix") { const g = ctx.createGain(); g.gain.value = 0.45; s.connect(g); g.connect(ctx.destination); s.start(); }
      else { s.connect(ctx.destination); s.start(b.duration); }
      await commit(await ctx.startRendering(), how === "append" ? "Join" : "Mix with background");
    } catch { setErr("The second audio could not be read. Try another MP3/WAV."); }
  };
  const askMuse = async (prompt: string) => {
    if (!current || !prompt.trim()) { setErr("Write how Muse should process it first, or speak in chat."); return; }
    setBusy("Sending to Muse…"); setErr("");
    try {
      const r = await api.requestAudioEdit({ id: current.id, prompt: prompt.trim() });
      if (doc) setDoc({ ...doc, sunnyRequest: prompt.trim(), sunnyStatus: r.status });
      await refresh();
      setMsg(!r.ok ? "The processing task was not sent. Please try again."
        : /transcri|convert.*text|text.*convert/i.test(prompt)
          ? `Muse is transcribing selected “${current.title}”. The text area below the processing module is already open; the full text will appear there, not in the sound list, and the original stays unchanged.`
          : `Muse is processing selected “${current.title}” on the cloud machine. The result will be a new list item, not selected automatically, and the original stays unchanged; tap the circle before the new item to select it.`);
    } catch { setErr("The processing task was not sent. Please try again."); } finally { setBusy(""); }
  };
  const download = async (how: "download" | "share") => {
    if (!current?.url) return;
    if (format !== "wav" && format !== "original") {
      await askMuse(`Convert this audio to ${format.toUpperCase()} and write it back to Audio for download`);
      setMsg(`The browser cannot encode ${format.toUpperCase()}, so Muse is transcoding it with FFmpeg on the cloud machine. The converted version will be a new list item, not selected automatically, and the original stays put; select its circle when ready, then download.`);
      return;
    }
    setBusy("Making the file…");
    try {
      const blob = format === "wav" && bufferRef.current ? wavBlob(bufferRef.current) : await (await fetch(current.url)).blob();
      const ext = format === "wav" ? "wav" : (doc?.storedFormat ?? "mp3").toLowerCase();
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "My audio"}.${ext}`;
      if (how === "share") {
        const f = new File([blob], name, { type: blob.type || "audio/wav" });
        if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: name }); setMsg(`${name} shared`); return; }
      }
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(`Downloaded ${name}`);
    } catch { setErr("filecould not be created. Please try again."); } finally { setBusy(""); }
  };
  const toggleRecord = async () => {
    if (recorderRef.current) { recorderRef.current.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream); const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop()); recorderRef.current = null; setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        void upload(blob, `recording.${(rec.mimeType || "").includes("mp4") ? "m4a" : "webm"}`);
      };
      recorderRef.current = rec; rec.start(); setRecording(true);
    } catch { setErr("The microphone did not open. Allow microphone permission or upload an audio file."); }
  };
  const askGameAudio = async () => {
    if (!gamePrompt.trim()) { setErr("Describe the sound first, such as “a coin ding” or “light looping forest-level music”."); return; }
    const picked = gameKind === "music" ? gen.music : gameKind === "sfx" ? gen.sfx : [];
    setBusy(gameKind === "free" ? "Muse is finding free commercial-use audio online and checking licences…" : "Muse is generating…"); setErr("");
    try {
      const r = await api.requestGameAudio({
        prompt: gamePrompt.trim(), kind: gameKind, withRecording: gen.with_recording,
        ...(current?.url ? { selectedId: current.id } : {}),
        ...(gameKind !== "free" ? { schemes: picked } : {}),
      });
      await refresh();
      // The description stays in the box on purpose: dissatisfied with
      // the effect, tick other schemes and generate the same music again
      // without retyping it. Earlier ones are never overwritten.
      const goingWith = gen.with_recording && current?.url ? `, matched to selected “${current.title}”` : "";
      setMsg(!r.ok ? "The task was not sent. Please try again."
        : gameKind !== "free"
          ? `Generation has started with ${picked.length} schemes from Settings (${(gameKind === "music" ? MUSIC_SCHEMES : SFX_SCHEMES).filter((x) => (picked as string[]).includes(x.id)).map((x) => x.label).join(", ")})${goingWith}. Each scheme is a new sound-list item, none overwrites another, the original stays unchanged and selection stays where it was. Preview them in Scheme comparison below and select the one that fits. The description remains; change schemes in the settings icon and generate again if needed.`
          : `Muse is searching${goingWith ? ` (choosing to match selected “${current?.title}”)` : ""}. The result will be a new sound-list item, ready to preview and download.`);
    } catch { setErr("The task was not sent. Please try again."); } finally { setBusy(""); }
  };
  const toggleScheme = <T extends string>(kind: "music" | "sfx", all: { id: T }[], id: T) => {
    const cur = gen[kind] as T[];
    if (cur.includes(id) && cur.length === 1) { setErr("Keep at least one generation scheme."); return; }
    setErr("");
    saveGen({ ...gen, [kind]: cur.includes(id)
      ? cur.filter((x) => x !== id)
      : all.map((x) => x.id).filter((x) => x === id || cur.includes(x)) });
  };
  const schemeRows = <T extends string>(kind: "music" | "sfx", all: { id: T; label: string; desc: string }[]) => (
    <div className="mt-1.5 grid gap-1.5 min-[480px]:grid-cols-2" aria-label={kind === "music" ? "Music generation schemes" : "Sound-effect generation schemes"}>
      {all.map((x) => (
        <label key={x.id}
          className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 ${(gen[kind] as T[]).includes(x.id) ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
          <input type="checkbox" aria-label={`${kind === "music" ? "Music" : "Sound effect"} generation scheme: ${x.label}`}
            checked={(gen[kind] as T[]).includes(x.id)}
            onChange={() => toggleScheme(kind, all, x.id)} className="mt-0.5 h-5 w-5 shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-bold">{x.label}</span>
            <span className="block text-xs leading-5 text-[var(--dim)]">{x.desc}</span>
          </span>
        </label>
      ))}
    </div>
  );
  // Scheme comparison: every scheme generation grouped by kind and the exact
  // description it was made from, newest description first, so one
  // description's schemes — generated together or added later after
  // hearing the first — are heard side by side.
  const schemeGroups = (() => {
    const rows = (state.data?.audios ?? []).flatMap((a) => {
      try {
        const d = JSON.parse(a.document) as Doc;
        return d.generationScheme ? [{ audio: a, doc: d }] : [];
      } catch { return []; }
    });
    const byPrompt = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${r.doc.generationKind ?? "music"}\n${r.doc.generationPrompt ?? r.doc.sunnyRequest ?? ""}`;
      byPrompt.set(key, [...(byPrompt.get(key) ?? []), r]);
    }
    return [...byPrompt.entries()]
      .map(([key, items]) => ({
        key, kind: items[0]?.doc.generationKind ?? "music",
        prompt: items[0]?.doc.generationPrompt ?? items[0]?.doc.sunnyRequest ?? "",
        items: [...items].sort((a, b) => a.audio.created_at.localeCompare(b.audio.created_at)),
        latest: items.reduce((m, r) => (r.audio.created_at > m ? r.audio.created_at : m), ""),
      }))
      .sort((a, b) => b.latest.localeCompare(a.latest));
  })();
  // sound list: one row per file, newest made first. The original
  // recording/upload, every processing and every newly generated sound
  // are all here and none overwrites another; exactly one is picked
  // (one of many, a radio — never several) and everything below the list
  // works on that file.
  const soundRows = (state.data?.audios ?? []).map((a) => {
    let d: Doc | null = null;
    try { d = JSON.parse(a.document) as Doc; } catch { /* row still listed */ }
    return { audio: a, doc: d };
  });
  const titleOf = (id?: number) => soundRows.find((r) => r.audio.id === id)?.audio.title;
  const pickedId = picking ?? current?.id ?? null;
  const pick = async (id: number) => {
    if (id === current?.id) return;
    setPicking(id); setErr("");
    try { await api.openAudio({ id }); knownRef.current = ""; await refresh(); }
    catch { setErr("This file was not selected. Tap it again."); }
    finally { setPicking(null); }
  };
  const togglePreview = (id: number, url: string) => {
    if (previewId === id) { previewRef.current?.pause(); setPreviewId(null); return; }
    previewRef.current?.pause();
    const el = new Audio(url);
    previewRef.current = el;
    el.onended = () => setPreviewId((cur) => (cur === id ? null : cur));
    void el.play().then(() => setPreviewId(id)).catch(() => setErr("This sound did not play. Select it and try the waveform below."));
  };
  // Delete one list item: the whole sound goes to Temporary folder trash and can be restored within the period;
  // other items (original, processed and generated) stay untouched.
  const deleteAudio = async (a: { id: number; title: string }) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id: a.id });
      if (previewId === a.id) { previewRef.current?.pause(); setPreviewId(null); }
      knownRef.current = ""; bufferRef.current = null;
      await refresh();
      setMsg(`“${a.title}” was deleted to the Temporary folder (trash); no other list file changed. Reopen it in the Temporary folder in Assets to restore it; ${trashDaysText(r.retention_days)}.`);
    } catch { setErr("This sound was not deleted. Please try again."); }
  };
  const duration = doc?.duration ?? 0;
  // Transcript text area: right under the Tell Muse how to process it module,
  // never in the sound list — a long article in the list would wreck
  // it. The area appears as soon as Transcribe is tapped (pending) and
  // stays while the picked file has a transcript; long text scrolls
  // inside its own box so the functions below keep their place.
  const transcribing = doc?.sunnyStatus === "pending" && /transcri|convert.*text|text.*convert/i.test(doc?.sunnyRequest ?? "");

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-2.5 py-2">
        <section aria-label="Sound list" className="rounded-2xl bg-[var(--surface)] p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 text-base font-bold">Sound list
              <span className="ml-2 text-xs font-semibold text-[var(--dim)]">{soundRows.length} files · choose one</span></h3>
            <button type="button" className={`${btn} h-10`} onClick={() => void toggleRecord()}>{recording ? "Stop recording" : "Record"}</button>
            <label className="flex h-10 cursor-pointer items-center rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]">
              Upload audio
              <input type="file" aria-label="Upload audio" className="sr-only" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.webm"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f, f.name); }} />
            </label>
          </div>
          <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">Scroll inside the box for more. Tap a circle on the left to select one item (a dot appears in the middle); functions below act on it. Edits only add an item and are not selected automatically.</p>
          {state.isPending && <p className="flex h-[176px] items-center justify-center text-center text-sm text-[var(--dim)]">Loading the sound list…</p>}
          {!state.isPending && soundRows.length === 0 && (
            <p className="flex h-[176px] items-center justify-center px-3 text-center text-sm text-[var(--dim)]"><span className="font-bold text-[var(--text)]">No sounds in the list yet.</span>Tap Upload audio above to choose a file, or record one; you can also ask Muse below to generate a sound effect or music.</p>
          )}
          {soundRows.length > 0 && (
            <div ref={listRef} role="radiogroup" aria-label="Sound list, choose only one file, scroll inside the box for more"
              className="mt-1.5 h-[176px] space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] p-1.5 [-webkit-overflow-scrolling:touch]">
              {soundRows.map(({ audio: a, doc: d }) => {
                const picked = a.id === pickedId;
                const from = d?.derivedFromTitle ?? (a.source_id != null ? titleOf(a.source_id) : undefined);
                const withTitle = titleOf(d?.generationRecordingId);
                return (
                  <div key={a.id} className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 ${picked ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input type="radio" name="sound-list" aria-label={`Select this file: ${a.title}`}
                        checked={picked} onChange={() => void pick(a.id)}
                        className={`h-6 w-6 shrink-0 cursor-pointer appearance-none rounded-full border-2 bg-[var(--surface)] ${picked ? "border-[var(--accent)]" : "border-[var(--dim)]"}`}
                        style={picked ? { background: "radial-gradient(circle, var(--accent) 0 5px, var(--surface) 6px)" } : undefined} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold">{a.favorite ? "★ " : ""}{a.title}
                          {picked && <span className="ml-2 text-xs font-bold text-[var(--accent)]">Selected</span>}</span>
                        <span className="block truncate text-xs leading-5 text-[var(--dim)]">
                          {soundBadge(a, d)}
                          {d?.sunnyStatus === "pending" ? (a.url ? " · Muse is processing it…" : " · Muse is making it…") : d?.sunnyStatus === "failed" && !a.url ? " · could not be made" : ` · ${fmtTime(d?.duration || 0)}${d?.storedFormat ? ` · ${d.storedFormat}` : ""}`}
                          {` · ${fmtWhen(a.created_at)}`}
                          {from ? ` · extracted from “${from}”${d?.processLabel ? ` · ${d.processLabel}` : ""}` : ""}
                          {withTitle ? ` · made to match “${withTitle}”` : ""}
                        </span>
                      </span>
                    </label>
                    {a.url && (
                      <button type="button" className="shrink-0 rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)]"
                        aria-label={`${previewId === a.id ? "Stop preview" : "Preview"}: ${a.title}`}
                        onClick={() => togglePreview(a.id, a.url ?? "")}>{previewId === a.id ? "Stop" : "Preview"}</button>
                    )}
                    <DeleteButton label="Delete" ariaLabel={`Delete “${a.title}”`} onDelete={() => deleteAudio(a)} />
                  </div>
                );
              })}
            </div>
          )}
        </section>
        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        {current && doc && (
          <>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-bold">Selected file: {current.favorite ? "★ " : ""}{current.title}
                <span className="ml-2 font-semibold text-[var(--dim)]">{fmtTime(duration)} · {doc.storedFormat ?? ""}{` · ${soundBadge(current, doc)}`}</span></p>
            </div>
            {current.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{current.note}</p>}
            {doc.sourceNote && <p className="mt-0.5 break-all text-xs leading-5 text-[var(--dim)]">Source and licence: {doc.sourceNote}</p>}
            {doc.sunnyStatus === "pending" && <p role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-bold">Muse is processing audio: {doc.sunnyRequest}… It can be played as soon as it is ready.</p>}
            {doc.sunnyStatus === "failed" && doc.sunnyError && <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{doc.sunnyError}</p>}
            {current.url && <Waveform key={`${current.id}-${current.updated_at}`} url={current.url} />}
          </>)}
        <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
          <SectionTitle title="Game sound effects / music" info="Describe the sound and Muse generates it at once; or ask Muse to find explicitly free commercial-use audio online, brought in only after checking the licence, with source and licence written below the audio. Every new generation is a separate item in the sound list above and is not selected automatically; the original and earlier items stay unchanged. When Match selected sound is ticked in Settings, it matches the selected list file. Choose generation methods in the small settings icon to the right of Find free commercial-use audio. You can also describe it to Muse in chat." />
          {gen.with_recording && current?.url && <p className="mt-1 text-xs font-bold">Generating to match selected “{current.title}” (it stays unchanged)</p>}
          <textarea aria-label="Describe the game sound effect or music needed" value={gamePrompt} rows={2} {...FIELDS.requestGameAudio.prompt}
            placeholder="For example: a short coin ding; or light looping forest-level music"
            onChange={(e) => setGamePrompt(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5" aria-label="Sound source">
            {([["sfx", "Generate sound effect"], ["music", "Generate music"], ["free", "Find free commercial-use audio"]] as ["sfx" | "music" | "free", string][]).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={gameKind === k} className={chip(gameKind === k)} onClick={() => setGameKind(k)}>{l}</button>
            ))}
            <button type="button" aria-label="Generation settings" title="Generation settings" onClick={() => setGenOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--dim)]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <circle cx="12" cy="12" r="6.2" />
                <path strokeWidth="2.6" d="M12 2.6v3.2M12 18.2v3.2M2.6 12h3.2M18.2 12h3.2M5.4 5.4l2.3 2.3M16.3 16.3l2.3 2.3M18.6 5.4l-2.3 2.3M7.7 16.3l-2.3 2.3" />
              </svg>
            </button>
          </div>
          <button type="button" disabled={!!busy} onClick={() => void askGameAudio()}
            className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {gameKind === "free" ? "Ask Muse to find free commercial-use audio" : "Ask Muse to generate"}
          </button>
        </div>
        {schemeGroups.length > 0 && (
          <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
            <SectionTitle title="Scheme comparison" info="Schemes for one description sit together for preview one by one (others stop automatically). Select the file that fits to edit or download it below; the rest remain in the list." />
            {schemeGroups.slice(0, 3).map((g) => (
              <div key={g.key} className="mt-2.5">
                <p className="text-xs font-bold leading-5 text-[var(--dim)]">{g.kind === "sfx" ? "Sound effect" : "Music"} · Description: {g.prompt}</p>
                <div className="mt-1 space-y-1.5">
                  {g.items.map(({ audio: a, doc: d }) => (
                    <div key={a.id} className="rounded-xl bg-[var(--bg)] px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 text-sm font-bold">{d.generationSchemeLabel ?? "Generation schemes"}
                          <span className="ml-2 text-xs font-semibold text-[var(--dim)]">
                            {d.sunnyStatus === "pending" ? "Generating…" : d.sunnyStatus === "failed" ? "Could not be generated" : `${fmtTime(d.duration || 0)}${a.id === current?.id ? " · selected in list" : ""}`}{d.generationRecordingId ? ` · made to match “${titleOf(d.generationRecordingId) ?? "Selectedsound"}”` : ""}
                          </span></p>
                        {a.url && a.id !== current?.id && (
                          <button type="button" className="shrink-0 rounded-lg bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[var(--text)]"
                            aria-label={`Select this file: ${a.title}`}
                            onClick={() => void pick(a.id)}>Select this file</button>
                        )}
                      </div>
                      {a.note && <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{a.note}</p>}
                      {d.sunnyStatus === "failed" && d.sunnyError && (
                        <p role="alert" className="mt-0.5 text-xs font-semibold leading-5 text-[#c62f2f] dark:text-[#ff8a8a]">{d.sunnyError}</p>
                      )}
                      {a.url && (
                        <audio controls src={a.url} preload="none" data-scheme-compare="1"
                          aria-label={`Preview ${d.generationSchemeLabel ?? ""} scheme: ${a.title}`} className="mt-1.5 h-11 w-full"
                          onPlay={(e) => document.querySelectorAll<HTMLAudioElement>("audio[data-scheme-compare]").forEach((el) => { if (el !== e.currentTarget) el.pause(); })} />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {schemeGroups.length > 3 && <p className="mt-2 text-xs text-[var(--dim)]">Earlier descriptions are not listed here, but remain in the sound list above and Assets.</p>}
          </div>
        )}
        <VoicePacks
          packs={state.data?.voice_packs ?? []}
          selectedId={state.data?.selected_voice_pack_id ?? null}
          speeches={soundRows.flatMap(({ audio: a, doc: d }) => d?.voicePackId
            ? [{ id: a.id, title: a.title, status: d.sunnyStatus ?? "idle", error: d.sunnyError ?? "", url: a.url }]
            : [])}
          current={current ? { id: current.id, title: current.title, url: current.url } : null}
          getBuffer={() => bufferRef.current}
          onChanged={refresh} setMsg={setMsg} setErr={setErr}
        />
        {current && doc && (<>
            {current.url && (<>
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <h3 className="text-sm font-bold">Tell Muse how to process it</h3>
              <textarea aria-label="How Muse should process the audio" value={request} rows={2} {...FIELDS.requestAudioEdit.prompt}
                placeholder="For example: remove noise at the start and add light background music; or speak in chat"
                onChange={(e) => setRequest(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
              <button type="button" disabled={!!busy || doc.sunnyStatus === "pending"} onClick={() => void askMuse(request)}
                className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {doc.sunnyStatus === "pending" ? "Muse is processing…" : "Ask Muse to process from this"}
              </button>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Transcribe this audio to text and write the full text back to Audio")}>{transcribing ? "Transcribing…" : "Transcribe"}</button>
                <button type="button" className={`${btn} h-10`} onClick={() => void askMuse("Put this audio on the latest finished video in Video and write the combined video back to Video")}>Add to latest video</button>
              </div>
            </div>
            {(transcribing || doc.transcript) && (
              <section aria-label="Transcribed text" className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h3 className="text-sm font-bold">Transcribed text</h3>
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--dim)]">“{current.title}”</span>
                  {doc.transcript && <span className="shrink-0 text-xs text-[var(--dim)]">{doc.transcript.length} characters{doc.transcript.length > 300 ? " · scroll in the box for the full text" : ""}</span>}
                </div>
                {transcribing && <p role="status" className="mt-1.5 text-sm font-bold">Muse is transcribing… The full text will appear here{doc.transcript ? "; the previous transcript is below for now" : ""}.</p>}
                {doc.transcript && (
                  <div className="mt-1.5 max-h-[45vh] overflow-y-auto overscroll-contain rounded-xl bg-[var(--bg)] px-3 py-2.5 [-webkit-overflow-scrolling:touch]">
                    <p className="whitespace-pre-wrap break-words text-sm leading-7">{doc.transcript}</p>
                  </div>
                )}
              </section>
            )}
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <SectionTitle title="Vocal separation · Pitch" info="Muse processes the selected list file with open-source tools on the cloud machine. Results are new list items, not selected automatically, and the original stays put; you can also speak in chat. If a tool cannot run or produce it, you are told honestly and nothing else is substituted." />
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Remove background sound: vocal separation, voice only, removing background music and noise as far as possible")}>Remove background · Keep voice</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Vocal separation: background music only, remove the voice to make an accompaniment")}>Background music only</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Pitch change: male voice to female voice, same speed and clear")}>Male to female voice</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Pitch change: female voice to male voice, same speed and clear")}>Female to male voice</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Pitch change: raise pitch by 3 semitones, same speed")}>Raise pitch a little</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askMuse("Pitch change: lower pitch by 3 semitones, same speed")}>Lower pitch a little</button>
              </div>
            </div>
            <div className="mt-3"><SectionTitle title="Edit the selected file yourself" info="Each edit adds a new WAV file to the list, not selected automatically, and leaves the original put; select its circle to keep editing the new one. Browser noise reduction is simple; for heavy noise, ask Muse, as FFmpeg on the cloud machine is cleaner. Open-source credits: FFmpeg (LGPL/GPL), AudioMass (MIT), wavesurfer.js (BSD-3) and Tone.js (MIT), referenced for ideas and tools only, without copying interfaces." /></div>
            <div className="mt-1.5 space-y-1.5 rounded-2xl bg-[var(--surface)] p-2.5">
              <label className="flex items-center gap-2 text-sm font-bold"><span className="w-16">Selection start</span>
                <input type="range" aria-label="Selection start" min={0} max={Math.max(0.1, duration)} step={0.1} value={sel.from} className="min-w-0 flex-1"
                  onChange={(e) => setSel({ ...sel, from: Math.min(Number(e.target.value), sel.to) })} />
                <span className="w-12 text-right text-[var(--dim)]">{fmtTime(sel.from)}</span></label>
              <label className="flex items-center gap-2 text-sm font-bold"><span className="w-16">Selection end</span>
                <input type="range" aria-label="Selection end" min={0} max={Math.max(0.1, duration)} step={0.1} value={sel.to} className="min-w-0 flex-1"
                  onChange={(e) => setSel({ ...sel, to: Math.max(Number(e.target.value), sel.from) })} />
                <span className="w-12 text-right text-[var(--dim)]">{fmtTime(sel.to)}</span></label>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btn} onClick={() => void withBuffer((b) => sliceBuffer(b, sel.from, sel.to), "Cut to selection")}>Keep selection only</button>
                <button type="button" className={btn} onClick={() => void withBuffer((b) => sliceBuffer(b, sel.from, sel.to, true), "Delete selection")}>Delete selection</button>
                <label className={`${btn} flex cursor-pointer items-center`}>Join a clip
                  <input type="file" aria-label="Join an audio clip" className="sr-only" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void secondFile(f, "append"); }} /></label>
                <label className={`${btn} flex cursor-pointer items-center`}>Mix / background
                  <input type="file" aria-label="Mix background audio" className="sr-only" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void secondFile(f, "mix"); }} /></label>
              </div>
              {([["Volume", volume, setVolume, 10, 200, "%"], ["Speed", speed, setSpeed, 50, 200, "%"], ["Fade in/out", fade, setFade, 0, 5, "s"]] as [string, number, (n: number) => void, number, number, string][]).map(([l, v, set, min, max, unit]) => (
                <label key={l} className="flex items-center gap-2 text-sm font-bold"><span className="w-16">{l}</span>
                  <input type="range" aria-label={l} min={min} max={max} step={unit === "s" ? 0.5 : 5} value={v} className="min-w-0 flex-1" onChange={(e) => set(Number(e.target.value))} />
                  <span className="w-12 text-right text-[var(--dim)]">{v}{unit}</span></label>
              ))}
              {([["low", "low"], ["mid", "mid"], ["high", "high"]] as ["low" | "mid" | "high", string][]).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 text-sm font-bold"><span className="w-16">EQ {l}</span>
                  <input type="range" aria-label={`EQ ${l}`} min={-12} max={12} value={eq[k]} className="min-w-0 flex-1" onChange={(e) => setEq({ ...eq, [k]: Number(e.target.value) })} />
                  <span className="w-12 text-right text-[var(--dim)]">{eq[k]}dB</span></label>
              ))}
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" className="h-10 rounded-xl bg-[#1b2537] text-sm font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
                  onClick={() => void withBuffer((b) => render(b, b.duration / (speed / 100), (ctx, src) => {
                    const g = ctx.createGain(); const total = b.duration / (speed / 100);
                    g.gain.setValueAtTime(fade ? 0 : volume / 100, 0);
                    if (fade) { g.gain.linearRampToValueAtTime(volume / 100, Math.min(fade, total / 2)); g.gain.setValueAtTime(volume / 100, Math.max(total / 2, total - fade)); g.gain.linearRampToValueAtTime(0, total); }
                    const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 200; low.gain.value = eq.low;
                    const mid = ctx.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = 1000; mid.gain.value = eq.mid;
                    const high = ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4000; high.gain.value = eq.high;
                    src.connect(low); low.connect(mid); mid.connect(high); high.connect(g); g.connect(ctx.destination);
                  }, speed / 100), "Volume/speed/fade/EQ")}>Apply volume, speed and EQ</button>
                <button type="button" className={`${btn} h-10`}
                  onClick={() => void withBuffer((b) => render(b, b.duration, (ctx, src) => {
                    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 90;
                    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -42; comp.ratio.value = 8;
                    src.connect(hp); hp.connect(comp); comp.connect(ctx.destination);
                  }), "Noise reduction")}>Simple noise reduction</button>
              </div>
            </div>
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <SectionTitle title="Download" info="This downloads the selected list file. WAV and the current format download directly; Muse transcodes MP3/M4A/AAC/OGG/FLAC on the cloud machine as a new list item (not selected automatically), then you select and download it." />
              <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="audioExportformat">
                {[["wav", "WAV"], ["original", "currentformat"], ["mp3", "MP3"], ["m4a", "M4A"], ["aac", "AAC"], ["ogg", "OGG"], ["flac", "FLAC"]].map(([v, l]) => (
                  <button key={v} type="button" aria-label={`Export ${l}`} aria-pressed={format === v} className={chip(format === v)} onClick={() => setFormat(v ?? "wav")}>{l}</button>
                ))}
              </div>
              <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="audio-name">File name</label>
              <input id="audio-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
              <button type="button" disabled={!!busy} onClick={() => void download("download")}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">Download ({format === "original" ? doc.storedFormat ?? "current" : format.toUpperCase()})</button>
              <button type="button" className={`${btn} mt-2 h-11 w-full`} onClick={() => void download("share")}>Share</button>
            </div>
            </>)}
        </>)}
        <div className="mt-3 pb-4"><SectionTitle title="About Audio" info="Process audio files: MP3, WAV, M4A, AAC, OGG, FLAC and more. Mainly speak to Muse, who uses FFmpeg and other open-source tools on the cloud machine to process the selected list file (cut and join, noise reduction, mixing, transcription, transcoding and video sound). Results are new list items, not selected automatically, original data is never overwritten, and selecting the new circle plays it; the tools above also save a new file. Tap the waveform to jump there. You can also ask Muse in chat to process the selected file. New files start in the Temporary folder (deleted after 7 days by default; processed files follow the original folder); move them in Assets to the Audio default folder or a custom folder, or favourite them, to keep them permanently." /></div>
      </div>
      {genOpen && (
        <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label="Generation settings">
          <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
            <div className="mb-1 flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-lg font-bold">Generation settings</h2>
              <button type="button" aria-label="Close generation settings" onClick={() => setGenOpen(false)} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">×</button>
            </div>
            <div className="pb-4">
              <label className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 ${gen.with_recording ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                <input type="checkbox" aria-label="Match selected sound" checked={gen.with_recording}
                  onChange={(e) => saveGen({ ...gen, with_recording: e.target.checked })} className="mt-0.5 h-5 w-5 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold">Match selected sound</span>
                  <span className="block text-xs leading-5 text-[var(--dim)]">Ticked by default. Generate sound effect, Generate music and Find free commercial-use audio then match the duration, volume and content of the selected sound-list file. The selected file stays put and generations are separate items; without a playable selected file, the description is used alone. Untick it if you do not want matching.</span>
                </span>
              </label>
              <h3 className="mt-4 text-sm font-bold">Music generation methods<span className="ml-2 text-xs font-semibold text-[var(--dim)]">Multiple allowed; generate one track per tick to compare</span></h3>
              {schemeRows("music", MUSIC_SCHEMES)}
              <h3 className="mt-4 text-sm font-bold">Sound-effect generation methods<span className="ml-2 text-xs font-semibold text-[var(--dim)]">Multiple allowed; generate one clip per tick to compare</span></h3>
              {schemeRows("sfx", SFX_SCHEMES)}
              <p className="mt-2.5 text-xs leading-5 text-[var(--dim)]">All are synthesised by Muse on the cloud machine with different voices and methods, not human performance or real recording. Music without a stated duration is about 30 seconds by default and can loop. Choices are remembered on every device; after generation the description and list selection remain, so change schemes and generate again if needed. The original and every earlier clip stay unoverwritten, and schemes for one description can be previewed in Scheme comparison.</p>
              <button type="button" onClick={() => setGenOpen(false)}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
