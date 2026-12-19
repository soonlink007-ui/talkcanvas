// Multiple devices: the same Muse account opens TalkCanvas on several devices, with one copy of the content in the cloud,
// automatically synchronised; each device may have its own tab and pan/zoom view. This is this
// device identity, automatically recognised name, and the current-control-device radio list in Settings.
// The board page cannot see which device has Muse voice chat: when Muse knows,
// it marks it (setVoiceChatDevice), with a “Voice chat is on this device” fallback here.
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

export type DeviceControl = ApiResponse<typeof api, "getDeviceControl">;
export type BoardDevice = DeviceControl["devices"][number];

export const AREA_LABELS: Record<string, string> = {
  sketch: "Sketch", pixel: "Pixel 2D", pixel3d: "Pixel 3D", three: "3D", ai: "AI Image",
  photo: "Photos", video: "Video", audio: "Audio", live: "Live Video",
  gallery: "Assets", settings: "Settings", help: "Help",
};

const ID_KEY = "talkcanvas-board-device-id";
let sessionId = "";

/** This screen's stable id, kept in this browser's local storage. A
 *  cleared browser, or a second browser on one machine, reads as another
 *  screen — which is honest, because it is another window on the board. */
export function boardDeviceId(): string {
  try {
    const kept = localStorage.getItem(ID_KEY);
    if (kept && kept.length >= 8) return kept;
    const made = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(ID_KEY, made);
    return made;
  } catch {
    sessionId ||= `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return sessionId;
  }
}

/** What this screen can honestly say about itself: the family and the
 *  screen size, never the whole user agent. The user can rename it to
 *  Redmi phone / Mac mini / iPad Pro in Settings, and that name wins. */
export function inferredDevice(): { inferredName: string; kind: "phone" | "tablet" | "computer" | "unknown"; detail: string } {
  const ua = navigator.userAgent ?? "";
  const touch = navigator.maxTouchPoints ?? 0;
  const w = Math.round(window.screen?.width ?? 0);
  const h = Math.round(window.screen?.height ?? 0);
  const screen = w && h ? `${w}×${h}` : "";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\//.test(ua) ? "Firefox"
    : /CriOS\/|Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "";
  const say = (inferredName: string, kind: "phone" | "tablet" | "computer" | "unknown", system: string) => ({
    inferredName,
    kind,
    detail: [system, browser, screen].filter(Boolean).join(" · ").slice(0, 80),
  });
  if (/iPhone|iPod/i.test(ua)) return say("iPhone", "phone", "iOS");
  // An iPad in desktop mode calls itself a Mac; the touchscreen gives it away.
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1)) return say("iPad", "tablet", "iPadOS");
  if (/Android/i.test(ua)) {
    const model = /Android[^;]*;\s*([^;)]+?)(?:\s+Build|\))/.exec(ua)?.[1]?.trim() ?? "";
    const tablet = Math.min(w, h) >= 600 && !/Mobile/i.test(ua);
    return say(tablet ? "Android tablet" : "Android phone", tablet ? "tablet" : "phone", model && model.length <= 28 ? `Android ${model}` : "Android");
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return say("Mac computer", "computer", "macOS");
  if (/Windows/i.test(ua)) return say("Windows computer", "computer", "Windows");
  if (/CrOS/i.test(ua)) return say("Chromebook", "computer", "ChromeOS");
  if (/Linux/i.test(ua)) return say("Linux computer", "computer", "Linux");
  return say("This device", "unknown", "");
}

function seenLabel(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hours ago`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const SOURCE_LABELS: Record<DeviceControl["control"]["source"], string> = {
  manual: "chosen manually",
  voice: "voice chat and board are both on this device",
  only_online: "the only device online",
  recent: "several devices online and voice not identified yet, so the most recently used one",
  none: "no device is online",
};

/** Where that screen is looking, in words: its own display area, kept
 *  per device on the server and never copied to another screen. */
function viewLabel(d: BoardDevice): string {
  const v = d.views;
  if (!v) return "";
  if (d.area === "sketch") return `Paper view ${Math.round(v.sketch.scale * 100)}%`;
  if (d.area === "pixel") return `Pixel view ${Math.round(v.pixel.scale * 100)}%`;
  if (d.area === "pixel3d" || d.area === "three") {
    const panned = Math.abs(v.camera.tx) > 0.5 || Math.abs(v.camera.tz) > 0.5 || Math.abs(v.camera.ty - 3) > 0.5;
    return `3D view distance ${Math.round(v.camera.distance)}${panned ? " · panned" : ""}`;
  }
  return "";
}

function Badge({ children, strong }: { children: string; strong?: boolean }) {
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
      strong ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--bg)] text-[var(--dim)]"
    }`}>
      {children}
    </span>
  );
}

export function DeviceSettings({
  state,
  thisId,
  onState,
}: {
  state: DeviceControl | null;
  thisId: string;
  onState: (next: DeviceControl) => void;
}) {
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [name, setName] = useState("");
  const mine = state?.devices.find((d) => d.id === thisId) ?? null;
  // The rename box follows the saved name until the user starts typing in it.
  const [nameTouched, setNameTouched] = useState(false);
  useEffect(() => {
    if (!nameTouched) setName(mine?.custom_name ?? "");
  }, [mine?.custom_name, nameTouched]);

  const run = useMutation({
    mutationFn: async (input:
      | { kind: "control"; deviceId: string | null }
      | { kind: "voice"; deviceId: string | null }
      | { kind: "rename"; name: string }) => {
      if (input.kind === "control") return { next: await api.setControlDevice({ deviceId: input.deviceId }), input };
      if (input.kind === "voice") return { next: await api.setVoiceChatDevice({ deviceId: input.deviceId }), input };
      return { next: await api.renameBoardDevice({ deviceId: thisId, name: input.name }), input };
    },
    onSuccess: ({ next, input }) => {
      onState(next);
      setErr("");
      const chosen = next.devices.find((d) => d.id === next.control.device_id);
      setMsg(input.kind === "rename"
        ? "Name saved. The device list will use it."
        : input.kind === "voice"
          ? input.deviceId ? "Noted: voice chat is on this device. Without a manual choice, this is controlled by default." : "Voice-chat marker cleared."
          : input.deviceId
            ? `Now controlling: ${chosen?.name ?? "the selected device"}. When you talk to Muse, discussion and new versions use that device.`
            : `Back to automatic${chosen ? `; now controlling ${chosen.name}` : ""}.`);
      if (input.kind === "rename") setNameTouched(false);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "That did not work. Please try again."),
  });

  const control = state?.control;
  const chosen = state?.devices.find((d) => d.id === control?.device_id) ?? null;
  const row = (active: boolean, disabled = false) =>
    `flex w-full items-start gap-2.5 rounded-xl border-2 p-2.5 text-left ${
      active ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)] bg-[var(--surface)]"
    } ${disabled ? "opacity-55" : ""}`;

  return (
    <section aria-label="Current control device" className="rounded-2xl bg-[var(--surface)] p-3">
      <p className="text-sm font-bold">Current control device</p>
      <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
        The content is one copy in the cloud: change it on one device and the others see the same content within seconds, while tabs and views can differ.
        Choose here which device to control while talking to Muse — if you speak on the phone but the board is only on a computer or iPad, choose that one.
        The list shows online devices only and removes one after about ninety seconds without a heartbeat; if the selected device goes offline, control temporarily falls back. Details are in Help.
      </p>
      {state && (
        <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm font-bold leading-6">
          {chosen
            ? <>Now controlling: {chosen.name}{chosen.id === thisId ? " (this device)" : ""} · {control ? SOURCE_LABELS[control.source] : ""}{control?.manual_name && !control.manual_online ? ` · your chosen ${control.manual_name} is offline, so control has temporarily fallen back and will resume when it returns` : ""}</>
            : "No device is online. Open the board on one and it will appear here."}
        </p>
      )}
      {!state ? (
        <p role="status" className="mt-2 text-sm font-semibold text-[var(--dim)]">Checking which devices have the board open…</p>
      ) : (
        <div className="mt-2.5 space-y-1.5" role="radiogroup" aria-label="Choose the device to control">
          <button
            type="button"
            role="radio"
            aria-checked={!control?.manual_device_id}
            aria-label="Choose controlled device automatically"
            disabled={run.isPending}
            className={row(!control?.manual_device_id)}
            onClick={() => run.mutate({ kind: "control", deviceId: null })}
          >
            <span aria-hidden="true" className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${!control?.manual_device_id ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
              {!control?.manual_device_id && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">Automatic (default)</span>
              <span className="block text-xs leading-5 text-[var(--dim)]">
                The device with both voice chat and TalkCanvas open; if only one is online, that one.
              </span>
            </span>
          </button>
          {state.devices.map((d) => {
            const active = control?.manual_device_id === d.id;
            const isChosen = control?.device_id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`control  ${d.name}${d.id === thisId ? " (this device)" : ""}${d.online ? "" : ", offline and cannot be selected"}`}
                disabled={run.isPending || !d.online}
                className={row(active, !d.online)}
                onClick={() => run.mutate({ kind: "control", deviceId: d.id })}
              >
                <span aria-hidden="true" className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${active ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
                  {active && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold">{d.name}</span>
                    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${d.online ? "bg-[#2e9e5b]" : "bg-[var(--border)]"}`} />
                    <span className="text-xs font-semibold text-[var(--dim)]">{d.online ? "Online" : `Offline · ${seenLabel(d.last_seen_at)}`}</span>
                    {d.id === thisId && <Badge>This device</Badge>}
                    {control?.voice_device_id === d.id && <Badge>Voice chat</Badge>}
                    {isChosen && <Badge strong>Current control </Badge>}
                  </span>
                  <span className="mt-0.5 block text-xs leading-5 text-[var(--dim)]">
                    {[d.detail, `On ${AREA_LABELS[d.area] ?? d.area}`, d.current_title, viewLabel(d)].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            );
          })}
          {!state.devices.length && (
            <p className="text-sm leading-6 text-[var(--dim)]">No device has registered yet. This device has the board open and will appear within seconds.</p>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={run.isPending || !state}
          className="h-10 rounded-xl bg-[var(--bg)] px-3 text-sm font-bold disabled:opacity-40"
          onClick={() => run.mutate({ kind: "voice", deviceId: control?.voice_device_id === thisId ? null : thisId })}
        >
          {control?.voice_device_id === thisId ? "Voice chat is no longer on this device" : "Voice chat is on this device"}
        </button>
        <span className="min-w-0 flex-1 self-center text-xs leading-5 text-[var(--dim)]">
          The board page cannot see which device has Muse’s microphone. Muse identifies it when it knows; if it is wrong or missing, tap this on the device you are speaking on.
        </span>
      </div>
      <label className="mt-3 block text-sm font-semibold text-[var(--dim)]" htmlFor="board-device-name">
        This device’s name (name it when similar devices are hard to tell apart, such as Redmi phone, Mac mini or iPad Pro)
      </label>
      <div className="mt-1 flex gap-1.5">
        <input
          id="board-device-name"
          {...FIELDS.renameBoardDevice.name}
          value={name}
          placeholder={mine?.inferred_name ?? "This device’s name"}
          onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
          className="h-10 min-w-0 flex-1 rounded-xl bg-[var(--bg)] px-3 text-sm font-semibold"
        />
        <button
          type="button"
          disabled={run.isPending || !mine}
          className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40"
          onClick={() => run.mutate({ kind: "rename", name: name.trim() })}
        >
          Save name
        </button>
      </div>
      {msg && <p role="status" className="mt-2 text-sm font-semibold leading-6">{msg}</p>}
      {err && <p role="alert" className="mt-2 text-sm font-semibold leading-6 text-[var(--accent)]">{err}</p>}
    </section>
  );
}
