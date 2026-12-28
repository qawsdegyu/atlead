// No calendar and the qualification call switched off: offer two options, record the choice, never claim a booking.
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

test('"بدي احجز استشاره مجانيه": two options first, then the chosen time goes to the engineer', async () => {
  let conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900000', customer_name: 'operix' });
  // The model wants to hand off straight away (what happened on WhatsApp).
  answers = [{ reply_text: 'تمام', handoff_triggered: true, buying_probability: 90 }];
  const first = await say(conv, 'بدي احجز استشاره مجانيه');
  assert.match(first.reply, /المهندس مهند رح يتواصل معك/);
  assert.match(first.reply, /بكرا ولا بعد بكرا/);
  assert.doesNotMatch(first.reply, /مكالمة التأهيل|غير متاح/);

  answers = [{ reply_text: 'ممتاز', buying_probability: 85 }];
  const second = await say(conv, 'بكرا');
  assert.equal(second.handoff, true, 'the engineer is told about the chosen time');
  assert.doesNotMatch(second.reply, /تم تأكيد|محجوز/, 'no confirmed booking is claimed');
  conv = storage.getConversationById(conv.id);
  assert.equal(conv.requested_meeting_time, 'بكرا');
});

test('English booking request gets two options and the chosen time is recorded', async () => {
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900001', customer_name: 'Sam' });
  answers = [{ reply_text: 'Sure', handoff_triggered: true, buying_probability: 90 }];
  const first = await say(conv, 'I want to book a free consultation');
  assert.match(first.reply, /tomorrow or the day after/);
  answers = [{ reply_text: 'Great' }];
  const second = await say(conv, 'tomorrow');
  assert.equal(second.handoff, true);
  assert.equal(storage.getConversationById(conv.id).requested_meeting_time, 'tomorrow');
});

test('while the AI is down: an unknown question and a meeting request still get confident replies', async () => {
  fake('post', /openrouter\.ai/, () => { throw new Error('down'); });
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900003', customer_name: 'x' });
  await say(conv, 'مرحبا');
  const unknown = await say(conv, 'هل بتقبلوا الدفع بالعملات الرقمية؟');
  assert.doesNotMatch(unknown.reply, /أخمّن|مؤكّد|مش متأكد/);
  const meeting = await say(conv, 'بدي أعمل اجتماع مع المهندس');
  assert.match(meeting.reply, /بكرا ولا بعد بكرا/);
});

test('a message mentioning Facebook is not mistaken for a booking request', async () => {
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: '962780900002', customer_name: 'x' });
  answers = [{ reply_text: 'We reply on Facebook and Instagram too.' }];
  const r = await say(conv, 'Do you work with Facebook pages?');
  assert.equal(r.reply, 'We reply on Facebook and Instagram too.');
});
