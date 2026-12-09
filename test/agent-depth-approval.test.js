// Autonomous multi-step tool loop, simulator error resilience, and human approval gate.
const { startApp, http, fake, reset, calls } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const crm = require('../src/services/crmService');

let app;
test.before(async () => { app = await startApp(); });
test.after(async () => { await app.close(); });
test.beforeEach(() => { reset(); });

test('autonomous agent executes a multi-step tool chain across knowledge lookup and voice call creation', async () => {
  storage.updateSettings({
    ai: { openrouter_api_key: 'sk-or-x', provider: 'openrouter' },
    ai_call: { enabled: true }
  }, { skipDbSync: true });
  const conv = storage.saveConversation({
    channel: 'whatsapp',
    external_user_id: 'tool_chain_user',
    customer_name: 'طلال'
  });

  const queued = [
    { tool_call: { name: 'search_knowledge', args: { query: 'استشارة ومبيعات' } }, thought: 'Check approved knowledge before answering' },
    { tool_call: { name: 'create_voice_call', args: {} }, thought: 'Generate mandatory qualification voice link' },
    {
      reply_text: 'يسعدنا مساعدتك، خلينا نبدأ بمكالمة تأهيل قصيرة وبعدها بنعرض الأوقات المتاحة.',
      identified_problem: 'تأخر بالرد على الاستفسارات',
      proposed_solution: 'AI Sales Chatbot',
      lead_stage: 'qualified',
      classification: 'Hot',
      buying_probability: 82,
      offer_ai_call: true
    }
  ];
  fake('post', /openrouter\.ai/, () => ({
    choices: [{ message: { content: JSON.stringify(queued.shift()) } }]
  }));

  const res = await ai.generateReply(conv, 'عندي استفسارات كثيرة وبدي أحجز موعد مع المهندس');
  const aiCalls = calls.filter(c => /openrouter\.ai/.test(c.url));
  assert.equal(aiCalls.length, 3, 'loop executes tool steps before producing final reply');
  assert.match(JSON.stringify(aiCalls[1].body.messages), /\[Tool Execution Result/);
  assert.ok(res.agent_trace, 'agent_trace returned');
  assert.ok(res.agent_trace.tools_used.includes('search_knowledge'));
  assert.ok(res.agent_trace.tools_used.includes('create_voice_call'));
  assert.ok(res.agent_trace.steps.some(s => s.action === 'tool_result' && s.tool === 'search_knowledge' && s.ok === true));
  assert.match(res.reply_text, /\/call\//);
});

test('POST /api/simulator/chat handles malformed, empty, and oversized inputs without crashing', async () => {
  const empty = await http(app.base, '/api/simulator/chat', { method: 'POST', json: {} });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.success, false);

  const nonString = await http(app.base, '/api/simulator/chat', { method: 'POST', json: { message: { bad: 1 } } });
  assert.equal(nonString.status, 400);
  assert.equal(nonString.body.success, false);

  const blank = await http(app.base, '/api/simulator/chat', { method: 'POST', json: { message: '   \n  ' } });
  assert.equal(blank.status, 400);

  const oversized = 'أهلاً، '.repeat(850) + 'عندي مطعم وفي رسائل كتير';
  const ok = await http(app.base, '/api/simulator/chat', {
    method: 'POST',
    json: { message: oversized, conversation_id: 'nonexistent_conv_id' }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);
  assert.ok(ok.body.reply.length > 0);
  assert.ok(ok.body.agent_trace && Array.isArray(ok.body.agent_trace.steps));
  assert.ok(Array.isArray(ok.body.tools_executed) && ok.body.tools_executed.length >= 2);
  const savedCustomerMsg = ok.body.conversation.messages.find(m => m.sender === 'customer');
  assert.ok(savedCustomerMsg.content.length <= 4000, 'oversized input safely bounded');
});

test('human approval gate API enforces approve and reject decisions end-to-end', async () => {
  const sim = await http(app.base, '/api/simulator/chat', {
    method: 'POST',
    json: { message: 'مرحباً عندي شركة عقارات وبدي نظام مبيعات' }
  });
  assert.equal(sim.status, 200);
  const convId = sim.body.conversation.id;

  const invalid = await http(app.base, `/api/conversations/${convId}/approval`, {
    method: 'POST',
    json: { decision: 'maybe' }
  });
  assert.equal(invalid.status, 400);

  const missing = await http(app.base, '/api/conversations/missing_conv/approval', {
    method: 'POST',
    json: { decision: 'approved' }
  });
  assert.equal(missing.status, 404);

  await crm.handoff(convId, 'العميل طلب التواصل مع المبيعات');
  let conv = storage.getConversationById(convId);
  assert.equal(conv.approval_status, 'pending');

  const rejectRes = await http(app.base, `/api/conversations/${convId}/approval`, {
    method: 'POST',
    json: { decision: 'rejected', actor: 'Judge Panel', notes: 'Need more qualification' }
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.body.decision, 'rejected');
  assert.equal(rejectRes.body.conversation.approval_status, 'rejected');
  assert.equal(rejectRes.body.conversation.is_bot_active, true);
  assert.equal(rejectRes.body.conversation.handoff_at, null);
  assert.equal(rejectRes.body.conversation.lead_stage, 'discovery');

  await crm.handoff(convId, 'تأكيد نهائي بعد التوضيح');
  const approveRes = await http(app.base, `/api/conversations/${convId}/approval`, {
    method: 'POST',
    json: { decision: 'approved', actor: 'M. Muhannad', markWon: true }
  });
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.body.decision, 'approved');
  assert.equal(approveRes.body.conversation.approval_status, 'approved');
  assert.equal(approveRes.body.conversation.approval_by, 'M. Muhannad');
  assert.equal(approveRes.body.conversation.is_bot_active, false);
  assert.equal(approveRes.body.lead.approval_status, 'approved');
  assert.equal(approveRes.body.lead.purchase_status, 'won');
});
