const mongoose = require('mongoose');
const Order = require('../models/Order');
const { verifyCallback, logPayment, toCents } = require('../services/payment.service');
const catchAsync = require('../utils/catchAsync');
const ApiError = require('../utils/apiError');
const { sendSuccess } = require('../utils/apiResponse');
const { getIO } = require('../utils/io');

const paymobCallback = catchAsync(async (req, res) => {
  const { type, obj: transaction } = req.body || {};

  // Paymob also sends card token callbacks to the same address
  if (type && type !== 'TRANSACTION') {
    return sendSuccess(res, null, 'Callback ignored');
  }

  if (!verifyCallback(transaction, req.query.hmac)) {
    throw new ApiError(401, 'Invalid callback signature');
  }

  // Match on Paymob's order id: it is signed, while merchant_order_id is not
  const order = await Order.findOne({ paymobOrderId: String(transaction.order.id) });
  if (!order || transaction.pending) {
    return sendSuccess(res, null, 'Nothing to update');
  }

  const succeeded = transaction.success === true;

  if (succeeded && transaction.amount_cents !== toCents(order.totalAmount)) {
    throw new ApiError(400, 'Paid amount does not match the order total');
  }

  // The filter makes repeated callbacks harmless, and a late failure cannot undo a payment
  const paymentStatus = succeeded ? 'paid' : 'failed';
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: { $nin: ['paid', paymentStatus] } },
    { paymentStatus },
    { returnDocument: 'after' }
  );
  if (!updated) {
    return sendSuccess(res, null, 'Already processed');
  }

  await logPayment({
    order: order._id,
    user: order.user,
    provider: 'paymob',
    transactionId: String(transaction.id),
    amount: order.totalAmount,
    status: paymentStatus,
    rawResponse: transaction,
  });

  const room = getIO()?.to(`user:${order.user}`);
  if (succeeded) {
    room?.emit('order_status_updated', { orderId: order._id, orderStatus: order.orderStatus, paymentStatus });
    room?.emit('payment_completed', { orderId: order._id });
  } else {
    room?.emit('payment_failed', { orderId: order._id });
  }

  sendSuccess(res, null, succeeded ? 'Payment processed' : 'Payment failed');
});

/**
 * Sends the customer back to the order page. It never changes the order:
 * only the signed callback decides whether the payment succeeded.
 */
const paymobRedirect = (req, res) => {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  const { orderId } = req.query;
  const page = mongoose.isValidObjectId(orderId) ? `account/orders/${orderId}/tracking` : 'account/orders';

  res.redirect(`${frontendUrl}/${page}`);
};

module.exports = { paymobCallback, paymobRedirect };
