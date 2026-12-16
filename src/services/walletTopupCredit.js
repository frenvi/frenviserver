const User = require('../models/User');
const { getOrder } = require('./cashfreePg');
const { autoSettleOutstanding } = require('./outstandingSettle');

const PAID = new Set(['PAID', 'SUCCESS']);
const TERMINAL_UNPAID = new Set([
  'EXPIRED',
  'CANCELLED',
  'CANCELED',
  'FAILED',
  'TERMINATED',
  'NOT_ATTEMPTED'
]);
/** Abandoned Cashfree ACTIVE checkouts older than this are treated as cancelled */
const ACTIVE_STALE_MS = 5 * 60 * 1000;

function phoneFromOrderId(orderId) {
  const m = String(orderId || '').match(/^frenvi_(\d{10})_/);
  return m ? m[1] : '';
}

function pendingCreatedAtMs(pending) {
  if (!pending || !pending.createdAt) return 0;
  const t = new Date(pending.createdAt).getTime();
  return Number.isFinite(t) ? t : 0;
}

async function markPendingTerminal(user, orderId, status) {
  if (!user || !orderId) return;
  user.pendingTopups = user.pendingTopups || [];
  const row = user.pendingTopups.find((t) => t.orderId === orderId);
  if (!row || row.status === 'PAID') return;
  row.status = status === 'FAILED' ? 'FAILED' : 'EXPIRED';
  await user.save();
}

/**
 * Idempotently credit a user's wallet for a Cashfree-paid top-up order.
 */
async function creditPaidTopup({ user, orderId, amount }) {
  const id = String(orderId || '').trim();
  const amt = Math.round(Number(amount) || 0);
  if (!user || !id || !(amt > 0)) {
    return { credited: false, reason: 'invalid', walletBalance: Number(user && user.walletBalance) || 0 };
  }

  user.pendingTopups = user.pendingTopups || [];
  let pending = user.pendingTopups.find((t) => t.orderId === id);

  if (pending && pending.status === 'PAID') {
    return {
      credited: false,
      alreadyPaid: true,
      amount: pending.amount,
      walletBalance: Number(user.walletBalance) || 0,
      orderId: id
    };
  }

  // Extra safety: same order already in payouts (old and new note text)
  const note = `Frenvi wallet top-up · ${id}`;
  const legacyNote = `Cashfree · ${id}`;
  const alreadyInPayouts = (user.payouts || []).some((p) => {
    const n = String(p.note || '');
    return n === note || n === legacyNote || n.includes(id);
  });
  if (alreadyInPayouts) {
    if (pending) {
      pending.status = 'PAID';
      pending.paidAt = pending.paidAt || new Date();
      await user.save();
    }
    return {
      credited: false,
      alreadyPaid: true,
      amount: amt,
      walletBalance: Number(user.walletBalance) || 0,
      orderId: id
    };
  }

  user.walletBalance = (Number(user.walletBalance) || 0) + amt;
  user.payouts = user.payouts || [];
  user.payouts.unshift({
    shiftId: '',
    brand: 'Frenvi',
    role: 'Wallet top-up',
    amount: amt,
    hours: 0,
    paidAt: new Date(),
    note,
    side: 'wallet'
  });
  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: 'Payment successful',
    body: `₹${amt} added to your Frenvi wallet.`,
    type: 'pay',
    unread: true,
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);

  // Wallet now covers the outstanding (negative) balance -> clear it automatically
  const auto = autoSettleOutstanding(user, 'wallet top-up');

  if (pending) {
    pending.status = 'PAID';
    pending.paidAt = new Date();
    pending.amount = amt;
  } else {
    user.pendingTopups.unshift({
      orderId: id,
      amount: amt,
      status: 'PAID',
      createdAt: new Date(),
      paidAt: new Date()
    });
  }
  user.pendingTopups = user.pendingTopups.slice(0, 20);
  await user.save();

  console.log(`✅ [TOPUP] credited phone=${user.phone} order=${id} amount=₹${amt}`);
  return {
    credited: true,
    amount: amt,
    walletBalance: Number(user.walletBalance) || 0,
    orderId: id,
    autoSettled: auto.settled,
    taskFeePending: Number(user.taskFeePending) || 0,
    posterPenaltyPending: Number(user.posterPenaltyPending) || 0
  };
}

/**
 * Verify order with Cashfree and credit if PAID.
 * Finds user by phone arg, orderId phone segment, or pendingTopups lookup.
 */
async function verifyAndCreditTopup(orderId, phoneHint) {
  const id = String(orderId || '').trim();
  if (!id) return { success: false, message: 'orderId required' };

  const order = await getOrder(id);
  if (!order.success) {
    return { success: false, message: order.message || 'Could not verify payment', orderStatus: null };
  }

  const status = String(order.orderStatus || '').toUpperCase();
  if (!PAID.has(status)) {
    let phone = String(phoneHint || '').replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) phone = phoneFromOrderId(id);
    let user = phone.length === 10 ? await User.findOne({ phone }) : null;
    if (!user) user = await User.findOne({ 'pendingTopups.orderId': id });
    const pending = user && (user.pendingTopups || []).find((t) => t.orderId === id);
    const ageMs = Date.now() - pendingCreatedAtMs(pending);
    const staleActive = status === 'ACTIVE' && ageMs > ACTIVE_STALE_MS;
    const terminal = TERMINAL_UNPAID.has(status) || staleActive;

    if (terminal && user) {
      await markPendingTerminal(user, id, status === 'FAILED' ? 'FAILED' : 'EXPIRED');
      return {
        success: false,
        code: 'PAYMENT_CANCELLED',
        message: staleActive
          ? 'Payment was not completed — checkout expired'
          : `Payment ${String(order.orderStatus || 'cancelled').toLowerCase()}`,
        orderStatus: order.orderStatus || (staleActive ? 'EXPIRED' : status),
        orderId: id
      };
    }

    return {
      success: false,
      code: 'PAYMENT_PENDING',
      message: `Payment not completed yet (status: ${order.orderStatus || 'UNKNOWN'})`,
      orderStatus: order.orderStatus,
      orderId: id
    };
  }

  const amount = Math.round(Number(order.orderAmount) || 0);
  if (!(amount > 0)) {
    return { success: false, message: 'Invalid paid amount' };
  }

  let phone = String(phoneHint || '').replace(/\D/g, '').slice(-10);
  if (phone.length !== 10) phone = phoneFromOrderId(id);

  let user = phone.length === 10 ? await User.findOne({ phone }) : null;
  if (!user) {
    user = await User.findOne({ 'pendingTopups.orderId': id });
  }
  if (!user) {
    return { success: false, message: 'User not found for this order', orderId: id };
  }

  const result = await creditPaidTopup({ user, orderId: id, amount });
  return {
    success: true,
    message: result.credited
      ? `₹${result.amount} added to wallet`
      : 'Already credited',
    data: {
      walletBalance: result.walletBalance,
      amount: result.amount,
      orderId: id,
      credited: !!result.credited,
      alreadyPaid: !!result.alreadyPaid,
      autoSettled: Number(result.autoSettled) || 0,
      taskFeePending: Number(user.taskFeePending) || 0,
      posterPenaltyPending: Number(user.posterPenaltyPending) || 0
    }
  };
}

/**
 * Re-check all PENDING top-ups for a user (recovers payments that succeeded but never confirmed).
 */
async function syncPendingTopupsForUser(user) {
  if (!user) return { credited: [], cancelled: [], walletBalance: 0 };
  const pending = (user.pendingTopups || []).filter((t) => t.status === 'PENDING');
  const credited = [];
  const cancelled = [];
  for (const item of pending) {
    const out = await verifyAndCreditTopup(item.orderId, user.phone);
    if (out.success && out.data && (out.data.credited || out.data.alreadyPaid)) {
      credited.push(out.data);
    } else if (out && out.code === 'PAYMENT_CANCELLED') {
      cancelled.push({ orderId: item.orderId, orderStatus: out.orderStatus });
    }
  }
  const fresh = await User.findById(user._id).lean();
  return {
    credited,
    cancelled,
    walletBalance: Number((fresh && fresh.walletBalance) || user.walletBalance) || 0
  };
}

module.exports = {
  phoneFromOrderId,
  creditPaidTopup,
  verifyAndCreditTopup,
  syncPendingTopupsForUser
};
