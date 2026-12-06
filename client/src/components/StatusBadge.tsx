import { AlertTriangle, CheckCircle2, HelpCircle, OctagonAlert } from 'lucide-react';
import type { Level } from '../lib/status.ts';

const STYLES: Record<Level, { label: string; className: string; Icon: typeof CheckCircle2 }> = {
  ok: { label: 'OK', className: 'bg-green-100 text-green-900 border-green-700', Icon: CheckCircle2 },
  warning: { label: 'Warning', className: 'bg-amber-100 text-amber-950 border-amber-600', Icon: AlertTriangle },
  critical: { label: 'Critical', className: 'bg-red-100 text-red-900 border-red-700', Icon: OctagonAlert },
  unknown: { label: 'No reading', className: 'bg-slate-100 text-slate-800 border-slate-500', Icon: HelpCircle },
};

/** Status is always icon + text, never color alone. */
/** `stale`: the status describes old data, so it is labelled "Last: …" and drawn neutral. */
export function StatusBadge({ level, label, stale }: { level: Level; label?: string; stale?: boolean }) {
  const { className, Icon, label: defaultLabel } = STYLES[level];
  const text = label ?? defaultLabel;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm font-semibold ${stale ? STYLES.unknown.className : className}`}
    >
      <Icon aria-hidden className="size-4" />
      {stale ? `Last: ${text}` : text}
    </span>
  );
}
