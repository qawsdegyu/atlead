const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const { startApp, http } = require('./helpers');
const storage = require('../src/services/storageService');
const ai = require('../src/services/aiService');

const fields = [
  { id:'name', key:'name', label:'الاسم', label_en:'Name', type:'text', required:true },
  { id:'phone', key:'phone', label:'واتساب', label_en:'WhatsApp', type:'tel', required:true },
  { id:'business_type', key:'business_type', label:'النشاط', label_en:'Business activity', type:'text', required:true },
  { id:'inquiries_monthly', key:'inquiries_monthly', label:'عدد الاستفسارات بالشهر', label_en:'Monthly inquiries', type:'number', required:false }
];

test('forms can be created from dashboard and shared submission is saved with a private AI session', async t => {
  const app = await startApp(); t.after(app.close);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{ title:'نموذج تجربة', description:'اختبار', fields } });
  assert.equal(create.status, 200);
  assert.equal(create.body.success, true);
  const slug = create.body.form.slug;
  const page = await http(app.base, `/forms/${slug}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /forms-public.js/);

  const schema = await http(app.base, `/api/public/forms/${slug}`);
  assert.equal(schema.status, 200);
  assert.equal(schema.body.form.fields.length, 4);
  const submitted = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{ answers:{ name:'ليلى', phone:'+962791112233', business_type:'متجر عطور', inquiries_monthly:'80' } } });
  assert.equal(submitted.status, 200);
  assert.ok(submitted.body.token);
  const conv = storage.getConversationByChannelUser('website','form_962791112233');
  assert.equal(conv.form_answers.business_type, 'متجر عطور');
  assert.equal(conv.form_answers.inquiries_monthly, '80');
  assert.ok(conv.messages.some(m => m.sender === 'customer' && m.content.includes('80')));
  assert.ok(conv.messages.some(m => m.sender === 'bot'));

  const unauthorized = await http(app.base, `/api/public/forms/${slug}/session`);
  assert.equal(unauthorized.status, 401);
  const session = await http(app.base, `/api/public/forms/${slug}/session`, { headers:{'X-Form-Session':submitted.body.token} });
  assert.equal(session.status, 200);
  assert.ok(session.body.messages.some(m => m.content.includes('متجر عطور')));

  const chat = await http(app.base, `/api/public/forms/${slug}/chat`, { method:'POST', headers:{'X-Form-Session':submitted.body.token}, json:{text:'مرحبا'} });
  assert.equal(chat.status, 200);
  assert.ok(storage.getConversationById(conv.id).messages.some(m => m.sender === 'customer' && m.content === 'مرحبا'));
});

test('form validation requires name and phone and rejects answers that fail field validation', async t => {
  const app = await startApp(); t.after(app.close);
  const invalid = await http(app.base, '/api/forms', { method:'POST', json:{title:'Bad', fields:[{id:'q',key:'q',label:'Q',type:'text'}]} });
  assert.equal(invalid.status, 400);
  const create = await http(app.base, '/api/forms', { method:'POST', json:{title:'Good', fields} });
  const slug = create.body.form.slug;
  const submit = await http(app.base, `/api/public/forms/${slug}/submit`, { method:'POST', json:{answers:{name:'A',phone:'123',business_type:'Shop'}} });
  assert.equal(submit.status, 400);
  assert.equal(submit.body.errors.phone, true);
});


test('AI remembers known form answers and does not ask for business activity or monthly inquiry count again', () => {
  const conversation = { form_answers:{business_type:'متجر عطور',inquiries_monthly:'80'}, form_answer_labels:{business_type:'طبيعة النشاط',inquiries_monthly:'عدد الاستفسارات بالشهر'} };
  const reply = ai.avoidAnsweredFormQuestion('عرفت إن عندك متجر عطور، كم استفسار بيوصلك بالشهر؟', conversation);
  assert.doesNotMatch(reply, /كم استفسار|قديش استفسار|how many inquiries/i);
  assert.match(reply, /متجر عطور/);
  const activity = ai.avoidAnsweredFormQuestion('شو طبيعة شغلك؟', conversation);
  assert.doesNotMatch(activity, /طبيعة شغلك/);
});
