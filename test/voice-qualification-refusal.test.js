// Refusing voice qualification must be respected; engineer scheduling remains locked until qualification.
const { fake, reset, status, calls } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const callService = require('../src/services/callService');
const crmService = require('../src/services/crmService');

function configureOfflineAi() {
  reset();
  storage.updateSettings({
    ai: { openai_api_key: 'sk-test-local', provider: 'openai' },
    ai_call: { enabled: true },
    calendar: { enabled: false }
  }, { skipDbSync: true });
  // Exercise the production fallback without contacting an AI provider or the internet.
  fake('post', /api\.openai\.com/, () => status(503, { error: { message: 'synthetic provider outage' } }));
}

test.beforeEach(configureOfflineAi);

async function conversationAfterQualificationLink(id, customerText) {
  let conversation = storage.saveConversation({
    id,
    channel: 'whatsapp',
    customer_name: 'عميل اختبار اصطناعي',
    customer_phone: '+962700000000',
    lead_stage: 'discovery',
    classification: 'Warm',
    interest_score: 40,
    ai_call_status: 'offered',
    ai_call_qualified: false,
    messages: []
  });
  const session = callService.createSession(conversation);
  conversation = storage.saveConversation({
    ...conversation,
    messages: [
      { sender: 'bot', content: `رابط مكالمة التأهيل الصوتي: ${callService.publicUrl(session.token)}` },
      { sender: 'customer', content: customerText }
    ]
  });
  return { conversation, session };
}

function assertNoResendOrAppointment(result, conversationId, originalSessionCount = 1) {
  assert.doesNotMatch(result.reply_text, /\/call\//i, 'do not send the qualification link again after refusal');
  assert.notEqual(result.offer_ai_call, true, 'do not offer the refused call again');
  assert.notEqual(result.ai_call_offered, true);
  assert.notEqual(result.scheduling, true, 'a declined qualification call is not scheduling consent');
  assert.equal(result.requested_time ?? null, null);
  assert.notEqual(result.consultation_requested, true);
  assert.equal(result.appointment ?? null, null);
  assert.equal(result.book_start ?? null, null);
  assert.notEqual(result.handoff_triggered, true, 'do not hand off merely because the customer refused');
  assert.equal(callService.forConversation(conversationId).length, originalSessionCount, 'do not create another call session');
}

test('plain refusal of the previously offered voice qualification is acknowledged without repeating the link', async () => {
  const text = 'لا شكراً، ما بدي أكمل مكالمة التأهيل الصوتية.';
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-only', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assertNoResendOrAppointment(result, conversation.id);
  assert.doesNotMatch(result.reply_text, /رابط المكالمة|أكمل مكالمة التأهيل/i, 'the response should not pressure the customer to take the call');
  assert.equal(calls.length, 0, 'a clear refusal should be handled without calling an AI provider');
});

test('refusal is not handed off because of a stale high buying score from an earlier turn', async () => {
  const text = 'لا شكراً، ما بدي أكمل مكالمة التأهيل الصوتية.';
  let { conversation } = await conversationAfterQualificationLink('voice-refusal-stale-score', text);
  conversation = storage.saveConversation({ ...conversation, interest_score: 99, lead_stage: 'deal_closing' });

  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assert.equal(result.buying_probability, 99, 'the fixture preserves the earlier score to exercise the handoff guard');
  assert.equal(crmService.shouldHandoff(result), false, 'a refusal is not authorization for a sales handoff');
  assert.equal(calls.length, 0);
});

test('refusal followed by a direct engineer-meeting request does not resend the link, show times, or bypass qualification', async () => {
  const text = 'ما بدي مكالمة التأهيل، بدي موعد مباشر مع المهندس بكرا الساعة 10:00.';
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-direct-meeting', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assertNoResendOrAppointment(result, conversation.id);
  assert.doesNotMatch(result.reply_text, /\d{1,2}:\d{2}|بكرا|غداً|غدا/i, 'do not offer a time before qualification');
  assert.equal(calls.length, 0, 'a clear refusal should be handled without calling an AI provider');
});

test('hesitant customer asking for time to think is treated as a deferral, not renewed call consent', async () => {
  const text = 'مش متأكد من مكالمة التأهيل، خليني أفكر شوي.';
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-hesitant-deferral', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'contextual_deferral');
  assertNoResendOrAppointment(result, conversation.id);
  assert.match(result.reply_text, /خذ وقتك|موجودين/);
  assert.equal(calls.length, 0, 'a clear deferral should not need an AI-provider call');
});

test('partial refusal for now with possible later interest does not trigger pressure or handoff', async () => {
  const text = 'هسا مش حابب أكمل مكالمة التأهيل، يمكن بعدين.';
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-partial-later', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assertNoResendOrAppointment(result, conversation.id);
  assert.doesNotMatch(result.reply_text, /اتصل|تواصل|موعد|رابط المكالمة/i);
  assert.equal(calls.length, 0);
});

test('short “no thanks” after the bot offered the call is recognized from conversation context', async () => {
  const text = 'لا شكراً.';
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-short-answer', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assertNoResendOrAppointment(result, conversation.id);
  assert.equal(calls.length, 0);
});

test('English partial refusal to the previously offered qualification call is respected', async () => {
  const text = "No thanks, I'm not ready for the voice qualification call yet.";
  const { conversation } = await conversationAfterQualificationLink('voice-refusal-english', text);
  const result = await ai.generateReply(conversation, text);

  assert.equal(result.source, 'voice_qualification_declined');
  assertNoResendOrAppointment(result, conversation.id);
  assert.doesNotMatch(result.reply_text, /[؀-ۿ]/, 'keep the response in the customer\'s language');
  assert.equal(calls.length, 0);
});

test('booking tool rejects an unqualified customer even if a time was incorrectly exposed and selected', async () => {
  const slotDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(Date.now() + 86400000));
  const start = `${slotDate} 10:00`;
  const conversation = storage.saveConversation({
    id: 'voice-refusal-booking-guard',
    channel: 'simulator_call',
    ai_call_status: 'in_progress',
    ai_call_qualified: false,
    messages: []
  });
  const session = callService.createSession(conversation);
  session.status = 'in_progress';
  session.mode = 'browser';
  session.mock_calendar = true;
  session.free_times_checked_at = new Date().toISOString();
  session.free_slots = [{ start, label_ar: `بكرا الساعة 10:00`, label_en: 'tomorrow at 10:00' }];
  session.transcript = [
    { id: 'offer', role: 'assistant', text: `بكرا الساعة 10:00، بناسبك؟`, offered_slots: [start], offered_slot_text: `بكرا الساعة 10:00، بناسبك؟` },
    { id: 'refusal-and-selection', role: 'customer', text: 'ما بدي مكالمة التأهيل، باختار بكرا الساعة 10:00 لموعد المهندس.' }
  ];
  callService.save(session);

  const result = await callService.tool(session.token, 'book_engineer_meeting', { start });

  assert.equal(result.booked, false);
  assert.equal(result.qualification_required, true);
  assert.equal(storage.getConversationById(conversation.id).appointment_at, undefined);
  assert.equal(calls.some(call => /googleapis\.com\/calendar/.test(call.url)), false, 'the rehearsal must never touch Google Calendar');
});
