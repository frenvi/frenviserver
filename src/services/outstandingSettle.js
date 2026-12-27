/**
 * Apply wallet balance toward outstanding (doer task fees + poster late-cancel charge).
 * Partial amounts are applied immediately: ₹10 against ₹22 leaves ₹12 outstanding.
 *
 * Mutates `user` (caller saves). Returns { settled, taskCleared, posterCleared, remainingDue }.
 */
function autoSettleOutstanding(user, source) {
  const out = { settled: 0, taskCleared: 0, posterCleared: 0, remainingDue: 0 };
  if (!user) return out;

  const taskPending = Math.max(0, Math.round(Number(user.taskFeePending) || 0));
  const posterPending = Math.max(0, Math.round(Number(user.posterPenaltyPending) || 0));
  const due = taskPending + posterPending;
  const wallet = Math.max(0, Math.round(Number(user.walletBalance) || 0));
  out.remainingDue = due;
  if (due <= 0 || wallet <= 0) return out;

  const apply = Math.min(wallet, due);
  const taskCleared = Math.min(taskPending, apply);
  const posterCleared = Math.min(posterPending, apply - taskCleared);
  const remainingDue = due - apply;
  const label = source ? ` (${source})` : '';

  user.walletBalance = wallet - apply;
  user.taskFeePending = taskPending - taskCleared;
  user.posterPenaltyPending = posterPending - posterCleared;

  user.payouts = user.payouts || [];
  if (taskCleared > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Task fee settlement',
      kind: 'task_fee_settle',
      amount: -taskCleared,
      hours: 0,
      paidAt: new Date(),
      note: remainingDue > 0
        ? `Applied ₹${taskCleared} to task fees from wallet${label}`
        : `Cleared task fees ₹${taskCleared} from wallet${label}`,
      side: 'doer'
    });
  }
  if (posterCleared > 0) {
    user.payouts.unshift({
      shiftId: '',
      brand: 'Frenvi',
      role: 'Late cancellation paid',
      kind: 'late_cancel_paid',
      amount: -posterCleared,
      hours: 0,
      paidAt: new Date(),
      note: remainingDue > 0
        ? `Applied ₹${posterCleared} to late cancellation from wallet${label}`
        : `Cleared late cancellation ₹${posterCleared} from wallet${label}`,
      side: 'poster'
    });
  }

  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: remainingDue > 0 ? `₹${apply} applied to outstanding` : `₹${due} outstanding cleared`,
    body: remainingDue > 0
      ? `₹${remainingDue} is still outstanding.`
      : posterPending > 0 && taskPending <= 0
        ? 'You are ready to post new boons again.'
        : 'You are ready to accept boons again.',
    type: 'pay',
    unread: true,
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);

  out.settled = apply;
  out.taskCleared = taskCleared;
  out.posterCleared = posterCleared;
  out.remainingDue = remainingDue;
  return out;
}

module.exports = { autoSettleOutstanding };
