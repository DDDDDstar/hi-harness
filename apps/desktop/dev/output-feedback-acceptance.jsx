import { useState } from 'react';
import { ChatView } from '../src/renderer/pages/chat/chat.js';
import { client } from '../src/renderer/host/chat-client.js';

const noop = () => {};
const requestId = 'a'.repeat(64);
const backgroundId = 'b'.repeat(64);
const calls = [];
let rejectNext = false;
const message = { role: 'assistant', createdAt: '2026-11-01T09:00:00Z' };
const chat = {
  conversationId: 'feedback-chat',
  profileId: 'codex',
  kind: 'codex',
  purpose: 'main',
  model: { id: 'fixture' },
  messages: [
    { ...message, id: 'reply', text: 'Plain reply' },
    {
      ...message,
      id: 'background',
      text: 'Background result',
      outputFeedbackRequestId: backgroundId,
    },
    {
      ...message,
      id: 'report',
      text: 'Goal update',
      source: { kind: 'speak', conversationId: 'feedback-chat', runId: 'report-run' },
      outputFeedbackRequestId: requestId,
      outputFeedback: { kind: 'useful', reason: 'existing note' },
    },
  ],
  events: [],
  runs: [],
  status: 'idle',
  canSend: true,
};

export function OutputFeedbackChatFixture() {
  const [attention, setAttention] = useState({
    kind: 'result',
    conversationId: chat.conversationId,
    messageId: 'report',
  });
  client.watch = () => ({ close: noop, refresh: noop });
  client.models = async () => [];
  client.profiles = async () => [{ kind: 'codex', profileId: 'codex', availability: 'ready' }];
  client.setOutputFeedback = async (id, input) => {
    calls.push({ id, input });
    if (rejectNext) {
      rejectNext = false;
      throw Error('fixture unavailable');
    }
    return { requestId: id, ...input };
  };
  return (
    <ChatView
      desktopMain
      agentName="Fixture"
      initialChat={chat}
      attention={attention}
      onAttentionHandled={() => setAttention(undefined)}
      harnessRevision={0}
      modelSettingsRevision={0}
      onOpenSettings={noop}
    />
  );
}
export async function verifyChatFeedback({ waitFor, changeLanguage, assert }) {
  const row = (id) => document.querySelector('[data-chat-message="' + id + '"]');
  const button = (text) =>
    [...row('report').querySelectorAll('button')].find((b) => b.textContent.trim() === text);
  await waitFor(() => row('report') && document.activeElement === row('report'));
  assert(!row('reply').querySelector('[aria-pressed]'), 'Ordinary reply has feedback');
  assert(button('有用')?.getAttribute('aria-pressed') === 'true', 'Saved choice missing');
  assert(
    !row('background').querySelector('[aria-pressed="true"]'),
    'Unrated output has a selection',
  );
  button('编辑原因').click();
  const field = await waitFor(() => row('report').querySelector('input'));
  assert(field.value === 'existing note', 'Saved reason missing');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'my reason');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await changeLanguage('en');
  assert(field.value === 'my reason' && field.maxLength === 240, 'Draft lost or unbounded');
  assert(calls.length === 0, 'Opening or editing sent feedback');
  button('Save').click();
  await waitFor(() => !row('report').querySelector('input'));
  button('Less like this').click();
  await waitFor(() => button('Less like this')?.getAttribute('aria-pressed') === 'true');
  button('Add a reason').click();
  const blank = await waitFor(() => row('report').querySelector('input'));
  assert(blank.value === '', 'Previous reason was assigned to a different choice');
  blank.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await waitFor(() => !row('report').querySelector('input'));
  const useful = [...row('background').querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Useful',
  );
  rejectNext = true;
  useful.click();
  await waitFor(() => document.body.innerText.includes('Couldn’t save feedback. Try again.'));
  assert(useful.getAttribute('aria-pressed') === 'false', 'Failed choice appeared saved');
  useful.click();
  await waitFor(() => useful.getAttribute('aria-pressed') === 'true');
  assert(
    JSON.stringify(calls) ===
      JSON.stringify([
        { id: requestId, input: { kind: 'useful', reason: 'my reason' } },
        { id: requestId, input: { kind: 'less_like_this' } },
        { id: backgroundId, input: { kind: 'useful' } },
        { id: backgroundId, input: { kind: 'useful' } },
      ]),
    'Wrong request, reason or choice',
  );
}
