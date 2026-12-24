const Stripe = require('stripe');

// Pinned so a Stripe account upgrade can't change behaviour underneath us.
const API_VERSION = '2026-12-16.endive';

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: API_VERSION });
}

module.exports = { getStripe };
