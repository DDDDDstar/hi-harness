import { createHash } from 'node:crypto';
import type { ToolService } from '@hh/tools';
import { z } from 'zod';
import {
  ApplicationError,
  dataScopeKey,
  type Event,
  type EventTarget,
  type JsonValue,
  type MemoryRecallItem,
  type RequestContext,
} from '@hh/contracts';
import type { ConversationService } from '@hh/conversations';
import type { EventService } from '@hh/events';
import { canonical } from '@hh/harness-adapter';
import type { MemoryService } from '@hh/memory';
import {
  generatedMemoryIdPrefix,
  type MemoryGenerationProjection,
  type MemoryRecord,
  type MemoryService as GeneratedMemoryService,
} from '@hh/memory/generation';
import type { SqliteStorageHandle } from '@hh/storage';
import type { RuntimeServiceDependencies } from '../../api.js';

const input = z.strictObject({
  path: z.string().min(1).max(512),
  from: z.number().int().positive().default(1),
  lines: z.number().int().min(1).max(120).default(120),
});
const searchInput = z.strictObject({
  query: z.string().trim().min(1).max(4096),
  currentSource: z
    .json()
    .optional()
    .describe('Current authorized source locator, as required by the distribution.'),
});

const verifiedSourceIdentity = z
  .record(z.string(), z.json())
  .refine((value) => Object.keys(value).length > 0);

export interface LocalMemoryReader {
  store: Pick<MemoryService, 'get' | 'recall'>;
  projection: Pick<MemoryGenerationProjection, 'filterForConversation'>;
  generated: Pick<GeneratedMemoryService, 'get'>;
}

/** What one memory_search_local call handed to a Goal run for history insight dedupe. */
export interface IssuedMemorySearch {
  /** Present when the distribution verified the current source for this search. */
  sourceKey?: string;
  /** Publishable candidate memoryIds, with the generated revision each excerpt came from. */
  history: ReadonlyMap<string, number | undefined>;
}

/**
 * Evidence keys are valid only in the run that searched. One publication takes its keys from one
 * search: that search's sourceKey when it verified one, plus at least one of its candidates.
 */
export interface IssuedMemoryEvidence {
  issue(context: RequestContext, goalId: string, runId: string, search: IssuedMemorySearch): void;
  has(
    context: RequestContext,
    goalId: string,
    runId: string,
    keys: readonly string[],
  ): Promise<boolean>;
}

const historyRecallTopK = 5;
const issuedRunLimit = 500;
const issuedSearchesPerRun = 32;

/** The candidate keys when every key came from this search, including its sourceKey if any. */
function historyKeys(search: IssuedMemorySearch, keys: readonly string[]) {
  const history = keys.filter((key) => key !== search.sourceKey);
  const sourced = search.sourceKey === undefined || history.length === keys.length - 1;
  return sourced && history.length > 0 && history.every((key) => search.history.has(key))
    ? history
    : undefined;
}

/** Held in process memory and bounded to recent runs and searches. */
export function createIssuedMemoryEvidence(
  local: () => LocalMemoryReader | undefined,
): IssuedMemoryEvidence {
  const runs = new Map<string, Map<string, IssuedMemorySearch>>();
  const runKey = (context: RequestContext, goalId: string, runId: string) =>
    JSON.stringify([dataScopeKey(context.scope), context.principalId, goalId, runId]);
  // A revision recorded at search time must still be the live one when the insight is published.
  async function current(context: RequestContext, memoryId: string, revision: number) {
    const generated = local()?.generated;
    if (!generated) return false;
    const record = await generated
      .get(context, memoryId.slice(generatedMemoryIdPrefix.length))
      .catch((e: unknown) => {
        if (e instanceof ApplicationError && e.code === 'not_found') return undefined;
        throw e;
      });
    return record?.revision === revision;
  }
  return {
    issue(context, goalId, runId, search) {
      const id = runKey(context, goalId, runId);
      const searches = runs.get(id) ?? new Map<string, IssuedMemorySearch>();
      // Re-insert so the most recent runs and searches are kept.
      runs.delete(id);
      runs.set(id, searches);
      const searchId = JSON.stringify([search.sourceKey, [...search.history].sort()]);
      searches.delete(searchId);
      searches.set(searchId, search);
      for (const key of searches.keys()) {
        if (searches.size <= issuedSearchesPerRun) break;
        searches.delete(key);
      }
      for (const key of runs.keys()) {
        if (runs.size <= issuedRunLimit) break;
        runs.delete(key);
      }
    },
    async has(context, goalId, runId, keys) {
      const searches = [...(runs.get(runKey(context, goalId, runId))?.values() ?? [])];
      for (const search of searches.reverse()) {
        const history = historyKeys(search, keys);
        if (!history) continue;
        const revisions = await Promise.all(
          history.map((key) => {
            const revision = search.history.get(key);
            return revision === undefined || current(context, key, revision);
          }),
        );
        return revisions.every(Boolean);
      }
      return false;
    },
  };
}

interface LocalMemorySourceVerification {
  verify: NonNullable<RuntimeServiceDependencies['verifyLocalMemorySource']>;
  events(): Pick<EventService, 'getDelivery' | 'getBatch' | 'get'> | undefined;
  sources(): Pick<ToolService, 'invoke'> | undefined;
}

async function triggeringEvents(
  service: ReturnType<LocalMemorySourceVerification['events']>,
  context: RequestContext,
  sourceId: string,
  goalSessionId: string,
): Promise<readonly Event[]> {
  if (!service) return [];
  const owns = (target: EventTarget) =>
    target.type === 'goal_session' && target.id === goalSessionId;
  const action = ({ tag, target }: { tag: string; target: EventTarget }) =>
    tag === 'do' && owns(target);
  const delivery = await service.getDelivery(context, sourceId);
  if (delivery && !owns(delivery.target)) return [];
  const batch = delivery ?? (await service.getBatch(context, sourceId));
  if (batch) {
    const decided = 'batch' in batch ? batch.batch : batch.result;
    return (
      decided?.events
        .filter(({ decision_result }) => action(decision_result))
        .map(({ event }) => event) ?? []
    );
  }
  const record = await service.get(context, sourceId);
  if (!record || record.expiredAt || record.evaluation?.status !== 'decided') return [];
  return record.evaluation.decisions.some(action) ? [record.received.event] : [];
}

/**
 * The original sources behind a generated memory: where to reopen a captured chat or event, and
 * the user's own wording when they told the PA directly. The Store item only names the first one.
 */
function memoryEvidence(record: MemoryRecord): JsonValue[] {
  return record.evidence.slice(0, 3).flatMap(({ sourceId, quote }) => {
    const source = record.sources.find((item) => item.sourceId === sourceId);
    if (!source) return [];
    return [
      {
        sourceId,
        role: source.role,
        sourceTime: source.sourceTime,
        quote,
        ...(sourceId.startsWith('event:') ? { eventId: sourceId.slice(6) } : {}),
        ...(source.conversationId ? { conversationId: source.conversationId } : {}),
        ...(source.sourceConversation
          ? { conversation: source.sourceConversation as JsonValue }
          : {}),
        // The host kept this message as the user typed it to the PA.
        ...(source.preferenceEligible
          ? { userText: Array.from(source.text.trim()).slice(0, 400).join('') }
          : {}),
      },
    ];
  });
}

function searchResultItem({
  memoryId,
  revision,
  chunkId,
  title,
  content,
  source,
  sourceSpan,
  matchedBy,
  truncated,
}: MemoryRecallItem): { [key: string]: JsonValue } {
  const { kind, id, version, uri, occurredAt, factOccurredAt, conversationId } = source;
  return {
    memoryId,
    revision,
    chunkId,
    ...(title === undefined ? {} : { title }),
    readPath: `local/${memoryId}`,
    content,
    sourceSpan,
    source: {
      kind,
      id,
      ...(version === undefined ? {} : { version }),
      ...(uri === undefined ? {} : { uri }),
      ...(occurredAt === undefined ? {} : { occurredAt }),
      ...(factOccurredAt === undefined ? {} : { factOccurredAt }),
      ...(conversationId === undefined ? {} : { conversationId }),
    },
    matchedBy,
    truncated,
  };
}

/** Route logical references without exposing filesystem paths or accepting another owner. */
export function withMemoryRead(
  remote: ToolService,
  local: () => LocalMemoryReader | undefined,
  goalScope: {
    getConversation: ConversationService['get'];
    goals: Pick<SqliteStorageHandle['goals'], 'get'>;
    evidence: IssuedMemoryEvidence;
  },
  verification?: LocalMemorySourceVerification,
): ToolService {
  return {
    async list(context, runId, catalog) {
      return [
        ...(await remote.list(context, runId, catalog)).filter(
          (x) => x.name !== 'memory_get' && x.name !== 'memory_search_local',
        ),
        {
          name: 'memory_get',
          description:
            '读取召回记忆全文。path 使用注入中的相对路径：local/<memoryId> 或 remote/memory/<file>.md。不是文件系统路径；from 从1起，lines最多120。',
          inputSchema: z.toJSONSchema(input, { target: 'draft-7', io: 'input' }) as Record<
            string,
            JsonValue
          >,
        },
        {
          name: 'memory_search_local',
          description:
            'Search local historical memory in your active Goal and shared PA memory. Supply currentSource when the distribution requires source verification. Results are candidate excerpts, with source identifiers and exact offsets. Generated memories also list their original evidence: where to reopen a captured chat or event, and userText when the user said it to the PA directly. A candidate marked publishable: false changed after recall and is only a lead. Verify related source records before treating a candidate as a current fact or using it in an insight.',
          inputSchema: z.toJSONSchema(searchInput, { target: 'draft-7', io: 'input' }) as Record<
            string,
            JsonValue
          >,
        },
      ];
    },
    async invoke(context, call) {
      const error = (code: string) => ({
        callId: call.callId,
        isError: true,
        output: { error: code },
      });
      if (call.name === 'memory_search_local') {
        const args = searchInput.safeParse(call.input);
        if (!args.success) return error('invalid_input');
        const { origin } = call;
        if (!origin) return error('managed_run_required');
        try {
          const conversation = await goalScope.getConversation(context, origin.conversationId);
          if (conversation.purpose !== 'goal' || !conversation.goalId)
            return error('active_goal_required');
          const goal = await goalScope.goals.get(context.scope, conversation.goalId);
          if (!goal || goal.ownerPrincipalId !== context.principalId || goal.state !== 'active')
            return error('active_goal_required');
          let sourceKey: string | undefined;
          if (verification) {
            try {
              const sources = verification.sources();
              if (!sources) return error('current_source_unverified');
              const trigger = origin.trigger;
              const events =
                trigger?.kind === 'event'
                  ? await triggeringEvents(
                      verification.events(),
                      context,
                      trigger.sourceId,
                      goal.goalSessionId,
                    )
                  : undefined;
              if (trigger?.kind === 'event' && !events?.length)
                return error('current_source_unverified');
              const verified = await verification.verify(context, {
                origin,
                source: args.data.currentSource,
                events,
                readSource(name, input) {
                  return sources.invoke(context, {
                    name,
                    input,
                    origin,
                    runId: call.runId,
                    callId: call.callId,
                  });
                },
              });
              const identity = verifiedSourceIdentity.safeParse(verified);
              if (!identity.success) return error('current_source_unverified');
              // Canonicalize the verifier's identity so evidence dedupes across equivalent reads.
              sourceKey =
                'source:' +
                createHash('sha256').update(canonical(identity.data)).digest('hex').slice(0, 32);
            } catch {
              return error('current_source_unverified');
            }
            const currentGoal = await goalScope.goals.get(context.scope, goal.goalId);
            if (
              currentGoal?.ownerPrincipalId !== context.principalId ||
              currentGoal.state !== 'active'
            )
              return error('active_goal_required');
          }
          const reader = local();
          if (!reader) return error('local_memory_unavailable');
          const result = await reader.store.recall(context, {
            query: args.data.query,
            goalId: goal.goalId,
            mode: 'hybrid',
            topK: historyRecallTopK,
            rerank: false,
            maxContentChars: 4000,
          });
          const visible = await reader.projection.filterForConversation(
            context,
            result.items,
            conversation,
          );
          // Projection may prepend preference guidance. Keep evidence text tied to Store offsets.
          const visibleChunks = new Set(visible.map((item) => item.chunkId));
          const found = result.items.filter((item) => visibleChunks.has(item.chunkId));
          const history = new Map<string, number | undefined>();
          const items = await Promise.all(
            found.map(async (item) => {
              const output = searchResultItem(item);
              if (!item.memoryId.startsWith(generatedMemoryIdPrefix)) {
                history.set(item.memoryId, undefined);
                return output;
              }
              const record = await reader.generated
                .get(context, item.memoryId.slice(generatedMemoryIdPrefix.length))
                .catch((e: unknown) => {
                  if (e instanceof ApplicationError && e.code === 'not_found') return undefined;
                  throw e;
                });
              // Only the revision the projection admitted lends its sources or supports an insight.
              if (!record || String(record.revision) !== item.source.version)
                return { ...output, publishable: false };
              history.set(item.memoryId, record.revision);
              return { ...output, evidence: memoryEvidence(record) };
            }),
          );
          goalScope.evidence.issue(context, goal.goalId, call.runId, {
            ...(sourceKey ? { sourceKey } : {}),
            history,
          });
          return {
            callId: call.callId,
            isError: false,
            output: {
              source: 'local',
              mode: result.mode,
              partial: result.partial,
              ...(sourceKey ? { sourceKey } : {}),
              items,
            },
          };
        } catch (e) {
          if (e instanceof ApplicationError) return error(e.code);
          throw e;
        }
      }
      if (call.name !== 'memory_get') return remote.invoke(context, call);
      const args = input.safeParse(call.input);
      if (!args.success) return error('invalid_input');
      const { path, from, lines } = args.data;
      if (!path.startsWith('local/'))
        return remote.invoke(context, {
          ...call,
          input: { ...args.data, path: path.replace(/^remote\//, '') },
        });
      const id = path.slice(6);
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) return error('invalid_path');
      const store = local()?.store;
      if (!store) return error('local_memory_unavailable');
      try {
        const doc = await store.get(context, id);
        if (!doc || doc.status === 'deleted')
          return {
            callId: call.callId,
            isError: false,
            output: { source: 'local', status: 'not_found', path },
          };
        const all = doc.content.split(/\r?\n/);
        const excerpt = all.slice(from - 1, from - 1 + lines).join('\n');
        let text = excerpt.slice(0, 12000);
        if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
        const returned = from > all.length ? 0 : text.split('\n').length;
        return {
          callId: call.callId,
          isError: false,
          output: {
            source: 'local',
            path,
            text,
            from,
            lines: returned,
            totalLines: all.length,
            truncated: text.length < excerpt.length || from - 1 + returned < all.length,
          },
        };
      } catch (e) {
        if (e instanceof ApplicationError) return error(e.code);
        throw e;
      }
    },
  };
}
