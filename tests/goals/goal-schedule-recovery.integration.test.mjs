import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { createDebugExecution } from '../../packages/conversations/dist/debug.js';
import { compileConversationContext } from '../../packages/context/dist/index.js';
import { createSchedulerService } from '../../packages/scheduler/dist/index.js';
import { createGoalToolService } from '../../packages/tools/dist/index.js';
import { createGoalDefaultSchedules } from '../../apps/runtime-service/dist/bootstrap/goals/goal-default-schedules.js';
import {
  createDefaultSchedules,
  needsLegacyReviewExcerpts,
  withCommunicationReviewFeedback,
} from '../../apps/runtime-service/dist/bootstrap/schedules/default-schedules.js';
import { createScheduledConversationRouting } from '../../apps/runtime-service/dist/bootstrap/events/event-processing.js';

const context = {
  scope: { tenantId: 'goal-defaults', accountId: 'owner', agentId: 'pa' },
  principalId: 'owner',
  requestId: 'fixture',
  traceId: 'fixture',
};
const goalInput = {
  title: 'Track delivery',
  description: 'Review real progress without duplicating work',
  kind: 'outcome',
};

async function fixture(t, hooks = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-goal-defaults-'));
  let storage, conversations, scheduler, defaults, tools;
  let clock = Date.now();
  let call = 0;
  const deliveries = [];
  async function open() {
    storage = await openSqliteStorage({ dataRoot: root });
    conversations = createConversationService({
      storage,
      runtimeProfileId: 'test',
      authorizeDispatch: async () => {},
      ...hooks.queue?.(storage),
    });
    scheduler = createSchedulerService({
      storage,
      now: () => clock,
      ingest: async () => assert.fail('Goal defaults must never use Event/Decision delivery'),
      ...createScheduledConversationRouting(storage, {
        ...conversations,
        async enqueueBackground(ctx, input) {
          deliveries.push(structuredClone(input));
          return conversations.enqueueBackground(ctx, input);
        },
      }),
    });
    const schedulerPort = hooks.scheduler?.(scheduler) ?? scheduler;
    const storagePort = hooks.storage?.(storage) ?? storage;
    defaults = createGoalDefaultSchedules({
      displayLanguage: hooks.displayLanguage,
      storage: storagePort,
      scheduler: schedulerPort,
      conversations,
      goalsRoot: join(root, 'goals'),
      now: () => clock,
    });
    tools = createGoalToolService(storage, {
      onGoalCreated: (ctx, goalId) => defaults.created(ctx, goalId),
      async onGoalChanged(ctx, goalId) {
        await defaults.changed(ctx, goalId);
        const goal = await storage.goals.get(ctx.scope, goalId);
        await scheduler.resume(ctx, { type: 'goal_session', id: goal.goalSessionId });
      },
    });
  }
  async function close() {
    await defaults.close();
    await scheduler.close();
    await conversations.close();
    await storage.close();
  }
  await open();
  t.after(async () => {
    await close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    deliveries,
    get storage() {
      return storage;
    },
    get scheduler() {
      return scheduler;
    },
    get conversations() {
      return conversations;
    },
    get defaults() {
      return defaults;
    },
    invoke: (name, input, ctx = context) =>
      tools.invoke(ctx, {
        name,
        input,
        runId: 'fixture',
        callId: `call-${++call}`,
      }),
    async create() {
      const main = await conversations.main(context);
      return this.invoke('goals_create', { ...goalInput, homeConversationId: main.conversationId });
    },
    schedules: (goalId) => scheduler.list(context, { goalId, state: 'all', limit: 100 }),
    at: (value) => {
      clock = value;
    },
    async restart() {
      await close();
      await open();
      await defaults.resume(context);
    },
  };
}

test('restart and ordinary edits neither resurrect deleted plans nor overwrite user instructions', async (t) => {
  const f = await fixture(t);
  const goal = (await f.create()).output;
  const plans = (await f.schedules(goal.goalId)).items;
  await f.scheduler.delete(context, plans[0].scheduleId, plans[0].version);
  const custom = await f.scheduler.update(context, plans[1].scheduleId, plans[1].version, {
    instruction: 'Only review the user-selected source',
    rule: { kind: 'cron', expression: '0 20 * * *' },
    timezone: 'Pacific/Honolulu',
  });
  await f.restart();
  await f.invoke('goals_edit', {
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    patch: { title: 'Changed title' },
  });
  await f.defaults.created(context, goal.goalId);
  assert.equal((await f.schedules(goal.goalId)).items.length, 2);
  assert.deepEqual(await f.scheduler.get(context, custom.scheduleId), custom);
});

test('only the installed Main chat review receives explicit feedback available at its scheduled time', async (t) => {
  const results = new Map();
  let feedback = [];
  const f = await fixture(t, {
    queue(storage) {
      const execution = createDebugExecution(storage, 0);
      return {
        pollIntervalMs: 10,
        context: withCommunicationReviewFeedback(
          storage,
          async (ctx) => {
            assert.deepEqual(ctx.scope, context.scope);
            assert.equal(ctx.principalId, context.principalId);
            return feedback;
          },
          { compile: compileConversationContext },
        ),
        execution: {
          ...execution,
          async submit(ctx, request) {
            results.set(request.trigger.sourceId, request.context.instruction);
            return execution.submit(ctx, request);
          },
        },
      };
    },
  });
  await createDefaultSchedules({
    storage: f.storage,
    scheduler: f.scheduler,
    conversations: f.conversations,
  })(context, false, true);
  const main = await f.conversations.main(context);
  const plans = (await f.scheduler.list(context, { state: 'all', limit: 100 })).items;
  const review = plans.find((plan) => plan.instruction.startsWith('Daily chat review'));
  const planned = Date.parse(review.nextFireAt);
  const copy = await f.scheduler.create(context, {
    operationId: 'copy',
    source: review.source,
    rule: { kind: 'once', at: review.nextFireAt },
    target: review.target,
    timezone: review.timezone,
    sessionPolicy: 'fresh',
    instruction: review.instruction,
  });
  const evidence = {
    kind: 'less_like_this',
    reason: 'Only send the release check when something changes.',
    requestId: 'output-123',
    messageId: 'message-123',
    conversationId: main.conversationId,
    goalId: 'friday-release',
    source: { kind: 'session', sourceId: 'release-conversation' },
    summary: 'No change in release readiness.',
    updatedAt: new Date(planned - 1000).toISOString(),
  };
  feedback = [
    { ...evidence, reason: 'Later response', updatedAt: new Date(planned + 1000).toISOString() },
    evidence,
  ];
  f.at(planned);
  await f.scheduler.processDue(context);
  const originalKey = `schedule:${review.scheduleId}:${review.nextFireAt}`;
  const copyKey = `schedule:${copy.scheduleId}:${copy.nextFireAt}`;
  await t.waitFor(() => assert.ok(results.has(originalKey) && results.has(copyKey)));
  const original = results.get(originalKey);
  assert.ok(original.includes(JSON.stringify(evidence)));
  assert.doesNotMatch(original, /Later response/);
  assert.doesNotMatch(results.get(copyKey), /output-123/);
  assert.ok(f.deliveries.every((d) => !d.text.includes('output-123')));
});

test('built-in schedules follow the display language and preserve the live schedule and user edits', async (t) => {
  let locale = 'zh-CN';
  const f = await fixture(t, { displayLanguage: () => locale });
  const initialize = createDefaultSchedules({
    storage: f.storage,
    scheduler: f.scheduler,
    conversations: f.conversations,
  });
  await initialize(context, false, true, locale);
  const goal = (await f.create()).output;
  const goalPlans = (await f.schedules(goal.goalId)).items;
  const checkin = goalPlans.find((plan) => plan.instruction.startsWith('【Goal 事件与待办巡检】'));
  const review = goalPlans.find((plan) => plan.instruction.startsWith('【Goal 每日复盘】'));
  assert.ok(checkin && review);
  const all = (await f.scheduler.list(context, { state: 'all', limit: 100 })).items;
  const chat = all.find((plan) => plan.instruction.startsWith('【每日沟通复盘】'));
  const quality = all.find(
    (plan) => !plan.source.goalId && plan.instruction.startsWith('【Goal 与待办质量巡查】'),
  );
  const edited = await f.scheduler.update(context, review.scheduleId, review.version, {
    instruction: '保留我自己的复盘说明',
    timezone: 'Pacific/Honolulu',
  });
  const moved = await f.scheduler.update(context, chat.scheduleId, chat.version, {
    rule: { kind: 'cron', expression: '0 15 * * *' },
    state: 'paused',
  });
  locale = 'en';
  await initialize(context, false, true, locale);
  await f.defaults.resume(context);
  const live = (plan) => f.scheduler.get(context, plan.scheduleId);
  const localized = await live(chat);
  assert.equal(localized.instruction.split('\n')[0], 'Daily chat review');
  assert.match(localized.instruction, /hh-goal\/playbooks\/main-style-review\.md/);
  assert.equal(localized.state, moved.state);
  assert.deepEqual(localized.rule, moved.rule);
  assert.match((await live(quality)).instruction, /^Goal and task check[\s\S]*Main conversation/);
  assert.match((await live(checkin)).instruction, /^Goal check-in[\s\S]*Workspace:/);
  assert.deepEqual(await live(review), edited);
  assert.equal(
    await needsLegacyReviewExcerpts(
      f.storage,
      context,
      chat.scheduleId,
      localized.instruction,
      chat.source.conversationId,
    ),
    false,
  );
  // A restart and a trip back to the original locale keep the same IDs and user overrides.
  await initialize(context, false, true, locale);
  assert.equal((await live(chat)).version, localized.version);
  locale = 'zh-CN';
  await initialize(context, false, true, locale);
  await f.defaults.resume(context);
  assert.equal((await live(chat)).instruction, chat.instruction);
  assert.equal((await live(checkin)).instruction, checkin.instruction);
  assert.deepEqual(await live(review), edited);
});
