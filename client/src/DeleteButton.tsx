import { useState } from "react";

/** How long deleted work waits in the Temporary folder bin, in the folder's
 *  own actual days (7 unless the user changed it). */
export function trashDaysText(days: number): string {
  return days > 0
    ? `${days}  days without being restored or moved to another folder before it is automatically deleted`
    : "The Temporary folder does not currently delete automatically, so it can be restored at any time";
}

/** A handy delete button beside the content, with no need to hunt in Assets. The first tap changes it to
 *  Confirm delete / Cancel to prevent accidental taps; confirming moves it into the Temporary folder
 *  trash rather than destroying it, so it can be restored from Assets within the retention period.
 *  onDelete handles success and failure messages; this only manages two-step confirmation and busy state. */
export function DeleteButton({ label, confirmLabel = "Confirm delete to trash", onDelete, className = "", ariaLabel }: {
  label: string; confirmLabel?: string; onDelete: () => Promise<void>; className?: string; ariaLabel?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirming) {
    return (
      <button type="button" aria-label={ariaLabel} onClick={() => setConfirming(true)}
        className={`shrink-0 rounded-lg border border-[#c62f2f] bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[#c62f2f] dark:border-[#ff8a8a] dark:text-[#ff8a8a] ${className}`}>
        {label}
      </button>
    );
  }
  return (
    <span className={`flex shrink-0 flex-wrap gap-1.5 ${className}`}>
      <button type="button" disabled={busy} aria-label={`Confirm ${ariaLabel ?? label}`}
        className="rounded-lg bg-[#c62f2f] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
        onClick={() => void (async () => {
          setBusy(true);
          try { await onDelete(); } finally { setBusy(false); setConfirming(false); }
        })()}>
        {busy ? "Deleting…" : confirmLabel}
      </button>
      <button type="button" disabled={busy} aria-label={`Cancel ${ariaLabel ?? label}`}
        className="rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40"
        onClick={() => setConfirming(false)}>
        Cancel
      </button>
    </span>
  );
}
