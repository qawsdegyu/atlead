require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const storageService = require('./src/services/storageService');
// Registers the storage change listener right away: every change is mirrored to Supabase.
const supabaseSync = require('./src/services/supabaseSync');
const apiRoutes = require('./src/routes/apiRoutes');
const webhookRoutes = require('./src/routes/webhookRoutes');
const publicFormRoutes = require('./src/routes/publicFormRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
// Keep public call-turn payloads small; transcript batches get a separate bounded allowance.
app.use('/api/call', (req, res, next) => express.json({ limit: req.path.endsWith('/turn') ? '12kb' : '6mb' })(req, res, next));
app.use('/api/call', (err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'payload_too_large' });
  next(err);
});
app.use('/api/public/forms', express.json({ limit: '20kb' }));
app.use('/api/public/forms', (err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'too_large' });
  next(err);
});
app.use(express.json({
  limit: '50mb',
  // Keep the raw body so Meta webhook signatures (X-Hub-Signature-256) can be verified.
  verify: (req, res, buf) => { req.rawBody = buf; }
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Public health check for the hosting platform (Railway) — no data exposed.
app.get('/healthz', (req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()) }));

// Public legal pages required by Meta to publish the app (Live mode).
const legalPage = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — atlead</title>
<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.7;color:#222}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:1.6em}</style>
</head><body><h1>${title}</h1><p><em>Last updated: ${new Date().toISOString().slice(0, 10)}</em></p>${body}</body></html>`;

// Public Company Profile / Portfolio PDF
app.get(['/portfolio.pdf', '/uploads/portfolio.pdf'], (req, res) => {
  const pdfPath = path.join(__dirname, 'Atlead Company Portfolio (ENG).pdf');
  if (fs.existsSync(pdfPath)) {
    res.set('Content-Type', 'application/pdf');
    res.set('Cache-Control', 'public, max-age=86400');
    return res.sendFile(pdfPath);
  }
  res.status(404).send('Portfolio not found');
});

app.get('/privacy', (req, res) => res.send(legalPage('Privacy Policy', `
<p>atlead ("we") operates an automated sales assistant that replies to messages and comments sent to our Facebook Page, Instagram account and WhatsApp number.</p>
<h2>Data we collect</h2>
<p>When you message or comment on our accounts we receive your name, your platform user ID, the content of your messages (text and images), and any contact details you choose to share (such as phone number or email).</p>
<h2>How we use it</h2>
<p>We use this data only to answer your questions, follow up on your request, and let our sales team contact you. We do not sell your data or use it for advertising.</p>
<h2>Storage and retention</h2>
<p>Conversations are stored in our secured database and internal sales records for as long as needed to serve you, and deleted on request.</p>
<h2>Sharing</h2>
<p>Data is processed by our service providers (Meta, hosting, database and AI providers) only to operate this service.</p>
<h2>AI qualification calls</h2>
<p>During an AI call, your voice may be processed live by the browser or configured speech/AI providers. We store the call transcript and, when available, estimated speaking-rate metrics and speech-recognition confidence with the customer record; these are approximate and are not a definitive pronunciation assessment. The atlead application does not store a raw audio recording.</p>
<h2>Your rights / deletion</h2>
<p>You can ask us to delete your data at any time — see <a href="/data-deletion">Data Deletion Instructions</a>.</p>
<h2>Contact</h2>
<p>Send us a message on our Facebook Page or Instagram account.</p>`)));

app.get('/data-deletion', (req, res) => res.send(legalPage('Data Deletion Instructions', `
<p>To delete all data atlead holds about you, send the message <strong>"delete my data"</strong> to our Facebook Page or Instagram account, or contact us through the Page.</p>
<p>We will delete your conversation history and contact details from our systems within 30 days and confirm once done.</p>
<p>You can also remove the app's access from Facebook: Settings &amp; Privacy → Settings → Apps and Websites.</p>`)));

app.get('/terms', (req, res) => res.send(legalPage('Terms of Service', `
<p>By messaging atlead's accounts you agree that replies may be generated automatically by an AI assistant and reviewed by our team. Information provided by the assistant is for general guidance; final offers and prices are confirmed by our sales team.</p>`)));

// Post images must be public: Instagram downloads the image from this URL when publishing.
// Only files created by the post planner (random, unguessable names) are served.
app.get('/media/:name', async (req, res) => {
  // Restored from Supabase Storage if this server lost the file (redeploy / wiped disk).
  const file = await require('./src/services/imageService').ensureLocal(req.params.name);
  if (!file) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(file, { dotfiles: 'allow' }); // the name is already validated
});

// Webhooks must stay public (Meta calls them). Everything else = admin dashboard.
app.use('/webhook', webhookRoutes);

// Brand files (logo, icons, banner) are public: the login page, the call page and link previews use them.
app.use('/brand', express.static(path.join(__dirname, 'public', 'brand'), { maxAge: '7d' }));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, 'public', 'brand', 'favicon-32.png'), { dotfiles: 'allow', maxAge: '7d' }));

// The customer's AI voice call page (public; access = the private link token).
const callRoutes = require('./src/routes/callRoutes');
app.use('/call', callRoutes.page);
app.use('/api/call', callRoutes.api);

// Files the owner attached to a comment rule (public: they are sent to commenters in the DM).
app.get('/files/:name', (req, res) => {
  const name = String(req.params.name);
  if (!/^rule_[\w.-]+$/.test(name)) return res.status(404).end();
  const listed = require('./src/services/commentRules').list().some(r => r.file_url === `/files/${name}`);
  if (!listed) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(storageService.getUploadsDir(), name), { dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

// Shareable customer forms: public pages and API stay outside dashboard authentication.
app.use('/api/public/forms', publicFormRoutes);
app.get('/forms/:slug', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'form-page.html'));
});

// Free-consultation form (public; sent in comment DMs). Each submission becomes a Prospect lead.
const consultHits = new Map();
app.get('/consult', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'src', 'views', 'consult.html'), { dotfiles: 'allow' });
});
app.post('/api/consult', express.json({ limit: '20kb' }), async (req, res) => {
  // Never let an arbitrary caller choose a fresh rate-limit key via X-Forwarded-For.
  // If a deployment wants proxy-aware IPs, configure Express trust proxy explicitly.
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  const now = Date.now();
  const recent = (consultHits.get(ip) || []).filter(t => now - t < 60 * 60 * 1000);
  if (recent.length >= 8) return res.status(429).json({ ok: false, error: 'too_many' });
  consultHits.set(ip, [...recent, now]);
  try {
    const out = await require('./src/services/consultService').submit(req.body || {});
    res.status(out.ok ? 200 : 400).json(out);
  } catch (e) {
    console.error('[Consult] submit failed:', e.message);
    res.status(500).json({ ok: false, error: 'failed' });
  }
});

// Google Calendar: the engineer signs in with Google once (link from the dashboard). State-protected.
const calendarPage = (ok, title, body) => `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>atlead — ${title}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0b;color:#f4f4f5;font-family:system-ui,Tahoma,sans-serif;padding:24px;text-align:center}
.card{max-width:420px}.mark{font-size:30px;font-weight:700;background:linear-gradient(90deg,#ef3b2d,#ff6f20,#ffa04d);-webkit-background-clip:text;background-clip:text;color:transparent;direction:ltr}
h1{font-size:22px;margin:22px 0 10px;color:${ok ? '#4ade80' : '#ffb37f'}}p{color:#a8a8b0;line-height:1.7}</style></head><body><div class="card"><img src="/brand/atlead-logo.png" alt="atlead." style="width:150px;height:auto"><h1>${title}</h1><p>${body}</p></div></body></html>`;
app.get('/connect-calendar/:token', (req, res) => {
  const url = require('./src/services/calendarService').googleAuthUrl(String(req.params.token));
  if (!url) return res.status(410).send(calendarPage(false, 'الرابط منتهي', 'انتهت صلاحية رابط الربط. اطلب رابطاً جديداً من لوحة تحكم atlead.'));
  res.redirect(url);
});
app.get('/oauth/google/callback', async (req, res) => {
  if (req.query.error) return res.status(400).send(calendarPage(false, 'لم يتم الربط', 'تم إلغاء الموافقة على Google. يمكنك فتح الرابط مرة أخرى والضغط على «السماح».'));
  try {
    const { email } = await require('./src/services/calendarService').finishConnect(String(req.query.code || ''), String(req.query.state || ''));
    res.send(calendarPage(true, 'تم ربط التقويم', `تقويم ${escAttr(email || 'Google')} مربوط الآن بـ atlead. سيحجز المساعد مواعيد الاستشارة فيه تلقائياً في الأوقات المتاحة فقط. يمكنك إغلاق هذه الصفحة.`));
  } catch (e) {
    res.status(400).send(calendarPage(false, 'لم يتم الربط', escAttr(e.response?.data?.error_description || e.message)));
  }
});

// AI phone line (Twilio). Public, but every request must carry a valid Twilio signature.
const phoneService = require('./src/services/phoneService');
const twiml = (res, body) => res.type('text/xml').send(body);
app.post('/voice/incoming', (req, res) => {
  if (!phoneService.validSignature(req)) return res.status(403).send('Forbidden');
  twiml(res, phoneService.incoming(req.body));
});
app.post('/voice/after-dial', (req, res) => {
  if (!phoneService.validSignature(req)) return res.status(403).send('Forbidden');
  twiml(res, phoneService.afterDial(req.body, String(req.query.t || '')));
});

// Admin protection: set ADMIN_PASSWORD (and optionally ADMIN_USER) in the environment.
// Two ways in: a login page (/login → signed session cookie) or HTTP Basic auth.
const crypto = require('crypto');
const SESSION_COOKIE = 'atl_admin';
const SESSION_DAYS = 30;
const adminPasswordRequired = () => process.env.NODE_ENV === 'production'
  || !!(process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RAILWAY_ENVIRONMENT_NAME)
  || ['production', 'preview'].includes(process.env.VERCEL_ENV);
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};
const sign = (value) => crypto.createHmac('sha256', String(process.env.ADMIN_PASSWORD)).update(value).digest('hex');
const makeSession = () => {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return `${exp}.${sign(exp)}`;
};
const validSession = (raw) => {
  const [exp, sig] = String(raw || '').split('.');
  return !!exp && !!sig && Number(exp) > Date.now() && safeEqual(sig, sign(exp));
};
const readCookie = (req, name) => {
  const m = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
};

const safeNext = (n) => (/^\/(?![/\\])/.test(String(n || '')) ? String(n) : '/');
const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const loginPage = (error = '', next = '/') => `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>تسجيل الدخول — atlead</title>
<link rel="icon" href="/brand/favicon-32.png"><link rel="apple-touch-icon" href="/brand/apple-touch-icon.png"><meta name="theme-color" content="#FFFFFF">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600&display=swap">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;background:#fff;color:#18181B;font-family:'IBM Plex Sans Arabic',system-ui,Tahoma,sans-serif}
main{flex:1 1 420px;display:flex;align-items:center;justify-content:center;padding:48px 24px}form{width:100%;max-width:380px}.logo{width:168px;height:auto;display:block;margin-bottom:28px}
h1,.cover p{font-weight:600}h1{font-size:24px;line-height:1.5;margin:0 0 6px}.lede{margin:0 0 8px;font-size:16px;color:#52525B}
label{display:block;font-size:15px;font-weight:500;margin:18px 0 8px}input{width:100%;height:48px;padding:0 16px;border:1px solid #D5D5DB;border-radius:8px;font:inherit;font-size:16px;background:#fff;color:#18181B}
input:focus-visible,button:focus-visible{outline:2px solid #D8381A;outline-offset:2px}button{margin-top:26px;width:100%;height:48px;border:0;border-radius:8px;background:#D8381A;color:#fff;font:inherit;font-size:16px;font-weight:600;cursor:pointer}button:hover{background:#BF2F14}
.err{margin-top:16px;padding:12px 14px;border-radius:10px;background:#FDECEA;color:#9B1C1C;font-size:15px}
.cover{flex:1.2 1 460px;position:relative;overflow:hidden;background:#A8551F}.cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.cover p{position:relative;margin:0;padding:56px 52px;color:#fff;font-size:36px;line-height:1.55;text-shadow:0 1px 18px rgba(60,25,5,.45)}
@media(max-width:820px){.cover{display:none}}</style></head><body>
<main><form method="post" action="/login"><input type="hidden" name="next" value="${escAttr(next)}"><img class="logo" src="/brand/atlead-logo.png" alt="atlead."><h1>أهلاً فيك</h1><p class="lede">ادخل على لوحة المبيعات.</p>
<label for="username">اسم المستخدم</label><input id="username" name="username" autocomplete="username" value="admin">
<label for="password">كلمة المرور</label><input id="password" name="password" type="password" autocomplete="current-password" autofocus>
${error ? `<div class="err" role="alert">${error}</div>` : ''}<button type="submit">دخول</button></form></main>
<div class="cover"><img src="/brand/login-cover.webp" alt=""><p>من أول رسالة<br>لحد البيع.</p></div></body></html>`;

app.get('/login', (req, res) => {
  if (!process.env.ADMIN_PASSWORD && adminPasswordRequired()) {
    return res.status(503).send(loginPage('لوحة التحكم غير متاحة حتى يتم ضبط ADMIN_PASSWORD على الخادم.', safeNext(req.query.next)));
  }
  res.send(loginPage('', safeNext(req.query.next)));
});
app.post('/login', (req, res) => {
  const password = process.env.ADMIN_PASSWORD;
  const user = process.env.ADMIN_USER || 'admin';
  if (!password) {
    if (adminPasswordRequired()) return res.status(503).send(loginPage('لوحة التحكم غير متاحة حتى يتم ضبط ADMIN_PASSWORD على الخادم.', '/'));
    return res.redirect('/');
  }
  const { username = '', password: pass = '', next = '/' } = req.body || {};
  if (safeEqual(String(username).trim(), user) && safeEqual(pass, password)) {
    res.set('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(makeSession())}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`);
    return res.redirect(safeNext(next)); // e.g. the link from the Telegram morning message
  }
  res.status(401).send(loginPage('اسم المستخدم أو كلمة السر غلط', safeNext(next)));
});
app.get('/logout', (req, res) => {
  res.set('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  res.redirect('/login');
});

// The shareable form page is public; expose only its client script before dashboard authentication.
app.get('/forms-public.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'forms-public.js'));
});

app.use((req, res, next) => {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    if (!adminPasswordRequired()) return next();
    return res.status(503).json({ success: false, message: 'Dashboard authentication is not configured' });
  }
  if (validSession(readCookie(req, SESSION_COOKIE))) return next();
  const user = process.env.ADMIN_USER || 'admin';
  const [scheme, encoded] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Basic' && encoded) {
    const [u, ...rest] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
    if (safeEqual(u, user) && safeEqual(rest.join(':'), password)) return next();
  }
  // Browsers get the login page; API calls get a plain 401.
  if (req.method === 'GET' && !req.path.startsWith('/api') && (req.headers.accept || '').includes('text/html')) {
    return res.redirect(req.originalUrl && req.originalUrl !== '/' ? `/login?next=${encodeURIComponent(req.originalUrl)}` : '/login');
  }
  res.status(401).json({ success: false, message: 'Authentication required' });
});

// Static files (Dashboard UI & Uploads)
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(storageService.getUploadsDir()));

// Mount routes
app.use('/api/marketing', require('./src/routes/marketingRoutes'));
app.use('/api', apiRoutes);

app.get('/google_apps_script.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'google_apps_script.js'));
});
app.get('/supabase_schema.sql', (req, res) => {
  res.sendFile(path.join(__dirname, 'supabase_schema.sql'));
});

// Seed initial realistic data if empty
function seedDemoDataIfEmpty() {
  const convs = storageService.getConversations();
  if (convs.length === 0) {
    console.log('Seeding initial demo data for atlead dashboard...');

    // 1. A WhatsApp lead who agreed on deal / consultation (Handoff active, bot paused)
    const conv1 = storageService.saveConversation({
      id: 'conv_demo_whatsapp_01',
      channel: 'whatsapp',
      external_user_id: '+962791234567',
      customer_name: 'أحمد التميمي (مؤسسة الأفق للتوزيع)',
      customer_phone: '+962791234567',
      lead_stage: 'deal_closing',
      classification: 'Hot',
      interest_score: 95,
      is_bot_active: false,
      handoff_at: new Date().toISOString(),
      handoff_reason: 'وافق على جلسة الاستشارة المجانية وطلب التواصل من الفريق'
    });

    storageService.addMessage(conv1.id, {
      sender: 'customer',
      content: 'مرحبا، نحنا شركة توزيع استيراد بالاردن، وبوصلنا فوق الـ 200 رسالة يومياً ع الواتساب وفيسبوك والموظفين ما بلحقوا يردوا وبتضيع علينا مبيعات.'
    });
    storageService.addMessage(conv1.id, {
      sender: 'bot',
      content: 'أهلاً وسهلاً بك أستاذ أحمد! هاي بالظبط من أكتر المشاكل اللي بنحلها في atlead عبر أنظمة المبيعات الذكية (AI Sales Systems) وتأهيل العملاء التلقائي بحيث البوت يستقبل الاستفسار، يفهم الطلب ويسجله بالـ CRM بدون أي تأخير. الاستفسارات بتجيكم من الواتساب بس ولا كمان من منصات ثانية؟'
    });
    storageService.addMessage(conv1.id, {
      sender: 'customer',
      content: 'بتجينا من واتساب وفيسبوك وإنستا. تمام ممتاز، كيف بنقدر نرتب موعد أو نبدأ معكم ونشوف كيف النظام بشتغل؟'
    });
    storageService.addMessage(conv1.id, {
      sender: 'bot',
      content: 'تمام، م. مهند من قسم المبيعات في شركة atlead رح يتواصل معك بأسرع وقت لمتابعة كافة التفاصيل وترتيب كل شيء معك. شكراً لاهتمامك وثقتك.'
    });

    // Lead 1
    storageService.saveLead({
      conversation_id: conv1.id,
      name: 'أحمد التميمي',
      phone: '+962791234567',
      channel: 'whatsapp',
      business_type: 'تجارة وتوزيع الجملة',
      identified_problem: 'ضغط هائل في رسائل الواتساب وتأخر الرد وضياع صفقات',
      proposed_solution: 'AI Sales System + WhatsApp Lead Qualification',
      lead_stage: 'Deal Agreed',
      classification: 'Hot',
      buying_probability: 95,
      deal_status: 'agreed',
      notes: 'تم تحويله إلى م. مهند. جاهز للتعاقد وتم إيقاف البوت في المحادثة.',
      google_sheet_synced: true
    });

    // 2. An Instagram DM lead in discovery
    const conv2 = storageService.saveConversation({
      id: 'conv_demo_ig_02',
      channel: 'instagram_dm',
      external_user_id: 'ig_sara_design',
      customer_name: 'سارة خالد (@saradesign_jo)',
      customer_handle: '@saradesign_jo',
      lead_stage: 'discovery',
      classification: 'Warm',
      interest_score: 65,
      is_bot_active: true
    });
    storageService.addMessage(conv2.id, {
      sender: 'customer',
      content: 'مرحبا، شفت البوست تبعكم عن أتمتة مبيعات المتاجر، شو الأسعار عندكم؟'
    });
    storageService.addMessage(conv2.id, {
      sender: 'bot',
      content: 'أهلاً وسهلاً بك سارة! كل نظام بنبنيه في atlead بيكون مخصص ومفصل حسب حجم شغلك والأنظمة اللي بتستخدميها، لهيك ما بنعطي أسعار جاهزة. بنعمل جلسة استشارة مجانية مدتها 30 دقيقة نفهم فيها احتياج متجرك بالضبط ونعطيك خطة عمل وتكلفة دقيقة. شو نوع المنتجات اللي بتقدموها بمتجركم؟'
    });

    // Lead 2
    storageService.saveLead({
      conversation_id: conv2.id,
      name: 'سارة خالد',
      phone: 'غير مسجل بعد',
      channel: 'instagram_dm',
      business_type: 'متجر إلكتروني وتصميم',
      identified_problem: 'استفسار عن أسعار أتمتة المتاجر',
      proposed_solution: 'جلسة استشارة مجانية لتقييم الاحتياج',
      lead_stage: 'Discovery',
      classification: 'Warm',
      buying_probability: 65,
      deal_status: 'in_progress',
      notes: 'تم توضيح سياسة التسعير واقتراح الاستشارة المجانية.'
    });

    // 3. Sample Facebook comment with Auto-DM
    storageService.saveComment({
      platform: 'facebook',
      post_id: 'post_sales_systems_01',
      comment_id: 'fb_comm_99128',
      user_name: 'عمر القواسمي',
      comment_text: 'بدي أعرف كم تكلفة الشات بوت للعيادات وكيف بقدر أجربه؟',
      bot_reply_text: 'أهلاً بك أستاذ عمر! تم إرسال كافة التفاصيل ورابط التواصل على الخاص (DM) لخدمتك بأفضل شكل 🚀',
      sentiment: 'interested',
      is_interested: true,
      dm_triggered: true,
      dm_sent_at: new Date().toISOString()
    });
  }
}

// Demo data only when explicitly requested (SEED_DEMO=true) — keeps real CRM/Sheets clean.
if (process.env.SEED_DEMO === 'true') seedDemoDataIfEmpty();

// Catch all to serve frontend
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Server
async function bootstrap() {
  const supabaseService = require('./src/services/supabaseService');
  const waQrService = require('./src/services/waQrService');
  const metaService = require('./src/services/metaService');

  // 1. Default settings for new features
  const s = storageService.getSettings();
  storageService.updateSettings({
    whatsapp: { mode: s.whatsapp?.mode || 'qr' },
    notifications: {
      enabled: s.notifications?.enabled ?? true,
      recipients: s.notifications?.recipients || [],
      notify_new_messages_after_handoff: s.notifications?.notify_new_messages_after_handoff ?? true
    },
    handoff: {
      closing_deal_threshold_percent: s.handoff?.closing_deal_threshold_percent ?? 85,
      auto_stop_bot_after_handoff: true,
      // The rep's name in the handoff text becomes {rep}, so the assigned rep's name is used.
      ...(s.handoff?.handoff_message && s.handoff?.representative_name && s.handoff.handoff_message.includes(s.handoff.representative_name)
        ? { handoff_message: s.handoff.handoff_message.split(s.handoff.representative_name).join('{rep}') }
        : {})
    },
    business_hours: { ...require('./src/services/businessHours').DEFAULTS, ...(s.business_hours || {}) },
    follow_up: { enabled: true, after_hours: 20, min_probability: 60, max_per_customer: 2, use_ai: true, ...(s.follow_up || {}) },
    daily_report: { enabled: true, time: '20:00', ...(s.daily_report || {}) },
    backup: { enabled: true, keep_days: 14, ...(s.backup || {}) },
    sales_team: { members: [], ...(s.sales_team || {}) },
    marketing: { enabled: true, morning_time: '09:00', language: 'ar', free_image_fallback: true, publish_facebook: true, publish_instagram: true, publish_telegram_channel: false, ...(s.marketing || {}) },
    telegram: { notify_handoffs: true, ...(s.telegram || {}) },
    ai: { image_understanding_enabled: s.ai?.image_understanding_enabled ?? true },
    ai_call: { enabled: s.ai_call?.enabled ?? true, model: s.ai_call?.model || 'gpt-4o-mini-realtime-preview', voice: s.ai_call?.voice || 'coral', ...(s.ai_call || {}) },
    bot: {
      reply_delay_seconds: s.bot?.reply_delay_seconds ?? 3,
      quote_replies: s.bot?.quote_replies ?? true,
      typing_indicator: s.bot?.typing_indicator ?? true,
      pause_on_human_reply: s.bot?.pause_on_human_reply ?? true,
      human_pause_hours: s.bot?.human_pause_hours ?? 0
    }
  }, { skipDbSync: true });

  // 2. Load settings (API keys, tokens...) from the database if Supabase is configured
  let dbSettings = null;
  let settingsReadFailed = false;
  try {
    dbSettings = await supabaseService.loadSettings();
  } catch (err) {
    settingsReadFailed = true;
    console.error('[Settings] Could not load Supabase settings; keeping local settings and refusing to overwrite the database:', err.message);
  }
  if (dbSettings) {
    storageService.updateSettings(dbSettings, { skipDbSync: true });
    console.log('[Settings] Loaded from Supabase (app_settings)');
  } else if (!settingsReadFailed && supabaseService.isEnabled()) {
    await supabaseService.saveSettings(storageService.getSettings());
  }

  // Runtime answers must come from Supabase knowledge_docs, not from the GitHub checkout.
  await require('./src/services/knowledgeService').loadFromSupabase();

  // Marketing posts (and the day of the last morning message) come back from the database.
  await require('./src/services/marketingService').restoreFromDb().catch(err => console.error('[Marketing] restore error:', err.message));

  if (storageService.isServerless()) {
    console.warn('⚠️ Serverless hosting detected (Vercel): WhatsApp QR, 10s delayed replies, follow-ups, daily report and backups need an always-on server (Railway).');
    return;
  }

  // 2b. Send everything to Supabase (backfills data saved before Supabase was connected)
  setTimeout(() => supabaseSync.fullSync().catch(err => console.error('[Supabase] initial sync error:', err.message)), 10000);

  // 3. Restore WhatsApp QR session (if previously linked)
  await waQrService.autoStart();

  // 3b. Customers who wrote just before a restart lost their 10s timer → answer them.
  //     Wait a bit so WhatsApp has time to reconnect first.
  setTimeout(() => {
    const replyEngine = require('./src/services/replyEngine');
    const whatsappService = require('./src/services/whatsappService');
    replyEngine.resumePending(conv => require('./src/services/schedulerService').getAdapter(conv));
  }, 20000);

  // 3c. Detect own Page / Instagram ids (prevents replying to our own comments)
  metaService.ensureOwnIds().catch(() => {});

  // 5. Background jobs: follow-ups, daily report, backups, emails held after hours
  require('./src/services/schedulerService').start();

  // 4. Resume comments that were waiting for a reply when the server stopped
  storageService.getComments().filter(c => c.status === 'pending').forEach(c => {
    metaService.processComment(c.platform, c.comment_id).catch(() => {});
  });
}

bootstrap().catch(err => console.error('Bootstrap error:', err.message));

// Vercel (serverless) imports the app instead of running a server.
module.exports = app;

if (!process.env.VERCEL) phoneService.attach(app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 atlead Sales Chatbot & Omnichannel CRM is Running!`);
  console.log(`🌐 Dashboard URL: http://localhost:${PORT}`);
  if (!process.env.ADMIN_PASSWORD) {
    console.log(adminPasswordRequired()
      ? '🚨 ADMIN_PASSWORD is required — dashboard routes are disabled until it is configured.'
      : '⚠️  ADMIN_PASSWORD not set — dashboard is open in local development.');
  }
  console.log(`📡 Meta Webhook:  http://localhost:${PORT}/webhook/meta`);
  console.log(`💬 WhatsApp Webhook: http://localhost:${PORT}/webhook/whatsapp`);
  console.log(`====================================================`);
}));
