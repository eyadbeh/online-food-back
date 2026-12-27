const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const Order = require('../src/models/Order');
const { getOrder } = require('../src/services/order.service');

beforeEach(() => mock.restoreAll());

/** Stands in for Order.findOne(...).populate(...).populate(...) */
function stubFindOne(orders) {
  mock.method(Order, 'findOne', (filter) => {
    const found = orders.find((o) => Object.entries(filter).every(([key, value]) => o[key] === value)) || null;
    const query = { populate: () => query, then: (resolve) => resolve(found) };
    return query;
  });
}

test('customers can open only their own orders, admins can open any', async () => {
  const order = { _id: 'order-1', user: 'salma' };
  stubFindOne([order]);

  assert.equal(await getOrder('order-1', { _id: 'salma', role: 'customer' }), order);
  assert.equal(await getOrder('order-1', { _id: 'staff', role: 'admin' }), order);
  await assert.rejects(getOrder('order-1', { _id: 'karim', role: 'customer' }), { statusCode: 404 });
});
