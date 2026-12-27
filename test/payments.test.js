const { test, describe, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = 'test-jwt-secret';
process.env.PAYMOB_SECRET_KEY = 'api-key';
process.env.PAYMOB_HMAC_SECRET = 'hmac-secret';
process.env.PAYMOB_PUBLIC_KEY = 'public-key';
process.env.PAYMOB_INTEGRATION_ID = '123';
process.env.FRONTEND_URL = 'http://shop.test';

const app = require('../src/app');
const Order = require('../src/models/Order');
const Payment = require('../src/models/Payment');
const { createIntention } = require('../src/services/payment.service');

const ORDER_ID = '665f1f77bcf86cd799439011';

function transaction(overrides = {}) {
  return {
    amount_cents: 15050,
    created_at: '2026-06-24T10:00:00.000000',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 987654,
    integration_id: 123,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 555, merchant_order_id: ORDER_ID },
    owner: 4705,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
    ...overrides,
  };
}

// Written out by hand, so the test fails if the service changes the field order
function sign(t, secret = 'hmac-secret') {
  const text = [
    t.amount_cents, t.created_at, t.currency, t.error_occured, t.has_parent_transaction, t.id,
    t.integration_id, t.is_3d_secure, t.is_auth, t.is_capture, t.is_refunded, t.is_standalone_payment,
    t.is_voided, t.order.id, t.owner, t.pending, t.source_data.pan, t.source_data.sub_type,
    t.source_data.type, t.success,
  ].join('');
  return crypto.createHmac('sha512', secret).update(text).digest('hex');
}

describe('payments', () => {
  let server;
  let base;
  let order;

  before(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => server.close());

  beforeEach(() => {
    mock.restoreAll();
    order = { _id: ORDER_ID, user: 'user-1', totalAmount: 150.5, orderStatus: 'pending', paymentStatus: 'pending' };

    mock.method(Order, 'findOne', async (filter) => (filter.paymobOrderId === '555' ? order : null));
    mock.method(Order, 'findOneAndUpdate', async (filter, update) => {
      if (filter.paymentStatus.$nin.includes(order.paymentStatus)) return null;
      return Object.assign(order, update);
    });
    mock.method(Payment, 'create', async (data) => data);
  });

  const callback = (body, hmac) =>
    fetch(`${base}/api/payments/paymob/callback${hmac === undefined ? '' : `?hmac=${hmac}`}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('a signed successful callback marks the order as paid', async () => {
    const t = transaction();
    const res = await callback({ type: 'TRANSACTION', obj: t }, sign(t));

    assert.equal(res.status, 200);
    assert.equal(order.paymentStatus, 'paid');
    assert.equal(Payment.create.mock.callCount(), 1);
  });

  test('a repeated callback is processed once', async () => {
    const t = transaction();
    await callback({ type: 'TRANSACTION', obj: t }, sign(t));
    await callback({ type: 'TRANSACTION', obj: t }, sign(t));

    assert.equal(Payment.create.mock.callCount(), 1);
  });

  test('a late failure does not undo a payment', async () => {
    order.paymentStatus = 'paid';
    const t = transaction({ success: false });
    await callback({ type: 'TRANSACTION', obj: t }, sign(t));

    assert.equal(order.paymentStatus, 'paid');
  });

  test('untrusted callbacks are rejected', async () => {
    const declined = transaction({ success: false });
    const cases = {
      'no signature': [transaction(), undefined],
      'wrong secret': [transaction(), sign(transaction(), 'other')],
      'changed after signing': [transaction(), sign(declined)],
      'not hexadecimal': [transaction(), 'zz'],
    };

    for (const [name, [t, hmac]] of Object.entries(cases)) {
      const res = await callback({ type: 'TRANSACTION', obj: t }, hmac);
      assert.equal(res.status, 401, name);
      assert.equal(order.paymentStatus, 'pending', name);
    }

    assert.equal((await callback({}, 'aa')).status, 401);
  });

  test('a payment below the order total is not accepted', async () => {
    const t = transaction({ amount_cents: 100 });
    const res = await callback({ type: 'TRANSACTION', obj: t }, sign(t));

    assert.equal(res.status, 400);
    assert.equal(order.paymentStatus, 'pending');
  });

  test('the browser redirect returns to the shop and never changes the order', async () => {
    const res = await fetch(`${base}/api/payments/paymob/redirect?orderId=${ORDER_ID}`, { redirect: 'manual' });

    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `http://shop.test/account/orders/${ORDER_ID}/tracking`);
    assert.equal(Order.findOneAndUpdate.mock.callCount(), 0);

    const bad = await fetch(`${base}/api/payments/paymob/redirect?orderId=//evil.test`, { redirect: 'manual' });
    assert.equal(bad.headers.get('location'), 'http://shop.test/account/orders');
  });

  test('amounts are sent to Paymob in cents and match the items', async () => {
    const realFetch = global.fetch;
    let sent;
    global.fetch = async (url, options) => {
      sent = JSON.parse(options.body);
      return { json: async () => ({ client_secret: 'cs', id: 'pi', intention_order_id: 555 }) };
    };

    try {
      const intention = await createIntention({ _id: ORDER_ID, totalAmount: 19.99 }, {});
      assert.equal(sent.amount, 1999);
      assert.equal(sent.items.reduce((sum, item) => sum + item.amount * item.quantity, 0), sent.amount);
      assert.match(sent.notification_url, /\/api\/payments\/paymob\/callback$/);
      assert.equal(intention.intentionOrderId, 555);
    } finally {
      global.fetch = realFetch;
    }
  });

  test('the development routes are gone', async () => {
    assert.equal((await fetch(`${base}/api/dev/reset`, { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(`${base}/api/dev/seed`, { method: 'POST' })).status, 404);
  });
});
