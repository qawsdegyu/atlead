require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const memory = require('../src/services/customerMemoryService');

test('form answers become sourced facts and are included in the AI context', () => {
  const conversation = memory.enrichConversation({
    form_answers: {
      business_type: 'تجارة أقمشة',
      inquiries_monthly: '60',
      challenge: 'تأخر الرد على العملاء'
    },
    form_answer_labels: {
      business_type: 'طبيعة النشاط',
      inquiries_monthly: 'عدد الاستفسارات بالشهر',
      challenge: 'التحدي الأكبر'
    },
    form_submitted_at: '2026-10-02T12:00:00.000Z',
    messages: []
  });

  assert.equal(conversation.customer_facts.business_type.value, 'تجارة أقمشة');
  assert.equal(conversation.customer_facts.business_type.source, 'form');
  assert.equal(conversation.customer_facts.monthly_inquiries.value, '60');
  assert.equal(conversation.customer_facts.challenge.value, 'تأخر الرد على العملاء');
  const prompt = memory.promptText(conversation);
  assert.match(prompt, /تجارة أقمشة/);
  assert.match(prompt, /60/);
  assert.match(prompt, /لا تسأله عنها مجدداً/);
});

test('facts with no trustworthy source timestamp do not invent an observation time', () => {
  const formFacts = memory.factsFromForm({ business_type: 'متجر عطور' });
  const profile = memory.enrichConversation({ business_type: 'متجر عطور', messages: [] });
  assert.equal(formFacts.business_type.observed_at, undefined);
  assert.equal(profile.customer_facts.business_type.observed_at, undefined);
});

test('conversation restoration learns an answer to a clear prior question and a later correction wins', () => {
  const facts = memory.factsFromMessages([
    { id: 'm1', sender: 'bot', content: 'شو طبيعة نشاطك؟', created_at: '2026-10-01T10:00:00.000Z' },
    { id: 'm2', sender: 'customer', content: 'تجارة أقمشة', created_at: '2026-10-01T10:01:00.000Z' },
    { id: 'm3', sender: 'bot', content: 'هل تغير نوع نشاطك؟', created_at: '2026-10-03T10:00:00.000Z' },
    { id: 'm4', sender: 'customer', content: 'نعم، صار متجر ملابس', created_at: '2026-10-03T10:01:00.000Z' }
  ]);

  assert.equal(facts.business_type.value, 'نعم، صار متجر ملابس');
  assert.equal(facts.business_type.source, 'customer_message');
  assert.equal(facts.business_type.message_id, 'm4');
  assert.equal(facts.business_type.history.at(-1).value, 'تجارة أقمشة');
});

test('a short numeric answer to the lost-customers question is stored in the correct slot', () => {
  const question = 'نعم، بنتابع العميل بعد أول تواصل حسب قواعد زمنية وشروط بتحددوها إنتو: متى وكم مرة. ولما يلزم تدخل بشري، بيتنبه فريقكم. كم عميل تقريباً بيضيع عليكم بسبب المتابعة؟';
  const messages = [
    { id: 'lost-leads-question', sender: 'bot', content: question, created_at: '2026-12-02T07:07:52.290Z' },
    { id: 'lost-leads-answer', sender: 'customer', content: '١٠ تقريبا', created_at: '2026-12-02T07:08:38.502Z' }
  ];
  const facts = memory.factsFromMessages(messages);

  assert.deepEqual(memory.questionSlots(question), ['lost_leads']);
  assert.equal(facts.lost_leads.value, '١٠ تقريبا');
  assert.equal(facts.lost_leads.confidence, 'answer_to_previous_question');
  assert.equal(facts.lost_leads.message_id, 'lost-leads-answer');
  assert.equal(facts.monthly_inquiries, undefined, 'a lost-customer count is not a monthly inquiry count');

  const restored = memory.enrichConversation({
    messages,
    customer_facts: {
      monthly_inquiries: {
        value: '١٠ تقريبا', label: 'monthly_inquiries', source: 'customer_message',
        confidence: 'answer_to_previous_question', observed_at: '2026-12-02T07:08:38.502Z', message_id: 'lost-leads-answer'
      }
    }
  });
  assert.equal(restored.customer_facts.monthly_inquiries, undefined, 'a stale misclassified fact is rebuilt from its source message');
  assert.equal(restored.customer_facts.lost_leads.value, '١٠ تقريبا');
  assert.match(memory.promptText(restored), /عدد العملاء الذين يضيعون بسبب المتابعة: ١٠ تقريبا/);
});

test('conflicting form, saved-profile, and message facts use the latest value and do not repeat its question', () => {
  const conversation = memory.enrichConversation({
    business_type: 'مكتب محاماة',
    form_answers: { business_type: 'عيادة أسنان' },
    form_answer_labels: { business_type: 'طبيعة النشاط' },
    form_submitted_at: '2026-10-01T10:00:00.000Z',
    customer_facts: {
      business_type: {
        value: 'متجر ملابس', label: 'نوع النشاط', source: 'saved_profile',
        confidence: 'saved_field', observed_at: '2026-10-02T10:00:00.000Z'
      }
    },
    messages: [
      { id: 'm-latest-business', sender: 'customer', content: 'أنا صاحبة متجر عطور', created_at: '2026-10-03T10:00:00.000Z' }
    ]
  });

  assert.equal(conversation.customer_facts.business_type.value, 'متجر عطور');
  const prompt = memory.promptText(conversation);
  assert.match(prompt, /متجر عطور/);
  assert.doesNotMatch(prompt, /عيادة أسنان|متجر ملابس|مكتب محاماة/);

  const reply = memory.removeAnsweredQuestions(
    'وصلني تصحيحك. شو طبيعة شغلك؟ وبأي مدينة تعمل؟',
    conversation
  );
  assert.doesNotMatch(reply, /شو طبيعة شغلك/);
  assert.match(reply, /بأي مدينة تعمل؟/);
});

test('explicit statements and labeled multi-answer messages can rebuild facts without guessing', () => {
  const facts = memory.extractDirectFacts(
    'النشاط: متجر عطور\nالاستفسارات الشهرية: ٤٠\nالتحدي: تأخر الرد\nالتواصل المفضل: WhatsApp',
    { source: 'customer_message', observedAt: '2026-10-05T09:00:00.000Z', messageId: 'm5' }
  );

  assert.equal(facts.business_type.value, 'متجر عطور');
  assert.equal(facts.monthly_inquiries.value, '٤٠');
  assert.equal(facts.challenge.value, 'تأخر الرد');
  assert.equal(facts.channels_used.value, 'WhatsApp');
  assert.equal(facts.business_type.message_id, 'm5');
  assert.equal(memory.extractDirectFacts('عندي عيادة وبضيعوا علينا مواعيد').business_type, undefined);
});

test('known questions are removed without removing a separate unanswered question or direct request', () => {
  const conversation = {
    form_answers: { business_type: 'متجر عطور', inquiries_monthly: '80' },
    form_answer_labels: { business_type: 'طبيعة النشاط', inquiries_monthly: 'عدد الاستفسارات بالشهر' },
    messages: []
  };
  const reply = memory.removeAnsweredQuestions(
    'فهمت نشاطك. شو طبيعة شغلك؟ وبأي مدينة تعمل؟',
    conversation
  );
  assert.doesNotMatch(reply, /شو طبيعة شغلك/);
  assert.match(reply, /بأي مدينة تعمل؟/);
  const cityReply = memory.removeAnsweredQuestions('بأي مدينة تعمل؟', {
    form_answers: { city: 'عمّان' },
    form_answer_labels: { city: 'المدينة' },
    messages: []
  });
  assert.doesNotMatch(cityReply, /بأي مدينة تعمل/);
  assert.match(memory.removeAnsweredQuestions('هل أرسل لك ملف الشركة؟', conversation), /ملف الشركة/);
});

test('multi-part replies retain an unknown follow-up and remove only known form questions', () => {
  const conversation = {
    form_answers: { business_type: 'تجارة أقمشة', inquiries_monthly: '60' },
    form_answer_labels: { business_type: 'طبيعة النشاط', inquiries_monthly: 'عدد الاستفسارات بالشهر' },
    messages: []
  };
  const reply = memory.removeAnsweredQuestions(
    'عرفت إن نشاطك تجارة أقمشة، شو طبيعة شغلك وكم استفسار بيوصلك بالشهر؟ وبأي مدينة تعمل؟',
    conversation
  );
  assert.match(reply, /عرفت إن نشاطك تجارة أقمشة/);
  assert.doesNotMatch(reply, /شو طبيعة شغلك|كم استفسار/);
  assert.match(reply, /بأي مدينة تعمل؟/);
});


test('Supabase memory round-trip stores structured profile facts and can rebuild them from restored messages', async t => {
  const supabase = require('../src/services/supabaseService');
  const previousGetClient = supabase.getClient;
  const database = { conversations: new Map(), messages: [] };
  const clone = value => JSON.parse(JSON.stringify(value));

  class Builder {
    constructor(table) { this.table = table; this.filters = {}; this.action = null; this.payload = null; this.maxRows = Infinity; this.offset = 0; this.orderings = []; }
    upsert(payload) { this.action = 'upsert'; this.payload = payload; return this; }
    insert(payload) { this.action = 'insert'; this.payload = payload; return this; }
    select() { if (!this.action) this.action = 'select'; return this; }
    eq(key, value) { this.filters[key] = value; return this; }
    order(column, options = {}) { this.orderings.push({ column, ascending: options.ascending !== false }); return this; }
    limit(value) { this.maxRows = value; return this; }
    range(start, end) { this.offset = start; this.maxRows = end - start + 1; return this; }
    single() {
      const row = clone(this.payload);
      if (this.table === 'conversations') {
        const id = 'uuid-customer-memory-roundtrip';
        const saved = { ...row, id };
        database.conversations.set(id, saved);
        return Promise.resolve({ data: clone(saved), error: null });
      }
      return Promise.resolve({ data: row, error: null });
    }
    maybeSingle() {
      const rows = this.filteredRows();
      return Promise.resolve({ data: rows[0] ? clone(rows[0]) : null, error: null });
    }
    filteredRows() {
      const rows = this.table === 'conversations' ? [...database.conversations.values()] : database.messages;
      return rows.filter(row => Object.entries(this.filters).every(([key, value]) => row[key] === value));
    }
    then(resolve, reject) {
      try {
        if (this.action === 'upsert' || this.action === 'insert') {
          const records = Array.isArray(this.payload) ? this.payload : [this.payload];
          if (this.table === 'messages') database.messages.push(...records.map(clone));
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        }
        let rows = this.filteredRows();
        if (this.orderings.length) rows = rows.sort((a, b) => {
          for (const ordering of this.orderings) {
            const delta = String(a[ordering.column] || '').localeCompare(String(b[ordering.column] || ''));
            if (delta) return ordering.ascending ? delta : -delta;
          }
          return 0;
        });
        return Promise.resolve({ data: clone(rows.slice(this.offset, this.offset + this.maxRows)), error: null }).then(resolve, reject);
      } catch (error) { return Promise.reject(error).then(resolve, reject); }
    }
  }

  supabase.getClient = () => ({ from: table => new Builder(table) });
  t.after(() => { supabase.getClient = previousGetClient; });

  const conversation = {
    id: 'conv_customer_memory_roundtrip',
    channel: 'whatsapp',
    external_user_id: '+962790000111',
    customer_name: 'عميلة تجريبية',
    customer_phone: '+962790000111',
    business_type: null,
    form_answers: { business_type: 'تجارة أقمشة', inquiries_monthly: '40', challenge: 'تأخر الرد' },
    form_answer_labels: { business_type: 'طبيعة النشاط', inquiries_monthly: 'عدد الاستفسارات بالشهر', challenge: 'التحدي' },
    form_answer_labels_en: {},
    form_submitted_at: '2026-10-02T10:00:00.000Z',
    messages: [
      { id: 'm-customer-1', sender: 'customer', content: 'النشاط: تجارة أقمشة\nاستفسارات الأسبوع: 40', created_at: '2026-10-01T10:00:00.000Z' },
      { id: 'm-bot-1', sender: 'bot', content: 'شو التحدي الأكبر بتواجهه بمتابعة العملاء؟', created_at: '2026-10-01T10:01:00.000Z' },
      { id: 'm-customer-2', sender: 'customer', content: 'تأخر الرد', created_at: '2026-10-01T10:02:00.000Z' }
    ]
  };

  const saved = await supabase.saveConversation(conversation);
  assert.equal(saved.id, 'uuid-customer-memory-roundtrip');
  const savedRow = database.conversations.get(saved.id);
  assert.equal(savedRow.metadata.profile.customer_facts.business_type.value, 'تجارة أقمشة');
  assert.equal(savedRow.metadata.profile.customer_facts.business_type.source, 'form');
  assert.equal(savedRow.metadata.profile.form_answers.inquiries_monthly, '40');
  await supabase.saveMessagesBulk(conversation.messages, conversation, saved.id);

  const restored = await supabase.fetchConversationWithHistory('whatsapp', '+962790000111');
  assert.equal(restored.customer_facts.business_type.value, 'تجارة أقمشة');
  assert.equal(restored.form_answers.challenge, 'تأخر الرد');
  assert.equal(restored.messages.length, 3);

  const olderMessages = Array.from({ length: 505 }, (_, index) => ({
    id: `uuid-history-${index}`,
    conversation_id: saved.id,
    local_id: `history-${index}`,
    sender: index % 2 ? 'customer' : 'bot',
    content: `historical message ${index}`,
    created_at: new Date(Date.parse('2026-10-04T10:00:00.000Z') + index * 1000).toISOString()
  }));
  database.messages.push(...olderMessages);
  const completeHistory = await supabase.fetchConversationWithHistory('whatsapp', '+962790000111');
  assert.equal(completeHistory.messages.length, 508, 'default history retrieval traverses multiple database pages');
  assert.equal(completeHistory.messages[0].id, 'm-customer-1');
  assert.equal(completeHistory.messages.at(-1).id, 'history-504');
  database.messages = database.messages.filter(message => !String(message.local_id || '').startsWith('history-'));

  // Simulate an older profile that has messages but no structured facts.
  savedRow.metadata.profile = {};
  const rebuilt = await supabase.fetchConversationWithHistory('whatsapp', '+962790000111', 40);
  assert.equal(rebuilt.customer_facts.business_type.value, 'تجارة أقمشة');
  assert.equal(rebuilt.customer_facts.challenge.value, 'تأخر الرد');
  assert.equal(rebuilt.customer_facts.weekly_inquiries.value, '40');
});


test('AI prompt receives saved customer facts and its final guard removes repeated questions only', async () => {
  const { fake, calls } = require('./helpers');
  const ai = require('../src/services/aiService');
  process.env.OPENROUTER_API_KEY = 'sk-or-memory-test';
  fake('post', /openrouter\.ai/, () => ({
    choices: [{ message: { content: JSON.stringify({
      reply_text: 'عرفت إن عندك متجر عطور، شو طبيعة شغلك؟ وكم استفسار بيوصلك بالشهر؟ وبأي مدينة تعمل؟',
      buying_probability: 40
    }) } }]
  }));

  const conversation = {
    channel: 'whatsapp',
    form_answers: { business_type: 'متجر عطور', inquiries_monthly: '80' },
    form_answer_labels: { business_type: 'طبيعة النشاط', inquiries_monthly: 'عدد الاستفسارات بالشهر' },
    messages: []
  };
  const result = await ai.generateReply(conversation, 'حاب أعرف كيف أبدأ');
  assert.equal(result.source, 'ai');
  assert.match(result.reply_text, /متجر عطور/);
  assert.doesNotMatch(result.reply_text, /شو طبيعة شغلك|كم استفسار بيوصلك بالشهر/);
  assert.match(result.reply_text, /بأي مدينة تعمل؟/);
  const request = calls.find(call => /openrouter\.ai/.test(call.url));
  assert.match(JSON.stringify(request.body.messages), /متجر عطور/);
  assert.match(JSON.stringify(request.body.messages), /80/);
});


test('incoming customer facts are stored on the local conversation immediately', async () => {
  const { reset } = require('./helpers');
  const storage = require('../src/services/storageService');
  const replyEngine = require('../src/services/replyEngine');
  reset();
  delete process.env.OPENROUTER_API_KEY;
  storage.updateSettings({ bot: { reply_delay_seconds: 30, typing_indicator: false } }, { skipDbSync: true });
  const result = await replyEngine.ingest({
    channel: 'whatsapp',
    externalUserId: '+962790000222',
    customerName: 'عميلة اختبار',
    text: 'أنا صاحبة عيادة أسنان في عمان، بيوصلني 40 استفسار بالأسبوع، والتحدي عندي تأخر الرد.',
    adapter: { send: async () => ({ ok: true }) }
  });
  replyEngine.cancel(result.conversation_id);
  const saved = storage.getConversationById(result.conversation_id);
  assert.equal(saved.customer_facts.business_type.value, 'عيادة أسنان');
  assert.equal(saved.customer_facts.weekly_inquiries.value, '40 استفسار');
  assert.equal(saved.customer_facts.challenge.value, 'تأخر الرد');
});
