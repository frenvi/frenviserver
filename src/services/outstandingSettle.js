/**
 * Automatically clear a user's outstanding (doer task fees + poster late-cancel charge)
 * from the wallet as soon as the wallet can cover it.
 *
 * Mutates `user` (caller saves). Returns { settled, taskCleared, posterCleared }.
 * Does nothing (settled = 0) when there is no outstanding, or the wallet is too small —
 * the user must then add the difference first.
 */
function autoSettleOutstanding(user, source) {
  const out = { settled: 0, taskCleared: 0, posterCleared: 0 };
  if (!user) return out;

  const taskPending = Math.max(0, Number(user.taskFeePending) || 0);
  const posterPending = Math.max(0, Number(user.posterPenaltyPending) || 0);
  const due = taskPending + posterPending;
  const wallet = Number(user.walletBalance) || 0;
  if (due <= 0 || wallet < due) return out;

  const label = source ? ` (${source})` : '';
  user.walletBalance = wallet - due;
  user.taskFeePending = 0;
  user.posterPenaltyPending = 0;

  user.payouts = user.payouts || [];
  if (taskPending > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Task fee settlement',
      kind: 'task_fee_settle',
      amount: -taskPending,
      hours: 0,
      paidAt: new Date(),
      note: `Cleared task fees ₹${taskPending} from wallet${label}`,
      side: 'doer'
    });
  }
  if (posterPending > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Late cancellation paid',
      kind: 'late_cancel_paid',
      amount: -posterPending,
      hours: 0,
      paidAt: new Date(),
      note: `Cleared late cancellation ₹${posterPending} from wallet${label}`,
      side: 'poster'
    });
  }

  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: `₹${due} outstanding cleared`,
    body: posterPending > 0 && taskPending <= 0
      ? 'You are ready to post new boons again.'
      : 'You are ready to accept boons again.',
    type: 'pay',
    unread: true,
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);

  out.settled = due;
  out.taskCleared = taskPending;
  out.posterCleared = posterPending;
  return out;
}

module.exports = { autoSettleOutstanding };
