const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const storageService = require('../services/storageService');
const supabaseService = require('../services/supabaseService');
const googleSheetsService = require('../services/googleSheetsService');
const metaService = require('../services/metaService');
const whatsappService = require('../services/whatsappService');
const aiService = require('../services/aiService');
const knowledgeService = require('../services/knowledgeService');
const waQrService = require('../services/waQrService');
const replyEngine = require('../services/replyEngine');
const crmService = require('../services/crmService');
const notificationService = require('../services/notificationService');

// Multer storage for voice uploads & knowledge files
const uploadDir = storageService.getUploadsDir();
try { fs.mkdirSync(uploadDir, { recursive: true }); } catch (err) { console.warn('[uploads] cannot create folder:', err.message); }

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, `${Date.now()}_${file.originalname}`)
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

// --- SHAREABLE LEAD FORMS (authenticated dashboard API) ---
router.get('/forms', (req, res) => res.json({ success: true, forms: require('../services/formService').list() }));
router.post('/forms', (req, res) => {
  try {
    const form = require('../services/formService').save(req.body || {});
    res.json({ success: true, form });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});
router.delete('/forms/:id', (req, res) => {
  const success = require('../services/formService').remove(req.params.id);
  res.json({ success, message: success ? 'تم حذف النموذج' : 'النموذج غير موجود' });
});

// --- SETTINGS ROUTES ---
// Secrets are never sent back to the browser in full. The dashboard receives a
// masked value ("••••••••abcd"); if it is posted back unchanged, it is ignored.
const SECRET_FIELDS = {
  meta: ['page_access_token', 'app_secret'],
  whatsapp: ['access_token'],
  supabase: ['service_role_key', 'anon_key'],
  ai: ['openrouter_api_key', 'gemini_api_key', 'openai_api_key', 'anthropic_api_key'],
  google_sheets: ['service_account_json', 'private_key'],
  notifications: ['gmail_app_password'],
  telegram: ['bot_token'],
  phone_ai: ['twilio_auth_token'],
  calendar: ['google_client_secret', 'oauth_refresh_token']
};
const MASK = '••••••••';
const isMasked = (v) => typeof v === 'string' && v.startsWith(MASK);
const unmask = (v) => (isMasked(v) || v === '' ? null : v);

function maskSettings(settings) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  for (const [section, keys] of Object.entries(SECRET_FIELDS)) {
    for (const k of keys) {
      const v = out[section]?.[k];
      if (typeof v === 'string' && v) out[section][k] = MASK + (k === 'service_account_json' ? '' : v.slice(-4));
    }
  }
  const sa = googleSheetsService.parseServiceAccount(settings.google_sheets?.service_account_json);
  out.google_sheets = { ...(out.google_sheets || {}), service_account_email: sa?.client_email || '' };
  return out;
}

function stripMasked(body) {
  const clean = JSON.parse(JSON.stringify(body || {}));
  for (const [section, keys] of Object.entries(SECRET_FIELDS)) {
    for (const k of keys) {
      if (clean[section] && isMasked(clean[section][k])) delete clean[section][k];
    }
  }
  return clean;
}

router.get('/settings', (req, res) => {
  res.json({ success: true, settings: maskSettings(storageService.getSettings()) });
});

// Google Calendar: one-time sign-in link for the engineer, and disconnect.
router.post('/calendar/connect-link', (req, res) => {
  try { res.json({ success: true, ...require('../services/calendarService').connectLink(req.body?.email) }); }
  catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.post('/calendar/disconnect', async (req, res) => {
  await require('../services/calendarService').disconnect();
  res.json({ success: true, message: 'تم فصل التقويم' });
});

// Google Calendar: check access and show the nearest free times.
router.post('/calendar/test', async (req, res) => {
  try { res.json(await require('../services/calendarService').test()); } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

router.post('/settings', (req, res) => {
  const body = stripMasked(req.body);

  // If an OpenRouter key is provided in openai_api_key (e.g. from the AI voice call card),
  // accept it seamlessly and route it to openrouter_api_key.
  if (body.ai?.openai_api_key && /^sk-or-/i.test(String(body.ai.openai_api_key).trim())) {
    const orKey = String(body.ai.openai_api_key).trim();
    if (!body.ai.openrouter_api_key) body.ai.openrouter_api_key = orKey;
    body.ai.openai_api_key = '';
  }
  if (body.google_sheets?.service_account_json) {
    const sa = googleSheetsService.parseServiceAccount(body.google_sheets.service_account_json);
    if (!sa) return res.status(400).json({ success: false, message: 'ملف Service Account غير صالح — الصق محتوى ملف JSON كامل كما هو.' });
  }
  if (body.google_sheets?.sheet_id) {
    body.google_sheets.sheet_id = googleSheetsService.extractSpreadsheetId(body.google_sheets.sheet_id);
  }
  if (body.notifications && Array.isArray(body.notifications.recipients)) {
    const emails = body.notifications.recipients.map(e => String(e).trim().toLowerCase()).filter(Boolean);
    const bad = emails.filter(e => !notificationService.constructor.isEmail(e));
    if (bad.length) return res.status(400).json({ success: false, message: `إيميل غير صحيح: ${bad.join(', ')}` });
    body.notifications.recipients = [...new Set(emails)];
  }
  if (body.notifications?.whatsapp_number !== undefined) {
    const rawPhone = String(body.notifications.whatsapp_number || '').trim();
    if (rawPhone && !/^(?:\+|00)?\d[\d\s().-]*$/.test(rawPhone)) {
      return res.status(400).json({ success: false, message: 'اكتب رقم WhatsApp بصيغة دولية مع رمز الدولة، مثل +9627XXXXXXXX.' });
    }
    const digits = rawPhone.replace(/\D/g, '').replace(/^00/, '');
    if (rawPhone && (digits.length < 8 || digits.length > 15 || digits.startsWith('0'))) {
      return res.status(400).json({ success: false, message: 'رقم WhatsApp غير صحيح؛ أدخله مع رمز الدولة مثل +9627XXXXXXXX.' });
    }
    body.notifications.whatsapp_number = digits ? `+${digits}` : '';
  }
  if (body.whatsapp) {
    const templateName = String(body.whatsapp.form_followup_template_name || '').trim();
    const templateLanguage = String(body.whatsapp.form_followup_template_language || '').trim();
    if (templateName && !/^[a-z0-9_]{1,512}$/.test(templateName)) {
      return res.status(400).json({ success: false, message: 'اسم قالب WhatsApp يجب أن يحتوي أحرفاً صغيرة وأرقاماً وشرطة سفلية فقط.' });
    }
    if (templateLanguage && !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(templateLanguage)) {
      return res.status(400).json({ success: false, message: 'رمز لغة قالب WhatsApp غير صحيح، مثل ar أو ar_EG أو en_US.' });
    }
    if (!!templateName !== !!templateLanguage) {
      return res.status(400).json({ success: false, message: 'أدخل اسم قالب WhatsApp ورمز لغته معاً.' });
    }
    body.whatsapp.form_followup_template_name = templateName;
    body.whatsapp.form_followup_template_language = templateLanguage;
  }
  if (body.sales_team && Array.isArray(body.sales_team.members)) {
    const members = [];
    for (const m of body.sales_team.members) {
      const name = String(m?.name || '').trim();
      const email = String(m?.email || '').trim().toLowerCase();
      if (!name && !email) continue;
      if (!name || !notificationService.constructor.isEmail(email)) {
        return res.status(400).json({ success: false, message: `بيانات موظف غير صحيحة: ${name || email}` });
      }
      members.push({ id: m.id || email, name, email, active: m.active !== false });
    }
    if (new Set(members.map(m => m.email)).size !== members.length) {
      return res.status(400).json({ success: false, message: 'في إيميل موظف مكرر' });
    }
    body.sales_team.members = members;
  }
  if (body.business_hours) {
    const bh = body.business_hours;
    if ((bh.start && !/^\d{2}:\d{2}$/.test(bh.start)) || (bh.end && !/^\d{2}:\d{2}$/.test(bh.end))) {
      return res.status(400).json({ success: false, message: 'وقت الدوام غير صحيح' });
    }
    if (bh.start && bh.end && bh.start >= bh.end) {
      return res.status(400).json({ success: false, message: 'بداية الدوام لازم تكون قبل نهايته' });
    }
    if (Array.isArray(bh.days)) bh.days = [...new Set(bh.days.map(Number).filter(d => d >= 0 && d <= 6))];
  }
  if (body.handoff?.closing_deal_threshold_percent !== undefined) {
    const t = Number(body.handoff.closing_deal_threshold_percent);
    body.handoff.closing_deal_threshold_percent = Number.isFinite(t) ? Math.min(100, Math.max(1, t)) : 85;
  }

  const toList = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[,\n]+/)).map(x => String(x).trim()).filter(Boolean))];
  if (body.telegram) {
    if (body.telegram.chat_ids !== undefined) {
      body.telegram.chat_ids = toList(String(body.telegram.chat_ids).replace(/\s+/g, ','));
      const bad = body.telegram.chat_ids.filter(c => !/^(-?\d+|@\w+)$/.test(c));
      if (bad.length) return res.status(400).json({ success: false, message: `رقم محادثة تليجرام غير صحيح: ${bad.join(', ')}` });
    }
    if (body.telegram.bot_token === '') delete body.telegram.bot_token; // an empty field never wipes the saved token
  }
  if (body.marketing) {
    const m = body.marketing;
    if (m.morning_time !== undefined && !/^\d{2}:\d{2}$/.test(m.morning_time)) {
      return res.status(400).json({ success: false, message: 'وقت رسالة الصباح غير صحيح' });
    }
    if (m.competitors !== undefined) {
      // "@name", "name" or a full instagram.com link → just the username.
      m.competitors = toList(toList(m.competitors).map(c => c.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?].*$/, ''))).slice(0, 8);
    }
    if (m.keywords !== undefined) m.keywords = toList(m.keywords).slice(0, 4);
    if (m.public_url) m.public_url = String(m.public_url).trim().replace(/\/+$/, '');
  }

  // New Meta token → re-detect own Page/IG ids (prevents the bot answering its own comments).
  if (body.meta?.page_access_token) body.meta._ids_checked = false;

  const updated = storageService.updateSettings(body);
  // Supabase just connected/changed → push all existing data to it.
  if (body.supabase) setTimeout(() => require('../services/supabaseSync').fullSync().catch(() => {}), 1000);
  if (body.meta?.page_access_token) metaService.ensureOwnIds().catch(() => {});
  if (body.whatsapp?.mode === 'cloud_api') waQrService.stop().catch(() => {});
  res.json({ success: true, message: 'تم حفظ وتحديث الإعدادات بنجاح!', settings: maskSettings(updated) });
});

// --- SUPABASE SYNC ---
router.get('/supabase/status', async (req, res) => {
  res.json({ success: true, ...(await require('../services/supabaseSync').status()) });
});

router.post('/supabase/sync', async (req, res) => {
  const result = await require('../services/supabaseSync').fullSync();
  res.json(result);
});

router.post('/settings/test-supabase', async (req, res) => {
  const { url, key } = req.body;
  const result = await supabaseService.testConnection(url || null, unmask(key));
  res.json(result);
});

router.post('/settings/test-google-sheets', async (req, res) => {
  const overrides = {};
  const sa = unmask(req.body.service_account_json);
  if (sa) overrides.service_account_json = sa;
  if (req.body.sheet_id) overrides.sheet_id = req.body.sheet_id;
  if (req.body.sheet_name) overrides.sheet_name = req.body.sheet_name;
  if (req.body.webhook_url) overrides.webhook_url = req.body.webhook_url;
  if (req.body.form_url) overrides.form_url = req.body.form_url;
  const result = await googleSheetsService.testConnection(overrides);
  res.json(result);
});

// --- SYSTEM HEALTH CHECK (real accounts) ---
router.get('/health', async (req, res) => {
  res.json({ success: true, ...(await require('../services/healthService').runAll()) });
});

// --- REPORTS / BACKUP / FOLLOW-UPS / TEAM ---
router.post('/reports/daily/send', async (req, res) => {
  const result = await require('../services/reportService').send();
  res.json({ success: result.success, message: result.success ? `تم إرسال التقرير إلى: ${result.recipients.join(', ')}` : `فشل الإرسال: ${result.error}`, stats: result.stats });
});

router.get('/reports/daily/preview', (req, res) => {
  const reportService = require('../services/reportService');
  res.send(reportService.renderHtml(reportService.buildStats()));
});

router.post('/backup/now', (req, res) => {
  try {
    const result = require('../services/backupService').runBackup('manual');
    res.json({ success: true, message: `تم حفظ نسخة احتياطية: backups/${result.folder}`, ...result });
  } catch (err) {
    res.status(500).json({ success: false, message: `فشل النسخ الاحتياطي: ${err.message}` });
  }
});

router.get('/backup/list', (req, res) => {
  const backupService = require('../services/backupService');
  res.json({ success: true, last: storageService.getState('last_backup'), backups: backupService.list().slice(0, 20) });
});

router.get('/follow-ups/preview', (req, res) => {
  const list = require('../services/followUpService').findCandidates().map(c => ({
    conversation_id: c.conv.id, name: c.conv.customer_name, channel: c.conv.channel, score: c.conv.interest_score, silent_hours: Math.round(c.silentHours * 10) / 10
  }));
  res.json({ success: true, candidates: list });
});

// --- WHAT ATLEAD DOES BY ITSELF (the week and Automations pages) ---
router.get('/autopilot', (req, res) => {
  res.json({ success: true, ...require('../services/autopilotService').overview() });
});

router.post('/autopilot/follow-up', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const queued = require('../services/autopilotService').followUp(ids, require('../services/schedulerService').getAdapter);
    res.json({ success: true, queued });
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});

router.post('/autopilot/:key', (req, res) => {
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ success: false, message: 'القيمة لازم تكون تشغيل أو إيقاف' });
  try {
    const on = require('../services/autopilotService').set(req.params.key, req.body.on);
    if (!on) return res.status(404).json({ success: false, message: 'هذه الخاصية غير موجودة' });
    res.json({ success: true, on });
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});

router.get('/team', (req, res) => {
  res.json({ success: true, team: crmService.getTeam() });
});

router.patch('/leads/:id/assign', async (req, res) => {
  const result = await crmService.reassign(req.params.id, req.body.rep_id);
  if (!result.success) return res.status(400).json({ success: false, message: result.error });
  res.json({ success: true, message: `تم إسناد العميل إلى ${result.rep.name}${result.email.success ? ' وإرسال التفاصيل له بالإيميل' : ''}` });
});

// --- EMAIL NOTIFICATIONS ---
router.post('/notifications/test', async (req, res) => {
  const result = await notificationService.sendTest(Array.isArray(req.body.recipients) && req.body.recipients.length ? req.body.recipients : null);
  res.json({
    success: result.success,
    message: result.success ? `تم إرسال إيميل تجريبي إلى: ${result.recipients.join(', ')}` : `فشل الإرسال: ${result.error}`
  });
});

router.get('/notifications/log', (req, res) => {
  res.json({ success: true, log: notificationService.getLog(50) });
});

router.post('/settings/test-meta', async (req, res) => {
  // Use what's typed in the form (token + Page ID) — and save it, so the bot can use it right away.
  const token = unmask(req.body.page_access_token);
  const pageId = String(req.body.page_id || '').trim();
  const patch = {};
  if (token) { patch.page_access_token = token; patch._ids_checked = false; }
  if (/^\d{5,}$/.test(pageId)) patch.page_id = pageId;
  const appSecret = unmask(req.body.app_secret);
  if (appSecret) patch.app_secret = String(appSecret).trim();
  if (Object.keys(patch).length) storageService.updateSettings({ meta: patch });
  const result = await metaService.testConnection();
  res.json(result);
});

router.get('/meta/diagnose', async (req, res) => {
  try {
    res.json({ success: true, ...(await metaService.diagnose()) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- ONE-CLICK META CONNECT (Facebook Login → permanent Page token with every permission) ---
function oauthRedirectUri(req) {
  const base = require('../services/socialPublisher').publicBaseUrl()
    || `${String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0]}://${req.get('host')}`;
  return `${base}/api/meta/oauth/callback`;
}

router.get('/meta/oauth/info', async (req, res) => {
  res.json({
    success: true,
    redirect_uri: oauthRedirectUri(req),
    app_id: await metaService.getAppId(),
    has_secret: !!metaService.config().app_secret,
    managed: metaService.appManagedByServer(),
    page_name: storageService.getSettings().meta?.page_name || '',
    instagram_username: storageService.getSettings().meta?.instagram_username || '',
    connected: !!storageService.getSettings().meta?.page_access_token,
    scopes: metaService.REQUIRED_SCOPES,
    granted: storageService.getSettings().meta?.granted_scopes || [],
    connected_at: storageService.getSettings().meta?.connected_at || null
  });
});

router.get('/meta/oauth/start', async (req, res) => {
  try {
    res.redirect(await metaService.oauthStartUrl(oauthRedirectUri(req)));
  } catch (err) {
    res.redirect(`/?tab=settings&meta_oauth=error&msg=${encodeURIComponent(err.message)}`);
  }
});

router.get('/meta/oauth/callback', async (req, res) => {
  try {
    const r = await metaService.oauthCallback(req.query);
    const msg = `تم ربط صفحة ${r.page}${r.instagram ? ` + إنستغرام @${r.instagram}` : ''}`
      + `${r.longLived ? ' برمز دائم' : ''}${r.subscribed ? '، والصفحة مشتركة بالرسائل والتعليقات' : ''}.`
      + (r.missing.length ? ` صلاحيات لم تُمنح: ${r.missing.join('، ')}` : ' كل الصلاحيات موجودة.');
    res.redirect(`/?tab=settings&meta_oauth=${r.missing.length ? 'partial' : 'ok'}&msg=${encodeURIComponent(msg)}`);
  } catch (err) {
    const m = err.response?.data?.error?.message || err.message;
    const hint = /redirect_uri|URL blocked|redirect URI/i.test(m)
      ? ' — انسخ "رابط الرجوع" من بطاقة Meta وحطه بـ Valid OAuth Redirect URIs بإعدادات Facebook Login بالتطبيق.' : '';
    res.redirect(`/?tab=settings&meta_oauth=error&msg=${encodeURIComponent(m + hint)}`);
  }
});

router.post('/settings/test-whatsapp', async (req, res) => {
  const { phone_number_id, access_token } = req.body;
  const result = await whatsappService.testConnection(phone_number_id || null, unmask(access_token));
  res.json(result);
});

// --- WHATSAPP QR (linked device) ---
router.get('/whatsapp/status', (req, res) => {
  res.json({ success: true, mode: whatsappService.getMode(), ...waQrService.getStatus() });
});

router.post('/whatsapp/connect', async (req, res) => {
  try {
    storageService.updateSettings({ whatsapp: { mode: 'qr' } });
    const status = await waQrService.connect();
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, message: `تعذر بدء اتصال واتساب: ${err.message}` });
  }
});

router.post('/whatsapp/pairing-code', async (req, res) => {
  const phone = req.body.phone || storageService.getSettings().whatsapp?.linked_phone;
  if (!phone) return res.status(400).json({ success: false, message: 'أدخل رقم الهاتف أولاً' });
  try {
    const code = await waQrService.requestPairingCode(phone);
    res.json({ success: true, code });
  } catch (err) {
    res.status(400).json({ success: false, message: `تعذر توليد كود الربط: ${err.message}` });
  }
});

router.post('/whatsapp/logout', async (req, res) => {
  const status = await waQrService.logout();
  res.json({ success: true, message: 'تم فصل واتساب وحذف الجلسة', ...status });
});

// --- CONVERSATIONS ROUTES ---
router.get('/conversations', (req, res) => {
  const { channel, stage } = req.query;
  let list = storageService.getConversations();

  if (channel && channel !== 'all') {
    list = list.filter(c => c.channel === channel);
  }
  if (stage && stage !== 'all') {
    list = list.filter(c => c.lead_stage === stage);
  }

  // Newest message first: whoever just wrote is at the top of the inbox.
  const lastAt = (c) => Date.parse(c.last_message_at || c.messages?.[c.messages.length - 1]?.created_at || c.updated_at || c.created_at || 0) || 0;
  list = [...list].sort((a, b) => lastAt(b) - lastAt(a));
  res.json({ success: true, conversations: list.map(c => ({ ...c, unread_count: unreadCount(c) })) });
});

// Customer messages the team has not opened yet. Before a chat was ever opened in the
// dashboard, only the customer's latest messages (after the last reply) count.
function unreadCount(c) {
  const msgs = c.messages || [];
  if (c.last_read_at) {
    const seen = Date.parse(c.last_read_at);
    return msgs.filter(m => m.sender === 'customer' && Date.parse(m.created_at || 0) > seen).length;
  }
  let n = 0;
  for (let i = msgs.length - 1; i >= 0 && msgs[i].sender === 'customer'; i--) n++;
  return n;
}

// The team opened this chat: its messages are read.
router.post('/conversations/:id/read', (req, res) => {
  const conv = storageService.getConversationById(req.params.id);
  if (!conv) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  const saved = storageService.saveConversation({ id: conv.id, last_read_at: new Date().toISOString() });
  supabaseService.saveConversation(saved).catch(() => {});
  res.json({ success: true });
});

router.get('/conversations/:id', (req, res) => {
  const conv = storageService.getConversationById(req.params.id);
  if (!conv) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  res.json({ success: true, conversation: conv });
});

router.post('/conversations/:id/toggle-bot', async (req, res) => {
  const { is_active, reason } = req.body;
  let conv = storageService.setBotActive(req.params.id, is_active, reason);
  if (!conv) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  if (!is_active) {
    replyEngine.cancel(conv.id);
    await crmService.handoff(conv.id, reason || conv.handoff_reason || 'إيقاف يدوي وتحويل للموظف');
    conv = storageService.getConversationById(conv.id) || conv;
  } else {
    await supabaseService.saveConversation(conv);
    crmService.upsertLead(conv.id).catch(() => {});
  }
  res.json({
    success: true,
    message: is_active ? 'تم تفعيل الرد الآلي للبوت في هذه المحادثة' : 'تم إيقاف البوت وتحويل المحادثة للموظف البشري',
    conversation: conv
  });
});

// Explicit Human-in-the-Loop Approval Gate for high-intent handoff / booking actions
router.post('/conversations/:id/approval', async (req, res) => {
  try {
    const { decision, actor, notes, markWon } = req.body || {};
    if (!['approved', 'rejected'].includes(String(decision || ''))) {
      return res.status(400).json({ success: false, message: 'القرار يجب أن يكون approved أو rejected' });
    }
    const out = await crmService.resolveApproval(req.params.id, { decision, actor, notes, markWon });
    if (!out) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
    res.json({
      success: true,
      message: out.decision === 'approved' ? 'تمت الموافقة البشرية وتأكيد التحويل' : 'تم رفض التحويل وإعادة المحادثة للمتابعة الآلية',
      decision: out.decision,
      conversation: out.conversation,
      lead: out.lead,
      sync: out.sync
    });
  } catch (err) {
    console.error('[Approval] Error:', err.message);
    res.status(500).json({ success: false, message: 'تعذّر تنفيذ قرار الموافقة البشرية' });
  }
});

router.post('/conversations/:id/reply', async (req, res) => {
  const { text, reply_to_id } = req.body;
  const conv = storageService.getConversationById(req.params.id);
  if (!conv) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  if (!text || !text.trim()) return res.status(400).json({ success: false, message: 'الرسالة فارغة' });

  let adapter = null;
  if (conv.channel === 'whatsapp' || conv.wa_transport) adapter = whatsappService.getAdapter();
  else if (conv.channel === 'facebook_messenger' || conv.channel === 'instagram_dm') adapter = metaService.getAdapter(conv.channel);

  // A human replied: cancel any pending automatic bot reply for this conversation.
  replyEngine.cancel(conv.id);
  const { msg, sent } = await replyEngine.sendAgentMessage(conv, text.trim(), adapter, reply_to_id || null);

  res.json({
    success: true,
    message: sent ? 'تم إرسال الرد بنجاح!' : 'تم حفظ الرد (لم يُرسل للمنصة — تحقق من ربط القناة)',
    sent,
    data: msg
  });
});

// --- LEADS & CRM ROUTES ---
// --- AI phone line: check Twilio and point the number at this server
router.post('/phone/connect', async (req, res) => {
  try { res.json(await require('../services/phoneService').connect()); } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// --- AI voice call: can the OpenAI key start a voice session? (admin)
router.post('/calls/check-key', async (req, res) => {
  try { res.json(await require('../services/callService').checkKey()); } catch (e) { res.status(500).json({ ok: false, message: e.message }); }
});

// --- AI voice call (admin side)
router.get('/calls/:token', (req, res) => {
  const s = require('../services/callService').get(req.params.token);
  if (!s) return res.status(404).json({ success: false, message: 'المكالمة غير موجودة' });
  res.json({ success: true, call: s });
});

// Booking rehearsal: scripted customers through the real chat pipeline (simulated calendar if Google Calendar is off).
router.post('/bookings/rehearse', (req, res) => {
  try { res.json({ success: true, job: require('../services/bookingRehearsal').start(String(req.body?.scenario || 'book'), { cleanup: req.body?.keep !== true }) }); }
  catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.get('/bookings/rehearse/:id', (req, res) => {
  const job = require('../services/bookingRehearsal').get(req.params.id);
  if (!job) return res.status(404).json({ success: false });
  res.json({ success: true, job });
});

// Call rehearsal: a simulated customer talks to the call AI (same script and tools), then the real analysis.
router.post('/calls/rehearse', (req, res) => {
  try {
    const job = require('../services/callRehearsal').start(String(req.body?.persona || 'buyer'), { maxTurns: Number(req.body?.max_turns) || 14, cleanup: req.body?.keep !== true, engine: req.body?.engine === 'text' ? 'text' : 'live' });
    res.json({ success: true, job });
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.get('/calls/rehearse/:id', (req, res) => {
  const job = require('../services/callRehearsal').get(req.params.id);
  if (!job) return res.status(404).json({ success: false });
  res.json({ success: true, job });
});

router.post('/conversations/:id/call-link', (req, res) => {
  const callService = require('../services/callService');
  const conv = storageService.getConversationById(req.params.id);
  if (!conv) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  if (!callService.isActive()) return res.status(400).json({ success: false, message: 'فعّل مكالمة الـ AI من الإعدادات، وتأكد من وجود مفتاح ذكاء اصطناعي (OpenRouter أو OpenAI).' });
  const s = callService.createSession(conv);
  if (!conv.ai_call_status) storageService.saveConversation({ id: conv.id, ai_call_status: 'offered' });
  res.json({ success: true, url: callService.publicUrl(s.token) });
});

// --- DELETE (dashboard trash buttons). Removes the data locally and from Supabase.
router.delete('/conversations/:id', async (req, res) => {
  const out = storageService.deleteConversation(req.params.id);
  if (!out) return res.status(404).json({ success: false, message: 'المحادثة غير موجودة' });
  const db = await supabaseService.deleteConversation(out.conversation);
  res.json({ success: true, message: 'تم حذف المحادثة وبيانات العميل', db });
});

// A customer in the CRM: the record and (by default) the conversation behind it.
router.delete('/leads/:id', async (req, res) => {
  const lead = storageService.getLeads().find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  const conv = lead.conversation_id && req.query.keep_conversation !== '1' ? storageService.getConversationById(lead.conversation_id) : null;
  if (conv) {
    const out = storageService.deleteConversation(conv.id);
    await supabaseService.deleteConversation(out.conversation);
  }
  storageService.deleteLead(lead.id);
  await supabaseService.deleteLead(lead);
  res.json({ success: true, message: conv ? 'تم حذف العميل ومحادثته' : 'تم حذف العميل' });
});

router.delete('/comments/:id', async (req, res) => {
  const c = storageService.deleteComment(req.params.id);
  if (!c) return res.status(404).json({ success: false, message: 'التعليق غير موجود' });
  await supabaseService.deleteComment(c.comment_id);
  res.json({ success: true, message: 'تم حذف التعليق' });
});

// --- EXPORT to Excel: ?scope=all|leads|conversations|messages|comments|appointments|posts&lang=ar|en
router.get('/export', async (req, res) => {
  try {
    const exportService = require('../services/exportService');
    const scope = String(req.query.scope || 'all');
    const lang = req.query.lang === 'en' ? 'en' : 'ar';
    const buf = await exportService.build(scope, lang);
    const day = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="atlead-${scope}-${day}.xlsx"`);
    res.send(buf);
  } catch (e) {
    console.error('[Export]', e);
    res.status(400).json({ success: false, message: e.message });
  }
});

router.get('/leads', (req, res) => {
  const list = storageService.getLeads();
  res.json({ success: true, leads: list });
});

router.post('/leads/:id/sync-sheet', async (req, res) => {
  const lead = storageService.getLeads().find(l => l.id === req.params.id);
  if (!lead) return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  const result = await googleSheetsService.syncLead({ ...lead, _manual: true });
  res.json(result);
});

router.post('/leads/:id/notify', async (req, res) => {
  const result = await crmService.resendHandoffEmail(req.params.id);
  res.json({
    success: result.success,
    message: result.success ? `تم إرسال تفاصيل العميل إلى: ${result.recipients.join(', ')}` : `فشل الإرسال: ${result.error}`
  });
});

router.post('/leads/sync-all', async (req, res) => {
  res.json(await googleSheetsService.syncAll());
});

// Sales team marks the outcome: won / lost / pending_human / not_purchased
router.patch('/leads/:id', async (req, res) => {
  const { purchase_status, notes } = req.body;
  const allowed = ['won', 'lost', 'pending_human', 'not_purchased'];
  if (purchase_status && !allowed.includes(purchase_status)) {
    return res.status(400).json({ success: false, message: 'حالة شراء غير صحيحة' });
  }
  const result = await crmService.setPurchaseStatus(req.params.id, purchase_status, notes);
  if (!result) return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  res.json({ success: true, message: 'تم تحديث حالة العميل' + (result.sync.success ? ' ومزامنتها مع الشيت' : ''), lead: result.lead });
});

// Payments received from a customer (JOD): the dashboard adds these up as income.
router.post('/leads/:id/payments', async (req, res) => {
  const amount = Math.round(Number(req.body.amount) * 1000) / 1000;
  if (!(amount > 0 && amount <= 1e6)) return res.status(400).json({ success: false, message: 'اكتب مبلغ صحيح أكبر من صفر' });
  const day = String(req.body.paid_at || '');
  const at = new Date(`${day}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day);
  // One spare day covers time zones ahead of the server.
  if (!valid || at.getTime() > Date.now() + 864e5) return res.status(400).json({ success: false, message: 'اختار تاريخ دفع صحيح، مش بالمستقبل' });
  const lead = await crmService.addPayment(req.params.id, { amount, paid_at: day });
  if (!lead) return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  res.json({ success: true, message: 'انحفظت الدفعة', lead });
});

router.delete('/leads/:id/payments/:paymentId', async (req, res) => {
  const lead = await crmService.removePayment(req.params.id, req.params.paymentId);
  if (!lead) return res.status(404).json({ success: false, message: 'الدفعة غير موجودة' });
  res.json({ success: true, message: 'انحذفت الدفعة', lead });
});

// --- COMMENTS ROUTES ---
router.get('/comments', (req, res) => {
  const comments = storageService.getComments();
  res.json({ success: true, comments });
});

// --- REELS & KEYWORD RULES (comment a word → fixed reply + DM with text/link/file/form) ---
const commentRules = require('../services/commentRules');
router.get('/reels', async (req, res) => {
  try {
    const out = await commentRules.media({ platform: String(req.query.platform || 'all'), reelsOnly: req.query.reels === '1' });
    res.json({ success: true, ...out, rules: commentRules.list(), form_url: commentRules.formUrl() });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});
router.get('/comment-rules', (req, res) => res.json({ success: true, rules: commentRules.list(), form_url: commentRules.formUrl() }));
router.post('/comment-rules', (req, res) => {
  try { res.json({ success: true, rule: commentRules.save(req.body || {}) }); } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.delete('/comment-rules/:id', (req, res) => res.json({ success: commentRules.remove(req.params.id) }));
router.post('/comment-rules/test', (req, res) => res.json({ success: true, ...commentRules.test(req.body || {}) }));
router.post('/comment-rules/file', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'لم يصل أي ملف.' });
  // Public link name: short and URL-safe. The original (Arabic) name is kept as the label.
  const original = Buffer.from(req.file.originalname || 'file', 'latin1').toString('utf8');
  const ext = (path.extname(original).toLowerCase().match(/^\.[a-z0-9]{1,8}$/) || [''])[0];
  const name = `rule_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
  try { fs.renameSync(req.file.path, path.join(uploadDir, name)); } catch (e) { return res.status(500).json({ success: false, message: e.message }); }
  res.json({ success: true, file_url: `/files/${name}`, file_name: original });
});

router.post('/comments/simulate', async (req, res) => {
  const { platform, post_id, message, user_name } = req.body;
  const result = await metaService.handleIncomingComment(platform || 'facebook', {
    comment_id: 'sim_comm_' + Date.now(),
    post_id: post_id || 'post_101',
    from: { id: 'user_' + Date.now(), name: user_name || 'متابع مهتم' },
    message: message || 'كم سعر النظام لو سمحت وبدي تفاصيل؟'
  }, { simulated: true });
  res.json(result);
});

// --- DASHBOARD STATS ---
router.get('/stats', (req, res) => {
  const convs = storageService.getConversations();
  const leads = storageService.getLeads();
  const comments = storageService.getComments();

  const totalConversations = convs.length;
  const hotLeads = leads.filter(l => l.classification === 'Hot' || l.buying_probability >= 75).length;
  const handedOffDeals = convs.filter(c => c.lead_stage === 'deal_closing' || c.lead_stage === 'handed_off' || !c.is_bot_active).length;
  const syncedSheets = leads.filter(l => l.google_sheet_synced).length;
  const totalComments = comments.length;
  const interestedComments = comments.filter(c => c.is_interested).length;

  res.json({
    success: true,
    stats: {
      totalConversations,
      hotLeads,
      handedOffDeals,
      syncedSheets,
      totalComments,
      interestedComments,
      byChannel: {
        whatsapp: convs.filter(c => c.channel === 'whatsapp').length,
        instagram: convs.filter(c => c.channel === 'instagram_dm').length,
        facebook: convs.filter(c => c.channel === 'facebook_messenger').length,
        simulator: convs.filter(c => c.channel === 'simulator').length
      }
    }
  });
});

// --- BOT TEST SIMULATOR (Live Testing in Dashboard) ---
// Uses exactly the same AI + memory + handoff + email + Sheets logic as the real channels
// (without the 10s delay, so you can test quickly).
function getOrCreateSimConversation(conversationId, name) {
  const existing = conversationId ? storageService.getConversationById(conversationId) : null;
  if (existing) return existing;
  return storageService.saveConversation({
    channel: 'simulator',
    external_user_id: 'test_client_' + Date.now(),
    customer_name: name,
    lead_stage: 'new',
    is_bot_active: true
  });
}

async function runSimulatorTurn(conv, text) {
  conv = storageService.getConversationById(conv.id);
  if (conv.is_bot_active === false) {
    return { bot_active: false, reply: null, agent_trace: conv.last_agent_trace || null, tools_executed: [], conversation: conv };
  }
  const history = { ...conv, messages: conv.messages.slice(0, -1) };
  const aiResult = await aiService.generateReply(history, text);
  const handoff = crmService.shouldHandoff(aiResult) && !conv.handoff_at;
  const replyText = crmService.replyForTurn(conv.id, aiResult, handoff);
  if (handoff && !crmService.keepBotUntilHuman()) storageService.saveConversation({ id: conv.id, is_bot_active: false });

  const lastCustomer = conv.messages[conv.messages.length - 1];
  const toolsExecuted = [
    ...(aiResult.agent_trace?.tools_used || []),
    supabaseService.isEnabled() ? 'supabase_sync' : 'local_json_store',
    googleSheetsService.isConfigured() ? 'google_sheets_sync' : null,
    handoff && notificationService.isConfigured() ? 'email_handoff_alert' : null
  ].filter(Boolean);
  const trace = aiResult.agent_trace
    ? { ...aiResult.agent_trace, tools_used: [...new Set(toolsExecuted)], approval_required: Boolean(aiResult.agent_trace.approval_required || handoff) }
    : null;
  const aiWithTrace = trace ? { ...aiResult, agent_trace: trace } : aiResult;

  storageService.addMessage(conv.id, {
    sender: 'bot',
    content: replyText,
    media_type: 'text',
    reply_to_id: lastCustomer?.id || null,
    reply_to_content: lastCustomer?.content || null,
    reply_to_sender: 'customer',
    agent_trace: trace
  });
  const updated = await replyEngine.applyAiState(storageService.getConversationById(conv.id), aiWithTrace, handoff);
  const lead = storageService.getLeads().find(l => l.conversation_id === conv.id) || null;
  return {
    bot_active: updated.is_bot_active !== false,
    reply: replyText,
    ai_details: { ...aiWithTrace, handoff_triggered: handoff },
    agent_trace: trace,
    tools_executed: [...new Set(toolsExecuted)],
    lead,
    conversation: updated
  };
}

router.post('/simulator/chat', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { message, conversation_id } = body;
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ success: false, message: 'الرسالة فارغة أو غير صالحة' });
    }
    const safeMessage = message.trim().slice(0, 4000);
    const conv = getOrCreateSimConversation(typeof conversation_id === 'string' ? conversation_id.trim() : null, 'عميل تجريبي (Simulator)');

    storageService.addMessage(conv.id, { sender: 'customer', content: safeMessage, media_type: 'text' });
    const result = await runSimulatorTurn(conv, safeMessage);
    if (!result.bot_active && !result.reply) {
      result.reply = 'المحادثة محوّلة إلى موظف — البوت متوقف مع هذا العميل. (يمكن إعادة تفعيله يدوياً من صندوق المحادثات)';
    }
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[Simulator] Unexpected error:', err.message);
    res.status(500).json({ success: false, message: 'تعذّر معالجة رسالة المحاكي حالياً، حاول مرة أخرى.' });
  }
});

router.post('/simulator/image', upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'لم يتم إرفاق صورة' });
  const conv = getOrCreateSimConversation(req.body.conversation_id, 'عميل صور (Image Test)');
  const caption = String(req.body.caption || '').trim();
  const description = await aiService.describeImage(req.file.path, req.file.mimetype || 'image/jpeg');
  const text = aiService.imageMessageText(caption, description);
  storageService.addMessage(conv.id, {
    sender: 'customer',
    content: text,
    media_type: 'image',
    media_url: `/uploads/${req.file.filename}`
  });
  const result = await runSimulatorTurn(conv, text);
  res.json({ success: true, image_description: description, understood: !!description, ...result });
});

router.post('/simulator/voice', upload.single('audio'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'لم يتم إرفاق ملف صوتي' });
  }
  const conv = getOrCreateSimConversation(req.body.conversation_id, 'عميل صوتي (Voice Test)');

  const transcript = await aiService.transcribeAudio(req.file.path, req.file.mimetype || 'audio/ogg');
  const messageText = transcript || aiService.VOICE_FAILED_TEXT;

  storageService.addMessage(conv.id, {
    sender: 'customer',
    content: messageText,
    media_type: 'audio',
    media_url: `/uploads/${req.file.filename}`,
    is_voice: true,
    voice_transcript: transcript
  });

  const result = await runSimulatorTurn(conv, messageText);
  if (!result.bot_active && !result.reply) {
    result.reply = 'تم استلام التسجيل الصوتي. المحادثة محوّلة إلى موظف — البوت متوقف.';
  }
  res.json({ success: true, transcript, transcription_failed: !transcript, ...result });
});

// Knowledge Base info and editable Supabase documents
router.get('/knowledge', async (req, res) => {
  try {
    const docs = await knowledgeService.getEditableDocuments();
    res.json({
      success: true,
      documents: docs.map(d => {
        // The FAQ is shown as simple "س: / ج:" text so it's easy to edit by hand.
        const isFaq = d.metadata?.source_key === 'faq';
        const content = isFaq && String(d.content || '').trim().startsWith('[')
          ? knowledgeService.faqToText(knowledgeService.parseFaq(d.content))
          : d.content;
        return {
          ...d,
          content,
          is_faq: isFaq,
          hint: isFaq ? 'كل سؤال بسطرين: «س: السؤال» ثم «ج: الجواب»، وسطر اختياري «كلمات: سعر، بكم» للكلمات الدالة عليه. اترك سطراً فارغاً بين الأسئلة.' : '',
          chars: String(content || '').length
        };
      }),
      faq_count: knowledgeService.getFaq().length,
      extra_text: knowledgeService.getExtraKnowledge(),
      system_prompt: knowledgeService.getSystemPrompt()
    });
  } catch (err) {
    res.status(500).json({ success: false, message: `تعذر تحميل قاعدة المعرفة: ${err.message}` });
  }
});

router.post('/knowledge/docs', async (req, res) => {
  try {
    const doc = await knowledgeService.createDocument(req.body || {});
    res.json({ success: true, document: doc, message: 'تمت إضافة الوثيقة، وأصبح البوت يجيب منها' });
  } catch (err) {
    res.status(400).json({ success: false, message: `تعذر إضافة الوثيقة: ${err.message}` });
  }
});

router.put('/knowledge/:id', async (req, res) => {
  try {
    const doc = await knowledgeService.updateDocument(req.params.id, req.body || {});
    if (!doc) return res.status(404).json({ success: false, message: 'الوثيقة غير موجودة' });
    res.json({ success: true, document: { ...doc, chars: String(doc.content || '').length }, message: 'تم حفظ الوثيقة وتحديث مصدر البوت' });
  } catch (err) {
    res.status(400).json({ success: false, message: `تعذر حفظ الوثيقة: ${err.message}` });
  }
});

router.post('/knowledge', (req, res) => {
  const extra = String(req.body?.extra_text ?? '').slice(0, 20000);
  storageService.updateSettings({ knowledge: { extra_text: extra } });
  res.json({ success: true, message: 'تم حفظ المعلومات الإضافية، وأصبح البوت يستخدمها في الردود' });
});

module.exports = router;
