const { CATALOG } = require('../../stripe/catalog');
const client = require('../../stripe/client');

const COUNSELOR_EMAIL = 'justin@loveinmost.org';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (cents, currency) => `${((cents || 0) / 100).toFixed(2)} ${String(currency).toUpperCase()}`;

// Turns a Stripe event into the notification to send, or null if none is needed.
function buildNotification(event) {
  const obj = event.data.object;

  if (event.type.startsWith('checkout.session.')) {
    // Sessions created elsewhere (e.g. Payment Links) have no service metadata.
    const service = CATALOG[obj.metadata?.service]?.name || 'Other Stripe checkout';
    const rows = {
      Service: service,
      Total: money(obj.amount_total, obj.currency),
      'GST included': money(obj.total_details?.amount_tax, obj.currency),
      Name: obj.customer_details?.name,
      Email: obj.customer_details?.email,
      Reference: obj.id,
    };
    if (event.type === 'checkout.session.async_payment_failed') {
      return { key: `failed/${obj.id}`, title: 'Payment failed', rows };
    }
    // Delayed payment methods complete checkout before the money arrives;
    // async_payment_succeeded follows once it does.
    if (obj.payment_status === 'unpaid') return null;
    return { key: `paid/${obj.id}`, title: 'Payment received', rows, noTax: !obj.total_details?.amount_tax };
  }

  // Checkout payments also produce an invoice; those are already notified above.
  if (obj.metadata?.source === 'checkout') return null;
  const tax = (obj.total_taxes || []).reduce((sum, t) => sum + t.amount, 0);
  const paid = event.type === 'invoice.paid';
  return {
    key: `${event.type}/${obj.id}/${paid ? '' : obj.attempt_count}`,
    title: paid ? 'Invoice paid' : 'Invoice payment failed',
    rows: {
      Invoice: obj.number,
      Total: money(obj.total, obj.currency),
      'GST included': money(tax, obj.currency),
      Name: obj.customer_name,
      Email: obj.customer_email,
    },
    noTax: paid && !tax,
  };
}

async function sendNotification({ key, title, rows, noTax = false }, livemode) {
  const prefix = livemode ? '' : '[TEST] ';
  const cell = 'padding:8px; border:1px solid #e2ddd8;';
  const html = `
    <div style="font-family:sans-serif; max-width:640px; margin:0 auto; padding:24px;">
      <h2 style="color:#2a4d68;">${prefix}${title}</h2>
      <table style="width:100%; border-collapse:collapse;">
        ${Object.entries(rows).map(([label, value]) => `<tr><td style="${cell} font-weight:600; width:140px;">${label}</td><td style="${cell}">${escapeHtml(value || '-')}</td></tr>`).join('')}
      </table>
      ${noTax ? '<p style="color:#b45309;"><strong>No GST was collected.</strong> Check Tax &gt; Locations in the Stripe Dashboard.</p>' : ''}
    </div>`;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      // Stripe can deliver an event more than once; this keeps it to one email.
      'Idempotency-Key': key,
    },
    body: JSON.stringify({
      from: 'Love Inmost Payments <noreply@loveinmost.org>',
      to: [COUNSELOR_EMAIL],
      subject: `${prefix}${title}`,
      html,
    }),
  });
  if (!res.ok) throw new Error(`Resend responded ${res.status}`);
}

const HANDLED = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'invoice.paid',
  'invoice.payment_failed',
]);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.error('Stripe secrets not set');
    return { statusCode: 500, body: 'Not configured' };
  }

  // The signature covers the exact bytes Stripe sent, so don't parse first.
  const payload = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  let stripeEvent;
  try {
    stripeEvent = client.getStripe().webhooks.constructEvent(
      payload,
      event.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    return { statusCode: 400, body: 'Invalid signature' };
  }

  if (!HANDLED.has(stripeEvent.type)) return { statusCode: 200, body: 'Ignored' };

  try {
    const notification = buildNotification(stripeEvent);
    if (notification) await sendNotification(notification, stripeEvent.livemode);
    return { statusCode: 200, body: 'OK' };
  } catch (err) {
    // A non-2xx response makes Stripe retry, so the notification isn't lost.
    console.error('Webhook error:', stripeEvent.id, err.message);
    return { statusCode: 500, body: 'Notification failed' };
  }
};
