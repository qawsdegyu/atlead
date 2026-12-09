// AI voice call: offered in chat → public call page → voice AI with booking tools → analysis saved everywhere.
const { fake, reset, calls, startApp, http } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const crm = require('../src/services/crmService');
const callService = require('../src/services/callService');
const cal = require('../src/services/calendarService');
const sheets = require('../src/services/googleSheetsService');
const supabase = require('../src/services/supabaseService');
const realCheckBookingQualification = callService.checkBookingQualification;

let app;
let answers;
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const amman = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const tomorrow = amman(new Date(Date.now() + 86400000));
const humanSlot = (start) => `${Number(start.slice(8, 10))}/${Number(start.slice(5, 7))} الساعة ${start.slice(11)}`;

test.before(async () => { app = await startApp(); });
test.after(() => app.close());
test.beforeEach(() => {
  reset();
  // Most tests here exercise Calendar mechanics; dedicated tests restore the real classifier.
  callService.checkBookingQualification = async () => ({ qualified: true, analysis: { qualified: true } });
  delete process.env.ADMIN_PASSWORD;
  cal._busy = null; cal._token = null;
  storage.updateSettings({
    ai: { openrouter_api_key: 'sk-or-x', provider: 'openrouter', openai_api_key: 'sk-openai-secret' },
    ai_call: { enabled: true, model: 'gpt-realtime-2.1', voice: 'marin', max_minutes: 15, link_days: 7 },
    google_sheets: { service_account_json: JSON.stringify(sa) },
    calendar: { enabled: true, calendar_id: 'eng@gmail.com', days: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '21:00', min_notice_hours: 0, days_ahead: 3 }
  }, { skipDbSync: true });
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }));
  fake('post', /oauth2\.googleapis\.com\/token/, () => ({ access_token: 'tok', expires_in: 3600 }));
  fake('post', /calendar\/v3\/freeBusy/, () => ({ calendars: { 'eng@gmail.com': { busy: [] } } }));
  fake('post', /calendar\/v3\/calendars\/.+\/events/, () => ({ id: 'ev9', hangoutLink: 'https://meet.google.com/eng-meet' }));
  fake('post', /api\.openai\.com\/v1\/realtime\/client_secrets/, () => ({ value: 'ek_test123', expires_at: 9999999999 }));
});
test.afterEach(() => { callService.checkBookingQualification = realCheckBookingQualification; });

function newConv(name = 'رامي') {
  const conv = storage.saveConversation({ channel: 'whatsapp', external_user_id: `9627${Math.random().toString().slice(2, 10)}`, customer_name: name, business_type: 'عيادة أسنان' });
  storage.addMessage(conv.id, { sender: 'customer', content: 'بدي أعرف أكثر عن النظام', media_type: 'text' });
  return storage.getConversationById(conv.id);
}

test('an interested customer gets the call link in the chat, and that is not a handoff yet', async () => {
  const conv = newConv();
  answers = [{ reply_text: 'خلينا نحكي بمكالمة قصيرة نفهم فيها شغلك.', offer_ai_call: true, buying_probability: 90 }];
  const r = await ai.generateReply(conv, 'كيف بتشتغلوا؟ وبكم؟');
  assert.match(r.reply_text, /رابط المكالمة: http.*\/call\/[A-Za-z0-9_-]{20,}/);
  assert.equal(r.ai_call_offered, true);
  assert.equal(crm.shouldHandoff(r), false, 'the call comes before the handoff');
  assert.equal(callService.forConversation(conv.id).length, 1);
  // Asking again re-uses the same link.
  answers = [{ reply_text: 'أكيد', offer_ai_call: true }];
  await ai.generateReply(conv, 'ابعتلي الرابط مرة ثانية');
  assert.equal(callService.forConversation(conv.id).length, 1);
});

test('a completed but unqualified call cannot unlock Calendar; a booking request gets a fresh call link', async () => {
  const conv = newConv('هبة');
  storage.saveConversation({ id: conv.id, ai_call_status: 'completed', ai_call_qualified: false });
  answers = [{ reply_text: 'الأحد 30/11 الساعة 12:00 متاح، تم حجزك', book_start: `${tomorrow} 12:00`, buying_probability: 95 }];
  const r = await ai.generateReply(storage.getConversationById(conv.id), 'بدي موعد مع المهندس');
  assert.match(r.reply_text, /رابط المكالمة: http.*\/call\/[A-Za-z0-9_-]{20,}/);
  assert.doesNotMatch(r.reply_text, /\d{1,2}:\d{2}|\d{1,2}\/\d{1,2}/, 'model-proposed appointment times are suppressed');
  assert.equal(r.book_start, null);
  assert.equal(r.appointment, null);
  assert.equal(calls.filter(c => /calendar\/v3/.test(c.url)).length, 0, 'Calendar is not queried before qualification');
});

test('the call page and its API are public (private link), the dashboard stays protected', async () => {
  const s = callService.createSession(newConv('هبة'));
  process.env.ADMIN_PASSWORD = 'pw';
  const pageRes = await http(app.base, `/call/${s.token}`, { headers: { Accept: 'text/html' } });
  assert.equal(pageRes.status, 200);
  assert.match(String(pageRes.body), /oai-events/);
  assert.match(String(pageRes.body), /ثقة التفريغ ليست حكماً مؤكداً على النطق/);
  const info = await http(app.base, `/api/call/${s.token}`);
  assert.deepEqual([info.body.ok, info.body.name], [true, 'هبة']);
  assert.equal((await http(app.base, '/api/leads')).status, 401);
  assert.equal((await http(app.base, '/api/call/not-a-real-token-xxxxxxxxxx')).body.error, 'not_found');
});

test('starting the call gives the browser a short-lived key with the sales script and booking tools', async () => {
  const s = callService.createSession(newConv());
  const r = await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.key, 'ek_test123');
  assert.doesNotMatch(JSON.stringify(r.body), /sk-openai-secret/, 'the real API key never reaches the browser');
  const req = calls.find(c => /realtime\/client_secrets/.test(c.url));
  assert.equal(req.body.session.type, 'realtime');
  assert.equal(req.body.session.audio.output.voice, 'marin');
  assert.ok(req.body.session.audio.input.transcription, 'the customer\'s words are transcribed');
  assert.deepEqual(req.body.session.tools.map(t => t.name), ['get_free_times', 'book_engineer_meeting', 'end_call']);
  assert.match(req.body.session.instructions, /عيادة أسنان/, 'knows what the customer already said in chat');
  assert.match(req.body.session.instructions, /ممنوع تذكر أي سعر/);
});

test('during the call the AI reads free times and books the engineer', async () => {
  const conv = newConv();
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  const free = await http(app.base, `/api/call/${s.token}/tool`, { method: 'POST', json: { name: 'get_free_times', args: {} } });
  assert.equal(free.body.result.available, true);
  assert.match(free.body.result.slots[0].start, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const start = free.body.result.slots[0].start;
  callService.addTranscript(s.token, [
    { role: 'assistant', text: humanSlot(start) },
    { role: 'customer', text: `بدي أحجز، ${humanSlot(start)} بناسبني` }
  ]);
  const book = await http(app.base, `/api/call/${s.token}/tool`, { method: 'POST', json: { name: 'book_engineer_meeting', args: { start } } });
  assert.equal(book.body.result.booked, true);
  assert.equal(storage.getConversationById(conv.id).appointment_link, 'https://meet.google.com/eng-meet');
});

test('when the call ends, every detail is analysed and saved on the customer, the sheet row and the chat', async () => {
  const conv = newConv('سامي');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  await http(app.base, `/api/call/${s.token}/transcript`, { method: 'POST', json: { lines: [
    { id: 'a1', role: 'assistant', text: 'أهلاً سامي، شو نوع شغلك؟' },
    { id: 'c1', role: 'customer', text: 'عندي عيادة أسنان بعمّان، فريقنا 6 أشخاص وبتجينا حوالي 400 رسالة بالشهر على واتساب وإنستغرام.', speech_review: { speech_duration_ms: 6000, asr_confidence: 0.99, confidence_samples: 1 } },
    { id: 'c1', role: 'customer', text: 'duplicate is ignored' }
  ] } });
  const free = await http(app.base, `/api/call/${s.token}/tool`, { method: 'POST', json: { name: 'get_free_times', args: {} } });
  const start = free.body.result.slots[0].start;
  callService.addTranscript(s.token, [
    { role: 'assistant', text: humanSlot(start) },
    { role: 'customer', text: `بدي أحجز موعد مع المهندس، ${humanSlot(start)} مناسبة` }
  ]);
  await http(app.base, `/api/call/${s.token}/tool`, { method: 'POST', json: { name: 'book_engineer_meeting', args: { start } } });
  answers = [{
    company_name: 'عيادة الابتسامة', location: 'عمّان', business_type: 'عيادة أسنان', team_size: '6', monthly_volume: '400 رسالة',
    channels_used: 'واتساب، إنستغرام', current_tools: 'رد يدوي', identified_problem: 'رسائل كثيرة بدون رد', goals: 'رد فوري وحجز مواعيد',
    budget: 'جاهز يستثمر', timeline: 'هذا الشهر', decision_maker: 'نعم، هو المالك', customer_email: 'sami@clinic.jo',
    buying_probability: 85, classification: 'Hot', qualified: true, summary: 'عيادة أسنان جاهزة للبدء.', next_step: 'اجتماع المهندس'
  }];
  await http(app.base, `/api/call/${s.token}/end`, { method: 'POST', json: { reason: 'customer' } });
  for (let i = 0; i < 40 && callService.get(s.token).status !== 'completed'; i++) await new Promise(r => setTimeout(r, 25));

  const done = callService.get(s.token);
  assert.equal(done.status, 'completed');
  assert.equal(done.transcript.length, 4, 'duplicate transcript IDs were dropped; explicit slot selection is retained');
  assert.equal(done.speech_review.measured_utterances, 1);
  assert.ok(done.speech_review.estimated_wpm > 0, 'pace is computed from the measured customer speech duration');
  assert.equal(done.speech_review.transcription_confidence_percent, null, 'Realtime does not provide browser ASR confidence');
  assert.equal(done.speech_review.pronunciation_assessment_available, false);
  const c = storage.getConversationById(conv.id);
  assert.equal(c.ai_call_status, 'completed');
  assert.equal(c.ai_call_qualified, true);
  assert.equal(c.team_size, '6');
  assert.equal(c.budget, 'جاهز يستثمر');
  assert.equal(c.customer_email, 'sami@clinic.jo');
  assert.equal(c.ai_call_token, s.token);
  assert.deepEqual(c.ai_call_speech_review, done.speech_review, 'speech review is linked to the customer record');
  assert.equal(c.classification, 'Hot');
  assert.ok(c.handoff_at, 'qualified + meeting booked → handed to the sales team');
  // Google Sheets row carries every detail and the transcript.
  const lead = storage.getLeads().find(l => l.conversation_id === conv.id);
  const row = sheets.leadToRow(lead);
  for (const v of ['عيادة الابتسامة', '400 رسالة', 'هذا الشهر', 'نعم، هو المالك', 'نعم', 'https://meet.google.com/eng-meet']) assert.ok(row.includes(v), `sheet has ${v}`);
  assert.ok(row.some(v => /العميل: عندي عيادة أسنان/.test(v)), 'transcript in the sheet');
  // The customer gets the outcome in writing.
  assert.match(c.messages[c.messages.length - 1].content, /موعدك مع المهندس/);
  // Ending twice changes nothing.
  await callService.finish(s.token);
  assert.equal(storage.getConversationById(conv.id).messages.length, c.messages.length);
});

test('browser speech review measures customer speech only and labels ASR confidence separately from pronunciation', () => {
  const s = callService.createSession(newConv('ليلى'));
  s.mode = 'browser'; s.status = 'in_progress'; callService.save(s);
  callService.addTranscript(s.token, [
    { id: 'spoken', role: 'customer', text: 'مرحبا كيف حالك', speech_review: { speech_duration_ms: 3000, asr_confidence: 0.81, confidence_samples: 2 } },
    { id: 'typed', role: 'customer', text: 'هذا رد كتبته دون صوت' },
    { id: 'assistant', role: 'assistant', text: 'أهلاً وسهلاً', speech_review: { speech_duration_ms: 1000, asr_confidence: 1 } }
  ]);
  const saved = callService.get(s.token);
  const review = callService.buildSpeechReview(saved);
  assert.equal(saved.transcript[0].speech_review.estimated_wpm, 60);
  assert.equal(review.estimated_wpm, 60);
  assert.equal(review.measured_utterances, 1, 'typed turns and assistant turns are excluded');
  assert.equal(review.transcription_confidence_percent, 81);
  assert.equal(review.confidence_samples, 2);
  assert.equal(review.pronunciation_assessment_available, false);
  assert.doesNotMatch(JSON.stringify(saved), /audio\/|base64|audio_blob/i, 'no raw audio is persisted');
});

test('speech pace and confidence are unavailable rather than inferred when measurements are absent or unsupported', () => {
  const realtime = callService.createSession(newConv('عمر'));
  realtime.mode = 'realtime'; realtime.status = 'in_progress'; callService.save(realtime);
  callService.addTranscript(realtime.token, [{ id: 'vad', role: 'customer', text: 'we help teams grow', speech_review: { speech_duration_ms: 2000, asr_confidence: 0.99, confidence_samples: 1 } }]);
  const measured = callService.get(realtime.token).transcript[0].speech_review;
  assert.equal(measured.estimated_wpm, 120);
  assert.equal(measured.asr_confidence, null, 'unavailable realtime confidence is ignored');
  const unavailable = callService.buildSpeechReview({ mode: 'realtime', transcript: [{ role: 'customer', text: 'typed or unmeasured answer' }] });
  assert.equal(unavailable.estimated_wpm, null);
  assert.equal(unavailable.transcription_confidence_percent, null);
  callService.addTranscript(realtime.token, [{ id: 'invalid', role: 'customer', text: 'short', speech_review: { speech_duration_ms: 100, asr_confidence: 0.99 } }]);
  assert.equal(callService.get(realtime.token).transcript.find(line => line.id === 'invalid').speech_review, undefined, 'implausible durations are rejected');
  const browser = callService.createSession(newConv('ريم'));
  browser.mode = 'browser'; browser.status = 'in_progress'; callService.save(browser);
  callService.addTranscript(browser.token, [{ id: 'no-confidence', role: 'customer', text: 'hello there', speech_review: { speech_duration_ms: 2000, asr_confidence: null, confidence_samples: 0 } }]);
  assert.equal(callService.get(browser.token).transcript[0].speech_review.asr_confidence, null, 'unsupported browser confidence remains unavailable, not zero');
});

test('public call turn rejects oversized JSON before conversation processing', async () => {
  const s = callService.createSession(newConv('ريم'));
  await callService.startBrowser(s, storage.getConversationById(s.conversation_id), 'ar');
  const r = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'x'.repeat(20000) } });
  assert.equal(r.status, 413);
  assert.equal(r.body.error, 'payload_too_large');
});

test('speech review round-trips with the existing Supabase conversation metadata', async () => {
  const conv = newConv('نورا');
  conv.ai_call_status = 'completed';
  conv.ai_call_token = 'call-review-token-1234567890';
  conv.ai_call_speech_review = { version: 1, mode: 'browser', estimated_wpm: 135, measured_utterances: 2, customer_utterances: 3, transcription_confidence_percent: 84, confidence_samples: 4, pronunciation_assessment_available: false };
  const originalGetClient = supabase.getClient;
  const originalUpsert = supabase._upsert;
  let savedRow;
  try {
    supabase.getClient = () => ({});
    supabase._upsert = async (_table, record) => { savedRow = { ...record, id: 'db-conversation-1' }; return { id: 'db-conversation-1' }; };
    await supabase.saveConversation(conv);
    assert.deepEqual(savedRow.metadata.ai_call.speech_review, conv.ai_call_speech_review);
    supabase.getClient = () => ({ from: () => {
      const query = { select: () => query, eq: () => query, order: () => query, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: savedRow }) };
      return query;
    } });
    const restored = await supabase.fetchConversationWithHistory(conv.channel, conv.external_user_id);
    assert.deepEqual(restored.ai_call_speech_review, conv.ai_call_speech_review);
    assert.equal(restored.ai_call_token, conv.ai_call_token);
  } finally {
    supabase.getClient = originalGetClient;
    supabase._upsert = originalUpsert;
    supabase._lastHash?.conversation?.delete(conv.id);
    supabase._convUuidCache?.delete(conv.id);
  }
});

test('expired or finished links cannot start a call', async () => {
  const s = callService.createSession(newConv());
  s.expires_at = new Date(Date.now() - 1000).toISOString();
  callService.save(s);
  const r = await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  assert.equal(r.body.error, 'expired');
  storage.updateSettings({ ai_call: { enabled: false } }, { skipDbSync: true });
  const s2 = callService.createSession(newConv());
  assert.equal((await http(app.base, `/api/call/${s2.token}`)).body.error, 'disabled');
});

test('the AI can never book a time it did not read from the calendar first', async () => {
  const s = callService.createSession(newConv());
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  const r = await http(app.base, `/api/call/${s.token}/tool`, { method: 'POST', json: { name: 'book_engineer_meeting', args: { start: `${tomorrow} 12:00` } } });
  assert.equal(r.body.result.booked, false);
  assert.match(r.body.result.note, /get_free_times/);
  assert.ok(!calls.some(c => /calendar\/v3\/calendars\/.+\/events/.test(c.url)), 'nothing written to the calendar');
});

test('an unqualified caller never receives Calendar times during the call', async () => {
  callService.checkBookingQualification = realCheckBookingQualification;
  const conv = newConv('ليث');
  const s = callService.createSession(conv);
  callService.addTranscript(s.token, [{ role: 'customer', text: 'أنا طالب وبسأل بدافع الفضول، ما عندي شركة ولا ناوي أشتري.' }]);
  answers = [{ business_type: '', identified_problem: '', decision_maker: '', buying_probability: 10, classification: 'Cold', qualified: false }];
  const result = await callService.tool(s.token, 'get_free_times');
  assert.equal(result.available, false);
  assert.equal(result.qualification_required, true);
  assert.ok(!calls.some(c => /calendar\/v3\/(freeBusy|calendars)/.test(c.url)), 'Calendar is not read for an unqualified caller');
});

test('call booking requires an exact slot offered by the assistant and selected by the customer', async () => {
  const conv = newConv();
  const s = callService.createSession(conv);
  const free = await callService.tool(s.token, 'get_free_times');
  const start = free.slots[0].start;
  const premature = await callService.tool(s.token, 'book_engineer_meeting', { start });
  assert.equal(premature.booked, false);
  assert.match(premature.note, /not clearly selected/);
  assert.equal(calls.filter(c => /calendar\/v3\/calendars\/.+\/events/.test(c.url)).length, 0);
});

test('qualification instructions reuse saved profile and form facts and follow the configured calendar timezone', () => {
  let conv = newConv('هبة');
  storage.addMessage(conv.id, { sender: 'customer', content: 'عندي 6 أشخاص بالفريق وحوالي 400 رسالة شهرياً.' });
  conv = storage.saveConversation({
    id: conv.id,
    team_size: '6 أشخاص',
    monthly_volume: '400 رسالة شهرياً',
    channels_used: 'واتساب وإنستغرام',
    current_tools: 'رد يدوي',
    goals: 'الرد بسرعة وحجز المواعيد',
    decision_maker: 'المالكة',
    form_answers: { monthly_inquiries: '400 رسالة شهرياً' },
    form_answer_labels: { monthly_inquiries: 'عدد الاستفسارات الشهرية' }
  });
  storage.updateSettings({ calendar: { timezone: 'America/New_York' } }, { skipDbSync: true });
  const session = callService.createSession(conv);
  const prompt = callService.instructions(session, conv, 'ar');
  assert.match(prompt, /حجم الفريق: 6 أشخاص/);
  assert.match(prompt, /حجم الاستفسارات أو الرسائل: 400 رسالة شهرياً/);
  assert.match(prompt, /عدد الاستفسارات الشهرية: 400 رسالة شهرياً/);
  assert.match(prompt, /آخر ما ذكره العميل في الدردشة/);
  assert.match(prompt, /حوالي 400 رسالة شهرياً/);
  assert.match(prompt, /لا تعد السؤال/);
  assert.match(prompt, /America\/New_York/);
  assert.match(callService.tools()[0].description, /America\/New_York/);
  assert.match(callService.tools()[1].parameters.properties.start.description, /America\/New_York/);
});

test('a rehearsal uses only simulated times and cannot create a Google Calendar event', async () => {
  const conv = newConv('محاكاة');
  const s = callService.createSession(conv);
  s.mock_calendar = true;
  callService.save(s);
  const free = await callService.tool(s.token, 'get_free_times');
  assert.equal(free.available, true);
  assert.equal(free.slots[0].start.slice(11), '10:00');
  const start = free.slots[0].start;
  callService.addTranscript(s.token, [
    { role: 'assistant', text: `بكرا الساعة ${start.slice(11)}` },
    { role: 'customer', text: `بكرا الساعة ${start.slice(11)} بناسبني` }
  ]);
  const booked = await callService.tool(s.token, 'book_engineer_meeting', { start });
  assert.equal(booked.booked, true);
  assert.equal(storage.getConversationById(conv.id).appointment_event_id, 'rehearsal');
  assert.equal(calls.filter(c => /calendar\/v3\/(freeBusy|calendars)/.test(c.url)).length, 0, 'simulated rehearsal never reads or writes Google Calendar');
});

test('a not-interested caller is never marked ready to buy, even if the model says so', async () => {
  const conv = newConv('ليث');
  const s = callService.createSession(conv);
  callService.addTranscript(s.token, [{ id: 'x', role: 'customer', text: 'أنا طالب، بس بسأل لمشروع تخرج.' }]);
  answers = [{ business_type: '', buying_probability: 0, classification: 'Cold', qualified: true, summary: 'طالب يسأل بدافع الفضول.' }];
  await callService.finish(s.token);
  const c = storage.getConversationById(conv.id);
  assert.equal(c.ai_call_qualified, false);
  assert.ok(!c.handoff_at, 'not handed to sales');
  assert.match(c.messages[c.messages.length - 1].content, /إذا عندك أي سؤال/);
});

test('with only an OpenRouter key the call runs in browser voice: greeting, free times, booking, end', async () => {
  storage.updateSettings({ ai: { openai_api_key: 'sk-or-v1-abc' } }, { skipDbSync: true });
  assert.equal(callService.voiceMode(), 'browser');
  assert.equal(callService.isActive(), true, 'call links still offered');
  const r = await callService.checkKey();
  assert.match(r.message, /OpenRouter/);
  assert.match(r.message, /وضع المتصفح/);
  const saveRes = await http(app.base, '/api/settings', { method: 'POST', json: { ai: { openai_api_key: 'sk-or-v1-xyz' } } });
  assert.equal(saveRes.status, 200, 'an OpenRouter key is accepted and routed to openrouter_api_key');
  assert.equal(storage.getSettings().ai?.openrouter_api_key, 'sk-or-v1-xyz');

  const conv = newConv('سلمى');
  const s = callService.createSession(conv);
  const info = await http(app.base, `/api/call/${s.token}`);
  assert.equal(info.body.ok, true);
  assert.equal(info.body.mode, 'browser');
  const start = await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  assert.equal(start.body.mode, 'browser');
  assert.equal(start.body.speech_lang, 'ar-JO');
  assert.ok(!calls.some(c => /api\.openai\.com/.test(c.url)), 'OpenAI not used');
  const offered = callService.localKey((await cal.suggestions(6))[0], cal);

  answers = [{ say: 'أهلاً سلمى، معك مساعد atlead. بسمحلي بكم سؤال سريع؟ https://x.com', tool: null }];
  const hello = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: '' } });
  assert.equal(hello.body.ok, true);
  assert.match(hello.body.say, /^أهلاً سلمى/);
  assert.doesNotMatch(hello.body.say, /http/, 'nothing unspeakable');

  answers = [{ say: '', tool: 'get_free_times' }, { say: `عندي ${humanSlot(offered)}، شو بناسبك؟`, tool: null }];
  const times = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'آه أكيد، بدي أحجز مع المهندس', speech_review: { speech_duration_ms: 4000, asr_confidence: 0.87, confidence_samples: 1 } } });
  assert.match(times.body.say, /\d{1,2}\/\d{1,2}/);
  const prompt = calls.filter(c => /openrouter/.test(c.url)).pop().body.messages.slice(-1)[0].content;
  assert.match(prompt, /نتيجة get_free_times/, 'the free times reached the model');

  answers = [{ say: '', tool: 'book_engineer_meeting', start: offered }, { say: `تم، حجزتلك ${humanSlot(offered)}.`, tool: null }];
  await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: `${humanSlot(offered)} تمام` } });
  assert.equal(storage.getConversationById(conv.id).appointment_link, 'https://meet.google.com/eng-meet', 'booked in the calendar');

  answers = [{ say: 'شكراً إلك، مع السلامة.', tool: 'end_call' }];
  const bye = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'شكراً' } });
  assert.equal(bye.body.end, true);
  const saved = callService.get(s.token);
  assert.equal(saved.mode, 'browser');
  assert.ok(saved.transcript.some(line => line.role === 'customer' && line.speech_review?.estimated_wpm), 'browser turn metrics pass through the public call API');
  assert.deepEqual(saved.transcript.map(l => l.role), ['assistant', 'customer', 'assistant', 'customer', 'assistant', 'customer', 'assistant']);
  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('a broken OpenAI key falls back to browser voice instead of a dead link', async () => {
  reset();
  fake('post', /api\.openai\.com\/v1\/realtime\/client_secrets/, () => ({ __status: 401, data: { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } } }));
  const conv = newConv();
  const s = callService.createSession(conv);
  const start = await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  assert.equal(start.body.ok, true);
  assert.equal(start.body.mode, 'browser');
});

test('browser voice never leaves the customer in silence when the model only calls tools', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('رنا');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  answers = [{ tool: 'get_free_times' }, { tool: 'get_free_times' }, { tool: 'get_free_times' }, { say: 'عندي بكرا الساعة 10 أو 11، شو بناسبك؟', tool: 'get_free_times' }];
  const r = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'بدي موعد' } });
  assert.equal(r.body.ok, true);
  assert.match(r.body.say, /بكرا/, 'forced to speak after three tool calls');
  assert.equal(r.body.tools, undefined, 'tool details are not sent to the browser');
  answers = [{ say: '', tool: null }];
  const r2 = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'آه' } });
  assert.match(r2.body.say, /ممكن تعيد/, 'an empty answer becomes a polite "say again"');
  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('booking works when the model writes a wrong date for an offered time (seen live: 2023-10-09 10:00)', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('سامي');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });
  const offered = callService.localKey((await cal.suggestions(6))[0], cal);
  answers = [{ tool: 'get_free_times' }, { say: `عندي ${humanSlot(offered)}، شو بناسبك؟` }];
  await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'بدي أحجز' } });
  const slots = callService.get(s.token).free_slots;
  assert.ok(slots?.length, 'offered times are remembered for the next turns');
  const pick = offered; // "YYYY-MM-DD HH:MM"
  const wrongYear = `2023-10-09 ${pick.slice(11)}`;
  answers = [{ tool: 'book_engineer_meeting', start: wrongYear }, { say: 'تم، حجزتلك.' }];
  await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: `${humanSlot(pick)} مناسبة` } });
  const sysPrompt = calls.filter(c => /openrouter/.test(c.url)).pop().body.messages[0].content;
  assert.match(sysPrompt, /تاريخ اليوم/, 'the model knows today');
  assert.match(sysPrompt, new RegExp(pick), 'and the offered times');
  assert.equal(storage.getConversationById(conv.id).appointment_link, 'https://meet.google.com/eng-meet', 'booked the offered slot');
  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('the analysis never says "meeting booked" when nothing was booked', async () => {
  const conv = newConv('سامي');
  const s = callService.createSession(conv);
  callService.addTranscript(s.token, [{ role: 'assistant', text: 'بتحب نحجز اجتماع؟' }, { role: 'customer', text: 'آه أكيد، الساعة 10' }]);
  answers = [{ business_type: 'عيادة', buying_probability: 85, classification: 'Hot', qualified: true, summary: 'صاحب عيادة جاد. تم الاتفاق على حجز اجتماع لمناقشة التفاصيل.', next_step: 'اجتماع محجوز' }];
  const a = await callService.analyze(callService.get(s.token), storage.getConversationById(conv.id));
  assert.doesNotMatch(a.next_step, /^اجتماع محجوز$/);
  assert.match(a.next_step, /لم يُحجز|لا يوجد موعد محجوز/);
  assert.doesNotMatch(a.summary, /حجز اجتماع/);
  const prompt = calls.filter(c => /openrouter/.test(c.url)).pop().body.messages.map(m => m.content).join('\n');
  assert.match(prompt, /لم يُحجز أي اجتماع في التقويم/, 'the analyst is told the real booking state');
});

test('POST /api/call/:token/voice validates audio, falls back across audio models, and drives two-way browser turns', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('ندى');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });

  const emptyRes = await http(app.base, `/api/call/${s.token}/voice`, { method: 'POST', json: { audio_base64: '' } });
  assert.equal(emptyRes.status, 400);
  assert.equal(emptyRes.body.error, 'empty_audio');

  fake('post', /openrouter\.ai/, (req) => {
    const body = req.body;
    const isAudio = Array.isArray(body?.messages?.[0]?.content) && body.messages[0].content.some(p => p.type === 'input_audio');
    if (isAudio) {
      if (body.model === 'google/gemini-3.5-flash') {
        return { __status: 404, data: { error: { message: 'Model is no longer available' } } };
      }
      const nextTranscript = answers.shift();
      return { choices: [{ message: { content: nextTranscript } }] };
    }
    const next = answers.shift();
    return { choices: [{ message: { content: typeof next === 'string' ? next : JSON.stringify(next) } }] };
  });

  const wavBase64 = 'data:audio/wav;base64,' + Buffer.from('RIFFtest-wav-audio').toString('base64');
  answers = ['مرحبا، عندي شركة عقارات وبدي نظام متابعة', { say: 'أهلاً ندى! كم استفسار تقريباً بيوصلكم باليوم؟', tool: null }];
  const okRes = await http(app.base, `/api/call/${s.token}/voice`, { method: 'POST', json: { audio_base64: wavBase64, mime_type: 'audio/wav' } });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.equal(okRes.body.empty, false);
  assert.equal(okRes.body.transcript, 'مرحبا، عندي شركة عقارات وبدي نظام متابعة');
  assert.match(okRes.body.say, /أهلاً ندى/);

  const audioModelsTried = calls.filter(c => /openrouter/.test(c.url) && Array.isArray(c.body?.messages?.[0]?.content)).map(c => c.body.model);
  assert.deepEqual(audioModelsTried, ['google/gemini-3.5-flash', 'google/gemini-3.8-flash']);

  answers = ['   '];
  const silentRes = await http(app.base, `/api/call/${s.token}/voice`, { method: 'POST', json: { audio_base64: wavBase64, mime_type: 'audio/wav' } });
  assert.equal(silentRes.status, 200);
  assert.equal(silentRes.body.empty, true);
  assert.match(silentRes.body.say, /ما سمعتك بوضوح/);
  assert.deepEqual(callService.get(s.token).transcript.map(l => l.role), ['customer', 'assistant']);

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('browser turn recovers cleanly from fenced markdown JSON or truncated JSON without speaking braces', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('ليث');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });

  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: answers.shift() } }] }));

  answers = ['```json\n{"say": "أهلاً ليث، شو نوع شغلك؟", "tool": null}\n```'];
  const fenced = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'مرحبا' } });
  assert.equal(fenced.status, 200);
  assert.equal(fenced.body.say, 'أهلاً ليث، شو نوع شغلك؟');

  answers = ['{"say": "ممتاز، كم عميل بتتواصلوا معه شهرياً؟", "to'];
  const truncated = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'متجر إلكتروني' } });
  assert.equal(truncated.status, 200);
  assert.equal(truncated.body.say, 'ممتاز، كم عميل بتتواصلوا معه شهرياً؟');
  assert.doesNotMatch(truncated.body.say, /[{}]/);

  answers = ['Here is the JSON requested:\n```json\n{"say": "أهلاً! شو أكثر شي بيتعبكم بالمبيعات؟", "tool": null}\n```'];
  const withPreamble = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: 'عندي مطعم' } });
  assert.equal(withPreamble.status, 200);
  assert.equal(withPreamble.body.say, 'أهلاً! شو أكثر شي بيتعبكم بالمبيعات؟');

  answers = ['Here is the JSON requested:\n```json'];
  const brokenPreamble = await http(app.base, `/api/call/${s.token}/turn`, { method: 'POST', json: { text: '600' } });
  assert.equal(brokenPreamble.status, 200);
  assert.doesNotMatch(brokenPreamble.body.say, /Here is the JSON|json/i);
  assert.match(brokenPreamble.body.say, /ممكن تعيد/);

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('POST /api/call/:token/tts synthesizes natural Arabic audio via OpenRouter when no OpenAI key is configured', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('زيد');
  const s = callService.createSession(conv);

  const ttsModelsTried = [];
  fake('post', /openrouter\.ai\/api\/v1\/audio\/speech/, (req) => {
    ttsModelsTried.push(req.body?.model);
    if (req.body?.model === 'google/gemini-3.8-flash-lite-tts') {
      return { __status: 404, data: { error: { message: 'Model not available' } } };
    }
    return Buffer.alloc(240, 2); // raw headerless PCM16 sample chunk -> server adds WAV header
  });

  const res = await fetch(`${app.base}/api/call/${s.token}/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'أهلاً زيد، عندك 600 استفسار بالشهر؟' })
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/wav');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(bytes.length, 44 + 240);
  assert.deepEqual(ttsModelsTried, ['google/gemini-3.8-flash-lite-tts', 'google/gemini-2.5-flash-tts']);

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('qualified caller with Arabic decision phrasing is not blocked, premature end_call triggers get_free_times, and spoken Arabic clock times book cleanly', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  callService.checkBookingQualification = realCheckBookingQualification;

  const conv = newConv('فادي');
  const s = callService.createSession(conv);
  callService.addTranscript(s.token, [
    { role: 'assistant', text: 'تحب نحجز استشارة مع المهندس؟' },
    { role: 'customer', text: 'نعم، أنا متجر ملابس وبوصلني ستمية رسالة باليوم، المتجر لي وحدي وبدي نبلش ونحكي مع المهندس.' }
  ]);

  assert.equal(callService.isQualifiedForEngineer({
    qualified: true,
    classification: 'Hot',
    buying_probability: 85,
    business_type: 'متجر ملابس',
    identified_problem: 'كثرة الرسائل اليومية',
    decision_maker: 'المتجر له وحده ولديه صلاحية كاملة'
  }, callService.get(s.token), conv), true);

  const slots = await cal.suggestions(3);
  const slot1 = callService.localKey(slots[0], cal); // e.g. YYYY-MM-DD HH:MM
  const hour1 = Number(slot1.slice(11, 13));
  const arHourMap = { 9: 'تسعة الصبح', 10: 'عشرة الصبح', 11: 'احدعش الصبح', 12: 'ثنعش الظهر', 13: 'واحدة الظهر', 14: 'ثنتين العصر', 15: 'ثلاثة العصر', 16: 'أربعة العصر', 17: 'خمسة المسا' };
  const spokenHour = arHourMap[hour1] || `الساعة ${hour1}`;

  const analystPayload = {
    business_type: 'متجر ملابس',
    identified_problem: 'كثرة الرسائل اليومية',
    decision_maker: 'المتجر له وحده ولديه صلاحية كاملة',
    buying_probability: 88,
    classification: 'Hot',
    qualified: true,
    summary: 'صاحب متجر ملابس جاد ويرغب بالحجز.',
    next_step: 'حجز مع المهندس'
  };

  fake('post', /openrouter\.ai/, (req) => {
    const sys = req.body?.messages?.[0]?.content || '';
    if (/محلل مبيعات/.test(sys)) {
      return { choices: [{ message: { content: JSON.stringify(analystPayload) } }] };
    }
    const next = answers.shift();
    return { choices: [{ message: { content: JSON.stringify(next) } }] };
  });

  // Model wrongly tries to end_call right when customer asks to book -> server must fetch get_free_times instead of hanging up
  answers = [
    { say: 'شكراً لتواصلك.', tool: 'end_call' },
    { say: `عندي ${humanSlot(slot1)}، بناسبك؟`, tool: null }
  ];
  const offerRes = await http(app.base, `/api/call/${s.token}/turn`, {
    method: 'POST',
    json: { text: 'اتفقنا بدي أحجز موعد مع المهندس بكرا' }
  });
  assert.equal(offerRes.status, 200);
  assert.equal(offerRes.body.end, false);
  assert.match(offerRes.body.say, /\d{1,2}\/\d{1,2}/);

  // Customer replies in spoken Arabic words (no digits) -> choiceFrom & book_engineer_meeting still match exact slot
  answers = [
    { say: '', tool: 'book_engineer_meeting', start: slot1 },
    { say: `تم، حجزتلك ${humanSlot(slot1)}.`, tool: null }
  ];
  const bookRes = await http(app.base, `/api/call/${s.token}/turn`, {
    method: 'POST',
    json: { text: `تمام ${spokenHour} بناسبني` }
  });
  assert.equal(bookRes.status, 200);
  assert.equal(storage.getConversationById(conv.id).appointment_link, 'https://meet.google.com/eng-meet');

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('fastVoice routes to instant non-reasoning model, handles reply_text alias, and bundles cached TTS audio when with_audio is requested', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  callService._ttsCache?.clear();
  const conv = newConv('عمر');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });

  let ttsCalls = 0;
  fake('post', /openrouter\.ai\/api\/v1\/audio\/speech/, () => {
    ttsCalls++;
    return Buffer.alloc(240, 3);
  });

  fake('post', /openrouter\.ai\/api\/v1\/chat\/completions/, (req) => {
    assert.equal(req.body.model, 'openai/gpt-4.1-mini');
    assert.equal(req.body.max_tokens, 650);
    return { choices: [{ message: { content: JSON.stringify(answers.shift()) } }] };
  });

  // Model uses reply_text (from main chat schema) instead of say -> must NOT return "ممكن تعيد آخر جملة"
  answers = [{ reply_text: 'أهلاً عمر! شو نوع نشاطك التجاري؟', tool: null }];
  const r1 = await http(app.base, `/api/call/${s.token}/turn`, {
    method: 'POST',
    json: { text: 'مرحبا', with_audio: true }
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.say, 'أهلاً عمر! شو نوع نشاطك التجاري؟');
  assert.ok(r1.body.audio_base64, 'bundles audio inline in single HTTP response');
  assert.equal(r1.body.audio_mime, 'audio/wav');
  assert.equal(ttsCalls, 1);

  // Same phrase again uses cached TTS buffer -> 0 extra audio API calls
  answers = [{ reply: 'أهلاً عمر! شو نوع نشاطك التجاري؟', tool: null }];
  const r2 = await http(app.base, `/api/call/${s.token}/turn`, {
    method: 'POST',
    json: { text: 'ألو', with_audio: true }
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.say, 'أهلاً عمر! شو نوع نشاطك التجاري؟');
  assert.equal(ttsCalls, 1);

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});

test('selecting an offered appointment by weekday/date only books uniquely without looping, while negated days are ignored', async () => {
  storage.updateSettings({ ai: { openai_api_key: '' } }, { skipDbSync: true });
  const conv = newConv('رامي');
  const s = callService.createSession(conv);
  await http(app.base, `/api/call/${s.token}/start`, { method: 'POST' });

  const slots = await cal.suggestions(6);
  // Pick 3 slots on 3 distinct calendar dates
  const byDay = [];
  for (const d of slots) {
    const k = callService.localKey(d, cal);
    if (!byDay.some(x => x.slice(0, 10) === k.slice(0, 10))) byDay.push(k);
    if (byDay.length === 3) break;
  }
  assert.equal(byDay.length, 3);
  const arWeekdays = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const dayLabel = (k) => {
    const dt = cal.parseLocal(k);
    const wd = new Date(dt).toLocaleString('en-US', { timeZone: cal.getConfig().timezone, weekday: 'short' });
    const wdIdx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd);
    return `${arWeekdays[wdIdx]} ${Number(k.slice(8, 10))}/${Number(k.slice(5, 7))} الساعة ${k.slice(11)}`;
  };
  const wdWord = (k) => dayLabel(k).split(' ')[0];
  const offerPrompt = `${dayLabel(byDay[0])}، ${dayLabel(byDay[1])}، أو ${dayLabel(byDay[2])}، أي وقت يناسبك بالضبط؟`;

  // phoneticArabic should not duplicate "الساعة الساعة"
  assert.doesNotMatch(callService.speakable(offerPrompt), /الساعة\s+الساعة/);

  // Negated weekday selection must NOT pick the rejected day
  assert.equal(cal.choiceFrom(`${wdWord(byDay[0])} ما بناسبني`, offerPrompt), null);
  assert.equal(cal.choiceFrom(`${wdWord(byDay[0])} ما بناسبني، بدي ${wdWord(byDay[1])}`, offerPrompt), byDay[1]);

  // Seed offered slots in session and test voice turn where AI forgets to call book_engineer_meeting and loops
  const cur = callService.get(s.token);
  cur.free_times_checked_at = new Date().toISOString();
  cur.free_slots = byDay.map(start => ({ start, label_ar: dayLabel(start), label_en: start }));
  callService.save(cur);
  callService.addTranscript(s.token, [{
    role: 'assistant',
    text: callService.speakable(offerPrompt),
    offered_slots: byDay,
    offered_slot_text: offerPrompt
  }]);

  // Even if LLM repeats the same question (tool: null) when caller says "يوم <weekday> بدي إياه، ثبت لي إياه", server books automatically
  answers = [{ say: offerPrompt, tool: null }];
  const res = await http(app.base, `/api/call/${s.token}/turn`, {
    method: 'POST',
    json: { text: `يوم ${wdWord(byDay[0])} بدي إياه، ثبت لي إياه` }
  });
  assert.equal(res.status, 200);
  assert.match(res.body.say, /تم تأكيد موعد/);
  assert.doesNotMatch(res.body.say, /http|رابط الاجتماع:/);
  assert.equal(storage.getConversationById(conv.id).appointment_link, 'https://meet.google.com/eng-meet');

  storage.updateSettings({ ai: { openai_api_key: 'sk-openai-secret' } }, { skipDbSync: true });
});





