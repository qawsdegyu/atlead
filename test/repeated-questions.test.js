// Regression coverage for repeated FAQ questions and cumulative customer memory.
const { fake, reset, calls } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const aiService = require('../src/services/aiService');
const knowledgeService = require('../src/services/knowledgeService');
const storageService = require('../src/services/storageService');
const replyEngine = require('../src/services/replyEngine');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForReply(conversationId) {
  for (let i = 0; i < 100; i++) {
    if (!replyEngine.pending.has(conversationId)) return;
    await sleep(25);
  }
  assert.fail(`reply did not finish for ${conversationId}`);
}

test.beforeEach(() => {
  reset();
  delete process.env.OPENROUTER_API_KEY;
  storageService.updateSettings({
    ai: { provider: 'openrouter', openrouter_api_key: '' },
    bot: { reply_delay_seconds: 0, typing_indicator: false, pause_on_human_reply: true, human_pause_hours: 0 },
    business_hours: { enabled: false }
  }, { skipDbSync: true });
});

test('a paraphrased repeat of an answered FAQ gets the approved answer without asking the old follow-up again', async () => {
  process.env.OPENROUTER_API_KEY = 'sk-or-test';
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify({ reply_text: 'irrelevant model reply' }) } }] }));
  const priorQuestion = 'شو هي atlead؟';
  const faq = knowledgeService.findFaqAnswer(priorQuestion);
  assert.ok(faq);

  const result = await aiService.generateReply({
    channel: 'whatsapp',
    business_type: 'تجارة أقمشة',
    messages: [
      { sender: 'customer', content: priorQuestion },
      { sender: 'bot', content: faq.a }
    ]
  }, 'مين انتو؟');

  assert.equal(result.source, 'knowledge_repeat');
  assert.match(result.reply_text, /atlead/);
  assert.doesNotMatch(result.reply_text, /شو نوع شغلك|شو طبيعة شغلك|\?؟/);
  assert.equal(calls.filter(call => /openrouter/.test(call.url)).length, 0, 'approved knowledge handles an already-answered FAQ without a model round trip');
});

test('a standalone price question uses the latest approved FAQ answer instead of free-form model text', async t => {
  process.env.OPENROUTER_API_KEY = 'sk-or-test';
  const priorFaq = knowledgeService.remoteFaq;
  const priorStatus = knowledgeService.remoteKnowledgeStatus;
  const priorRefresh = knowledgeService.refreshIfStale;
  t.after(() => {
    knowledgeService.remoteFaq = priorFaq;
    knowledgeService.remoteKnowledgeStatus = priorStatus;
    knowledgeService.refreshIfStale = priorRefresh;
  });
  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteFaq = [{
    q: 'كم أسعاركم؟', keywords: ['سعر', 'اسعار', 'كم اسعاركم'],
    a: 'الأسعار تختلف حسب نطاق النظام. جواب لوحة المعرفة المحدّث: نحدد التكلفة بعد فهم المتطلبات.'
  }];
  knowledgeService.refreshIfStale = async () => true;
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify({ reply_text: 'رد عام لا علاقة له بالسعر.' }) } }] }));

  const result = await aiService.generateReply({ channel: 'whatsapp', messages: [] }, 'كم أسعاركم؟');
  assert.equal(result.source, 'knowledge_faq');
  assert.match(result.reply_text, /جواب لوحة المعرفة المحدّث/);
  assert.equal(calls.filter(call => /openrouter/.test(call.url)).length, 0);
});

test('a weak keyword overlap does not make an unrelated question look like a standalone FAQ', () => {
  const result = aiService.approvedFaqResult({}, 'شركتكم جديدة؟');
  assert.equal(result, null);
});

test('a company-age question is answered directly without inventing a founding year when none is documented', async t => {
  const prior = {
    status: knowledgeService.remoteKnowledgeStatus,
    documents: knowledgeService.remoteDocuments,
    faq: knowledgeService.remoteFaq,
    refresh: knowledgeService.refreshIfStale
  };
  t.after(() => {
    knowledgeService.remoteKnowledgeStatus = prior.status;
    knowledgeService.remoteDocuments = prior.documents;
    knowledgeService.remoteFaq = prior.faq;
    knowledgeService.refreshIfStale = prior.refresh;
  });
  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteDocuments = [{ title: 'Company info', text: 'atlead develops AI sales systems.' }];
  knowledgeService.remoteFaq = [];
  knowledgeService.refreshIfStale = async () => true;

  const result = await aiService.generateReply({ channel: 'whatsapp', messages: [] }, 'شركتكم جديدة؟');

  assert.equal(result.source, 'knowledge_unknown_fact');
  assert.match(result.reply_text, /ما عندي تاريخ تأسيس موثّق/);
  assert.match(result.reply_text, /أدق جواب يكون من الفريق/);
  assert.doesNotMatch(result.reply_text, /\b(?:19|20)\d{2}\b/);
  assert.equal(calls.length, 0, 'the direct answer does not send this known-unknown fact to the model');
  assert.match(knowledgeService.getSystemPrompt(), /سؤال عمر الشركة\/تأسيسها/);
});

test('a warm worker refreshes Supabase knowledge after its cache TTL and coalesces concurrent refreshes', async t => {
  const originalLoad = knowledgeService.loadFromSupabase;
  const priorStatus = knowledgeService.remoteKnowledgeStatus;
  const priorCheckedAt = knowledgeService.remoteKnowledgeCheckedAt;
  const priorPromise = knowledgeService.remoteKnowledgeRefreshPromise;
  let loads = 0;
  t.after(() => {
    knowledgeService.loadFromSupabase = originalLoad;
    knowledgeService.remoteKnowledgeStatus = priorStatus;
    knowledgeService.remoteKnowledgeCheckedAt = priorCheckedAt;
    knowledgeService.remoteKnowledgeRefreshPromise = priorPromise;
  });

  knowledgeService.remoteKnowledgeStatus = 'loaded';
  knowledgeService.remoteKnowledgeCheckedAt = 0;
  knowledgeService.remoteKnowledgeRefreshPromise = null;
  knowledgeService.loadFromSupabase = async () => {
    loads++;
    await new Promise(resolve => setTimeout(resolve, 5));
    knowledgeService.remoteKnowledgeCheckedAt = Date.now();
    knowledgeService.remoteKnowledgeStatus = 'loaded';
    return true;
  };

  const refreshed = await Promise.all([knowledgeService.refreshIfStale(), knowledgeService.refreshIfStale()]);
  assert.deepEqual(refreshed, [true, true]);
  assert.equal(loads, 1, 'simultaneous incoming messages share one Supabase refresh');
  await knowledgeService.refreshIfStale();
  assert.equal(loads, 1, 'fresh knowledge is not fetched again before the 15-second TTL expires');
});

test('a compound answer is not short-circuited by a previously answered FAQ keyword', async () => {
  process.env.OPENROUTER_API_KEY = 'sk-or-test';
  const compound = 'أنا صاحبة عيادة أسنان في عمّان، بيوصلني 50 استفسار بالأسبوع، وأكثر مشكلة عندي تأخر الرد، وبالمناسبة كم السعر؟';
  const faq = knowledgeService.findFaqAnswer('كم السعر؟');
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify({
    reply_text: 'واضح إن ضغط الاستفسارات وتأخر الرد تحدٍ مهم لعيادتك. التكلفة بتتحدد بعد ما نفهم احتياجك، وبنقدر نرتب استشارة مجانية.',
    business_type: 'عيادة أسنان',
    customer_summary: 'تدير عيادة أسنان في عمّان، ويصلها نحو 50 استفساراً أسبوعياً، وتعاني من تأخر الرد وتسأل عن السعر.',
    customer_requests: ['استفسار عن الأسعار', 'حل لتأخر الرد'],
    buying_probability: 55
  }) } }] }));

  const result = await aiService.generateReply({
    channel: 'whatsapp',
    business_type: null,
    messages: [
      { sender: 'customer', content: 'كم السعر؟' },
      { sender: 'bot', content: faq.a }
    ]
  }, compound);

  assert.equal(result.source, 'ai', 'the full model path processes the compound message');
  assert.equal(result.business_type, 'عيادة أسنان');
  assert.match(result.customer_summary, /عيادة أسنان/);
  const prompt = JSON.stringify(calls.find(call => /openrouter/.test(call.url))?.body?.messages || []);
  assert.ok(prompt.includes(compound), 'the full customer message reaches the provider');
  assert.match(prompt, /عدة أسئلة في رسالة واحدة/);
});

test('one compound inbound message schedules one reply and stores all AI-provided customer facts', async () => {
  process.env.OPENROUTER_API_KEY = 'sk-or-test';
  const phone = '+962790000004';
  const compound = 'أنا صاحبة عيادة أسنان في عمّان، بيوصلني 50 استفسار بالأسبوع، وأكثر مشكلة عندي تأخر الرد، وبالمناسبة كم السعر؟';
  const faq = knowledgeService.findFaqAnswer('كم السعر؟');
  const sent = [];
  const adapter = { send: async (_conversation, text) => { sent.push(text); return { ok: true }; } };
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify({
    reply_text: 'واضح إن ضغط الاستفسارات وتأخر الرد تحدٍ مهم لعيادتك. التكلفة بتتحدد بعد ما نفهم احتياجك، وبنقدر نرتب استشارة مجانية.',
    business_type: 'عيادة أسنان',
    customer_summary: 'تدير عيادة أسنان في عمّان، ويصلها نحو 50 استفساراً أسبوعياً، وتعاني من تأخر الرد وتسأل عن السعر.',
    customer_requests: ['استفسار عن الأسعار', 'حل لتأخر الرد'],
    buying_probability: 55
  }) } }] }));

  const conv = storageService.saveConversation({
    id: 'compound-ingest', channel: 'whatsapp', external_user_id: phone,
    customer_name: 'عميلة', business_type: null,
    messages: [
      { id: 'old-customer-question', sender: 'customer', content: 'كم السعر؟' },
      { id: 'old-bot-answer', sender: 'bot', content: faq.a }
    ]
  });
  await replyEngine.ingest({
    channel: 'whatsapp', externalUserId: phone, customerName: 'عميلة',
    text: compound, externalMessageId: 'compound-message-1', adapter
  });
  await waitForReply(conv.id);

  const saved = storageService.getConversationById(conv.id);
  assert.equal(sent.length, 1, 'the single customer message receives one reply');
  assert.equal(saved.business_type, 'عيادة أسنان');
  assert.match(saved.customer_summary, /عيادة أسنان/);
  assert.match(saved.customer_requests, /استفسار عن الأسعار/);
  assert.equal(saved.messages.filter(message => message.sender === 'customer' && message.content === compound).length, 1);
});

test('an approved services FAQ does not ask a customer with a known business type what their business is', async () => {
  const result = await aiService.generateReply({
    channel: 'whatsapp',
    business_type: 'تجارة أقمشة',
    messages: []
  }, 'شو بتعملوا؟ شو خدماتكم؟');

  assert.equal(result.source, 'knowledge_faq');
  assert.match(result.reply_text, /بنساعد الشركات/);
  assert.doesNotMatch(result.reply_text, /شو نوع شغلك|شو طبيعة شغلك|what kind of business/i);
  assert.match(result.reply_text, /تحدي|مبيعات|متابعة/);
});

test('repeating a price question does not duplicate the extracted customer request in memory', async () => {
  const sent = [];
  const phone = '+962790000003';
  const adapter = {
    isReady: () => true,
    send: async (_conversation, text) => { sent.push(text); return { ok: true }; },
    typing: async () => {}
  };

  for (const [index, text] of ['كم السعر؟', 'كم السعر؟'].entries()) {
    await replyEngine.ingest({
      channel: 'whatsapp',
      externalUserId: phone,
      customerName: 'سامر',
      text,
      externalMessageId: `repeat-price-${index}`,
      adapter
    });
    const conversation = storageService.getConversationByChannelUser('whatsapp', phone);
    await waitForReply(conversation.id);
  }

  const conversation = storageService.getConversationByChannelUser('whatsapp', phone);
  assert.equal(conversation.customer_requests, 'استفسار عن الأسعار');
  assert.equal(sent.length, 2, 'the bot continues to answer the customer');
});
