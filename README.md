# atlead — نظام المبيعات الذكي وإدارة المحادثات (AI Sales & CRM)

منصة لإدارة استفسارات العملاء وتأهيلهم عبر قنوات التواصل (**WhatsApp**، **Instagram DM**، **Facebook Messenger**، والتعليقات والنماذج) ضمن لوحة تحكم واحدة. يعتمد النظام على ذاكرة موحدة للعميل، ومكالمة تأهيل صوتية قبل حجز المواعيد، وفحص المخرجات مقابل ملفات المعرفة المعتمدة، مع ربط مع **Supabase** و**Google Sheets** و**Google Calendar**.

---

## الدخول المباشر إلى الموقع المنشور (Live Deployment)

يمكن فتح المنصة مباشرة عبر النطاق الأساسي المنشور لاختبار جميع المزايا من المتصفح دون الحاجة لتثبيت محلي:

| البند | القيمة |
| :--- | :--- |
| **رابط الموقع الأساسي** | [https://atlead-production.up.railway.app](https://atlead-production.up.railway.app) |
| **اسم المستخدم (`ADMIN_USER`)** | `admin` |
| **كلمة السر (`ADMIN_PASSWORD`)** | `abdel` |

> **للتجربة السريعة بعد تسجيل الدخول:** افتح **صندوق المحادثات الموحد** ثم اضغط زر **اختبار البوت** من أعلى قائمة المحادثات لتجربة الوكيل الذكي ومكالمة التأهيل وبوابة الموافقة البشرية مباشرة، أو جرّب نموذج الاستشارة العام على [`/consult`](https://atlead-production.up.railway.app/consult). *(بيانات الدخول أعلاه مخصصة لتسجيل الدخول ومراجعة المنصة عبر الواجهة؛ وفي بيئة الإنتاج الفعلي يمكن تدوير `ADMIN_PASSWORD` مباشرة من إعدادات Railway).*

---

## المتطلبات

| المكون | الحالة | ملاحظات |
| :--- | :--- | :--- |
| **Node.js + npm** | مطلوب | إصدار `22.x` أو أحدث (تم التشغيل والاختبار على `v24.22.1`) |
| **متصفح حديث** | مطلوب | Chrome أو Edge أو Safari (يُفضّل Chrome/Edge لاختبار الصوت على `/call/:token`) |
| **مفتاح ذكاء اصطناعي واحد** | اختياري / موصى به | يكفي مفتاح واحد لتشغيل الردود الحية والمكالمة الصوتية:<br>• `OPENROUTER_API_KEY` (`sk-or-...`) للمحادثة وصوت المتصفح<br>• أو `GEMINI_API_KEY` (`AIza...`) للمحادثة والصور والفويسات<br>• أو `OPENAI_API_KEY` (`sk-...`) للمحادثة وصوت OpenAI Realtime<br>*(في حال عدم وجود مفتاح: يعمل النظام محلياً بالردود المبرمجة من ملفات المعرفة، كما تعمل جميع الاختبارات الآلية بدونه)* |
| **تكاملات الإنتاج** | اختيارية | Supabase، Google Sheets/Calendar، Meta (FB/IG)، WhatsApp، Gmail، Telegram، Twilio |

---

## خطوات التشغيل المحلي

### 1. تثبيت الحزم
```bash
npm install
```

### 2. إعداد ملف البيئة (`.env`)
> في التشغيل المحلي (بدون ضبط `ADMIN_PASSWORD`) تفتح لوحة التحكم مباشرة دون شاشة تسجيل دخول.

انسخ ملف `.env.example` إلى `.env`. إذا أردت تشغيل الردود بالذكاء الاصطناعي أضف مفتاحاً واحداً فقط:
```env
PORT=3000
SEED_DEMO=true
OPENROUTER_API_KEY=sk-or-v1-...
# أو استخدم أحد المفاتيح الأخرى:
# GEMINI_API_KEY=AIza...
# OPENAI_API_KEY=sk-...
```

### 3. تشغيل الخادم مع البيانات التجريبية
- **على Windows (PowerShell):**
  ```powershell
  $env:SEED_DEMO="true"; npm start
  ```
- **على macOS / Linux / Git Bash:**
  ```bash
  SEED_DEMO=true npm start
  ```
  *(إذا كان `SEED_DEMO=true` مفعّلاً في `.env` فيكفي تشغيل `npm start`)*.

### 4. فتح اللوحة في المتصفح
افتح العنوان **`http://localhost:3000`**.
- من الشريط العلوي يمكنك التبديل بين الواجهة **العربية** و**EN** والمظهر الفاتح والداكن.
- لإضافة أو تغيير مفتاح الـ AI من الواجهة دون تعديل ملفات: ادخل إلى **إعدادات الربط والـ APIs** ← بطاقة **AI** ← أدخل المفتاح ← **حفظ الإعدادات**.

### 5. تشغيل الاختبارات الآلية
تضم الحزمة **194 اختباراً** تغطي مسارات المحادثة، الذاكرة، التأهيل، التقويم، والموافقة البشرية دون الحاجة لاتصال خارجي أو مفاتيح حية:
```bash
npm test
```

---

## سيناريو تجربة مقترح (من البداية للنهاية)

هذا المسار يختبر الوظائف الأساسية للنظام خطوة بخطوة:

1. **استقبال عميل جديد وحفظ تفاصيله في الذاكرة:**
   - يذكر العميل نوع نشاطه وحجم استفساراته والمشكلة التي يواجهها (مثلاً: *"عندي مطعم، بيوصلنا 40 رسالة باليوم وما بنلحق نرد"*).
   - يقوم `customerMemoryService` باستخلاص النشاط والمشكلة وحفظها في سجل العميل لتدخل في سياق الردود التالية.
2. **التعامل مع سؤال السعر ومنع التكرار:**
   - عند سؤال العميل *"كم السعر عندكم؟"*، يلتزم النظام بسياسة المعرفة دون إعطاء أسعار أو باقات غير موجودة (`ungroundedNumbers`)، ويحذف `removeAnsweredQuestions` أي سؤال مكرر عن نوع النشاط لأنه محفوظ بالفعل.
3. **التأجيل مقابل طلب موعد:**
   - إذا قال العميل *"خليني أفكر وبنتواصل الأسبوع الجاي"*، يحترم النظام رغبته دون ضغط أو تحويل قسري.
   - إذا طلب موعداً مع المهندس، يتدخل مسار التأهيل الصوتي (`Voice Qualification Gate`): عند توفر مفتاح AI ينشئ النظام رابطاً خاصاً للمكالمة الصوتية (`/call/<token>`) للتحقق من الجدية وتحديد الاحتياج قبل فتح مواعيد Google Calendar؛ وعند غياب المفتاح يوضح أن الموعد لا يُؤكّد قبل إتمام هذه المرحلة.
4. **بوابة الموافقة البشرية وتحديث الـ CRM:**
   - إذا طلب العميل التحدث مباشرة مع موظف المبيعات، يتوقف المسار عند بطاقة **بوابة الموافقة البشرية** (`Approve` / `Reject & resume`).
   - عند الموافقة تتحدث حالة المحادثة ويتم إيقاف البوت، ويُحفظ السجل كاملاً في **إدارة الصفقات والـ CRM**.

---

## مدخلات جاهزة للاختبار

### أ) تجربة سريعة من واجهة المتصفح
1. **المحاكي التفاعلي (`اختبار البوت` / `Test Bot`):**
   - في **صندوق المحادثات الموحد** اضغط زر **اختبار البوت** من أعلى قائمة المحادثات.
   - يمكنك استخدام أزرار السيناريوهات الجاهزة أعلى النافذة (`Turn 1` ثم `Turn 2`، أو `Guardrail: سؤال سعر غير موثق`، أو `Approval Gate: طلب تحويل لموظف`) أو كتابة أي رسالة جديدة.
   - ستظهر أسفل كل رد شجرة **خطوات الوكيل (`Agent trace`)** مع الأدوات التي نُفّذت، وفي حال التحويل تظهر أزرار **موافقة وتحويل** و**رفض** في اللوحة الجانبية وداخل المحاكي.
2. **مكالمة الـ AI الصوتية (`/call/:token`):** *(تتطلب مفتاح AI واحداً)*
   - افتح أي محادثة في الصندوق الموحد واضغط **نسخ رابط مكالمة الـ AI** من اللوحة الجانبية (أو استخدم الرابط الذي يولّده المحاكي) ثم افتحه في تبويب جديد.
3. **النماذج التفاعلية وربطها بالذاكرة (`/forms/:slug`):**
   - من تبويب **Forms & AI follow-up** اضغط **حفظ** ثم **معاينة**، واملأ البيانات التالية:
     - **الاسم الكامل:** `رامي الخطيب`
     - **رقم واتساب:** `0791234567`
     - **طبيعة الشغل:** `عيادة تجميل وزراعة أسنان`
     - **الاستفسارات شهرياً:** `350`
     - **أكبر تحدي:** `تأخر الرد على استفسارات الإنستغرام وضياع المواعيد ليلاً`
   - فعّل خانة الموافقة وأرسل النموذج، ثم راجع **صندوق المحادثات الموحد** و**إدارة الصفقات والـ CRM** لمشاهدة السجل الموحد.
4. **التعليقات والتحويل للخاص (`Auto-DM`) والريلز:**
   - من **التعليقات والتحويل للخاص** اضغط **جرّب تعليق** وأرسل: `كم سعر النظام لعيادة أسنان في عمّان وكيف نقدر نجربه؟`
   - من **الريلز والكلمات المفتاحية** اختبر كلمة `Atlead`، أو افتح نموذج الاستشارة العام مباشرة على `http://localhost:3000/consult`.

### ب) تجربة متعددة الجولات عبر API (`POST /api/simulator/chat`)

**على Windows PowerShell (UTF-8):**
```powershell
function Send-Sim($msg, $cid = $null) {
  $payload = if ($cid) { @{ conversation_id = $cid; message = $msg } } else { @{ message = $msg } }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress))
  return Invoke-RestMethod -Uri "http://localhost:3000/api/simulator/chat" -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes
}

# 1. استفسار مبدئي
$r1 = Send-Sim "مرحبا، شو بتعملوا بالزبط؟"
$cid = $r1.conversation.id
Write-Host "`n[1]: $($r1.reply)`n"

# 2. ذكر النشاط والمشكلة (تُحفظ في الذاكرة)
$r2 = Send-Sim "نحن تجارة أقمشة بالجملة وبيوصلنا حوالي 150 استفسار بالشهر، وبنعاني من بطء الرد بعد الدوام" $cid
Write-Host "`n[2]: $($r2.reply)`n"

# 3. سؤال السعر (بدون تكرار سؤال نوع النشاط)
$r3 = Send-Sim "كم السعر عندكم؟" $cid
Write-Host "`n[3]: $($r3.reply)`n"

# 4. طلب موعد مع المهندس (يمر بمكالمة التأهيل عند توفر مفتاح AI)
$r4 = Send-Sim "تمام، بدي أحجز موعد مع المهندس بكرا" $cid
Write-Host "`n[4]: $($r4.reply)`n"
```

**على macOS / Linux (`curl`):**
```bash
# الجولة 1
curl -s -X POST http://localhost:3000/api/simulator/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"مرحبا، شو بتعملوا بالزبط؟"}'

# ضع قيمة conversation.id الناتجة مكان <ID>:
curl -s -X POST http://localhost:3000/api/simulator/chat \
  -H "Content-Type: application/json" \
  -d '{"conversation_id":"<ID>","message":"نحن تجارة أقمشة بالجملة وبيوصلنا حوالي 150 استفسار بالشهر، وبنعاني من بطء الرد بعد الدوام"}'

curl -s -X POST http://localhost:3000/api/simulator/chat \
  -H "Content-Type: application/json" \
  -d '{"conversation_id":"<ID>","message":"كم السعر عندكم؟"}'

curl -s -X POST http://localhost:3000/api/simulator/chat \
  -H "Content-Type: application/json" \
  -d '{"conversation_id":"<ID>","message":"تمام، بدي أحجز موعد مع المهندس بكرا"}'
```

**جمل إضافية لاختبار الحالات الخاصة:**
- اختبار التأجيل: `"خليني أفكر بالموضوع وبنتواصل الأسبوع الجاي"`
- اختبار سؤال خارج المعرفة: `"هل بتدعموا ربط نظام Sap المحاسبي وكم مدة التوريد؟"`
- اختبار اللغة الإنجليزية: `"Hi, we run a dental clinic with 300 monthly leads on Instagram. How can atlead help us?"`
- اختبار بوابة الموافقة البشرية: `"بدي احكي مع موظف مبيعات حقيقي"`

**بروفات الاختبار المعزولة (`Rehearsals` — عند توفر مفتاح AI):**
- `POST /api/calls/rehearse` مع `{"persona":"buyer"}` أو `"not_buyer"` أو `"en_buyer"`
- `POST /api/bookings/rehearse` مع `{"scenario":"book"}` أو `"busy_time"` أو `"outside_hours"`

---

## المزايا الرئيسية في النظام

- **صندوق محادثات موحد:** دعم واتساب (عبر QR / Baileys أو Cloud API الرسمية)، إنستغرام، فيسبوك ماسنجر، تعليقات المنشورات (`Auto-DM`)، وقواعد الكلمات المفتاحية للريلز.
- **ذاكرة العميل (`customerMemoryService`):** حفظ تفاصيل النشاط والمشكلة، ربط الإجابات القصيرة بالسؤال السابق، ومنع تكرار الأسئلة المجاب عنها.
- **مكالمة التأهيل الصوتية (`/call/:token`):** مقابلة صوتية عبر OpenAI Realtime أو المتصفح للتحقق من جدية العميل وصلاحيته قبل عرض أو حجز مواعيد Google Calendar.
- **حوكمة الردود (`knowledgeService` & `ungroundedNumbers`):** قراءة المعلومات من الملفات المعتمدة أو جدول `knowledge_docs` في Supabase، ومنع اختلاق الأسعار والأرقام.
- **CRM والمزامنة والتنبيهات:** مزامنة فورية مع Supabase وGoogle Sheets، تصدير Excel، إشعارات Gmail وTelegram، محرك متابعة، وأدوات التسويق الذكي والجدولة.

---

## هيكلية المشروع

```
attlead chat/
├── server.js                              # خادم Express وإعداد الجلسات والملفات الثابتة
├── package.json                           # التبعيات وأوامر التشغيل والاختبار (Node 22.x)
├── .env.example                           # مثال لمتغيرات البيئة
├── supabase_schema.sql                    # مخطط جداول Supabase
├── google_apps_script.js                  # سكربت اختياري للربط مع Google Sheets
├── DEPLOY_RAILWAY.md                      # ملاحظات النشر على Railway
├── TOOL_GUIDE.md                          # دليل شاشات لوحة التحكم
├── data/knowledge/                        # قاعدة المعرفة والأسئلة الشائعة المبدئية
├── public/                                # ملفات الواجهة (HTML / CSS / JS)
│   ├── index.html                         # لوحة التحكم الموحدة ونافذة اختبار البوت
│   ├── app.js                             # منطق الواجهة والتحديث والموافقة البشرية
│   ├── form-page.html & forms-*.js        # إدارة وعرض النماذج (/forms/:slug)
│   ├── marketing.js & reels.js            # التسويق الذكي وقواعد الريلز
│   └── i18n.js & style.css                # العربية/الإنجليزية والمظهر الفاتح والداكن
├── src/
│   ├── routes/
│   │   ├── apiRoutes.js                   # واجهات اللوحة، المحاكي، الموافقة، التصدير، والإعدادات
│   │   ├── webhookRoutes.js               # استقبال Meta وWhatsApp Cloud API والتحقق من التواقيع
│   │   ├── callRoutes.js                  # واجهات وصفحة المكالمة الصوتية (/call/:token)
│   │   ├── publicFormRoutes.js            # واجهات النماذج العامة (/api/public/forms)
│   │   └── marketingRoutes.js             # واجهات التسويق وبوت تيليغرام
│   ├── views/
│   │   ├── call.html                      # صفحة المكالمة الصوتية
│   │   └── consult.html                   # صفحة طلب الاستشارة (/consult)
│   └── services/
│       ├── aiService.js                   # محرك الـ AI، حلقة الأدوات، التبديل التلقائي، وفحص الأرقام
│       ├── customerMemoryService.js       # الذاكرة الموحدة للعميل ومنع تكرار الأسئلة
│       ├── callService.js & callRehearsal.js # إدارة المكالمات الصوتية وبروفاتها
│       ├── calendarService.js & bookingRehearsal.js # تقويم Google وبروفات الحجز
│       ├── knowledgeService.js            # تحميل قاعدة المعرفة وبناء System Prompt
│       ├── replyEngine.js & crmService.js # تجميع الرسائل، التحويل، وبوابة الموافقة البشرية
│       ├── formService.js & consultService.js # حفظ النماذج وتوحيدها مع الـ CRM
│       ├── whatsappService.js & waQrService.js # واتساب Cloud API وQR
│       ├── metaService.js & commentRules.js # رسائل وتعليقات وقواعد فيسبوك وإنستغرام
│       ├── supabaseService.js & supabaseSync.js # التخزين والمزامنة مع Supabase
│       ├── googleSheetsService.js & googleFormService.js # مزامنة Sheets وForms
│       ├── marketingService.js, marketResearch.js, imageService.js, socialPublisher.js # وحدة التسويق
│       ├── notificationService.js, telegramService.js, phoneService.js, exportService.js # التنبيهات والهاتف والتصدير
│       └── storageService.js, schedulerService.js, followUpService.js, reportService.js, backupService.js, healthService.js
└── test/                                  # 194 اختباراً عبر 32 ملف اختبار بدون اتصال خارجي
```

---

## إعداد التكاملات الإنتاجية (اختياري)

1. **تأمين لوحة التحكم:** أضف `ADMIN_USER` و`ADMIN_PASSWORD` في بيئة الإنتاج؛ بدون كلمة السر تُقفل مسارات الإدارة وتُرجع `503`.
2. **Meta (فيسبوك وإنستغرام):** فعّل تسجيل الدخول بفيسبوك من تبويب الإعدادات أو أدخل `Page Access Token` و`App Secret`، واضبط Callback URL على `https://<your-domain>/webhook/meta` مع Verify Token: `attlead_meta_verify_token_2026`.
3. **واتساب:** اختر وضع `QR Code` وامسح الرمز من الأجهزة المرتبطة، أو وضع `Cloud API` مع `Phone Number ID` و`Access Token` على `https://<your-domain>/webhook/whatsapp` مع Verify Token: `attlead_whatsapp_verify_token_2026`.
4. **Supabase:** نفّذ `supabase_schema.sql` في SQL Editor، ثم أدخل `Project URL` و`Service Role Key` واضغط فحص الاتصال.
5. **Google Sheets وCalendar وGmail:** أضف بيانات Service Account أو OAuth للتقويم والشيت، وفعّل App Password لبريد الإشعارات.
6. **الفحص:** استخدم زر **فحص كل شيء** في تبويب الإعدادات للتأكد من جاهزية كل تكامل.
