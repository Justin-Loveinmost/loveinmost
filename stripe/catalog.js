// Fixed-price services that can be paid for online.
// Amounts are AUD cents, before GST (matching the fees shown on the website).
//
// Names appear on receipts, invoices and in the Stripe Dashboard, so keep them
// neutral: never describe a client's situation or reason for attending.
// Variable fees (group programmes, late cancellations) are billed by invoice.
const CATALOG = {
  individual_first: { name: 'Love Inmost - Individual session (first, 60 min)', amount: 10000 },
  individual_followup: { name: 'Love Inmost - Individual session (50 min)', amount: 8000 },
  couples_first: { name: 'Love Inmost - Couples session (first, 90 min)', amount: 15000 },
  couples_followup: { name: 'Love Inmost - Couples session (60 min)', amount: 12000 },
  prepare_enrich: { name: 'Love Inmost - PREPARE/ENRICH assessment and debrief', amount: 15000 },
};

const CURRENCY = 'aud';
const lookupKey = (service) => `loveinmost_${service}`;

module.exports = { CATALOG, CURRENCY, lookupKey };
