const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const { startApp, http, fake, calls } = require('./helpers');
const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');
const formService = require('../src/services/formService');
const whatsapp = require('../src/services/whatsappService');

function stubFormFollowup(t) {
  const previousGenerate = formService._generateReply;
  const previousSend = whatsapp.sendFormFollowup;
  const deliveries = [];
  formService._generateReply = async (conv) => ({
    reply_text: `أهلاً ${conv.customer_name}، اطلعت على إجابات النموذج وسأساعدك بناءً عليها.`,
    lead_stage:'new', classification:'Warm', buying_probability:35
  });
  whatsapp.sendFormFollowup = async (conv, text) => {
    deliveries.push({ conv, text });
    return { ok:true, external_message_id:'mock-wa-message-id' };
  };
  t.after(() => { formService._generateReply = previousGenerate; whatsapp.sendFormFollowup = previousSend; });
  return deliveries;
}

const fields = [
  { id:'name', key:'name', label:'الاسم', label_en:'Name', type:'text', required:true },
  { id:'phone', key:'phone', label:'واتساب', label_en:'WhatsApp', type:'tel', required:true },
  { id:'business_type', key:'business_type', label:'النشاط', label_en:'Business activity', type:'text', required:true },
  { id:'inquiries_monthly', key:'inquiries_monthly', label:'عدد الاستفسارات بالشهر', label_en:'Monthly inquiries', type:'number', required:false }
];

test('form submission saves answers, sends an AI reply only through mocked WhatsApp, and shows a completion-only page', async t => {
  const app = await startApp(); t.after(app.close);
  const deliveries = stubFormFollowup(t);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'نموذج تجربة', description:'اختبار', fields } });
  assert.equal(create.status, 200);
  assert.equal(create.body.success, true);
  const slug = create.body.form.slug;
  const page = await http(app.base, `/forms/${slug}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /forms-public.js/);
  assert.match(page.body, /whatsapp-opt-in/);
  assert.doesNotMatch(page.body, /chat-form/);

  const schema = await http(app.base, `/api/public/forms/${slug}`);
  assert.equal(schema.status, 200);
  assert.equal(schema.body.form.fields.length, 4);
  const submitted = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ whatsapp_opt_in:true, answers:{ name:'ليلى', phone:'+962791112233', business_type:'متجر عطور', inquiries_monthly:'80' } } });
  assert.equal(submitted.status, 200);
  assert.deepEqual(submitted.body, { ok:true });
  const conv = storage.getConversationByChannelUser('whatsapp','962791112233');
  assert.equal(conv.form_answers.business_type, 'متجر عطور');
  assert.equal(conv.form_answers.inquiries_monthly, '80');
  assert.equal(conv.whatsapp_opt_in, true);
  assert.ok(conv.whatsapp_opt_in_at);
  assert.ok(conv.messages.some(m => m.sender === 'customer' && m.content.includes('80')));
  assert.equal(conv.messages.filter(m => m.sender === 'bot').length, 1);
  assert.equal(conv.messages.find(m => m.sender === 'bot').delivery_status, 'sent');
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].conv.id, conv.id);
  assert.match(deliveries[0].text, /ليلى/);
  assert.match(conv.messages.find(m => m.sender === 'bot').content, /إجابات النموذج/);
});

test('form validation requires name and phone and rejects answers that fail field validation', async t => {
  const app = await startApp(); t.after(app.close);
  stubFormFollowup(t);
  const invalid = await http(app.base, '/api/forms', { method:'POST', json:{title:'Bad', fields:[{id:'q',key:'q',label:'Q',type:'text'}]} });
  assert.equal(invalid.status, 400);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{title:'Good', fields} });
  const slug = create.body.form.slug;
  const submit = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{whatsapp_opt_in:true,answers:{name:'A',phone:'123',business_type:'Shop'}} });
  assert.equal(submit.status, 400);
  assert.equal(submit.body.errors.phone, true);
});

test('a later WhatsApp message reuses the form customer record and its saved answers', async t => {
  const app = await startApp(); t.after(app.close);
  stubFormFollowup(t);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'نموذج ربط واتساب', fields } });
  const slug = create.body.form.slug;
  const submitted = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ whatsapp_opt_in:true, answers:{ name:'سمر', phone:'0791999888', business_type:'عيادة أسنان', inquiries_monthly:'24' } } });
  assert.equal(submitted.status, 200);
  const formConv = storage.getConversationByChannelUser('whatsapp', '962791999888');
  const engine = require('../src/services/replyEngine');
  const incoming = await engine.ingest({
    channel:'whatsapp', externalUserId:'962791999888', customerName:'سمر', customerPhone:'+962791999888',
    text:'هل أقدر أعرف كيف أبدأ؟', adapter:{ send:async () => ({ ok:true }) }
  });
  assert.equal(incoming.conversation_id, formConv.id);
  const unified = storage.getConversationById(formConv.id);
  assert.equal(unified.channel, 'whatsapp');
  assert.equal(unified.external_user_id, '962791999888');
  assert.equal(storage.getConversationByChannelUser('whatsapp', '962791999888').id, formConv.id);
  assert.equal(unified.form_answers.business_type, 'عيادة أسنان');
  assert.ok(unified.messages.some(m => m.sender === 'customer' && m.content === 'هل أقدر أعرف كيف أبدأ؟'));
  const pending = engine.pending.get(formConv.id);
  if (pending) { clearTimeout(pending.timer); clearTimeout(pending.typingTimer); engine.pending.delete(formConv.id); }
});

test('form submission attaches to an existing WhatsApp record instead of creating a duplicate', async t => {
  const app = await startApp(); t.after(app.close);
  stubFormFollowup(t);
  const contact = storage.saveConversation({ channel:'whatsapp', external_user_id:'962791888777', customer_name:'نور', customer_phone:'+962791888777', is_bot_active:true, messages:[] });
  storage.addMessage(contact.id, { sender:'customer', content:'عندي متجر أزياء' });
  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'نموذج عميل واتساب موجود', fields } });
  const slug = create.body.form.slug;
  const submitted = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ whatsapp_opt_in:true, answers:{ name:'نور', phone:'+962791888777', business_type:'متجر أزياء', inquiries_monthly:'12' } } });
  assert.equal(submitted.status, 200);
  assert.equal(storage.getConversationById(contact.id).form_answers.business_type, 'متجر أزياء');
  assert.equal(!!storage.getConversationByChannelUser('website', 'form_962791888777'), false);
  assert.equal(storage.getConversationByChannelUser('whatsapp', '962791888777').id, contact.id);
  assert.ok(storage.getConversationById(contact.id).messages.some(m => m.content.includes('متجر أزياء')));
});

test('service-team WhatsApp number is validated and receives form details through the configured adapter', async t => {
  const app = await startApp(); t.after(app.close);
  stubFormFollowup(t);
  const invalid = await http(app.base, '/api/settings', { method:'POST', json:{ notifications:{ whatsapp_number:'0791234567' } } });
  assert.equal(invalid.status, 400);
  const saved = await http(app.base, '/api/settings', { method:'POST', json:{ notifications:{ whatsapp_number:'+962 7 9000 0000' } } });
  assert.equal(saved.status, 200);
  assert.equal(storage.getSettings().notifications.whatsapp_number, '+962790000000');

  const previousAdapter = whatsapp.getAdapter;
  const deliveries = [];
  whatsapp.getAdapter = () => ({ isReady:() => true, send:async (target, text) => { deliveries.push({ target, text }); return { ok:true }; } });
  t.after(() => { whatsapp.getAdapter = previousAdapter; });

  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'نموذج تنبيه الفريق', fields } });
  const slug = create.body.form.slug;
  const submitted = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ whatsapp_opt_in:true, answers:{ name:'هبة', phone:'+962791234567', business_type:'مكتب محاماة', inquiries_monthly:'18' } } });
  assert.equal(submitted.status, 200);
  assert.deepEqual(submitted.body, { ok:true });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].target.customer_phone, '+962790000000');
  assert.match(deliveries[0].text, /هبة/);
  assert.match(deliveries[0].text, /مكتب محاماة/);
  assert.match(deliveries[0].text, /https:\/\/wa\.me\/962791234567/);
});

test('form submission requires explicit WhatsApp opt-in before saving any lead', async t => {
  const app = await startApp(); t.after(app.close);
  stubFormFollowup(t);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'موافقة WhatsApp', fields } });
  const slug = create.body.form.slug;
  const result = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ answers:{ name:'هند', phone:'+962791122334', business_type:'متجر' } } });
  assert.equal(result.status, 400);
  assert.equal(result.body.errors.whatsapp_opt_in, true);
  assert.equal(storage.getConversationByChannelUser('whatsapp','962791122334'), undefined);
});

test('Cloud API sends the AI follow-up through its configured approved two-variable template', async t => {
  const app = await startApp(); t.after(app.close);
  const incomplete = await http(app.base, '/api/settings', { method:'POST', json:{ whatsapp:{ form_followup_template_name:'atlead_form_followup' } } });
  assert.equal(incomplete.status, 400);
  storage.updateSettings({ whatsapp:{ mode:'cloud_api', phone_number_id:'123456', access_token:'TEST_TOKEN', form_followup_template_name:'atlead_form_followup', form_followup_template_language:'ar_EG' } });
  fake('POST', /graph\.facebook\.com\/v21\.0\/123456\/messages/, () => ({ messages:[{ id:'wamid.mock-template' }] }));
  const before = calls.length;
  const sent = await whatsapp.sendFormFollowup({ customer_phone:'+962791234567', customer_name:'ميس' }, 'رد مساعد atlead المخصص');
  assert.deepEqual(sent, { ok:true, external_message_id:'wamid.mock-template' });
  const request = calls.slice(before).find(call => call.url.includes('/123456/messages'));
  assert.equal(request.body.type, 'template');
  assert.equal(request.body.template.name, 'atlead_form_followup');
  assert.equal(request.body.template.language.code, 'ar_EG');
  assert.deepEqual(request.body.template.components[0].parameters.map(p => p.text), ['ميس','رد مساعد atlead المخصص']);
});

test('AI remembers known form answers and does not ask for business activity or monthly inquiry count again', () => {
  const conversation = { form_answers:{business_type:'متجر عطور',inquiries_monthly:'80'}, form_answer_labels:{business_type:'طبيعة النشاط',inquiries_monthly:'عدد الاستفسارات بالشهر'} };
  const reply = ai.avoidAnsweredFormQuestion('عرفت إن عندك متجر عطور، كم استفسار بيوصلك بالشهر؟', conversation);
  assert.doesNotMatch(reply, /كم استفسار|قديش استفسار|how many inquiries/i);
  assert.match(reply, /متجر عطور/);
  const activity = ai.avoidAnsweredFormQuestion('شو طبيعة شغلك؟', conversation);
  assert.doesNotMatch(activity, /طبيعة شغلك/);
  const custom = ai.avoidAnsweredFormQuestion('حلو، بأي مدينة تعمل؟', {
    form_answers:{work_city:'عمّان'}, form_answer_labels:{work_city:'المدينة'}, form_answer_labels_en:{work_city:'City'}
  });
  assert.doesNotMatch(custom, /بأي مدينة تعمل/);
});
