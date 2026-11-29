const crypto = require('crypto');
const storageService = require('./storageService');
const supabaseService = require('./supabaseService');
const aiService = require('./aiService');
const crmService = require('./crmService');
const replyEngine = require('./replyEngine');

const TYPES = new Set(['text', 'textarea', 'number', 'email', 'tel', 'select']);
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const safeSlug = (v) => String(v || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const digits = (v) => String(v || '').replace(/\D/g, '');
const canonicalPhone = (v) => { let d = digits(v).replace(/^00/, ''); if (/^0[789]\d{8}$/.test(d)) d = `962${d.slice(1)}`; return d ? `+${d}` : ''; };
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

function starterFields() {
  return [
    { id: 'name', key: 'name', label: 'الاسم الكامل', label_en: 'Full name', type: 'text', required: true },
    { id: 'phone', key: 'phone', label: 'رقم واتساب', label_en: 'WhatsApp number', type: 'tel', required: true },
    { id: 'business_type', key: 'business_type', label: 'شو طبيعة شغلك أو نشاطك؟', label_en: 'What does your business do?', type: 'text', required: true },
    { id: 'inquiries_monthly', key: 'inquiries_monthly', label: 'تقريباً كم استفسار أو عميل محتمل بيوصلك بالشهر؟', label_en: 'About how many inquiries or leads do you get per month?', type: 'number', required: false },
    { id: 'challenge', key: 'challenge', label: 'شو أكبر تحدي بتواجهه بمتابعة العملاء؟', label_en: 'What is your biggest challenge following up with customers?', type: 'textarea', required: true },
    { id: 'current_tools', key: 'current_tools', label: 'شو الأدوات أو المنصات اللي بتستخدمها حالياً؟', label_en: 'Which tools or platforms do you use today?', type: 'text', required: false },
    { id: 'goals', key: 'goals', label: 'شو النتيجة اللي حاب توصلها؟', label_en: 'What result are you hoping to achieve?', type: 'textarea', required: false }
  ];
}

class FormService {
  list() {
    const forms = storageService.getSettings().lead_forms;
    return Array.isArray(forms) ? forms : [];
  }

  get(slug, { includeInactive = false } = {}) {
    const key = String(slug || '').toLowerCase();
    return this.list().find(form => form.slug === key && (includeInactive || form.active !== false)) || null;
  }

  publicForm(form) {
    if (!form) return null;
    const oldArabicDescriptions = new Set([
      'احكيلنا عن نشاطك واحتياجك، وبعد الإرسال بكمل معك مساعد atlead مباشرةً.',
      'احكيلنا عن نشاطك واحتياجك. بعد الإرسال بكمل معك مساعد atlead مباشرةً.'
    ]);
    const oldEnglishDescription = 'Tell us about your business and needs. After submitting, atlead AI will continue the conversation with you.';
    let description = form.description || '';
    if (oldArabicDescriptions.has(description)) description = 'احكيلنا عن نشاطك واحتياجك، وبعد الإرسال يوصلك رد مساعد atlead على WhatsApp.';
    if (description === oldEnglishDescription) description = 'Tell us about your business and needs. After submitting, atlead AI will follow up with you on WhatsApp.';
    return { id: form.id, slug: form.slug, title: form.title, description, submit_label: form.submit_label || '', success_title: form.success_title || '', fields: form.fields, active: form.active !== false };
  }

  starter() {
    return {
      title: 'استفسار عن خدمات atlead',
      description: 'احكيلنا عن نشاطك واحتياجك، وبعد الإرسال يوصلك رد مساعد atlead على WhatsApp.',
      submit_label: 'إرسال النموذج',
      success_title: 'تم تعبئة النموذج بنجاح',
      fields: starterFields()
    };
  }

  normalize(input = {}, existing = null) {
    const title = clip(input.title, 100);
    if (title.length < 2) throw new Error('اكتب عنواناً للنموذج.');
    const fieldsIn = Array.isArray(input.fields) ? input.fields : [];
    if (!fieldsIn.length || fieldsIn.length > 24) throw new Error('أضف من 1 إلى 24 حقلاً للنموذج.');
    const fields = fieldsIn.map((raw, i) => {
      const id = /^[a-z0-9_-]{1,48}$/i.test(String(raw.id || '')) ? String(raw.id) : `field_${i + 1}`;
      let key = safeSlug(raw.key || id).replace(/-/g, '_');
      if (!key) key = `field_${i + 1}`;
      const type = TYPES.has(raw.type) ? raw.type : 'text';
      const label = clip(raw.label, 100);
      const label_en = clip(raw.label_en, 100);
      if (!label && !label_en) throw new Error(`اكتب عنوان الحقل رقم ${i + 1}.`);
      const options = type === 'select' ? [...new Set((Array.isArray(raw.options) ? raw.options : []).map(x => clip(x, 80)).filter(Boolean))].slice(0, 20) : [];
      if (type === 'select' && options.length < 2) throw new Error(`أضف خيارين على الأقل للحقل ${label || label_en}.`);
      return { id, key, label: label || label_en, label_en: label_en || label, type, required: !!raw.required, options };
    });
    if (new Set(fields.map(f => f.key)).size !== fields.length) throw new Error('يوجد حقلان لهما المفتاح نفسه.');
    if (!fields.some(f => f.key === 'name')) throw new Error('يجب أن يحتوي النموذج على حقل الاسم (name).');
    if (!fields.some(f => f.key === 'phone' && f.type === 'tel')) throw new Error('يجب أن يحتوي النموذج على رقم واتساب (phone).');

    const id = existing?.id || (/^form_[a-f0-9]{8,}$/i.test(String(input.id || '')) ? String(input.id) : `form_${crypto.randomBytes(6).toString('hex')}`);
    const requestedSlug = safeSlug(input.slug || title) || `form-${crypto.randomBytes(3).toString('hex')}`;
    const slug = existing?.slug || requestedSlug;
    const duplicate = this.list().find(f => f.slug === slug && f.id !== id);
    if (duplicate) throw new Error('رابط النموذج مستخدم مسبقاً؛ غيّر العنوان أو الرابط.');
    return {
      id, slug, title,
      description: clip(input.description, 360),
      submit_label: clip(input.submit_label, 80) || 'أرسل المعلومات',
      success_title: clip(input.success_title, 100) || 'وصلت إجاباتك',
      fields,
      active: input.active !== false,
      created_at: existing?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  }

  save(input = {}) {
    const existing = input.id ? this.list().find(f => f.id === String(input.id)) : null;
    if (input.id && !existing) throw new Error('النموذج غير موجود.');
    const form = this.normalize(input, existing);
    const forms = this.list();
    const index = forms.findIndex(f => f.id === form.id);
    if (index >= 0) forms[index] = form; else forms.unshift(form);
    storageService.updateSettings({ lead_forms: forms });
    return form;
  }

  remove(id) {
    const before = this.list();
    const after = before.filter(form => form.id !== String(id));
    if (after.length === before.length) return false;
    storageService.updateSettings({ lead_forms: after });
    return true;
  }

  validateAnswers(form, raw = {}) {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const answers = {};
    const errors = {};
    for (const field of form.fields) {
      let value = clip(input[field.key], field.type === 'textarea' ? 1600 : 400);
      if (field.type === 'select' && value && !field.options.includes(value)) value = '';
      if (field.required && !value) errors[field.key] = true;
      if (field.type === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) errors[field.key] = true;
      if (field.type === 'tel' && value && digits(value).length < 7) errors[field.key] = true;
      if (field.type === 'number' && value && (!Number.isFinite(Number(value)) || Number(value) < 0)) errors[field.key] = true;
      if (value) answers[field.key] = value;
    }
    if (input.company_website) errors.spam = true;
    return { answers, errors };
  }

  _findValue(form, answers, pattern) {
    for (const field of form.fields) {
      if (pattern.test(`${field.key} ${field.label} ${field.label_en}`) && answers[field.key]) return answers[field.key];
    }
    return '';
  }

  _summary(form, answers) {
    return [
      `إجابات نموذج ${form.title}:`,
      ...form.fields.filter(field => answers[field.key]).map(field => `${field.label}: ${answers[field.key]}`)
    ].join('\n').slice(0, 16000);
  }

  async submit(slug, raw = {}) {
    const form = this.get(slug);
    if (!form) return { ok: false, status: 404, error: 'form_not_found' };
    if (raw.whatsapp_opt_in !== true && String(raw.whatsapp_opt_in || '').toLowerCase() !== 'true') {
      return { ok: false, status: 400, errors: { whatsapp_opt_in: true } };
    }
    const { answers, errors } = this.validateAnswers(form, raw.answers);
    if (Object.keys(errors).length) return { ok: false, status: 400, errors };
    const name = answers.name;
    const phone = answers.phone;
    if (!name || digits(phone).length < 7) return { ok: false, status: 400, errors: { ...errors, ...(!name ? { name: true } : {}), ...(!phone || digits(phone).length < 7 ? { phone: true } : {}) } };

    const normalizedPhone = canonicalPhone(phone);
    const externalId = `form_${digits(normalizedPhone)}`;
    const whatsappExternalId = digits(normalizedPhone);
    let existing = storageService.getConversationByChannelUser('whatsapp', whatsappExternalId)
      || storageService.getConversationByChannelUser('website', externalId)
      || storageService.getConversations().find(c => canonicalPhone(c.customer_phone) === normalizedPhone);
    if (supabaseService.isEnabled()) {
      const remote = await supabaseService.fetchConversationWithHistory('whatsapp', whatsappExternalId, 100)
        || await supabaseService.fetchConversationWithHistory('website', externalId, 100)
        || await supabaseService.fetchConversationByPhone(normalizedPhone, 100);
      if (remote) existing = storageService.saveConversation(remote);
    }
    const conversationChannel = existing?.channel || 'whatsapp';
    const conversationExternalId = existing?.external_user_id || (conversationChannel === 'whatsapp' ? whatsappExternalId : externalId);
    let conv = existing || storageService.saveConversation({
      channel: conversationChannel, external_user_id: conversationExternalId, customer_name: name, customer_phone: normalizedPhone,
      lead_stage: 'prospect', classification: 'Warm', interest_score: 35, is_bot_active: true,
      source: 'lead_form', messages: []
    });
    const priorAnswers = conv.form_answers && typeof conv.form_answers === 'object' ? conv.form_answers : {};
    const priorLabels = conv.form_answer_labels && typeof conv.form_answer_labels === 'object' ? conv.form_answer_labels : {};
    const priorLabelsEn = conv.form_answer_labels_en && typeof conv.form_answer_labels_en === 'object' ? conv.form_answer_labels_en : {};
    const mergedAnswers = { ...priorAnswers, ...answers };
    const labels = { ...priorLabels, ...Object.fromEntries(form.fields.map(field => [field.key, field.label])) };
    const labelsEn = { ...priorLabelsEn, ...Object.fromEntries(form.fields.map(field => [field.key, field.label_en])) };
    const botShouldRun = existing?.is_bot_active !== false && existing?.pause_reason !== 'human_reply';
    const business = this._findValue(form, answers, /business|industry|activity|نشاط|شغل|مجال/iu);
    const problem = this._findValue(form, answers, /challenge|problem|issue|تحدي|مشكلة|عائق/iu);
    const company = this._findValue(form, answers, /company|brand|store|business.?name|شركة|مشروع|اسم.*نشاط/iu);
    const msgText = this._summary(form, answers);
    const startedAt = new Date().toISOString();
    conv = storageService.saveConversation({
      id: conv.id, channel: conversationChannel, external_user_id: conversationExternalId,
      customer_name: name, customer_phone: normalizedPhone,
      ...(answers.email ? { customer_email: answers.email } : {}),
      ...(business ? { business_type: business } : {}),
      ...(problem ? { identified_problem: problem } : {}),
      ...(company ? { company_name: company } : {}),
      form_id: form.id, form_slug: form.slug, form_title: form.title,
      form_answers: mergedAnswers, form_answer_labels: labels, form_answer_labels_en: labelsEn,
      customer_requests: [existing?.customer_requests, msgText].filter(Boolean).join(' | ').slice(-4000),
      whatsapp_opt_in: true, whatsapp_opt_in_at: startedAt,
      form_submitted_at: startedAt, form_source: 'shareable_form',
      lead_stage: existing?.lead_stage || 'prospect',
      classification: existing?.classification || 'Warm',
      interest_score: Math.max(Number(existing?.interest_score) || 0, 35),
      is_bot_active: botShouldRun,
      ...(existing?.pause_reason === 'form' ? { pause_reason: null } : {})
    });
    const customerMsg = storageService.addMessage(conv.id, { sender: 'customer', content: msgText, source: 'lead_form' });
    await supabaseService.saveConversation(conv).catch(() => null);
    supabaseService.saveMessage(customerMsg, conv.id).catch(() => null);
    await this._flushCustomerData(conv.id);

    let customerWhatsApp = { ok: false, skipped: true, error: 'bot_paused' };
    if (botShouldRun) {
      let aiResult;
      try {
        aiResult = await this._generateReply(storageService.getConversationById(conv.id) || conv, customerMsg.content);
      } catch (err) {
        console.warn('[Forms] AI follow-up generation failed:', err.message);
        aiResult = { reply_text: `أهلاً ${name}، شكراً لإكمال نموذج atlead. استلمت إجاباتك وسأتابع معك هنا على WhatsApp.` };
      }
      const rawReply = String(aiResult.reply_text || `أهلاً ${name}، شكراً لإكمال نموذج atlead. استلمت إجاباتك وسأتابع معك هنا على WhatsApp.`).trim();
      const replyText = rawReply.length > 900 ? `${rawReply.slice(0, 899).trimEnd()}…` : rawReply;
      try {
        customerWhatsApp = await require('./whatsappService').sendFormFollowup(storageService.getConversationById(conv.id) || conv, replyText);
      } catch (err) {
        customerWhatsApp = { ok: false, error: err.message };
      }
      if (!customerWhatsApp.ok) console.warn(`[Forms] Customer WhatsApp follow-up not sent for ${conv.id}: ${customerWhatsApp.error || 'send_failed'}`);
      const botMsg = storageService.addMessage(conv.id, {
        sender: 'bot', content: replyText, media_type: 'text',
        external_message_id: customerWhatsApp.external_message_id || null,
        delivery_status: customerWhatsApp.ok ? 'sent' : 'failed', source: 'lead_form_ai'
      });
      supabaseService.saveMessage(botMsg, conv.id).catch(() => null);
      const updated = storageService.getConversationById(conv.id) || conv;
      await replyEngine.applyAiState(updated, aiResult, false).catch(err => console.warn('[Forms] CRM update:', err.message));
    }
    await crmService.upsertLead(conv.id).catch(() => null);
    await crmService.handoff(conv.id, `طلب تواصل من خدمة العملاء عبر النموذج: ${form.title}`).catch(err => console.warn('[Forms] customer-service handoff:', err.message));
    const notificationConv = storageService.getConversationById(conv.id) || conv;
    const teamWhatsApp = await require('./notificationService').notifyFormLeadOnWhatsApp(notificationConv, form)
      .catch(err => ({ ok: false, error: err.message }));
    if (!teamWhatsApp.ok && !teamWhatsApp.skipped) console.warn('[Forms] WhatsApp team notification failed:', teamWhatsApp.error);
    await this._flushCustomerData(conv.id);
    return { ok: true };
  }

  async _flushCustomerData(convId) {
    if (!supabaseService.isEnabled()) return null;
    const sync = require('./supabaseSync');
    const result = await sync.flush();
    if (result?.failed) throw new Error('DATABASE_WRITE_FAILED');
    return result;
  }

  async _generateReply(conv, text) {
    const historyConv = { ...conv, messages: (conv.messages || []).slice(0, -1) };
    const result = await aiService.generateReply(historyConv, text);
    return { ...result, reply_text: String(result.reply_text || 'شكراً على المعلومات اللي شاركتنا إياها. رح أبني عليها وأساعدك بالتفاصيل اللي تحتاجها.') };
  }

  async _session(token, expectedSlug) {
    let convId = '';
    try { convId = Buffer.from(String(token || ''), 'base64url').toString('utf8').split('.')[0]; } catch { return null; }
    if (!/^conv_[a-z0-9_-]+$/i.test(convId)) return null;
    let conv = storageService.getConversationById(convId);
    if (supabaseService.isEnabled()) {
      const remote = await supabaseService.fetchConversationByLocalId(convId, 100);
      if (remote) conv = storageService.saveConversation(remote);
      else throw new Error('DATABASE_READ_FAILED');
    }
    if (!conv || conv.form_slug !== String(expectedSlug || '')) return null;
    const actual = hash(token);
    const stored = String(conv.form_chat_token_hash || '');
    if (!/^[a-f0-9]{64}$/.test(stored) || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(stored))) return null;
    return conv;
  }

  async session(slug, token) {
    const conv = await this._session(token, slug);
    if (!conv) return null;
    const from = Date.parse(conv.form_chat_started_at || 0) || 0;
    return (conv.messages || []).filter(msg => Date.parse(msg.created_at || 0) >= from && ['customer', 'bot', 'agent'].includes(msg.sender))
      .map(msg => ({ sender: msg.sender, content: msg.content, created_at: msg.created_at }));
  }

  async chat(slug, token, rawText) {
    const conv = await this._session(token, slug);
    if (!conv) return { ok: false, status: 401, error: 'invalid_session' };
    const text = clip(rawText, 1800);
    if (text.length < 1) return { ok: false, status: 400, error: 'empty_message' };
    const customerMsg = storageService.addMessage(conv.id, { sender: 'customer', content: text, source: 'lead_form_chat' });
    await supabaseService.saveConversation(storageService.getConversationById(conv.id)).catch(() => null);
    supabaseService.saveMessage(customerMsg, conv.id).catch(() => null);
    await this._flushCustomerData(conv.id);
    const current = storageService.getConversationById(conv.id) || conv;
    const aiResult = await this._generateReply(current, text);
    const botMsg = storageService.addMessage(conv.id, { sender: 'bot', content: aiResult.reply_text, delivery_status: 'sent', source: 'lead_form_ai' });
    supabaseService.saveMessage(botMsg, conv.id).catch(() => null);
    const updated = storageService.getConversationById(conv.id) || current;
    await replyEngine.applyAiState(updated, aiResult, false).catch(err => console.warn('[Forms] CRM update:', err.message));
    await crmService.upsertLead(conv.id).catch(() => null);
    await this._flushCustomerData(conv.id);
    return { ok: true, reply: aiResult.reply_text, messages: [customerMsg, botMsg].map(m => ({ sender: m.sender, content: m.content, created_at: m.created_at })) };
  }
}

module.exports = new FormService();
