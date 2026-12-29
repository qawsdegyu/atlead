// Payments: recorded per customer, added up on the dashboard, kept through Supabase.
const { startApp, http } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

const storage = require('../src/services/storageService');
const supabase = require('../src/services/supabaseService');
const crm = require('../src/services/crmService');

let app;
test.before(async () => { app = await startApp(); });
test.after(async () => { await app.close(); });

const customer = async (id) => {
  storage.saveConversation({ id, channel: 'whatsapp', external_user_id: id, customer_name: 'Pay Test' });
  return crm.upsertLead(id);
};
const pay = (id, json) => http(app.base, `/api/leads/${id}/payments`, { method: 'POST', json });

test('a payment marks the customer as bought and survives later updates', async () => {
  const lead = await customer('pay-1');
  const r = await pay(lead.id, { amount: '100.5', paid_at: '2026-01-31' });
  assert.equal(r.body.success, true);
  assert.equal(r.body.lead.purchase_status, 'won');
  await pay(lead.id, { amount: 50, paid_at: '2026-02-28' });
  await crm.upsertLead('pay-1');
  const saved = storage.getLeads().find(l => l.id === lead.id);
  assert.deepEqual(saved.payments.map(p => [p.amount, p.currency, p.paid_at]), [[100.5, 'JOD', '2026-01-31'], [50, 'JOD', '2026-02-28']]);
  assert.deepEqual(storage.getConversationById('pay-1').payments, saved.payments);

  const del = await http(app.base, `/api/leads/${lead.id}/payments/${saved.payments[0].id}`, { method: 'DELETE' });
  assert.equal(del.body.lead.payments.length, 1);
  assert.equal((await http(app.base, `/api/leads/${lead.id}/payments/nope`, { method: 'DELETE' })).status, 404);
});

test('wrong amounts and dates are refused', async () => {
  const lead = await customer('pay-2');
  for (const amount of [0, -5, 'abc', '', null, 1e9]) assert.equal((await pay(lead.id, { amount, paid_at: '2026-01-31' })).status, 400, String(amount));
  for (const paid_at of ['', '2026-02-31', '31/01/2026', '2999-01-01']) assert.equal((await pay(lead.id, { amount: 5, paid_at })).status, 400, paid_at);
  assert.equal((await pay('missing', { amount: 5, paid_at: '2026-01-31' })).status, 404);
  assert.equal(storage.getLeads().find(l => l.id === lead.id).payments, undefined);
});

test('payments are written to the conversation metadata in Supabase', async (t) => {
  let row;
  t.mock.method(supabase, 'getClient', () => ({}));
  t.mock.method(supabase, '_upsert', async (table, record) => { if (table === 'conversations') row = record; return { id: 'uuid' }; });
  const payments = [{ id: 'p', amount: 10, currency: 'JOD', paid_at: '2026-01-01' }];
  await supabase.saveConversation({ id: 'pay-3', channel: 'whatsapp', external_user_id: 'pay-3', payments, messages: [] });
  assert.deepEqual(row.metadata.payments, payments);
});
