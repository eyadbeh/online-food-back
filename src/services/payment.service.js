const crypto = require('crypto');
const Payment = require('../models/Payment');
const ApiError = require('../utils/apiError');

const INTENTION_API = 'https://accept.paymob.com/v1/intention/';
const PAYMOB_BASE = 'https://accept.paymob.com';

// Fields covered by Paymob's signature, in the order they are concatenated.
// "error_occured" is Paymob's spelling.
const SIGNED_FIELDS = [
  'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction',
  'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
  'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending',
  'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
];

const toCents = (amount) => Math.round(amount * 100);

async function createIntention(order, billingData) {
  const backendUrl = process.env.BACKEND_URL || 'http://localhost:5000';
  const amount = toCents(order.totalAmount);

  const res = await fetch(INTENTION_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + process.env.PAYMOB_SECRET_KEY,
    },
    body: JSON.stringify({
      amount,
      currency: 'EGP',
      payment_methods: [parseInt(process.env.PAYMOB_INTEGRATION_ID, 10)],
      special_reference: order._id.toString(),
      billing_data: {
        first_name: billingData.firstName || billingData.first_name || 'Customer',
        last_name: billingData.lastName || billingData.last_name || 'Name',
        email: billingData.email || 'customer@example.com',
        phone_number: billingData.phone || billingData.phone_number || '0000000000',
        street: billingData.street || 'N/A',
        building: billingData.building || 'N/A',
        apartment: billingData.apartment || 'N/A',
        floor: billingData.floor || 'N/A',
        city: billingData.city || 'Cairo',
        country: billingData.country || 'EG',
      },
      // Paymob requires the items to add up to the amount, which a coupon would break
      items: [{ name: `Order ${order._id}`, amount, quantity: 1 }],
      notification_url: `${backendUrl}/api/payments/paymob/callback`,
      redirection_url: `${backendUrl}/api/payments/paymob/redirect?orderId=${order._id}`,
    }),
  });

  const data = await res.json();
  if (!data.client_secret) throw new ApiError(500, `Paymob Intention API failed: ${JSON.stringify(data)}`);

  const clientSecret = data.client_secret;

  return {
    clientSecret,
    paymentKey: data.payment_keys?.[0]?.key || clientSecret,
    checkoutUrl: `${PAYMOB_BASE}/unifiedcheckout/?publicKey=${process.env.PAYMOB_PUBLIC_KEY}&clientSecret=${clientSecret}`,
    intentionId: data.id,
    intentionOrderId: data.intention_order_id,
  };
}

/**
 * Checks the HMAC-SHA512 signature of a "transaction processed" callback.
 * The key is the HMAC secret from the Paymob dashboard, not the API secret key.
 */
function verifyCallback(transaction, receivedHmac) {
  const secret = process.env.PAYMOB_HMAC_SECRET;
  if (!secret || !transaction || typeof receivedHmac !== 'string') return false;

  const signedText = SIGNED_FIELDS
    .map((field) => field.split('.').reduce((value, key) => value?.[key], transaction))
    .map((value) => (value === undefined || value === null ? '' : String(value)))
    .join('');

  const expected = crypto.createHmac('sha512', secret).update(signedText).digest();
  const received = Buffer.from(receivedHmac, 'hex');

  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

async function logPayment({ order, user, provider, transactionId, amount, currency = 'EGP', status, rawResponse }) {
  return Payment.create({ order, user, provider, transactionId, amount, currency, status, rawResponse });
}

module.exports = { createIntention, verifyCallback, logPayment, toCents };
