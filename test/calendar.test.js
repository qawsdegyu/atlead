// Google Calendar booking: the bot only offers free times, books what the customer confirms, and never double-books.
const { fake, reset, calls } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const cal = require('../src/services/calendarService');
const crm = require('../src/services/crmService');
const callService = require('../src/services/callService');

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };

// Tomorrow's date in Amman, and a real instant for a wall-clock time on it.
const amman = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const tomorrow = amman(new Date(Date.now() + 86400000));
const at = (hhmm) => cal._zoned(tomorrow, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), 'Asia/Amman');

let answers; let busy; let inserted;
test.beforeEach(() => {
  reset();
  cal._busy = null; cal._token = null; cal._bookingLocks = new Map();
  storage.updateSettings({
    ai: { openrouter_api_key: 'sk-or-x', provider: 'openrouter' },
    google_sheets: { service_account_json: JSON.stringify(sa) },
    calendar: { enabled: true, calendar_id: 'eng@gmail.com', days: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '21:00', all_day: false, duration_minutes: 30, min_notice_hours: 0, days_ahead: 3 }
  }, { skipDbSync: true });
  busy = [{ start: at('10:00').toISOString(), end: at('12:00').toISOString() }];
  inserted = [];
  fake('post', /oauth2\.googleapis\.com\/token/, () => ({ access_token: 'tok', expires_in: 3600 }));
  fake('post', /calendar\/v3\/freeBusy/, () => ({ calendars: { 'eng@gmail.com': { busy } } }));
  fake('post', /calendar\/v3\/calendars\/.+\/events/, (req) => {
    inserted.push(req.body);
    return { id: 'ev1', htmlLink: 'https://calendar.google.com/ev1', hangoutLink: 'https://meet.google.com/abc-defg-hij' };
  });
  fake('post', /openrouter\.ai/, () => ({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }));
});

const conv = () => ({ id: 'c1', channel: 'whatsapp', messages: [], customer_name: 'سامي', customer_phone: '0790000000', ai_call_status: 'completed', ai_call_qualified: true });

test('a rehearsal uses an isolated mock even when Google Calendar is active', async () => {
  const block = await cal.promptBlock({ id: 'rehearsal-c1', rehearsal_calendar: true });
  assert.match(block, /مواعيد الاستشارة المجانية/);
  assert.equal(cal.mockFor({ id: 'rehearsal-c1', rehearsal_calendar: true }), 'rehearsal-c1');
  assert.equal(calls.filter(c => /googleapis\.com\/calendar/.test(c.url)).length, 0, 'rehearsal never reads Google Calendar');
});

test('the AI is only shown the real free times (busy blocks removed, inside the booking hours)', async () => {
  const block = await cal.promptBlock(conv());
  const [, m, d] = tomorrow.split('-').map(Number);
  const line = block.split('\n').find(l => l.includes(`${d}/${m}`));
  assert.ok(line, 'tomorrow is listed');
  assert.match(line, /09:00، 12:00، 14:00/, 'specific free start times');
  assert.doesNotMatch(line, /1[01]:\d\d/, 'never a time inside the busy block');
  assert.ok(block.split('\n').filter(l => /\(\d{4}-\d{2}-\d{2}\):/.test(l)).every(l => !l.includes('–')), 'no from–to ranges for the AI to merge');
});

test('a confirmed free time is booked with a Meet link, and the customer gets the exact confirmation', async () => {
  answers = [{ reply_text: 'تمام، حجزتلك', book_start: `${tomorrow} 12:00`, buying_probability: 80 }];
  const r = await ai.generateReply(conv(), 'تمام بكرا الساعة 12 بناسبني');
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].start.dateTime, at('12:00').toISOString());
  assert.ok(inserted[0].conferenceData?.createRequest, 'asks Google to create a Meet link');
  assert.match(r.reply_text, /تم تأكيد موعد استشارتك/);
  assert.match(r.reply_text, /meet\.google\.com\/abc-defg-hij/);
  assert.equal(r.appointment.appointment_event_id, 'ev1');
  // The booking is the handoff, and the confirmation (not the generic handoff text) is what is sent.
  assert.equal(crm.shouldHandoff(r), true);
  assert.equal(crm.replyForTurn(null, r, true), r.reply_text);
});

test('chat cannot show times or book when the qualification call is required and has not passed', async () => {
  storage.updateSettings({ ai_call: { enabled: true } }, { skipDbSync: true });
  const unqualified = { ...conv(), ai_call_status: 'offered', ai_call_qualified: false };
  answers = [{ reply_text: 'تم تأكيد موعدك', book_start: `${tomorrow} 12:00`, buying_probability: 95 }];
  const r = await ai.generateReply(unqualified, 'بكرا الساعة 12 مناسب');
  assert.equal(inserted.length, 0, 'no event is created');
  assert.equal(r.appointment, null);
  assert.equal(r.book_start, null);
  assert.equal(calls.filter(c => /calendar\/v3/.test(c.url)).length, 0, 'no Calendar read or write is made');
  assert.match(r.reply_text, /مكالمة التأهيل/);
  answers = [{ reply_text: 'الأحد 30/11 الساعة 12:00 بناسبك؟', scheduling: true }];
  const indirect = await ai.generateReply(unqualified, 'بدي أحكي مع المهندس');
  assert.match(indirect.reply_text, /قبل ترتيب موعد المهندس، يرجى إكمال مكالمة صوتية/);
  assert.doesNotMatch(indirect.reply_text, /\d{1,2}:\d{2}|\d{1,2}\/\d{1,2}/, 'model-proposed dates are stripped before qualification');
  assert.equal(calls.filter(c => /calendar\/v3/.test(c.url)).length, 0, 'the indirect request still does not read Calendar');
});

test('with the qualification call switched off, a new customer sees real times and can book', async () => {
  storage.updateSettings({ ai_call: { enabled: false } }, { skipDbSync: true });
  const fresh = { ...conv(), ai_call_status: null, ai_call_qualified: null };
  answers = [{ reply_text: 'تمام', book_start: `${tomorrow} 12:00`, buying_probability: 80 }];
  const r = await ai.generateReply(fresh, 'بدي موعد مع المهندس بكرا الساعة 12');
  assert.equal(inserted.length, 1);
  assert.match(r.reply_text, /تم تأكيد موعد استشارتك/);
  assert.doesNotMatch(r.reply_text, /مكالمة التأهيل|رابط المكالمة/);
});

test('concurrent bookings of one slot serialize and only one event is created', async () => {
  const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  fake('post', /calendar\/v3\/freeBusy/, async () => {
    await pause(20);
    return { calendars: { 'eng@gmail.com': { busy } } };
  });
  fake('post', /calendar\/v3\/calendars\/.+\/events/, (req) => {
    inserted.push(req.body);
    busy.push({ start: req.body.start.dateTime, end: req.body.end.dateTime });
    return { id: `ev${inserted.length}`, hangoutLink: 'https://meet.google.com/concurrent-test' };
  });

  const start = `${tomorrow} 12:00`;
  const results = await Promise.all([
    cal.book({ start, conv: { ...conv(), id: 'c1' } }),
    cal.book({ start, conv: { ...conv(), id: 'c2', customer_name: 'عميل آخر' } })
  ]);

  assert.equal(inserted.length, 1);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.why === 'taken').length, 1);
});

test('a taken time is never booked — the customer gets the nearest free times instead', async () => {
  answers = [{ reply_text: 'تم', book_start: `${tomorrow} 10:30`, buying_probability: 80 }];
  const r = await ai.generateReply(conv(), 'بدي الساعة 10:30');
  assert.equal(inserted.length, 0);
  assert.match(r.reply_text, /غير متاح/);
  assert.match(r.reply_text, /أقرب الأوقات المتاحة/);
  assert.equal(r.scheduling, true);
  assert.equal(crm.shouldHandoff(r), false, 'still agreeing a time — the bot stays with the customer');
});

test('times outside the booking hours are refused', async () => {
  answers = [{ reply_text: 'تم', book_start: `${tomorrow} 22:00`, buying_probability: 80 }];
  const r = await ai.generateReply(conv(), 'الساعة 10 بالليل');
  assert.equal(inserted.length, 0);
  assert.match(r.reply_text, /خارج أوقات الحجز/);
});

test('calendar prompt never offers midnight or night slots (00:00 or 02:00) even when all_day is true', async () => {
  storage.updateSettings({
    calendar: { enabled: true, calendar_id: 'eng@gmail.com', days: [0, 1, 2, 3, 4, 5, 6], all_day: true, duration_minutes: 30, min_notice_hours: 0, days_ahead: 3 }
  }, { skipDbSync: true });
  const block = await cal.promptBlock(conv());
  assert.doesNotMatch(block, /00:00/, 'never offers midnight 00:00');
  assert.doesNotMatch(block, /02:00/, 'never offers 02:00 AM');
  assert.doesNotMatch(block, /04:00/, 'never offers 04:00 AM');
});

test('offering times is not cut off by the handoff, and times/dates are not treated as invented numbers', async () => {
  const [, m, d] = tomorrow.split('-').map(Number);
  answers = [{ reply_text: `عندنا ${d}/${m} الساعة 09:00 أو الساعة 12:30، أي واحد بناسبك؟`, scheduling: true, buying_probability: 90 }];
  const r = await ai.generateReply(conv(), 'بدي أحجز استشارة');
  assert.equal(r.grounding_fixed, undefined);
  assert.match(r.reply_text, /12:30/);
  assert.equal(crm.shouldHandoff(r), false);
});

test('when the calendar is off, nothing is read and no booking happens', async () => {
  storage.updateSettings({ calendar: { enabled: false } }, { skipDbSync: true });
  answers = [{ reply_text: 'تمام', book_start: `${tomorrow} 12:00`, buying_probability: 50 }];
  const r = await ai.generateReply(conv(), 'بكرا 12');
  assert.equal(calls.filter(c => /googleapis\.com\/calendar/.test(c.url)).length, 0);
  assert.equal(r.appointment, undefined);
});

test('if Google Meet cannot be created, the booking still happens with the fixed meeting link', async () => {
  storage.updateSettings({ calendar: { enabled: true, meeting_link: 'https://zoom.us/j/123' } }, { skipDbSync: true });
  const { status } = require('./helpers');
  fake('post', /calendar\/v3\/calendars\/.+\/events/, (req) => {
    if (req.body.conferenceData) return status(400, { error: { message: 'Invalid conference type value.' } });
    inserted.push(req.body);
    return { id: 'ev2' };
  });
  answers = [{ reply_text: 'تم', book_start: `${tomorrow} 15:00`, buying_probability: 80 }];
  const r = await ai.generateReply(conv(), 'الساعة 3');
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].location, 'https://zoom.us/j/123');
  assert.match(r.reply_text, /zoom\.us\/j\/123/);
  storage.updateSettings({ calendar: { meeting_link: '' } }, { skipDbSync: true });
});

// Bugs found by the live rehearsal: the model may forget to book, may claim a booking, or hand off mid-scheduling.
const convOffered = () => ({
  ...conv(),
  messages: [{ sender: 'bot', content: `عندي مواعيد متاحة بكرا ${+tomorrow.slice(8)}/${+tomorrow.slice(5, 7)} الساعة 12:00 أو الساعة 16:00. أي وقت يناسبك؟` }]
});

test('the customer picks an offered time and the model forgets to book → the server books it', async () => {
  answers = [{ reply_text: 'تمام، هل هذا الوقت مناسب لك؟', buying_probability: 70 }];
  const r = await ai.generateReply(convOffered(), 'تمام، الساعة 16:00 بناسبني');
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].start.dateTime, at('16:00').toISOString());
  assert.match(r.reply_text, /تم تأكيد موعد استشارتك/);
});

test('the model can never claim a booking that did not happen', async () => {
  answers = [{ reply_text: 'تمام، تم حجز اجتماعك مع المهندس!', buying_probability: 80 }];
  const r = await ai.generateReply(convOffered(), 'وكمان عندي سؤال عن الأسعار');
  assert.equal(inserted.length, 0);
  assert.doesNotMatch(r.reply_text, /تم حجز/);
  assert.match(r.reply_text, /أي وقت من هدول بناسبك/);
});

test('agreeing a time is never interrupted by the generic handoff message', async () => {
  answers = [{ reply_text: 'ممتاز، أي وقت بناسبك؟', handoff_triggered: true, buying_probability: 95 }];
  const r = await ai.generateReply(convOffered(), 'بدي اجتماع، شو الأوقات؟');
  assert.equal(crm.shouldHandoff(r), false);
});

test('"13/11 الساعة 11:00" is read as 11:00 (not 01:00): a busy time gets "not available", not "outside hours"', async () => {
  const [, m, d] = tomorrow.split('-').map(Number);
  assert.equal(cal.choiceFrom(`بناسبني بكرا ${d}/${m} الساعة 11:00`, ''), `${tomorrow} 11:00`);
  assert.equal(cal.choiceFrom(`${d}/${m} الساعة 4 العصر`, ''), `${tomorrow} 16:00`);
  answers = [{ reply_text: 'تمام', buying_probability: 60 }];
  const r = await ai.generateReply(conv(), `بناسبني بكرا ${d}/${m} الساعة 11:00`);
  assert.equal(inserted.length, 0);
  assert.match(r.reply_text, /غير متاح/);
  assert.doesNotMatch(r.reply_text, /خارج أوقات/);
});

test('the full chat journey gates slots until qualification, then books only the customer-selected available time', async () => {
  storage.updateSettings({ ai_call: { enabled: true } }, { skipDbSync: true });
  const unqualified = { ...conv(), ai_call_status: 'offered', ai_call_qualified: false };
  answers = [{
    reply_text: 'بعد إكمال المكالمة بنثبت موعدك الرسمي فوراً، الأحد 30/11 الساعة 00:00.',
    offer_ai_call: true,
    book_start: `${tomorrow} 12:00`,
    buying_probability: 95
  }];
  const qualification = await ai.generateReply(unqualified, 'بدي موعد مع المهندس');
  assert.equal(inserted.length, 0, 'no event is created before the qualification passes');
  assert.equal(qualification.appointment, null);
  assert.equal(qualification.book_start, null);
  assert.match(qualification.reply_text, /رابط المكالمة/);
  assert.doesNotMatch(qualification.reply_text, /00:00|30\/11|بنثبت موعدك الرسمي فوراً/);
  assert.equal(calls.filter(c => /calendar\/v3\/(freeBusy|calendars)/.test(c.url)).length, 0, 'Calendar is not queried before qualification');

  const qualified = {
    ...unqualified,
    ai_call_status: 'completed',
    ai_call_qualified: true,
    messages: [{ sender: 'customer', content: 'بدي موعد مع المهندس' }, { sender: 'bot', content: qualification.reply_text }]
  };
  const available = await cal.suggestions(3);
  assert.ok(available.length >= 2, 'the isolated calendar has selectable free times');
  const [, tomorrowMonth, tomorrowDay] = tomorrow.split('-').map(Number);
  answers = [{ reply_text: `المواعيد المتاحة بكرا ${tomorrowDay}/${tomorrowMonth} الساعة 00:00 أو الساعة 02:00. أي وقت بناسبك؟`, scheduling: true }];
  const options = await ai.generateReply(qualified, 'بدي أشوف المواعيد المتاحة');
  assert.equal(inserted.length, 0, 'showing options does not itself book');
  const offered = cal.offeredIn(options.reply_text);
  assert.ok(offered.length >= 2, 'the customer receives real free options');
  assert.doesNotMatch(options.reply_text, /00:00|02:00/);
  const renderedSlots = new Set(cal.promptedSlots(await cal.promptBlock(qualified)));
  assert.ok(offered.every(slot => renderedSlots.has(slot)), 'every displayed time is in the server-built calendar availability list');

  const chosen = offered[0];
  const [, month, day] = chosen.slice(0, 10).split('-').map(Number);
  const chosenText = `تمام، ${day}/${month} الساعة ${chosen.slice(11)} بناسبني`;
  answers = [{ reply_text: 'تمام، سأتابع طلبك.' }];
  const booked = await ai.generateReply({
    ...qualified,
    messages: [...qualified.messages, { sender: 'customer', content: 'بدي أشوف المواعيد المتاحة' }, { sender: 'bot', content: options.reply_text }]
  }, chosenText);
  assert.equal(inserted.length, 1, 'only the selected slot creates an event');
  assert.equal(inserted[0].start.dateTime, cal.parseLocal(chosen).toISOString());
  assert.match(booked.reply_text, /تم تأكيد موعد استشارتك/);
  assert.ok(booked.appointment);
  assert.equal(crm.shouldHandoff(booked), true);
});

test('invalid calendar settings fail safe to weekday daytime hours and invalid timezone falls back to Amman', () => {
  storage.updateSettings({ calendar: { days: null, start: 'invalid', end: '25:90', timezone: 'Not/A_Real_Zone' } }, { skipDbSync: true });
  const cfg = cal.getConfig();
  assert.deepEqual(cfg.days, [0, 1, 2, 3, 4]);
  assert.equal(cfg.start, '09:00');
  assert.equal(cfg.end, '17:00');
  assert.equal(cfg.timezone, 'Asia/Amman');
  assert.deepEqual(cal.dayWindow(cfg), { start: 540, end: 1020 });
});

test('configured non-Amman timezone is named accurately in availability and booking confirmation', async () => {
  storage.updateSettings({ calendar: { timezone: 'America/New_York', days: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '17:00', min_notice_hours: 0, days_ahead: 3 } }, { skipDbSync: true });
  busy = [];
  const block = await cal.promptBlock(conv());
  assert.match(block, /بتوقيت America\/New_York/);
  const targetDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86400000));
  const start = `${targetDay} 12:00`;
  const result = await cal.book({ start, conv: conv(), lang: 'en' });
  assert.equal(result.ok, true);
  assert.match(result.reply, /\(America\/New_York time\)/);
  assert.doesNotMatch(result.reply, /Amman time/);
});
