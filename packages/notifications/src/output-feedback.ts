import {
  ApplicationError,
  OutputFeedbackInputSchema,
  type OutputFeedback,
  type OutputFeedbackInput,
  type OutputFeedbackSubject,
  outputFeedbackMessageId,
  type OutputResult,
  type ToolOrigin,
} from '@hh/contracts';
import type { StorageTransaction } from '@hh/storage';

const collection = 'output-feedback';
const recentCollection = 'output-feedback-recent';
const recentLimit = 20;
const key = (principal: string, requestId: string) => JSON.stringify([principal, requestId]);

export interface FeedbackOutput extends OutputResult, OutputFeedbackSubject {
  origin: ToolOrigin;
  goalId?: string;
}

export function storedFeedback(tx: StorageTransaction, principal: string, requestId: string) {
  return tx.get<OutputFeedback>(collection, key(principal, requestId));
}
export async function recentFeedback(tx: StorageTransaction, principal: string, at: Date) {
  const recent = await tx.get<string[]>(recentCollection, principal);
  if (!recent?.value.length) return [];
  const cutoff = +at - 30 * 24 * 60 * 60 * 1000;
  const rows = await tx.getMany<OutputFeedback>(collection, recent.value);
  return rows.map((row) => row.value).filter((value) => Date.parse(value.updatedAt) >= cutoff);
}

export async function feedbackFor(
  tx: StorageTransaction,
  principal: string,
  requestIds: readonly string[],
): Promise<Record<string, OutputFeedbackInput>> {
  if (!requestIds.length) return {};
  const ids = [...new Set(requestIds)].map((id) => key(principal, id));
  const rows = await tx.getMany<OutputFeedback>(collection, ids);
  return Object.fromEntries(
    rows.map(({ value }) => [
      value.requestId,
      { kind: value.kind, ...(value.reason && { reason: value.reason }) },
    ]),
  );
}

export async function setFeedback(
  tx: StorageTransaction,
  principal: string,
  output: FeedbackOutput,
  input: OutputFeedbackInput,
  now: () => Date,
  sourceGoalId?: string,
): Promise<OutputFeedback> {
  const messageId = outputFeedbackMessageId(output);
  if (!messageId || output.input.content.type !== 'text')
    throw new ApplicationError(
      'invalid_request',
      'Feedback requires a written proactive conversation message',
    );
  const parsed = OutputFeedbackInputSchema.safeParse(input);
  if (!parsed.success) throw new ApplicationError('invalid_request', 'Invalid output feedback');
  const { kind, reason } = parsed.data;
  const id = key(principal, output.requestId);
  const stored = await storedFeedback(tx, principal, output.requestId);
  if (stored?.value.kind === kind && (stored.value.reason ?? '') === (reason ?? ''))
    return stored.value;

  const trigger = output.origin.trigger;
  const sourceId =
    trigger?.kind === 'session'
      ? trigger.conversationId
      : trigger?.kind === 'human'
        ? trigger.messageId
        : trigger?.sourceId;
  const item = output.input.itemRef;
  const goalId =
    stored?.value.goalId ?? output.goalId ?? (item?.type === 'goal' ? item.id : sourceGoalId);
  const value: OutputFeedback = {
    requestId: output.requestId,
    conversationId: output.origin.conversationId,
    messageId,
    ...(goalId && { goalId }),
    source: {
      kind: trigger?.kind ?? 'unknown',
      ...(sourceId && { sourceId }),
      ...(trigger?.kind === 'session' && trigger.runId && { runId: trigger.runId }),
    },
    ...(item && { itemRef: item }),
    summary: (output.expression?.conversation ?? output.input.content.text).slice(0, 240),
    kind,
    ...(reason && { reason }),
    updatedAt: now().toISOString(),
  };
  const recent = await tx.get<string[]>(recentCollection, principal);
  await tx.put(collection, { id, expectedRevision: stored?.revision ?? null, value });
  await tx.put(recentCollection, {
    id: principal,
    expectedRevision: recent?.revision ?? null,
    value: [id, ...(recent?.value ?? []).filter((entry) => entry !== id)].slice(0, recentLimit),
  });
  return value;
}
