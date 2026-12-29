// The week and Automations pages: real numbers, real switches, and follow-ups sent on request.
const { reset, startApp, http } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const storage = require('../src/services/storageService');
const autopilot = require('../src/services/autopilotService');
const followUp = require('../src/services/followUpService');
const replyEngine = require('../src/services/replyEngine');
const meta = require('../src/services/metaService');

const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
const quietChat = (id, hours, extra = {}) => storage.saveConversation({
  id, channel: 'whatsapp', external_user_id: id, customer_name: `عميل ${id}`, interest_score: 60,
  messages: [
    { id: `${id}-c`, sender: 'customer', content: 'مهتم', created_at: ago(hours) },
    { id: `${id}-b`, sender: 'bot', content: 'أكيد', created_at: new Date(Date.parse(ago(hours)) + 8000).toISOString() }
  ], ...extra
});

let app;
test.before(async () => { app = await startApp(); });
test.after(async () => { await app.close(); });
test.beforeEach(() => {
  reset();
  for (const c of storage.getConversations()) storage.deleteConversation?.(c.id);
  storage.setState('follow_ups_by_hand', []);
  storage.updateSettings({
    bot: { auto_reply: true, reply_delay_seconds: 0 }, follow_up: { enabled: true, after_hours: 20, min_probability: 50, max_per_customer: 2, use_ai: false },
    handoff: { closing_deal_threshold_percent: 85 }, telegram: { bot_token: '', chat_ids: [] }, calendar: { enabled: false }, meta: { comments_paused: false }
  }, { skipDbSync: true });
});

test('the overview counts real work only, and never invents amounts owed', async () => {
  quietChat('real1', 0.1);
  quietChat('sim1', 0.1, { channel: 'simulator_whatsapp' });
  const before = quietChat('bad1', 0.1);
  storage.updateMessage(before.id, 'bad1-b', { delivery_status: 'failed' });
  const { body } = await http(app.base, '/api/autopilot');
  assert.equal(body.success, true);
  assert.equal('dues' in body, false);
  assert.equal(body.feed.filter(f => f.title[0].includes('real1')).length, 1);
  assert.equal(body.feed.some(f => /sim1|bad1/.test(f.title[0])), false);
  assert.equal(body.totals.seconds, 8);
});

test('quiet customers are those silent for hours but still inside the 24 hour window', () => {
  quietChat('fresh', 2); quietChat('quiet', 10); quietChat('closed', 25); quietChat('staff', 10, { is_bot_active: false });
  const ids = autopilot.quiet().map(q => q.conversation_id);
  assert.deepEqual(ids, ['quiet']);
});

test('pressing the button writes once to each chosen customer, and nobody else', async () => {
  quietChat('a', 10); quietChat('b', 12); quietChat('c', 11);
  const sent = [];
  const adapter = { isReady: () => true, send: async (conv) => { sent.push(conv.id); return { ok: true }; } };
  assert.equal(autopilot.followUp(['a', 'b', 'missing'], () => adapter, { gapMs: 0 }), 2);
  assert.throws(() => autopilot.followUp(['c'], () => adapter, { gapMs: 0 }), /عم تنبعت/);
  await autopilot.running;
  assert.deepEqual(sent.sort(), ['a', 'b']);
  assert.deepEqual(autopilot.doneToday().map(d => d.conversation_id).sort(), ['a', 'b']);
  assert.deepEqual(autopilot.quiet().map(q => q.conversation_id), ['c']);
  assert.throws(() => autopilot.followUp(['a'], () => adapter, { gapMs: 0 }));
});

test('a message that could not be delivered is reported, not counted', async () => {
  quietChat('f', 10);
  autopilot.followUp(['f'], () => ({ isReady: () => true, send: async () => ({ ok: false }) }), { gapMs: 0 });
  await autopilot.running;
  assert.equal(autopilot.doneToday().length, 0);
  assert.deepEqual(autopilot.failed, ['عميل f']);
});

test('switching the bot off keeps the message but schedules no answer or follow-up', async () => {
  const off = await http(app.base, '/api/autopilot/reply', { method: 'POST', json: { on: false } });
  assert.equal(off.body.on.reply, false);
  const adapter = { isReady: () => true, send: async () => { throw new Error('must not send'); } };
  const conv = quietChat('off', 21);
  assert.equal((await followUp.runOnce(() => adapter, { ignoreHours: true })).reason, 'bot is off');
  const res = await replyEngine.ingest({ channel: 'whatsapp', externalUserId: conv.external_user_id, text: 'مرحبا', adapter });
  assert.equal(res.bot_scheduled, false);
  assert.equal(storage.getConversationById(res.conversation_id).messages.at(-1).content, 'مرحبا');
});

test('pausing comments keeps the comment and sends nothing', async () => {
  await http(app.base, '/api/autopilot/comments', { method: 'POST', json: { on: false } });
  storage.saveComment({ comment_id: 'cm1', platform: 'instagram', comment_text: 'atlead', user_name: 'x', status: 'pending' });
  assert.equal((await meta.processComment('instagram', 'cm1')).status, 'skipped');
});

test('a switch that needs a connection says so, and unknown or unclear requests are refused', async () => {
  const put = (key, json) => http(app.base, `/api/autopilot/${key}`, { method: 'POST', json });
  assert.equal((await put('handoff', { on: true })).status, 400);
  assert.equal((await put('booking', { on: true })).status, 400);
  assert.equal(storage.getSettings().calendar.enabled, false);
  assert.equal((await put('chase', { on: true })).status, 404);
  assert.equal((await put('quiet', { on: 'no' })).status, 400);
  assert.equal((await put('quiet', { on: false })).body.on.quiet, false);
});
