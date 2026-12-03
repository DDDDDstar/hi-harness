import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readConfig, startRuntimeService } from '../apps/runtime-service/dist/index.js';
import { createGatewayClient, createMemoryClient } from '../packages/client-sdk/dist/index.js';
import { createDebugExecution, debugContext } from '../packages/conversations/dist/debug.js';
import { localAgentDefinePlugin } from '../plugins/agent-definitions/local/dist/index.js';
import { testDirectory } from './support/test-directory.mjs';

const query = 'RX42';
const keyword = { memoryId: 'exact-match', content: 'RX42 is assigned to Rita.' };
const vector = { memoryId: 'semantic-match', content: 'Marina confirmed the account handoff.' };

test('main chat assesses local lexical and semantic evidence together before injection', async (t) => {
  const endpoint = 'http://embedding.fixture.invalid/v1/embeddings';
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== endpoint) return fetch(url, options);
    const { input } = JSON.parse(options.body);
    return Promise.resolve(
      Response.json({
        data: input.map((text, index) => ({
          index,
          embedding: text === keyword.content ? [-1, 0] : [1, 0],
        })),
      }),
    );
  });

  for (const embeddingEnabled of [true, false]) {
    await t.test(
      embeddingEnabled ? 'keyword and vector channels' : 'keyword without embeddings',
      async (t) => {
        const dataRoot = await testDirectory('hh-main-memory-recall-');
        const token = 'memory-test-account-token-'.repeat(2);
        const pluginCatalog = join(dataRoot, 'plugins.json');
        await writeFile(pluginCatalog, JSON.stringify({ version: 1, plugins: [] }));
        const config = readConfig(
          { HH_API_TOKEN: token },
          {
            version: 1,
            logLevel: 'silent',
            pluginCatalog,
            gateway: { host: '127.0.0.1', port: 0 },
            storage: { dataRoot },
            agent: { config: { workspaceRoot: join(dataRoot, 'agents') } },
            memory: {
              enabled: true,
              graph: { enabled: false },
              ...(embeddingEnabled
                ? {
                    embedding: {
                      provider: 'openai-compatible',
                      endpoint,
                      model: 'fixture',
                      dimensions: 2,
                      maxInputTokens: 256,
                    },
                  }
                : {}),
            },
          },
        );
        const assessments = [];
        const service = await startRuntimeService(config, {
          context: debugContext,
          agentDefineProviders: [localAgentDefinePlugin],
          createExecution: ({ storage }) => createDebugExecution(storage, 0),
          memoryReranker: {
            profile: 'fixture',
            async close() {},
            async assess(_context, { query, candidates }) {
              assessments.push({
                query,
                paths: candidates
                  .flatMap(({ snippets }) => snippets.map(({ memoryId }) => memoryId))
                  .sort(),
              });
              return candidates.map(({ id }) => ({ id, confidence: 0.95 }));
            },
          },
        });
        t.after(() => service.stop());
        const client = createGatewayClient({ baseUrl: service.url, token });
        const memory = createMemoryClient({
          request: (path, method = 'GET', body) => client.request(method, path, body),
        });
        for (const { memoryId, content } of [keyword, vector]) {
          await memory.upsert({
            memoryId,
            operationId: memoryId,
            expectedRevision: null,
            content,
            format: 'text',
            source: { kind: 'document', id: memoryId },
          });
        }
        const recallIds = async (mode) =>
          (await memory.recall({ query, mode })).items.map(({ memoryId }) => memoryId);
        assert.deepEqual(await recallIds('keyword'), [keyword.memoryId]);
        if (embeddingEnabled) {
          await t.waitFor(async () =>
            assert.deepEqual(await recallIds('vector'), [vector.memoryId]),
          );
        }

        assessments.length = 0;
        const chat = await client.main();
        await client.send(chat.conversationId, query, 'ask-for-memory');
        const snapshot = await t.waitFor(async () => {
          const snapshot = await client.snapshot();
          assert.equal(snapshot.turns[0]?.state, 'succeeded');
          return snapshot;
        });
        const selected = embeddingEnabled ? [keyword, vector] : [keyword];
        assert.deepEqual(assessments, [
          { query, paths: selected.map(({ memoryId }) => `local/${memoryId}`).sort() },
        ]);
        const reply = snapshot.messages.find(({ role }) => role === 'assistant').text;
        for (const { content } of selected) assert.ok(reply.includes(content), content);
        if (!embeddingEnabled) assert.ok(!reply.includes(vector.content));
      },
    );
  }
});
