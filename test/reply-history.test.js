require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { fake, reset, calls } = require('./helpers');
const storage = require('../src/services/storageService');
const supabaseService = require('../src/services/supabaseService');
const knowledgeService = require('../src/services/knowledgeService');
const replyEngine = require('../src/services/replyEngine');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForIdle(convId) {
  for (let i = 0; i < 150; i++) {
    if (!replyEngine.pending.has(convId)) return;
    await sleep(10);
  }
  assert.fail(`reply did not finish for ${convId}`);
}

test.beforeEach(() => {
  reset();
  process.env.OPENROUTER_API_KEY = 'sk-or-history-test';
  storage.updateSettings({
    ai: { provider: 'openrouter', openrouter_api_key: 'sk-or-history-test' },
    bot: { reply_delay_seconds: 0, typing_indicator: false, pause_on_human_reply: true, human_pause_hours: 0 },
    business_hours: { enabled: false }
  }, { skipDbSync: true });
});

test('refreshes the exact account transcript from Supabase before every answer and sends complete history to AI', async t => {
  const originalFetch = supabaseService.fetchConversationWithHistory;
  const originalRefresh = knowledgeService.refreshIfStale;
  const originalStatus = knowledgeService.remoteKnowledgeStatus;
  const originalDocuments = knowledgeService.remoteDocuments;
  const originalFaq = knowledgeService.remoteFaq;
  t.after(() => {
    supabaseService.fetchConversationWithHistory = originalFetch;
    knowledgeService.refreshIfStale = originalRefresh;
    knowledgeService.remoteKnowledgeStatus = originalStatus;
    knowledgeService.remoteDocuments = originalDocuments;
    knowledgeService.remoteFaq = originalFaq;
  });
  knowledgeService.refreshIfStale = async () => true;
  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteDocuments = [{ title: 'test', text: 'Atlead support information.' }];
  knowledgeService.remoteFaq = [];

  const accountId = 'whatsapp-account-42';
  const conversationId = 'warm-history-conversation';
  storage.saveConversation({
    id: conversationId,
    channel: 'whatsapp',
    external_user_id: accountId,
    customer_name: 'ليلى',
    messages: [{
      id: 'local-not-yet-synced', sender: 'customer', content: 'تفصيل محفوظ محلياً ولم يصل بعد إلى قاعدة البيانات',
      created_at: '2026-11-01T09:00:00.000Z'
    }]
  });

  let fetches = 0;
  const remoteHistory = Array.from({ length: 25 }, (_, index) => ({
    id: `db-message-${index}`,
    sender: index % 2 ? 'bot' : 'customer',
    content: index === 0 ? 'تفصيل قديم جداً يجب أن يبقى ضمن سياق النموذج' : `رسالة تاريخية رقم ${index}`,
    created_at: new Date(Date.parse('2026-11-01T10:00:00.000Z') + index * 60_000).toISOString()
  }));
  supabaseService.fetchConversationWithHistory = async (channel, externalUserId) => {
    fetches++;
    assert.equal(channel, 'whatsapp');
    assert.equal(externalUserId, accountId, 'the lookup is scoped to the exact channel account');
    return {
      id: conversationId,
      channel,
      external_user_id: externalUserId,
      customer_name: 'ليلى',
      customer_phone: '+962790000111',
      is_bot_active: true,
      messages: [...remoteHistory, ...(fetches > 1 ? [{
        id: 'db-message-arrived-between-turns',
        sender: 'customer',
        content: 'رسالة جديدة وصلت من نسخة قاعدة البيانات بين السؤالين',
        created_at: '2026-11-03T10:00:00.000Z'
      }] : [])]
    };
  };

  let generated = 0;
  fake('post', /openrouter\.ai/, () => ({
    choices: [{ message: { content: JSON.stringify({ reply_text: `رد تجريبي ${++generated}` }) } }]
  }));
  const sent = [];
  const adapter = { isReady: () => true, send: async (_conv, text) => { sent.push(text); return { ok: true }; } };

  await replyEngine.ingest({
    channel: 'whatsapp', externalUserId: accountId, customerName: 'ليلى',
    text: 'حاب أحكيلك تفاصيل إضافية عن المشروع', externalMessageId: 'inbound-1', adapter
  });
  await waitForIdle(conversationId);

  const firstRequest = calls.find(call => /openrouter\.ai/.test(call.url));
  const firstContext = JSON.stringify(firstRequest.body.messages);
  assert.equal(fetches, 1, 'the transcript is refreshed even though the conversation was already cached locally');
  assert.match(firstContext, /تفصيل قديم جداً يجب أن يبقى ضمن سياق النموذج/, 'messages older than the former 20-message window reach the model');
  assert.match(firstContext, /تفصيل محفوظ محلياً ولم يصل بعد/, 'unsynced local messages are merged rather than discarded');
  assert.match(firstContext, /حاب أحكيلك تفاصيل إضافية عن المشروع/);

  await replyEngine.ingest({
    channel: 'whatsapp', externalUserId: accountId, customerName: 'ليلى',
    text: 'وعندي سؤال متابعة عن الخطوة التالية', externalMessageId: 'inbound-2', adapter
  });
  await waitForIdle(conversationId);

  const modelCalls = calls.filter(call => /openrouter\.ai/.test(call.url));
  const secondContext = JSON.stringify(modelCalls[1].body.messages);
  assert.equal(fetches, 2, 'each separate inbound question triggers a fresh database history read');
  assert.match(secondContext, /رسالة جديدة وصلت من نسخة قاعدة البيانات بين السؤالين/);
  assert.match(secondContext, /تفصيل قديم جداً يجب أن يبقى ضمن سياق النموذج/);
  assert.match(secondContext, /رد تجريبي 1/, 'the prior bot reply is part of the next turn context');
  assert.match(secondContext, /وعندي سؤال متابعة عن الخطوة التالية/);
  assert.deepEqual(sent, ['رد تجريبي 1', 'رد تجريبي 2']);
});

test('restored short numeric answer is linked to the previous lost-customer question before AI responds', async t => {
  const originalFetch = supabaseService.fetchConversationWithHistory;
  const originalRefresh = knowledgeService.refreshIfStale;
  const originalStatus = knowledgeService.remoteKnowledgeStatus;
  const originalDocuments = knowledgeService.remoteDocuments;
  const originalFaq = knowledgeService.remoteFaq;
  t.after(() => {
    supabaseService.fetchConversationWithHistory = originalFetch;
    knowledgeService.refreshIfStale = originalRefresh;
    knowledgeService.remoteKnowledgeStatus = originalStatus;
    knowledgeService.remoteDocuments = originalDocuments;
    knowledgeService.remoteFaq = originalFaq;
  });
  knowledgeService.refreshIfStale = async () => true;
  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteDocuments = [{ title: 'test', text: 'Atlead support information.' }];
  knowledgeService.remoteFaq = [];

  const accountId = 'whatsapp-account-lost-leads';
  const conversationId = 'lost-leads-history-conversation';
  const question = 'نعم، بنتابع العميل بعد أول تواصل حسب قواعد زمنية وشروط بتحددوها إنتو: متى وكم مرة. ولما يلزم تدخل بشري، بيتنبه فريقكم. كم عميل تقريباً بيضيع عليكم بسبب المتابعة؟';
  storage.saveConversation({
    id: conversationId, channel: 'whatsapp', external_user_id: accountId,
    customer_name: 'عميل اختبار', messages: []
  });
  let fetches = 0;
  supabaseService.fetchConversationWithHistory = async (channel, externalUserId) => {
    fetches++;
    assert.equal(channel, 'whatsapp');
    assert.equal(externalUserId, accountId);
    return {
      id: conversationId, channel, external_user_id: externalUserId,
      customer_name: 'عميل اختبار', is_bot_active: true,
      messages: [{ id: 'db-lost-leads-question', sender: 'bot', content: question, created_at: '2026-12-02T07:07:52.290Z' }]
    };
  };

  let requestBody;
  fake('post', /openrouter\.ai/, request => {
    requestBody = request.body;
    return { choices: [{ message: { content: JSON.stringify({
      reply_text: 'وصلتني، تقريباً ١٠ عملاء عم يضيعوا بسبب المتابعة. هالعدد بالأسبوع ولا بالشهر؟',
      buying_probability: 55
    }) } }] };
  });
  const sent = [];
  const adapter = { isReady: () => true, send: async (_conv, text) => { sent.push(text); return { ok: true }; } };
  await replyEngine.ingest({
    channel: 'whatsapp', externalUserId: accountId, customerName: 'عميل اختبار',
    text: '١٠ تقريبا', externalMessageId: 'lost-leads-answer-1', adapter
  });
  await waitForIdle(conversationId);

  const saved = storage.getConversationById(conversationId);
  assert.equal(fetches, 1, 'the exact Supabase account transcript is fetched before responding');
  assert.equal(saved.customer_facts.lost_leads.value, '١٠ تقريبا');
  assert.equal(saved.customer_facts.monthly_inquiries, undefined);
  assert.match(JSON.stringify(requestBody.messages), /كم عميل تقريباً بيضيع عليكم بسبب المتابعة/);
  assert.match(JSON.stringify(requestBody.messages), /عدد العملاء الذين يضيعون بسبب المتابعة: ١٠ تقريبا/);
  assert.match(JSON.stringify(requestBody.messages), /آخر سؤال واضح في سجل المحادثة/);
  assert.deepEqual(sent, ['وصلتني، تقريباً ١٠ عملاء عم يضيعوا بسبب المتابعة. هالعدد بالأسبوع ولا بالشهر؟']);
});

test('does not lose a concurrent local inbound message when an older database read finishes later', async t => {
  const originalFetch = supabaseService.fetchConversationWithHistory;
  const originalRefresh = knowledgeService.refreshIfStale;
  const originalStatus = knowledgeService.remoteKnowledgeStatus;
  const originalDocuments = knowledgeService.remoteDocuments;
  const originalFaq = knowledgeService.remoteFaq;
  t.after(() => {
    supabaseService.fetchConversationWithHistory = originalFetch;
    knowledgeService.refreshIfStale = originalRefresh;
    knowledgeService.remoteKnowledgeStatus = originalStatus;
    knowledgeService.remoteDocuments = originalDocuments;
    knowledgeService.remoteFaq = originalFaq;
  });
  knowledgeService.refreshIfStale = async () => true;
  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteDocuments = [{ title: 'test', text: 'Atlead support information.' }];
  knowledgeService.remoteFaq = [];

  const accountId = 'concurrent-account-9';
  const conversationId = 'concurrent-history-conversation';
  storage.saveConversation({
    id: conversationId,
    channel: 'whatsapp',
    external_user_id: accountId,
    customer_name: 'سارة',
    messages: []
  });
  const persisted = {
    id: conversationId,
    channel: 'whatsapp',
    external_user_id: accountId,
    customer_name: 'سارة',
    is_bot_active: true,
    messages: [{ id: 'db-before-race', sender: 'customer', content: 'سياق محفوظ قبل التزامن', created_at: '2026-11-01T09:00:00.000Z' }]
  };
  const resolvers = [];
  supabaseService.fetchConversationWithHistory = () => new Promise(resolve => resolvers.push(resolve));
  let generated = 0;
  fake('post', /openrouter\.ai/, () => ({
    choices: [{ message: { content: JSON.stringify({ reply_text: `رد سباق ${++generated}` }) } }]
  }));
  const adapter = { isReady: () => true, send: async () => ({ ok: true }) };
  const waitForReads = async count => {
    for (let i = 0; i < 100 && resolvers.length < count; i++) await sleep(2);
    assert.equal(resolvers.length, count, 'both inbound turns began their database refresh');
  };

  const earlier = replyEngine.ingest({
    channel: 'whatsapp', externalUserId: accountId, customerName: 'سارة',
    text: 'الرسالة الأولى التي لا يجب فقدانها', externalMessageId: 'race-inbound-1', adapter
  });
  await waitForReads(1);
  const later = replyEngine.ingest({
    channel: 'whatsapp', externalUserId: accountId, customerName: 'سارة',
    text: 'الرسالة الثانية المتزامنة', externalMessageId: 'race-inbound-2', adapter
  });
  await waitForReads(2);

  // The second read completes first. The first read then returns a stale DB snapshot.
  resolvers[1](persisted);
  await later;
  resolvers[0](persisted);
  await earlier;
  await waitForIdle(conversationId);

  const finalConversation = storage.getConversationById(conversationId);
  const content = finalConversation.messages.map(message => message.content);
  assert.ok(content.includes('الرسالة الأولى التي لا يجب فقدانها'));
  assert.ok(content.includes('الرسالة الثانية المتزامنة'));
  assert.ok(content.includes('سياق محفوظ قبل التزامن'));
  const modelCalls = calls.filter(call => /openrouter\.ai/.test(call.url));
  assert.ok(modelCalls.length > 0);
  const lastContext = JSON.stringify(modelCalls.at(-1).body.messages);
  assert.match(lastContext, /الرسالة الأولى التي لا يجب فقدانها/);
  assert.match(lastContext, /الرسالة الثانية المتزامنة/);
});
