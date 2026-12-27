const User = require('../models/User');
const { expandDesignationIds } = require('../utils/designationEquivalence');
const Shift = require('../models/Shift');
const { isConnected } = require('../config/db');
const { isConfirmedUnderage, normalizeAdultFlag } = require('../utils/ageFromDob');
const {
  createTopupOrder,
  createPaymentLink,
  getPaymentLink,
  getOrder,
  verifyPgWebhookSignature,
  isPgConfigured,
  getPgMode
} = require('../services/cashfreePg');
const { isDevWalletCreditAllowed } = require('../config/cashfreePg');
const {
  verifyAndCreditTopup,
  syncPendingTopupsForUser
} = require('../services/walletTopupCredit');
const { applySharePaySettlement } = require('../services/sharePaySettle');
const { getPublicApiOrigin } = require('../config/cashfree');
const {
  signAccessToken,
  issueTokenPair,
  normalizePhone: authNormalizePhone,
  normalizeDeviceId
} = require('../middleware/auth');

function normalizePhone(phone) {
  return authNormalizePhone(phone);
}

/** Prefer JWT phone from requireAuth; fall back to query/body during phone-auth rollout. */
function resolvePhone(req) {
  if (req.auth && req.auth.phone) return normalizePhone(req.auth.phone);
  return normalizePhone(
    (req.body && req.body.phone) || req.query.phone || ''
  );
}

function monthKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
}

function startOfMonday(now) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return start;
}

/** Completed-boon doer pay. Wallet balance and fee ledger rows are not earnings. */
async function doerEarningsFromCompleted(phone, now) {
  const done = await Shift.find({
    workStatus: 'COMPLETED',
    $or: [{ acceptedBy: phone }, { 'acceptedWorkers.phone': phone }]
  })
    .select('pay completedAt updatedAt')
    .lean();

  const thisMonth = monthKey(now);
  const startOfWeek = startOfMonday(now);
  const startOfLastWeek = new Date(startOfWeek);
  startOfLastWeek.setDate(startOfWeek.getDate() - 7);

  let earnedAllTime = 0;
  let earnedMonth = 0;
  let earnedWeek = 0;
  let earnedLastWeek = 0;
  let earnedWeekCount = 0;
  let earnedCount = 0;
  const earnedWeekByDay = [0, 0, 0, 0, 0, 0, 0];

  (done || []).forEach((s) => {
    const amt = Math.round(Number(s.pay) || 0);
    if (!(amt > 0)) return;
    earnedAllTime += amt;
    earnedCount += 1;
    const when = new Date(s.completedAt || s.updatedAt || now);
    if (monthKey(when) === thisMonth) earnedMonth += amt;
    if (when >= startOfWeek && when <= now) {
      earnedWeek += amt;
      earnedWeekCount += 1;
      earnedWeekByDay[(when.getDay() + 6) % 7] += amt;
    } else if (when >= startOfLastWeek && when < startOfWeek) {
      earnedLastWeek += amt;
    }
  });

  return {
    earnedAllTime,
    earnedMonth,
    earnedWeek,
    earnedLastWeek,
    earnedWeekCount,
    earnedWeekByDay,
    earnedCount
  };
}

async function findUser(phone) {
  if (!isConnected()) return null;
  return User.findOne({ phone });
}

function publicUser(user) {
  if (!user) return null;
  const u = user.toObject ? user.toObject() : { ...user };
  return {
    id: u._id,
    phone: u.phone,
    name: u.name,
    role: u.role,
    avatar: u.avatar || '👤',
    verified: !!u.verified,
    assessmentStatus: u.assessmentStatus || 'NEW',
    skillEvaluation: u.skillEvaluation || {},
    assessedDesignationIds: expandDesignationIds(u.assessedDesignationIds),
    assessedDesignationTitles: Array.isArray(u.assessedDesignationTitles)
      ? u.assessedDesignationTitles
      : [],
    kycStatus: u.kycStatus || 'NEW',
    kycVerified: u.kycStatus === 'VERIFIED',
    aadhaarLast4: u.aadhaarLast4 || '',
    kycName: u.kycName || '',
    kycDob: u.kycDob || '',
    dateOfBirth: u.dateOfBirth || null,
    age: u.age != null ? Number(u.age) : null,
    isAdult: normalizeAdultFlag(u),
    kycRejectedReason: u.kycRejectedReason || '',
    underage: isConfirmedUnderage(u),
    kycGender: u.kycGender || '',
    gender: u.kycGender || '',
    kycVerifiedAt: u.kycVerifiedAt || null,
    upiId: u.upiId || '',
    city: u.city || 'Hyderabad',
    locationLabel: u.locationLabel || '',
    lat: u.lat,
    lng: u.lng,
    workRadiusKm: Number(u.workRadiusKm) > 0 ? Number(u.workRadiusKm) : 6,
    preferredShiftTimes: u.preferredShiftTimes || 'Early morning, evenings',
    lang: u.lang || 'en',
    userTypeId: u.userTypeId || '',
    walletBalance: Number(u.walletBalance) || 0,
    taskFeePending: Number(u.taskFeePending) || 0,
    posterPenaltyPending: Number(u.posterPenaltyPending) || 0,
    feeLimit: 100
  };
}

const userDataController = {
  async getMe(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      const user = await findUser(phone);
      if (!user) {
        console.log(`👤 [USER] me miss phone=${phone}`);
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      console.log(
        `👤 [USER] me phone=${phone} name=${user.name || ''} wallet=₹${Number(user.walletBalance) || 0} status=${user.assessmentStatus || 'NEW'}`
      );
      return res.json({ success: true, user: publicUser(user) });
    } catch (err) {
      console.error('getMe error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * DELETE /api/users/me — permanently remove this account (phone freed for re-register).
   */
  async deleteMe(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const user = await findUser(phone);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      // Free the phone for a fresh signup; keep a tombstone row for audit.
      const tombstonePhone = ('del_' + Date.now().toString(36) + '_' + phone).slice(0, 40);
      user.phone = tombstonePhone;
      user.refreshTokenHash = '';
      user.refreshTokenExpiresAt = null;
      user.deviceSessions = [];
      user.fcmTokens = [];
      user.name = 'Deleted user';
      user.upiId = '';
      user.notifications = [];
      user.pendingTopups = [];
      user.pendingSharePays = [];
      await user.save();
      console.log(`🗑️ [USER] deleteMe oldPhone=${phone} tombstone=${tombstonePhone}`);
      return res.json({ success: true, message: 'Account deleted' });
    } catch (err) {
      console.error('deleteMe error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async updateMe(req, res) {
    try {
      const body = req.body || {};
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      // Prevent spoofing: if JWT present, ignore a different body.phone
      if (req.auth && req.auth.via === 'jwt' && body.phone) {
        const claimed = normalizePhone(body.phone);
        if (claimed.length === 10 && claimed !== phone) {
          return res.status(403).json({
            success: false,
            code: 'PHONE_MISMATCH',
            message: 'Phone does not match signed-in account'
          });
        }
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }

      const allowed = {};
      if (body.name != null) allowed.name = String(body.name).trim().slice(0, 80);
      if (body.upiId != null) allowed.upiId = String(body.upiId).trim().slice(0, 80);
      if (body.city != null) allowed.city = String(body.city).trim().slice(0, 80);
      if (body.locationLabel != null) allowed.locationLabel = String(body.locationLabel).trim().slice(0, 160);
      if (body.lang != null) allowed.lang = String(body.lang).trim().slice(0, 8);
      if (body.userTypeId != null) allowed.userTypeId = String(body.userTypeId).trim();
      if (body.lat != null && Number.isFinite(Number(body.lat))) allowed.lat = Number(body.lat);
      if (body.lng != null && Number.isFinite(Number(body.lng))) allowed.lng = Number(body.lng);
      if (body.workRadiusKm != null && Number.isFinite(Number(body.workRadiusKm))) {
        const km = Math.round(Number(body.workRadiusKm));
        if (km >= 1 && km <= 50) allowed.workRadiusKm = km;
      }
      if (body.preferredShiftTimes != null) {
        allowed.preferredShiftTimes = String(body.preferredShiftTimes).trim().slice(0, 120);
      }

      if (body.newPhone != null) {
        const newPhone = normalizePhone(body.newPhone);
        if (newPhone.length !== 10) {
          return res.status(400).json({ success: false, message: 'Valid 10-digit new phone required' });
        }
        if (newPhone !== phone) {
          const existing = await User.findOne({ phone: newPhone });
          if (existing) {
            return res.status(409).json({ success: false, message: 'Phone number already registered to another account' });
          }
          allowed.phone = newPhone;
        }
      }

      const user = await User.findOneAndUpdate(
        { phone },
        { $set: allowed },
        { new: true, upsert: false }
      );
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      if (allowed.phone && allowed.phone !== phone) {
        try {
          await Shift.updateMany({ acceptedBy: phone }, { $set: { acceptedBy: allowed.phone } });
          await Shift.updateMany({ postedBy: phone }, { $set: { postedBy: allowed.phone } });
        } catch (e) {
          console.warn('Shift phone migration note:', e.message);
        }
      }
      const payload = { success: true, user: publicUser(user) };
      // Phone change invalidates old JWT subject — issue a fresh token pair
      if (allowed.phone && allowed.phone !== phone) {
        try {
          const deviceId = normalizeDeviceId(
            (req.body && req.body.deviceId) ||
              (req.auth && req.auth.deviceId) ||
              req.headers['x-device-id']
          );
          const tokens = await issueTokenPair(user, {
            deviceId,
            userAgent: req.headers['user-agent'] || ''
          });
          payload.token = tokens.token;
          payload.refreshToken = tokens.refreshToken;
          payload.deviceId = tokens.deviceId || deviceId || null;
        } catch (e) {
          payload.token = signAccessToken(user, {
            deviceId: (req.auth && req.auth.deviceId) || ''
          });
        }
      }
      return res.json(payload);
    } catch (err) {
      console.error('updateMe error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * GET /api/users/stats — real doer numbers for Profile + side bar:
   *  boons completed, average rating given by posters (customers), recent reviews.
   */
  async getDoerStats(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const done = await Shift.find({
        workStatus: 'COMPLETED',
        $or: [{ acceptedBy: phone }, { 'acceptedWorkers.phone': phone }]
      })
        .select('brand role completedAt updatedAt workerRatings posterName')
        .sort({ completedAt: -1, updatedAt: -1 })
        .limit(500)
        .lean();

      let starSum = 0;
      let ratingCount = 0;
      const reviews = [];
      done.forEach((s) => {
        (Array.isArray(s.workerRatings) ? s.workerRatings : []).forEach((r) => {
          if (normalizePhone(r && r.workerPhone) !== phone) return;
          const stars = Number(r.stars);
          if (!Number.isFinite(stars) || stars < 1 || stars > 5) return;
          starSum += stars;
          ratingCount += 1;
          reviews.push({
            stars,
            comment: String(r.comment || '').trim(),
            brand: s.brand || s.posterName || 'Poster',
            role: s.role || '',
            at: r.ratedAt || s.completedAt || s.updatedAt || null
          });
        });
      });
      reviews.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));

      return res.json({
        success: true,
        data: {
          boonsCompleted: done.length,
          ratingAvg: ratingCount ? Math.round((starSum / ratingCount) * 10) / 10 : null,
          ratingCount,
          reviews: reviews.slice(0, 5)
        }
      });
    } catch (err) {
      console.error('getDoerStats error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async getWallet(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }

      const user = await findUser(phone);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const accepted = await Shift.find({
        acceptedBy: phone,
        status: { $in: ['FILLED', 'LIVE', 'SCHEDULED'] }
      })
        .sort({ acceptedAt: -1, updatedAt: -1 })
        .limit(100)
        .lean();

      // Stored newest-first. Do not reverse — that was returning the oldest rows and hiding new payments.
      let payouts = Array.isArray(user.payouts) ? user.payouts.slice(0, 40) : [];
      // Fill missing hours / pricing from linked Boon (older fee rows lack posterPays / hours)
      try {
        const needIds = [
          ...new Set(
            payouts
              .filter((p) => String(p.shiftId || '').trim())
              .map((p) => String(p.shiftId).trim())
          )
        ];
        if (needIds.length) {
          const shifts = await Shift.find({ _id: { $in: needIds } })
            .select('_id durationHours hours pay posterPays frenviFee role startTime endTime date shiftDateIso')
            .lean()
            .catch(() => []);
          const byId = {};
          (shifts || []).forEach((s) => {
            byId[String(s._id)] = s;
          });
          payouts = payouts.map((p) => {
            const row = p && p.toObject ? p.toObject() : { ...p };
            // Cancellation / settlement rows are NOT boon earnings — never copy Boon pricing onto them
            if (/^(late_cancel|late_cancel_paid|task_fee_settle)$/.test(String(row.kind || '')) || /late cancel|settlement/i.test(String(row.role || ''))) {
              return row;
            }
            const s = byId[String(row.shiftId || '')];
            if (!s) return row;
            if (!(Number(row.hours) > 0)) {
              const h = Number(s.durationHours || s.hours) || 0;
              if (h > 0) row.hours = h;
            }
            if (!(Number(row.doerPay) > 0) && Number(s.pay) > 0) row.doerPay = Math.round(Number(s.pay));
            if (!(Number(row.posterPays) > 0) && Number(s.posterPays) > 0) {
              row.posterPays = Math.round(Number(s.posterPays));
            }
            if (!(Number(row.frenviFee) > 0) && Number(s.frenviFee) > 0) {
              row.frenviFee = Math.round(Number(s.frenviFee));
            }
            if (!(Number(row.posterPays) > 0) && Number(row.doerPay) > 0) {
              const fee = Math.abs(Number(row.amount) || 0) || Number(row.frenviFee) || 0;
              if (fee > 0) row.posterPays = Math.round(Number(row.doerPay) + fee);
            }
            if (!String(row.designation || '').trim() && s.role) row.designation = String(s.role);
            if (!String(row.role || '').trim() && s.role) row.role = String(s.role);
            if (!String(row.startTime || '').trim() && s.startTime) row.startTime = String(s.startTime);
            if (!String(row.endTime || '').trim() && s.endTime) row.endTime = String(s.endTime);
            if (!String(row.shiftDate || '').trim()) {
              row.shiftDate = String(s.date || s.shiftDateIso || '').trim();
            }
            return row;
          });
        }
      } catch (enrichErr) {
        console.warn('wallet payout enrich failed:', enrichErr && enrichErr.message);
      }
      const now = new Date();
      const thisMonth = monthKey(now);
      const startOfWeek = new Date(now);
      startOfWeek.setHours(0, 0, 0, 0);
      startOfWeek.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // Monday
      const startOfLastWeek = new Date(startOfWeek);
      startOfLastWeek.setDate(startOfWeek.getDate() - 7);

      let monthTotal = 0;
      let monthCount = 0;
      let weekTotal = 0;
      let weekCount = 0;
      let lastWeekTotal = 0;
      let allTime = Number(user.walletBalance) || 0;
      let allCount = payouts.length;
      const weekByDay = [0, 0, 0, 0, 0, 0, 0]; // Mon..Sun

      function accumulate(amount, when) {
        const amt = Number(amount) || 0;
        const d = when instanceof Date ? when : new Date(when || now);
        if (monthKey(d) === thisMonth) {
          monthTotal += amt;
          monthCount += 1;
        }
        if (d >= startOfWeek && d <= now) {
          weekTotal += amt;
          weekCount += 1;
          const idx = (d.getDay() + 6) % 7;
          weekByDay[idx] += amt;
        } else if (d >= startOfLastWeek && d < startOfWeek) {
          lastWeekTotal += amt;
        }
      }

      payouts.forEach((p) => accumulate(p.amount, p.paidAt || now));

      // Only real wallet ledger entries — no fake earnings from accepted shifts
      const recent = payouts.slice(0, 20);
      allTime = Number(user.walletBalance) || 0;
      allCount = payouts.filter((p) => Number(p.amount) > 0).length;

      const upcoming = accepted.find((s) => s.status === 'LIVE' || s.status === 'SCHEDULED' || s.status === 'FILLED');

      let earnings = {
        earnedAllTime: 0,
        earnedMonth: 0,
        earnedWeek: 0,
        earnedLastWeek: 0,
        earnedWeekCount: 0,
        earnedWeekByDay: [0, 0, 0, 0, 0, 0, 0],
        earnedCount: 0
      };
      try {
        earnings = await doerEarningsFromCompleted(phone, now);
      } catch (earnErr) {
        console.warn('wallet doer earnings failed:', earnErr && earnErr.message);
      }

      console.log(
        `💰 [WALLET] phone=${phone} balance=${Number(user.walletBalance) || 0} earned=₹${earnings.earnedAllTime} week=₹${weekTotal} month=₹${monthTotal} shifts=${allCount}`
      );

      const taskFeePending = Number(user.taskFeePending) || 0;
      const posterPenaltyPending = Number(user.posterPenaltyPending) || 0;
      const outstandingDue = taskFeePending + posterPenaltyPending;

      // Poster history: every completed boon → which doer was paid, how much, and how
      let posterPaid = [];
      let posterPaidLifetime = 0;
      try {
        const everyDone = await Shift.find({ posterPhone: phone, workStatus: 'COMPLETED' })
          .select('pay posterPays acceptedWorkers')
          .lean();
        everyDone.forEach((s) => {
          const per = Math.round(Number(s.posterPays) || Number(s.pay) || 0);
          const n = Math.max(1, Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers.length : 1);
          posterPaidLifetime += per * n;
        });
        const done = await Shift.find({ posterPhone: phone, workStatus: 'COMPLETED' })
          .select(
            'brand role pay posterPays frenviFee feePercent durationHours hours startTime endTime date shiftDateIso ' +
              'acceptedBy acceptedByName acceptedWorkers completedAt updatedAt ' +
              'paymentMethod paymentStatus posterPaymentStatus posterPaymentMethod posterPaymentConfirmedAt'
          )
          .sort({ completedAt: -1, updatedAt: -1 })
          .limit(60)
          .lean();
        done.forEach((s) => {
          const amount = Math.round(Number(s.posterPays) || Number(s.pay) || 0);
          const workers = [];
          const seen = new Set();
          (Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers : []).forEach((w) => {
            const p = String((w && w.phone) || '').replace(/\D/g, '').slice(-10);
            if (p.length === 10 && !seen.has(p)) {
              seen.add(p);
              workers.push({ phone: p, name: (w && w.name) || '' });
            }
          });
          const ab = String(s.acceptedBy || '').replace(/\D/g, '').slice(-10);
          if (ab.length === 10 && !seen.has(ab)) workers.push({ phone: ab, name: s.acceptedByName || '' });
          if (!workers.length) workers.push({ phone: '', name: s.acceptedByName || '' });
          const method = s.posterPaymentMethod || s.paymentMethod || '';
          const confirmed = s.posterPaymentStatus === 'CONFIRMED' || s.paymentStatus === 'CONFIRMED';
          workers.forEach((w) => {
            posterPaid.push({
              shiftId: String(s._id),
              brand: s.brand || '',
              role: s.role || '',
              doerName: w.name || 'Doer',
              doerPhone: w.phone ? w.phone.slice(0, 2) + '******' + w.phone.slice(-2) : '',
              amount,
              fee: Math.max(0, amount - Math.round(Number(s.pay) || 0)),
              feePercent: Number(s.feePercent) || 0,
              hours: Number(s.durationHours || s.hours) || 0,
              startTime: s.startTime || '',
              endTime: s.endTime || '',
              shiftDate: s.date || s.shiftDateIso || '',
              method,
              confirmed,
              at: s.posterPaymentConfirmedAt || s.completedAt || s.updatedAt || null
            });
          });
        });
      } catch (e) {
        console.warn('wallet posterPaid failed:', e && e.message);
      }

      return res.json({
        success: true,
        data: {
          balance: Number(user.walletBalance) || 0,
          monthTotal,
          monthCount,
          weekTotal,
          weekCount,
          lastWeekTotal,
          weekByDay,
          allTime: allTime || Number(user.walletBalance) || 0,
          allCount,
          earnedAllTime: earnings.earnedAllTime,
          earnedMonth: earnings.earnedMonth,
          earnedWeek: earnings.earnedWeek,
          earnedLastWeek: earnings.earnedLastWeek,
          earnedWeekCount: earnings.earnedWeekCount,
          earnedWeekByDay: earnings.earnedWeekByDay,
          earnedCount: earnings.earnedCount,
          upiId: user.upiId || '',
          taskFeePending,
          posterPenaltyPending,
          outstandingDue,
          postBlocked: posterPenaltyPending > 0,
          feeLimit: 100,
          feeBlocked: taskFeePending >= 100,
          payouts: recent,
          posterPaid,
          posterPaidLifetime,
          nextShift: upcoming
            ? {
                brand: upcoming.brand || '',
                role: upcoming.role || '',
                date: upcoming.date || '',
                startTime: upcoming.startTime || '',
                status: upcoming.status || ''
              }
            : null
        }
      });
    } catch (err) {
      console.error('getWallet error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * POST /api/users/wallet/settle-fees
   * Pay pending task fees + poster late-cancel outstanding from wallet balance.
   */
  async settleTaskFees(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const user = await User.findOne({ phone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const taskPending = Number(user.taskFeePending) || 0;
      const posterPending = Number(user.posterPenaltyPending) || 0;
      const pending = taskPending + posterPending;
      if (pending <= 0) {
        return res.json({
          success: true,
          message: 'No outstanding balance',
          data: {
            taskFeePending: 0,
            posterPenaltyPending: 0,
            outstandingDue: 0,
            walletBalance: Number(user.walletBalance) || 0
          }
        });
      }

      const wallet = Number(user.walletBalance) || 0;
      if (wallet < pending) {
        return res.status(402).json({
          success: false,
          code: 'INSUFFICIENT_WALLET',
          message: `Add ₹${pending - wallet} to wallet to clear outstanding ₹${pending}`,
          data: {
            taskFeePending: taskPending,
            posterPenaltyPending: posterPending,
            outstandingDue: pending,
            walletBalance: wallet,
            shortfall: pending - wallet
          }
        });
      }

      user.walletBalance = wallet - pending;
      user.taskFeePending = 0;
      user.posterPenaltyPending = 0;
      user.payouts = user.payouts || [];
      if (taskPending > 0) {
        user.payouts.unshift({
          shiftId: '',
          brand: 'Frenvi',
          role: 'Task fee settlement',
          amount: -taskPending,
          hours: 0,
          paidAt: new Date(),
          note: `Settled pending task fees ₹${taskPending}`,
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
          note: `Cleared late cancellation outstanding ₹${posterPending}`,
          side: 'poster'
        });
      }
      user.notifications = user.notifications || [];
      user.notifications.unshift({
        title: `₹${pending} outstanding paid`,
        body:
          posterPending > 0
            ? 'You can post new boons again.'
            : 'You can accept new tasks again.',
        type: 'pay',
        unread: true,
        createdAt: new Date()
      });
      await user.save();

      console.log(
        `💳 [FEES] settled phone=${phone} amount=₹${pending} (task=₹${taskPending} poster=₹${posterPending}) wallet=₹${user.walletBalance}`
      );

      return res.json({
        success: true,
        message: `Paid ₹${pending} outstanding`,
        data: {
          settled: pending,
          taskFeePending: 0,
          posterPenaltyPending: 0,
          outstandingDue: 0,
          postBlocked: false,
          walletBalance: Number(user.walletBalance) || 0,
          feeLimit: 100
        }
      });
    } catch (err) {
      console.error('settleTaskFees error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * POST /api/users/wallet/topup
   * Starts Cashfree PG checkout (payment popup). Wallet is credited only after confirm.
   * Body: { phone, amount }
   */
  async topUpWallet(req, res) {
    try {
      const phone = resolvePhone(req);
      const raw = Number(req.body.amount);
      const amount = Number.isFinite(raw) ? Math.round(raw) : 0;
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!(amount > 0)) {
        return res.status(400).json({ success: false, message: 'Enter an amount greater than 0' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const user = await User.findOne({ phone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      // Cashfree PG checkout — wallet credited only after PAID confirm (or explicit DEV credit)
      if (!isPgConfigured()) {
        return res.status(503).json({
          success: false,
          code: 'PG_NOT_CONFIGURED',
          message: 'Cashfree Payment Gateway keys are missing. Set CASHFREE_PG_CLIENT_ID / CASHFREE_PG_CLIENT_SECRET.'
        });
      }

      const created = await createTopupOrder({
        phone,
        amount,
        customerName: user.name || 'Frenvi Worker'
      });

      if (!created.success || !created.paymentSessionId) {
        const cfMsg = created.message || 'Could not start Cashfree payment';
        const transactionsDisabled =
          created.status === 'PG_TRANSACTIONS_DISABLED' ||
          /transactions are not enabled/i.test(cfMsg);
        console.warn(`💳 [TOPUP] Cashfree PG failed phone=${phone}: ${cfMsg}`);

        // Explicit opt-in only — lets us test wallet UX while Cashfree PG go-live is pending
        if (transactionsDisabled && isDevWalletCreditAllowed()) {
          const credit = Math.min(amount, 5000);
          user.walletBalance = (Number(user.walletBalance) || 0) + credit;
          user.payouts = user.payouts || [];
          user.payouts.unshift({
            shiftId: '',
            brand: 'Frenvi',
            role: 'Wallet top-up',
            amount: credit,
            hours: 0,
            paidAt: new Date(),
            note: 'Frenvi wallet top-up',
            side: 'wallet'
          });
          await user.save();
          console.warn(
            `⚠️ [TOPUP] DEV credit phone=${phone} amount=₹${credit} (ALLOW_DEV_WALLET_CREDIT=true). Turn this OFF after Cashfree PG is live.`
          );
          return res.json({
            success: true,
            message: `₹${credit} added (dev mode — Cashfree live payments not enabled yet)`,
            data: {
              orderId: `dev_${Date.now()}`,
              paymentSessionId: null,
              amount: credit,
              mode: 'dev',
              walletBalance: Number(user.walletBalance) || 0,
              checkout: false,
              simulated: true
            }
          });
        }

        return res.status(400).json({
          success: false,
          code: transactionsDisabled ? 'PG_TRANSACTIONS_DISABLED' : 'PG_ORDER_FAILED',
          message: transactionsDisabled
            ? 'Cashfree Payments is not activated for live transactions yet. In Cashfree Merchant Dashboard → complete PG activation / go-live, enable UPI & cards. Or set ALLOW_DEV_WALLET_CREDIT=true for temporary test credits, or switch CASHFREE_PG_ENV=sandbox with TEST keys.'
            : cfMsg,
          cashfree: created.cashfree || null,
          help: transactionsDisabled
            ? {
                dashboard: 'https://merchant.cashfree.com/merchant/login',
                docs: 'https://www.cashfree.com/docs/help/account/account-activation',
                sandboxTip:
                  'Developers → API Keys → copy TEST keys, set CASHFREE_PG_ENV=sandbox and CASHFREE_PG_BASE_URL=https://sandbox.cashfree.com/pg'
              }
            : undefined
        });
      }

      user.pendingTopups = user.pendingTopups || [];
      user.pendingTopups.unshift({
        orderId: created.orderId,
        amount: created.orderAmount,
        status: 'PENDING',
        createdAt: new Date(),
        paidAt: null
      });
      user.pendingTopups = user.pendingTopups.slice(0, 20);
      await user.save();

      console.log(
        `💳 [TOPUP] order created phone=${phone} order=${created.orderId} amount=₹${created.orderAmount}`
      );

      return res.json({
        success: true,
        message: 'Open Cashfree to pay',
        data: {
          orderId: created.orderId,
          paymentSessionId: created.paymentSessionId,
          amount: created.orderAmount,
          mode: created.mode || getPgMode(),
          walletBalance: Number(user.walletBalance) || 0,
          checkout: true
        }
      });
    } catch (err) {
      console.error('topUpWallet error:', err);
      return res.status(500).json({
        success: false,
        message: err.message || 'Server error starting payment'
      });
    }
  },

  /**
   * POST /api/users/wallet/topup/confirm
   * After Cashfree checkout success — verify order PAID then credit wallet once.
   * Body: { phone, orderId }
   */
  async confirmTopUp(req, res) {
    try {
      const phone = resolvePhone(req);
      const orderId = String(req.body.orderId || req.body.order_id || '').trim();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!orderId) {
        return res.status(400).json({ success: false, message: 'orderId required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }

      const out = await verifyAndCreditTopup(orderId, phone);
      if (!out.success) {
        const status = out.code === 'PAYMENT_PENDING' ? 402 : 400;
        return res.status(status).json({
          success: false,
          code: out.code || 'CONFIRM_FAILED',
          message: out.message || 'Could not confirm payment',
          data: { orderId, orderStatus: out.orderStatus }
        });
      }

      return res.json({
        success: true,
        message: out.message,
        data: out.data
      });
    } catch (err) {
      console.error('confirmTopUp error:', err);
      return res.status(500).json({ success: false, message: 'Server error confirming payment' });
    }
  },

  /**
   * POST /api/users/wallet/topup/sync
   * Re-check PENDING Cashfree top-ups and credit any that are already PAID.
   * Recovers cases where UPI succeeded but the app never called confirm.
   */
  async syncTopUps(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const user = await User.findOne({ phone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const synced = await syncPendingTopupsForUser(user);
      const creditedAmount = (synced.credited || []).reduce(
        (sum, row) => sum + (row.credited ? Number(row.amount) || 0 : 0),
        0
      );

      return res.json({
        success: true,
        message: creditedAmount > 0
          ? `₹${creditedAmount} added to wallet`
          : 'Wallet up to date',
        data: {
          walletBalance: synced.walletBalance,
          credited: synced.credited,
          cancelled: synced.cancelled || [],
          amount: creditedAmount,
          autoSettled: (synced.credited || []).reduce(
            (sum, row) => sum + (Number(row && row.autoSettled) || 0),
            0
          )
        }
      });
    } catch (err) {
      console.error('syncTopUps error:', err);
      return res.status(500).json({ success: false, message: 'Server error syncing payments' });
    }
  },

  /** Simple browser return page after Cashfree redirect (WebView / desktop) */
  async topUpReturn(req, res) {
    const orderId = String(req.query.order_id || req.query.orderId || '');
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Returning…</title>
<style>
  body{font-family:system-ui,sans-serif;padding:28px 20px;text-align:center;background:#0f172a;color:#fff;min-height:100vh;margin:0;box-sizing:border-box}
  h2{font-size:22px;margin:12px 0 8px}
  p{opacity:.75;font-size:14px;line-height:1.5}
  .amt{font-size:34px;font-weight:800;margin:18px 0 6px}
</style></head>
<body>
  <h2>Returning to Frenvi</h2>
  <p>Checking your payment status…</p>
  <p style="font-size:12px;opacity:.5">Order: ${orderId || '—'}</p>
  <script>
    (function(){
      var orderId = ${JSON.stringify(orderId)};
      try {
        if (window.Android && window.Android.onPaymentReturn) {
          window.Android.onPaymentReturn(orderId);
        }
      } catch (e) {}
      try {
        if (window.opener && window.opener.LiveData && window.opener.LiveData.onPaymentReturn) {
          window.opener.LiveData.onPaymentReturn(orderId);
        }
      } catch (e) {}
      try {
        window.parent && window.parent.postMessage({ type: 'FRENVI_TOPUP_RETURN', orderId: orderId }, '*');
      } catch (e) {}
      setTimeout(function(){ try { window.close(); } catch(e) {} }, 900);
    })();
  </script>
</body></html>`);
  },

  async getNotifications(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      const user = await findUser(phone);
      if (!user) {
        return res.json({ success: true, data: [] });
      }
      const list = (user.notifications || [])
        .filter((n) => {
          const title = String((n && n.title) || '').trim().toLowerCase();
          const meta = (n && n.meta) || {};
          const metaPoster = String(meta.posterPhone || '').replace(/\D/g, '').slice(-10);
          // Always allow poster-facing "somebody accepted your boon" alerts
          if (n && n.type === 'boon_accepted') return true;
          // Never show user's own posted boon notifications (in-app or notification bar)
          if (title === 'your boon is live' || meta.ownPost === true) return false;
          if (metaPoster && metaPoster === phone) return false;
          return true;
        })
        .slice()
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map((n) => ({
          id: String(n._id),
          title: n.title,
          body: n.body,
          type: n.type,
          unread: !!n.unread,
          meta: n.meta || {},
          createdAt: n.createdAt
        }));
      return res.json({ success: true, data: list });
    } catch (err) {
      console.error('getNotifications error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async markNotificationRead(req, res) {
    try {
      const phone = resolvePhone(req);
      const id = String((req.params && req.params.id) || (req.body && req.body.id) || '').trim();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!id) {
        return res.status(400).json({ success: false, message: 'Notification id required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const user = await findUser(phone);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      let changed = false;
      (user.notifications || []).forEach((n) => {
        if (String(n._id) === id && n.unread) {
          n.unread = false;
          changed = true;
        }
      });
      if (changed) await user.save();
      return res.json({ success: true, message: changed ? 'Marked read' : 'Already read' });
    } catch (err) {
      console.error('markNotificationRead error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async clearNotifications(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      await User.updateOne({ phone }, { $set: { notifications: [] } });
      return res.json({ success: true, message: 'Notifications cleared' });
    } catch (err) {
      console.error('clearNotifications error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async getMyAcceptedShifts(req, res) {
    try {
      const phone = resolvePhone(req);
      const tab = String(req.query.tab || 'upcoming');
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline', data: [] });
      }

      let query = { acceptedBy: phone };
      if (tab === 'cancelled') {
        query = {
          $or: [
            { acceptedBy: phone, status: 'CANCELLED' },
            { 'acceptedWorkers.phone': phone, status: 'CANCELLED' },
            { cancelledByPhones: phone }
          ]
        };
      }
      else if (tab === 'past') query.status = 'FILLED';
      else query.status = { $in: ['FILLED', 'LIVE', 'SCHEDULED'] };

      // upcoming = accepted + not completed (FILLED = slots taken, not "work done")
      if (tab === 'upcoming') {
        query = {
          acceptedBy: phone,
          status: { $in: ['LIVE', 'SCHEDULED', 'FILLED'] }
        };
      }

      let shifts = await Shift.find(query).sort({ acceptedAt: -1, createdAt: -1 }).limit(50).lean();
      if (tab === 'upcoming') {
        // FILLED only means slots are taken — work may not have started.
        // Keep every non-completed accepted shift so check-in / checkout stay reachable
        // even when `date` is a calendar label (e.g. "Fri, Nov 27, 2026"), not "Today".
        shifts = shifts.filter((s) => (s.workStatus || 'NONE') !== 'COMPLETED');
      }
      if (tab === 'past') {
        // Only finished work belongs in Past — not merely FILLED / not-started.
        shifts = await Shift.find({
          acceptedBy: phone,
          workStatus: 'COMPLETED'
        })
          .sort({ completedAt: -1, acceptedAt: -1 })
          .limit(50)
          .lean();
      }

      return res.json({
        success: true,
        data: shifts.map((s) => {
          const {
            startOtp,
            endOtpHash,
            endOtpCode,
            ...safe
          } = s;
          const workStatus = s.workStatus || 'NONE';
          return {
            ...safe,
            id: String(s._id),
            photo: s.outletPhoto || s.logoUrl || '',
            logoUrl: s.logoUrl || s.outletPhoto || '',
            workStatus,
            doerArrivedAt: s.doerArrivedAt || null,
            workStartedAt: s.workStartedAt || null,
            completedAt: s.completedAt || null,
            paymentStatus: s.paymentStatus || 'NONE',
            paymentMethod: s.paymentMethod || '',
            // Start OTP only from /arrive — never list end OTP to worker
            canCheckIn:
              !!s.acceptedBy &&
              workStatus !== 'IN_PROGRESS' &&
              workStatus !== 'COMPLETION_PENDING' &&
              workStatus !== 'COMPLETED' &&
              ['LIVE', 'SCHEDULED', 'FILLED'].includes(s.status),
            canRequestCheckout: workStatus === 'IN_PROGRESS',
            canEnterEndOtp: workStatus === 'COMPLETION_PENDING',
            canSelectPayment:
              workStatus === 'COMPLETED' && (s.paymentStatus || 'NONE') !== 'CONFIRMED',
            endOtpExpires: workStatus === 'COMPLETION_PENDING' ? s.endOtpExpires : null
          };
        })
      });
    } catch (err) {
      console.error('getMyAcceptedShifts error:', err);
      return res.status(500).json({ success: false, message: 'Server error', data: [] });
    }
  },

  /**
   * GET /api/users/admin/doer-monitor
   * Monitor boons accepted vs completed vs missed/cancelled per doer, plus ban status.
   */
  async getDoerMonitor(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline', data: [] });
      }
      const [users, shifts] = await Promise.all([
        User.find({ role: 'worker' })
          .select('phone name verified kycStatus skillEvaluation banType banUntil banReason bannedAt createdAt')
          .lean(),
        Shift.find({
          $or: [
            { acceptedBy: { $nin: [null, ''] } },
            { 'acceptedWorkers.0': { $exists: true } },
            { 'cancelledByPhones.0': { $exists: true } }
          ]
        })
          .select('acceptedBy acceptedWorkers cancelledByPhones workStatus status brand role date startTime pay')
          .lean()
      ]);

      const statsByPhone = {};
      const ensure = (p) => {
        const clean = normalizePhone(p);
        if (clean.length !== 10) return null;
        if (!statsByPhone[clean]) {
          statsByPhone[clean] = {
            accepted: 0,
            completed: 0,
            inProgress: 0,
            missed: 0,
            cancelled: 0
          };
        }
        return statsByPhone[clean];
      };

      for (const s of shifts) {
        const workStatus = s.workStatus || 'NONE';
        const seen = new Set();
        const addWorker = (p) => {
          const clean = normalizePhone(p);
          if (clean.length !== 10 || seen.has(clean)) return;
          seen.add(clean);
          const st = ensure(clean);
          if (!st) return;
          st.accepted += 1;
          if (workStatus === 'COMPLETED') st.completed += 1;
          else if (workStatus === 'IN_PROGRESS' || workStatus === 'COMPLETION_PENDING') st.inProgress += 1;
          else st.missed += 1;
        };
        if (s.acceptedBy) addWorker(s.acceptedBy);
        if (Array.isArray(s.acceptedWorkers)) {
          s.acceptedWorkers.forEach((w) => addWorker(w && w.phone));
        }
        if (Array.isArray(s.cancelledByPhones)) {
          s.cancelledByPhones.forEach((p) => {
            const clean = normalizePhone(p);
            const st = ensure(clean);
            if (st) {
              st.cancelled += 1;
              if (!seen.has(clean)) st.accepted += 1;
            }
          });
        }
      }

      const now = Date.now();
      const rows = users.map((u) => {
        const phone = normalizePhone(u.phone);
        const st = statsByPhone[phone] || {
          accepted: 0,
          completed: 0,
          inProgress: 0,
          missed: 0,
          cancelled: 0
        };
        const notDone = st.missed + st.cancelled;
        const completionRate = st.accepted > 0 ? Math.round((st.completed / st.accepted) * 100) : 100;
        let activeBanType = u.banType || 'NONE';
        if (activeBanType === 'TEMPORARY' && u.banUntil && new Date(u.banUntil).getTime() <= now) {
          activeBanType = 'NONE';
        }
        return {
          phone,
          name: u.name || 'Worker',
          verified: !!u.verified,
          grade: (u.skillEvaluation && u.skillEvaluation.grade) || '',
          score: (u.skillEvaluation && (u.skillEvaluation.score || u.skillEvaluation.totalScore)) || null,
          acceptedCount: st.accepted,
          completedCount: st.completed,
          inProgressCount: st.inProgress,
          missedCount: st.missed,
          cancelledCount: st.cancelled,
          notDoneCount: notDone,
          completionRate,
          banType: activeBanType,
          banUntil: activeBanType === 'TEMPORARY' ? u.banUntil : null,
          banReason: activeBanType !== 'NONE' ? (u.banReason || '') : '',
          bannedAt: activeBanType !== 'NONE' ? u.bannedAt : null
        };
      });

      // Sort: most missed/not-done first, then most accepted
      rows.sort((a, b) => {
        if (b.notDoneCount !== a.notDoneCount) return b.notDoneCount - a.notDoneCount;
        if (b.acceptedCount !== a.acceptedCount) return b.acceptedCount - a.acceptedCount;
        return a.name.localeCompare(b.name);
      });

      return res.json({ success: true, data: rows });
    } catch (err) {
      console.error('getDoerMonitor error:', err);
      return res.status(500).json({ success: false, message: 'Server error loading doer monitor', data: [] });
    }
  },

  /**
   * POST /api/users/admin/:phone/ban
   * Body: { banType: 'TEMPORARY' | 'PERMANENT' | 'NONE', durationDays?: number, reason?: string }
   */
  async setUserBan(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const phone = normalizePhone(req.params.phone || (req.body && req.body.phone));
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid 10-digit phone required' });
      }
      const user = await User.findOne({ phone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const rawType = String((req.body && req.body.banType) || 'NONE').toUpperCase();
      const reason = String((req.body && req.body.reason) || '').trim().slice(0, 200);

      if (rawType === 'TEMPORARY') {
        const days = Math.max(1, Math.min(365, Math.round(Number(req.body && req.body.durationDays) || 3)));
        user.banType = 'TEMPORARY';
        user.banUntil = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
        user.banReason = reason || `Temporary ${days}-day ban for missed boons`;
        user.bannedAt = new Date();
        await user.save();
        return res.json({
          success: true,
          message: `Temporarily banned ${user.name || phone} for ${days} day${days === 1 ? '' : 's'}`,
          data: {
            phone,
            banType: user.banType,
            banUntil: user.banUntil,
            banReason: user.banReason
          }
        });
      }

      if (rawType === 'PERMANENT') {
        user.banType = 'PERMANENT';
        user.banUntil = null;
        user.banReason = reason || 'Permanently banned by admin for repeated no-shows';
        user.bannedAt = new Date();
        await user.save();
        return res.json({
          success: true,
          message: `Permanently banned ${user.name || phone}`,
          data: {
            phone,
            banType: user.banType,
            banUntil: null,
            banReason: user.banReason
          }
        });
      }

      // Unban / Remove ban
      user.banType = 'NONE';
      user.banUntil = null;
      user.banReason = '';
      user.bannedAt = null;
      await user.save();
      return res.json({
        success: true,
        message: `Removed ban for ${user.name || phone}`,
        data: {
          phone,
          banType: 'NONE',
          banUntil: null,
          banReason: ''
        }
      });
    } catch (err) {
      console.error('setUserBan error:', err);
      return res.status(500).json({ success: false, message: 'Server error updating ban status' });
    }
  },

  /**
   * POST /api/users/wallet/share-pay-link
   * Create a Cashfree payment link so a friend can clear outstanding.
   * Body: { side?: 'doer' | 'poster' }
   */
  async createSharePayLink(req, res) {
    try {
      const phone = resolvePhone(req);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      if (!isPgConfigured()) {
        return res.status(503).json({
          success: false,
          code: 'PG_NOT_CONFIGURED',
          message: 'Cashfree Payment Gateway keys are missing.'
        });
      }

      const user = await User.findOne({ phone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      const sideRaw = String((req.body && req.body.side) || 'doer').toLowerCase();
      const side = sideRaw === 'poster' ? 'poster' : 'doer';
      const due =
        side === 'poster'
          ? Number(user.posterPenaltyPending) || 0
          : Number(user.taskFeePending) || 0;

      if (!(due > 0)) {
        return res.status(400).json({
          success: false,
          code: 'NOTHING_DUE',
          message: 'Nothing outstanding to share'
        });
      }

      // Reuse an ACTIVE unused link for the same amount/side (avoid spam)
      user.pendingSharePays = user.pendingSharePays || [];
      const existing = user.pendingSharePays.find(
        (r) =>
          r.status === 'PENDING' &&
          r.side === side &&
          Number(r.amount) === due &&
          r.linkUrl
      );
      if (existing && existing.linkUrl) {
        const origin = getPublicApiOrigin(req) || 'https://api.frenvi.co';
        const frenviPayUrl = `${origin}/api/pay/${encodeURIComponent(existing.linkId)}`;
        const shareText =
          `Hey! 😊\n\nI'm clearing my outstanding balance on Frenvi (₹${due}).\n\n` +
          `Tap this link to pay for me — it clears my Frenvi Payments so I can post / work again:\n\n` +
          `${frenviPayUrl}`;
        return res.json({
          success: true,
          message: 'Share this pay link',
          data: {
            linkId: existing.linkId,
            linkUrl: existing.linkUrl,
            frenviPayUrl,
            amount: due,
            side,
            shareText,
            reused: true
          }
        });
      }

      const origin = getPublicApiOrigin(req) || 'https://api.frenvi.co';
      const notifyUrl = `${origin}/api/payments/webhooks/cashfree-pg`;
      const returnUrl = `${origin}/api/pay/thanks?link_id={link_id}`;

      let kind = 'link';
      let linkId = '';
      let linkUrl = '';
      let paymentSessionId = '';
      let mode = getPgMode();

      const created = await createPaymentLink({
        phone,
        amount: due,
        customerName: user.name || 'Frenvi User',
        purpose: `Frenvi outstanding · ${side} · ₹${due}`,
        returnUrl,
        notifyUrl,
        notes: {
          phone,
          side,
          purpose: 'outstanding'
        }
      });

      if (created.success && created.linkUrl) {
        kind = 'link';
        linkId = created.linkId;
        linkUrl = created.linkUrl;
        mode = created.mode || mode;
      } else {
        // Payment Links product not enabled → fallback to normal PG order + hosted checkout page
        console.warn(
          `💳 [SHARE-PAY] Payment Link failed (${created.message || 'unknown'}) — falling back to PG order checkout`
        );
        const orderReturn = `${origin}/api/pay/thanks?link_id={order_id}`;
        const order = await createTopupOrder({
          phone,
          amount: due,
          customerName: user.name || 'Frenvi User',
          returnUrl: orderReturn
        });
        if (!order.success || !order.paymentSessionId) {
          return res.status(400).json({
            success: false,
            code: created.cashfree && created.cashfree.code === 'PaymentLink_link_creation_api_failed'
              ? 'PAYMENT_LINKS_NOT_ENABLED'
              : 'LINK_CREATE_FAILED',
            message:
              order.message ||
              created.message ||
              'Could not create pay link. Ask Cashfree to enable Payment Links, or check PG keys.',
            cashfree: order.cashfree || created.cashfree || null,
            help:
              'Email care@cashfree.com to enable Payment Links (link_creation_api). Until then we use hosted PG checkout.'
          });
        }
        kind = 'order';
        linkId = order.orderId;
        paymentSessionId = order.paymentSessionId;
        linkUrl = `${origin}/api/pay/${encodeURIComponent(linkId)}`;
        mode = order.mode || mode;

        user.pendingTopups = user.pendingTopups || [];
        user.pendingTopups.unshift({
          orderId: order.orderId,
          amount: due,
          status: 'PENDING',
          createdAt: new Date(),
          paidAt: null
        });
        user.pendingTopups = user.pendingTopups.slice(0, 20);
      }

      user.pendingSharePays.unshift({
        linkId,
        amount: due,
        amountPaid: 0,
        linkUrl,
        paymentSessionId: paymentSessionId || '',
        kind,
        side,
        status: 'PENDING',
        createdAt: new Date(),
        paidAt: null
      });
      user.pendingSharePays = user.pendingSharePays.slice(0, 20);
      await user.save();

      const frenviPayUrl = `${origin}/api/pay/${encodeURIComponent(linkId)}`;
      const shareText =
        `Hey! 😊\n\nI'm clearing my outstanding balance on Frenvi (₹${due}).\n\n` +
        `Tap this link to pay for me — it clears my Frenvi Payments so I can post / work again:\n\n` +
        `${frenviPayUrl}`;

      console.log(
        `💳 [SHARE-PAY] created phone=${phone} id=${linkId} kind=${kind} amount=₹${due} side=${side}`
      );

      return res.json({
        success: true,
        message: 'Share this pay link',
        data: {
          linkId,
          linkUrl: linkUrl || frenviPayUrl,
          frenviPayUrl,
          amount: due,
          side,
          kind,
          shareText,
          mode
        }
      });
    } catch (err) {
      console.error('createSharePayLink error:', err);
      return res.status(500).json({
        success: false,
        message: err.message || 'Server error creating pay link'
      });
    }
  },

  /**
   * GET /api/pay/:linkId — redirect to Cashfree link OR hosted PG checkout page
   */
  async openSharePay(req, res) {
    try {
      const linkId = String(req.params.linkId || '').trim();
      if (!linkId) {
        return res.status(400).send('Missing payment link');
      }

      let linkUrl = '';
      let status = '';
      let row = null;
      let ownerPhone = '';

      if (isConnected()) {
        const user = await User.findOne({ 'pendingSharePays.linkId': linkId });
        row = user && (user.pendingSharePays || []).find((r) => r.linkId === linkId);
        if (user) ownerPhone = user.phone || '';
        if (row) {
          linkUrl = row.linkUrl || '';
          status = row.status || '';
          if (row.status === 'PAID') {
            return res.redirect(302, `/api/pay/thanks?link_id=${encodeURIComponent(linkId)}&paid=1`);
          }
          // Order-based fallback: serve Cashfree.js checkout page
          if (row.kind === 'order' && row.paymentSessionId) {
            const mode = getPgMode() === 'production' ? 'production' : 'sandbox';
            const amount = Number(row.amount) || 0;
            const thanks = `/api/pay/thanks?link_id=${encodeURIComponent(linkId)}`;
            return res
              .status(200)
              .type('html')
              .send(`<!doctype html>
<html><head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pay Frenvi · ₹${amount}</title>
<script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script>
</head>
<body style="font-family:system-ui,sans-serif;padding:28px;max-width:420px;margin:40px auto;color:#0F172A">
  <div style="font-size:12px;font-weight:800;color:#DC2626;letter-spacing:1px;text-transform:uppercase">Frenvi Payments</div>
  <h1 style="font-size:22px;margin:8px 0 8px">Pay ₹${amount}</h1>
  <p style="color:#64748B;line-height:1.45;margin:0 0 20px">You're clearing a friend's outstanding Frenvi balance so they can post / work again.</p>
  <button id="payBtn" style="width:100%;padding:14px;border:0;border-radius:12px;background:#DC2626;color:#fff;font-weight:800;font-size:16px">Pay now</button>
  <p id="err" style="color:#DC2626;margin-top:14px;display:none"></p>
<script>
(function(){
  var btn=document.getElementById('payBtn');
  var err=document.getElementById('err');
  var cashfree=Cashfree({mode:${JSON.stringify(mode)}});
  btn.onclick=function(){
    btn.disabled=true; btn.textContent='Opening Cashfree…';
    cashfree.checkout({paymentSessionId:${JSON.stringify(row.paymentSessionId)},redirectTarget:'_self'})
      .then(function(result){
        if(result && result.error){
          err.style.display='block';
          err.textContent=result.error.message||'Payment cancelled';
          btn.disabled=false; btn.textContent='Pay now';
          return;
        }
        // Only a real payment result goes to the thanks page. With redirectTarget _self the SDK
        // resolves while the browser is still navigating to Cashfree — do NOT bounce back to
        // "thanks" then (that made checkout open and instantly close).
        if(result && result.paymentDetails){
          window.location.href=${JSON.stringify(thanks)};
          return;
        }
        btn.textContent='Opening Cashfree…';
        setTimeout(function(){
          // Still on this page after a few seconds → checkout did not open; let the user retry
          btn.disabled=false; btn.textContent='Pay now';
          err.style.display='block';
          err.textContent='Checkout did not open. Tap Pay now to try again, or open this link in Chrome.';
        }, 6000);
      })
      .catch(function(e){
        err.style.display='block';
        err.textContent=(e&&e.message)||'Could not open checkout';
        btn.disabled=false; btn.textContent='Pay now';
      });
  };
})();
</script>
</body></html>`);
          }
        }
      }

      if ((!linkUrl || row && row.kind === 'link') && isPgConfigured() && !(row && row.kind === 'order')) {
        const fetched = await getPaymentLink(linkId);
        if (fetched.success) {
          linkUrl = fetched.linkUrl || linkUrl;
          status = fetched.linkStatus || status;
          if (String(status).toUpperCase() === 'PAID') {
            await applySharePaySettlement({
              linkId,
              amountPaid: fetched.linkAmountPaid || fetched.linkAmount,
              phoneHint:
                (fetched.raw && fetched.raw.link_notes && fetched.raw.link_notes.phone) ||
                ownerPhone
            });
            return res.redirect(302, `/api/pay/thanks?link_id=${encodeURIComponent(linkId)}&paid=1`);
          }
        }
      }

      if (!linkUrl || (row && row.kind === 'order')) {
        return res
          .status(404)
          .send(
            '<!doctype html><html><body style="font-family:sans-serif;padding:24px"><h2>Link not found</h2><p>This Frenvi pay link is missing or expired.</p></body></html>'
          );
      }

      return res.redirect(302, linkUrl);
    } catch (err) {
      console.error('openSharePay error:', err);
      return res.status(500).send('Could not open pay link');
    }
  },

  /**
   * GET /api/pay/thanks — post-payment landing
   */
  async sharePayThanks(req, res) {
    const linkId = String(req.query.link_id || req.query.linkId || req.query.order_id || '').trim();
    // NOTE: never trust ?paid=1 — a cancelled checkout can land here too. Only a verified
    // PAID status (our DB row or Cashfree) counts as "Payment received".
    let paid = false;
    let cancelled = false;

    if (linkId && isConnected()) {
      try {
        const user = await User.findOne({ 'pendingSharePays.linkId': linkId });
        const row = user && (user.pendingSharePays || []).find((r) => r.linkId === linkId);
        if (row && row.status === 'PAID') {
          paid = true;
        } else if (row && row.kind === 'order' && isPgConfigured()) {
          const order = await getOrder(linkId);
          const st = String((order && order.orderStatus) || '').toUpperCase();
          if (order.success && ['PAID', 'SUCCESS'].includes(st)) {
            await applySharePaySettlement({
              linkId,
              amountPaid: order.orderAmount || row.amount,
              phoneHint: user.phone,
              sideHint: row.side
            });
            paid = true;
          } else if (['EXPIRED', 'CANCELLED', 'CANCELED', 'FAILED', 'TERMINATED'].includes(st)) {
            cancelled = true;
          }
        } else if (isPgConfigured()) {
          const fetched = await getPaymentLink(linkId);
          const st = String((fetched && fetched.linkStatus) || '').toUpperCase();
          if (fetched.success && st === 'PAID') {
            await applySharePaySettlement({
              linkId,
              amountPaid: fetched.linkAmountPaid || fetched.linkAmount,
              phoneHint:
                (fetched.raw && fetched.raw.link_notes && fetched.raw.link_notes.phone) ||
                (user && user.phone)
            });
            paid = true;
          } else if (['EXPIRED', 'CANCELLED', 'CANCELED'].includes(st)) {
            cancelled = true;
          }
        }
      } catch (e) {
        console.warn('sharePayThanks settle:', e.message);
      }
    }

    const retryUrl = linkId ? `/api/pay/${encodeURIComponent(linkId)}` : 'https://frenvi.co/';
    const title = paid ? 'Payment received' : cancelled ? 'Payment cancelled' : 'Payment not completed';
    const accent = paid ? '#16A34A' : '#DC2626';
    const body = paid
      ? 'Your payment was received. The Frenvi outstanding balance is cleared — they can post / accept again.'
      : 'No money was taken and the outstanding balance is unchanged. You can try again whenever you are ready.';
    const action = paid
      ? ''
      : `<p style="margin-top:20px"><a href="${retryUrl}" style="display:inline-block;padding:12px 22px;border-radius:12px;background:#DC2626;color:#fff;font-weight:800;text-decoration:none">Try again</a></p>`;
    return res
      .status(200)
      .type('html')
      .send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Frenvi Pay</title></head>
<body style="font-family:system-ui,sans-serif;padding:28px;max-width:420px;margin:40px auto;color:#0F172A">
  <div style="font-size:13px;font-weight:800;color:${accent};letter-spacing:1px;text-transform:uppercase">Frenvi Payments</div>
  <h1 style="font-size:22px;margin:8px 0 12px">${title}</h1>
  <p style="color:#475569;line-height:1.5">${body}</p>
  ${action}
  <p style="margin-top:24px"><a href="https://frenvi.co/" style="color:#DC2626;font-weight:700">frenvi.co</a></p>
</body></html>`);
  },

  /**
   * POST /api/payments/webhooks/cashfree-pg
   * PAYMENT_LINK_EVENT + success payment (order fallback share-pay).
   */
  async cashfreePgWebhook(req, res) {
    try {
      const rawBody =
        typeof req.rawBody === 'string'
          ? req.rawBody
          : Buffer.isBuffer(req.rawBody)
            ? req.rawBody.toString('utf8')
            : JSON.stringify(req.body || {});
      const signature = req.headers['x-webhook-signature'];
      const timestamp = req.headers['x-webhook-timestamp'];

      if (!verifyPgWebhookSignature(rawBody, timestamp, signature)) {
        console.warn('💳 [PG-WH] Invalid signature');
        return res.status(401).json({ success: false, message: 'Invalid signature' });
      }

      const eventType = String((req.body && (req.body.type || req.body.event_type)) || '');
      const data = (req.body && req.body.data) || {};

      console.log(
        `💳 [PG-WH] event=${eventType} link_id=${data.link_id || ''} order_id=${
          (data.order && data.order.order_id) || data.order_id || ''
        } status=${data.link_status || (data.payment && data.payment.payment_status) || ''}`
      );

      if (
        eventType === 'PAYMENT_LINK_EVENT' &&
        String(data.link_status || '').toUpperCase() === 'PAID'
      ) {
        const notes = data.link_notes || {};
        await applySharePaySettlement({
          linkId: data.link_id,
          amountPaid: data.link_amount_paid || data.link_amount,
          phoneHint: notes.phone,
          sideHint: notes.side
        });
      }

      // Dashboard "success payment" — settle order-based share-pay
      const orderId =
        (data.order && data.order.order_id) ||
        data.order_id ||
        (data.payment && data.payment.order_id) ||
        '';
      const payStatus = String(
        (data.payment && (data.payment.payment_status || data.payment.tx_status)) ||
          data.payment_status ||
          ''
      ).toUpperCase();
      if (
        orderId &&
        (eventType === 'PAYMENT_SUCCESS_WEBHOOK' ||
          eventType.toLowerCase().includes('success') ||
          payStatus === 'SUCCESS' ||
          payStatus === 'PAID')
      ) {
        const amount =
          (data.payment && (data.payment.payment_amount || data.payment.order_amount)) ||
          (data.order && data.order.order_amount) ||
          0;
        await applySharePaySettlement({
          linkId: orderId,
          amountPaid: amount
        });
      }

      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('cashfreePgWebhook error:', err);
      return res.status(200).json({ success: false, message: err.message || 'error' });
    }
  }
};

module.exports = userDataController;
