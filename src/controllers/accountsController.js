const Shift = require('../models/Shift');
const User = require('../models/User');
const { isConnected } = require('../config/db');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const n = (v) => Math.round(Number(v) || 0);
const istDay = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const maskPhone = (p) => {
  const s = String(p || '');
  return s.length >= 4 ? `••••••${s.slice(-4)}` : s;
};

/** Money value of one accepted slot on a boon. */
function slotMoney(s) {
  const doerPay = n(s.pay);
  let posterPays = n(s.posterPays);
  let fee = n(s.frenviFee);
  if (!(posterPays >= doerPay) || posterPays <= 0) posterPays = doerPay + fee;
  if (!(fee > 0) && posterPays > doerPay) fee = posterPays - doerPay;
  return { doerPay, posterPays, fee };
}

const slotsOf = (s) => Math.max(1, Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers.length : 0);

/**
 * GET /api/shifts/admin/accounts?days=7   (days=0 or omitted → all time)
 * Everything money-related in one payload: what posters paid, what doers earned,
 * what Frenvi kept, penalties, cancelled / expired cost, wallet balances and dues.
 */
async function getAccounts(req, res) {
  try {
    if (!isConnected()) {
      return res.status(503).json({ success: false, message: 'Database offline' });
    }
    const days = Math.max(0, Math.min(3650, Number(req.query.days) || 0));
    const sinceMs = days > 0 ? Date.now() - days * DAY_MS : 0;
    const inRange = (d) => {
      if (!sinceMs) return true;
      const t = d ? new Date(d).getTime() : 0;
      return t >= sinceMs;
    };

    // ---------- Users: wallet ledger, fees, penalties, dues ----------
    const users = await User.find({})
      .select('phone name walletBalance taskFeePending posterPenaltyPending payouts walletTransactions')
      .lean();

    const ledger = [];
    let walletLiability = 0;
    let dueTaskFees = 0;
    let duePosterPenalties = 0;

    for (const u of users) {
      walletLiability += Number(u.walletBalance) || 0;
      dueTaskFees += Number(u.taskFeePending) || 0;
      duePosterPenalties += Number(u.posterPenaltyPending) || 0;
      const who = { phone: maskPhone(u.phone), name: u.name || '' };

      for (const p of u.payouts || []) {
        const amt = Math.abs(Number(p.amount) || 0);
        if (!amt || !inRange(p.paidAt)) continue;
        const role = String(p.role || '');
        let type = '';
        let label = '';
        let party = '';
        if (p.side === 'wallet' && Number(p.amount) > 0) {
          type = 'topup';
          label = 'Wallet top-up';
          party = 'Doer / Poster';
        } else if (/Task fee settlement/i.test(role)) {
          type = 'settlement';
          label = 'Pending fees paid';
          party = 'Doer';
        } else if (/Late cancellation paid/i.test(role)) {
          type = 'settlement';
          label = 'Late-cancel fee paid';
          party = 'Poster';
        } else if (p.side === 'doer' && p.shiftId && Number(p.amount) < 0) {
          type = 'acceptance_fee';
          label = `Acceptance fee${/pending/i.test(p.note || '') ? ' (pending)' : ''}`;
          party = 'Doer';
        } else if (p.side === 'poster' && /Late cancellation/i.test(role) && Number(p.amount) < 0) {
          type = 'late_cancel_fee';
          label = 'Late cancellation fee';
          party = 'Poster';
        }
        if (!type) continue;
        ledger.push({
          type,
          label,
          party,
          amount: amt,
          at: p.paidAt,
          who,
          brand: p.brand || '',
          role: p.designation || (type === 'acceptance_fee' ? p.role : ''),
          shiftId: p.shiftId || '',
          note: p.note || ''
        });
      }

      for (const t of u.walletTransactions || []) {
        if (t.type !== 'penalty' || !/no-show/i.test(t.note || '')) continue;
        const amt = Math.abs(Number(t.amount) || 0);
        if (!amt || !inRange(t.createdAt)) continue;
        ledger.push({
          type: 'no_show_penalty',
          label: 'No-show penalty',
          party: 'Doer',
          amount: amt,
          at: t.createdAt,
          who,
          brand: '',
          role: '',
          shiftId: t.shiftId || '',
          note: t.note || ''
        });
      }
    }

    ledger.sort((a, b) => new Date(b.at) - new Date(a.at));
    const sumType = (type) => ledger.filter((e) => e.type === type).reduce((a, e) => a + e.amount, 0);
    const countType = (type) => ledger.filter((e) => e.type === type).length;

    const acceptanceFees = sumType('acceptance_fee');
    const noShowPenalties = sumType('no_show_penalty');
    const lateCancelFees = sumType('late_cancel_fee');
    const frenviRevenue = acceptanceFees + noShowPenalties + lateCancelFees;

    // ---------- Shifts: gross flow, cancelled, expired ----------
    const shifts = await Shift.find({ status: { $ne: 'DRAFT' } })
      .select(
        'brand role posterPhone posterName pay posterPays frenviFee feePercent workersNeeded status workStatus ' +
          'acceptedWorkers paymentMethod paymentStatus paymentConfirmedAt posterPaymentMethod posterPaymentStatus posterPaymentConfirmedAt completedAt cancelledAt cancelledBy createdAt updatedAt acceptedAt'
      )
      .sort({ createdAt: -1 })
      .limit(5000)
      .lean();

    const completed = [];
    const pipeline = { boons: 0, slots: 0, doerPay: 0, gross: 0 };
    const cancelled = { count: 0, value: 0, withDoers: 0 };
    const expired = { count: 0, value: 0 };
    const posted = { count: 0 };
    let cashPaid = 0;
    let upiPaid = 0;
    let unpaidCompleted = 0;

    for (const s of shifts) {
      const m = slotMoney(s);
      const slots = slotsOf(s);
      if (inRange(s.createdAt)) posted.count += 1;

      if (s.workStatus === 'COMPLETED') {
        const when = s.completedAt || s.updatedAt || s.createdAt;
        if (!inRange(when)) continue;
        const row = {
          id: String(s._id),
          at: when,
          brand: s.brand,
          role: s.role,
          poster: { name: s.posterName || '', phone: maskPhone(s.posterPhone) },
          doers: (s.acceptedWorkers || []).map((w) => w.name || maskPhone(w.phone)),
          slots,
          posterPaid: m.posterPays * slots,
          doerEarned: m.doerPay * slots,
          frenviFee: m.fee * slots,
          method: s.paymentMethod || '',
          paymentConfirmed: s.paymentStatus === 'CONFIRMED',
          doerMethod: s.paymentMethod || '',
          doerConfirmed: s.paymentStatus === 'CONFIRMED',
          posterMethod: s.posterPaymentMethod || '',
          posterConfirmed: s.posterPaymentStatus === 'CONFIRMED'
        };
        completed.push(row);
        if (s.paymentMethod === 'CASH') cashPaid += row.doerEarned;
        else if (s.paymentMethod === 'UPI') upiPaid += row.doerEarned;
        else unpaidCompleted += row.doerEarned;
        continue;
      }

      if (s.status === 'CANCELLED') {
        const when = s.cancelledAt || s.updatedAt || s.createdAt;
        if (!inRange(when)) continue;
        cancelled.count += 1;
        cancelled.value += m.posterPays * Math.max(1, Number(s.workersNeeded) || 1);
        if ((s.acceptedWorkers || []).length) cancelled.withDoers += 1;
        continue;
      }

      if (s.status === 'EXPIRED') {
        if (!inRange(s.updatedAt || s.createdAt)) continue;
        expired.count += 1;
        expired.value += m.posterPays * Math.max(1, Number(s.workersNeeded) || 1);
        continue;
      }

      if ((s.acceptedWorkers || []).length > 0 && ['LIVE', 'FILLED'].includes(s.status)) {
        pipeline.boons += 1;
        pipeline.slots += slots;
        pipeline.doerPay += m.doerPay * slots;
        pipeline.gross += m.posterPays * slots;
      }
    }

    completed.sort((a, b) => new Date(b.at) - new Date(a.at));
    const posterPaid = completed.reduce((a, r) => a + r.posterPaid, 0);
    const doerEarned = completed.reduce((a, r) => a + r.doerEarned, 0);
    const frenviFromBoons = completed.reduce((a, r) => a + r.frenviFee, 0);

    // ---------- Daily chart (IST), last 14 days or the chosen window ----------
    const span = days > 0 ? Math.min(days, 30) : 14;
    const dayKeys = [];
    for (let i = span - 1; i >= 0; i--) dayKeys.push(istDay(Date.now() - i * DAY_MS));
    const daily = new Map(dayKeys.map((d) => [d, { date: d, frenvi: 0, gross: 0, doers: 0 }]));
    ledger.forEach((e) => {
      if (['topup', 'settlement'].includes(e.type)) return;
      const d = daily.get(istDay(new Date(e.at).getTime()));
      if (d) d.frenvi += e.amount;
    });
    completed.forEach((r) => {
      const d = daily.get(istDay(new Date(r.at).getTime()));
      if (d) {
        d.gross += r.posterPaid;
        d.doers += r.doerEarned;
      }
    });

    const transactions = completed.length + ledger.length;

    return res.json({
      success: true,
      period: { days, label: days ? `Last ${days} days` : 'All time' },
      generatedAt: new Date().toISOString(),
      summary: {
        // Frenvi's money
        frenviRevenue,
        acceptanceFees,
        noShowPenalties,
        lateCancelFees,
        // flow through the platform
        posterPaid,
        doerEarned,
        frenviFromBoons,
        completedBoons: completed.length,
        completedSlots: completed.reduce((a, r) => a + r.slots, 0),
        cashPaid,
        upiPaid,
        unpaidCompleted,
        pipeline,
        // cost of cancelled / expired / deleted
        cancelled,
        expired,
        lateCancelCount: countType('late_cancel_fee'),
        noShowCount: countType('no_show_penalty'),
        postedCount: posted.count,
        // wallets
        walletTopups: sumType('topup'),
        topupCount: countType('topup'),
        settlementsCollected: sumType('settlement'),
        walletLiability,
        dues: {
          taskFees: dueTaskFees,
          posterPenalties: duePosterPenalties,
          total: dueTaskFees + duePosterPenalties
        },
        transactions
      },
      daily: Array.from(daily.values()),
      ledger: ledger.slice(0, 400),
      boons: completed.slice(0, 300)
    });
  } catch (err) {
    console.error('Admin accounts error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

module.exports = { getAccounts };
