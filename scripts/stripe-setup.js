#!/usr/bin/env node
// Creates the Love Inmost products and prices in Stripe, limits payment methods
// to cards, then checks GST setup.
// Safe to run again: existing prices are kept, changed amounts are replaced.
//
//   STRIPE_SECRET_KEY=... node scripts/stripe-setup.js --tax-code txcd_XXXXXXXX
//
// Add --live to run against a live key. Tax registrations are only reported,
// never created: add one only if you are registered for GST with the ATO.
const { CATALOG, CURRENCY, lookupKey } = require('../stripe/catalog');
const { getStripe } = require('../stripe/client');

const TEST_ADDRESS = { line1: '1 St Georges Terrace', city: 'Perth', state: 'WA', postal_code: '6000', country: 'AU' };

async function ensurePrice(stripe, service, taxCode) {
  const { name, amount } = CATALOG[service];
  const lookup = lookupKey(service);
  const existing = (await stripe.prices.list({ lookup_keys: [lookup], active: true, limit: 1 })).data[0];

  if (existing) {
    const product = await stripe.products.update(String(existing.product), { name, tax_code: taxCode });
    if (existing.unit_amount === amount && existing.currency === CURRENCY && existing.tax_behavior === 'exclusive') {
      console.log(`  kept     ${lookup}`);
      return;
    }
    await createPrice(stripe, product.id, lookup, amount);
    console.log(`  replaced ${lookup}`);
    return;
  }
  const product = await stripe.products.create({ name, tax_code: taxCode });
  await createPrice(stripe, product.id, lookup, amount);
  console.log(`  created  ${lookup}`);
}

function createPrice(stripe, product, lookup_key, unit_amount) {
  return stripe.prices.create({
    product, lookup_key, unit_amount, currency: CURRENCY, tax_behavior: 'exclusive', transfer_lookup_key: true,
  });
}

// Apple Pay and Google Pay are cards in a phone wallet, so their settings are left alone.
const CARD_METHODS = new Set(['card', 'apple_pay', 'google_pay']);

// Changes the account's default settings, which cover both Checkout and invoices.
async function ensureCardOnly(stripe) {
  const configs = await stripe.paymentMethodConfigurations.list({ limit: 100 });
  const config = configs.data.find((c) => c.is_default && !c.application);
  if (!config) throw new Error('No default payment method settings found.');

  const turnOff = Object.keys(config).filter(
    (method) => config[method]?.display_preference?.value === 'on' && !CARD_METHODS.has(method),
  );
  const changes = Object.fromEntries(turnOff.map((method) => [method, { display_preference: { preference: 'off' } }]));
  if (config.card?.display_preference?.value !== 'on') changes.card = { display_preference: { preference: 'on' } };
  if (Object.keys(changes).length) await stripe.paymentMethodConfigurations.update(config.id, changes);
  console.log(turnOff.length ? `  turned off: ${turnOff.join(', ')}` : '  already cards only');
}

async function checkGst(stripe, taxCode, live) {
  const settings = await stripe.tax.settings.retrieve();
  if (settings.status !== 'active') {
    console.log('  PROBLEM: Stripe Tax is not active. Set your business address in Dashboard > Tax > Settings.');
    return false;
  }
  const registrations = await stripe.tax.registrations.list({ status: 'active', limit: 100 });
  if (!registrations.data.some((r) => r.country === 'AU')) {
    console.log('  PROBLEM: no Australian registration, so Stripe will collect NO GST and show no error.');
    console.log('  If you are registered for GST, add Australia in Dashboard > Tax > Locations.');
    return false;
  }
  if (live) {
    console.log('  Australian registration found. (Stripe charges for live calculations, so none was run.)');
    return true;
  }
  const calc = await stripe.tax.calculations.create({
    currency: CURRENCY,
    line_items: [{ amount: 10000, reference: 'gst-check', tax_behavior: 'exclusive', tax_code: taxCode }],
    customer_details: { address: TEST_ADDRESS, address_source: 'billing' },
  });
  console.log(`  $100.00 session: GST $${(calc.tax_amount_exclusive / 100).toFixed(2)} (${calc.tax_breakdown[0]?.taxability_reason})`);
  return calc.tax_amount_exclusive === 1000;
}

async function main() {
  const args = process.argv.slice(2);
  const taxCode = args[args.indexOf('--tax-code') + 1];
  const key = process.env.STRIPE_SECRET_KEY || '';
  const live = key.includes('_live_');

  if (!key) throw new Error('Set STRIPE_SECRET_KEY first.');
  if (!args.includes('--tax-code') || !/^txcd_\d{8}$/.test(taxCode || '')) {
    throw new Error('Pass --tax-code. See https://docs.stripe.com/tax/tax-codes for the list.');
  }
  if (live && !args.includes('--live')) throw new Error('This is a live key. Add --live if you mean it.');

  const stripe = getStripe();
  console.log(`Products and prices (${live ? 'LIVE' : 'test'}):`);
  for (const service of Object.keys(CATALOG)) await ensurePrice(stripe, service, taxCode);
  console.log('Payment methods:');
  await ensureCardOnly(stripe);
  console.log('GST check:');
  if (!(await checkGst(stripe, taxCode, live))) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
