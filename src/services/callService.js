/**
 * AI voice call (qualification stage before the engineer).
 *
 * 1. In chat, when the customer is interested, the bot offers a short voice call and sends a
 *    private link: /call/<token> (a branded page on this site, opens on any phone or laptop).
 * 2. On that page the customer talks by voice with the AI (OpenAI Realtime over WebRTC, or
 *    browser speech recognition/synthesis in fallback mode; only transcript and bounded speech
 *    estimates are persisted, never a raw recording).
 * 3. The AI verifies a real business, a relevant problem, decision authority, and explicit intent.
 *    Only then may the server reveal available times or book a customer-confirmed Calendar slot.
 * 4. When the call ends, the whole transcript is analysed: every detail the customer gave is saved
 *    on the customer (dashboard, Supabase, Google Sheets), the team is told, and the customer gets
 *    a written summary in the chat.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const storageService = require('./storageService');

const FILE = path.join(storageService.getDataDir(), 'calls.json');
const KEEP = 400;
const MAX_STARTS = 5; // reconnects per link
const IDLE_FINISH_MS = 15 * 60000; // a call left open without activity is closed and analysed

const DEFAULTS = {
  enabled: false,
  model: 'gpt-4o-mini-realtime-preview',
  voice: 'coral',
  max_minutes: 15,
  link_days: 7,
  extra_questions: ''
};
const FALLBACK_MODELS = [
  'gpt-4o-mini-realtime-preview',
  'gpt-4o-realtime-preview',
  'gpt-4o-realtime-preview-2024-12-17',
  'gpt-4o-realtime-preview-2024-10-01',
  'gpt-realtime-2.1'
];

// Everything the analysis can learn about the customer → saved on the conversation.
const PROFILE_FIELDS = ['company_name', 'job_title', 'location', 'business_type', 'team_size', 'monthly_volume',
  'channels_used', 'current_tools', 'goals', 'budget', 'timeline', 'decision_maker'];

function speechWordCount(text) {
  return String(text || '').trim().split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

// Only accept bounded, aggregate client measurements. ASR confidence is available in some browser
// engines, but is not a pronunciation score; realtime mode deliberately has no confidence value.
function normalizeSpeechReview(text, input, mode) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const words = speechWordCount(text);
  const rawDuration = Number(input.speech_duration_ms);
  const duration = Number.isFinite(rawDuration) && rawDuration >= 300 && rawDuration <= 120000 ? Math.round(rawDuration) : null;
  const rawConfidence = input.asr_confidence === null || input.asr_confidence === undefined || input.asr_confidence === '' ? NaN : Number(input.asr_confidence);
  const confidence = mode === 'browser' && Number.isFinite(rawConfidence) && rawConfidence >= 0 && rawConfidence <= 1
    ? Math.round(rawConfidence * 1000) / 1000 : null;
  const rawSamples = Number(input.confidence_samples);
  const confidenceSamples = confidence === null ? 0 : (Number.isFinite(rawSamples) ? Math.max(1, Math.min(50, Math.floor(rawSamples))) : 1);
  const estimated = duration && words ? Math.round(words * 60000 / duration) : null;
  const rate = estimated !== null && estimated >= 5 && estimated <= 500 ? estimated : null;
  if (rate === null && confidence === null) return null;
  return {
    version: 1,
    speech_duration_ms: duration,
    word_count: duration && words ? words : 0,
    estimated_wpm: rate,
    asr_confidence: confidence,
    confidence_samples: confidenceSamples,
    measurement_source: mode === 'browser' ? 'browser_speech_recognition' : (mode === 'realtime' ? 'realtime_vad' : 'unverified')
  };
}

function read() {
  try { return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : []; } catch { return []; }
}
function write(list) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(0, KEEP), null, 2));
  fs.renameSync(tmp, FILE);
}

class CallService {
  getConfig() {
    const cfg = { ...DEFAULTS, ...(storageService.getSettings().ai_call || {}) };
    cfg.max_minutes = Math.min(30, Math.max(3, Number(cfg.max_minutes) || 15));
    cfg.link_days = Math.min(30, Math.max(1, Number(cfg.link_days) || 7));
    return cfg;
  }

  openRouterKey() {
    const ai = storageService.getSettings().ai || {};
    const key = ai.openrouter_api_key || process.env.OPENROUTER_API_KEY || '';
    if (key) return String(key).trim();
    const raw = String(ai.openai_api_key || '').trim();
    return /^sk-or-/i.test(raw) ? raw : '';
  }

  apiKey() {
    const key = storageService.getSettings().ai?.openai_api_key || process.env.OPENAI_API_KEY || '';
    // An OpenRouter key (sk-or-...) runs voice calls in browser voice mode, not direct OpenAI Realtime WebRTC.
    return /^sk-or-/i.test(String(key).trim()) ? '' : key;
  }

  keyProblem() {
    // OpenRouter keys are fully supported in browser voice mode.
    return null;
  }

  /**
   * How the call runs:
   *  'realtime' = OpenAI voice (natural voice, needs a real OpenAI key);
   *  'browser'  = the customer's phone does the listening and speaking, and the chat AI
   *               (OpenRouter / any configured key) runs the conversation. Works with OpenRouter.
   */
  voiceMode() {
    if (this.apiKey()) return 'realtime';
    if (this.openRouterKey()) return 'browser';
    try { return require('./aiService').getProviders().length ? 'browser' : null; } catch { return null; }
  }

  /** Switched on in Settings: the call must be passed before a meeting. */
  isRequired() {
    return !!this.getConfig().enabled;
  }

  isActive() {
    return !!(this.getConfig().enabled && this.voiceMode());
  }

  all() { return read(); }
  get(token) { return read().find(s => s.token === token) || null; }
  forConversation(convId) { return read().filter(s => s.conversation_id === convId); }

  save(session) {
    const list = read();
    const i = list.findIndex(s => s.token === session.token);
    session.updated_at = new Date().toISOString();
    if (i >= 0) list[i] = session; else list.unshift(session);
    write(list);
    this.mirror();
    return session;
  }

  // Calls (with transcripts) are also kept in Supabase so a redeploy loses nothing.
  mirror() {
    clearTimeout(this._mirrorTimer);
    this._mirrorTimer = setTimeout(() => {
      require('./supabaseService').saveKv?.('ai_calls', read().slice(0, 150)).catch?.(() => {});
    }, 3000);
  }

  publicUrl(token) {
    let base = '';
    try { base = require('./socialPublisher').publicBaseUrl(); } catch { /* optional */ }
    if (!base) base = require('./notificationService').getConfig().dashboardUrl || `http://localhost:${process.env.PORT || 3000}`;
    return `${base.replace(/\/+$/, '')}/call/${token}`;
  }

  /** A call link for this customer (re-uses an open one). */
  createSession(conv, { fresh = false } = {}) {
    const cfg = this.getConfig();
    const open = fresh ? null : this.forConversation(conv.id).find(s => !['completed', 'expired'].includes(s.status) && new Date(s.expires_at) > new Date());
    if (open) return open;
    const now = Date.now();
    return this.save({
      token: crypto.randomBytes(18).toString('base64url'),
      conversation_id: conv.id,
      customer_name: conv.customer_name || '',
      channel: conv.channel,
      status: 'offered',
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + cfg.link_days * 86400000).toISOString(),
      starts: 0,
      transcript: []
    });
  }

  /** Session usable from the public page? */
  usable(token) {
    const s = this.get(token);
    if (!s) return { error: 'not_found' };
    if (s.status === 'completed') return { error: 'completed', session: s };
    if (new Date(s.expires_at) < new Date()) return { error: 'expired', session: s };
    return { session: s };
  }

  /** What the public page may show (no customer data beyond the first name). */
  publicInfo(token) {
    const { session, error } = this.usable(token);
    const cfg = this.getConfig();
    const s = session || this.get(token);
    const conv = s ? storageService.getConversationById(s.conversation_id) : null;
    const said = (conv?.messages || []).filter(m => m.sender === 'customer').slice(-3).map(m => m.content).join(' ');
    const realName = s && !/عميل|متابع|مستخدم|simulator|test|null/i.test(s.customer_name || '') ? String(s.customer_name || '').split(/\s+/)[0] : '';
    return {
      ok: !error && this.isActive(),
      error: error || (this.isActive() ? null : 'disabled'),
      name: realName,
      lang: said ? require('./aiService').detectLanguage(said) : 'ar',
      max_minutes: cfg.max_minutes,
      mode: this.voiceMode()
    };
  }

  instructions(session, conv, lang) {
    const knowledge = require('./knowledgeService');
    const cfg = this.getConfig();
    const cal = require('./calendarService');
    const timezone = cal.getConfig().timezone;
    const formFacts = Object.entries(conv.form_answers || {}).filter(([, value]) => String(value || '').trim()).map(([key, value]) => {
      const label = conv.form_answer_labels?.[key] || conv.form_answer_labels_en?.[key] || key;
      return `${label}: ${String(value).slice(0, 1200)}`;
    });
    const recentCustomerMessages = (conv.messages || []).filter(message => message.sender === 'customer').slice(-6)
      .map(message => String(message.content || '').replace(/\s+/g, ' ').trim().slice(0, 500)).filter(Boolean);
    const known = [
      conv.customer_name && !/عميل|مستخدم|متابع|Simulator/i.test(conv.customer_name) ? `الاسم: ${conv.customer_name}` : '',
      conv.company_name ? `الشركة: ${conv.company_name}` : '',
      conv.job_title ? `المنصب: ${conv.job_title}` : '',
      conv.location ? `الموقع: ${conv.location}` : '',
      conv.business_type ? `النشاط: ${conv.business_type}` : '',
      conv.customer_requests ? `طلباته: ${conv.customer_requests}` : '',
      conv.identified_problem ? `المشكلة: ${conv.identified_problem}` : '',
      conv.customer_summary ? `ملخص المحادثة الكتابية: ${conv.customer_summary}` : '',
      conv.team_size ? `حجم الفريق: ${conv.team_size}` : '',
      conv.monthly_volume ? `حجم الاستفسارات أو الرسائل: ${conv.monthly_volume}` : '',
      conv.channels_used ? `قنوات التواصل: ${conv.channels_used}` : '',
      conv.current_tools ? `الأدوات الحالية: ${conv.current_tools}` : '',
      conv.goals ? `الأهداف: ${conv.goals}` : '',
      conv.budget ? `الميزانية أو الاستعداد للاستثمار: ${conv.budget}` : '',
      conv.timeline ? `موعد البدء المتوقع: ${conv.timeline}` : '',
      conv.decision_maker ? `صفة صاحب القرار: ${conv.decision_maker}` : '',
      conv.objections ? `الاعتراضات أو التردد: ${conv.objections}` : '',
      formFacts.length ? `إجابات النموذج المحفوظة:\n${formFacts.join('\n')}` : '',
      recentCustomerMessages.length ? `آخر ما ذكره العميل في الدردشة (ارجع إليه ولا تسأل عن معلومة وردت فيه):\n${recentCustomerMessages.map(text => `- ${text}`).join('\n')}` : '',
      conv.customer_phone ? `الهاتف: ${conv.customer_phone}` : '',
      conv.customer_email ? `البريد: ${conv.customer_email}` : ''
    ].filter(Boolean).join('\n');
    const pricing = String(knowledge.findFaqAnswer('كم السعر')?.a || 'كل نظام بيكون مخصص حسب احتياج الشغل، والسعر بيتحدد بالاجتماع مع المهندس بعد ما نفهم احتياجك.').replace(/"/g, "'").slice(0, 600);
    const calendarOn = !!session.mock_calendar || require('./calendarService').isActive();
    return `أنت مستشار مبيعات صوتي خبير لشركة atlead (أنظمة مبيعات ذكية وأتمتة للشركات) في مكالمة صوتية أونلاين مع عميل محتمل.
هدف المكالمة (حوالي ${Math.min(cfg.max_minutes, 10)} دقائق): تطبيق خوارزمية التأهيل البيعي الذكي (BANT / SPIN Framework) لتأهيل العميل بدقة وتثبيت موعد اجتماعه مع المهندس إذا كان مناسباً.

طريقة الكلام والنطق الصوتي المتقن:
- ${lang === 'en' ? 'The customer writes in English: speak English unless they switch to Arabic.' : 'احكِ باللهجة العربية البيضاء الودودة والواضحة مخارج حروفها بدقة.'}
- انطق اسم الشركة دائماً: "آت ليد" باللغة العربية (وليس بالإنجليزية) لنطق طبيعي سلس.
- انطق مصطلح AI دائماً: "الذكاء الاصطناعي".
- جمل قصيرة جداً ومباشرة (10 إلى 15 كلمة فقط) وسؤال واحد بكل مرة لتكون الاستجابة فائقة السرعة، واستمع للعميل حتى ينتهي من كلامه.

خوارزمية التأهيل البيعي التكيفية (SPIN / BANT Algorithm):
المرحلة 1: الترحيب والتهيئة (Greeting & Frame)
- رحّب بالعميل باسمه إذا كان معروفاً، وعرّف بنفسك كمساعد آت ليد الذكي، واستأذنه بدقائق بسيطة لفهم احتياجه وتجهيز ملفه للمهندس قبل الاجتماع.

المرحلة 2: فهم العمل والتحدي الرئيسي (Situation & Pain Point)
- لا تسأل عن معلومة مذكورة مسبقاً في "معلومات معروفة عن العميل" أو إجابات النموذج — أكّدها مباشرة (مثال: "شفت إن مجالكم تصنيع أبواب والتركيز ع تحسين الردود...").
- اسأل عن التحدي الرئيسي فقط إذا لم يكن واضحاً من معلومات العميل؛ لا تكرر سؤالاً سبق أن أجاب عنه.

المرحلة 3: قياس حجم النشاط والجدوى (Impact & Volume)
- اسأل عن حجم الرسائل أو الاستفسارات وحجم الفريق فقط إذا لم تكن الإجابة موجودة في معلومات العميل أو إجابات النموذج؛ إذا كانت معروفة، أكّدها ولا تعد السؤال.
- اربط حل آت ليد بمشكلته بجملة واحدة مقنعة.

المرحلة 4: فحص الجدية وصاحب القرار (Decision & Urgency)
- اسأل عن صفة صاحب القرار أو موعد البدء فقط إذا لم تكن الإجابة موجودة في معلومات العميل؛ لا تعد سؤالاً معروفاً.

المرحلة 5: عرض المواعيد وحجز الاجتماع مع المهندس (Action & Booking)
- لا تعرض موعداً ولا تستدعِ أدوات التقويم إلا بعد توثيق نشاط تجاري حقيقي، ومشكلة واضحة يحلها atlead، وأن المتحدث صاحب القرار أو مفوض عنه، وأنه عبّر بنفسه عن نية واضحة للبدء أو مقابلة المهندس. لا تعتبر الفضول أو التردد أو طلب معرفة عامة تأهيلاً.
${calendarOn ? `- بعد اكتمال التأهيل فقط: (1) استخدم get_free_times لقراءة الأوقات المتاحة فعلياً. (2) اقترح وقتين أو ثلاثة فقط من النتيجة. (3) انتظر اختيار العميل الصريح لوقت سبق أن ذكرته له. (4) استخدم book_engineer_meeting بنفس الوقت بعد الاختيار. (5) أكّد الموعد فقط بعد نجاح الحجز الفعلي.` : '- إذا التقويم غير مربوط: قل إن المهندس رح يتواصل معه لتنسيق الموعد المناسب.'}
- في ختام المكالمة: لخّص الخطوة القادمة، اشكره بود، واستخدم end_call.
${cfg.extra_questions ? `أسئلة إضافية من الإدارة:\n${cfg.extra_questions}\n` : ''}
قواعد إلزامية:
- جاوب فقط من معلومات الشركة الرسمية. إذا سأل العميل عن تفاصيل هندسية أو برمجية دقيقة قل إن المهندس يوضحها بالاجتماع.
- ممنوع تذكر أي سعر أو رقم من عندك؛ إذا سأل عن التكلفة أجب: "${pricing}" ثم انتقل لسؤالك التالي.
- تاريخ اليوم (${cal.timezoneLabel()}): ${this.todayCalendar()}. لا تقترح أي موعد إلا من خلال نتيجة get_free_times.

معلومات معروفة عن العميل من المحادثة:
${known || '- لا يوجد'}

معلومات الشركة الرسمية (المرجع الوحيد):
${String(knowledge.groundingText() || '').slice(0, 2600)}`;
  }

  tools() {
    const timezone = require('./calendarService').getConfig().timezone;
    return [
      {
        type: 'function', name: 'get_free_times',
        description: `Only after the customer is verified as a hot, qualified lead, get real free times from the engineer's calendar (${timezone}).`,
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      },
      {
        type: 'function', name: 'book_engineer_meeting',
        description: 'Only for an explicitly qualified, hot lead who clearly selected one of the exact times you offered from get_free_times.',
        parameters: {
          type: 'object',
          properties: { start: { type: 'string', description: `Local calendar time (${timezone}), format YYYY-MM-DD HH:MM` } },
          required: ['start'], additionalProperties: false
        }
      },
      {
        type: 'function', name: 'end_call',
        description: 'End the call after saying goodbye.',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    ];
  }

  /**
   * Admin check: can this OpenAI key start a voice session? Returns OpenAI's own reason when not
   * (never the key). Tries each voice model, newest first.
   */
  async checkKey() {
    if (this.openRouterKey() && !this.apiKey()) {
      return { ok: true, mode: 'browser', message: 'مفتاح OpenRouter متصل ويعمل بنجاح للمكالمات الصوتية (وضع المتصفح الذكي).' };
    }
    if (this.keyProblem()) return { ok: false, mode: this.voiceMode(), message: `${this.keyProblem()}${this.voiceMode() === 'browser' ? ' إلى ذلك الحين تعمل المكالمات بصوت جهاز العميل (وضع المتصفح).' : ''}` };
    const key = this.apiKey();
    if (!key) {
      if (this.openRouterKey() || this.voiceMode() === 'browser') {
        return { ok: true, mode: 'browser', message: 'مفتاح OpenRouter متصل ويعمل بنجاح للمكالمات الصوتية (وضع المتصفح الذكي).' };
      }
      return { ok: false, message: 'لا يوجد مفتاح OpenAI أو OpenRouter.' };
    }
    const cfg = this.getConfig();
    const models = [...new Set([cfg.model, ...FALLBACK_MODELS].filter(Boolean))];
    const tried = [];
    for (const model of models) {
      try {
        await axios.post('https://api.openai.com/v1/realtime/client_secrets', {
          expires_after: { anchor: 'created_at', seconds: 10 },
          session: { type: 'realtime', model, instructions: 'test', audio: { output: { voice: cfg.voice || 'marin' } } }
        }, { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, timeout: 20000 });
        if (model !== cfg.model) storageService.updateSettings({ ai_call: { model } }); // remember the model that works
        return { ok: true, model, message: `مفتاح OpenAI يعمل للمكالمات الصوتية (النموذج ${model}).` };
      } catch (e) {
        const status = e.response?.status;
        const err = e.response?.data?.error || {};
        tried.push({ model, status, code: err.code || err.type || null, reason: err.message || e.message });
        if (status === 401) return { ok: false, tried, message: 'مفتاح OpenAI غير صحيح أو محذوف. أنشئ مفتاحاً جديداً من platform.openai.com ← API keys والصقه من جديد.' };
        if (status === 429 || /quota|billing|insufficient/i.test(err.message || '')) return { ok: false, tried, message: 'حساب OpenAI بدون رصيد. اشحن رصيداً من platform.openai.com ← Settings ← Billing ثم جرّب مرة أخرى.' };
        if (status === 403) return { ok: false, tried, message: `حساب OpenAI لا يملك صلاحية على نماذج الصوت: ${err.message || ''}` };
      }
    }
    return { ok: false, tried, message: `رفض OpenAI بدء المكالمة: ${tried.map(t => `${t.model}: ${t.reason}`).join(' | ')}` };
  }

  /** Short-lived key for the browser (the OpenAI key itself never leaves the server). */
  async startRealtime(token) {
    const { session, error } = this.usable(token);
    if (error) throw Object.assign(new Error(error), { code: error });
    if (!this.isActive()) throw Object.assign(new Error('disabled'), { code: 'disabled' });
    if (session.starts >= MAX_STARTS) throw Object.assign(new Error('too_many'), { code: 'too_many' });
    const conv = storageService.getConversationById(session.conversation_id) || {};
    const cfg = this.getConfig();
    const lang = require('./aiService').detectLanguage((conv.messages || []).filter(m => m.sender === 'customer').map(m => m.content).slice(-3).join(' ') || 'مرحبا');
    if (this.voiceMode() === 'browser') return this.startBrowser(session, conv, lang);
    try {
      return await this.startOpenAi(session, conv, lang, cfg);
    } catch (e) {
      // A broken OpenAI key/account must not leave the customer with a dead link.
      const hasChatAi = require('./aiService').getProviders().some(p => p.key !== this.apiKey());
      if (e.code === 'openai' && hasChatAi) {
        console.warn('[Call] OpenAI voice unavailable, using browser voice:', e.message);
        return this.startBrowser(session, conv, lang);
      }
      throw e;
    }
  }

  /** Browser voice: no OpenAI. The page listens/speaks; each turn goes through turn(). */
  startBrowser(session, conv, lang) {
    const cfg = this.getConfig();
    Object.assign(session, {
      status: 'in_progress', starts: (session.starts || 0) + 1, mode: 'browser', lang,
      started_at: session.started_at || new Date().toISOString(), last_activity_at: new Date().toISOString()
    });
    this.save(session);
    if (conv.id && (!conv.ai_call_status || conv.ai_call_status === 'offered')) storageService.saveConversation({ id: conv.id, ai_call_status: 'in_progress' });
    return { mode: 'browser', lang, speech_lang: lang === 'en' ? 'en-US' : 'ar-JO', max_minutes: cfg.max_minutes };
  }

  /**
   * One turn of a browser-voice call: the customer's words in, the assistant's next sentence out.
   * The model answers in JSON and may ask for a tool first (free times / booking / end).
   */
  async turn(token, text, speechReview = null) {
    const { session, error } = this.usable(token);
    if (error) throw Object.assign(new Error(error), { code: error });
    if ((session.turns || 0) >= 120) return { say: '', end: true };
    const said = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (said) this.addTranscript(token, [{ role: 'customer', text: said, speech_review: speechReview }]);
    const s = this.get(token);
    const conv = storageService.getConversationById(s.conversation_id) || {};
    const lang = s.lang || 'ar';
    const system = `${this.instructions(s, conv, lang)}

طريقة الرد في هذه المكالمة: صوتك يُقرأ بصوت الجهاز، فأعد كائن JSON خام فقط يبدأ بـ { وينتهي بـ } بهذا الشكل:
{"say": "ما ستقوله للعميل الآن", "tool": null, "start": null}
- ممنوع كتابة أي مقدمة مثل Here is the JSON أو علامات \`\`\`json؛ أعد الكائن مباشرة.
- say: مثل إنسان على التلفون: جملة قصيرة جداً (12 كلمة أو أقل) فيها سؤال واحد فقط. ممنوع تجمع سؤالين أو ثلاثة بنفس الرد. لا تكرر التحية ولا تعيد كلام العميل. بدون روابط أو رموز أو إيموجي أو تعداد.
- للمواعيد: احتفظ بصيغة التاريخ والوقت الرقمية من أداة التقويم داخل say (مثل 10/12 الساعة 10:00) وسيقوم النظام بنطقها طبيعياً؛ أمّا باقي الأرقام الكبيرة فاكتبها بالعربية بوضوح.
- بمجرد أن يختار العميل الموعد (سواء بالساعة، أو باليوم مثل "الأربعاء" إذا كان عليه وقت واحد متاح، أو بقوله "الأول/ثبته"): استدعِ book_engineer_meeting فوراً ولا تعِد عرض نفس الأوقات.
- إذا طلب العميل حجز موعد أو استشارة مع المهندس أو البدء، وكانت بياناته الأساسية (النشاط والمشكلة وصاحب القرار) واضحة: استدعِ get_free_times فوراً في هذه الخطوة واقترح عليه وقتين أو ثلاثة متاحين؛ لا تنهِ المكالمة بـ end_call قبل عرض المواعيد ومحاولة تثبيت اختياره.
- إذا سأل عن السعر: جملة واحدة قصيرة (السعر بيتحدد حسب احتياجك بعد استشارة مجانية مع المهندس) ثم سؤالك التالي.
- tool: null أو "get_free_times" أو "book_engineer_meeting" أو "end_call".
- لاستخدام get_free_times أو book_engineer_meeting اترك say فارغاً، وضع في start الوقت بصيغة YYYY-MM-DD HH:MM عند الحجز. ستصلك النتيجة ثم تكمل.
- end_call: ضع جملة الوداع في say.
- تاريخ اليوم (${require('./calendarService').timezoneLabel()}): ${this.todayCalendar()}.${(s.free_slots || []).length ? `
- الأوقات المتاحة التي قرأتها من التقويم في هذه المكالمة (احجز بنفس قيمة start حرفياً):
${s.free_slots.map(x => `  • ${x.start} = ${lang === 'en' ? x.label_en : x.label_ar}`).join('\n')}` : ''}`;
    const history = s.transcript.slice(-40, said ? -1 : undefined).map(l => ({ role: l.role === 'assistant' ? 'model' : 'user', text: l.text }));
    let prompt = said ? `العميل: ${said}` : '(بداية المكالمة: رحّب بالعميل باسمه إن كان معروفاً، عرّف بنفسك، واطلب إذنه بكم سؤال سريع.)';
    const ai = require('./aiService');
    let out = { say: '', end: false };
    let candidateSay = '';
    let offeredSlots = [];
    let offeredSlotText = '';
    const used = [];
    for (let step = 0; step < 4; step++) {
      const last = step === 3; // after 3 tool calls, the model must speak
      const { text: raw } = await ai.chatWithFailover(system, history, last ? `${prompt}\n\n(لا أدوات الآن: قل للعميل الرد المناسب في say.)` : prompt, { json: true, temperature: 0.4, timeout: 12000, maxTokens: 650, fastVoice: true, disableReasoning: true });
      const r = this.parseTurnResponse(raw);
      if (r.say && String(r.say).trim()) candidateSay = String(r.say).trim();
      const tool = !last && ['get_free_times', 'book_engineer_meeting', 'end_call'].includes(r.tool) ? r.tool : null;
      const curSession = this.get(token);
      const calendarAvailable = !!curSession?.mock_calendar || require('./calendarService').isActive();
      const wantsBookingNow = said && /(?:أحجز|احجز|حجز|نحجز|موعد|استشارة|اجتماع\s*(?:مع\s*)?(?:ال)?مهندس|نبدأ|نبلش|أبدأ|ابدا|book|schedule|meeting|consultation)/i.test(said);
      if (tool === 'end_call' && !last && calendarAvailable && wantsBookingNow && !curSession?.appointment && !curSession?.free_times_checked_at) {
        const result = await this.tool(token, 'get_free_times', {});
        if (Array.isArray(result?.slots) && result.slots.length) {
          const cur = this.get(token); cur.free_slots = result.slots; this.save(cur);
        }
        used.push({ tool: 'get_free_times', args: {}, result });
        prompt += `\n\n[العميل طلب حجز موعد ولم تُعرض عليه المواعيد بعد. نتيجة get_free_times]: ${JSON.stringify(result)}\nلا تنهِ المكالمة الآن؛ اعرض عليه المواعيد المتاحة أو أخبره بالنتيجة في say.`;
        continue;
      }
      if (tool !== 'book_engineer_meeting' && tool !== 'end_call') {
        const autoBookedMsg = await this.tryAutoConfirmSlot(token, used);
        if (autoBookedMsg) {
          offeredSlots = [];
          offeredSlotText = '';
          out = { say: autoBookedMsg, end: false };
          break;
        }
      }
      if (tool && tool !== 'end_call') {
        const start = tool === 'book_engineer_meeting' ? this.matchOffered(r.start, this.get(token).free_slots) : '';
        const result = await this.tool(token, tool, { start });
        if (tool === 'get_free_times' && Array.isArray(result?.slots)) {
          const cur = this.get(token); cur.free_slots = result.slots; this.save(cur);
        }
        used.push({ tool, args: { start }, result });
        prompt += `\n\n[نتيجة ${tool}]: ${JSON.stringify(result)}\nالآن قل للعميل الرد المناسب (say).`;
        continue;
      }
      const chosenText = (r.say && String(r.say).trim()) ? r.say : candidateSay;
      offeredSlots = tool === 'end_call' ? [] : this.offeredSlotsIn(chosenText, this.get(token).free_slots);
      offeredSlotText = offeredSlots.length ? String(chosenText || '').slice(0, 600) : '';
      out = { say: this.speakable(chosenText), end: tool === 'end_call' };
      if (out.end) { await this.tool(token, 'end_call'); used.push({ tool: 'end_call', args: {}, result: { ok: true } }); }
      break;
    }
    if (!out.say && !out.end && used.some(u => u.tool === 'get_free_times' && u.result?.slots?.length)) {
      const topSlots = (this.get(token).free_slots || []).slice(0, 2);
      if (topSlots.length) {
        const cal = require('./calendarService');
        const fmtSlot = (x) => { const d = cal.parseLocal(x.start); return d ? `${d.getDate()}/${d.getMonth() + 1} الساعة ${x.start.slice(11)}` : x.start; };
        const rawOffer = lang === 'en' ? `I have ${topSlots.map(s => s.label_en).join(' or ')}, which suits you?` : `عندي ${topSlots.map(fmtSlot).join(' أو ')}، أي وقت بناسبك؟`;
        offeredSlots = topSlots.map(x => x.start);
        offeredSlotText = rawOffer;
        out.say = this.speakable(rawOffer);
      }
    }
    // Never leave the customer in silence.
    if (!out.say && !out.end) out.say = lang === 'en' ? 'Sorry, could you say that again?' : 'عفواً، ممكن تعيد آخر جملة؟';
    out.tools = used;
    const after = this.get(token);
    after.turns = (after.turns || 0) + 1;
    this.save(after);
    if (out.say) this.addTranscript(token, [{ role: 'assistant', text: out.say, offered_slots: offeredSlots, offered_slot_text: offeredSlotText }]);
    return out;
  }

  /** Audio-upload voice turn for browsers without working SpeechRecognition (e.g. mobile WebViews, Firefox). */
  async voiceTurn(token, audioBase64, mimeType = 'audio/wav', speechReview = null) {
    const { session, error } = this.usable(token);
    if (error) throw Object.assign(new Error(error), { code: error });
    const raw = String(audioBase64 || '').replace(/^data:[^,]+,/, '').trim();
    if (!raw) throw Object.assign(new Error('empty_audio'), { code: 'empty_audio' });
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) throw Object.assign(new Error('invalid_audio'), { code: 'invalid_audio' });
    const ai = require('./aiService');
    const transcript = String(await ai.transcribeBuffer(buf, mimeType || 'audio/wav') || '').trim();
    const lang = session.lang || 'ar';
    if (!transcript) {
      return {
        empty: true,
        transcript: '',
        say: lang === 'en' ? 'I could not hear clearly, could you repeat that?' : 'ما سمعتك بوضوح، ممكن تعيد آخر جملة؟',
        end: false
      };
    }
    const r = await this.turn(token, transcript, speechReview);
    return { empty: false, transcript, ...r };
  }

  todayCalendar() {
    const d = new Date();
    const timezone = require('./calendarService').getConfig().timezone;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const day = new Intl.DateTimeFormat('ar', { timeZone: timezone, weekday: 'long' }).format(d);
    return `${date} (${day})`;
  }

  /**
   * The model sometimes writes a wrong date for a time the customer picked from the offered list
   * ("2023-10-09 10:00" for "tomorrow at 10:00"). If the time of day matches exactly one offered
   * slot, book that slot. Otherwise keep what the model wrote (the booking tool still refuses it).
   */
  matchOffered(start, slots = []) {
    const v = String(start || '').trim();
    if (!v || !Array.isArray(slots) || !slots.length) return v;
    if (slots.some(x => x.start === v)) return v;
    const hm = v.match(/(\d{1,2}):(\d{2})\s*$/);
    if (!hm) return v;
    const key = `${hm[1].padStart(2, '0')}:${hm[2]}`;
    const same = slots.filter(x => String(x.start).endsWith(` ${key}`));
    if (same.length === 1) return same[0].start;
    const date = v.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
    const exactDay = date && same.find(x => x.start.startsWith(date));
    if (exactDay) return exactDay.start;
    if (same.length > 0) return same[0].start;
    return v;
  }

  /**
   * Advanced Phonetic Normalization for natural Arabic speech synthesis (TTS).
   * Converts brand names, acronyms, dates, and times into spoken Arabic phonetics.
   */
  phoneticArabic(text) {
    if (!text) return '';
    let s = String(text);

    // 1. Brand names & common misheard terms
    s = s.replace(/\batlead\b/gi, 'آت ليد')
         .replace(/\bat\s*least\b/gi, 'آت ليد')
         .replace(/\bat\s*lead\b/gi, 'آت ليد');

    // 2. Technical Acronyms & Platforms
    s = s.replace(/\bAI\b/g, 'الذكاء الاصطناعي')
         .replace(/\bai\b/g, 'إيه آي')
         .replace(/\bCRM\b/gi, 'نظام إدارة العملاء')
         .replace(/\bAPI\b/gi, 'واجهة البرمجة')
         .replace(/\bAPIs\b/gi, 'واجهات البرمجة')
         .replace(/\bSaaS\b/gi, 'البرمجيات السحابية')
         .replace(/\bWhatsApp\b/gi, 'واتساب')
         .replace(/\bInstagram\b/gi, 'إنستغرام')
         .replace(/\bFacebook\b/gi, 'فيسبوك')
         .replace(/\bMessenger\b/gi, 'ماسنجر')
         .replace(/\bGoogle Meet\b/gi, 'جوجل ميت')
         .replace(/\bGoogle Calendar\b/gi, 'تقويم جوجل');

    // 3. Natural Spoken Clock Times (e.g. 10:00 -> الساعة العاشرة، 14:30 -> الساعة الثانية والنصف)
    const hourNames = {
      0: 'الثانية عشرة منتصف الليل', 1: 'الواحدة', 2: 'الثانية', 3: 'الثالثة', 4: 'الرابعة',
      5: 'الخامسة', 6: 'السادسة', 7: 'السابعة', 8: 'الثامنة', 9: 'التاسعة', 10: 'العاشرة',
      11: 'الحادية عشرة', 12: 'الثانية عشرة ظهراً', 13: 'الواحدة ظهراً', 14: 'الثانية ظهراً',
      15: 'الثالثة عصراً', 16: 'الرابعة عصراً', 17: 'الخامسة مساءً', 18: 'السادسة مساءً',
      19: 'السابعة مساءً', 20: 'الثامنة مساءً', 21: 'التاسعة مساءً', 22: 'العاشرة مساءً', 23: 'الحادية عشرة ليلاً'
    };
    s = s.replace(/(?:الساعة\s+)?\b([012]?\d):00\b/g, (_, h) => {
      const num = parseInt(h, 10);
      return hourNames[num] ? `الساعة ${hourNames[num]}` : `${h}:00`;
    });
    s = s.replace(/(?:الساعة\s+)?\b([012]?\d):30\b/g, (_, h) => {
      const num = parseInt(h, 10);
      return hourNames[num] ? `الساعة ${hourNames[num]} والنصف` : `${h}:30`;
    });

    // 4. Clean symbols and formatting
    s = s.replace(/https?:\/\/\S+/g, '')
         .replace(/[*_#`>|~]/g, '')
         .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
         .replace(/\s+/g, ' ')
         .trim();

    return s;
  }

  /** Text the phone can read aloud: no links, emoji or markdown. */
  speakable(text) {
    const raw = String(text || '')
      .replace(/رابط\s*(?:ال)?اجتماع\s*:\s*https?:\/\/\S+/gi, 'رابط الاجتماع رح يوصلك بالشات.')
      .replace(/Meeting\s*link\s*:\s*https?:\/\/\S+/gi, 'The meeting link will be sent in chat.')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[*_#`>|]/g, '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);
    return this.phoneticArabic(raw);
  }

  /** Safely parse LLM JSON turn output without ever leaking code fences or preambles like "Here is the JSON requested". */
  parseTurnResponse(raw) {
    const pickSay = (obj) => {
      if (!obj || typeof obj !== 'object') return null;
      const item = Array.isArray(obj) ? obj[0] : obj;
      if (!item || typeof item !== 'object') return null;
      const val = item.say ?? item.reply_text ?? item.reply ?? item.text ?? item.message ?? item.response ?? item.answer;
      return typeof val === 'string' ? { ...item, say: val } : item;
    };
    const stripped = String(raw || '').replace(/```(?:json)?/gi, '').trim();
    if (!stripped) return { say: '' };
    try {
      const normalized = pickSay(JSON.parse(stripped));
      if (normalized) return normalized;
    } catch { /* try extracting embedded object */ }

    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const normalized = pickSay(JSON.parse(stripped.slice(firstBrace, lastBrace + 1)));
        if (normalized) return normalized;
      } catch { /* fall through to regex recovery */ }
    }

    const sayMatch = stripped.match(/"(?:say|reply_text|reply|text|message|response|answer)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);
    if (sayMatch) {
      return { say: sayMatch[1].replace(/\\"/g, '"').replace(/\\n/g, ' ') };
    }

    const looksLikeJsonLeak = /(?:here\s+is\s+(?:the\s+)?json|\brequested\b|^\s*json\b|\{|"say"\s*:|"tool"\s*:)/i.test(stripped);
    return { say: looksLikeJsonLeak ? '' : stripped.slice(0, 400) };
  }

  /** Wrap raw 16-bit PCM mono 24kHz chunks in a standard RIFF WAV header when upstream returns headerless PCM. */
  ensureWavBuffer(buf, sampleRate = 24000) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) return buf;
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF') return buf;
    const hdr = Buffer.alloc(44);
    hdr.write('RIFF', 0);
    hdr.writeUInt32LE(36 + buf.length, 4);
    hdr.write('WAVE', 8);
    hdr.write('fmt ', 12);
    hdr.writeUInt32LE(16, 16);
    hdr.writeUInt16LE(1, 20);
    hdr.writeUInt16LE(1, 22);
    hdr.writeUInt32LE(sampleRate, 24);
    hdr.writeUInt32LE(sampleRate * 2, 28);
    hdr.writeUInt16LE(2, 32);
    hdr.writeUInt16LE(16, 34);
    hdr.write('data', 36);
    hdr.writeUInt32LE(buf.length, 40);
    return Buffer.concat([hdr, buf]);
  }

  /** Server-side natural Arabic & English speech synthesis via OpenAI TTS or OpenRouter Speech APIs (with bounded LRU cache). */
  async synthesizeSpeech(text, voice = 'alloy') {
    const clean = this.phoneticArabic(this.speakable(text));
    if (!clean) return null;
    this._ttsCache ||= new Map();
    const cacheKey = `${String(voice || 'alloy').toLowerCase()}:${clean}`;
    const cached = this._ttsCache.get(cacheKey);
    if (cached) return cached;
    const storeCache = (result) => {
      if (this._ttsCache.size >= 30) this._ttsCache.delete(this._ttsCache.keys().next().value);
      this._ttsCache.set(cacheKey, result);
      return result;
    };

    const openaiKey = this.apiKey();
    if (openaiKey) {
      const VALID_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'];
      const chosenVoice = VALID_VOICES.includes(String(voice || '').toLowerCase()) ? String(voice).toLowerCase() : 'alloy';
      try {
        const res = await axios.post('https://api.openai.com/v1/audio/speech', {
          model: 'tts-1',
          voice: chosenVoice,
          input: clean,
          speed: 1.05
        }, {
          headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
          responseType: 'arraybuffer',
          timeout: 8000
        });
        const buf = Buffer.from(res.data);
        if (buf.length > 100) return storeCache({ buffer: buf, contentType: 'audio/mpeg' });
      } catch (e) {
        console.warn('[Call] OpenAI TTS synthesis failed:', e.message);
      }
    }

    const orKey = this.openRouterKey();
    if (orKey) {
      const femaleVoice = /nova|shimmer|coral|sarah|alice|kore|ara/i.test(String(voice || ''));
      const candidates = [
        { model: 'google/gemini-3.8-flash-lite-tts', voice: femaleVoice ? 'Kore' : 'Orus', format: 'wav', contentType: 'audio/wav' },
        { model: 'google/gemini-2.5-flash-tts', voice: femaleVoice ? 'Kore' : 'Orus', format: 'wav', contentType: 'audio/wav' },
        { model: 'elevenlabs/eleven-v4-turbo', voice: femaleVoice ? 'sarah' : 'george', format: 'mp3', contentType: 'audio/mpeg' },
        { model: 'x-ai/grok-voice-tts-1.0', voice: femaleVoice ? 'ara' : 'rex', format: 'mp3', contentType: 'audio/mpeg' }
      ];
      for (const c of candidates) {
        try {
          const res = await axios.post('https://openrouter.ai/api/v1/audio/speech', {
            model: c.model,
            voice: c.voice,
            input: clean,
            response_format: c.format
          }, {
            headers: { Authorization: `Bearer ${orKey}`, 'Content-Type': 'application/json' },
            responseType: 'arraybuffer',
            timeout: 8000
          });
          const headerCt = String(res.headers?.['content-type'] || '').toLowerCase();
          if (headerCt.includes('application/json') || headerCt.includes('text/html')) continue;
          const rawData = res.data;
          let buf = Buffer.isBuffer(rawData) ? rawData : (rawData instanceof ArrayBuffer || ArrayBuffer.isView(rawData) ? Buffer.from(rawData) : null);
          if (!buf || buf.length < 120 || buf[0] === 0x7b || buf[0] === 0x3c) continue;
          if (c.format === 'wav') buf = this.ensureWavBuffer(buf);
          const contentType = buf.subarray(0, 4).toString('ascii') === 'RIFF' ? 'audio/wav' : c.contentType;
          return storeCache({ buffer: buf, contentType });
        } catch (e) {
          const rawErr = e.response?.data;
          const errMsg = Buffer.isBuffer(rawErr) || rawErr instanceof ArrayBuffer || ArrayBuffer.isView(rawErr)
            ? Buffer.from(rawErr).toString('utf8').slice(0, 160)
            : (rawErr && typeof rawErr === 'object' ? JSON.stringify(rawErr).slice(0, 160) : String(rawErr || e.message));
          console.warn(`[Call] OpenRouter TTS (${c.model}) failed:`, errMsg);
        }
      }
    }

    return null;
  }

  async startOpenAi(session, conv, lang, cfg) {
    const models = [...new Set([cfg.model, ...FALLBACK_MODELS].filter(Boolean))];
    let lastErr;
    for (const model of models) {
      try {
        const res = await axios.post('https://api.openai.com/v1/realtime/client_secrets', {
          expires_after: { anchor: 'created_at', seconds: 600 },
          session: {
            type: 'realtime',
            model,
            instructions: this.instructions(session, conv, lang),
            audio: {
              input: {
                transcription: { model: 'whisper-1' },
                turn_detection: { type: 'semantic_vad', eagerness: 'low' },
                noise_reduction: { type: 'near_field' }
              },
              output: { voice: cfg.voice || 'marin' }
            },
            tools: this.tools(),
            tool_choice: 'auto'
          }
        }, { headers: { Authorization: `Bearer ${this.apiKey()}`, 'Content-Type': 'application/json' }, timeout: 20000 });
        Object.assign(session, {
          status: 'in_progress', starts: (session.starts || 0) + 1, model,
          started_at: session.started_at || new Date().toISOString(), last_activity_at: new Date().toISOString()
        });
        this.save(session);
        if (!conv.ai_call_status || conv.ai_call_status === 'offered') storageService.saveConversation({ id: conv.id, ai_call_status: 'in_progress' });
        return { key: res.data.value, expires_at: res.data.expires_at, model, max_minutes: cfg.max_minutes };
      } catch (e) {
        lastErr = e;
        const msg = e.response?.data?.error?.message || e.message;
        console.warn(`[Call] realtime key with ${model} failed: ${msg}`);
        if (!/model/i.test(msg)) break; // only a bad model name is worth another try
      }
    }
    throw Object.assign(new Error(lastErr?.response?.data?.error?.message || lastErr?.message || 'failed'), { code: 'openai' });
  }

  addTranscript(token, lines = []) {
    const s = this.get(token);
    if (!s || s.status === 'completed') return null;
    const have = new Set(s.transcript.map(l => l.id));
    for (const l of (Array.isArray(lines) ? lines : []).slice(0, 50)) {
      const text = String(l?.text || '').trim().slice(0, 4000);
      const role = l?.role === 'assistant' ? 'assistant' : 'customer';
      const id = String(l?.id || crypto.randomUUID()).slice(0, 80);
      if (!text || have.has(id)) continue;
      have.add(id);
      const speechReview = role === 'customer' ? normalizeSpeechReview(text, l?.speech_review, s.mode) : null;
      const offeredSlots = role === 'assistant' && Array.isArray(l?.offered_slots)
        ? l.offered_slots.filter(start => (s.free_slots || []).some(slot => slot.start === start)).slice(0, 6)
        : [];
      s.transcript.push({
        id, role, text, at: new Date().toISOString(),
        ...(speechReview ? { speech_review: speechReview } : {}),
        ...(offeredSlots.length ? { offered_slots: offeredSlots, offered_slot_text: String(l.offered_slot_text || text).slice(0, 600) } : {})
      });
    }
    s.last_activity_at = new Date().toISOString();
    return this.save(s);
  }

  /** Tools the voice AI calls during the conversation. */
  async tool(token, name, args = {}) {
    const { session, error } = this.usable(token);
    if (error) return { error };
    const cal = require('./calendarService');
    const conv = storageService.getConversationById(session.conversation_id) || {};
    session.last_activity_at = new Date().toISOString();
    if (session.mock_calendar) return this.mockTool(session, conv, name, args);
    if (name === 'get_free_times') {
      if (!cal.isActive()) return { available: false, note: 'Calendar is not connected. Tell the customer the engineer will contact them to fix a time.' };
      const qualification = await this.checkBookingQualification(session, conv);
      if (!qualification.qualified) {
        this.save(session);
        return {
          available: false,
          qualification_required: true,
          note: 'No engineer times were shown. Continue the conversation politely and clarify the customer\'s real business, the problem they need solved, whether they can decide or represent the decision maker, and whether they clearly intend to start or meet the engineer. Curiosity or uncertainty is not qualification. Do not claim a meeting is available or booked.'
        };
      }
      const slots = await cal.suggestions(6).catch(() => []);
      session.free_times_checked_at = new Date().toISOString();
      session.free_slots = slots.map(d => ({ start: this.localKey(d, cal), label_ar: cal.label(d, 'ar'), label_en: cal.label(d, 'en') }));
      this.save(session);
      return {
        available: slots.length > 0,
        timezone: cal.getConfig().timezone,
        slots: session.free_slots,
        note: 'Offer two or three exact times from this list and wait for the customer to select one before booking. Do not invent, combine, or substitute times.'
      };
    }
    if (name === 'book_engineer_meeting') {
      if (!cal.isActive()) return { booked: false, note: 'Calendar is not connected. Tell the customer the engineer will contact them.' };
      if (!session.free_times_checked_at || !Array.isArray(session.free_slots) || !session.free_slots.length) {
        return { booked: false, note: 'Not booked. First verify the customer is qualified, then call get_free_times, offer two or three returned times, and wait for the customer to select one.' };
      }
      const start = String(args.start || '').trim();
      if (!session.free_slots.some(slot => slot.start === start)) {
        return { booked: false, note: 'Not booked. The requested time is not one of the exact times returned from Google Calendar. Offer only a returned free time.' };
      }
      if (!this.customerConfirmedOfferedSlot(session, start, cal)) {
        return { booked: false, note: 'Not booked. The customer has not clearly selected that exact time after you offered it. State two or three exact free times and ask which one suits them.' };
      }
      const qualification = await this.checkBookingQualification(session, conv);
      if (!qualification.qualified) {
        this.save(session);
        return {
          booked: false,
          qualification_required: true,
          note: 'Not booked: the customer is not yet verified as a hot, qualified lead. Continue discovery; clarify business, problem, decision authority, and clear intent. Do not pressure or promise an appointment.'
        };
      }
      const said = session.transcript.filter(l => l.role === 'customer').slice(-4).map(l => l.text).join(' ');
      const lang = said ? require('./aiService').detectLanguage(said) : 'ar';
      const r = await cal.book({ start, conv, lang });
      if (r.ok) {
        storageService.saveConversation({ id: conv.id, ...r.appointment, consultation_booked: true, consultation_requested: true });
        session.appointment = r.appointment;
      }
      this.save(session);
      return { booked: !!r.ok, message: r.reply };
    }
    if (name === 'end_call') {
      session.ending = true;
      this.save(session);
      return { ok: true };
    }
    return { error: 'unknown tool' };
  }

  /**
   * Rehearsals only (never real customers): a simulated calendar with three fixed free times,
   * so the conversation flow (ask → read times → offer → wait → book that exact time) can be checked
   * when Google Calendar is not connected. Nothing is written to any real calendar.
   */
  async mockTool(session, conv, name, args) {
    const cal = require('./calendarService');
    const timezone = cal.getConfig().timezone;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86400000));
    const slots = ['10:00', '12:00', '16:00'].map(t => `${day} ${t}`);
    if (name === 'get_free_times') {
      const qualification = await this.checkBookingQualification(session, conv);
      if (!qualification.qualified) {
        return {
          available: false,
          qualification_required: true,
          note: 'No engineer times were shown. Continue discovery until a real business, relevant problem, decision authority, and clear intent are established.'
        };
      }
      session.free_times_checked_at = new Date().toISOString();
      session.free_slots = slots.map(start => ({ start, label_ar: `بكرا الساعة ${start.slice(11)}`, label_en: `tomorrow at ${start.slice(11)}` }));
      this.save(session);
      return { available: true, timezone, slots: session.free_slots };
    }
    if (name === 'book_engineer_meeting') {
      if (!session.free_times_checked_at || !Array.isArray(session.free_slots) || !session.free_slots.length) return { booked: false, note: 'Not booked. First qualify the customer, call get_free_times, offer two or three of those times, and wait until the customer clearly agrees to one.' };
      const start = String(args.start || '').trim();
      if (!session.free_slots.some(slot => slot.start === start)) return { booked: false, note: `${start} is not one of the offered free times. Offer a returned time.` };
      const cal = require('./calendarService');
      if (!this.customerConfirmedOfferedSlot(session, start, cal)) return { booked: false, note: 'Not booked. The customer has not clearly selected that exact offered time.' };
      const qualification = await this.checkBookingQualification(session, conv);
      if (!qualification.qualified) return { booked: false, qualification_required: true, note: 'Not booked: the customer is not verified as qualified.' };
      const at = cal._zoned(start.slice(0, 10), Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)), timezone);
      const appointment = { appointment_at: at.toISOString(), appointment_label: `${cal.label(at, 'ar')} (تجريبي)`, appointment_link: 'https://meet.google.com/rehearsal-only', appointment_event_id: 'rehearsal' };
      storageService.saveConversation({ id: conv.id, ...appointment, consultation_booked: true });
      session.appointment = appointment;
      this.save(session);
      return { booked: true, message: `Booked ${start}. The meeting link will be sent in the chat.` };
    }
    if (name === 'end_call') { session.ending = true; this.save(session); return { ok: true }; }
    return { error: 'unknown tool' };
  }

  localKey(date, cal) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: cal.getConfig().timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(date).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
    return `${p.year}-${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}`;
  }

  /**
   * The call ended: analyse everything the customer said, save it everywhere, tell the team,
   * and send the customer a written summary. Safe to call more than once.
   */
  async finish(token, { reason = 'ended' } = {}) {
    const s = this.get(token);
    if (!s || s.status === 'completed' || s.status === 'analyzing') return s;
    if (!s.transcript.length) {
      // Opened but nobody spoke: keep the link usable.
      if (s.status === 'in_progress') { s.status = 'offered'; this.save(s); }
      return s;
    }
    s.speech_review = this.buildSpeechReview(s);
    s.status = 'analyzing';
    s.ended_at = new Date().toISOString();
    s.end_reason = reason;
    s.duration_sec = s.started_at ? Math.round((Date.now() - new Date(s.started_at).getTime()) / 1000) : null;
    this.save(s);

    const conv = storageService.getConversationById(s.conversation_id);
    const fingerprint = this.customerTranscriptFingerprint(s);
    let analysis = s.booking_qualification?.fingerprint === fingerprint ? s.booking_qualification.analysis : null;
    try { if (!analysis) analysis = await this.analyze(s, conv || {}); } catch (e) { console.error('[Call] analysis failed:', e.message); }
    s.analysis = analysis;
    s.status = 'completed';
    this.save(s);
    if (conv) await this.apply(conv, s, analysis);
    return s;
  }

  buildSpeechReview(session) {
    const customerLines = (session?.transcript || []).filter(line => line.role === 'customer');
    const measured = customerLines.map(line => line.speech_review).filter(Boolean);
    const paceRows = measured.filter(row => Number.isFinite(row.estimated_wpm) && row.speech_duration_ms > 0 && row.word_count > 0);
    const totalWords = paceRows.reduce((sum, row) => sum + row.word_count, 0);
    const totalDuration = paceRows.reduce((sum, row) => sum + row.speech_duration_ms, 0);
    const confidenceRows = measured.filter(row => Number.isFinite(row.asr_confidence) && row.confidence_samples > 0);
    const confidenceSamples = confidenceRows.reduce((sum, row) => sum + row.confidence_samples, 0);
    const confidenceTotal = confidenceRows.reduce((sum, row) => sum + row.asr_confidence * row.confidence_samples, 0);
    return {
      version: 1,
      mode: ['browser', 'realtime'].includes(session?.mode) ? session.mode : 'unknown',
      customer_utterances: customerLines.length,
      measured_utterances: paceRows.length,
      measured_words: totalWords,
      speech_active_seconds: totalDuration ? Math.round(totalDuration / 100) / 10 : null,
      estimated_wpm: totalDuration && totalWords ? Math.round(totalWords * 60000 / totalDuration) : null,
      transcription_confidence_percent: confidenceSamples ? Math.round(confidenceTotal / confidenceSamples * 100) : null,
      confidence_samples: confidenceSamples,
      pronunciation_assessment_available: false
    };
  }

  async analyze(session, conv) {
    const ai = require('./aiService');
    const transcript = session.transcript.map(l => `${l.role === 'assistant' ? 'المساعد' : 'العميل'}: ${l.text}`).join('\n').slice(0, 60000);
    const out = await ai.callJson(
      'أنت محلل مبيعات دقيق. تستخرج من نص مكالمة مبيعات كل معلومة قالها العميل فعلاً، بدون أي تخمين. أي معلومة لم تُذكر اتركها فارغة "".',
      `نص المكالمة الصوتية مع العميل:
${transcript}

بيانات معروفة سابقاً: الاسم ${conv.customer_name || '-'}، النشاط ${conv.business_type || '-'}، الطلب ${conv.customer_requests || '-'}.
حالة الحجز من النظام (هي الحقيقة، وليس كلام المكالمة): ${session.appointment?.appointment_label ? `تم حجز اجتماع مع المهندس: ${session.appointment.appointment_label}` : 'لم يُحجز أي اجتماع في التقويم'}.

الحكم على الشراء (بناءً على كلام العميل فقط):
- buying_probability: رقم من 0 إلى 100 يقدّر احتمال أن يشتري فعلاً.
- qualified = true فقط إذا اجتمعت كلها: عنده نشاط تجاري حقيقي، وعنده مشكلة نحلها، وعنده نية واضحة للبدء أو للاجتماع مع المهندس، وهو صاحب القرار أو يمثّله. غير ذلك false (مثلاً طالب، فضول، بدون شركة، بدون نية، رفض واضح).
- decision_maker: صفة المتحدث بالقرار كما ذكرها؛ إذا أكد أنه المالك أو صاحب القرار أو أن العمل له وحده أو القرار بيده اكتب بوضوح: "نعم، هو المالك وصاحب القرار"، وإذا قال إن القرار ليس بيده أو يحتاج موافقة غيره اكتب بوضوح: "لا، ليس صاحب القرار"، وإلا اتركه "".
- classification: Hot (جاهز ونيته واضحة)، Warm (مهتم لكن متردد أو ينقصه شيء)، Cold (غير مهتم أو غير مناسب).
- next_step: ما تم الاتفاق عليه فعلاً بالمكالمة (اجتماع محجوز؟ تواصل الفريق؟ لا شيء؟).
- أي حقل لم يذكره العميل اتركه "" ولا تكتب نصاً من عندك.

أعد JSON فقط بهذه المفاتيح (قيم نصية عربية مختصرة، والأرقام كما قالها العميل):
customer_name, company_name, job_title, location, business_type, team_size, monthly_volume, channels_used, current_tools, identified_problem, goals, customer_requests, budget, timeline, decision_maker, objections, customer_email, customer_phone, proposed_solution, buying_probability (رقم), classification (Hot أو Warm أو Cold), qualified (true أو false), summary (ملخص المكالمة في 3-5 جمل), next_step, sentiment (positive أو neutral أو negative).`
    );
    if (!out) return null;
    const clean = {};
    for (const [k, v] of Object.entries(out)) clean[k] = typeof v === 'string' ? v.trim().slice(0, 1500) : v;
    clean.buying_probability = Math.max(0, Math.min(100, Number(clean.buying_probability) || 0));
    if (!['Hot', 'Warm', 'Cold'].includes(clean.classification)) clean.classification = clean.buying_probability >= 70 ? 'Hot' : clean.buying_probability >= 40 ? 'Warm' : 'Cold';
    // The three signals must agree, otherwise the safe answer wins (no false "ready to buy").
    if (!clean.buying_probability) clean.buying_probability = { Hot: 80, Warm: 50, Cold: 15 }[clean.classification];
    clean.qualified = this.isQualifiedForEngineer(clean, session, conv);
    if (!clean.qualified && clean.classification === 'Hot') {
      clean.classification = 'Warm';
      clean.buying_probability = Math.min(clean.buying_probability, 69);
    }
    // "Meeting booked" only when the calendar really has it.
    const booked = !!session.appointment?.appointment_label;
    const saysBooked = /محجوز|تم (ال)?حجز|حجزنا|booked/i.test(`${clean.next_step || ''} ${clean.summary || ''}`);
    if (!booked && saysBooked) {
      clean.next_step = clean.qualified ? 'تواصل الفريق مع العميل لتحديد موعد الاجتماع مع المهندس (لم يُحجز موعد في التقويم)' : 'لا يوجد موعد محجوز';
      clean.summary = String(clean.summary || '').replace(/[^.]*?(تم (ال)?اتفاق على حجز|تم (ال)?حجز|محجوز)[^.]*\.?/g, '').trim();
    }
    return clean;
  }

  isQualifiedForEngineer(analysis, session, conv = {}) {
    if (!(analysis?.qualified === true || analysis?.qualified === 'true')) return false;
    if (analysis.classification !== 'Hot' || Number(analysis.buying_probability) < 70) return false;
    const present = (value) => !!String(value || '').trim() && !/^(غير معروف|غير محدد|لا يوجد|unknown|n\/a|-)$/i.test(String(value).trim());
    const business = present(analysis.business_type) || present(conv.business_type);
    const problem = present(analysis.identified_problem) || present(conv.identified_problem);
    const decision = String(analysis.decision_maker || conv.decision_maker || '').trim();
    const negDecision = /(?:^|[^\p{L}\p{N}])(?:مش|ليس|لست|ما\s+بعرف|لا(?![\p{L}])|مو\s*صاحب|غير\s*(?:صاحب|مخول|مفوّض|مفوض|مسؤول|مالك)|not\s+(?:the\s+)?decision|not\s+(?:the\s+)?owner|not\s+authorized)(?:$|[^\p{L}\p{N}])/iu;
    const posDecision = /(?:نعم|أكيد|اكيد|ايوه|أيوه|أنا|انا|المالك|مالك|صاحب|مدير|مؤسس|شريك|مفوّض|مفوض|مسؤول|صلاحية|قرار|له\s+وحده|لي\s+وحدي|متجره|شركته|محله|عيادته|بنفسي|بنفسه|وحدي|وحده|بيده|يملك|يدير|أدير|yes|owner|founder|director|partner|authorized|decision\s*maker)/i;
    const decisionClear = present(decision) && !negDecision.test(decision) && posDecision.test(decision);

    const transcript = Array.isArray(session?.transcript) ? session.transcript : [];
    const customerWords = transcript.filter(line => line.role === 'customer').map(line => line.text).join(' ');
    const explicitIntent = /(جاهز|جاهزة|مستعد|مستعدة|(?:بدي|بدنا|أريد|اريد|حاب(?:ب|ة)?|ناوي|أبغى|ممكن|خلينا|يلا).{0,32}(?:أحجز|احجز|حجز|موعد|استشارة|اجتماع|أبدأ|ابدا|نبدأ|نبدئ|نبلش|أبلش|نشتري|أشتري|نطبق|نشتغل|أتفق|نتفق|أكلم|أحكي|أتواصل)|(?:أحجز|احجز|ثبت|رتب|حدد|نثبت|نحدد|نحجز).{0,24}(?:لي|لك)?\s*(?:موعد|استشارة|اجتماع|الموعد|مع\s*المهندس)|استشارة\s*(?:مجانية\s*)?(?:مع\s*)?(?:ال)?مهندس|اجتماع\s*(?:مع\s*)?(?:ال)?مهندس|موعد\s*(?:مع\s*)?(?:ال)?مهندس|(?:أحكي|أكلم|أتكلم|أتحدث|أتواصل|احكي|اكلم|اتواصل)\s*(?:مع\s*)?(?:ال)?مهندس|شو\s*المواعيد|المواعيد\s*المتاحة|ready to (?:start|buy|book|meet)|want to (?:start|buy|book|meet)|let'?s (?:start|book)|schedule (?:a )?(?:meeting|consultation)|book (?:a )?(?:meeting|consultation)|yes.{0,20}(?:meeting|consultation|start))/i.test(customerWords);
    const agreedToOffer = transcript.some((line, idx) => line.role === 'customer'
      && /(?:^|\s)(?:نعم|اه|آه|أه|ايوه|أيوه|أكيد|اكيد|موافق|موافقة|تمام|طيب|ماشي|يلا|اتفقنا|متفقين|بكل تأكيد|yes|sure|ok|okay)(?:\s|[.!،؟]|$)/i.test(line.text)
      && transcript.slice(Math.max(0, idx - 2), idx).some(prev => prev.role === 'assistant' && /(?:نحجز|تحب.*موعد|استشارة|نرتب|أرتب|المهندس|المواعيد)/i.test(prev.text)));
    const clearIntent = explicitIntent || agreedToOffer;
    return business && problem && decisionClear && clearIntent;
  }

  customerTranscriptFingerprint(session) {
    const text = (session?.transcript || []).filter(line => line.role === 'customer').map(line => line.text).join('\n');
    return crypto.createHash('sha256').update(text).digest('hex');
  }

  async checkBookingQualification(session, conv) {
    const fingerprint = this.customerTranscriptFingerprint(session);
    const cached = session.booking_qualification;
    if (cached?.fingerprint === fingerprint && cached.analysis) {
      return { qualified: cached.qualified === true && cached.analysis.qualified === true, analysis: cached.analysis };
    }
    let analysis = null;
    try { analysis = await this.analyze(session, conv); } catch (e) { console.warn('[Call] booking qualification failed:', e.message); }
    const qualified = !!analysis?.qualified && this.isQualifiedForEngineer(analysis, session, conv);
    session.booking_qualification = {
      fingerprint,
      checked_at: new Date().toISOString(),
      qualified,
      analysis: analysis || null
    };
    this.save(session);
    return { qualified, analysis };
  }

  async tryAutoConfirmSlot(token, used) {
    const cur = this.get(token);
    if (!cur || cur.appointment || !Array.isArray(cur.free_slots) || !cur.free_slots.length) return null;
    const cal = require('./calendarService');
    const picked = this.findConfirmedOfferedSlot(cur, cal);
    if (!picked) return null;
    const bookedRes = await this.tool(token, 'book_engineer_meeting', { start: picked });
    used.push({ tool: 'book_engineer_meeting', args: { start: picked }, result: bookedRes });
    return bookedRes?.booked && bookedRes?.message ? this.speakable(bookedRes.message) : null;
  }

  findConfirmedOfferedSlot(session, cal) {
    const transcript = session?.transcript || [];
    const freeSlots = Array.isArray(session?.free_slots) ? session.free_slots : [];
    if (!freeSlots.length) return null;
    for (let i = transcript.length - 1; i >= 0; i--) {
      const line = transcript[i];
      if (line.role !== 'assistant') continue;
      const offered = line.offered_slots?.length ? line.offered_slots : cal.offeredIn(line.text);
      if (!offered.length) continue;
      const customerReplies = transcript.slice(i + 1).filter(item => item.role === 'customer');
      if (!customerReplies.length) return null;
      const offerText = line.offered_slot_text || line.text;
      const direct = cal.choiceFrom(customerReplies.at(-1).text, offerText);
      if (direct && freeSlots.some(slot => slot.start === direct)) return direct;
      if (customerReplies.length >= 2) {
        const joined = customerReplies.slice(-2).map(x => x.text).join(' ');
        const combined = cal.choiceFrom(joined, offerText);
        if (combined && freeSlots.some(slot => slot.start === combined)) return combined;
      }
      return null;
    }
    return null;
  }

  customerConfirmedOfferedSlot(session, start, cal) {
    const transcript = session?.transcript || [];
    if (!(session?.free_slots || []).some(slot => slot.start === start)) return false;
    for (let i = transcript.length - 1; i >= 0; i--) {
      const line = transcript[i];
      if (line.role !== 'assistant' || !(line.offered_slots?.includes(start) || cal.offeredIn(line.text).includes(start))) continue;
      const customerReplies = transcript.slice(i + 1).filter(item => item.role === 'customer');
      if (!customerReplies.length) return false;
      const offerText = line.offered_slot_text || line.text;
      if (cal.choiceFrom(customerReplies.at(-1).text, offerText) === start) return true;
      if (customerReplies.length >= 2) {
        return cal.choiceFrom(customerReplies.slice(-2).map(x => x.text).join(' '), offerText) === start;
      }
      return false;
    }
    return false;
  }

  offeredSlotsIn(text, slots = []) {
    if (!Array.isArray(slots) || !slots.length) return [];
    const offered = require('./calendarService').offeredIn(String(text || ''));
    return slots.filter(slot => offered.includes(slot.start)).map(slot => slot.start).slice(0, 6);
  }

  async apply(conv, s, a) {
    const crm = require('./crmService');
    const supabase = require('./supabaseService');
    const keep = (v, old) => (v !== null && v !== undefined && String(v).trim() !== '' ? v : old);
    const fresh = storageService.getConversationById(conv.id) || conv;
    const patch = {
      id: conv.id,
      ai_call_status: 'completed',
      ai_call_at: s.started_at || s.created_at,
      ai_call_duration_sec: s.duration_sec,
      ai_call_token: s.token,
      ai_call_qualified: a ? !!a.qualified : null,
      ai_call_summary: a?.summary || '',
      ai_call_next_step: a?.next_step || '',
      ai_call_sentiment: a?.sentiment || '',
      ai_call_speech_review: s.speech_review || this.buildSpeechReview(s)
    };
    if (a) {
      for (const f of [...PROFILE_FIELDS, 'identified_problem', 'customer_requests', 'objections', 'proposed_solution']) patch[f] = keep(a[f], fresh[f]);
      if (a.customer_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.customer_email)) patch.customer_email = keep(fresh.customer_email, a.customer_email);
      if (a.customer_phone && !fresh.customer_phone) patch.customer_phone = a.customer_phone;
      if (a.customer_name && (!fresh.customer_name || /عميل|مستخدم|متابع/.test(fresh.customer_name))) patch.customer_name = a.customer_name;
      patch.customer_summary = [fresh.customer_summary, `مكالمة الـ AI: ${a.summary || ''}`].filter(Boolean).join('\n').slice(-3000);
      patch.interest_score = Math.max(Number(fresh.interest_score) || 0, a.buying_probability);
      patch.classification = a.classification;
      if (a.qualified && !['handed_off', 'deal_closing'].includes(fresh.lead_stage)) patch.lead_stage = 'qualified';
    }
    const updated = storageService.saveConversation(patch);
    await supabase.saveConversation(updated).catch(() => {});

    // Ready to buy (or meeting booked) → the sales team takes it from here.
    const booked = !!(s.appointment || updated.appointment_at);
    if (!updated.handoff_at && (booked || a?.qualified)) {
      await crm.handoff(updated.id, booked ? `مكالمة الـ AI: مؤهل، وحُجز اجتماع المهندس ${updated.appointment_label || ''}` : 'مكالمة الـ AI: العميل مؤهل للشراء');
    } else {
      await crm.upsertLead(updated);
    }

    this.notifyTeam(updated, s, a);
    await this.sendSummary(updated, s, a);
  }

  notifyTeam(conv, s, a) {
    if (conv.channel === 'simulator_call') return; // rehearsal
    try {
      const telegram = require('./telegramService');
      if (!telegram.isConfigured()) return;
      const esc = (t) => String(t || '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
      telegram.sendMessage([
        `<b>انتهت مكالمة الـ AI</b> — ${esc(conv.customer_name || 'عميل')}`,
        a ? `${a.qualified ? 'مؤهل للشراء' : 'غير مؤهل حالياً'} — ${a.buying_probability}%` : 'تعذّر تحليل المكالمة',
        a?.summary ? esc(a.summary) : '',
        conv.appointment_label ? `اجتماع المهندس: ${esc(conv.appointment_label)}` : '',
        a?.next_step ? `الخطوة التالية: ${esc(a.next_step)}` : ''
      ].filter(Boolean).join('\n'), { type: 'ai_call' }).catch(() => {});
    } catch { /* optional */ }
  }

  /** The customer gets the outcome in writing on their own channel. */
  async sendSummary(conv, s, a) {
    const adapter = require('./schedulerService').getAdapter(conv);
    const en = require('./aiService').detectLanguage((s.transcript.find(l => l.role === 'customer') || {}).text || '') === 'en';
    const whenEn = s.appointment?.appointment_at ? require('./calendarService').label(new Date(s.appointment.appointment_at), 'en') : '';
    const lines = en
      ? ['Thank you for the call.', conv.appointment_label && s.appointment ? `Your meeting with our engineer: ${whenEn || s.appointment.appointment_label}${s.appointment.appointment_link ? `\nMeeting link: ${s.appointment.appointment_link}` : ''}` : (a?.qualified ? 'Our team will contact you shortly to arrange the next step.' : 'If you have any other question, just write here.')]
      : ['شكراً على وقتك بالمكالمة.', s.appointment ? `موعدك مع المهندس: ${s.appointment.appointment_label}${s.appointment.appointment_link ? `\nرابط الاجتماع: ${s.appointment.appointment_link}` : ''}` : (a?.qualified ? 'فريقنا رح يتواصل معك قريباً لترتيب الخطوة الجاية.' : 'إذا عندك أي سؤال ثاني، اكتبلي هون.')];
    const text = lines.join('\n');
    let res = { ok: false, simulated: !adapter };
    if (adapter && (!adapter.isReady || adapter.isReady())) {
      try { res = (await adapter.send(conv, text, {})) || { ok: false }; } catch (e) { console.error('[Call] summary send failed:', e.message); }
    }
    storageService.addMessage(conv.id, {
      sender: 'bot', content: text, media_type: 'text',
      delivery_status: res.ok ? 'sent' : (res.simulated ? 'simulated' : 'failed')
    });
  }

  /** After a redeploy with an empty disk, bring the calls back from Supabase. */
  async restore() {
    if (this._restored) return;
    this._restored = true;
    if (fs.existsSync(FILE)) return;
    try {
      const list = await require('./supabaseService').loadKv('ai_calls');
      if (Array.isArray(list) && list.length) write(list);
    } catch { /* nothing to restore */ }
  }

  /** Close calls that were left open (browser closed without saying goodbye). */
  async sweep() {
    await this.restore();
    const now = Date.now();
    for (const s of read()) {
      if (s.status === 'in_progress' && now - new Date(s.last_activity_at || s.updated_at).getTime() > IDLE_FINISH_MS) {
        await this.finish(s.token, { reason: 'idle' }).catch(e => console.error('[Call] sweep:', e.message));
      } else if (s.status === 'offered' && new Date(s.expires_at).getTime() < now) {
        s.status = 'expired';
        this.save(s);
      }
    }
  }
}

module.exports = new CallService();
module.exports.PROFILE_FIELDS = PROFILE_FIELDS;
