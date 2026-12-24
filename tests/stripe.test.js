const test = require('node:test');
const assert = require('node:assert');
const Stripe = require('stripe');
const client = require('../stripe/client');
const checkout = require('../netlify/functions/create-checkout-session');
const webhook = require('../netlify/functions/stripe-webhook');

const SECRET = 'whsec_unit';
let created, emails, emailStatus, prices;
const realGetStripe = client.getStripe;
const realFetch = global.fetch;

test.beforeEach(() => {
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'unit', STRIPE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: 'unit', URL: 'https://site.example' });
  created = []; emails = []; emailStatus = 200; prices = [{ id: 'price_1' }];
  client.getStripe = () => ({
    prices: { list: async () => ({ data: prices }) },
    checkout: { sessions: { create: async (p) => { created.push(p); return { url: 'https://checkout.example/x' }; } } },
    webhooks: new Stripe('unit').webhooks,
  });
  global.fetch = async (url, opts) => { emails.push({ ...opts.headers, ...JSON.parse(opts.body) }); return { ok: emailStatus === 200, status: emailStatus }; };
});
test.after(() => { client.getStripe = realGetStripe; global.fetch = realFetch; });

const post = (body) => checkout.handler({ httpMethod: 'POST', body: JSON.stringify(body) });
const deliver = (type, object, { secret = SECRET, base64 = false } = {}) => {
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type, livemode: false, data: { object } });
  const signature = new Stripe('unit').webhooks.generateTestHeaderString({ payload, secret });
  return webhook.handler({
    httpMethod: 'POST', headers: { 'stripe-signature': signature }, isBase64Encoded: base64,
    body: base64 ? Buffer.from(payload).toString('base64') : payload,
  });
};
const session = (extra) => ({
  id: 'cs_1', amount_total: 11000, currency: 'aud', payment_status: 'paid', total_details: { amount_tax: 1000 },
  metadata: { service: 'individual_first' }, customer_details: { name: 'A <b>', email: 'a@example.com' }, ...extra,
});

test('reports disabled, and refuses payment, unless both secrets are set', async () => {
  delete process.env.STRIPE_WEBHOOK_SECRET;
  assert.deepEqual(JSON.parse((await checkout.handler({ httpMethod: 'GET' })).body), { enabled: false });
  assert.equal((await post({ service: 'individual_first' })).statusCode, 503);
});

test('creates a taxed session and ignores any amount from the browser', async () => {
  const res = await post({ service: 'individual_first', lang: 'en', amount: 1, reason: 'private' });
  assert.equal(JSON.parse(res.body).url, 'https://checkout.example/x');
  assert.deepEqual(created[0].line_items, [{ price: 'price_1', quantity: 1 }]);
  assert.equal(created[0].automatic_tax.enabled, true);
  assert.equal(created[0].locale, 'en');
  assert.ok(!JSON.stringify(created[0]).includes('private'));
});

test('rejects unknown services, bad JSON and missing prices', async () => {
  for (const service of ['nope', '__proto__', 'constructor', undefined, ['individual_first']]) assert.equal((await post({ service })).statusCode, 400);
  assert.equal((await checkout.handler({ httpMethod: 'POST', body: '{' })).statusCode, 400);
  assert.equal((await post(null)).statusCode, 400);
  prices = [];
  assert.equal((await post({ service: 'individual_first' })).statusCode, 502);
  assert.equal(created.length, 0);
});

test('webhook rejects a forged signature', async () => {
  assert.equal((await deliver('checkout.session.completed', session(), { secret: 'whsec_wrong' })).statusCode, 400);
  assert.equal(emails.length, 0);
});

test('notifies once per payment, escaped, with a stable idempotency key', async () => {
  await deliver('checkout.session.completed', session());
  await deliver('checkout.session.completed', session(), { base64: true });
  assert.equal(emails[0]['Idempotency-Key'], emails[1]['Idempotency-Key']);
  assert.match(emails[0].html, /110\.00 AUD/);
  assert.ok(!emails[0].html.includes('A <b>'));
  assert.ok(!emails[0].html.includes('No GST'));
});

test('waits for delayed payments and warns when no GST was collected', async () => {
  await deliver('checkout.session.completed', session({ payment_status: 'unpaid' }));
  assert.equal(emails.length, 0);
  await deliver('checkout.session.async_payment_succeeded', session({ total_details: { amount_tax: 0 } }));
  assert.match(emails[0].html, /No GST was collected/);
});

test('notifies for sent invoices but not for checkout invoices', async () => {
  const invoice = { id: 'in_1', number: 'LI-1', total: 11000, currency: 'aud', total_taxes: [{ amount: 1000 }], metadata: {} };
  await deliver('invoice.paid', { ...invoice, metadata: { source: 'checkout' } });
  assert.equal(emails.length, 0);
  await deliver('invoice.paid', invoice);
  assert.match(emails[0].html, /10\.00 AUD/);
});

test('asks Stripe to retry when the email fails', async () => {
  emailStatus = 500;
  assert.equal((await deliver('checkout.session.completed', session())).statusCode, 500);
});
