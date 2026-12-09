import type { OutputFeedbackInput } from '@hh/contracts';
import { Button } from '@heroui/react/button';
import { Input } from '@heroui/react/input';
import { useEffect, useRef, useState } from 'react';
import { client } from '../../../host/chat-client.js';
import { t } from '../../../i18n/locale.js';
import { FeedbackToast } from '../../../ui/result-toast.js';

export function OutputFeedbackControls({
  requestId,
  feedback,
}: {
  requestId: string;
  feedback: OutputFeedbackInput | undefined;
}) {
  const [saved, setSaved] = useState(feedback);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const saving = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const kind = feedback?.kind;
  const reason = feedback?.reason;
  useEffect(() => {
    setSaved(kind ? { kind, ...(reason && { reason }) } : undefined);
  }, [kind, reason]);

  async function save(input: OutputFeedbackInput) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await client.setOutputFeedback(requestId, input);
      setSaved(result);
      setDraft(undefined);
      if (draft !== undefined) requestAnimationFrame(() => editButton.current?.focus());
    } catch {
      setFailed(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="output-feedback" role="group" aria-label={t('desktop.outputFeedback.label')}>
      <div className="output-feedback-actions">
        {(['useful', 'less_like_this'] as const).map((choice) => (
          <Button
            key={choice}
            size="sm"
            variant={saved?.kind === choice ? 'secondary' : 'ghost'}
            aria-pressed={saved?.kind === choice}
            isDisabled={busy}
            onPress={() => {
              if (saved?.kind !== choice) void save({ kind: choice });
            }}
          >
            {t(
              choice === 'useful' ? 'desktop.outputFeedback.useful' : 'desktop.outputFeedback.less',
            )}
          </Button>
        ))}
        {saved && (
          <Button
            ref={editButton}
            size="sm"
            variant="ghost"
            aria-expanded={draft !== undefined}
            isDisabled={busy}
            onPress={() => setDraft(draft === undefined ? (saved.reason ?? '') : undefined)}
          >
            {t(
              saved.reason
                ? 'desktop.outputFeedback.editReason'
                : 'desktop.outputFeedback.addReason',
            )}
          </Button>
        )}
      </div>
      {saved && draft !== undefined && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = draft.trim();
            void save({ kind: saved.kind, ...(trimmed && { reason: trimmed }) });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy) {
              event.stopPropagation();
              setDraft(undefined);
              editButton.current?.focus();
            }
          }}
        >
          <Input
            autoFocus
            maxLength={240}
            aria-label={t('desktop.outputFeedback.reason')}
            placeholder={t('desktop.outputFeedback.reason')}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" variant="secondary" size="sm" isDisabled={busy}>
            {t('desktop.action.save')}
          </Button>
        </form>
      )}
      {failed && <FeedbackToast tone="danger">{t('desktop.outputFeedback.error')}</FeedbackToast>}
    </div>
  );
}
