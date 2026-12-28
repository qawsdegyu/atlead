const axios = require('axios');
const fs = require('fs');
const knowledgeService = require('./knowledgeService');
const storageService = require('./storageService');
const calendarService = require('./calendarService');
const customerMemoryService = require('./customerMemoryService');

function normalizeArabic(text) {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[إأآ]/g, 'ا')
    .replace(/[ى]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u064B-\u065F\u0670]/g, '') // remove harakat
    .trim();
}

function customerDeferralIntent(text) {
  const t = normalizeArabic(text).replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  if (!t || /[?؟]/.test(t)) return null;
  // A direct request for our team to call is different from the customer saying
  // they will return; leave those requests to normal scheduling/handoff logic.
  if (/(?:تواصلوا? معي|اتصلوا? (?:فيي|بي|معي)|احكوا معي|دقوا علي|ذكروني|تابعوا معي|\bcall me\b|\bcontact me\b|\bfollow up with me\b|\bremind me\b)/i.test(t)) return null;
  const future = /(?:الاسبوع\s+(?:القادم|الجاي|المقبل)|بعد\s+اسبوع|بعدين|لاحقا|وقت\s+ثاني|مش\s+هسا|next week|later|another time|not now)/i.test(t);
  const willReturn = /(?:نتواصل(?:\s+معك|\s+معكم)?|نتصل(?:\s+فيك|\s+فيكم)?|نحكي\s+معك|بنتواصل|رح\s+(?:نتواصل|نتصل|نحكي|ارجع)|سوف\s+(?:نتواصل|نتصل|نحكي|ارجع)|اتواصل\s+معك|برجعلك|برجع\s+لك|نرجعلك|نرجع\s+نتواصل|we(?:'ll|\s+will)\s+(?:contact|reach\s+out|get\s+back|talk\s+to\s+you)|i(?:'ll|\s+will)\s+(?:contact|reach\s+out|get\s+back|talk\s+to\s+you))/i.test(t);
  if (future && willReturn) return 'later';
  if (/^(?:بعدين|لاحقا|مش\s+هسا|وقت\s+ثاني|later|not now)[.!\s]*$/i.test(t)) return 'later';
  if (/(?:بفكر|بدي\s+افكر|خليني\s+افكر|بنفكر|بدنا\s+نفكر|ندرس\s+الموضوع|نراجع\s+الموضوع|اخذ\s+وقت|خذ\s+وقت|let\s+me\s+think|need\s+time\s+to\s+think|we(?:'ll|\s+will)\s+think|we\s+need\s+to\s+think)/i.test(t)) return 'thinking';
  return null;
}

// The one reply for anything the approved information does not cover. It never
// sounds unsure and never invents an answer.
const UNKNOWN_REPLY = {
  ar: 'المهندس مهند رح يزودك بكل التفاصيل بخصوص هالنقطة.',
  en: 'Eng. Mohannad will give you all the details on this.'
};

// The voice call is required before a meeting only while it is switched on in Settings.
function meetingUnlocked(conversation) {
  if (!require('./callService').isRequired()) return true;
  return conversation?.ai_call_status === 'completed' && conversation?.ai_call_qualified === true;
}

function voiceQualificationRefusalIntent(conversation, text) {
  if (!require('./callService').isRequired()) return false;
  const t = normalizeArabic(text);
  const previousBot = [...(conversation?.messages || [])].reverse().find(m => m.sender === 'bot')?.content || '';
  const botOfferedQualification = /(?:مكالم|رابط\s+(?:المكالم|التأهيل)|التأهيل\s+الصوتي|voice\s+call|qualification)/i.test(previousBot);
  const pending = conversation?.ai_call_qualified !== true && (
    ['offered', 'in_progress'].includes(conversation?.ai_call_status) ||
    (conversation?.ai_call_status === 'completed' && conversation?.ai_call_qualified !== true) ||
    botOfferedQualification
  );
  if (!pending || !t) return false;
  const refusal = /(?:ما\s+(?:بدي|بدنا|اريد|ارغب)|مش\s+(?:بدي|حاب|حابب|راغب|مهتم)|مو\s+(?:حاب|حابب|راغب|مهتم)|لا\s+(?:اريد|ارغب|شكرا)|مش\s+مهتم|not\s+interested|(?:i\s+)?(?:do\s+not|don't|dont)\s+want|no\s+thanks|decline)/i.test(t);
  const topic = /(?:مكالم|اتصال\s*(?:صوت|تأهيل)|تأهيل|تاهيل|voice\s+call|qualification)/i.test(t);
  const briefDecline = /^(?:لا|لا\s+شكرا|شكرا|مش\s+مهتم|مش\s+حاب|no|no\s+thanks|not\s+interested)[\s!.,،؟?]*$/i.test(t);
  return (refusal && topic) || (botOfferedQualification && briefDecline);
}

// Detects which AI service a key belongs to from its prefix.
function detectKeyType(key) {
  const k = String(key || '').trim();
  if (!k) return null;
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-')) return 'openai';
  if (k.startsWith('AIza') || k.startsWith('AQ.')) return 'gemini';
  return 'unknown';
}

const PROVIDER_LABELS = {
  gemini: 'Google Gemini', openai: 'OpenAI', anthropic: 'Claude (Anthropic)',
  openrouter: 'OpenRouter', groq: 'Groq', unknown: 'غير معروف'
};

const OPENAI_COMPATIBLE = {
  openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o' },
  openrouter: { base: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5' },
  groq: { base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' }
};

const VOICE_FAILED_TEXT = 'رسالة صوتية (تعذّر تفريغها)';
const VOICE_MARKERS = [VOICE_FAILED_TEXT, '🎤 رسالة صوتية (تعذّر تفريغها)', '__VOICE_TRANSCRIPTION_FAILED__', 'رسالة صوتية من العميل'];
const VALID_LEAD_STAGES = new Set(['new', 'discovery', 'qualified', 'hot', 'deal_closing', 'handed_off']);
const VALID_CLASSIFICATIONS = new Set(['Cold', 'Warm', 'Hot']);
const MAX_AI_FIELD_LENGTH = 2000;

class AiService {
  get VOICE_FAILED_TEXT() { return VOICE_FAILED_TEXT; }

  /** 'en' when the message is mostly Latin letters, otherwise 'ar'. */
  detectLanguage(text) {
    const t = this.cleanVoiceMarker(String(text || '')).replace(/https?:\/\/\S+/g, '');
    const ar = (t.match(/[؀-ۿ]/g) || []).length;
    const en = (t.match(/[A-Za-z]/g) || []).length;
    return en > ar * 2 && en >= 3 ? 'en' : 'ar';
  }

  /** Customer names like "عميل محتمل" / "متابع" / simulator labels are not real names. */
  realName(name) {
    const n = String(name || '').trim();
    if (!n || /عميل|متابع|مستخدم|simulator|test|voice|image|customer|user/i.test(n)) return '';
    return n;
  }

  normalizeQuestion(text) {
    return normalizeArabic(String(text || ''))
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  findPreviouslyAnsweredFaq(conversation, text, faq = knowledgeService.findFaqAnswer(text)) {
    if (!faq) return null;
    const target = this.normalizeQuestion(faq.q);
    const messages = conversation.messages || [];
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].sender !== 'customer') continue;
      const previousFaq = knowledgeService.findFaqAnswer(messages[i].content || '');
      if (!previousFaq || this.normalizeQuestion(previousFaq.q) !== target) continue;
      for (let j = i + 1; j < messages.length && messages[j].sender !== 'customer'; j++) {
        if (messages[j].sender === 'bot' || messages[j].sender === 'agent') return faq;
      }
    }
    return null;
  }

  isStandaloneFaqMessage(text, faq) {
    let remainder = this.normalizeQuestion(text);
    for (const keyword of faq?.keywords || []) {
      const normalized = this.normalizeQuestion(keyword);
      if (normalized) remainder = remainder.replace(normalized, ' ');
    }
    const ignored = new Set(['ال', 'شو', 'ايش', 'ما', 'ماذا', 'من', 'هل', 'كم', 'بكم', 'كيف', 'وين', 'لو', 'سمحت', 'the', 'what', 'who', 'how', 'much', 'is', 'are', 'do', 'does']);
    const extraTokens = remainder.split(' ')
      .map(token => token.replace(/^ال(?=.{3,})/u, ''))
      .filter(token => token.length > 1 && !ignored.has(token));
    return extraTokens.length === 0;
  }

  isBusinessTypeQuestion(text) {
    return /(?:نوع|طبيعة|مجال)\s*(?:شغلكم?|عملكم?|نشاطكم?)|what\s+(?:kind|type)\s+of\s+(?:business|work)/i.test(String(text || ''));
  }

  isCompanyAgeQuestion(text) {
    const normalized = this.normalizeQuestion(text);
    const mentionsCompany = /(?:atlead|شركه|شركتكم|شركتنا|الشركه|company)/i.test(normalized);
    const asksAge = /(?:جديد|حديث|عمر|تاسس|تاسيس|متي بدات|من متي|founded|established|how old|since when)/i.test(normalized);
    return mentionsCompany && asksAge;
  }

  hasVerifiedCompanyFoundation() {
    const source = this.normalizeQuestion(knowledgeService.groundingText())
      .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
    const marker = /(?:تاسست|تاريخ تاسيس|سنه تاسيس|founded|established|incorporated|foundation year)/g;
    let match;
    while ((match = marker.exec(source))) {
      const context = source.slice(Math.max(0, match.index - 40), match.index + match[0].length + 100);
      if (/\b(?:19|20)\d{2}\b/.test(context)) return true;
    }
    return false;
  }

  finalQuestion(text, questionAt) {
    return String(text).slice(this.finalQuestionStart(text, questionAt), questionAt + 1).trim();
  }

  finalQuestionStart(text, questionAt) {
    const boundary = Math.max(
      String(text).lastIndexOf('.', questionAt),
      String(text).lastIndexOf('!', questionAt),
      String(text).lastIndexOf('\n', questionAt)
    );
    return boundary + 1;
  }

  avoidKnownBusinessQuestion(reply, conversation = {}) {
    if (!conversation.business_type) return String(reply || '');
    const text = String(reply || '');
    const questionAt = Math.max(text.lastIndexOf('؟'), text.lastIndexOf('?'));
    if (questionAt < 0 || !this.isBusinessTypeQuestion(this.finalQuestion(text, questionAt))) return text;
    const answer = text.slice(0, this.finalQuestionStart(text, questionAt)).replace(/[\s،,;:.!؟?]+$/g, '').trim();
    const followUp = 'شو التحدي الأكبر عندكم بمتابعة العملاء أو تحويلهم لمبيعات؟';
    return answer ? `${answer} ${followUp}` : followUp;
  }

  avoidAnsweredFormQuestion(reply, conversation = {}) {
    const text = String(reply || '');
    const facts = Object.entries(conversation.form_answers || {}).filter(([, value]) => String(value || '').trim());
    if (!facts.length) return text;
    const known = facts.map(([key]) => key.toLowerCase()).join(' ');
    const labels = conversation.form_answer_labels || {};
    const labelsEn = conversation.form_answer_labels_en || {};
    const groups = [
      [/business|industry|activity|نشاط|شغل|مجال/i, /نوع|طبيعة|مجال|نشاط|شغلك|تشتغل|what.*business|what.*work/i],
      [/inquir|lead|message|استفسار|عميل|رساله|رسائل|شهري|حجم/i, /كم|عدد|قديش|استفسار|رساله|رسائل|عميل.*محتمل|inquir|lead.*month|how many/i],
      [/challenge|problem|issue|تحدي|مشكله|عائق/i, /تحدي|مشكله|عائق|صعوبه|challenge|problem/i],
      [/tool|platform|current|ادوات|منصه|تستخدم/i, /ادوات|منصات|تستخدم|شو.*تستعمل|tools|platforms/i],
      [/goal|result|target|هدف|نتيجه|تطمح/i, /هدف|نتيجه|حاب.*توصل|تطمح|goal|result/i],
      [/phone|whatsapp|هاتف|واتساب|رقم/i, /رقم.*هاتف|رقم.*واتساب|phone number|whatsapp number/i],
      [/email|ايميل|بريد/i, /ايميل|بريد.*الكتروني|email/i]
    ];
    const isAnswered = question => {
      if (groups.some(([factPattern, questionPattern]) => factPattern.test(known) && questionPattern.test(question))) return true;
      const ignored = new Set(['what', 'your', 'the', 'and', 'for', 'are', 'you', 'شو', 'ايش', 'ما', 'ماذا', 'كم', 'هل', 'من', 'في', 'عن', 'مع', 'الذي', 'التي', 'اللي', 'الذي', 'بها', 'بهم', 'عندك', 'عندكم']);
      const tokens = value => this.normalizeQuestion(value).split(' ').map(token => token.replace(/^ال(?=.{3,})/u, '')).filter(token => token.length >= 3 && !ignored.has(token));
      const questionTokens = tokens(question);
      return facts.some(([key]) => {
        const candidates = [labels[key], labelsEn[key]].filter(Boolean);
        if (!candidates.length) candidates.push(key.replace(/[_-]+/g, ' '));
        return candidates.some(candidate => {
          const labelTokens = [...new Set(tokens(candidate))];
          if (!labelTokens.length) return false;
          const matched = labelTokens.filter(label => questionTokens.some(token => token === label || (Math.min(token.length, label.length) >= 5 && (token.startsWith(label.slice(0, 5)) || label.startsWith(token.slice(0, 5)))))).length;
          return matched >= Math.ceil(labelTokens.length * 0.6);
        });
      });
    };
    const questionAt = Math.max(text.lastIndexOf('؟'), text.lastIndexOf('?'));
    if (questionAt < 0) return text;
    const start = Math.max(this.finalQuestionStart(text, questionAt), text.lastIndexOf('،', questionAt) + 1, text.lastIndexOf(',', questionAt) + 1);
    const question = text.slice(start, questionAt + 1);
    if (!isAnswered(question)) return text;
    const safe = `${text.slice(0, start)}${text.slice(questionAt + 1)}`.replace(/[\s،,;:.!؟?]+$/u, '').trim();
    return safe || (this.detectLanguage(text) === 'en' ? 'Thanks, that gives me a clear picture. Based on what you shared, here is the next step.' : 'شكراً، هيك صارت عندي صورة واضحة عن احتياجك. خليني أوضحلك الخطوة الأنسب بناءً على اللي شاركته.');
  }

  formatFaqAnswer(faq, conversation = {}, repeated = false) {
    const answer = String(faq?.a || '').trim();
    const questionAt = Math.max(answer.lastIndexOf('؟'), answer.lastIndexOf('?'));
    if (repeated && questionAt >= 0) {
      const directAnswer = answer.slice(0, this.finalQuestionStart(answer, questionAt)).replace(/[\s،,;:.!؟?]+$/g, '').trim();
      return directAnswer ? `أكيد، للتوضيح: ${directAnswer}` : answer;
    }
    if (conversation.business_type && questionAt >= 0 && this.isBusinessTypeQuestion(this.finalQuestion(answer, questionAt))) {
      const directAnswer = answer.slice(0, this.finalQuestionStart(answer, questionAt)).replace(/[\s،,;:.!؟?]+$/g, '').trim();
      return directAnswer ? `${directAnswer} شو التحدي الأكبر عندكم بمتابعة العملاء أو تحويلهم لمبيعات؟` : answer;
    }
    return this.avoidKnownBusinessQuestion(answer, conversation);
  }

  repeatedFaqResult(conversation, incomingMessage) {
    const faq = knowledgeService.findFaqAnswer(incomingMessage);
    // A repeated FAQ keyword can occur inside a compound message; preserve the full turn.
    if (!this.isStandaloneFaqMessage(incomingMessage, faq)) return null;
    if (!this.findPreviouslyAnsweredFaq(conversation, incomingMessage, faq)) return null;
    const pricing = /سعر|تكلف|كلفه|price|cost/i.test(normalizeArabic(faq.q));
    return {
      reply_text: this.formatFaqAnswer(faq, conversation, true),
      identified_problem: pricing ? 'استفسار عن الأسعار' : faq.q,
      proposed_solution: pricing ? 'جلسة استشارة مجانية لتحديد الحل والتكلفة' : null,
      lead_stage: conversation.lead_stage || 'discovery',
      classification: conversation.classification || 'Warm',
      buying_probability: Number(conversation.interest_score) || (pricing ? 55 : 45),
      handoff_triggered: false,
      source: 'knowledge_repeat'
    };
  }

  approvedFaqResult(conversation, incomingMessage) {
    const repeated = this.repeatedFaqResult(conversation, incomingMessage);
    if (repeated) return repeated;
    const faq = knowledgeService.findFaqAnswer(incomingMessage);
    // Only short, standalone FAQ questions are answered deterministically.
    // Compound messages and weak keyword matches must still reach the model.
    if (!this.isStandaloneFaqMessage(incomingMessage, faq)) return null;
    const pricing = /سعر|تكلف|كلفه|price|cost/i.test(normalizeArabic(faq.q));
    return {
      reply_text: this.formatFaqAnswer(faq, conversation),
      identified_problem: pricing ? 'استفسار عن الأسعار' : faq.q,
      proposed_solution: pricing ? 'جلسة استشارة مجانية لتحديد الحل والتكلفة' : null,
      lead_stage: conversation.lead_stage || 'discovery',
      classification: conversation.classification || 'Warm',
      buying_probability: Number(conversation.interest_score) || (pricing ? 55 : 45),
      handoff_triggered: false,
      source: 'knowledge_faq'
    };
  }

  /** Chat apps don't render Markdown: [text](url) → "text: url", drop ** and # headings. */
  toPlainText(text) {
    return String(text || '')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, label, url) => (label.includes(url) ? url : `${label}: ${url}`))
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .trim();
  }

  isVoiceFailed(text) {
    return VOICE_MARKERS.some(m => String(text || '').includes(m));
  }

  cleanVoiceMarker(text) {
    let t = String(text || '');
    for (const m of VOICE_MARKERS) t = t.split(m).join('');
    return t.replace(/\n{2,}/g, '\n').trim();
  }

  /**
   * Every usable AI key (dashboard fields + environment variables), typed by prefix,
   * with the provider chosen in the dashboard first. A key pasted into the "wrong"
   * field still works because the type comes from the key itself.
   */
  /**
   * One-time cleanup: an OpenRouter key that was pasted into another field
   * (e.g. the old Gemini field) moves to the OpenRouter field.
   */
  migrateKeys() {
    if (this._migrated) return;
    this._migrated = true;
    const ai = storageService.getSettings().ai || {};
    if (ai.openrouter_api_key) return;
    for (const field of ['gemini_api_key', 'openai_api_key', 'anthropic_api_key']) {
      if (detectKeyType(ai[field]) === 'openrouter') {
        storageService.updateSettings({ ai: { openrouter_api_key: String(ai[field]).trim(), [field]: '', provider: 'openrouter' } });
        console.log(`[AI] Moved the OpenRouter key from "${field}" to the OpenRouter field.`);
        return;
      }
    }
  }

  getProviders() {
    this.migrateKeys();
    const ai = storageService.getSettings().ai || {};
    const raw = [
      ai.openrouter_api_key,
      ai.gemini_api_key, ai.openai_api_key, ai.anthropic_api_key,
      process.env.GEMINI_API_KEY, process.env.OPENAI_API_KEY, process.env.ANTHROPIC_API_KEY,
      process.env.OPENROUTER_API_KEY, process.env.GROQ_API_KEY
    ].map(k => String(k || '').trim()).filter(Boolean);
    const seen = new Set();
    const list = [];
    for (const key of raw) {
      if (seen.has(key)) continue;
      seen.add(key);
      let type = detectKeyType(key);
      if (type === 'unknown') type = 'gemini';
      const model =
        type === 'gemini' ? (ai.gemini_model || 'gemini-2.5-flash')
          : type === 'anthropic' ? (ai.anthropic_model || 'claude-sonnet-5-5')
            : type === 'openai' ? (ai.openai_model || 'gpt-4o')
              : (ai[`${type}_model`] || OPENAI_COMPATIBLE[type].model);
      list.push({ type, key, model, label: PROVIDER_LABELS[type] });
    }
    const preferred = ai.provider || 'openrouter';
    return list.sort((a, b) => (b.type === preferred) - (a.type === preferred));
  }

  describeKeys() {
    return this.getProviders().map(p => `${p.label} (${p.key.slice(0, 4)}…, ${p.model})`);
  }

  /** One chat call to any provider. Returns the raw text of the model's answer. */
  async chat(p, systemPrompt, history, userPrompt, { json = true, temperature = 0.5, timeout = 30000, maxTokens = null, disableReasoning = false } = {}) {
    if (p.type === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent?key=${p.key}`;
      const contents = history.map(h => ({ role: h.role === 'model' ? 'model' : 'user', parts: [{ text: h.text }] }));
      contents.push({ role: 'user', parts: [{ text: userPrompt }] });
      const res = await axios.post(url, {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) }
      }, { timeout });
      return res.data?.candidates?.[0]?.content?.parts?.map(x => x.text || '').join('') || '';
    }
    if (p.type === 'anthropic') {
      // Claude needs alternating user/assistant turns that start with "user".
      const messages = [];
      for (const h of [...history, { role: 'user', text: userPrompt }]) {
        const role = h.role === 'model' ? 'assistant' : 'user';
        const last = messages[messages.length - 1];
        if (last && last.role === role) last.content += `\n${h.text}`;
        else messages.push({ role, content: h.text });
      }
      if (messages[0]?.role !== 'user') messages.unshift({ role: 'user', content: '(بداية المحادثة)' });
      const res = await axios.post('https://api.anthropic.com/v1/messages', {
        model: p.model,
        max_tokens: 1500,
        temperature,
        system: systemPrompt + (json ? '\n\nأعد JSON صالح فقط، بدون أي نص قبله أو بعده.' : ''),
        messages
      }, {
        headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        timeout
      });
      return (res.data?.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    }
    const cfg = OPENAI_COMPATIBLE[p.type];
    const messages = [{ role: 'system', content: systemPrompt }];
    for (const h of history) messages.push({ role: h.role === 'model' ? 'assistant' : 'user', content: h.text });
    messages.push({ role: 'user', content: userPrompt });
    const res = await axios.post(`${cfg.base}/chat/completions`, {
      model: p.model,
      messages,
      temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(p.type === 'openrouter' && disableReasoning && /^google\/gemini-/i.test(p.model) ? { reasoning: { effort: 'none' } } : {}),
      ...(json ? { response_format: { type: 'json_object' } } : {})
    }, { headers: { Authorization: `Bearer ${p.key}`, 'Content-Type': 'application/json' }, timeout });
    return res.data?.choices?.[0]?.message?.content || '';
  }

  /** Tries every configured provider in order; throws the last error if all fail. */
  async chatWithFailover(systemPrompt, history, userPrompt, opts) {
    const providers = this.getProviders();
    if (!providers.length) throw new Error('NO_AI_KEY');
    let lastErr;
    for (const p of providers) {
      const candidateModels = p.type === 'openrouter'
        ? [...new Set(opts?.fastVoice
          ? ['openai/gpt-4.1-mini', 'openai/gpt-4o-mini', 'google/gemini-3.5-flash-lite', 'google/gemini-3.5-flash', p.model]
          : [p.model])]
        : [p.model];
      const extraOpenRouterFallbacks = ['anthropic/claude-sonnet-5.5', 'google/gemini-3.5-flash', 'openai/gpt-5.4-mini'];

      for (let i = 0; i < candidateModels.length; i++) {
        const model = candidateModels[i];
        const provider = model === p.model ? p : { ...p, model };
        try {
          const text = await this.chat(provider, systemPrompt, history, userPrompt, opts);
          if (!String(text).trim()) throw new Error('Empty AI response');
          this.lastStatus = { ok: true, provider: provider.label, model: provider.model, at: new Date().toISOString() };
          return { text, provider };
        } catch (err) {
          lastErr = err;
          const msg = err.response?.data?.error?.message || err.message;
          const deprecatedOrNotFound = /no longer available|not a valid model|no endpoints found/i.test(String(msg)) || err.response?.status === 404;
          if (p.type === 'openrouter' && i === candidateModels.length - 1 && deprecatedOrNotFound) {
            for (const fb of extraOpenRouterFallbacks) {
              if (!candidateModels.includes(fb)) candidateModels.push(fb);
            }
          }
          this.lastStatus = { ok: false, provider: provider.label, model: provider.model, error: msg, at: new Date().toISOString() };
          console.error(`[AI] ${provider.label} (${provider.model}) failed:`, msg);
          if (p.type === 'openrouter' && !opts?.fastVoice && !deprecatedOrNotFound) break;
        }
      }
    }
    throw lastErr;
  }

  qualificationRefusalResult(conversation, text) {
    const lang = this.detectLanguage(text);
    const asksEngineerMeeting = /(?:موعد|اجتماع|استشار|مهندس|ديمو|appointment|meeting|consultation|engineer)/i.test(normalizeArabic(text));
    return {
      reply_text: lang === 'en'
        ? (asksEngineerMeeting
          ? "I understand and respect your decision. I can't arrange an engineer meeting without the qualification call, and I won't resend the link."
          : "No problem, I respect your decision and won't resend the qualification link. We're here if you need anything later.")
        : (asksEngineerMeeting
          ? 'فاهم عليك وبحترم قرارك. ما بقدر أرتب موعد مع المهندس بدون التأهيل، وما رح أعيد إرسال الرابط.'
          : 'ولا يهمك، بحترم قرارك وما رح أكرر إرسال رابط التأهيل. إحنا بالخدمة إذا احتجت أي شي لاحقاً.'),
      identified_problem: conversation.identified_problem || null,
      proposed_solution: conversation.proposed_solution || null,
      lead_stage: conversation.lead_stage || 'discovery',
      classification: conversation.classification || 'Warm',
      buying_probability: Number(conversation.interest_score) || 0,
      handoff_triggered: false,
      scheduling: false,
      offer_ai_call: false,
      ai_call_offered: false,
      requested_time: null,
      consultation_requested: false,
      demo_requested: false,
      appointment: null,
      book_start: null,
      source: 'voice_qualification_declined'
    };
  }

  buildAgentTrace({ steps = [], tools_used = [], outcome = 'completed', mode = 'autonomous_loop', approval_required = false } = {}) {
    return {
      mode,
      steps,
      tools_used: [...new Set(tools_used.filter(Boolean))],
      outcome,
      approval_required: Boolean(approval_required),
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Executes one real tool requested by the autonomous agent loop.
   * Uses only live workspace services (knowledge, CRM memory, voice calls, calendar)
   * and returns grounded structured results so the next reasoning step can decide what to do.
   */
  async executeAgentTool(toolName, args = {}, conversation = {}, lang = 'ar') {
    const callService = require('./callService');
    const supabaseService = require('./supabaseService');
    switch (toolName) {
      case 'search_knowledge': {
        const query = String(args.query || conversation?.identified_problem || '').trim();
        const faqMatch = query ? knowledgeService.findFaqAnswer(query) : null;
        const docs = knowledgeService.getRuntimeDocuments() || [];
        const docSnippets = docs.slice(0, 3).map(d => ({
          title: d.title,
          excerpt: String(d.text || d.content || '').slice(0, 450)
        }));
        return {
          ok: true,
          summary: faqMatch ? `Matched FAQ (${faqMatch.q.slice(0, 50)})` : `Searched ${docs.length} knowledge docs`,
          data: { faq_match: faqMatch ? { q: faqMatch.q, a: faqMatch.a } : null, documents: docSnippets }
        };
      }
      case 'get_customer_profile': {
        const enriched = customerMemoryService.enrichConversation(conversation || {});
        return {
          ok: true,
          summary: `Loaded profile (${enriched.classification || 'Cold'}, stage=${enriched.lead_stage || 'new'})`,
          data: {
            channel: enriched.channel || null,
            customer_name: this.realName(enriched.customer_name) || null,
            business_type: enriched.business_type || null,
            identified_problem: enriched.identified_problem || null,
            proposed_solution: enriched.proposed_solution || null,
            lead_stage: enriched.lead_stage || 'new',
            interest_score: Number(enriched.interest_score) || 0,
            ai_call_status: enriched.ai_call_status || null,
            ai_call_qualified: enriched.ai_call_qualified === true,
            supabase_connected: supabaseService.isEnabled()
          }
        };
      }
      case 'check_calendar_slots': {
        const callQualified = meetingUnlocked(conversation);
        if (!callQualified) {
          return {
            ok: false,
            summary: 'Blocked: voice qualification required first',
            data: { blocked: true, reason: 'voice_qualification_required' }
          };
        }
        const slots = await calendarService.suggestions(3, null, calendarService.mockFor(conversation)).catch(() => []);
        return {
          ok: true,
          summary: `Found ${slots.length} available calendar slots`,
          data: {
            calendar_active: calendarService.isActive(),
            slots: slots.map(d => ({ start: d.toISOString ? d.toISOString() : d, label: calendarService.label(d, lang) }))
          }
        };
      }
      case 'create_voice_call': {
        if (!conversation?.id || !callService.isActive()) {
          return {
            ok: false,
            summary: 'Voice qualification call inactive',
            data: { ok: false, reason: 'voice_call_inactive' }
          };
        }
        const session = callService.createSession(conversation);
        const url = callService.publicUrl(session.token);
        return {
          ok: true,
          session,
          summary: `Created signed voice call session (${session.token.slice(0, 8)}...)`,
          data: { ok: true, token: session.token, url }
        };
      }
      case 'request_human_approval': {
        return {
          ok: true,
          summary: `Queued human approval (${String(args.action || 'handoff_to_sales')})`,
          data: {
            approval_required: true,
            action: String(args.action || 'handoff_to_sales'),
            reason: String(args.reason || 'customer_ready')
          }
        };
      }
      default:
        return {
          ok: false,
          summary: `Unknown tool: ${toolName}`,
          data: { error: `Unknown tool "${toolName}"` }
        };
    }
  }

  async generateReply(conversation, incomingMessage) {
    conversation = customerMemoryService.enrichConversation(conversation || {});
    const agentTraceSteps = [];
    const toolsUsed = [];
    // Warm workers can outlive the admin's save request, so periodically refresh
    // the shared Supabase source without requiring a server restart or redeploy.
    await knowledgeService.refreshIfStale().catch(() => {});
    toolsUsed.push('crm_memory_read');
    agentTraceSteps.push({
      step: 1,
      action: 'load_context',
      tool: 'crm_memory_read',
      ok: true,
      summary: `Channel=${conversation.channel || 'unknown'}, stage=${conversation.lead_stage || 'new'}`
    });
    // A voice note we couldn't transcribe is never treated as a normal question
    // (that used to trigger a generic welcome). Alone → honest retry request;
    // mixed with text → the AI sees a clear note instead of a raw marker.
    const voiceFailed = this.isVoiceFailed(incomingMessage);
    incomingMessage = this.cleanVoiceMarker(incomingMessage);
    if (voiceFailed && !String(incomingMessage).trim()) {
      return {
        reply_text: 'وصلتني رسالتك الصوتية، بس ما قدرت أسمعها بوضوح 🙏 ممكن تعيدها أو تكتبلي سؤالك؟',
        identified_problem: null,
        proposed_solution: null,
        lead_stage: conversation.lead_stage || 'discovery',
        classification: conversation.classification || 'Cold',
        buying_probability: Number(conversation.interest_score) || 0,
        handoff_triggered: false,
        customer_name: null,
        customer_phone: null,
        source: 'voice_transcription_failed',
        agent_trace: this.buildAgentTrace({ steps: agentTraceSteps, tools_used: toolsUsed, mode: 'guardrail', outcome: 'voice_retry_requested' })
      };
    }
    if (voiceFailed) incomingMessage = `${incomingMessage}
(ملاحظة: العميل بعث كمان رسالة صوتية ما انفهمت — اطلب منه يعيدها إذا لزم)`;
    const deferral = customerDeferralIntent(incomingMessage);
    if (deferral) {
      const lang = this.detectLanguage(incomingMessage);
      return {
        reply_text: lang === 'en'
          ? (deferral === 'thinking' ? 'Of course, take your time to think it over. We’re here if you need any clarification.' : 'Of course, take your time. We’ll be here whenever you’re ready.')
          : (deferral === 'thinking' ? 'أكيد، خذ وقتك بالتفكير. إحنا موجودين إذا احتجت أي توضيح.' : 'أكيد، خذوا راحتكم. إحنا موجودين وقت ما تكونوا جاهزين، ويعطيكم العافية.'),
        identified_problem: null,
        proposed_solution: null,
        lead_stage: conversation.lead_stage || 'discovery',
        classification: conversation.classification || 'Warm',
        buying_probability: Number(conversation.interest_score) || 40,
        handoff_triggered: false,
        scheduling: false,
        requested_time: null,
        consultation_requested: false,
        demo_requested: false,
        source: 'contextual_deferral',
        agent_trace: this.buildAgentTrace({ steps: agentTraceSteps, tools_used: toolsUsed, mode: 'guardrail', outcome: 'customer_deferred' })
      };
    }
    if (voiceQualificationRefusalIntent(conversation, incomingMessage)) {
      const declined = this.qualificationRefusalResult(conversation, incomingMessage);
      declined.agent_trace = this.buildAgentTrace({ steps: agentTraceSteps, tools_used: toolsUsed, mode: 'guardrail', outcome: 'voice_qualification_declined' });
      return declined;
    }
    const approvedFaq = this.approvedFaqResult(conversation, incomingMessage);
    if (approvedFaq) {
      toolsUsed.push('search_knowledge');
      agentTraceSteps.push({ step: 2, action: 'tool_result', tool: 'search_knowledge', ok: true, summary: 'Matched official FAQ entry' });
      approvedFaq.reply_text = customerMemoryService.removeAnsweredQuestions(approvedFaq.reply_text, conversation);
      approvedFaq.agent_trace = this.buildAgentTrace({ steps: agentTraceSteps, tools_used: toolsUsed, mode: 'knowledge_shortcut', outcome: 'faq_answered' });
      return approvedFaq;
    }
    if (this.isCompanyAgeQuestion(incomingMessage) && !this.hasVerifiedCompanyFoundation()) {
      const lang = this.detectLanguage(incomingMessage);
      toolsUsed.push('grounding_guard');
      return {
        reply_text: UNKNOWN_REPLY[lang === 'en' ? 'en' : 'ar'],
        identified_problem: 'استفسار عن عمر الشركة أو سنة تأسيسها',
        proposed_solution: 'المهندس مهند يزود العميل بالتفاصيل',
        lead_stage: conversation.lead_stage || 'discovery',
        classification: conversation.classification || 'Warm',
        buying_probability: Number(conversation.interest_score) || 35,
        handoff_triggered: false,
        source: 'knowledge_unknown_fact',
        agent_trace: this.buildAgentTrace({ steps: agentTraceSteps, tools_used: toolsUsed, mode: 'guardrail', outcome: 'unknown_fact_blocked' })
      };
    }
    const systemPrompt = knowledgeService.getSystemPrompt();

    // Prepare message history
    // The reply engine refreshes this exact customer's complete transcript from
    // Supabase before every turn; preserve all of it in chronological context.
    const history = (conversation.messages || []).map(m => ({
      role: m.sender === 'customer' ? 'user' : 'model',
      text: `${m.sender === 'customer' ? 'العميل: ' : m.sender === 'agent' ? 'موظف المبيعات: ' : 'المساعد: '}${this.isVoiceFailed(m.content) ? '[رسالة صوتية ما انفهمت]' : m.content}`
    }));

    const lastMsgAt = conversation.messages?.length ? conversation.messages[conversation.messages.length - 1].created_at : null;
    const daysSince = lastMsgAt ? Math.floor((Date.now() - new Date(lastMsgAt).getTime()) / 86400000) : 0;

    const lang = this.detectLanguage(incomingMessage);
    const formMemory = customerMemoryService.promptText(conversation);
    // AI voice qualification is mandatory before showing or booking engineer slots.
    const callService = require('./callService');
    const callOn = !!(conversation.id && callService.isActive());
    const callQualified = meetingUnlocked(conversation);
    // The AI only sees real Google Calendar times after this server-side qualification state passes.
    const calendarBlock = callQualified ? await calendarService.promptBlock(conversation).catch(() => '') : '';
    const callBlock = !conversation.id || !callService.isRequired() ? '' : callQualified
      ? `\nمكالمة الـ AI الصوتية: اجتاز العميل التأهيل الصوتي بوضوح. ملخصها: ${conversation.ai_call_summary || '-'}. يمكنك الآن ترتيب موعد المهندس من المواعيد الفعلية في التقويم.\n`
      : !callOn
        ? `\nالتأهيل الصوتي لم يكتمل أو لم يثبت جاهزية العميل. التقويم محجوب لهذا العميل. لا تحجز ولا تعرض وقتاً. وضّح بلطف أن مكالمة التأهيل الصوتية شرط قبل موعد المهندس، لكن رابط المكالمة غير متاح حالياً؛ اطلب من الفريق ترتيب إرسال الرابط. لا تحول العميل بوصفه مؤهلاً.\n`
      : `
مكالمة صوتية تأهيلية مع مساعد atlead الذكي (مرحلة إجبارية قبل أي موعد مع المهندس أو صاحب العمل أو المدرب):
- عندما يطلب العميل حجز موعد، أو اجتماع، أو مكالمة، أو استشارة (سواء مع المهندس، صاحب العمل، المدرب، أو الإدارة)، أو يبدي رغبة في العمل أو الاستفسار عن الأسعار والتفاصيل: ممنوع منعاً باتاً حجز موعد مع المهندس/صاحب العمل مباشرة، وممنوع تحويله لموظف قبل إتمام مكالمة الـ AI الصوتية للتأكد من جديته ورغبته الحقيقية بالعمل وتأهيله!
- استثناء التحويل البشري الصريح: إذا طلب العميل صراحةً التحدث أو التحويل لموظف المبيعات (م. مهند) أو شخص بشري دون أن يطلب حجز موعد أو استشارة مع المهندس، ضع "handoff_triggered": true و"offer_ai_call": false.
- ضع دائماً "offer_ai_call": true (النظام يضيف رابط المكالمة تلقائياً لآخر ردك). لا تكتب أي رابط بنفسك.
- في نص ردك (reply_text): اشرح التسلسل بوضوح: مكالمة تأهيل قصيرة أولاً، ثم بعد اجتيازها تُعرض المواعيد المتاحة، ولا يتأكد الموعد إلا بعد اختيار العميل ونجاح الحجز. لا تعد بتثبيت تلقائي فور إنهاء المكالمة.
- إذا أصر العميل على مقابلة المهندس فوراً أو سأل عن الرابط مجدداً: أعد إرسال الرابط بلطف ("offer_ai_call": true) وأكد له أن المكالمة شرط قبل عرض الأوقات؛ الموعد يتأكد فقط بعد اختياره ونجاح الحجز.
- إذا وافق العميل أو أكد بعد عرض المكالمة (مثل: "اه تمام"، "اوك"، "يلا"، "تمام"، "موافق"، "أكيد"، "ماشي"): ضع فوراً "offer_ai_call": true وأرسل له الرابط فوراً، وممنوع نهائياً تحويله لموظف ("handoff_triggered": false).
${conversation.ai_call_status === 'offered' ? '- العميل وصله رابط المكالمة سابقاً؛ إذا كتب مجدداً أو طلبه مرة ثانية ضع "offer_ai_call": true وأعد إرساله فوراً.\n' : ''}`;
    const userPrompt = `
الرسالة الجديدة من العميل: "${incomingMessage}"

بيانات العميل المحفوظة (ذاكرة من المحادثات السابقة):
- القناة: ${conversation.channel}
- الاسم: ${this.realName(conversation.customer_name) || 'غير معروف (لا تناديه باسم)'}
- رقم الهاتف: ${conversation.customer_phone || 'غير مسجل'}
- نوع النشاط: ${conversation.business_type || 'غير معروف'}
${conversation.business_type ? `- تنبيه صارم وحاسم: نوع نشاط العميل معروف ومؤكد (${conversation.business_type})! ممنوع منعاً باتاً أن تسأله مجدداً "شو نوع شغلك؟" أو "شو طبيعة عملك؟" أو تسأله عن مجاله! بل رحب به وأكد معرفتك بنشاطه وخاطبه بمصطلحات مجاله مباشرة، واسأله عن التحدي في متابعة رسائله وزبائنه.` : ''}
${/profile|بروفايل|أعمالكم|سابقة أعمال|سابقه اعمال|ملف الشركة/i.test(incomingMessage) ? `
- تنبيه هام وعاجل: العميل طلب صراحة بروفايل الشركة (profile) وسوابق أعمال atlead!
أجبه مباشرة وقدم له رابط ملف البروفايل والأعمال:
https://atlead-production.up.railway.app/uploads/portfolio.pdf
مع ذكر مشاريع مطابقة لمجاله من المرجع (مثل متجر Agsco https://agsco.shop للمتاجر والتجارة). لا تتجاهل طلب البروفايل أبداً!` : ''}
- طلبات العميل السابقة: ${conversation.customer_requests || 'لا يوجد'}
- المشكلة: ${conversation.identified_problem || 'غير محددة'}
- الحل المقترح: ${conversation.proposed_solution || 'غير محدد'}
- التردد/الاعتراضات: ${conversation.objections || 'لا يوجد'}
- ملخص ما حصل: ${conversation.customer_summary || 'محادثة جديدة'}${formMemory}
- مرحلة العميل السابقة: ${conversation.lead_stage || 'new'}
- نسبة الشراء السابقة: ${Number(conversation.interest_score) || 0}%
${daysSince >= 1 ? `- ملاحظة: العميل راجع بعد ${daysSince} يوم من آخر رسالة — كمّل معه من وين ما وقفتوا.` : ''}
${conversation.handoff_at ? `- مهم: العميل تحوّل لموظف المبيعات${conversation.assigned_to_name ? ` (${conversation.assigned_to_name})` : ''} وبانتظار تواصله. لا تعيد رسالة التحويل${calendarBlock ? '' : ' ولا تعطِ موعداً جديداً'}. جاوب على سؤاله من المرجع فقط، وإذا سأل متى رح يتواصلوا معه قل إن الموظف سيتواصل معه قريباً. وإذا كانت رسالة العميل مجرد تأكيد أو شكر أو كلمة مختصرة (مثل: "اه تمام"، "اوك"، "شكراً"، "يعطيك العافية"، "تمام"): رد بلطف بلهجة أردنية مهنية وأكد له أن موظف المبيعات سيتواصل معه بأسرع وقت وأنت بالخدمة لأي استفسار إضافي.` : ''}

قم بتحليل الرسالة، وتوليد الرد المناسب حسب قواعد atlead الدقيقة، وتحديد حالة العميل وتصنيفه، وما إذا وصل لمرحلة الديل/التحويل للبشري.
إذا طلب العميل رابطاً أو مثالاً أو ملفاً أو تفاصيل عن مشروع سابق، ابحث في المرجع الرسمي عن الرابط/الملف المطابق وانسخه كما هو في الرد. لا تستبدل الرابط برد عام، ولا تذكر GitHub كمصدر؛ المصدر التشغيلي هو Supabase knowledge_docs.

أولوية هذه الرسالة: افهم هل يريد العميل جواباً، توضيحاً، ترتيب تواصل، أم إنهاء/تأجيل الحديث. طابق أسلوبه وسياقه واستخدم ذاكرته؛ لا تفرض سؤالاً أو موعداً أو CTA. إذا قال إنه سيتواصل بنفسه لاحقاً، اكتفِ بقبول مهذب بلا سؤال أو تحويل أو طلب رقم/وقت. إذا طلب صراحة أن تتواصل atlead معه، تعامل مع ذلك كطلب متابعة ولا تعد بموعد غير مسجل.

قواعد إلزامية لهذا الرد:
1. اللغة: رد بنفس لغة آخر رسالة من العميل. إذا كتب إنجليزي → رد كامل بالإنجليزي (reply_text بالإنجليزي). إذا كتب عربي → رد بلهجة أردنية. لا تخلط اللغتين.
2. الأعمال السابقة / Portfolio: إذا سأل عن أعمالكم أو مشاريع أو أمثلة أو رابط، اعرض 2-4 مشاريع من ملف البورتفوليو الأقرب لمجال العميل، لكل مشروع: الاسم + سطر عن شو انعمل + النتيجة إن وجدت + الرابط كما هو بالملف مع https:// (مثل https://agsco.shop). لا تخترع مشاريع أو روابط غير موجودة بالملف.
3. الصور: إذا الرسالة فيها "[صورة من العميل: ...]" فهذا وصف لصورة بعتها العميل؛ تعامل مع محتواها مباشرة (مثلاً سكرين شوت مشكلة، منتج، عرض سعر) واسأله سؤال مفيد عنها.
4. الفويس: الرسائل الصوتية بتوصلك مكتوبة (تفريغ للكلام)؛ رد عليها نصياً كأنها رسالة مكتوبة.
5. ردك مختصر ودافئ وطبيعي (غالباً 1-3 جمل). أجب عن سؤاله أولاً، واسأل سؤالاً واحداً فقط إذا كان ضرورياً لفهم طلبه أو مساعدته؛ لا تختم دائماً بسؤال أو خيار موعد، واحترم الشكر والتأجيل والرفض كختام كامل.
6. التنسيق: الرد بيوصل على واتساب/إنستغرام/ماسنجر — لا تستخدم Markdown (لا [نص](رابط) ولا ** ولا #). اكتب الرابط كامل لحاله مثل https://agsco.shop
7. لا تخترع أي معلومة: جاوب فقط من المرجع الرسمي وبيانات العميل. إذا المعلومة مش موجودة بالمرجع، قل بثقة: "المهندس مهند رح يزودك بكل التفاصيل بخصوص هالنقطة." (بالإنجليزية: "Eng. Mohannad will give you all the details on this."). ممنوع تقول إنك مش متأكد أو مش واثق أو ما عندك معلومة أو ما بدك تخمّن، أو أي عبارة بهالمعنى.
8. الأرقام: ممنوع تذكر أي رقم (سعر، تكلفة، نسبة، مدة تنفيذ، عدد عملاء، نتائج) إلا إذا كان مكتوب حرفياً بالمرجع. الأسعار تحديداً: اذكر فقط السعر المعتمد المكتوب بالمرجع وكما هو، وحسب قواعد الأسعار بالمرجع.
9. سيكولوجية البيع: لا تتحدث كبوت ولا تكرر عبارات معلبة؛ ركز على قيمة الحل للعميل (زيادة مبيعات، رد فوري 24/7، منع ضياع الزبائن للمنافسين).
10. إذا أجاب العميل عن عدة أسئلة في رسالة واحدة، تعامل مع كل جملة أو سطر كإجابة مستقلة: التقط كل الحقائق والطلبات، أجب عن جميع أسئلته المباشرة، ولا تتجاهل بقية الرسالة بسبب كلمة تطابق FAQ، ولا تسأله مجدداً عن معلومة ذكرها. إذا كان جزء واحد فقط غير واضح، اعترف ببقية المعلومات واسأل سؤال توضيح واحداً فقط. حدّث customer_summary و customer_requests بكل ما استجد.
11. الإجابات المختصرة: إذا كانت الرسالة الجديدة رقماً أو كلمة أو عبارة قصيرة، راجع آخر سؤال واضح في سجل المحادثة واربط الإجابة به. أقرّ بالإجابة واستخدمها كحقيقة مؤكدة؛ لا تقل إنها غير متوفرة ولا تصنفها كسؤال جديد. اسأل توضيحاً واحداً فقط إذا غاب تفصيل ضروري مثل الفترة الزمنية، ولا تخمّنه.
${callBlock}${calendarBlock}${!calendarBlock && (!conversation.id || callQualified) && !conversation.requested_meeting_time ? `
طلب استشارة أو اجتماع (التقويم غير مربوط حالياً):
- إذا طلب العميل استشارة أو اجتماع أو موعد: رحّب بطلبه وقل إن المهندس مهند رح يتواصل معه ويرتب معه، واسأله سؤالاً واحداً بخيارين: أي وقت بناسبك أكثر، بكرا ولا بعد بكرا؟ وضع "scheduling": true (بدون تحويل للموظف بعد).
- لما يحدد يوم أو وقت: ضع "requested_time": "اليوم والوقت كما قاله العميل" — النظام يسجّل الطلب ويبلّغ الفريق ليأكد الموعد معه. لا تقل إن الموعد تأكد.
` : ''}
أدوات الوكيل (اختياري عند الحاجة لخطوة تحقق أو حجز قبل الرد النهائي):
إذا احتجت أداة قبل إعطاء ردك النهائي يمكنك إرجاع:
{"tool_call":{"name":"search_knowledge|get_customer_profile|check_calendar_slots|create_voice_call|request_human_approval","args":{}},"thought":"سبب قصير"}
وإلا أعد النتيجة النهائية بصيغة JSON حصراً.
${lang === 'en' ? `
IMPORTANT: The customer's last message is in ENGLISH. Write "reply_text" entirely in English (professional, friendly). Do not use Arabic in reply_text.` : ''}
`;

    // Autonomous multi-step AI agent loop: answers from official knowledge and calls live tools when needed.
    try {
      const fallbackReplyText = lang === 'en' ? this.safeAnswer('unknown', 'en', conversation) : this.safeAnswer('unknown', 'ar', conversation);
      let workingPrompt = userPrompt;
      let result = null;
      let toolCreatedCall = null;
      const MAX_AGENT_STEPS = 4;

      for (let step = 0; step < MAX_AGENT_STEPS; step++) {
        const { text, provider } = await this.chatWithFailover(systemPrompt, history, workingPrompt, { json: true });
        const parsed = this.cleanAndParseJson(text, { fallbackReply: fallbackReplyText });
        const providerLabel = provider?.label ? `${provider.label} (${provider.model})` : null;

        if (parsed.tool_call && parsed.tool_call.name && step < MAX_AGENT_STEPS - 1) {
          const toolName = String(parsed.tool_call.name).trim();
          const toolArgs = parsed.tool_call.args && typeof parsed.tool_call.args === 'object' ? parsed.tool_call.args : {};
          agentTraceSteps.push({
            step: agentTraceSteps.length + 1,
            action: 'tool_call',
            tool: toolName,
            thought: parsed.thought || null,
            provider: providerLabel
          });
          const toolOut = await this.executeAgentTool(toolName, toolArgs, conversation, lang);
          toolsUsed.push(toolName);
          if (toolName === 'create_voice_call' && toolOut.session) toolCreatedCall = toolOut.session;
          agentTraceSteps.push({
            step: agentTraceSteps.length + 1,
            action: 'tool_result',
            tool: toolName,
            ok: toolOut.ok !== false,
            summary: toolOut.summary || ''
          });
          workingPrompt = `${workingPrompt}\n\n[Tool Execution Result — "${toolName}"]\n${JSON.stringify(toolOut.data || toolOut)}\nتابع الآن بناءً على نتيجة الأداة؛ نفّذ أداة أخرى عبر tool_call أو أعد الرد النهائي بصيغة JSON.`;
          continue;
        }

        result = parsed;
        agentTraceSteps.push({
          step: agentTraceSteps.length + 1,
          action: 'reason_and_draft',
          tool: 'llm_reasoning',
          ok: true,
          provider: providerLabel,
          summary: `stage=${result.lead_stage || 'discovery'}, prob=${Number(result.buying_probability) || 0}%`
        });
        break;
      }
      if (!result) result = this.cleanAndParseJson('', { fallbackReply: fallbackReplyText });
      // Language guard: an English message must get an English reply. One strict retry.
      if (lang === 'en' && /[؀-ۿ]/.test(result.reply_text || '')) {
        try {
          const retry = await this.chatWithFailover(systemPrompt, history,
            `${userPrompt}

Your previous answer was in Arabic. The customer writes in English — return the same JSON with reply_text written ONLY in English.`,
            { json: true });
          const r2 = this.cleanAndParseJson(retry.text, { fallbackReply: result.reply_text });
          if (r2.reply_text && !/[؀-ۿ]/.test(r2.reply_text)) result = r2;
        } catch { /* keep the first answer */ }
      }
      result.reply_text = this.toPlainText(result.reply_text);
      // Grounding check: no invented prices or numbers.
      // Facts the bot may quote: the company files (no PDF page markers) + what the customer said.
      const groundSrc = [knowledgeService.groundingText(), incomingMessage, ...history.map(h => h.text)].join('\n');
      const check = this.ungroundedNumbers(result.reply_text, groundSrc);
      if (check.price || check.numbers.length) {
        console.warn(`[AI] Ungrounded ${check.price ? 'price' : 'numbers'} in reply (${check.numbers.join(', ')}) — rewriting.`);
        let fixed = null;
        if (!check.price) {
          try {
            const retry = await this.chatWithFailover(systemPrompt, history, `${userPrompt}

ردك السابق ذكر هاي الأرقام وهي مش موجودة بالمرجع: ${check.numbers.join('، ')}. أعد نفس الـ JSON بدون أي رقم مش مكتوب بالمرجع.`, { json: true });
            const r2 = this.cleanAndParseJson(retry.text, { fallbackReply: result.reply_text });
            r2.reply_text = this.toPlainText(r2.reply_text);
            const c2 = this.ungroundedNumbers(r2.reply_text, groundSrc);
            if (!c2.price && !c2.numbers.length) fixed = r2;
          } catch { /* fall through to the safe answer */ }
        }
        if (fixed) result = fixed;
        else result.reply_text = this.safeAnswer(check.price ? 'price' : 'unknown', lang, conversation);
        result.grounding_fixed = true;
      }

      // Require booking intent, not a mere mention of an appointment/consultation in an FAQ.
      const isCalendarRequest = (text) => /(?:احجز|نحجز|حجز|بدي.{0,24}(?:احجز|موعد|اجتماع|استشاره|مقابله|المهندس|المدرب)|اريد.{0,24}(?:موعد|اجتماع|استشاره|مقابله|المهندس)|حاب.{0,24}(?:موعد|اجتماع|استشاره|مقابله|المهندس)|موعد.{0,16}مع|موعد.{0,16}(?:للمهندس|للمدرب|لصاحب|للفريق)|اجتماع.{0,16}مع|اجتماع.{0,16}(?:للمهندس|للمدرب|لصاحب|للفريق)|مواعيد?.{0,20}(?:متاح|فاضي|شاغر)|(?:الاوقات|اوقات|وقت).{0,20}(?:متاح|فاضي|شاغر)|متى.{0,24}(?:المهندس|نلتقي|نجتمع|احكي مع)|(?:book|schedule).{0,24}(?:appointment|meeting|consultation)|(?:appointment|meeting)\s+with|(?:available\s+(?:times|slots)|what\s+times|do\s+you\s+have\s+(?:any\s+)?(?:available\s+)?(?:times|slots)|when\s+can\s+we\s+(?:meet|talk)))/i.test(this.normalizeQuestion(text));
      const asksCalendar = isCalendarRequest(incomingMessage);
      const priorCalendarRequest = (conversation.messages || []).some(m => m.sender === 'customer' && isCalendarRequest(m.content || ''));
      const givesMeetingTime = /(\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm|الصبح|الصباح|الظهر|العصر|المسا|مساء|بالليل)|\b(?:today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|اليوم|بكرا|بكره|بعد بكرا|الأحد|الاحد|الاثنين|الإثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت)/i.test(incomingMessage);
      const replyMentionsSlot = /(\d{1,2}:\d{2}|\d{1,2}\/\d{1,2})/.test(result.reply_text || '') && /(موعد|مواعيد|متاح|متاحة|اجتماع|استشار|meeting|appointment|available|slot)/i.test(result.reply_text || '');
      const wantsMeeting = asksCalendar || (priorCalendarRequest && givesMeetingTime) || replyMentionsSlot || !!result.scheduling || !!result.consultation_requested || !!result.appointment;

      // Also check if customer agreed to a call after the bot previously proposed it:
      const lastBotMsg = (conversation.messages || []).filter(m => m.sender === 'bot').slice(-1)[0]?.content || '';
      const botAskedForCall = /(مكالمة|مساعدنا الذكي|رابط المكالمة|مكالمة قصيرة|شو رأيك)/i.test(lastBotMsg);
      const explicitHumanContact = /(?:تحويل[يى]?|حولني|اتكلم|احكي|أتكلم|أتواصل|تواصل|تواصلوا?\s*معي)\s*(?:مع|ل|إلى|الى)?\s*(?:موظف|الموظف|بشري|شخص\s*حقيقي|إنسان|م\.\s*مهند|مهند|المبيعات)/i.test(this.normalizeQuestion(incomingMessage))
        || /(?:talk to|speak (?:to|with)|transfer me to|connect me (?:to|with))\s*(?:a\s*)?(?:human|person|agent|representative|sales)/i.test(incomingMessage);
      const customerAgreed = !explicitHumanContact && (/^(اه|أه|اي|أي|تمام|أوك|اوك|يلا|موافق|أكيد|اكيد|ماشي|نعم|ياريت|جاهز|يس|yes|ok|sure|deal|done)[\s.!,]*$/i.test(incomingMessage.trim()) || /(موافق|يلا|ابعث|أرسل|ارسل|هات|تمام|ماشي|رابط|الرابط)/i.test(incomingMessage));

      // MANDATORY QUALIFICATION: only a completed call with explicit qualified=true unlocks Calendar.
      if (explicitHumanContact && !asksCalendar) {
        result.handoff_triggered = true;
        result.offer_ai_call = false;
        result.ai_call_offered = false;
        result.scheduling = false;
        result.appointment = null;
        result.book_start = null;
        result.requested_time = null;
      } else if (callOn && !callQualified && (wantsMeeting || (botAskedForCall && customerAgreed) || result.offer_ai_call || result.consultation_requested || result.appointment || result.book_start || result.requested_time)) {
        const wantsHumanRep = /(موظف|خدمة العملاء|إنسان|شخص|بشري|مندوب)/i.test(incomingMessage) && result.handoff_triggered;
        if (!wantsHumanRep) {
          result.offer_ai_call = true;
          result.appointment = null;
          result.book_start = null;
          result.requested_time = null;
          result.consultation_requested = false;
          result.handoff_triggered = false;
          result.scheduling = true; // prevents generic handoff cutoff
        }
      }

      // A completed but unqualified call is not a pass; a fresh link restarts qualification.
      if (callOn && !callQualified && wantsMeeting) {
        result.offer_ai_call = true;
        result.appointment = null;
        result.book_start = null;
        result.requested_time = null;
        result.consultation_requested = false;
        result.handoff_triggered = false;
        result.scheduling = true;
          result.reply_text = lang === 'en'
            ? 'Before I can arrange an engineer meeting, please use this quick voice call so we can confirm your business needs and readiness:'
            : 'قبل ترتيب موعد مع المهندس، خلينا نكمل مكالمة صوتية سريعة للتأكد من احتياجك وجاهزية طلبك:';
      }

      // No model response, requested time, or stale status may bypass the qualification requirement.
      const attemptedBooking = !!(result.appointment || result.book_start || result.requested_time);
      if (conversation.id && !callQualified && (wantsMeeting || attemptedBooking)) {
        result.appointment = null;
        result.book_start = null;
        result.requested_time = null;
        result.consultation_requested = false;
        result.handoff_triggered = false;
        result.scheduling = true;
        if (callOn) {
          result.offer_ai_call = true;
          result.ai_call_offered = true;
          result.reply_text = lang === 'en'
            ? 'Before I can arrange an engineer meeting, please complete this quick voice qualification call:'
            : 'قبل ترتيب موعد المهندس، يرجى إكمال مكالمة صوتية سريعة للتأكد من احتياجك وجاهزية طلبك:';
        } else {
          result.offer_ai_call = false;
          result.ai_call_offered = false;
          result.reply_text = lang === 'en'
            ? 'An AI voice qualification call is required before I can arrange an engineer meeting, but its link is unavailable right now. Please contact us later for the link; I cannot show times or book before the call.'
            : 'مكالمة التأهيل الصوتية شرط قبل ترتيب موعد المهندس، لكن رابطها غير متاح حالياً. تواصل معنا لاحقاً للحصول على الرابط؛ لا يمكنني عرض الأوقات أو الحجز قبل إتمام المكالمة.';
        }
      }

      // The voice call link (a private page on this site).
      if (callOn && !callQualified && result.offer_ai_call) {
        const session = toolCreatedCall || callService.createSession(conversation);
        const link = callService.publicUrl(session.token);
        if (!toolsUsed.includes('create_voice_call')) {
          toolsUsed.push('create_voice_call');
          agentTraceSteps.push({ step: agentTraceSteps.length + 1, action: 'external_tool', tool: 'create_voice_call', ok: true, summary: `Issued call link (${session.token.slice(0, 8)}...)` });
        }
        if (!result.reply_text || /(مهند|الموظف|المهندس|فريقنا)\s*رح\s*يتواصل/i.test(result.reply_text) || (botAskedForCall && customerAgreed)) {
          result.reply_text = lang === 'en'
            ? 'Glad to help. Please complete this quick voice qualification first; if qualified, I will show available times, and your appointment is confirmed only after you choose a slot and booking succeeds:'
            : 'يسعدنا نرتبلك الموعد. نبدأ بمكالمة تأهيل صوتية قصيرة؛ وبعد اجتيازها بنعرض الأوقات المتاحة، ويتأكد الموعد بعد اختيارك ونجاح الحجز:';
        }
        const prematureBookingPromise = /(?:بمجرد|بعد|حالما|once|after|immediately)[\s\S]{0,120}(?:نثبت|بنثبت|سنثبت|رح نثبت|نحجز|سيتم تثبيت|موعدك الرسمي|confirm your appointment|book your appointment)|(?:تم\s*(?:تأكيد|حجز|تثبيت)|حجزت\s*لك|حجزتلك|(?:appointment|booking) is confirmed|(?:have|'ve) booked)/i;
        if (prematureBookingPromise.test(result.reply_text)) {
          result.reply_text = lang === 'en'
            ? 'Please complete this quick voice qualification first. If qualified, I will show available times; the appointment is confirmed only after you choose a slot and booking succeeds.'
            : 'خلينا نبدأ بمكالمة التأهيل الصوتية. إذا اجتزتها، بنعرض الأوقات المتاحة؛ ويتأكد الموعد بعد اختيارك ونجاح الحجز.';
        }
        if (!result.reply_text.includes(session.token)) {
          result.reply_text = `${result.reply_text}\n\n${lang === 'en' ? 'Call link' : 'رابط المكالمة'}: ${link}`;
        }
        result.ai_call_offered = true;
        result.scheduling = true; // not a handoff yet: the call comes first
        result.handoff_triggered = false;
      }
      // No calendar and no AI call (or AI call already completed): never jump straight to the handoff on "I want a consultation".
      // Ask for the customer's preferred time first, record it, then the team confirms it.
      if (!calendarBlock && (!conversation.id || callQualified) && !conversation.requested_meeting_time) {
        const lastBot = [...(conversation.messages || [])].reverse().find(m => m.sender === 'bot')?.content || '';
        const askedTime = /(أي يوم|اي يوم|أي وقت|اي وقت|يوم ووقت|الوقت اللي|which day|what time|which time|when suits|when works)/i.test(lastBot);
        const saysTime = /(\d{1,2}(:\d{2})?|بكرا|بكره|بعد بكرا|اليوم|الأحد|الاحد|الاثنين|الإثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت|الصبح|الظهر|العصر|المسا|بالليل|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|am|pm)/i.test(incomingMessage);
        if (!result.requested_time && askedTime && saysTime) result.requested_time = String(incomingMessage).trim().slice(0, 120);
        if (result.requested_time) {
          result.reply_text = lang === 'en'
            ? `Thank you! I have noted your request for a free consultation: ${result.requested_time}. Our team will contact you shortly to confirm the time.`
            : `تمام، سجّلت طلبك للاستشارة المجانية: ${result.requested_time}. فريقنا رح يتواصل معك قريباً لتأكيد الموعد.`;
          result.handoff_triggered = true;
          result.consultation_requested = true;
        } else if (wantsMeeting) {
          result.scheduling = true; // keep the conversation going: no generic handoff message
          if (!/[?؟]/.test(result.reply_text || '') || !/(يوم|وقت|day|time)/i.test(result.reply_text || '')) {
            result.reply_text = lang === 'en'
              ? 'Of course, Eng. Mohannad will contact you to arrange it. Which time suits you better, tomorrow or the day after?'
              : 'أكيد، المهندس مهند رح يتواصل معك ويرتب معك. أي وقت بناسبك أكثر، بكرا ولا بعد بكرا؟';
          }
        }
      }
      // Booking safety net (does not rely on the model remembering):
      if (calendarBlock) {
        const lastBot = [...(conversation.messages || [])].reverse().find(m => m.sender === 'bot')?.content || '';
        const mentionsAppointmentTime = /\d{1,2}:\d{2}|\d{1,2}\/\d{1,2}/.test(result.reply_text || '')
          && /(موعد|مواعيد|متاح|اجتماع|استشار|meeting|appointment|available|slot)/i.test(result.reply_text || '');
        if (wantsMeeting && mentionsAppointmentTime) {
          const allowed = new Set(calendarService.promptedSlots(calendarBlock));
          const mentioned = calendarService.offeredIn(result.reply_text);
          if (!mentioned.length || mentioned.some(slot => !allowed.has(slot))) {
            const options = [...allowed].slice(0, 2).map(slot => calendarService.label(calendarService.parseLocal(slot), lang));
            result.reply_text = options.length
              ? (lang === 'en' ? `The available times are: ${options.join(', ')}. Which one suits you?` : `الأوقات المتاحة حالياً: ${options.join('، ')}. أي وقت بناسبك؟`)
              : (lang === 'en' ? 'There are no free times in the coming days. Our team can help arrange a suitable time.' : 'ما في أوقات متاحة خلال الأيام القادمة حالياً. بقدر أطلب من الفريق يرتب وقت مناسب.');
            result.scheduling = true;
          }
        }
        // 1) The customer picked one of the times we just offered (or gave an exact date and time) → book it.
        const choice = calendarService.choiceFrom(incomingMessage, lastBot);
        if (!result.book_start && choice) result.book_start = choice;
        // 2) While a time is being agreed, the generic handoff message must not cut in.
        if (calendarService.offeredIn(lastBot).length || calendarService.offeredIn(result.reply_text).length) result.scheduling = true;
        // 3) The model may never claim a booking that did not happen.
        if (!result.book_start && /(تم|رح)\s*(حجز|تأكيد|أحجز|أكد)|حجزت(لك|لك)?|حجزتلك|is (booked|confirmed)|I(?:'| ha)ve booked|booking (is )?confirmed/i.test(result.reply_text || '')) {
          const s = await calendarService.suggestions(3, null, calendarService.mockFor(conversation)).catch(() => []);
          result.reply_text = s.length
            ? (lang === 'en' ? `Which of these times suits you: ${s.map(d => calendarService.label(d, 'en')).join(', ')}?` : `أي وقت من هدول بناسبك: ${s.map(d => calendarService.label(d, 'ar')).join('، ')}؟`)
            : (lang === 'en' ? 'Our team will contact you to fix the meeting time.' : 'رح يتواصل معك فريقنا لتحديد موعد الاجتماع.');
          result.scheduling = true;
        }
      }
      // The customer confirmed a time: book it for real (re-checked against the calendar).
      if (calendarBlock && result.book_start) {
        const booking = await calendarService.book({ start: result.book_start, conv: conversation, lang });
        toolsUsed.push('book_calendar_meeting');
        agentTraceSteps.push({
          step: agentTraceSteps.length + 1,
          action: 'external_tool',
          tool: 'book_calendar_meeting',
          ok: Boolean(booking.ok),
          summary: booking.ok ? `Booked slot ${result.book_start}` : 'Calendar slot conflict'
        });
        result.reply_text = booking.reply;
        if (booking.ok) {
          result.appointment = booking.appointment;
          result.consultation_requested = true;
          result.scheduling = false;
        } else {
          result.scheduling = true;
        }
      }
      if (result.handoff_triggered) {
        toolsUsed.push('request_human_approval');
        agentTraceSteps.push({ step: agentTraceSteps.length + 1, action: 'approval_gate', tool: 'request_human_approval', ok: true, summary: 'Queued for human sales approval' });
      }
      result.reply_text = customerMemoryService.removeAnsweredQuestions(result.reply_text, conversation);
      return {
        ...result,
        source: 'ai',
        agent_trace: this.buildAgentTrace({
          steps: agentTraceSteps,
          tools_used: toolsUsed,
          outcome: result.handoff_triggered ? 'pending_human_approval' : 'reply_sent',
          approval_required: Boolean(result.handoff_triggered)
        })
      };
    } catch (err) {
      if (err.message !== 'NO_AI_KEY') console.error('[AI] All providers failed — using the knowledge-file fallback.');
    }

    // Last resort (no working AI key): approved answers from the company files, never repeated.
    const fallback = this.ruleBasedReply(conversation, incomingMessage);
    toolsUsed.push('search_knowledge');
    agentTraceSteps.push({
      step: agentTraceSteps.length + 1,
      action: 'fallback_knowledge_engine',
      tool: 'search_knowledge',
      ok: true,
      summary: `stage=${fallback.lead_stage || 'discovery'}, prob=${Number(fallback.buying_probability) || 0}%`
    });
    if (fallback.handoff_triggered) {
      toolsUsed.push('request_human_approval');
      agentTraceSteps.push({ step: agentTraceSteps.length + 1, action: 'approval_gate', tool: 'request_human_approval', ok: true, summary: 'Queued for human sales approval' });
    }
    fallback.reply_text = customerMemoryService.removeAnsweredQuestions(fallback.reply_text, conversation);
    return {
      ...fallback,
      source: 'fallback',
      agent_trace: this.buildAgentTrace({
        steps: agentTraceSteps,
        tools_used: toolsUsed,
        mode: 'knowledge_fallback',
        outcome: fallback.handoff_triggered ? 'pending_human_approval' : 'reply_sent',
        approval_required: Boolean(fallback.handoff_triggered)
      })
    };
  }

  /**
   * Numbers in a reply that are not backed by the company files or the conversation.
   * price = a money amount (currency word/sign next to a number) that the files don't contain.
   */
  ungroundedNumbers(reply, source) {
    const toLatin = (t) => String(t || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
    const text = toLatin(reply).replace(/https?:\/\/\S+/g, ' ')
      .replace(/\b\d{1,2}:\d{2}\b/g, ' ') // clock times
      .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ') // dates like 16/11
      .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, ' ');
    const src = toLatin(source);
    const known = new Set((src.match(/\d[\d,.]*/g) || []).map(n => n.replace(/[,.]+$/, '').replace(/,/g, '')));
    const currency = /(دينار|دنانير|دولار|ريال|درهم|يورو|ليرة|JD|JOD|USD|SAR|AED|EUR|\$|€|£)/i;
    const out = [];
    let price = false;
    const re = /(\$|€|£)?\s?(\d[\d,.]*)\s*(%|٪|ألف|الف|k|K|دينار|دنانير|دولار|ريال|درهم|يورو|ليرة|JD|JOD|USD|SAR|AED|EUR)?/g;
    let m;
    while ((m = re.exec(text))) {
      const n = m[2].replace(/[,.]+$/, '').replace(/,/g, '');
      const unit = (m[1] || '') + (m[3] || '');
      const isPhone = n.replace(/\D/g, '').length >= 7;
      if (isPhone || (n.length < 2 && !unit)) continue; // phone numbers and single digits ("سؤال واحد", "3 خطوات") are fine
      if (known.has(n)) continue;
      out.push(m[0].trim());
      if (unit && currency.test(unit)) price = true;
    }
    // Words that announce a price next to any unknown number ("السعر 500", "بتكلف 300").
    if (!price && out.length && /(سعر|أسعار|اسعار|تكلف|بتكلف|كلفة|باقة|اشتراك|price|cost|package|plan)/i.test(text)) price = true;
    return { price, numbers: [...new Set(out)] };
  }

  /** Safe answers when the AI tried to invent something. */
  safeAnswer(kind, lang = 'ar', conversation = {}) {
    if (kind === 'price') {
      if (lang === 'en') return conversation.business_type
        ? 'Every system we build is tailored to your business, so we don\'t quote fixed prices in chat. The first step is a free 30-minute online consultation where we understand your needs and give you an exact plan and cost. Since I know your business type, what is your biggest challenge with lead follow-up or conversion?'
        : 'Every system we build is tailored to your business, so we don\'t quote fixed prices in chat. The first step is a free 30-minute online consultation where we understand your needs and give you an exact plan and cost. What kind of business do you run?';
      const faq = knowledgeService.findFaqAnswer('كم السعر');
      return this.formatFaqAnswer({ a: faq?.a || 'كل نظام بنبنيه بيكون مخصص حسب احتياج شغلك، لهيك ما بنعطي أسعار بالشات. أول خطوة جلسة استشارة مجانية (30 دقيقة أونلاين) بنفهم فيها احتياجك وبنعطيك خطة وتكلفة دقيقة. شو نوع شغلك؟' }, conversation);
    }
    return UNKNOWN_REPLY[lang === 'en' ? 'en' : 'ar'];
  }

  cleanAndParseJson(text, { fallbackReply = 'أهلاً وسهلاً بك! كيف بقدر أساعدك اليوم؟' } = {}) {
    const asText = (value) => {
      if (value === null || value === undefined) return null;
      const result = String(value).trim();
      return result ? result.slice(0, MAX_AI_FIELD_LENGTH) : null;
    };
    const asBool = (value) => value === true || value === 'true';
    const asProbability = (value, fallback = 40) => {
      const n = typeof value === 'string' ? Number(value.replace('%', '').trim()) : Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
    };
    const normalizeStage = (value, fallback = 'discovery') => {
      const stage = String(value || '').trim().toLowerCase();
      return VALID_LEAD_STAGES.has(stage) ? stage : fallback;
    };
    const normalizeClassification = (value, probability, fallback = 'Warm') => {
      const raw = String(value || '').trim().toLowerCase();
      const classification = raw.charAt(0).toUpperCase() + raw.slice(1);
      if (VALID_CLASSIFICATIONS.has(classification)) return classification;
      return probability >= 70 ? 'Hot' : probability >= 40 ? 'Warm' : fallback;
    };
    const normalize = (parsed) => {
      const probability = asProbability(parsed?.buying_probability, 40);
      const offerAiCall = asBool(parsed?.offer_ai_call);
      const scheduling = asBool(parsed?.scheduling);
      return {
        reply_text: asText(parsed?.reply_text) || fallbackReply,
        identified_problem: asText(parsed?.identified_problem),
        proposed_solution: asText(parsed?.proposed_solution),
        lead_stage: normalizeStage(parsed?.lead_stage),
        classification: normalizeClassification(parsed?.classification, probability),
        buying_probability: probability,
        // A model must not convert a scheduled/call-first turn into a handoff.
        handoff_triggered: !offerAiCall && !scheduling && asBool(parsed?.handoff_triggered),
        customer_name: asText(parsed?.customer_name),
        customer_phone: asText(parsed?.customer_phone),
        business_type: asText(parsed?.business_type),
        customer_requests: parsed?.customer_requests
          ? (Array.isArray(parsed.customer_requests) ? parsed.customer_requests.map(asText).filter(Boolean).join('، ') : asText(parsed.customer_requests))
          : null,
        customer_summary: asText(parsed?.customer_summary),
        objections: asText(parsed?.objections),
        company_name: asText(parsed?.company_name),
        customer_email: asText(parsed?.customer_email),
        consultation_requested: asBool(parsed?.consultation_requested),
        demo_requested: asBool(parsed?.demo_requested),
        scheduling,
        offer_ai_call: offerAiCall,
        requested_time: asText(parsed?.requested_time)?.slice(0, 120) || null,
        book_start: asText(parsed?.book_start),
        ...(parsed?.tool_call && typeof parsed.tool_call === 'object' && parsed.tool_call.name
          ? {
              tool_call: {
                name: String(parsed.tool_call.name).trim().slice(0, 64),
                args: parsed.tool_call.args && typeof parsed.tool_call.args === 'object' ? parsed.tool_call.args : {}
              },
              thought: asText(parsed?.thought)
            }
          : {})
      };
    };
    try {
      if (!text) throw new Error('Empty response');
      // Remove any markdown code fence if present
      let cleaned = text.trim();
      if (cleaned.startsWith('```json')) cleaned = cleaned.slice(7);
      if (cleaned.startsWith('```')) cleaned = cleaned.slice(3);
      if (cleaned.endsWith('```')) cleaned = cleaned.slice(0, -3);
      cleaned = cleaned.trim();

      return normalize(JSON.parse(cleaned));
    } catch (e) {
      console.warn('Failed to parse AI JSON, using fallback parser:', e.message);
      return normalize({ reply_text: fallbackReply, lead_stage: 'discovery', classification: 'Warm', buying_probability: 40 });
    }
  }

  // Intelligent fallback engine when AI keys are not yet provided or providers fail
  ruleBasedReply(conversation, text) {
    const t = normalizeArabic(text);
    const settings = storageService.getSettings();
    const rep = conversation.assigned_to_name || settings.handoff?.representative_name || 'م. مهند من قسم المبيعات';
    const handoffTpl = settings.handoff?.handoff_message || 
      'تمام، {rep} في شركة atlead رح يتواصل معك بأسرع وقت لمتابعة كافة التفاصيل وترتيب كل شيء معك. شكراً لاهتمامك وثقتك.';
    const handoffMsg = handoffTpl.replace(/\{rep\}/g, rep);

    const callService = require('./callService');
    const calendarService = require('./calendarService');
    const callOn = !!(conversation.id && callService.isActive());
    const callQualified = meetingUnlocked(conversation);

    // Keep this safeguard in the fallback too: a refused qualification call is not booking intent.
    if (voiceQualificationRefusalIntent(conversation, text)) return this.qualificationRefusalResult(conversation, text);

    // 0. If the bot asked for a preferred day/time and the customer provided a time:
    const lastBotMsg = [...(conversation.messages || [])].reverse().find(m => m.sender === 'bot')?.content || '';
    const askedTime = /(أي يوم|اي يوم|أي وقت|اي وقت|يوم ووقت|الوقت اللي|which day|what time|which time)/i.test(lastBotMsg);
    const saysTime = /(\d{1,2}(:\d{2})?|بكرا|بكره|بعد بكرا|اليوم|الأحد|الاحد|الاثنين|الإثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت|الصبح|الظهر|العصر|المسا|بالليل|tomorrow|today)/i.test(t);
    if (askedTime && saysTime && (!conversation.id || callQualified)) {
      return {
        reply_text: `تمام، سجّلت طلبك للاستشارة: ${text.trim()}. رح يتواصل معك م. مهند من قسم المبيعات لتأكيد الموعد وترتيب الاجتماع. شكراً لاهتمامك!`,
        lead_stage: 'qualified',
        classification: 'Hot',
        buying_probability: 85,
        handoff_triggered: true,
        requested_time: text.trim(),
        consultation_requested: true
      };
    }

    // 0.1 Check for customer clarifying they do not have a website:
    if (/ما (عنا|عندنا|عندي|فيه) موقع/i.test(t)) {
      return {
        reply_text: 'ولا يهمك، مش مشكلة أبداً! إحنا بنقدر نربط نظام المبيعات الذكي مباشرة مع واتساب وإنستغرام وفيسبوك بدون الحاجة لأي موقع، وبنقدر كمان نبنيلكم موقع أو منصة مخصصة بالكامل إذا حابين. شو أكتر قناة بيوصلكم عليها زبائن واستفسارات حالياً؟',
        lead_stage: 'discovery',
        classification: 'Warm',
        buying_probability: 50,
        handoff_triggered: false
      };
    }

    // 0.2 Check for greetings (never send handoff message on greetings):
    if (/^(مرحبا|مرحب|هلا|اهلا|اهلين|السلام|سلام|مسا|صباح|hi|hello|hey|هاي)[\s!.]*$/i.test(t)) {
      const rep = conversation.assigned_to_name || 'م. مهند من قسم المبيعات';
      const greetingReply = t.includes('السلام')
        ? 'وعليكم السلام ورحمة الله وأهلاً بك! تفضل، كيف بقدر أساعدك اليوم؟'
        : 'أهلاً وسهلاً بك! تفضل، كيف بقدر أساعدك اليوم؟';
      return {
        reply_text: conversation.handoff_at ? `${greetingReply} (إذا بتنتظر رد ${rep}، هو رح يتواصل معك قريباً، وأنا جاهز لأي استفسار هسا)` : greetingReply,
        lead_stage: conversation.lead_stage || 'discovery',
        classification: 'Warm',
        buying_probability: Number(conversation.interest_score) || 40,
        handoff_triggered: false
      };
    }

    // An explicit request for a person to contact the customer is not an
    // engineer-booking request and must not be blocked by voice qualification.
    const requestsHumanContact = /(?:تواصلوا? معي|اتصلوا? (?:فيي|بي|معي)|كلموني|احكوا معي|بدي احكي مع (?:موظف|حدا)|شخص حقيقي|\bcontact me\b|\bcall me\b|\btalk to (?:a person|someone|sales)\b)/i.test(t);
    const mentionsAppointment = /(?:موعد|استشار|اجتماع|مهندس|ديمو|demo|appointment|consultation|meeting|engineer)/i.test(t);
    if (requestsHumanContact && !mentionsAppointment) {
      const lang = this.detectLanguage(text);
      return {
        reply_text: lang === 'en'
          ? 'Of course, I’ve noted your request and the timing you mentioned for the team to coordinate with you. There’s no need to send your phone number again.'
          : 'أكيد، وصلتني رغبتك بالتواصل بالوقت اللي ذكرته. بسجل ملاحظتك للفريق ليتفق معك على التفاصيل، وما في داعي تبعت رقمك مرة ثانية.',
        identified_problem: 'طلب صريح للتواصل البشري',
        proposed_solution: null,
        lead_stage: 'handed_off',
        classification: 'Hot',
        buying_probability: Math.max(Number(conversation.interest_score) || 0, 70),
        handoff_triggered: true,
        customer_requests: /(?:الاسبوع|بعد اسبوع|next week|later|بعدين)/i.test(t)
          ? `طلب تواصل بشري في الوقت الذي حدده العميل: ${text.trim()}`
          : 'طلب تواصل بشري صريح',
        customer_phone: conversation.customer_phone || null
      };
    }

    // Check meeting / booking / deal triggers
    const wantsMeeting = /(احجز|أحجز|نحجز|حجز|موعد|استشار|اجتماع|مكالم|ديمو|demo|بدي ابدا|خلينا نبدا)/i.test(t);
    const agreementTriggers = [
      'اتفقنا', 'موافق', 'احجزلي', 'بدي احجز', 'حابب احجز', 'بدي استشاره', 'بدي ديمو', 'demo', 'جاهز اشتري',
      'بدي اشتري', 'بدي اشترك', 'بدي ابدا', 'خلينا نبدا', 'رقم الحساب', 'العقد', 'ابعتلي العقد', 'تواصلوا معي',
      'كلموني', 'اتصلوا فيي', 'مهند', 'بدي احكي مع حدا', 'بدي احكي مع موظف', 'شخص حقيقي', 'نرتب موعد', 'بدي موعد'
    ];

    if (wantsMeeting || agreementTriggers.some(trigger => t.includes(trigger))) {
      // 1. Mandatory qualification: AI call must come first if not done
      if (callOn && !callQualified) {
        const session = callService.createSession(conversation);
        const link = callService.publicUrl(session.token);
        return {
          reply_text: `يسعدنا نرتبلك الموعد. نبدأ بمكالمة تأهيل صوتية قصيرة؛ وبعد اجتيازها بنعرض الأوقات المتاحة، ويتأكد الموعد بعد اختيارك ونجاح الحجز:\n\nرابط المكالمة: ${link}`,
          offer_ai_call: true,
          ai_call_offered: true,
          scheduling: true,
          lead_stage: 'qualified',
          classification: 'Hot',
          buying_probability: 80,
          handoff_triggered: false
        };
      }

      // An unavailable call link is not permission to skip qualification or collect a meeting time.
      if (conversation.id && !callQualified) {
        return {
          reply_text: 'مكالمة التأهيل الصوتية شرط قبل ترتيب موعد المهندس، لكن رابطها غير متاح حالياً. لا أستطيع تأكيد موعد قبل إتمام التأهيل؛ يرجى المحاولة لاحقاً.',
          scheduling: true,
          lead_stage: conversation.lead_stage || 'discovery',
          classification: conversation.classification || 'Warm',
          buying_probability: Number(conversation.interest_score) || 40,
          handoff_triggered: false,
          requested_time: null,
          consultation_requested: false
        };
      }

      // 2. Qualification is complete: schedule engineer meeting
      if (callQualified || wantsMeeting) {
        return {
          reply_text: this.detectLanguage(text) === 'en'
            ? 'Of course, Eng. Mohannad will contact you to arrange it. Which time suits you better, tomorrow or the day after?'
            : 'أكيد، المهندس مهند رح يتواصل معك ويرتب معك. أي وقت بناسبك أكثر، بكرا ولا بعد بكرا؟',
          scheduling: true,
          lead_stage: 'qualified',
          classification: 'Hot',
          buying_probability: 85,
          handoff_triggered: false
        };
      }

      return {
        reply_text: handoffMsg,
        identified_problem: 'طلب موعد استشارة / جاهزية للاتفاق',
        proposed_solution: 'AI Sales Systems Implementation',
        lead_stage: 'deal_closing',
        classification: 'Hot',
        buying_probability: 95,
        handoff_triggered: true,
        customer_name: null,
        customer_phone: null
      };
    }

    const base = {
      identified_problem: null,
      proposed_solution: null,
      lead_stage: 'discovery',
      classification: 'Warm',
      buying_probability: 40,
      handoff_triggered: false
    };

    // If the customer already had a handoff and sends an acknowledgment:
    if (conversation.handoff_at) {
      const rep = conversation.assigned_to_name || 'م. مهند من قسم المبيعات';
      const ackWords = /^(اه|اي|اوك|تمام|اوكي|شكرا|يسلمو|يعطيك العافية|الله يعافيك|ماشي|حبيبي|تسلم|ok|yes|thanks|thank you)/i;
      if (ackWords.test(t) && !/^(السلام|سلام|مرحبا|هلا|صباح|مساء|ما عنا|ما عندنا|ما عندي|بدي|كم|وين|كيف)/i.test(t)) {
        return {
          ...base,
          reply_text: `أهلاً بك دائماً! مثل ما أكدنا معك، ${rep} رح يتواصل معك بأقرب وقت لمتابعة كافة التفاصيل. إذا خطر ببالك أي استفسار ثاني أنا بالخدمة 🙏`,
          lead_stage: 'handed_off',
          classification: 'Hot',
          buying_probability: Number(conversation.interest_score) || 90,
          handoff_triggered: false
        };
      }
    }

    // Replies this bot already sent in this conversation — never send the same one twice.
    const sentReplies = (conversation.messages || [])
      .filter(m => m.sender !== 'customer' && m.sender !== 'agent')
      .map(m => m.content || '');
    const alreadySent = (reply) => sentReplies.some(s => normalizeArabic(s) === normalizeArabic(reply));

    // Answer from the company knowledge files (approved FAQ).
    const matchedFaq = knowledgeService.findFaqAnswer(text);
    const repeatedFaq = this.findPreviouslyAnsweredFaq(conversation, text, matchedFaq);
    const faq = repeatedFaq || knowledgeService.findFaqAnswer(text, { exclude: sentReplies });
    if (faq) {
      const pricing = /سعر|تكلف|كلفه|price|cost/.test(normalizeArabic(faq.q));
      return {
        ...base,
        reply_text: this.formatFaqAnswer(faq, conversation, !!repeatedFaq),
        identified_problem: pricing ? 'استفسار عن الأسعار' : faq.q,
        proposed_solution: pricing ? 'جلسة استشارة مجانية لتحديد الحل والتكلفة' : null,
        buying_probability: pricing ? 55 : 45
      };
    }

    // First message: welcome.
    const welcome = 'أهلاً وسهلاً! معك المساعد الذكي من atlead. إحنا بنبني أنظمة مبيعات ذكية ومخصصة للشركات. شو نوع شغلك، وشو أكتر شي بيتعبك بالمبيعات أو بمتابعة العملاء؟';
    if (!sentReplies.length && !alreadySent(welcome)) {
      return { ...base, reply_text: welcome, lead_stage: 'new', classification: 'Cold', buying_probability: 30 };
    }

    // No provider/FAQ answer: acknowledge statements without manufacturing a
    // sales question; for a real unknown question, be transparent without
    // requesting a phone number or promising an unconfigured callback.
    const lang = this.detectLanguage(text);
    const directQuestion = /[?؟]/.test(text) || /(?:^|\s)(?:كم|شو|ايش|كيف|وين|متى|ليش|هل|what|how|where|when|why|which|price|cost)(?:\s|$)/i.test(t);
    return {
      ...base,
      reply_text: directQuestion
        ? UNKNOWN_REPLY[lang === 'en' ? 'en' : 'ar']
        : (lang === 'en'
          ? 'Thanks for explaining. I’ve taken that into account, and I’m here whenever you’d like to continue.'
          : 'تمام، شكراً إنك وضّحتلي. أخذت كلامك بعين الاعتبار، وأنا موجود إذا حبيت تكمل.'),
      buying_probability: Number(conversation.interest_score) || 40
    };
  }

  // Audio transcription (Voice notes & browser WAV calls)
  async transcribeBuffer(audioBuffer, mimeType = 'audio/ogg') {
    if (!audioBuffer || !audioBuffer.length) return null;
    const prompt = 'أنت خبير تفريغ صوتي دقيق للغة العربية واللهجة الأردنية والإنجليزية. قم بتفريغ هذا التسجيل الصوتي بدقة تامة واكتب النص المنطوق فقط بدون أي مقدمات أو تعليقات إضافية (وإذا كان المقطع صمتاً تاماً أعد فراغاً):';
    for (const p of this.getProviders()) {
      try {
        if (p.type === 'gemini') {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent?key=${p.key}`;
          const res = await axios.post(url, {
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: audioBuffer.toString('base64') } }] }]
          }, { timeout: 35000 });
          const t = res.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (t) return t;
        } else if (p.type === 'openrouter') {
          const fmt = /mpeg|mp3/.test(mimeType) ? 'mp3' : /wav/.test(mimeType) ? 'wav' : /mp4|m4a|aac/.test(mimeType) ? 'm4a' : /webm/.test(mimeType) ? 'webm' : 'ogg';
          for (const audioModel of ['google/gemini-3.5-flash', 'google/gemini-3.8-flash', 'google/gemini-2.5-flash-lite']) {
            try {
              const res = await axios.post(`${OPENAI_COMPATIBLE.openrouter.base}/chat/completions`, {
                model: audioModel,
                messages: [{ role: 'user', content: [
                  { type: 'text', text: prompt },
                  { type: 'input_audio', input_audio: { data: audioBuffer.toString('base64'), format: fmt } }
                ] }]
              }, { headers: { Authorization: `Bearer ${p.key}` }, timeout: 40000 });
              const t = String(res.data?.choices?.[0]?.message?.content || '').trim();
              if (t) return t;
              break;
            } catch (modelErr) {
              const msg = modelErr.response?.data?.error?.message || modelErr.message;
              if (!(/no longer available|not a valid model|no endpoints found/i.test(String(msg)) || modelErr.response?.status === 404)) throw modelErr;
            }
          }
        } else if (p.type === 'openai' || p.type === 'groq') {
          const form = new FormData();
          const ext = (mimeType.split('/')[1] || 'ogg').split(';')[0];
          form.append('file', new Blob([audioBuffer], { type: mimeType }), `voice.${ext === 'mpeg' ? 'mp3' : ext}`);
          form.append('model', p.type === 'groq' ? 'whisper-large-v3' : 'whisper-1');
          form.append('language', 'ar');
          const res = await axios.post(`${OPENAI_COMPATIBLE[p.type].base}/audio/transcriptions`, form, {
            headers: { Authorization: `Bearer ${p.key}` }, timeout: 35000
          });
          const t = String(res.data?.text || '').trim();
          if (t) return t;
        }
      } catch (err) {
        console.error(`[AI] ${p.label} transcription failed:`, err.response?.data?.error?.message || err.message);
      }
    }
    // No transcription engine available: don't invent content, just flag it.
    return null;
  }

  async transcribeAudio(audioFilePath, mimeType = 'audio/ogg') {
    let audioBuffer;
    try {
      audioBuffer = fs.readFileSync(audioFilePath);
    } catch {
      return null;
    }
    return this.transcribeBuffer(audioBuffer, mimeType);
  }

  /**
   * Understand an image the customer sent (screenshot, product photo, document...).
   * Returns a short Arabic description, or null if no vision-capable key / disabled.
   */
  async describeImage(filePath, mimeType = 'image/jpeg') {
    const aiConfig = storageService.getSettings().ai || {};
    if (aiConfig.image_understanding_enabled === false) return null;
    let buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch {
      return null;
    }
    if (buffer.length > 7 * 1024 * 1024) return null; // too big for inline upload
    const prompt = 'العميل بعث هذه الصورة بمحادثة مبيعات. صف محتواها باختصار (جملتين كحد أقصى) بالعربي: شو بتعرض؟ وإذا فيها نص أو أرقام مهمة أو رسالة خطأ اكتبها. بدون مقدمات.';
    const base64 = buffer.toString('base64');
    const mime = /^image\/(jpeg|png|webp|gif)$/.test(mimeType) ? mimeType : 'image/jpeg';

    for (const p of this.getProviders()) {
      try {
        let text = '';
        if (p.type === 'gemini') {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent?key=${p.key}`;
          const res = await axios.post(url, {
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64 } }] }]
          }, { timeout: 30000 });
          text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        } else if (p.type === 'anthropic') {
          const res = await axios.post('https://api.anthropic.com/v1/messages', {
            model: p.model,
            max_tokens: 300,
            messages: [{ role: 'user', content: [
              { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } },
              { type: 'text', text: prompt }
            ] }]
          }, { headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' }, timeout: 30000 });
          text = (res.data?.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
        } else if (p.type === 'openai' || p.type === 'openrouter') {
          const res = await axios.post(`${OPENAI_COMPATIBLE[p.type].base}/chat/completions`, {
            model: p.model,
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }] }],
            max_tokens: 200
          }, { headers: { Authorization: `Bearer ${p.key}` }, timeout: 30000 });
          text = res.data?.choices?.[0]?.message?.content;
        }
        if (String(text || '').trim()) return String(text).trim();
      } catch (err) {
        console.error(`[AI] ${p.label} image failed:`, err.response?.data?.error?.message || err.message);
      }
    }
    return null;
  }

  // Builds the text the bot "sees" for an image message.
  imageMessageText(caption, description) {
    const parts = [];
    if (caption) parts.push(caption);
    parts.push(description ? `[صورة من العميل: ${description}]` : '[العميل بعث صورة]');
    return parts.join('\n');
  }

  /**
   * Look at images and answer in JSON (used to learn the page's visual identity).
   * images = data URLs. Tries every configured provider that can read images.
   */
  async visionJson(system, prompt, images = [], { timeout = 90000 } = {}) {
    let lastErr = new Error('NO_AI_KEY');
    for (const p of this.getProviders()) {
      try {
        let text = '';
        if (p.type === 'gemini') {
          const parts = [{ text: prompt }, ...images.map(u => ({ inline_data: { mime_type: u.slice(5, u.indexOf(';')), data: u.split(',')[1] } }))];
          const res = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent?key=${p.key}`, {
            systemInstruction: { parts: [{ text: system }] }, contents: [{ parts }],
            generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
          }, { timeout });
          text = res.data?.candidates?.[0]?.content?.parts?.map(x => x.text || '').join('') || '';
        } else if (p.type === 'anthropic') {
          const res = await axios.post('https://api.anthropic.com/v1/messages', {
            model: p.model, max_tokens: 2500, temperature: 0.3, system: `${system}\n\nأعد JSON صالح فقط.`,
            messages: [{ role: 'user', content: [
              ...images.map(u => ({ type: 'image', source: { type: 'base64', media_type: u.slice(5, u.indexOf(';')), data: u.split(',')[1] } })),
              { type: 'text', text: prompt }
            ] }]
          }, { headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' }, timeout });
          text = (res.data?.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
        } else if (p.type === 'openai' || p.type === 'openrouter') {
          const res = await axios.post(`${OPENAI_COMPATIBLE[p.type].base}/chat/completions`, {
            model: p.model, temperature: 0.3, response_format: { type: 'json_object' },
            messages: [{ role: 'system', content: system }, { role: 'user', content: [
              { type: 'text', text: prompt }, ...images.map(u => ({ type: 'image_url', image_url: { url: u } }))
            ] }]
          }, { headers: { Authorization: `Bearer ${p.key}` }, timeout });
          text = res.data?.choices?.[0]?.message?.content || '';
        } else continue;
        let c = String(text).trim().replace(/^```(json)?/, '').replace(/```$/, '').trim();
        const a = c.indexOf('{'); const b = c.lastIndexOf('}');
        if (a >= 0 && b > a) c = c.slice(a, b + 1);
        return JSON.parse(c);
      } catch (err) {
        lastErr = err;
        console.error(`[AI] ${p.label} vision failed:`, err.response?.data?.error?.message || err.message);
      }
    }
    throw lastErr;
  }

  /**
   * OpenRouter balance straight from OpenRouter: account credits/usage and this key's own limit.
   * Returns null when there is no OpenRouter key.
   */
  async openRouterBalance() {
    const p = this.getProviders().find(x => x.type === 'openrouter');
    if (!p) return null;
    const get = (path) => axios.get(`https://openrouter.ai/api/v1/${path}`, { headers: { Authorization: `Bearer ${p.key}` }, timeout: 15000 }).then(r => r.data?.data);
    const [credits, key] = await Promise.all([get('credits').catch(e => ({ error: e.response?.data?.error?.message || e.message })), get('key').catch(() => null)]);
    const total = Number(credits?.total_credits);
    const used = Number(credits?.total_usage);
    return {
      account_remaining: Number.isFinite(total - used) ? Math.round((total - used) * 100) / 100 : null,
      account_total: Number.isFinite(total) ? total : null,
      key_limit: key?.limit ?? null,
      key_remaining: key?.limit_remaining ?? null,
      key_label: key?.label || '',
      error: credits?.error || null
    };
  }

  // Generic "give me JSON" call used for comment analysis.
  async callJson(systemPrompt, userPrompt) {
    if (!this.getProviders().length) return null;
    const { text } = await this.chatWithFailover(systemPrompt, [], userPrompt, { json: true, temperature: 0.4, timeout: 20000 });
    let c = String(text || '').trim().replace(/^```json/, '').replace(/^```/, '').replace(/```$/, '').trim();
    const start = c.indexOf('{'); const end = c.lastIndexOf('}');
    if (start > 0 || (end >= 0 && end < c.length - 1)) c = c.slice(start, end + 1);
    return JSON.parse(c);
  }

  async analyzeComment(commentText, { userName = '', platform = 'facebook' } = {}) {
    const settings = storageService.getSettings();
    const metaConfig = settings.meta || {};

    // 1. AI analysis (when an API key is configured)
    try {
      const kb = knowledgeService.getSystemPrompt();
      const system = `${kb}

أنت الآن ترد على تعليق عام على منشور ${platform === 'instagram' ? 'إنستغرام' : 'فيسبوك'} لشركة atlead.
القواعد:
- إذا كان التعليق استفساراً عن الشغل أو الخدمات أو الأسعار أو طلب تفاصيل أو تواصل: is_interested = true.
  - public_reply: رد عام قصير ولطيف باللهجة الأردنية يقول له إننا رح نتواصل معه على الخاص (لا تذكر أسعار أو تفاصيل في الرد العام).
  - auto_dm: أول رسالة خاصة نبعثها له، ترحب به وتجاوب على استفساره باختصار وتسأله سؤال استكشافي واحد عن شغله.
- إذا كان التعليق مجرد تفاعل (شكر، إعجاب، منشن لصديق، إيموجي): is_interested = false، و public_reply رد شكر قصير، و auto_dm فارغ.
- إذا كان التعليق سلبياً أو سباماً: is_interested = false، sentiment = "negative"، public_reply رد مهذب جداً أو فارغ.
أعد JSON فقط بالشكل: {"is_interested": bool, "sentiment": "interested|neutral|negative|inquiry", "public_reply": "...", "auto_dm": "..."}`;
      const result = await this.callJson(system, `اسم المعلّق: ${userName || 'غير معروف'}\nنص التعليق: "${commentText}"`);
      if (result && typeof result.is_interested === 'boolean') {
        return {
          is_interested: result.is_interested,
          sentiment: result.sentiment || (result.is_interested ? 'interested' : 'neutral'),
          public_reply: result.public_reply || '',
          auto_dm: result.auto_dm || metaConfig.auto_dm_template || ''
        };
      }
    } catch (err) {
      console.warn('AI comment analysis failed, using keyword fallback:', err.response?.data?.error?.message || err.message);
    }

    // 2. Keyword fallback
    const lower = (commentText || '').toLowerCase();

    // Keywords that show commercial interest or inquiry
    const interestKeywords = [
      'سعر', 'اسعار', 'بكم', 'تفاصيل', 'مهتم', 'كم', 'حجز', 'تواصل', 
      'شراء', 'خدمة', 'عرض', 'شات بوت', 'سيستم', 'واتساب', 'demo', 
      'price', 'cost', 'interested', 'details', 'how much', 'info'
    ];

    const isInterested = interestKeywords.some(kw => lower.includes(kw));

    const publicReply = isInterested
      ? metaConfig.comment_reply_template || 'أهلاً بك! تم إرسال كافة التفاصيل ورابط التواصل على الخاص (DM) لخدمتك بأفضل شكل 🚀'
      : 'شكراً لتعليقك وتفاعلك معنا في atlead! يسعدنا دائماً تواصلكم.';

    const privateDm = metaConfig.auto_dm_template || 
      'أهلاً وسهلاً بك! لاحظنا اهتمامك بتطوير أنظمة المبيعات الذكية لشركتك. معك المساعد الذكي من شركة atlead، كيف نقدر نساعدك ونطور مبيعاتك اليوم؟';

    return {
      is_interested: isInterested,
      sentiment: isInterested ? 'interested' : 'neutral',
      public_reply: publicReply,
      auto_dm: privateDm
    };
  }
}

module.exports = new AiService();
