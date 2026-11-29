// No calendar and no AI-call link: the bot must not collect a time, confirm a booking or hand off.
const { fake, reset } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const crm = require('../src/services/crmService');
const replyEngine = require('../src/services/replyEngine');

let answers;
test.beforeEach(() => {
  reset();
  storage.updateSettings({
    ai: { openrouter_api_key: 'sk-or-x', provider: 'openrouter', openai_api_key: '' },
    calendar: { enabled: false }, ai_call: { enabled: false },
    handoff: { handoff_message: 'تمام، {rep} رح يتواصل معك.', representative_name: 'م. مهند' },
    business_hours: { enabled: false }
  }, { skipDbSync: true });
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify(answers.shift() || { reply_text: 'تمام' }) } }] }));
});

async function say(conv, text) {
  storage.addMessage(conv.id, { sender: 'customer', content: text, media_type: 'text' });
  conv = storage.getConversationById(conv.id);
  const r = await ai.generateReply({ ...conv, messages: conv.messages.slice(0, -1) }, text);
  const handoff = crm.shouldHandoff(r) && !conv.handoff_at;
  const reply = crm.replyForTurn(conv.id, r, handoff);
  storage.addMessage(conv.id, { sender: 'bot', content: reply, media_type: 'text' });
  await replyEngine.applyAiState(storage.getConversationById(conv.id), r, handoff);
  return { reply, handoff };
}

test('"بدي احجز استشاره مجانيه": blocks time collection and handoff when the qualification link is unavailable', async () => {
  let conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900000', customer_name: 'operix' });
  // The model wants to hand off straight away (what happened on WhatsApp).
  answers = [{ reply_text: 'تمام', handoff_triggered: true, buying_probability: 90 }];
  const first = await say(conv, 'بدي احجز استشاره مجانيه');
  assert.equal(first.handoff, false, 'no instant handoff');
  assert.match(first.reply, /مكالمة التأهيل/);
  assert.match(first.reply, /(?:الرابط|رابطها) غير متاح/);
  assert.doesNotMatch(first.reply, /أي يوم ووقت|\d{1,2}:\d{2}/, 'no time is requested or offered');
  assert.doesNotMatch(first.reply, /رح يتواصل معك/);

  answers = [{ reply_text: 'ممتاز', buying_probability: 85 }];
  const second = await say(conv, 'يوم الأحد الساعة 11 الصبح');
  assert.equal(second.handoff, false, 'the requested time is not handed to the engineer before qualification');
  assert.match(second.reply, /مكالمة التأهيل/);
  assert.doesNotMatch(second.reply, /سجّلت طلبك|تم تأكيد|محجوز/);
  conv = storage.getConversationById(conv.id);
  assert.ok(!conv.requested_meeting_time);
  assert.ok(!conv.handoff_at);
});

test('English booking request is gated and a supplied time is not stored before qualification', async () => {
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900001', customer_name: 'Sam' });
  answers = [{ reply_text: 'Sure', handoff_triggered: true, buying_probability: 90 }];
  const first = await say(conv, 'I want to book a free consultation');
  assert.equal(first.handoff, false);
  assert.match(first.reply, /voice qualification call/i);
  assert.match(first.reply, /link is unavailable/i);
  assert.doesNotMatch(first.reply, /Which day and time/);
  answers = [{ reply_text: 'Great' }];
  const second = await say(conv, 'Sunday at 11 am');
  assert.equal(second.handoff, false);
  assert.match(second.reply, /voice qualification call/i);
  assert.doesNotMatch(second.reply, /noted your request|confirmed/i);
  assert.equal(storage.getConversationById(conv.id).requested_meeting_time, undefined);
});

test('a message mentioning Facebook is not mistaken for a booking request', async () => {
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900002', customer_name: 'x' });
  answers = [{ reply_text: 'We reply on Facebook and Instagram too.' }];
  const r = await say(conv, 'Do you work with Facebook pages?');
  assert.equal(r.reply, 'We reply on Facebook and Instagram too.');
});
