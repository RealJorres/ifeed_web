import { useQueryClient } from '@tanstack/react-query';
import { Check, CircleAlert, Info, Loader2, Utensils, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client.ts';
import { isCommandActive, useCreateFeedCommand, useFeedCommand } from '../api/hooks.ts';
import type { DeviceSummary, FeedCommand } from '../api/types.ts';
import { formatGrams, formatTime } from '../lib/format.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

export function FeedPanel({ device }: { device: DeviceSummary }) {
  const portions = device.feedPortionsG;
  const [chosen, setChosen] = useState<number | null>(null);
  // Falls back to the first portion if an admin's new limits removed the chosen one.
  const portion = chosen !== null && portions.includes(chosen) ? chosen : portions[0];
  const [confirming, setConfirming] = useState(false);
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  const qc = useQueryClient();
  const create = useCreateFeedCommand(device.deviceId);
  const command = useFeedCommand(trackedId);

  // Resume tracking a command that is already in flight (page reload, another user).
  const pendingId = device.feed.pendingCommandId;
  useEffect(() => {
    if (pendingId && pendingId !== dismissedId && pendingId !== trackedId) setTrackedId(pendingId);
  }, [pendingId, dismissedId, trackedId]);

  // When the command finishes, refresh everything it affects.
  const finished = command.data && !isCommandActive(command.data);
  useEffect(() => {
    if (!finished) return;
    void qc.invalidateQueries({ queryKey: ['devices'] });
    void qc.invalidateQueries({ queryKey: ['feed-events'] });
  }, [finished, qc]);

  const active = isCommandActive(command.data);
  const blockedReason = !device.feed.available && !active ? device.feed.reason : null;
  const disabled = !device.feed.available || active || create.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (portion !== undefined) setConfirming(true);
  };
  const confirm = () => {
    setConfirming(false);
    if (portion === undefined) return;
    create.mutate(portion, {
      onSuccess: ({ command: c }) => {
        setDismissedId(null);
        setTrackedId(c.commandId);
      },
    });
  };
  const dismiss = () => {
    setDismissedId(trackedId);
    setTrackedId(null);
    create.reset();
  };

  return (
    <section className="card" aria-labelledby="feed-title">
      <h2 id="feed-title" className="flex items-center gap-2 text-lg font-bold">
        <Utensils aria-hidden className="size-5" />
        Feed now
      </h2>

      <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
        <fieldset disabled={disabled} className="flex flex-col gap-3">
          <legend className="label">Portion</legend>
          {portion === undefined ? (
            <p className="text-slate-900">No portion fits this device's limits. An admin can change them in Settings.</p>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-2">
                {portions.map((g) => (
                  <button
                    key={g}
                    type="button"
                    aria-pressed={portion === g}
                    onClick={() => setChosen(g)}
                    className={`btn border-2 px-1 ${portion === g ? 'border-brand-900 bg-brand-900 text-white' : 'border-slate-500 bg-white text-slate-900'}`}
                  >
                    {formatGrams(g)}
                  </button>
                ))}
              </div>
              <button type="submit" className="btn-primary text-lg">
                {create.isPending ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <Utensils aria-hidden className="size-5" />}
                Feed {formatGrams(portion)}
              </button>
            </>
          )}
        </fieldset>
      </form>

      {blockedReason && (
        <p className="mt-3 flex gap-2 rounded-lg border-2 border-slate-400 bg-slate-100 p-3 text-slate-900">
          <Info aria-hidden className="mt-0.5 size-5 shrink-0" />
          <span>
            <strong>Feeding unavailable.</strong> {blockedReason}
          </span>
        </p>
      )}
      {create.error && (
        <p role="alert" className="mt-3 flex gap-2 rounded-lg border-2 border-red-700 bg-red-50 p-3 text-red-900">
          <CircleAlert aria-hidden className="mt-0.5 size-5 shrink-0" />
          {create.error instanceof ApiError ? create.error.message : 'Could not send the feeding command.'}
        </p>
      )}
      {command.data && <CommandProgress command={command.data} onDismiss={active ? undefined : dismiss} />}

      {portion !== undefined && (
        <ConfirmDialog
          open={confirming}
          title={`Dispense ${formatGrams(portion)} now?`}
          confirmLabel={`Yes, feed ${formatGrams(portion)}`}
          onConfirm={confirm}
          onCancel={() => setConfirming(false)}
        >
          The feeder at {device.name} will dispense {formatGrams(portion)} as soon as the base station picks up the command.
        </ConfirmDialog>
      )}
    </section>
  );
}

type StepState = 'done' | 'current' | 'todo' | 'error';

function CommandProgress({ command, onDismiss }: { command: FeedCommand; onDismiss?: () => void }) {
  const { status, result, portionG } = command;
  const fed = result.dispensedG ?? portionG;
  const steps: { label: string; state: StepState }[] = [
    { label: 'Queued', state: status === 'queued' ? 'current' : status === 'expired' ? 'error' : 'done' },
    {
      label: 'Sent to cage',
      state:
        status === 'queued' ? 'todo' : status === 'expired' ? 'todo' : status === 'delivered' ? 'current' : status === 'unconfirmed' ? 'error' : 'done',
    },
    {
      label: status === 'executed' ? `Fed ${formatGrams(fed)}` : status === 'failed' ? 'Failed' : `Fed ${formatGrams(portionG)}`,
      state: status === 'executed' ? 'done' : status === 'failed' ? 'error' : 'todo',
    },
  ];

  const messages: Partial<Record<FeedCommand['status'], { tone: 'ok' | 'bad'; text: string }>> = {
    queued: { tone: 'ok', text: `Waiting for the base station to pick up the command (until ${formatTime(command.expiresAt)}).` },
    delivered: { tone: 'ok', text: 'Sent to the cage. Waiting for the feeder to confirm…' },
    executed: { tone: 'ok', text: `Done. The feeder dispensed ${formatGrams(fed)} at ${formatTime(command.completedAt ?? command.createdAt)}.` },
    expired: { tone: 'bad', text: 'Not sent — the base station was offline. Nothing was fed.' },
    unconfirmed: { tone: 'bad', text: 'Sent, but no confirmation came back. Check the cage before feeding again.' },
    failed: {
      tone: 'bad',
      text: `The feeder reported: ${result.error ?? 'an unknown error'}.${result.dispensedG ? ` About ${formatGrams(result.dispensedG)} was dispensed before it stopped.` : ' Nothing was dispensed.'}`,
    },
  };
  const message = messages[status];

  return (
    <div className="mt-4 border-t border-slate-300 pt-4" aria-live="polite">
      <ol className="flex flex-col gap-2 sm:flex-row sm:gap-4">
        {steps.map((step) => (
          <li key={step.label} className="flex items-center gap-2">
            <StepIcon state={step.state} />
            <span className={step.state === 'todo' ? 'text-slate-600' : 'font-semibold'}>
              {step.label}
              <span className="sr-only"> ({step.state === 'current' ? 'in progress' : step.state === 'todo' ? 'not yet' : step.state})</span>
            </span>
          </li>
        ))}
      </ol>
      {message && (
        <p
          className={`mt-3 rounded-lg border-2 p-3 ${message.tone === 'bad' ? 'border-red-700 bg-red-50 font-semibold text-red-900' : 'border-slate-300 bg-slate-50 text-slate-900'}`}
        >
          {message.text}
        </p>
      )}
      {onDismiss && (
        <button type="button" className="btn-secondary mt-3 w-full sm:w-auto" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}

function StepIcon({ state }: { state: StepState }) {
  const base = 'flex size-7 shrink-0 items-center justify-center rounded-full border-2';
  if (state === 'done') return <span className={`${base} border-green-800 bg-green-800 text-white`}><Check aria-hidden className="size-4" /></span>;
  if (state === 'error') return <span className={`${base} border-red-700 bg-red-700 text-white`}><X aria-hidden className="size-4" /></span>;
  if (state === 'current') return <span className={`${base} border-brand-900 text-brand-900`}><Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /></span>;
  return <span className={`${base} border-slate-400`} />;
}
