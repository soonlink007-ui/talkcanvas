import { useEffect, useRef, useState } from "react";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiResponse } from "./api";
import { api } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";

type LiveFrames = ApiResponse<typeof api, "listLiveFrames">;
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour12: false });
const btn = "rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-3 py-2 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
async function toBase64(blob: Blob): Promise<string> { return bytesToBase64(new Uint8Array(await blob.arrayBuffer())); }
function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const a = document.createElement("a");
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Video offers only video formats: MP4 / WebM, whichever this browser can really record.
 *  JPG / PNG are image formats and appear only under Image frame, never mixed into video. */
type VideoFormat = { ext: "mp4" | "webm"; label: string; mime: string };
function supportedVideoFormats(): VideoFormat[] {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return [];
  const out: VideoFormat[] = [];
  if (MediaRecorder.isTypeSupported("video/mp4")) out.push({ ext: "mp4", label: "MP4", mime: "video/mp4" });
  const webm = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported(t));
  if (webm) out.push({ ext: "webm", label: "WebM", mime: webm });
  return out;
}

export function LiveVideo({ onCapturing, onGoPhoto, onGoVideo, onPhotoLinkResult }: {
  onCapturing: (on: boolean) => void; onGoPhoto: () => void; onGoVideo: () => void;
  onPhotoLinkResult: (link: PhotoLinkResult) => void;
}) {
  const qc = useQueryClient();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [frame, setFrame] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [placing, setPlacing] = useState(false);
  const sendingRef = useRef(false);
  const previewRef = useRef<HTMLDivElement | null>(null);
  // Frames kept in the Temporary folder, oldest to newest, updated in place as each frame is saved.
  const framesQuery = useQuery({
    queryKey: ["live-frames"], queryFn: () => api.listLiveFrames({}), refetchInterval: 5000,
  });
  const frames = framesQuery.data?.frames ?? [];
  const latest = frames[frames.length - 1];
  const preview = frames.find((f) => f.id === selectedId) ?? latest;
  const [clip, setClip] = useState<{ blob: Blob; url: string; ext: string } | null>(null);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const [fileName, setFileName] = useState("Live capture");
  // Two format groups stay separate: image frames are JPG/PNG, recorded video is MP4/WebM.
  const [frameFormat, setFrameFormat] = useState<"jpg" | "png">("jpg");
  const videoFormats = supportedVideoFormats();
  const [videoExt, setVideoExt] = useState<"mp4" | "webm">(() => supportedVideoFormats()[0]?.ext ?? "webm");
  const videoFormat = videoFormats.find((f) => f.ext === videoExt) ?? videoFormats[0];

  const grab = (quality = 0.85): HTMLCanvasElement | null => {
    const v = videoRef.current; if (!v || !v.videoWidth) return null;
    const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    void quality; return c;
  };
  const sendFrame = async () => {
    if (sendingRef.current) return; // do not stack frames while the previous upload is unfinished
    const c = grab(); if (!c) return;
    const dataUrl = c.toDataURL("image/jpeg", 0.85);
    setFrame(dataUrl);
    sendingRef.current = true;
    try {
      const d = new Date();
      const r = await api.saveLiveFrame({
        imageBase64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg",
        title: `live frame ${d.getMonth() + 1}/${d.getDate()} ${clock(d.toISOString())}`,
        width: c.width, height: c.height,
      });
      setErr("");
      qc.setQueryData<LiveFrames>(["live-frames"], (old) => {
        const kept = (old?.frames ?? []).filter((f) => !r.deleted_ids.includes(f.id) && f.id !== r.frame.id);
        const all = [...kept, { ...r.frame, number: 0, from_newest: 0 }];
        return {
          frames: all.map((f, i) => ({ ...f, number: i + 1, from_newest: all.length - i })),
          count: r.count, limit: old?.limit ?? 100, retention_days: old?.retention_days ?? 7,
        };
      });
    } catch { setErr("This frame did not reach the cloud machine. Trying again with the next frame."); }
    finally { sendingRef.current = false; }
  };
  const placeInPhoto = async () => {
    if (!preview) return;
    setPlacing(true); setErr("");
    try {
      const r = await api.openLiveFrameInPhoto({ id: preview.id });
      void qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      onGoPhoto();
      onPhotoLinkResult(r.link);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "This frame was not put into Photos. Please try again.");
      void framesQuery.refetch();
    } finally { setPlacing(false); }
  };
  // Handy frame deletion: deleting the selected frame or all frames (favourites stay) moves them into
  // the Temporary folder trash, marked deleted and no longer taking one of the latest 100 places; within the period they can be
  // restored from Assets. The list and numbers update in place.
  const dropFrames = (ids: number[]) => {
    qc.setQueryData<LiveFrames>(["live-frames"], (old) => {
      if (!old) return old;
      const kept = old.frames.filter((f) => !ids.includes(f.id));
      return {
        ...old,
        frames: kept.map((f, i) => ({ ...f, number: i + 1, from_newest: kept.length - i })),
        count: kept.length,
      };
    });
    void qc.invalidateQueries({ queryKey: ["drawings"] });
  };
  const deleteFrame = async (id: number, at: string) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id });
      if (selectedId === id) setSelectedId(null);
      dropFrames([id]);
      setMsg(`${clock(at)} frame deleted to the Temporary folder (trash); it can still be restored from Assets; ${trashDaysText(r.retention_days)}.`);
    } catch { setErr("This frame was not deleted. Please try again."); void framesQuery.refetch(); }
  };
  const deleteAllFrames = async () => {
    setErr("");
    try {
      const r = await api.deleteMany({ ids: frames.map((f) => f.id) });
      setSelectedId(null);
      dropFrames(r.deleted);
      const kept = frames.length - r.deleted.length;
      setMsg(`${r.deleted.length} frames deleted to the Temporary folder (trash)${kept ? `, with ${kept} favourites kept` : ""}; they can still be restored from Assets; ${trashDaysText(r.retention_days)}.${capturing ? "Capture is still running, so new frames will keep arriving." : ""}`);
    } catch { setErr("The frames were not deleted. Please try again."); void framesQuery.refetch(); }
  };
  const stop = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (recorderRef.current?.state !== "inactive") recorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    setCapturing(false); setWaiting(false); onCapturing(false);
  };
  useEffect(() => () => { stop(); }, // eslint-disable-next-line react-hooks/exhaustive-deps
  []);
  const start = async () => {
    setErr(""); setMsg("Capture starts in 2 seconds, avoiding recording what you are saying…"); setWaiting(true);
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setWaiting(false); setCapturing(true); onCapturing(true);
      setMsg("Capturing: one frame every 1.5 seconds goes to the Temporary folder, at most the latest 100, and Muse can see them all. Ask Muse what it sees.");
      void sendFrame();
      timerRef.current = setInterval(() => void sendFrame(), 1500);
    } catch {
      setWaiting(false);
      setErr("The camera did not open. Allow camera permission and tap Start capture again; if this browser does not support the camera, upload a photo in Photos.");
    }
  };
  const freeze = async () => {
    const c = grab(); if (!c) { setErr("No picture yet. Tap Start capture first."); return; }
    try {
      const enc = c.toDataURL("image/jpeg", 0.92);
      const saved = await api.uploadPhoto({
        title: `Live still ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`,
        document: JSON.stringify({ kind: "photo", width: c.width, height: c.height, originalFormat: "Camera", storedFormat: "JPEG", editLog: ["Live Video still"], sunnyStatus: "idle" }),
        imageBase64: enc.split(",")[1] ?? "", mimeType: "image/jpeg",
      });
      void qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg("Still saved to Photos and Assets.");
      onPhotoLinkResult(saved.link);
    } catch { setErr("The still was not saved. Please try again."); }
  };
  const toggleRecord = () => {
    if (recorderRef.current) { recorderRef.current.stop(); return; }
    const stream = streamRef.current; if (!stream) { setErr("Start capture first, then record a short clip."); return; }
    // Record in the format selected under Video below (only MP4 / WebM formats this device can really record are listed).
    const mime = videoFormat?.mime;
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      recorderRef.current = null; setRecording(false);
      const blob = new Blob(chunks, { type: rec.mimeType || "video/webm" });
      const ext = blob.type.includes("mp4") ? "mp4" : "webm";
      setClip({ blob, url: URL.createObjectURL(blob), ext });
      void (async () => {
        try {
          const poster = grab();
          await api.saveLiveClip({
            title: `Live Video ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`,
            videoBase64: await toBase64(blob), mimeType: blob.type,
            posterBase64: poster ? poster.toDataURL("image/jpeg", 0.85).split(",")[1] : undefined,
          });
          void qc.invalidateQueries({ queryKey: ["drawings"] });
          setMsg("This clip is saved in Video and can also be downloaded below.");
        } catch { setErr("This clip did not reach the cloud machine, but it can still be downloaded below."); }
      })();
    };
    recorderRef.current = rec; rec.start(250); setRecording(true);
    setTimeout(() => { if (recorderRef.current === rec) rec.stop(); }, 30000);
  };
  const downloadFrame = async () => {
    let c = grab();
    const stored = frame || preview?.imageUrl || "";
    if (!c && stored) {
      // If the camera has stopped, use the selected frame below (or the latest), converted to the chosen JPG / PNG rather than mislabelled.
      const img = new Image();
      await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("frame")); img.src = stored; })
        .catch(() => undefined);
      if (img.naturalWidth) {
        c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
      }
    }
    if (!c) { setErr("There is no picture to download yet."); return; }
    const dataUrl = c.toDataURL(frameFormat === "png" ? "image/png" : "image/jpeg", 0.92);
    downloadBlob(await (await fetch(dataUrl)).blob(), `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "Live capture"}.${frameFormat}`);
    setMsg("Image frame downloaded");
  };

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        <p className="text-sm leading-6 text-[var(--dim)]">The camera captures pictures, and you can ask Muse, “What plant do you see?” This is not a continuous live stream: it takes one frame every 1.5 seconds and stores it in the Temporary folder in Assets (deleted after 7 days), keeping at most the latest 100, about 150 seconds; frame 101 removes the oldest. Muse can see and discuss all these frames. Choose one you like and put it in Photos to keep editing. Capture starts 2 seconds after you tap Start, avoiding recording what you are saying.</p>
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" disabled={capturing || waiting} onClick={() => void start()}
            className="h-14 rounded-2xl bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)] disabled:opacity-50">
            {waiting ? "Starting in 2 seconds…" : capturing ? "Capturing" : "Start capture"}
          </button>
          <button type="button" disabled={!capturing} onClick={stop}
            className="h-14 rounded-2xl bg-[#1b2537] text-lg font-bold text-white disabled:opacity-40 dark:bg-[#eef2f8] dark:text-[#1b2537]">Stop</button>
        </div>
        <video ref={videoRef} playsInline muted aria-label="Camera preview"
          className={`mt-3 w-full rounded-xl bg-black ${capturing ? "" : "hidden"}`} />
        {!capturing && !frame && (
          <div className="mt-3 flex aspect-video w-full items-center justify-center rounded-xl bg-[var(--surface)] px-4 text-center text-sm text-[var(--dim)]">
            Tap Start capture to open the camera; the picture will appear here.
          </div>
        )}
        <div ref={previewRef} className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 text-base font-bold">
              Recent frames{frames.length ? ` (${frames.length} / 100)` : ""}
            </h3>
            {frames.length > 0 && (
              <DeleteButton label="Delete all frames" confirmLabel="Confirm delete all to trash (keep favourites)" onDelete={deleteAllFrames} />
            )}
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
            One frame every 1.5 seconds, with only the latest 100 kept in the Temporary folder (about 150 seconds), deleted after 7 days. Tap any frame below to see it large, then put it in Photos to edit; or tell Muse “put the third frame from the end in Photos”, or give the time on the frame. The Photos copy is independent, so later rolling deletion does not affect it. Delete the selected frame with Delete this frame, or use Delete all frames above (favourites stay): deletion first goes to the Temporary folder trash, marked deleted, can be restored from Assets within 7 days, and is automatically deleted only if not moved out.
          </p>
          {framesQuery.isPending ? (
            <p className="mt-2 text-sm text-[var(--dim)]">Reading frames in the Temporary folder…</p>
          ) : framesQuery.isError ? (
            <div className="mt-2 flex items-center gap-2">
              <p role="alert" className="text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">The frames could not be read.</p>
              <button type="button" className={btn} onClick={() => void framesQuery.refetch()}>Read again</button>
            </div>
          ) : preview ? (
            <>
              <p className="mt-2 text-sm font-bold">
                {preview.id === latest?.id && selectedId == null ? "Latest frame" : `Frame ${preview.number} · ${preview.from_newest} from newest`}
                {" · "}{clock(preview.captured_at)}
              </p>
              {preview.imageUrl && (
                <img src={capturing && selectedId == null && frame ? frame : preview.imageUrl}
                  alt={`live frame ${clock(preview.captured_at)}`} className="mt-1.5 w-full rounded-xl bg-white" />
              )}
              <button type="button" disabled={placing} onClick={() => void placeInPhoto()}
                className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {placing ? "Putting it in Photos…" : `Put the ${clock(preview.captured_at)} frame in Photos to edit`}
              </button>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <DeleteButton key={preview.id} label={`Delete this frame${preview.favorite ? " (favourited)" : ""}`}
                  onDelete={() => deleteFrame(preview.id, preview.captured_at)} />
                {selectedId != null && (
                  <button type="button" className={`${btn} h-10`} onClick={() => setSelectedId(null)}>
                    Back to latest frame
                  </button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-5" aria-label="Recent live frames">
                {[...frames].reverse().map((f) => (
                  <button key={f.id} type="button"
                    aria-label={`Select frame ${f.number}, ${clock(f.captured_at)}`}
                    aria-pressed={preview.id === f.id}
                    onClick={() => {
                      setSelectedId(f.id);
                      previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    className={`overflow-hidden rounded-lg text-left ${preview.id === f.id ? "ring-2 ring-[var(--accent)]" : ""}`}>
                    {f.imageUrl
                      ? <img src={f.imageUrl} alt="" loading="lazy" className="aspect-[4/3] w-full bg-black object-cover" />
                      : <span className="block aspect-[4/3] w-full bg-[var(--surface)]" />}
                    <span className="block bg-[var(--surface)] px-1 py-0.5 text-[10px] font-bold leading-4">
                      {clock(f.captured_at)}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-2 text-sm leading-6 text-[var(--dim)]">No frames yet. Tap Start capture above; another appears here every 1.5 seconds, up to the latest 100.</p>
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          <button type="button" className={`${btn} h-12`} disabled={!capturing} onClick={() => void freeze()}>Save still</button>
          <button type="button" className={`${btn} h-12`} disabled={!capturing} onClick={toggleRecord}>{recording ? "Stop recording" : `Record a clip${videoFormat ? ` ${videoFormat.label}` : ""} (up to 30 seconds)`}</button>
        </div>
        {clip && <video src={clip.url} controls playsInline aria-label="Clip just recorded" className="mt-3 w-full rounded-xl bg-black" />}
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
          <h3 className="text-base font-bold">Download</h3>
          <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="live-name">File name</label>
          <input id="live-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
            className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
          {/* Video and image frames are different things, with formats clearly grouped: video is only MP4/WebM,
              JPG/PNG only under Image frame. */}
          <h4 className="mt-3 text-sm font-bold">Video (recorded clip)</h4>
          {videoFormats.length > 0 ? (
            <>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
                Video format. Choose before recording; the record button above uses it.
                {videoFormats.length === 1 ? `This browser can record only ${videoFormats[0]?.label}; formats it cannot record are not listed.` : ""}
              </p>
              <div className="mt-1.5 flex gap-1.5" aria-label="videoformat">
                {videoFormats.map((f) => (
                  <button key={f.ext} type="button" aria-label={`videoformat ${f.label}`} aria-pressed={videoFormat?.ext === f.ext}
                    className={chip(videoFormat?.ext === f.ext)} onClick={() => setVideoExt(f.ext)}>{f.label}</button>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">This browser did not report which video format it can record. Recording will use its own default, and the button will name the actual format afterwards.</p>
          )}
          {clip ? (
            <>
              <button type="button" onClick={() => downloadBlob(clip.blob, `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "Live capture"}.${clip.ext}`)}
                className="mt-2 h-12 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">Download this video clip ({clip.ext.toUpperCase()})</button>
              {videoFormat && clip.ext !== videoFormat.ext && (
                <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">The recorded clip is {clip.ext.toUpperCase()}; to make {videoFormat.label}, record another clip with the new choice rather than renaming the old file.</p>
              )}
            </>
          ) : (
            <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">No video recorded yet. After starting capture, tap Record a clip above; it can be downloaded here when done.</p>
          )}
          <h4 className="mt-4 border-t border-[var(--border)] pt-3 text-sm font-bold">Image frame (one picture of the current view)</h4>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">This is a still image, not video, so it uses image formats.</p>
          <div className="mt-1.5 flex gap-1.5" aria-label="Image frame format">
            {(["jpg", "png"] as const).map((f) => <button key={f} type="button" aria-label={`Image frame format ${f.toUpperCase()}`} aria-pressed={frameFormat === f} className={chip(frameFormat === f)} onClick={() => setFrameFormat(f)}>{f.toUpperCase()}</button>)}
          </div>
          <button type="button" onClick={() => void downloadFrame()}
            className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">Download image frame ({frameFormat.toUpperCase()})</button>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button type="button" className={`${btn} h-11`} onClick={onGoPhoto}>Go to Photos</button>
            <button type="button" className={`${btn} h-11`} onClick={onGoVideo}>Process in Video</button>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">You can also tell Muse where to put captured pictures and video, and Muse will place and process them as you ask.</p>
        </div>
      </div>
    </div>
  );
}
