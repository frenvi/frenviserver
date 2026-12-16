const User = require('../models/User');

/**
 * Apply a paid share-pay link against doer/poster outstanding (idempotent).
 * Overpay goes to wallet balance.
 */
async function applySharePaySettlement({ linkId, amountPaid, phoneHint, sideHint }) {
  const id = String(linkId || '').trim();
  const paid = Math.round(Number(amountPaid) || 0);
  if (!id || !(paid > 0)) {
    return { success: false, message: 'Invalid settlement' };
  }

  let user = await User.findOne({ 'pendingSharePays.linkId': id });
  if (!user && phoneHint) {
    const phone = String(phoneHint).replace(/\D/g, '').slice(-10);
    if (phone.length === 10) user = await User.findOne({ phone });
  }
  if (!user) {
    return { success: false, message: 'User not found for payment link' };
  }

  user.pendingSharePays = user.pendingSharePays || [];
  let row = user.pendingSharePays.find((r) => r.linkId === id);
  if (row && row.status === 'PAID') {
    return {
      success: true,
      alreadyPaid: true,
      phone: user.phone,
      walletBalance: Number(user.walletBalance) || 0,
      taskFeePending: Number(user.taskFeePending) || 0,
      posterPenaltyPending: Number(user.posterPenaltyPending) || 0
    };
  }

  const noteMarker = `Share pay · ${id}`;
  const alreadyNoted = (user.payouts || []).some((p) => String(p.note || '').includes(id));
  if (alreadyNoted) {
    if (row) {
      row.status = 'PAID';
      row.paidAt = row.paidAt || new Date();
      await user.save();
    }
    return {
      success: true,
      alreadyPaid: true,
      phone: user.phone,
      walletBalance: Number(user.walletBalance) || 0
    };
  }

  const side = String((row && row.side) || sideHint || 'doer').toLowerCase();
  let remaining = paid;
  let clearedTask = 0;
  let clearedPoster = 0;

  const taskDue = Number(user.taskFeePending) || 0;
  const posterDue = Number(user.posterPenaltyPending) || 0;

  if (side === 'poster') {
    clearedPoster = Math.min(posterDue, remaining);
    remaining -= clearedPoster;
    if (remaining > 0 && taskDue > 0) {
      clearedTask = Math.min(taskDue, remaining);
      remaining -= clearedTask;
    }
  } else {
    clearedTask = Math.min(taskDue, remaining);
    remaining -= clearedTask;
    if (remaining > 0 && posterDue > 0) {
      clearedPoster = Math.min(posterDue, remaining);
      remaining -= clearedPoster;
    }
  }

  user.taskFeePending = Math.max(0, taskDue - clearedTask);
  user.posterPenaltyPending = Math.max(0, posterDue - clearedPoster);
  if (remaining > 0) {
    user.walletBalance = (Number(user.walletBalance) || 0) + remaining;
  }

  user.payouts = user.payouts || [];
  if (clearedTask > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Task fee settlement',
      amount: -clearedTask,
      hours: 0,
      paidAt: new Date(),
      note: `${noteMarker} · friend cleared doer fees ₹${clearedTask}`,
      side: 'doer'
    });
  }
  if (clearedPoster > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Late cancellation paid',
      kind: 'late_cancel_paid',
      amount: -clearedPoster,
      hours: 0,
      paidAt: new Date(),
      note: `${noteMarker} · friend cleared poster outstanding ₹${clearedPoster}`,
      side: 'poster'
    });
  }
  if (remaining > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Wallet top-up',
      amount: remaining,
      hours: 0,
      paidAt: new Date(),
      note: `${noteMarker} · surplus to wallet ₹${remaining}`,
      side: 'wallet'
    });
  }

  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: `₹${paid} paid via share link`,
    body:
      clearedPoster > 0 || clearedTask > 0
        ? 'Outstanding cleared — you can post / accept again.'
        : `₹${remaining} added to your payment balance.`,
    type: 'pay',
    unread: true,
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);

  if (row) {
    row.status = 'PAID';
    row.paidAt = new Date();
    row.amountPaid = paid;
  } else {
    user.pendingSharePays.unshift({
      linkId: id,
      amount: paid,
      amountPaid: paid,
      status: 'PAID',
      side: side === 'poster' ? 'poster' : 'doer',
      createdAt: new Date(),
      paidAt: new Date()
    });
  }
  user.pendingSharePays = user.pendingSharePays.slice(0, 20);
  await user.save();

  console.log(
    `✅ [SHARE-PAY] phone=${user.phone} link=${id} paid=₹${paid} task=-₹${clearedTask} poster=-₹${clearedPoster} wallet=+₹${remaining}`
  );

  return {
    success: true,
    phone: user.phone,
    paid,
    clearedTask,
    clearedPoster,
    walletCredit: remaining,
    taskFeePending: Number(user.taskFeePending) || 0,
    posterPenaltyPending: Number(user.posterPenaltyPending) || 0,
    walletBalance: Number(user.walletBalance) || 0,
    postBlocked: (Number(user.posterPenaltyPending) || 0) > 0
  };
}

module.exports = { applySharePaySettlement };
