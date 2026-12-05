const DIGITS_AR = '٠١٢٣٤٥٦٧٨٩';
const DIGITS_FA = '۰۱۲۳۴۵۶۷۸۹';
const MAX_FACT_VALUE = 800;
const MAX_HISTORY = 3;
const SLOT_LABELS = {
  lost_leads: 'عدد العملاء الذين يضيعون بسبب المتابعة'
};

const FIELD_RULES = [
  { slot: 'customer_email', pattern: /email|e mail|ايميل|بريد.*الكتروني/iu },
  { slot: 'customer_phone', pattern: /phone|whatsapp number|mobile|هاتف|جوال|رقم.*(?:واتساب|هاتف|جوال)/iu },
  { slot: 'customer_name', pattern: /full name|customer name|الاسم(?: الكامل)?/iu },
  { slot: 'business_type', pattern: /business|industry|activity|نوع.*(?:شغل|عمل|نشاط)|طبيعة.*(?:شغل|عمل|نشاط)|مجال.*(?:عمل|شغل)|نشاط/iu },
  { slot: 'weekly_inquiries', pattern: /weekly|per week|استفسار.{0,30}(?:اسبوع|أسبوع)|(?:اسبوع|أسبوع).{0,30}استفسار/iu },
  { slot: 'monthly_inquiries', pattern: /inquir|lead|استفسار|عميل.*محتمل|رسائل?.*(?:شهر|شهري)|(?:شهر|شهري).*رسائل?/iu },
  { slot: 'appointments_volume', pattern: /appointment|booking|موعد|حجز/iu },
  { slot: 'challenge', pattern: /challenge|problem|issue|تحدي|مشكله|عائق|صعوبه/iu },
  { slot: 'current_tools', pattern: /tool|platform|ادوات|منصات|برامج|تستخدم.*حاليا/iu },
  { slot: 'channels_used', pattern: /channel|platform|قناة|منصه|وسيله.*تواصل|تواصل.*(?:مفضل|قنوات)|preferred contact/iu },
  { slot: 'goals', pattern: /goal|target|result|هدف|نتيجه|تطمح|حاب.*توصل/iu },
  { slot: 'timeline', pattern: /timeline|when.*start|متى.*(?:تبدأ|تبلش|تبد|حاب.*تبدأ)|جاهز.*(?:تبدأ|تبلش)/iu },
  { slot: 'preferred_time', pattern: /preferred.*time|best.*time|وقت.*(?:مناسب|تواصل)|افضل.*وقت|متى.*(?:يناسب|بناسب)|موعد/iu },
  { slot: 'team_size', pattern: /team size|team|staff|employees|فريق|موظف|عدد.*العاملين/iu },
  { slot: 'city', pattern: /city|location|مدينة|محافظه|موقع.*(?:الشركه|النشاط)/iu },
  { slot: 'company_name', pattern: /company name|brand name|business name|اسم.*(?:الشركه|المتجر|البراند|النشاط)/iu },
  { slot: 'budget', pattern: /budget|ميزانيه/iu },
  { slot: 'lost_leads', pattern: /lost|missed|ضيّع|ضياع|بضيع|بيضيع|بيخسر|بتخسر|بتفقد|خساره.*عملاء/iu }
];

const QUESTION_RULES = [
  { slot: 'business_type', pattern: /(?:نوع|طبيعه|مجال|نشاط).{0,55}(?:شغل|عمل|نشاط|business)?|what\s+(?:kind|type)\s+of\s+(?:business|work)/iu },
  { slot: 'monthly_inquiries', pattern: /(?:كم|قديش|عدد).{0,45}(?:استفسار|رساله|رسائل|lead|inquir)|how\s+many.{0,45}(?:lead|inquir|message|customer)/iu },
  { slot: 'appointments_volume', pattern: /(?:كم|قديش|عدد).{0,40}(?:موعد|حجز)|how\s+many.{0,30}(?:appointment|booking)/iu },
  { slot: 'lost_leads', pattern: /(?:كم|قديش|عدد).{0,45}(?:عميل|زبون|فرصه).{0,35}(?:ضاع|ضاعت|ضايع|بضيع|بيضيع|بيضيعوا|بيخسر|بتخسر|بتفقد|خساره)|how\s+many.{0,45}lost/iu },
  { slot: 'challenge', pattern: /(?:تحدي|مشكل|عائق|صعوبه|يتعبك|بيتعبك|بواجهك|بواجهكم)|what.{0,35}(?:challenge|problem|difficult)/iu },
  { slot: 'current_tools', pattern: /(?:شو|ما|ايش).{0,35}(?:ادوات|منصات|برامج).{0,25}(?:تستخدم|بتستخدم|بتستعمل)|what\s+tools|which\s+tools/iu },
  { slot: 'channels_used', pattern: /(?:على|اي).{0,25}(?:قناه|منصه)|(?:واتساب|انستغرام|فيسبوك).{0,25}(?:بيوصلك|تستخدم)|which\s+channels?/iu },
  { slot: 'goals', pattern: /(?:هدف|نتيجه|تطمح|حاب.{0,15}توصل)|what.{0,25}(?:goal|result|aim)/iu },
  { slot: 'timeline', pattern: /متى.{0,30}(?:تبدأ|تبلش|تبد|البدء)|when.{0,25}start/iu },
  { slot: 'preferred_time', pattern: /(?:اي|أي|شو|ما).{0,25}(?:وقت|ساعه).{0,30}(?:مناسب|يناسب|بناسب|تواصل)|افضل وقت|متى.{0,25}(?:مناسب|بناسب)|what\s+time|best\s+time/iu },
  { slot: 'customer_phone', pattern: /(?:رقمك|رقم.*(?:هاتف|واتساب|جوال)|phone\s+number|your\s+number)/iu },
  { slot: 'customer_email', pattern: /(?:ايميل|بريد.*الكتروني|email\s+address)/iu },
  { slot: 'team_size', pattern: /(?:كم|عدد).{0,20}(?:موظف|فريق|شخص)|how\s+many.{0,20}(?:staff|employees|people)/iu },
  { slot: 'city', pattern: /(?:باي|في اي|شو).{0,20}(?:مدينه|منطقه)|which\s+city/iu },
  { slot: 'company_name', pattern: /(?:اسم).{0,20}(?:الشركه|المتجر|البراند)|what\s+is.{0,20}(?:company|brand)\s+name/iu },
  { slot: 'budget', pattern: /(?:كم|ما).{0,20}(?:الميزانيه|ميزانيه)|what.{0,20}budget/iu }
];

function clean(value, max = MAX_FACT_VALUE) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeDigits(value) {
  return String(value || '')
    .replace(/[٠-٩]/g, d => String(DIGITS_AR.indexOf(d)))
    .replace(/[۰-۹]/g, d => String(DIGITS_FA.indexOf(d)));
}

function normalizeText(value) {
  return normalizeDigits(String(value || '').toLowerCase())
    .normalize('NFD')
    .replace(/[\u064b-\u065f\u0670\u0300-\u036f]/g, '')
    .replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function fieldSlot(key, label = '', labelEn = '') {
  const value = `${key || ''} ${label || ''} ${labelEn || ''}`;
  for (const rule of FIELD_RULES) if (rule.pattern.test(value)) return rule.slot;
  const safeKey = clean(key, 80).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return safeKey ? `custom:${safeKey}` : null;
}

function makeFact(value, { label = '', source = 'customer_message', observedAt = null, messageId = null, fieldKey = null, confidence = 'explicit' } = {}) {
  const normalizedValue = clean(value);
  if (!normalizedValue) return null;
  return {
    value: normalizedValue,
    ...(label ? { label: clean(label, 120) } : {}),
    source,
    confidence,
    ...(observedAt ? { observed_at: observedAt } : {}),
    ...(messageId ? { message_id: String(messageId).slice(0, 160) } : {}),
    ...(fieldKey ? { field_key: clean(fieldKey, 100) } : {})
  };
}

function mergeFacts(...sources) {
  const result = {};
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [slot, raw] of Object.entries(source)) {
      const incoming = typeof raw === 'string' ? makeFact(raw) : raw;
      if (!incoming || typeof incoming !== 'object' || !clean(incoming.value)) continue;
      const prior = result[slot];
      if (!prior) {
        result[slot] = { ...incoming, value: clean(incoming.value), history: Array.isArray(incoming.history) ? incoming.history.slice(-MAX_HISTORY) : [] };
        continue;
      }
      const priorAt = Date.parse(prior.observed_at || '') || 0;
      const nextAt = Date.parse(incoming.observed_at || '') || 0;
      if (prior.value === incoming.value) {
        result[slot] = { ...prior, ...incoming, value: clean(incoming.value), history: prior.history || [] };
        continue;
      }
      if (priorAt && (!nextAt || nextAt < priorAt)) continue;
      const history = [...(prior.history || []), {
        value: prior.value,
        source: prior.source || 'unknown',
        observed_at: prior.observed_at || null
      }].slice(-MAX_HISTORY);
      result[slot] = { ...incoming, value: clean(incoming.value), history };
    }
  }
  return result;
}

function factsFromForm(answers, labels = {}, labelsEn = {}, submittedAt = null) {
  const facts = {};
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return facts;
  for (const [key, value] of Object.entries(answers)) {
    if (value == null || !String(value).trim()) continue;
    const label = labels[key] || labelsEn[key] || key;
    const slot = fieldSlot(key, labels[key], labelsEn[key]) || `custom:${key}`;
    const fact = makeFact(value, { label, source: 'form', observedAt: submittedAt, fieldKey: key, confidence: 'explicit_form' });
    if (fact) facts[slot] = fact;
  }
  return facts;
}

function extractLabeledFacts(text, meta = {}) {
  const facts = {};
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(/^([^:：]{2,100})\s*[:：]\s*(.{1,800})$/u);
    if (!match) continue;
    const label = clean(match[1], 100);
    const value = clean(match[2]);
    if (!value) continue;
    const slot = fieldSlot(label, label, label);
    const fact = makeFact(value, { ...meta, label, fieldKey: label, confidence: 'explicit_labeled_answer' });
    if (fact) facts[slot] = fact;
  }
  return facts;
}

function extractDirectFacts(text, meta = {}) {
  const raw = String(text || '');
  const facts = extractLabeledFacts(raw, meta);
  const add = (slot, value, label = '') => {
    const fact = makeFact(value, { ...meta, label, confidence: 'explicit_message' });
    if (fact) facts[slot] = fact;
  };

  const email = raw.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/);
  if (email) add('customer_email', email[0], 'البريد الإلكتروني');

  const phoneCandidates = raw.match(/\+?\d[\d\s().-]{6,}\d/g) || [];
  for (const candidate of phoneCandidates) {
    const digits = normalizeDigits(candidate).replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) {
      add('customer_phone', candidate.replace(/\s+/g, ' ').trim(), 'رقم الهاتف');
      break;
    }
  }

  const businessPatterns = [
    /(?:نحن|انا|أنا|عندي|عندنا)\s+(?:(?:صاحب|صاحبة|مالك|مالكة|مدير|مديرة)\s+)?((?:عيادة|متجر|محل|شركة|مصنع|مكتب|مؤسسة|مطعم|معرض)\s+(?!و)[\p{L}]+(?:\s+(?!و)[\p{L}]+)?)/iu,
    /(?:نحن|انا|أنا|عندي|عندنا|شغلنا|نشاطنا|مجالنا)\s+(?:شركة|محل|معرض|مصنع|تجارة|متجر|مؤسسة)?\s*(تجارة\s+[^.،!?\n]+|أقمشة|اقمشه|ملابس|أثاث|أبواب|مطعم|مطاعم|حلويات|سياحة|عقارات|مقاولات|سيارات|مفروشات|أدوات\s+منزلية|أجهزة|إلكترونيات|استيراد\s+وتصدير|عيادة|صيدلية|تسويق|برمجة|خدمات)(?!\s+و)/iu,
    /(?:انا|أنا|نحن|عندي|عندنا)\s+(محام(?:ي|ية)?|طبيب(?:ة)?|مهندس(?:ة)?|مدير(?:ة)?\s+مبيعات|مصمم(?:ة)?|محاسب(?:ة)?|مدرس(?:ة)?)/iu,
    /\b(تجارة\s+(?:أقمشة|اقمشه|ملابس|أثاث|أغذية|سيارات|إلكترونيات|أجهزة|جملة|تجزئة|أحذية|عطور|مكياج|إكسسوارات|مواد\s+بناء))/iu
  ];
  for (const pattern of businessPatterns) {
    const match = raw.match(pattern);
    if (!match) continue;
    const value = clean(match[match.length - 1]).replace(/\s+(?:لكن|بس|و|مع|عشان|لأنه|وبالمناسبه|بالمناسبه|في|على|بالقرب).*$/iu, '').trim();
    if (value.length >= 2 && value.length <= 100) add('business_type', value, 'نوع النشاط');
    break;
  }

  const volumeMatches = [...raw.matchAll(/([٠-٩۰-۹0-9][٠-٩۰-۹0-9,،.]*)\s*(استفسار(?:ات)?|رسائل?|عملاء?\s*محتملين?|leads?|inquiries|messages?)/giu)];
  if (volumeMatches.length) {
    const value = clean(volumeMatches[volumeMatches.length - 1][0]);
    const context = normalizeText(raw);
    const slot = /(?:بالشهر|الشهر|شهريا|شهري|per month|monthly)/u.test(context) ? 'monthly_inquiries'
      : /(?:بالاسبوع|الاسبوع|اسبوعيا|اسبوعي|per week|weekly)/u.test(context) ? 'weekly_inquiries'
        : 'inquiry_volume';
    add(slot, value, slot === 'monthly_inquiries' ? 'حجم الاستفسارات شهرياً' : 'حجم الاستفسارات');
  }

  const challenge = raw.match(/(?:أكثر\s+)?(?:مشكلة|مشكلتي|التحدي|تحديي)\s*(?:الأكبر\s*)?(?:عندي\s*)?(?:هي|هو|عندي)?\s*([^،.!?؟\n]{3,160})|(?:أعاني\s+من|بعاني\s+من|بواجه\s+مشكلة\s+بـ?)\s*([^،.!?؟\n]{3,160})/iu);
  if (challenge) add('challenge', (challenge[1] || challenge[2]).replace(/^[:：\s]+/u, '').replace(/^(?:هي|هو)\s+/u, '').trim(), 'التحدي');

  const tools = raw.match(/(?:بستخدم|نستخدم|استخدم|أستخدم|نعتمد\s+على|بنعتمد\s+على|currently\s+use|we\s+use)\s+([^،.!?؟\n]{2,140})/iu);
  if (tools) add('current_tools', tools[1], 'الأدوات الحالية');

  const channelNames = [];
  if (/واتساب|whatsapp/iu.test(raw)) channelNames.push('WhatsApp');
  if (/انستغرام|انستا|instagram/iu.test(raw)) channelNames.push('Instagram');
  if (/فيسبوك|facebook/iu.test(raw)) channelNames.push('Facebook');
  if (/موقع(?:نا|ي)?|website|web site/iu.test(raw)) channelNames.push('الموقع');
  if (channelNames.length && /(?:بستخدم|نستخدم|استخدم|أستخدم|عبر|قنواتنا|نتواصل\s+على|بيوصلني\s+على|we\s+use|our\s+channels)/iu.test(raw)) {
    add('channels_used', [...new Set(channelNames)].join('، '), 'القنوات المستخدمة');
  }

  const preferredTime = raw.match(/(?:بعد\s+الظهر|قبل\s+الظهر|الصبح|صباح(?:اً|ا)?|العصر|المسا|المساء|بالليل|morning|afternoon|evening)/iu);
  if (preferredTime && /(?:وقت|ساعه|ساعة|مناسب|تواصل|اجتماع|موعد|available|time)/iu.test(raw)) {
    add('preferred_time', preferredTime[0], 'الوقت المفضل');
  }

  return facts;
}

function questionSlots(text) {
  const value = normalizeText(text);
  const slots = [];
  for (const rule of QUESTION_RULES) if (rule.pattern.test(value)) slots.push(rule.slot);
  // A question about lost customers is more specific than a generic volume question.
  if (slots.includes('lost_leads')) return ['lost_leads'];
  if (slots.includes('monthly_inquiries') && /(?:بالاسبوع|الاسبوع|اسبوعيا|اسبوعي|per week|weekly)/u.test(value)) {
    return [...new Set(slots.filter(slot => slot !== 'monthly_inquiries').concat('weekly_inquiries'))];
  }
  return [...new Set(slots)];
}

function factsFromMessages(messages = []) {
  let accumulated = {};
  let pendingSlot = null;
  for (const message of [...messages].sort((a, b) => (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0))) {
    const sender = String(message.sender || '').toLowerCase();
    const text = String(message.content || '');
    if (sender === 'bot' || sender === 'agent' || sender === 'assistant') {
      const slots = questionSlots(text);
      pendingSlot = slots.length === 1 ? slots[0] : null;
      continue;
    }
    if (sender !== 'customer' && sender !== 'user') continue;
    const meta = { source: 'customer_message', observedAt: message.created_at || null, messageId: message.id || null };
    accumulated = mergeFacts(accumulated, extractDirectFacts(text, meta));
    if (pendingSlot && clean(text) && !/^(?:نعم|اه|آه|تمام|اوك|اوكي|شكرا|يعطيك العافيه|yes|ok|sure)[.!\s]*$/iu.test(clean(text))) {
      const answer = makeFact(text, { ...meta, label: SLOT_LABELS[pendingSlot] || pendingSlot, confidence: 'answer_to_previous_question' });
      if (answer) accumulated = mergeFacts(accumulated, { [pendingSlot]: answer });
    }
    pendingSlot = null;
  }
  return accumulated;
}

function enrichConversation(conversation = {}) {
  const conv = conversation && typeof conversation === 'object' ? conversation : {};
  const historyFacts = factsFromMessages(Array.isArray(conv.messages) ? conv.messages : []);
  const formFacts = factsFromForm(conv.form_answers, conv.form_answer_labels, conv.form_answer_labels_en, conv.form_submitted_at);
  const legacy = {};
  const legacyFields = [
    ['business_type', conv.business_type, 'نوع النشاط'],
    ['customer_phone', conv.customer_phone, 'رقم الهاتف'],
    ['customer_email', conv.customer_email, 'البريد الإلكتروني'],
    ['company_name', conv.company_name, 'اسم الشركة'],
    ['challenge', conv.identified_problem, 'المشكلة أو التحدي'],
    ['current_tools', conv.current_tools, 'الأدوات المستخدمة'],
    ['channels_used', conv.channels_used, 'قنوات التواصل'],
    ['goals', conv.goals, 'الهدف'],
    ['preferred_time', conv.requested_meeting_time, 'الوقت المفضل للتواصل'],
    ['timeline', conv.timeline, 'موعد البدء'],
    ['team_size', conv.team_size, 'حجم الفريق'],
    ['monthly_inquiries', conv.monthly_volume, 'حجم الاستفسارات شهرياً']
  ];
  for (const [slot, value, label] of legacyFields) {
    const fact = makeFact(value, { label, source: 'saved_profile', confidence: 'saved_field' });
    if (fact) legacy[slot] = fact;
  }
  // Rebuild facts from the transcript on every refresh. If an older parser stored
  // an answer under the wrong slot, discard that stale slot for the same message ID.
  const rebuiltSlotsByMessage = new Map();
  for (const [slot, fact] of Object.entries(historyFacts)) {
    if (!fact?.message_id) continue;
    const messageId = String(fact.message_id);
    const slots = rebuiltSlotsByMessage.get(messageId) || new Set();
    slots.add(slot);
    rebuiltSlotsByMessage.set(messageId, slots);
  }
  const savedFacts = Object.fromEntries(Object.entries(conv.customer_facts || {}).filter(([slot, fact]) => {
    const rebuiltSlots = fact?.message_id ? rebuiltSlotsByMessage.get(String(fact.message_id)) : null;
    return !rebuiltSlots || rebuiltSlots.has(slot);
  }));
  const customerFacts = mergeFacts(legacy, historyFacts, formFacts, savedFacts);
  const out = { ...conv, customer_facts: customerFacts };
  if (customerFacts.business_type?.value && (!out.business_type || customerFacts.business_type.source === 'customer_message')) out.business_type = customerFacts.business_type.value;
  if (!out.customer_phone && customerFacts.customer_phone?.value) out.customer_phone = customerFacts.customer_phone.value;
  if (!out.customer_email && customerFacts.customer_email?.value) out.customer_email = customerFacts.customer_email.value;
  if (!out.company_name && customerFacts.company_name?.value) out.company_name = customerFacts.company_name.value;
  if (!out.identified_problem && customerFacts.challenge?.value) out.identified_problem = customerFacts.challenge.value;
  return out;
}

function knownFactEntries(conversation = {}) {
  const conv = enrichConversation(conversation);
  const known = new Map();
  for (const [slot, fact] of Object.entries(conv.customer_facts || {})) {
    if (fact && clean(fact.value)) known.set(slot, fact);
  }
  for (const [key, value] of Object.entries(conv.form_answers || {})) {
    if (!clean(value)) continue;
    const label = conv.form_answer_labels?.[key] || conv.form_answer_labels_en?.[key] || key;
    const slot = fieldSlot(key, conv.form_answer_labels?.[key], conv.form_answer_labels_en?.[key]);
    if (slot && !known.has(slot)) known.set(slot, { value: clean(value), label, source: 'form', confidence: 'explicit_form' });
  }
  return known;
}

function isAnsweredQuestion(question, known) {
  if (!/(?:\b(?:what|which|how|when|where|who|do|does|is|are|can|could|would)\b|شو|ايش|اي|أي|كيف|متى|وين|كم|قديش|هل|ما\s+(?:نوع|هي|هو))/iu.test(question)) return false;
  const slots = questionSlots(question);
  for (const slot of slots) if (known.has(slot)) return true;
  const tokens = value => normalizeText(value).split(' ').map(token => token.replace(/^ال(?=.{3,}$)/u, '')).filter(token => token.length >= 3);
  const qTokens = tokens(question);
  for (const [, fact] of known) {
    if (!fact.label) continue;
    const labelTokens = tokens(fact.label);
    if (!labelTokens.length) continue;
    const matches = labelTokens.filter(token => qTokens.some(q => q === token || (Math.min(q.length, token.length) >= 5 && (q.startsWith(token.slice(0, 5)) || token.startsWith(q.slice(0, 5)))))).length;
    if (matches >= Math.ceil(labelTokens.length * 0.6)) return true;
  }
  return false;
}

function removeAnsweredQuestions(reply, conversation = {}) {
  let text = String(reply || '');
  const known = knownFactEntries(conversation);
  if (!known.size) return text;
  const marks = [...text.matchAll(/[؟?]/g)].map(match => match.index).reverse();
  for (const mark of marks) {
    const questionEnd = mark + 1;
    const previousBoundary = Math.max(
      text.lastIndexOf('.', mark), text.lastIndexOf('!', mark), text.lastIndexOf('\n', mark),
      text.lastIndexOf('؟', mark - 1), text.lastIndexOf('?', mark - 1)
    );
    const sentenceStart = previousBoundary + 1;
    const span = text.slice(sentenceStart, questionEnd);
    const pieces = span.split(/([،,؛;])/u);
    let removed = false;
    for (let i = 0; i < pieces.length; i += 2) {
      if (isAnsweredQuestion(pieces[i], known)) {
        pieces[i] = '';
        removed = true;
      }
    }
    if (!removed && isAnsweredQuestion(span, known)) {
      text = `${text.slice(0, sentenceStart)}${text.slice(questionEnd)}`;
      continue;
    }
    if (removed) {
      let replacement = pieces.join('')
        .replace(/^[\s،,؛;]+/u, '')
        .replace(/[\s،,؛;]+$/u, '')
        .replace(/\s+([،,؛;])/gu, '$1')
        .replace(/([،,؛;])\s*[،,؛;]/gu, '$1 ')
        .trim();
      if (!replacement) {
        text = `${text.slice(0, sentenceStart)}${text.slice(questionEnd)}`;
      } else {
        const stillQuestion = /(?:\b(?:what|which|how|when|where|who|do|does|is|are|can|could|would)\b|شو|ايش|اي|أي|كيف|متى|وين|كم|قديش|هل|ما\s+(?:نوع|هي|هو))/iu.test(replacement);
        text = `${text.slice(0, sentenceStart)}${replacement}${stillQuestion ? text.slice(mark, questionEnd) : ''}${text.slice(questionEnd)}`;
      }
    }
  }
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([،,؛])/g, '$1').trim();
  if (!text) return 'شكراً، وصلتني المعلومات اللي شاركتني فيها. رح أبني عليها وأكمل معك من النقطة المناسبة.';
  return text;
}

function promptText(conversation = {}) {
  const known = knownFactEntries(conversation);
  if (!known.size) return '';
  const lines = [];
  for (const [slot, fact] of known) {
    const label = fact.label || slot.replace(/^custom:/, '').replace(/[_-]+/g, ' ');
    lines.push(`- ${label}: ${clean(fact.value, 400)} (مصدر: ${fact.source || 'ملف العميل'})`);
  }
  return lines.length ? `\nحقائق مؤكدة من ذاكرة العميل (لا تسأله عنها مجدداً؛ إذا صحّحها فاعتمد التصحيح الأحدث):\n${lines.join('\n')}\n` : '';
}

module.exports = {
  clean,
  normalizeDigits,
  normalizeText,
  fieldSlot,
  factsFromForm,
  extractDirectFacts,
  factsFromMessages,
  mergeFacts,
  enrichConversation,
  knownFactEntries,
  questionSlots,
  removeAnsweredQuestions,
  promptText
};
