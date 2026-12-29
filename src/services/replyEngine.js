/**
 * Reply Engine — shared brain for every private-message channel
 * (WhatsApp QR, WhatsApp Cloud API, Messenger, Instagram DM).
 *
 *  - Saves every incoming customer message (local JSON + Supabase).
 *  - Waits `bot.reply_delay_seconds` (default 10s) after the LAST customer message
 *    before answering. If the customer sends several messages in a row, the timer
 *    restarts and the bot answers all of them once — this looks human and protects
 *    the number from being flagged/banned for instant automated replies.
 *  - Shows "typing..." a few seconds before sending (where the platform supports it).
 *  - Sends the answer as a QUOTED reply to the customer's message
 *    (the swipe-to-reply look in WhatsApp / Instagram / Messenger).
 *
 * Each channel provides an "adapter":
 *   {
 *     send(conv, text, { quoted })  -> Promise<{ ok, external_message_id }>
 *     typing?(conv, { quoted })     -> Promise<void>   (optional)
 *     markRead?(conv, { quoted })   -> Promise<void>   (optional)
 *   }
 */
const storageService = require('./storageService');
const supabaseService = require('./supabaseService');
const crmService = require('./crmService');
const notificationService = require('./notificationService');
const aiService = require('./aiService');
const customerMemoryService = require('./customerMemoryService');

const DEFAULT_DELAY_SECONDS = 3;
const BOOT_TIME = Date.now();
const VALID_LEAD_STAGES = new Set(['new', 'discovery', 'qualified', 'hot', 'deal_closing', 'handed_off']);
const VALID_CLASSIFICATIONS = new Set(['Cold', 'Warm', 'Hot']);

function mergeCustomerRequests(...values) {
  const items = [];
  const seen = new Set();
  for (const value of values) {
    for (const item of String(value || '').split(/\s*(?:\||،|;|\n)\s*/).map(part => part.trim()).filter(Boolean)) {
      const key = item.toLowerCase()
        .normalize('NFD')
        .replace(/[\u064B-\u065F\u0670\u0300-\u036f]/g, '')
        .replace(/[إأآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
  }
  return items.join('، ');
}

function mergeCustomerSummary(previous, incoming) {
  const oldText = String(previous || '').trim();
  const newText = String(incoming || '').trim();
  if (!oldText) return newText.slice(0, 2000);
  if (!newText) return oldText.slice(0, 2000);
  const normalize = (value) => value.toLowerCase().normalize('NFD')
    .replace(/[\u064B-\u065F\u0670\u0300-\u036f]/g, '')
    .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const oldKey = normalize(oldText);
  const newKey = normalize(newText);
  if (newKey.includes(oldKey)) return newText.slice(0, 2000);
  if (oldKey.includes(newKey)) return oldText.slice(0, 2000);

  const parts = [oldText, newText]
    .flatMap(value => value.split(/(?<=[.!؟?])\s+|[;\n]+/))
    .map(part => part.trim()).filter(Boolean);
  const seen = new Set();
  const unique = parts.filter(part => {
    const key = normalize(part);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let result = unique.join('، ');
  while (result.length > 2000 && unique.length > 1) {
    unique.shift();
    result = unique.join('، ');
  }
  return result.slice(0, 2000);
}

// Phone numbers (Jordan local 07xxxxxxxx or international +962 / 00962 / any +country), emails, business type, and requests.
function extractContact(text, conv = {}) {
  const out = {};
  const raw = String(text || '');
  const t = raw.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
  
  // 1. Email extraction
  const email = t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (email) out.email = email[0].toLowerCase();
  
  // 2. Phone extraction
  const candidates = t.match(/(?:\+|00)?\d[\d\s-]{7,16}\d/g) || [];
  for (const c of candidates) {
    let d = c.replace(/[\s-]/g, '');
    if (d.startsWith('00')) d = '+' + d.slice(2);
    const digitsOnly = d.replace(/\D/g, '');
    if (/^07[789]\d{7}$/.test(digitsOnly)) { out.phone = '+962' + digitsOnly.slice(1); break; }
    if (d.startsWith('+') && digitsOnly.length >= 10 && digitsOnly.length <= 15) { out.phone = '+' + digitsOnly; break; }
    if (/^9627[789]\d{7}$/.test(digitsOnly)) { out.phone = '+' + digitsOnly; break; }
  }

  // 3. Business Type extraction (e.g. "نحن تجارة اقمشه", "شغلنا ملابس", "مصنع أبواب")
  const bizPatterns = [
    /نحن\s+(?:شركة|محل|معرض|مصنع|تجارة|متجر|مؤسسة)?\s*(تجارة\s+[^.،!?\n]+|أقمشة|اقمشه|ملابس|أثاث|أبواب|مطعم|مطاعم|حلويات|سياحة|عقارات|مقاولات|سيارات|مفروشات|أدوات\s+منزلية|أجهزة|إلكترونيات|استيراد\s+وتصدير|عيادة|صيدلية|تسويق|برمجة|خدمات)/i,
    /(?:شغلنا|شغلي|نشاطنا|مجالنا|طبيعة\s+(?:شغلي|شغلنا|عملنا)|بشتغل|بنشتغل|عندي|عندنا)\s+(?:في|بـ|ب)?\s*(تجارة\s+[^.،!?\n]+|أقمشة|اقمشه|ملابس|أثاث|أبواب|مطعم|مطاعم|حلويات|سياحة|عقارات|مقاولات|سيارات|مفروشات|أدوات\s+منزلية|أجهزة|إلكترونيات|استيراد\s+وتصدير|عيادة|صيدلية|تسويق|برمجة|خدمات)/i,
    /\b(تجارة\s+(?:أقمشة|اقمشه|ملابس|أثاث|أغذية|سيارات|إلكترونيات|أجهزة|جملة|تجزئة|أحذية|عطور|مكياج|إكسسوارات|مواد\s+بناء))/i,
    /\b(مصنع\s+[^.،!?\n]+|معرض\s+[^.،!?\n]+)/i
  ];
  for (const pat of bizPatterns) {
    const m = raw.match(pat);
    if (m) {
      let val = (m[1] || m[0]).trim();
      val = val.replace(/^(في|بـ|ب)\s+/, '').replace(/\s+(لكن|بس|و|مع|عشان|لأنه).*$/, '').trim();
      if (val.length >= 3 && val.length <= 60 && !conv.business_type) {
        out.business_type = val;
        break;
      }
    }
  }

  // 4. Requests extraction (e.g. profile, portfolio, pricing, meeting)
  const reqs = [];
  if (/profile|بروفايل|سابقة\s*أعمال|أعمالكم|سابقة\s*اعمال|اعمالكم|بورتفوليو|portfolio|كتالوج|كاتالوج|ملف\s*الشركة/i.test(raw)) {
    reqs.push('طلب بروفايل الشركة وسوابق الأعمال (Profile)');
  }
  if (/سعر|أسعار|اسعار|تكلفة|تكلفه|بكم|prices?|cost/i.test(raw)) {
    reqs.push('استفسار عن الأسعار');
  }
  if (/موعد|استشارة|استشاره|اجتماع|مكالمة|meeting|consultation/i.test(raw)) {
    reqs.push('طلب موعد / استشارة');
  }
  if (/ديمو|demo|تجربة|تجربه/i.test(raw)) {
    reqs.push('طلب تجربة ديمو');
  }
  if (reqs.length) {
    out.customer_requests = reqs.join('، ');
  }

  return out;
}

const TYPING_LEAD_SECONDS = 4;

function getBotConfig() {
  const settings = storageService.getSettings();
  const bot = settings.bot || {};
  const delay = Number(bot.reply_delay_seconds);
  const pauseHours = Number(bot.human_pause_hours);
  return {
    delaySeconds: Number.isFinite(delay) && delay >= 0 ? delay : DEFAULT_DELAY_SECONDS,
    quoteReplies: bot.quote_replies !== false,
    typingIndicator: bot.typing_indicator !== false,
    // A staff member replied to the customer → bot steps aside.
    pauseOnHumanReply: bot.pause_on_human_reply !== false,
    humanPauseHours: Number.isFinite(pauseHours) && pauseHours > 0 ? pauseHours : 0 // 0 = until re-enabled manually
  };
}


const autoReplyOn = () => storageService.getSettings().bot?.auto_reply !== false;

class ReplyEngine {
  constructor() {
    this.pending = new Map(); // convId -> { timer, typingTimer, adapter, running, rerun }
  }

  mergePersistedHistory(localConversation, persistedConversation) {
    const local = localConversation || {};
    const persisted = persistedConversation || {};
    const messages = new Map();
    for (const message of persisted.messages || []) {
      const key = message.external_message_id
        ? `external:${message.external_message_id}`
        : `local:${message.id || `${message.sender}:${message.created_at}:${message.content}`}`;
      messages.set(key, message);
    }
    for (const message of local.messages || []) {
      const key = message.external_message_id
        ? `external:${message.external_message_id}`
        : `local:${message.id || `${message.sender}:${message.created_at}:${message.content}`}`;
      messages.set(key, { ...messages.get(key), ...message });
    }
    const mergedMessages = [...messages.values()].sort((a, b) => {
      const aTime = Date.parse(a.created_at || '') || 0;
      const bTime = Date.parse(b.created_at || '') || 0;
      return aTime - bTime || String(a.id || '').localeCompare(String(b.id || ''));
    });
    const merged = {
      ...persisted,
      ...local,
      id: local.id || persisted.id,
      messages: mergedMessages,
      form_answers: { ...(persisted.form_answers || {}), ...(local.form_answers || {}) },
      form_answer_labels: { ...(persisted.form_answer_labels || {}), ...(local.form_answer_labels || {}) },
      form_answer_labels_en: { ...(persisted.form_answer_labels_en || {}), ...(local.form_answer_labels_en || {}) },
      customer_facts: customerMemoryService.mergeFacts(persisted.customer_facts, local.customer_facts)
    };
    const emptyValue = value => value == null || value === '' || (Array.isArray(value) && value.length === 0)
      || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
    for (const [key, value] of Object.entries(persisted)) {
      if (emptyValue(merged[key]) && !emptyValue(value)) merged[key] = value;
    }
    return storageService.saveConversation(merged);
  }

  /**
   * Record an incoming customer message and schedule the delayed bot reply.
   */
  async ingest({
    channel,
    externalUserId,
    customerName,
    customerPhone,
    customerHandle,
    convExtra = {},
    text,
    externalMessageId = null,
    waRaw = null,
    isVoice = false,
    mediaType = null,
    mediaUrl = null,
    voiceTranscript = null,
    adapter
  }) {
    let conv = storageService.getConversationByChannelUser(channel, externalUserId);

    // Refresh this exact channel/account history on every inbound turn, not just
    // after a process restart. Merge rather than replace so unsynced local writes survive.
    let restored = null;
    try {
      restored = await supabaseService.fetchConversationWithHistory(channel, externalUserId);
    } catch (err) {
      console.warn(`[ReplyEngine] Could not refresh ${channel}/${externalUserId} history:`, err.message);
    }
    // Another webhook may have saved a message while the database read was in flight.
    // Re-read the cache now so merging the older DB snapshot cannot erase that message.
    conv = storageService.getConversationByChannelUser(channel, externalUserId) || conv;
    if (restored) {
      const messageCount = restored.messages?.length || 0;
      conv = conv
        ? this.mergePersistedHistory(conv, restored)
        : storageService.saveConversation({ ...restored, ...convExtra });
      console.log(`[ReplyEngine] Refreshed ${channel}/${externalUserId} from database (${messageCount} persisted messages).`);
    }

    // A website lead form and a later WhatsApp/Instagram conversation are one customer.
    // Reuse the existing CRM record by phone so AI sees the saved form facts on every channel.
    if (!conv && customerPhone) {
      const phoneKey = String(customerPhone).replace(/\D/g, '').replace(/^00/, '');
      const formLead = storageService.getConversations().find(c => c.form_answers && String(c.customer_phone || '').replace(/\D/g, '').replace(/^00/, '') === phoneKey);
      if (formLead) {
        conv = storageService.saveConversation({ ...formLead, customer_phone: formLead.customer_phone || customerPhone, customer_handle: customerHandle || formLead.customer_handle, ...convExtra });
      } else {
        const restoredLead = await supabaseService.fetchConversationByPhone(customerPhone);
        if (restoredLead?.form_answers) conv = storageService.saveConversation({ ...restoredLead, customer_phone: restoredLead.customer_phone || customerPhone, ...convExtra });
      }
    }

    if (!conv) {
      conv = storageService.saveConversation({
        channel,
        external_user_id: externalUserId,
        customer_name: customerName || 'عميل محتمل',
        customer_phone: customerPhone || '',
        customer_handle: customerHandle || '',
        lead_stage: 'new',
        is_bot_active: true,
        ...convExtra
      });
      await supabaseService.saveConversation(conv);
    } else if (Object.keys(convExtra).length > 0 || (customerName && conv.customer_name !== customerName && /عميل|مستخدم|متابع/.test(conv.customer_name || ''))) {
      conv = storageService.saveConversation({
        id: conv.id,
        ...convExtra,
        ...(customerName && /عميل|مستخدم|متابع/.test(conv.customer_name || '') ? { customer_name: customerName } : {})
      });
    }

    // Ignore duplicate deliveries of the same platform message (webhook retries).
    if (externalMessageId && storageService.findMessageByExternalId(conv.id, externalMessageId)) {
      return { success: true, duplicate: true, conversation_id: conv.id };
    }

    const customerMsg = storageService.addMessage(conv.id, {
      sender: 'customer',
      content: text || '(ملف مرفق)',
      media_type: isVoice ? 'audio' : (mediaType || 'text'),
      media_url: mediaUrl,
      is_voice: isVoice,
      voice_transcript: voiceTranscript,
      external_message_id: externalMessageId,
      wa_raw: waRaw
    });
    supabaseService.saveMessage(customerMsg, conv.id).catch(() => {});

    // Persist explicit customer facts immediately, including corrections and answers
    // to one clearly identified question from the previous turn.
    const contact = extractContact(text, conv);
    const fresh = storageService.getConversationById(conv.id);
    const memoryConv = customerMemoryService.enrichConversation(fresh);
    const contactPatch = {};
    if (contact.phone && !fresh.customer_phone) contactPatch.customer_phone = contact.phone;
    if (contact.email && !fresh.customer_email) contactPatch.customer_email = contact.email;
    const latestBusinessFact = memoryConv.customer_facts?.business_type;
    if (latestBusinessFact?.value && latestBusinessFact.source === 'customer_message' && latestBusinessFact.message_id === customerMsg.id) {
      contactPatch.business_type = latestBusinessFact.value;
    } else if (contact.business_type && !fresh.business_type) {
      contactPatch.business_type = contact.business_type;
    }
    contactPatch.customer_facts = memoryConv.customer_facts;
    if (contact.customer_requests) {
      contactPatch.customer_requests = mergeCustomerRequests(fresh.customer_requests, contact.customer_requests);
    }
    if (Object.keys(contactPatch).length) {
      conv = storageService.saveConversation({ id: conv.id, ...contactPatch });
    }

    // Real-time sync to Supabase and CRM on EVERY incoming message (أول بأول):
    supabaseService.saveConversation(conv).catch(err => console.warn('[Supabase] conv sync on message:', err.message));
    crmService.upsertLead(conv).catch(err => console.warn('[CRM] lead sync on message:', err.message));

    conv = this._resumeIfPauseExpired(storageService.getConversationById(conv.id));
    // Handed off but no rep has replied yet: the bot keeps answering, and the rep is told
    // the customer wrote again (throttled), so nobody waits.
    if (conv.is_bot_active !== false && conv.handoff_at) {
      notificationService.notifyNewMessageAfterHandoff(conv, customerMsg.content).catch(() => {});
    }
    if (conv.is_bot_active === false) {
      // Staff is talking to them (or the old "silent after handoff" setting): the bot does NOT answer.
      console.log(`[ReplyEngine] ${conv.id} is with a human (${conv.pause_reason || 'handoff'}) — bot stays silent.`);
      crmService.upsertLead(conv).catch(() => {});
      notificationService.notifyNewMessageAfterHandoff(conv, customerMsg.content).catch(() => {});
      return { success: true, bot_scheduled: false, conversation_id: conv.id };
    }

    // "Answer every message" is switched off: the message waits in the inbox for a person.
    if (!autoReplyOn()) return { success: true, bot_scheduled: false, conversation_id: conv.id };

    this.schedule(conv.id, adapter, customerMsg.id);
    return { success: true, bot_scheduled: true, conversation_id: conv.id, delay_seconds: getBotConfig().delaySeconds };
  }

  schedule(convId, adapter, customerMessageId = null) {
    const { delaySeconds, typingIndicator } = getBotConfig();
    const state = this.pending.get(convId) || {};
    if (process.env.REPLY_DEBUG) console.log('[debug] schedule', convId, Date.now(), 'running=' + !!state.running, 'delay=' + delaySeconds);
    clearTimeout(state.timer);
    clearTimeout(state.typingTimer);
    state.adapter = adapter;
    state.queuedMessageIds ||= [];

    if (state.running) {
      // Preserve messages arriving during generation/send; they may no longer be
      // contiguous with the last bot message when the current send completes.
      state.rerun = true;
      if (customerMessageId && !state.queuedMessageIds.includes(customerMessageId)) {
        state.queuedMessageIds.push(customerMessageId);
      }
      this.pending.set(convId, state);
      return;
    }

    if (typingIndicator && adapter?.typing) {
      const typingAt = Math.max(0, delaySeconds - TYPING_LEAD_SECONDS) * 1000;
      state.typingTimer = setTimeout(() => {
        const quoted = this._lastCustomerMessage(convId);
        Promise.resolve(adapter.markRead?.(storageService.getConversationById(convId), { quoted })).catch(() => {});
        Promise.resolve(adapter.typing(storageService.getConversationById(convId), { quoted })).catch(() => {});
      }, typingAt);
    }

    state.timer = setTimeout(() => this.flush(convId), delaySeconds * 1000);
    this.pending.set(convId, state);
  }

  _lastCustomerMessage(convId) {
    const conv = storageService.getConversationById(convId);
    const msgs = conv?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].sender === 'customer') return msgs[i];
    }
    return null;
  }

  // Customer messages that arrived after the last bot/agent message.
  _unansweredCustomerMessages(conv) {
    const msgs = conv?.messages || [];
    const out = [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].sender !== 'customer') break;
      out.unshift(msgs[i]);
    }
    return out;
  }

  async flush(convId) {
    const state = this.pending.get(convId);
    if (process.env.REPLY_DEBUG) console.log('[debug] flush', convId, Date.now());
    if (!state) return;
    state.running = true;
    state.rerun = false;

    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        if (this.pending.get(convId) !== state) return;
        let conv = storageService.getConversationById(convId);
        if (!conv || conv.is_bot_active === false || !autoReplyOn()) return;

        const queued = new Set(state.queuedMessageIds || []);
        const unanswered = queued.size
          ? (conv.messages || []).filter(m => m.sender === 'customer' && queued.has(m.id))
          : this._unansweredCustomerMessages(conv);
        if (unanswered.length === 0) return;

        const currentMessageIds = unanswered.map(m => m.id);
        const quoted = unanswered[unanswered.length - 1];
        const combinedText = unanswered.map(m => m.content).join('\n');

        // AI sees history without the unanswered messages (they're passed as new input).
        const unansweredIds = new Set(currentMessageIds);
        const historyConv = { ...conv, messages: (conv.messages || []).filter(m => !unansweredIds.has(m.id)) };
        const aiResult = await aiService.generateReply(historyConv, combinedText);

        // A human takeover invalidates this turn. New customer text invalidates
        // the draft too: regenerate from the complete unanswered batch instead.
        conv = storageService.getConversationById(convId);
        if (this.pending.get(convId) !== state || !conv || conv.is_bot_active === false) return;
        if (state.rerun) {
          state.queuedMessageIds = [...new Set([...(state.queuedMessageIds || []), ...currentMessageIds])];
          state.rerun = false;
          if (attempt < 4) continue;
          state.rerun = true;
          return;
        }

        // Deal point / ready to buy / asked for a human → the handoff message, once.
        // After that the bot keeps answering normally until a rep replies.
        const handoff = crmService.shouldHandoff(aiResult) && !conv.handoff_at;
        let replyText = crmService.replyForTurn(conv.id, aiResult, handoff);
        if (replyText) {
          const repName = conv.assigned_to_name || storageService.getSettings().handoff?.representative_name || 'فريق المبيعات';
          replyText = replyText.replace(/\{rep\}/g, repName);
        }
        if (!replyText || !String(replyText).trim()) {
          console.warn(`[ReplyEngine] Empty replyText for ${conv.id} — using polite confirmation fallback.`);
          const repName = conv.assigned_to_name || storageService.getSettings().handoff?.representative_name || 'م. مهند من قسم المبيعات';
          replyText = conv.handoff_at
            ? `أهلاً بك دائماً! مثل ما أكدنا معك، ${repName} رح يتواصل معك بأسرع وقت لمتابعة كافة التفاصيل، وأنا بالخدمة لأي استفسار إضافي 🙏`
            : 'أهلاً وسهلاً بك! كيف بقدر أساعدك اليوم؟';
        }
        if (handoff && !crmService.keepBotUntilHuman()) {
          // Old behaviour: switch the bot off BEFORE sending so no parallel reply can slip through.
          conv = storageService.saveConversation({ id: conv.id, is_bot_active: false });
        }

        // No await occurs between the rerun check and dispatch, so a message
        // received during generation cannot be answered with this stale draft.
        const { quoteReplies } = getBotConfig();
        const sendResult = await this.sendWithAdapter(state.adapter, conv, replyText, quoteReplies ? quoted : null);

        const botMsg = storageService.addMessage(conv.id, {
          sender: 'bot',
          content: replyText,
          media_type: 'text',
          external_message_id: sendResult.external_message_id || null,
          reply_to_id: quoteReplies ? quoted.id : null,
          reply_to_content: quoteReplies ? quoted.content : null,
          reply_to_sender: quoteReplies ? 'customer' : null,
          delivery_status: sendResult.ok ? 'sent' : (sendResult.simulated ? 'simulated' : 'failed'),
          agent_trace: aiResult.agent_trace || null
        });
        supabaseService.saveMessage(botMsg, conv.id).catch(() => {});
        state.queuedMessageIds = (state.queuedMessageIds || []).filter(id => !unansweredIds.has(id));

        const latestConv = storageService.getConversationById(convId) || conv;
        await this.applyAiState(latestConv, aiResult, handoff);
        break;
      }
    } catch (err) {
      console.error(`[ReplyEngine] flush error for ${convId}:`, err.message);
    } finally {
      state.running = false;
      if (this.pending.get(convId) !== state) return;
      if (state.rerun) {
        this.schedule(convId, state.adapter);
      } else {
        this.pending.delete(convId);
      }
    }
  }

  async sendWithAdapter(adapter, conv, text, quoted) {
    if (!adapter?.send) {
      console.warn(`[ReplyEngine] No sender for channel ${conv.channel}. Simulated send:`, text);
      return { ok: false, simulated: true };
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = (await adapter.send(conv, text, { quoted })) || { ok: false };
        if (res.ok || res.simulated || attempt === 2) return res;
      } catch (err) {
        console.error(`[ReplyEngine] send failed on ${conv.channel} (attempt ${attempt}):`, err.message);
        if (attempt === 2) return { ok: false };
      }
      await new Promise(r => setTimeout(r, 5000));
    }
    return { ok: false };
  }

  /**
   * Save what the AI learned about the customer (memory/profile), update the lead
   * everywhere, and run the human handoff when needed.
   */
  async applyAiState(conv, aiResult, handoff = crmService.shouldHandoff(aiResult)) {
    const keep = (v, old) => (v !== null && v !== undefined && String(v).trim() !== '' ? v : old);
    const parsedProbability = Number(String(aiResult.buying_probability ?? '').replace('%', '').trim());
    const prob = Number.isFinite(parsedProbability) ? Math.max(0, Math.min(100, Math.round(parsedProbability))) : null;
    const stage = VALID_LEAD_STAGES.has(String(aiResult.lead_stage || '').trim().toLowerCase())
      ? String(aiResult.lead_stage).trim().toLowerCase()
      : (conv.lead_stage || 'new');
    const rawClassification = String(aiResult.classification || '').trim();
    const classification = VALID_CLASSIFICATIONS.has(rawClassification) ? rawClassification : (conv.classification || 'Cold');
    const patch = {
      id: conv.id,
      lead_stage: stage,
      classification,
      // Zero is a meaningful value (e.g. an explicitly unqualified lead).
      interest_score: prob !== null ? prob : conv.interest_score,
      identified_problem: keep(aiResult.identified_problem, conv.identified_problem),
      proposed_solution: keep(aiResult.proposed_solution, conv.proposed_solution),
      business_type: keep(aiResult.business_type, conv.business_type),
      customer_requests: mergeCustomerRequests(conv.customer_requests, aiResult.customer_requests) || null,
      customer_summary: mergeCustomerSummary(conv.customer_summary, aiResult.customer_summary),
      objections: keep(aiResult.objections, conv.objections)
    };
    if (aiResult.customer_name && /عميل|مستخدم|متابع/.test(conv.customer_name || '')) patch.customer_name = aiResult.customer_name;
    if (aiResult.customer_phone && !conv.customer_phone) patch.customer_phone = aiResult.customer_phone;
    if (aiResult.company_name) patch.company_name = aiResult.company_name;
    if (aiResult.customer_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(aiResult.customer_email) && !conv.customer_email) patch.customer_email = aiResult.customer_email;
    // Once asked for, a consultation/demo stays requested.
    if (aiResult.consultation_requested) patch.consultation_requested = true;
    if (aiResult.demo_requested) patch.demo_requested = true;
    if (aiResult.ai_call_offered && !conv.ai_call_status) patch.ai_call_status = 'offered';
    if (aiResult.agent_trace) patch.last_agent_trace = aiResult.agent_trace;
    // Consultation booked in Google Calendar.
    if (aiResult.appointment) Object.assign(patch, aiResult.appointment, { consultation_booked: true, consultation_requested: true });
    if (aiResult.requested_time && !aiResult.appointment) Object.assign(patch, { requested_meeting_time: aiResult.requested_time, consultation_requested: true });
    // When the follow-up engine would next nudge this customer (shown in the CRM / Google Form).
    patch.next_follow_up_at = handoff || conv.handoff_at || patch.appointment_at ? null : require('./followUpService').nextFollowUpAt({ ...conv, ...patch });

    const updated = storageService.saveConversation(patch);
    await supabaseService.saveConversation(updated);

    if (handoff) {
      await crmService.handoff(updated.id, crmService.handoffReason(aiResult));
      return storageService.getConversationById(updated.id);
    }
    await crmService.upsertLead(updated);
    return updated;
  }

  // Used by the human-agent reply box in the dashboard (no delay, optional quote).
  async sendAgentMessage(conv, text, adapter, quotedMsgId = null) {
    const quoted = quotedMsgId ? conv.messages?.find(m => m.id === quotedMsgId) : null;
    if (!String(conv.channel).startsWith('simulator')) this.pauseForHuman(conv.id, 'لوحة التحكم');
    const res = await this.sendWithAdapter(adapter, conv, text, quoted);
    const msg = storageService.addMessage(conv.id, {
      sender: 'agent',
      content: text,
      media_type: 'text',
      external_message_id: res.external_message_id || null,
      reply_to_id: quoted?.id || null,
      reply_to_content: quoted?.content || null,
      reply_to_sender: quoted?.sender || null,
      delivery_status: res.ok ? 'sent' : (res.simulated ? 'simulated' : 'failed')
    });
    supabaseService.saveMessage(msg, conv.id).catch(() => {});
    return { msg, sent: !!res.ok };
  }

  /**
   * The sales team answered from outside the dashboard (e.g. WhatsApp on the phone).
   * Save it in the history and cancel any pending bot reply to that customer.
   */
  recordHumanMessage(convId, text, externalId = null, source = 'الجوال') {
    this.cancel(convId);
    const msg = storageService.addMessage(convId, { sender: 'agent', content: text, external_message_id: externalId, delivery_status: 'sent' });
    supabaseService.saveMessage(msg, convId).catch(() => {});
    this.pauseForHuman(convId, source);
    return msg;
  }

  /**
   * A staff member replied to this customer → the bot stops answering them,
   * either until someone re-enables it, or for `bot.human_pause_hours`.
   * Never touches a conversation that is already off (handoff / manual).
   */
  pauseForHuman(convId, source) {
    const cfg = getBotConfig();
    if (!cfg.pauseOnHumanReply) return null;
    const conv = storageService.getConversationById(convId);
    if (!conv || conv.is_bot_active === false) return null;
    this.cancel(convId);
    const now = Date.now();
    const updated = storageService.saveConversation({
      id: convId,
      is_bot_active: false,
      pause_reason: 'human_reply',
      paused_at: new Date(now).toISOString(),
      pause_source: source,
      bot_paused_until: cfg.humanPauseHours > 0 ? new Date(now + cfg.humanPauseHours * 3600 * 1000).toISOString() : null
    });
    console.log(`[ReplyEngine] ${convId}: staff replied (${source}) — bot paused ${cfg.humanPauseHours > 0 ? `for ${cfg.humanPauseHours}h` : 'until re-enabled'}.`);
    supabaseService.saveConversation(updated).catch(() => {});
    crmService.upsertLead(updated).catch(() => {});
    return updated;
  }

  // Temporary staff pause expired → bot takes over again. Handoffs never expire.
  _resumeIfPauseExpired(conv) {
    if (conv.is_bot_active !== false || conv.pause_reason !== 'human_reply' || !conv.bot_paused_until) return conv;
    if (Date.now() < new Date(conv.bot_paused_until).getTime()) return conv;
    console.log(`[ReplyEngine] ${conv.id}: staff pause ended — bot active again.`);
    const updated = storageService.saveConversation({ id: conv.id, is_bot_active: true, pause_reason: null, bot_paused_until: null, paused_at: null, pause_source: null });
    supabaseService.saveConversation(updated).catch(() => {});
    return updated;
  }

  /**
   * After a restart: answer customers whose last message arrived in the last
   * 15 minutes and is still unanswered (the 10s timer was lost with the restart).
   */
  resumePending(getAdapter) {
    if (!autoReplyOn()) return 0;
    const cutoff = Date.now() - 15 * 60 * 1000;
    let count = 0;
    for (const conv of storageService.getConversations()) {
      if (conv.is_bot_active === false || String(conv.channel).startsWith('simulator')) continue;
      const last = conv.messages?.[conv.messages.length - 1];
      if (!last || last.sender !== 'customer') continue;
      const at = new Date(last.created_at).getTime();
      // Only messages whose timer was lost with the restart (arrived before this boot), never live ones.
      if (at < cutoff || at >= BOOT_TIME || this.pending.has(conv.id)) continue;
      const adapter = getAdapter(conv);
      if (!adapter) continue;
      this.schedule(conv.id, adapter);
      count++;
    }
    if (count) console.log(`[ReplyEngine] Resumed ${count} unanswered conversation(s) after restart.`);
    return count;
  }

  cancel(convId) {
    const state = this.pending.get(convId);
    if (state) {
      clearTimeout(state.timer);
      clearTimeout(state.typingTimer);
      this.pending.delete(convId);
    }
  }
}

ReplyEngine.prototype.getBotConfig = getBotConfig;

const engine = new ReplyEngine();
engine.extractContact = extractContact;
module.exports = engine;
