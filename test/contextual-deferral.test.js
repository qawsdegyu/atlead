require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../src/services/aiService');
const knowledge = require('../src/services/knowledgeService');

function conversation(overrides = {}) {
  return {
    id: 'deferral-conversation',
    channel: 'whatsapp',
    customer_name: 'ماجد',
    customer_phone: '+962700000000',
    lead_stage: 'qualified',
    classification: 'Warm',
    interest_score: 55,
    messages: [
      { sender: 'customer', content: 'طبيعة النشاط تجارة إلكترونية، وعندي 100 استفسار بالشهر.' },
      { sender: 'bot', content: 'فهمت عليك. شو أكتر جزء بيتعبك هسا: الرد على العملاء، المتابعة معهم، ولا تنظيم بياناتهم؟' },
      { sender: 'customer', content: 'المتابعة مع العملاء.' },
      { sender: 'bot', content: 'على أي قناة بيوصلكم أغلب العملاء؟' }
    ],
    ...overrides
  };
}

test('customer says they will contact atlead next week: acknowledge, do not push or ask for known details', async () => {
  const prior = conversation({
    messages: [
      ...conversation().messages,
      ...[
        'تمام، خليني أفهمك أكتر: شو نوع شغلك، وكم استفسار تقريباً بيوصلكم بالأسبوع؟',
        'فهمت عليك. شو أكتر جزء بيتعبك هسا: الرد على العملاء، المتابعة معهم، ولا تنظيم بياناتهم؟',
        'هاي المعلومة مش متوفرة عندي بدقة حالياً حتى أجاوبك بشكل كامل، بس بقدر أخلي فريق atlead يتواصل معك ويعطيك كل التفاصيل. حابب أرتبلك هالشي؟',
        'على أي قناة بيوصلكم أغلب العملاء: واتساب، إنستغرام، فيسبوك، ولا الموقع؟',
        'إذا حابب، بنقدر نرتبلك جلسة استشارة مجانية 30 دقيقة أونلاين مع الفريق نفهم فيها احتياجك ونعطيك خطة وتكلفة دقيقة. شو رأيك؟'
      ].map(content => ({ sender: 'bot', content }))
    ]
  });
  const result = await ai.generateReply(
    prior,
    'اهلاً وسهلا الأسبوع القادم نتواصل معك بإذن الله'
  );

  assert.equal(result.source, 'contextual_deferral');
  assert.equal(result.handoff_triggered, false);
  assert.equal(result.scheduling, false);
  assert.equal(result.requested_time, null);
  assert.match(result.reply_text, /خذوا راحتكم|موجودين/);
  assert.doesNotMatch(result.reply_text, /رقم|وقت التواصل|موعد|استشارة|ديمو|فريق|تحويل/);
});

test('explicit request for atlead to call is not mistaken for customer-led deferral', async () => {
  const result = await ai.generateReply(
    conversation(),
    'اتصلوا فيي الأسبوع القادم من فضلكم'
  );

  assert.notEqual(result.source, 'contextual_deferral');
  assert.equal(result.handoff_triggered, true);
  assert.equal(result.requested_time, undefined);
  assert.equal(result.consultation_requested, undefined);
  assert.match(result.customer_requests, /طلب تواصل بشري/);
});

test('system prompt permits a natural close and prohibits mandatory sales follow-up after postponement', () => {
  const prompt = knowledge.getSystemPrompt();

  assert.match(prompt, /إذا قال العميل إنه هو سيتواصل لاحقاً/);
  assert.match(prompt, /من الطبيعي أن تنتهي المحادثة برد مهذب بلا سؤال/);
  assert.doesNotMatch(prompt, /اختم دائماً بسؤال ذكي/);
  assert.doesNotMatch(prompt, /بس عشان ما يضل الموضوع معلق/);
});
