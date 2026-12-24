const { CATALOG, lookupKey } = require('../../stripe/catalog');
const client = require('../../stripe/client');

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

const CANCELLATION_NOTICE = {
  ko: '예약 시간 24시간 이내 취소 또는 불참 시 수수료가 발생할 수 있습니다.',
  en: 'Cancellations within 24 hours of the session, or failure to attend, may incur a fee.',
};

exports.handler = async (event) => {
  // Payments need both secrets: without the webhook, a payment would go unnoticed.
  const enabled = Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);

  // The website calls this to decide whether to show the payment section.
  if (event.httpMethod === 'GET') return json(200, { enabled });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!enabled) return json(503, { error: 'Online payment is not available' });

  let data;
  try {
    data = JSON.parse(event.body) || {};
  } catch {
    return json(400, { error: 'Invalid JSON' });
  }

  // Only a service id is accepted; the price always comes from Stripe.
  const { service } = data;
  if (typeof service !== 'string' || !Object.hasOwn(CATALOG, service)) {
    return json(400, { error: 'Unknown service' });
  }
  const lang = data.lang === 'en' ? 'en' : 'ko';
  const siteUrl = process.env.SITE_URL || process.env.URL || 'https://loveinmost.org';

  try {
    const stripe = client.getStripe();
    const prices = await stripe.prices.list({ lookup_keys: [lookupKey(service)], active: true, limit: 1 });
    if (!prices.data.length) throw new Error(`No active price for ${lookupKey(service)}; run scripts/stripe-setup.js`);

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: prices.data[0].id, quantity: 1 }],
      automatic_tax: { enabled: true },
      // Gives the client a GST invoice for the payment.
      invoice_creation: { enabled: true, invoice_data: { metadata: { source: 'checkout' } } },
      locale: lang,
      custom_text: { submit: { message: CANCELLATION_NOTICE[lang] } },
      metadata: { service },
      integration_identifier: 'loveinmost_web_qkzvtrmb',
      success_url: `${siteUrl}/payment-success/`,
      cancel_url: `${siteUrl}/#fees`,
    });
    return json(200, { url: session.url });
  } catch (err) {
    console.error('Checkout session error:', err.type || 'Error', err.message);
    return json(502, { error: 'Could not start payment' });
  }
};
