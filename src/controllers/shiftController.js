const crypto = require('crypto');
const Shift = require('../models/Shift');
const User = require('../models/User');
const Report = require('../models/Report');
const realtimeBus = require('../services/realtimeBus');
const fcmService = require('../services/fcmService');

function pushFcm(user, notif) {
  if (!user || !notif) return;
  fcmService.sendToUser(user, notif).catch((e) => {
    console.warn('⚠️ [FCM] send failed:', e && e.message);
  });
}

function broadcastShiftEvent(shift, eventType, extraPhones = [], refreshGlobal = false) {
  try {
    const phones = [];
    if (shift && shift.posterPhone) phones.push(shift.posterPhone);
    if (shift && shift.acceptedBy) phones.push(shift.acceptedBy);
    if (shift && Array.isArray(shift.acceptedWorkers)) {
      shift.acceptedWorkers.forEach((w) => {
        if (w && w.phone) phones.push(w.phone);
      });
    }
    (Array.isArray(extraPhones) ? extraPhones : [extraPhones]).forEach((p) => {
      if (p) phones.push(p);
    });
    const payload = {
      shiftId: shift ? String(shift._id || shift.id || '') : '',
      eventType: String(eventType || 'updated'),
      status: shift ? shift.status : '',
      workStatus: shift ? shift.workStatus : '',
      ts: Date.now()
    };
    realtimeBus.emitToPhones(phones, 'shift:updated', payload);
    if (refreshGlobal) {
      realtimeBus.emitShiftsRefresh(payload);
    }
  } catch (_) {}
}
const { isConnected } = require('../config/db');
const { expandDesignationIds, equivalentDesignationIds } = require('../utils/designationEquivalence');
const { isConfirmedUnderage, MINOR_MESSAGE } = require('../utils/ageFromDob');
const { indiaLocationError } = require('../utils/geoIndia');
const {
  uploadOutletPhoto,
  resolveShiftImage,
  logoPublicId,
  deliveryUrl,
  isConfigured: isCloudinaryConfigured
} = require('../services/cloudinaryMedia');
const { sendBoonAccepted } = require('../services/smsService');
const pricingService = require('../services/pricingService');

/** Poster free-cancel window ends 30 minutes before start; after that → ₹50 outstanding */
const POSTER_CANCEL_GRACE_MS = 30 * 60 * 1000;
const POSTER_LATE_CANCEL_FEE = 50;

/** Shift times are entered in IST; the server may run in UTC, so never use server-local Date parts. */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istYmdFromMs(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function shiftStartMsFromDoc(shift) {
  try {
    let ymd = null;
    const iso = String(shift.shiftDateIso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) {
      ymd = { y: +iso[1], m: +iso[2], d: +iso[3] };
    } else if (shift.scheduledFor) {
      ymd = istYmdFromMs(new Date(shift.scheduledFor).getTime());
    } else if (shift.date) {
      const raw = String(shift.date).trim();
      if (/^today$/i.test(raw)) {
        ymd = istYmdFromMs(Date.now());
      } else if (/^tomorrow$/i.test(raw)) {
        ymd = istYmdFromMs(Date.now() + 24 * 60 * 60 * 1000);
      } else {
        const parsed = Date.parse(raw + ' 12:00:00 GMT+0530');
        const parsed2 = Number.isNaN(parsed) ? Date.parse(raw) : parsed;
        if (!Number.isNaN(parsed2)) ymd = istYmdFromMs(parsed2);
      }
    }
    if (!ymd) return null;
    const tm = String(shift.startTime || '')
      .trim()
      .match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (!tm) return null;
    let hh = parseInt(tm[1], 10);
    const mm = parseInt(tm[2], 10) || 0;
    const ap = (tm[3] || '').toUpperCase();
    if (ap === 'PM' && hh < 12) hh += 12;
    if (ap === 'AM' && hh === 12) hh = 0;
    return Date.UTC(ymd.y, ymd.m - 1, ymd.d, hh, mm, 0, 0) - IST_OFFSET_MS;
  } catch (_) {
    return null;
  }
}
const END_OTP_TTL_MS = Math.max(
  5 * 60 * 1000,
  Math.min(10 * 60 * 1000, Number(process.env.END_OTP_TTL_MS) || 8 * 60 * 1000)
);

function hashEndOtp(otp, shiftId) {
  const secret = process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || 'frenvi-end-otp';
  return crypto
    .createHmac('sha256', String(secret))
    .update(String(otp) + ':' + String(shiftId))
    .digest('hex');
}

function makeEndOtp() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function isAssignedWorker(shift, phone) {
  const p = normalizePhone(phone);
  if (!p) return false;
  if (normalizePhone(shift.acceptedBy) === p) return true;
  const workers = Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers : [];
  return workers.some((w) => normalizePhone(w.phone) === p);
}

const SEED_SHIFTS = [
  {
    brand: 'Burger King',
    role: 'Counter & Kitchen Crew',
    industryId: 'food-hospitality',
    industryTitle: 'Food & Hospitality',
    designationId: 'counter-service-store-care-associate',
    categoryIds: ['counter-service'],
    categories: [{ id: 'counter-service', name: 'Counter Service', desc: 'Take orders and serve' }],
    category: 'dining',
    location: 'Moula Ali Bypass, Hyderabad',
    lat: 17.4702,
    lng: 78.5578,
    pay: 301,
    durationHours: 5,
    startTime: '3:00 PM',
    endTime: '8:00 PM',
    date: 'Today',
    distanceKm: 1.2,
    logoUrl: deliveryUrl(logoPublicId('burger_king'), 'f_auto,q_auto,c_fill,w_240,h_240'),
    rating: '4.8 ★',
    verifiedOnly: true,
    minScoreRequired: 30,
    posterPhone: 'system',
    posterName: 'FRENVI',
    status: 'LIVE',
    active: true
  },
  {
    brand: 'WOW Momos',
    role: 'Momos Stall Helper',
    industryId: 'food-hospitality',
    industryTitle: 'Food & Hospitality',
    designationId: 'momos-stall-helper',
    categoryIds: ['stall-support'],
    categories: [{ id: 'stall-support', name: 'Stall Support', desc: 'Prep and serve momos' }],
    category: 'dining',
    location: 'West Marredpally, Hyd',
    lat: 17.4496,
    lng: 78.5084,
    pay: 212,
    durationHours: 3,
    startTime: '6:00 PM',
    endTime: '9:00 PM',
    date: 'Today',
    distanceKm: 2.8,
    logoUrl: deliveryUrl(logoPublicId('wow_momos'), 'f_auto,q_auto,c_fill,w_240,h_240'),
    rating: '4.7 ★',
    verifiedOnly: true,
    minScoreRequired: 30,
    posterPhone: 'system',
    posterName: 'FRENVI',
    status: 'LIVE',
    active: true
  }
];

function industryToLegacyCategory(industryId) {
  const map = {
    'food-hospitality': 'dining',
    'retail-shopping': 'retail',
    'events-experiences': 'events',
    'marketing-brand-promotions': 'marketing',
    'photography-media': 'media'
  };
  return map[industryId] || 'dining';
}

/** DigiLocker gender → 'male' | 'female' | '' */
function normalizeGender(raw) {
  const g = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!g) return '';
  if (g === 'm' || g === 'male' || g === 'man' || g === 'boy' || g.startsWith('male')) return 'male';
  if (g === 'f' || g === 'female' || g === 'woman' || g === 'girl' || g.startsWith('female')) {
    return 'female';
  }
  return '';
}

/** "3:00 PM" / "15:00" → minutes from midnight, or null */
function timeLabelToMinutes(label) {
  const raw = String(label || '').trim();
  if (!raw) return null;
  const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (ampm) {
    let h = parseInt(ampm[1], 10);
    const m = parseInt(ampm[2], 10);
    const ap = ampm[3].toUpperCase();
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    if (ap === 'PM' && h !== 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  }
  const hm = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const m = parseInt(hm[2], 10);
    if (!Number.isFinite(h) || !Number.isFinite(m) || h > 23 || m > 59) return null;
    return h * 60 + m;
  }
  return null;
}

/**
 * Gender work windows (same-day shifts only):
 *  male   → start ≥ 4:00 AM and end ≤ 11:00 PM
 *  female → start ≥ 6:00 AM and end ≤ 7:00 PM
 * Unknown gender → show all.
 */
function shiftFitsGenderWindow(startTime, endTime, gender) {
  const g = normalizeGender(gender);
  if (!g) return true;
  const start = timeLabelToMinutes(startTime);
  const end = timeLabelToMinutes(endTime);
  if (start == null || end == null) return true;
  if (end <= start) return false; // overnight / invalid for these windows
  if (g === 'female') return start >= 6 * 60 && end <= 19 * 60;
  if (g === 'male') return start >= 4 * 60 && end <= 23 * 60;
  return true;
}

/** Longest allowed boon (work span). Keep in sync with the app's post-shift.js and Shift model. */
const MAX_BOON_HOURS = 9;

/** Minimum lead time before a same-day start (minutes). Keep in sync with post-shift.js. */
const POST_LEAD_MINS = 15;

/** Posters may only publish shifts inside 4:00 AM–10:00 PM, and not sooner than +15 min for today (IST). */
const SAME_DAY_MSG = 'Jobs must start and finish on the same day. Please select a shorter duration.';

/**
 * Hours for a posting. Always derived from the real start/end window so the price can never
 * drift from the scheduled time (clients may not send, or may send a stale, durationHours).
 */
function scheduledHoursFromTimes(startTime, endTime) {
  const a = timeLabelToMinutes(startTime);
  const b = timeLabelToMinutes(endTime);
  if (a == null || b == null || b <= a) return null;
  return (b - a) / 60;
}

/**
 * SAME-DAY RULE: a boon starts and ends on the one selected IST calendar date.
 * `extra` = { durationHours, shiftEndDateIso } (both optional).
 */
function postingWindowError(startTime, endTime, shiftDateIso, dateLabel, extra) {
  const start = timeLabelToMinutes(startTime);
  const end = timeLabelToMinutes(endTime);
  if (start == null || end == null) return 'Enter a valid start and end time';

  // An end date that differs from the start date is never allowed (no overnight jobs)
  const startIsoDay = String(shiftDateIso || '').trim().slice(0, 10);
  const endIsoDay = String((extra && extra.shiftEndDateIso) || '').trim().slice(0, 10);
  if (endIsoDay && startIsoDay && endIsoDay !== startIsoDay) return SAME_DAY_MSG;

  // A clock time earlier than the start can only mean "tomorrow" → block it
  if (end < start) return SAME_DAY_MSG;
  if (end === start) return 'End time must be later than start time';

  // start + duration must not reach midnight
  const durRaw = extra && extra.durationHours;
  if (durRaw != null && durRaw !== '') {
    const dur = Number(durRaw);
    if (!Number.isFinite(dur) || dur <= 0) return 'Duration must be greater than zero';
    if (start + dur * 60 >= 24 * 60) return SAME_DAY_MSG;
    if (Math.abs(end - start - dur * 60) > 0.5) {
      return 'Duration does not match the start and end time. Please re-select the duration.';
    }
  }

  if (start < 4 * 60 || end > 22 * 60) {
    return 'Shifts can only be posted between 4:00 AM and 10:00 PM';
  }
  if ((end - start) % 60 !== 0) {
    return 'Duration must be in whole hours (e.g. 4:30 PM – 5:30 PM).';
  }
  if (end - start < 60) {
    return 'Minimum 1 hour work required to post a boon (e.g., 4:30 PM – 5:30 PM)';
  }
  if (end - start > MAX_BOON_HOURS * 60) {
    return `Maximum ${MAX_BOON_HOURS} hours per boon. Pick an end time within ${MAX_BOON_HOURS} hours of the start time.`;
  }
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayIso = istNow.toISOString().slice(0, 10);
  const iso = String(shiftDateIso || '').trim().slice(0, 10);
  const isToday = iso ? iso === todayIso : (!dateLabel || /^today$/i.test(String(dateLabel).trim()));
  if (isToday) {
    const nowMins = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
    const earliestStart = nowMins + POST_LEAD_MINS;
    if (start < earliestStart) {
      return `Start time must be at least ${POST_LEAD_MINS} minutes from now. Pick a later time.`;
    }
  }
  return null;
}

function genderWindowMessage(gender) {
  const g = normalizeGender(gender);
  if (g === 'female') {
    return 'Female workers can only accept shifts between 6:00 AM and 7:00 PM';
  }
  if (g === 'male') {
    return 'Male workers can only accept shifts between 4:00 AM and 11:00 PM';
  }
  return 'This shift is outside your allowed work hours';
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

/** Distance in meters between two WGS84 points */
function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function startOtpRadiusM() {
  const n = Number(process.env.START_OTP_RADIUS_M || 50);
  return Number.isFinite(n) && n >= 20 ? n : 50;
}

function pushUserNotification(user, notif) {
  if (!user) return;
  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: notif.title,
    body: notif.body || '',
    type: notif.type || 'shift',
    unread: true,
    meta: notif.meta || {},
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);
}

/** Persist assessed designations from a completed Assessment onto the User. */
async function syncUserAssessedDesignations(user, assessment) {
  if (!user || !assessment) return user;
  const ids = Array.isArray(assessment.designationIds) && assessment.designationIds.length
    ? assessment.designationIds.map(String)
    : assessment.designationId
      ? [String(assessment.designationId)]
      : [];
  const titles = Array.isArray(assessment.designationTitles) && assessment.designationTitles.length
    ? assessment.designationTitles.map(String)
    : assessment.designationTitle
      ? [String(assessment.designationTitle)]
      : [];
  if (!ids.length) return user;
  user.assessedDesignationIds = [...new Set(ids.filter(Boolean))];
  user.assessedDesignationTitles = [...new Set(titles.filter(Boolean))];
  user.skillEvaluation = user.skillEvaluation || {};
  user.skillEvaluation.designationId = user.assessedDesignationIds[0] || '';
  user.skillEvaluation.designationTitle = user.assessedDesignationTitles[0] || '';
  return user;
}

/**
 * Charge the doer's platform fee. Called when the work is COMPLETED (not when the boon is accepted).
 * Paid from wallet when there is enough balance, otherwise added to pending dues in Payments.
 */
function chargeDoerPlatformFee(user, shift, info) {
  const fee = Math.max(0, Math.round(Number(info.fee) || 0));
  const pay = Number(info.pay) || 0;
  const posterPaysAmt = Math.round(Number(info.posterPaysAmt) || pay + fee);
  const feePercent = info.feePercent;
  const hours = Number(info.hours) || 0;
  const payoutMeta = {
    shiftId: String(shift._id || ''),
    brand: shift.brand || '',
    role: shift.role || '',
    amount: -fee,
    hours,
    paidAt: new Date(),
    side: 'doer',
    doerPay: pay,
    posterPays: posterPaysAmt,
    frenviFee: fee,
    feePercent,
    designation: String(shift.role || shift.designationTitle || '').trim(),
    startTime: String(shift.startTime || '').trim(),
    endTime: String(shift.endTime || '').trim(),
    shiftDate: String(shift.date || shift.shiftDateIso || '').trim()
  };
  const wallet = Number(user.walletBalance) || 0;
  user.payouts = user.payouts || [];
  let paidFromWallet = 0;
  let addedToPending = 0;
  if (fee <= 0) return { paidFromWallet, addedToPending };
  if (wallet >= fee) {
    user.walletBalance = wallet - fee;
    paidFromWallet = fee;
    user.payouts.unshift({
      ...payoutMeta,
      note: `${feePercent}% platform fee for ${shift.brand || 'task'} (gross ₹${posterPaysAmt}, doer ₹${pay}, ${hours}h)`
    });
  } else {
    user.taskFeePending = (Number(user.taskFeePending) || 0) + fee;
    addedToPending = fee;
    user.payouts.unshift({
      ...payoutMeta,
      note: `${feePercent}% platform fee pending (₹${fee}) for ${shift.brand || 'task'} (gross ₹${posterPaysAmt}, doer ₹${pay}, ${hours}h)`
    });
  }
  return { paidFromWallet, addedToPending };
}

/** Fees already promised on boons accepted but not finished yet (counted toward the pending limit). */
async function reservedDeferredFees(phone, excludeShiftId) {
  try {
    const rows = await Shift.find({
      _id: { $ne: excludeShiftId },
      feeDeferredWorkers: phone,
      feeChargedWorkers: { $ne: phone },
      $or: [{ acceptedBy: phone }, { 'acceptedWorkers.phone': phone }],
      status: { $nin: ['CANCELLED', 'EXPIRED'] },
      workStatus: { $ne: 'COMPLETED' }
    })
      .select('frenviFee')
      .lean();
    return (rows || []).reduce((s, r) => s + (Math.round(Number(r.frenviFee) || 0)), 0);
  } catch (_) {
    return 0;
  }
}
/** Backfill assessed designations if older verified users are missing them. */
async function ensureAssessedDesignations(user) {
  if (!user) return [];
  const existing = Array.isArray(user.assessedDesignationIds)
    ? user.assessedDesignationIds.map(String).filter(Boolean)
    : [];
  if (existing.length) return existing;
  try {
    const Assessment = require('../models/Assessment');
    const a = await Assessment.findOne({
      $or: [{ userPhone: user.phone }, { userId: user._id }],
      status: 'COMPLETED'
    })
      .sort({ createdAt: -1 })
      .lean();
    if (!a) return [];
    await syncUserAssessedDesignations(user, a);
    await user.save();
    return Array.isArray(user.assessedDesignationIds) ? user.assessedDesignationIds : [];
  } catch (e) {
    return [];
  }
}

/**
 * Doer's settings radius vs shift pin.
 * Uses profile lat/lng + workRadiusKm (default 6 km, max 50).
 */
function userWithinWorkRadius(user, shiftLat, shiftLng) {
  const uLat = Number(user && user.lat);
  const uLng = Number(user && user.lng);
  const sLat = Number(shiftLat);
  const sLng = Number(shiftLng);
  if (!Number.isFinite(uLat) || !Number.isFinite(uLng)) {
    return { ok: false, reason: 'NO_USER_LOCATION', distanceKm: null, radiusKm: null };
  }
  if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) {
    return { ok: false, reason: 'NO_SHIFT_LOCATION', distanceKm: null, radiusKm: null };
  }
  const radiusKm = Math.max(1, Math.min(50, Number(user.workRadiusKm) || 6));
  const distanceKm = haversineMeters(uLat, uLng, sLat, sLng) / 1000;
  // tiny epsilon so boundary pins still count
  return {
    ok: distanceKm <= radiusKm + 0.05,
    reason: distanceKm <= radiusKm + 0.05 ? 'OK' : 'OUT_OF_RADIUS',
    distanceKm: Math.round(distanceKm * 10) / 10,
    radiusKm
  };
}

/**
 * Notify verified doers whose assessment matches this boon's designation
 * AND who are within their Settings work radius of the outlet.
 */
async function notifyMatchingDoers(shift, opts = {}) {
  const designationId = String((shift && shift.designationId) || '').trim();
  if (!designationId) return { notified: 0, skippedRadius: 0, skippedNoLocation: 0 };
  const posterPhone = normalizePhone(shift.posterPhone);
  const excludePhone = normalizePhone(opts && opts.excludePhone);
  const boosted = !!(opts && opts.boosted);
  const reopened = !!(opts && opts.reopened);
  const title = boosted
    ? 'Boosted match near you'
    : reopened
      ? 'Shift reopened near you'
      : 'New matching boon nearby';
  const roleLabel = shift.role || shift.designationTitle || 'shift';
  const brandLabel = shift.brand || 'an outlet';
  const shiftLat = Number(shift.lat);
  const shiftLng = Number(shift.lng);

  const query = {
    verified: true,
    assessedDesignationIds: { $in: equivalentDesignationIds(designationId) }
  };
  // Never notify the poster, the doer who just cancelled, doers who cancelled this boon earlier,
  // or doers who already hold it
  const alreadyOnBoon = [
    ...(Array.isArray(shift.cancelledByPhones) ? shift.cancelledByPhones : []),
    ...(Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers.map((w) => w && w.phone) : []),
    shift.acceptedBy
  ].map(normalizePhone);
  const excluded = [...new Set([posterPhone, excludePhone, ...alreadyOnBoon])].filter((p) => p.length === 10);
  if (excluded.length) query.phone = { $nin: excluded };

  const users = await User.find(query).limit(300);
  let notified = 0;
  let skippedRadius = 0;
  let skippedNoLocation = 0;
  const addAmount = Math.max(0, Math.round(Number(opts && opts.addAmount) || 0));

  for (const u of users) {
    try {
      const uPhone = normalizePhone(u.phone);
      // Never notify the poster or the doer who just cancelled
      if (posterPhone.length === 10 && uPhone === posterPhone) continue;
      if (excludePhone.length === 10 && uPhone === excludePhone) continue;
      const geo = userWithinWorkRadius(u, shiftLat, shiftLng);
      if (!geo.ok) {
        if (geo.reason === 'NO_USER_LOCATION' || geo.reason === 'NO_SHIFT_LOCATION') {
          skippedNoLocation += 1;
        } else {
          skippedRadius += 1;
        }
        continue;
      }

      const distLabel =
        geo.distanceKm != null ? `${geo.distanceKm} km away` : 'near you';
      const radiusLabel = geo.radiusKm != null ? `within your ${geo.radiusKm} km radius` : '';
      const doerPay = Math.max(
        0,
        Math.round(Number(shift.pay || shift.doerPay || 0))
      );
      const boostPayNote = addAmount > 0
        ? ` (+₹${addAmount} boost · ₹${doerPay.toLocaleString('en-IN')})`
        : doerPay > 0
          ? ` · ₹${doerPay.toLocaleString('en-IN')}`
          : '';
      const hoursNum = Number(shift.durationHours || shift.hours || 0);
      const hoursLabel = hoursNum > 0
        ? `${hoursNum} hr${hoursNum === 1 ? '' : 's'}`
        : '';
      const body = boosted
        ? `${brandLabel} boosted a ${roleLabel} boon${boostPayNote} (${[distLabel, hoursLabel].filter(Boolean).join(' · ')}${radiusLabel ? ', ' + radiusLabel : ''}). Open Home to accept.`
        : reopened
          ? `${brandLabel}'s ${roleLabel} boon is open again${boostPayNote} (${[distLabel, hoursLabel].filter(Boolean).join(' · ')}${radiusLabel ? ', ' + radiusLabel : ''}). Open Home to accept.`
          : `${brandLabel} posted a ${roleLabel} boon${boostPayNote} (${[distLabel, hoursLabel].filter(Boolean).join(' · ')}${radiusLabel ? ', ' + radiusLabel : ''}). Open Home to apply.`;

      pushUserNotification(u, {
        title,
        body,
        type: 'shift',
        meta: {
          shiftId: String(shift._id || ''),
          posterPhone,
          designationId,
          role: roleLabel,
          brand: brandLabel,
          location: String(shift.location || ''),
          // Integers so Android notification parser never drops pay/distance
          pay: doerPay,
          doerPay,
          boostExtraPay: Math.max(0, Math.round(Number(shift.boostExtraPay || 0))),
          hours: hoursNum,
          startTime: String(shift.startTime || ''),
          endTime: String(shift.endTime || ''),
          isNewBoon: true,
          boosted: !!boosted,
          addAmount: Math.max(0, Math.round(Number(addAmount) || 0)),
          distanceKm: geo.distanceKm != null ? Number(geo.distanceKm) : 0,
          workRadiusKm: geo.radiusKm != null ? Number(geo.radiusKm) : 0
        }
      });
      await u.save();
      pushFcm(u, u.notifications && u.notifications[0]);
      notified += 1;
    } catch (e) { /* continue */ }
  }
  console.log(
    `📣 [MATCH-NOTIFY] shift=${shift._id} desig=${designationId} notified=${notified} outOfRadius=${skippedRadius} noLoc=${skippedNoLocation} boosted=${!!boosted} addAmount=${addAmount}`
  );
  return { notified, skippedRadius, skippedNoLocation };
}

async function notifyPosterBoonLive() {
  // Do not send/show the poster's own posted boon notification (neither in-app nor in notification bar)
  return;
}

/** Compute the exact end timestamp (ms) of a shift in IST (UTC+5:30). */
function getShiftEndMs(shift) {
  if (!shift) return null;
  const endMins = timeLabelToMinutes(shift.endTime);
  if (endMins == null) return null;
  let dateIso = String(shift.shiftDateIso || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
    const raw = String(shift.date || '').trim();
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    if (/^today$/i.test(raw)) {
      dateIso = istNow.toISOString().slice(0, 10);
    } else if (/^tomorrow$/i.test(raw)) {
      dateIso = new Date(istNow.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    } else if (raw) {
      const parsed = Date.parse(raw);
      if (!Number.isNaN(parsed)) {
        dateIso = new Date(parsed + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
      }
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  const [y, m, d] = dateIso.split('-').map(Number);
  const hh = Math.floor(endMins / 60);
  const mm = endMins % 60;
  // Convert IST wall-clock to UTC ms
  return Date.UTC(y, m - 1, d, hh, mm, 0, 0) - 5.5 * 60 * 60 * 1000;
}

/** A boon can only be accepted BEFORE its start time (optional grace via env, minutes). */
const ACCEPT_GRACE_MS = Math.max(0, Number(process.env.BOON_ACCEPT_GRACE_MINUTES) || 0) * 60 * 1000;
function boonHasStarted(shift, nowMs = Date.now()) {
  const startMs = shiftStartMsFromDoc(shift);
  return startMs != null && nowMs >= startMs + ACCEPT_GRACE_MS;
}

async function expireFinishedShifts() {
  try {
    if (!isConnected()) return;
    const now = Date.now();
    const open = await Shift.find({
      status: { $in: ['LIVE', 'SCHEDULED', 'FILLED'] },
      workStatus: { $nin: ['IN_PROGRESS', 'COMPLETION_PENDING', 'COMPLETED'] }
    }).limit(200);
    for (const shift of open) {
      const endMs = getShiftEndMs(shift);
      const noTakers =
        shift.status === 'LIVE' &&
        !shift.acceptedBy &&
        !(Array.isArray(shift.acceptedWorkers) && shift.acceptedWorkers.length);
      const endedNow = endMs != null && now >= endMs;
      const startedUntaken = noTakers && boonHasStarted(shift, now);
      if (endedNow || startedUntaken) {
        shift.status = 'EXPIRED';
        shift.active = false;

        // If accepted doer(s) did not attend (workStatus === 'NONE'), charge 50% no-show penalty once
        const ws = String(shift.workStatus || 'NONE').toUpperCase();
        if (!shift.noShowPenaltyApplied && ws === 'NONE') {
          const phones = new Set();
          const p1 = normalizePhone(shift.acceptedBy);
          if (p1.length === 10) phones.add(p1);
          (Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers : []).forEach((w) => {
            const pw = normalizePhone(w && w.phone);
            if (pw.length === 10) phones.add(pw);
          });
          const penalty = Math.round((Number(shift.pay) || 0) * 0.5);
          if (phones.size > 0 && penalty > 0) {
            for (const wPhone of phones) {
              try {
                const u = await User.findOne({ phone: wPhone });
                if (!u) continue;
                u.taskFeePending = (Number(u.taskFeePending) || 0) + penalty;
                u.walletTransactions = u.walletTransactions || [];
                u.walletTransactions.unshift({
                  type: 'penalty',
                  amount: -penalty,
                  note: `50% no-show penalty for missed boon at ${shift.brand || 'outlet'}`,
                  shiftId: String(shift._id || ''),
                  createdAt: new Date()
                });
                pushUserNotification(u, {
                  title: 'Shift expired — 50% penalty applied',
                  body: `You did not attend ${shift.role || 'your boon'} at ${shift.brand || 'the outlet'}. A 50% no-show penalty of ₹${penalty.toLocaleString('en-IN')} has been added.`,
                  type: 'system',
                  meta: { shiftId: String(shift._id || ''), penalty }
                });
                await u.save();
              } catch (_) {}
            }
            shift.noShowPenaltyApplied = true;
            shift.noShowPenaltyAmount = penalty;
          }
        }

        await shift.save();
        broadcastShiftEvent(shift, 'expired', [], true);
      }
    }
  } catch (e) { /* ignore */ }
}

async function promoteScheduledShifts() {
  try {
    if (!isConnected()) return;
    const due = await Shift.find({
      status: 'SCHEDULED',
      scheduledAt: { $lte: new Date() }
    }).limit(50);
    for (const cand of due) {
      const shift = await Shift.findOneAndUpdate(
        { _id: cand._id, status: 'SCHEDULED' },
        { $set: { status: 'LIVE', active: true } },
        { new: true }
      );
      if (!shift) continue; // another worker already promoted it
      await notifyPosterBoonLive(shift);
      await notifyMatchingDoers(shift);
      broadcastShiftEvent(shift, 'approved', [], true);
    }
    await expireFinishedShifts();
  } catch (e) { /* ignore */ }
}

/** Background tick: scheduled boons go live and finished boons drop off Home without anyone refreshing. */
const SHIFT_TICK_MS = 20 * 1000;
if (!process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0') {
  const tick = setInterval(() => {
    promoteScheduledShifts().catch(() => {});
  }, SHIFT_TICK_MS);
  if (tick && typeof tick.unref === 'function') tick.unref();
}

/** Posters may only publish boons for today or tomorrow (IST). */
function postingDateError(shiftDateIso, dateLabel) {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayIso = istNow.toISOString().slice(0, 10);
  const istTmr = new Date(istNow.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowIso = istTmr.toISOString().slice(0, 10);
  const iso = String(shiftDateIso || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    if (iso !== todayIso && iso !== tomorrowIso) {
      return 'Boons can only be posted for today or tomorrow';
    }
    return null;
  }
  const raw = String(dateLabel || '').trim();
  if (!raw || /^(today|tomorrow)$/i.test(raw)) return null;
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    const parsedIso = new Date(parsed + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (parsedIso !== todayIso && parsedIso !== tomorrowIso) {
      return 'Boons can only be posted for today or tomorrow';
    }
  }
  return null;
}

function validateCreatePayload(body) {
  const errors = [];
  if (!body.brand || String(body.brand).trim().length < 2) errors.push('Business name is required');
  if (!body.role || String(body.role).trim().length < 2) errors.push('Designation / role is required');
  if (!body.industryId) errors.push('Industry is required');
  if (!body.designationId) errors.push('Designation is required');
  if (!body.location || String(body.location).trim().length < 3) errors.push('Location is required');
  if (!body.startTime) errors.push('Start time is required');
  if (!body.endTime) errors.push('End time is required');
  const dateErr = postingDateError(body.shiftDateIso, body.date);
  if (dateErr) errors.push(dateErr);
  if (body.startTime && body.endTime) {
    const windowErr = postingWindowError(body.startTime, body.endTime, body.shiftDateIso, body.date, {
      durationHours: body.durationHours,
      shiftEndDateIso: body.shiftEndDateIso
    });
    if (windowErr) errors.push(windowErr);
  }
  if (body.durationHours != null) {
    const dur = Number(body.durationHours);
    if (!Number.isFinite(dur) || dur <= 0) {
      errors.push('Duration must be greater than zero');
    } else if (dur > MAX_BOON_HOURS) {
      errors.push(`Duration cannot exceed ${MAX_BOON_HOURS} hours`);
    }
  }
  const pay = Number(body.pay);
  if (!Number.isFinite(pay) || pay < 50) errors.push('Pay must be at least ₹50');
  const phone = normalizePhone(body.posterPhone || body.phone);
  if (phone.length !== 10) errors.push('Valid poster phone is required');
  const indiaErr = indiaLocationError(body.lat, body.lng, { required: true });
  if (indiaErr) errors.push(indiaErr);
  return { errors, phone, pay };
}

async function resolvePricingForPost(body, pay) {
  const derivedHours = scheduledHoursFromTimes(body.startTime, body.endTime);
  const durationHours = Math.max(
    1,
    Math.min(MAX_BOON_HOURS, Number(body.durationHours) || (derivedHours != null ? Math.round(derivedHours) : 6))
  );
  const skillLevel = pricingService.normalizeSkill(body.skillLevel || body.skill || 'newbie');
  const quote = await pricingService.quote(durationHours, skillLevel, pay);
  if (Number(pay) < quote.floorPayout) {
    const err = new Error(
      `Pay cannot be below Frenvi floor of ₹${quote.floorPayout} for ${quote.hours}h ${quote.skillLevel}`
    );
    err.code = 'PAY_BELOW_FLOOR';
    err.quote = quote;
    throw err;
  }
  return {
    durationHours,
    skillLevel: quote.skillLevel,
    pay: quote.payout,
    payFloor: quote.floorPayout,
    feePercent: quote.feePercent,
    posterPays: quote.posterPays,
    frenviFee: quote.frenviFee,
    quote
  };
}

/** Amounts for UPI QR / cash collect — poster pays (doer pay + fee), not doer net alone */
async function resolveCheckoutPayAmounts(shift) {
  const doerPay = Math.round(Number(shift.pay) || 0);
  let posterPays = Math.round(Number(shift.posterPays) || 0);
  let fee = Math.round(Number(shift.frenviFee) || 0);
  let feePercent = Number(shift.feePercent) || 0;

  if (!(posterPays > 0) || posterPays < doerPay) {
    try {
      const hoursFromActual = Math.round((Number(shift.actualDurationMinutes) || 0) / 60);
      const hours = Math.max(1, hoursFromActual || Number(shift.durationHours) || 1);
      const quote = await pricingService.quote(
        hours,
        shift.skillLevel || 'newbie',
        doerPay
      );
      posterPays = Math.round(Number(quote.posterPays) || doerPay);
      fee = Math.round(Number(quote.frenviFee) || Math.max(0, posterPays - doerPay));
      feePercent = Number(quote.feePercent) || feePercent;
    } catch (_) {
      if (!(posterPays > 0)) posterPays = doerPay;
      fee = Math.max(0, posterPays - doerPay);
    }
  } else if (!(fee > 0) && posterPays >= doerPay) {
    fee = posterPays - doerPay;
  }

  return {
    pay: doerPay,
    doerPay,
    posterPays,
    frenviFee: fee,
    feePercent,
    /** Primary amount poster must pay (QR / cash) */
    collectAmount: posterPays
  };
}

const smsService = require('../services/smsService');
const { getSmsConfig } = require('../config/sms');
const workPhoneOtpStore = new Map();

const shiftController = {
  /**
   * POST /api/shifts/work-phone/send-otp
   * Sends a 4-digit OTP to the poster's business/work phone using DLT START_OTP template (1707175698863506722).
   */
  async sendWorkPhoneOtp(req, res) {
    try {
      const workPhone = normalizePhone(req.body && (req.body.workPhone || req.body.phone));
      if (workPhone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Enter a valid 10-digit business phone number' });
      }
      const otp = String(Math.floor(1000 + Math.random() * 9000));
      workPhoneOtpStore.set(workPhone, {
        otp,
        expiresAt: Date.now() + 10 * 60 * 1000,
        verified: false
      });

      const smsRes = await smsService.sendStartOtp(workPhone, otp);
      const cfg = getSmsConfig();
      const payload = {
        success: true,
        message: smsRes.success
          ? `OTP sent to +91 ${workPhone}`
          : 'OTP generated (SMS gateway not configured)',
        smsSent: !!smsRes.success
      };
      if (cfg.returnOtpInResponse || !smsRes.success) {
        payload.devOtp = otp;
      }
      return res.json(payload);
    } catch (err) {
      console.error('sendWorkPhoneOtp error:', err);
      return res.status(500).json({ success: false, message: 'Could not send OTP' });
    }
  },

  /**
   * POST /api/shifts/work-phone/verify-otp
   * Verifies the 4-digit OTP for the poster's business/work phone.
   */
  async verifyWorkPhoneOtp(req, res) {
    try {
      const workPhone = normalizePhone(req.body && (req.body.workPhone || req.body.phone));
      const otp = String((req.body && req.body.otp) || '').replace(/\D/g, '').slice(0, 6);
      if (workPhone.length !== 10 || otp.length < 4) {
        return res.status(400).json({ success: false, message: 'Enter valid phone and 4-digit OTP' });
      }
      const rec = workPhoneOtpStore.get(workPhone);
      if (!rec || Date.now() > rec.expiresAt) {
        return res.status(400).json({ success: false, message: 'OTP expired — tap Verify to resend' });
      }
      if (String(rec.otp) !== otp) {
        return res.status(400).json({ success: false, message: 'Incorrect OTP — please try again' });
      }
      rec.verified = true;
      rec.verifiedAt = Date.now();
      workPhoneOtpStore.set(workPhone, rec);
      return res.json({
        success: true,
        verified: true,
        workPhone,
        message: 'Business number verified'
      });
    } catch (err) {
      console.error('verifyWorkPhoneOtp error:', err);
      return res.status(500).json({ success: false, message: 'Could not verify OTP' });
    }
  },
  async seedIfEmpty() {
    try {
      const count = await Shift.countDocuments();
      if (count === 0) {
        await Shift.insertMany(SEED_SHIFTS);
        console.log('✅ [DATABASE] Seeded initial live shifts');
      }
    } catch (e) {
      console.log('ℹ️ [DATABASE] Using memory-cached shifts catalog');
    }
  },

  /**
   * GET /api/shifts
   */
  async getShifts(req, res) {
    try {
      await promoteScheduledShifts();
      const { category, industryId, designationId, phone, status } = req.query;
      // matchMine=1 (default when assessed) → only jobs for assessed designations
      const matchMineRaw = String(req.query.matchMine || '').toLowerCase();

      let workerScore = 0;
      let isVerified = false;
      let workerGender = '';
      let assessedDesignationIds = [];
      let workerLat = null;
      let workerLng = null;
      let workRadiusKm = 6;

      if (phone) {
        try {
          const user = await User.findOne({ phone: normalizePhone(phone) });
          if (user) {
            isVerified = user.verified || false;
            workerScore = (user.skillEvaluation && user.skillEvaluation.score) || 0;
            workerGender = normalizeGender(user.kycGender);
            assessedDesignationIds = expandDesignationIds(await ensureAssessedDesignations(user));
            if (Number.isFinite(Number(user.lat)) && Number.isFinite(Number(user.lng))) {
              workerLat = Number(user.lat);
              workerLng = Number(user.lng);
            }
            workRadiusKm = Math.max(1, Math.min(50, Number(user.workRadiusKm) || 6));
          }
        } catch (e) { /* ignore */ }
      }

      // Optional override from client GPS (home map) when profile pin is stale
      const qLat = Number(req.query.lat);
      const qLng = Number(req.query.lng);
      if (Number.isFinite(qLat) && Number.isFinite(qLng)) {
        workerLat = qLat;
        workerLng = qLng;
      }
      const qRadius = Number(req.query.radiusKm);
      if (Number.isFinite(qRadius) && qRadius >= 1 && qRadius <= 50) {
        workRadiusKm = Math.round(qRadius);
      }

      const forceAll = matchMineRaw === '0' || matchMineRaw === 'false' || matchMineRaw === 'all';
      const filterToAssessed =
        !forceAll &&
        assessedDesignationIds.length > 0 &&
        !designationId; // explicit designationId query wins
      const filterByRadius =
        !forceAll &&
        Number.isFinite(workerLat) &&
        Number.isFinite(workerLng);

      let shifts = [];
      try {
        const query = { active: true, status: status || 'LIVE' };
        if (industryId) query.industryId = industryId;
        if (designationId) query.designationId = designationId;
        else if (filterToAssessed) query.designationId = { $in: assessedDesignationIds };
        if (category && category !== 'all') query.category = category;
        // Never show the worker their own posted boons or boons they already cancelled
        const viewerPhone = normalizePhone(phone);
        if (viewerPhone.length === 10) {
          query.posterPhone = { $ne: viewerPhone };
          query.cancelledByPhones = { $ne: viewerPhone };
        }

        // Boosted / urgent first, then newest
        shifts = await Shift.find(query)
          .sort({ boosted: -1, boostedAt: -1, urgent: -1, createdAt: -1, pay: -1 })
          .limit(100);
      } catch (dbErr) {
        console.warn('getShifts DB error:', dbErr && dbErr.message);
        shifts = [];
      }

      // Work period already started → nobody can accept it, so it must not show
      if (!status || status === 'LIVE') {
        const nowMs = Date.now();
        shifts = shifts.filter((shift) => !boonHasStarted(shift, nowMs));
      }

      if (workerGender) {
        shifts = shifts.filter((shift) => {
          const s = shift.toObject ? shift.toObject() : shift;
          return shiftFitsGenderWindow(s.startTime, s.endTime, workerGender);
        });
      }

      if (filterByRadius) {
        shifts = shifts.filter((shift) => {
          const s = shift.toObject ? shift.toObject() : shift;
          const geo = userWithinWorkRadius(
            { lat: workerLat, lng: workerLng, workRadiusKm },
            s.lat,
            s.lng
          );
          return geo.ok;
        });
      }

      const enriched = shifts.map((shift) => {
        const s = shift.toObject ? shift.toObject() : { ...shift };
        const matchesAssessment =
          !assessedDesignationIds.length ||
          assessedDesignationIds.includes(String(s.designationId || ''));
        let distanceKm = null;
        if (Number.isFinite(workerLat) && Number.isFinite(workerLng)) {
          const geo = userWithinWorkRadius(
            { lat: workerLat, lng: workerLng, workRadiusKm },
            s.lat,
            s.lng
          );
          distanceKm = geo.distanceKm;
        }
        const eligible = isVerified
          ? workerScore >= (s.minScoreRequired || 30) && matchesAssessment
          : !s.verifiedOnly;
        const photo = resolveShiftImage(s);
        const logoUrl = deliveryUrl(
          logoPublicId(s.logoUrl || s.brand || 'frenvi_logo'),
          'f_auto,q_auto,c_fill,w_240,h_240'
        );
        return {
          ...s,
          id: String(s._id || s.id || ''),
          _id: s._id ? String(s._id) : s._id,
          logoUrl,
          photo,
          outletPhoto: s.outletPhoto && String(s.outletPhoto).startsWith('data:')
            ? photo
            : (s.outletPhoto || ''),
          boosted: !!s.boosted,
          boostExtraPay: Number(s.boostExtraPay) || 0,
          urgent: !!(s.urgent || s.boosted),
          matchesAssessment,
          distanceKm,
          withinWorkRadius: distanceKm == null ? null : distanceKm <= workRadiusKm + 0.05,
          eligible,
          lockedReason: eligible
            ? null
            : (!matchesAssessment
              ? 'This role needs a matching skill assessment'
              : (isVerified
                ? `Requires Assessment score of ${s.minScoreRequired}+ (Your score: ${workerScore})`
                : 'Requires FRENVI Skill Verification'))
        };
      });

      return res.json({
        success: true,
        data: enriched,
        workerMeta: {
          isVerified,
          workerScore,
          gender: workerGender || '',
          assessedDesignationIds,
          filteredToAssessment: filterToAssessed,
          filteredByRadius: filterByRadius,
          workRadiusKm,
          lat: workerLat,
          lng: workerLng,
          window:
            workerGender === 'female'
              ? { start: '6:00 AM', end: '7:00 PM' }
              : workerGender === 'male'
                ? { start: '4:00 AM', end: '11:00 PM' }
                : null
        }
      });
    } catch (err) {
      console.error('Get shifts error:', err);
      return res.status(500).json({ success: false, message: 'Server error loading shifts' });
    }
  },

  /**
   * POST /api/shifts
   * Create a live shift in MongoDB
   */
  async createShift(req, res) {
    try {
      const body = Object.assign({}, req.body || {});
      if (req.auth && req.auth.phone) {
        body.phone = req.auth.phone;
        body.posterPhone = req.auth.phone;
      }
      const { errors, phone, pay } = validateCreatePayload(body);
      if (errors.length) {
        return res.status(400).json({ success: false, message: errors[0], errors });
      }

      if (isConnected()) {
        const posterUser = await User.findOne({ phone });
        const posterDue = Number(posterUser && posterUser.posterPenaltyPending) || 0;
        if (posterDue > 0) {
          return res.status(402).json({
            success: false,
            code: 'POSTER_PENALTY_DUE',
            message: `Pay ₹${posterDue} outstanding (late cancellation) in Wallet before posting another boon`,
            data: {
              posterPenaltyPending: posterDue,
              walletBalance: Number(posterUser.walletBalance) || 0
            }
          });
        }
      }

      let pricing;
      try {
        pricing = await resolvePricingForPost(body, pay);
      } catch (priceErr) {
        return res.status(400).json({
          success: false,
          code: priceErr.code || 'PRICING_INVALID',
          message: priceErr.message || 'Invalid pricing',
          data: priceErr.quote || null
        });
      }
      const durationHours = pricing.durationHours;
      const categories = Array.isArray(body.categories)
        ? body.categories.map((c) => ({
            id: String(c.id || c),
            name: String(c.name || c.id || c),
            desc: String(c.desc || '')
          }))
        : [];
      const categoryIds = Array.isArray(body.categoryIds) && body.categoryIds.length
        ? body.categoryIds.map(String)
        : categories.map((c) => c.id);

      // Publish requests go to PENDING_REVIEW until admin approves → LIVE
      let status = 'PENDING_REVIEW';
      if (body.status === 'DRAFT') status = 'DRAFT';
      else if (body.status === 'SCHEDULED') status = 'SCHEDULED';
      else if (body.status === 'PENDING_REVIEW' || body.status === 'LIVE') status = 'PENDING_REVIEW';

      let scheduledAt = null;
      if (status === 'SCHEDULED') {
        const when = body.scheduledAt ? new Date(body.scheduledAt) : null;
        if (!when || Number.isNaN(when.getTime()) || when.getTime() <= Date.now() + 60 * 1000) {
          return res.status(400).json({
            success: false,
            message: 'Pick a future date & time to schedule this shift'
          });
        }
        scheduledAt = when;
      }

      let outletPhoto = String(body.outletPhoto || '').trim();
      if (status !== 'DRAFT' && (!outletPhoto || outletPhoto.length < 32)) {
        return res.status(400).json({
          success: false,
          message: 'Outlet photo is required'
        });
      }

      const brandName = String(body.brand).trim();
      let logoUrl = String(body.logoUrl || '').trim();
      if (!logoUrl || logoUrl === 'frenvi_logo.png' || !/^https?:\/\//i.test(logoUrl)) {
        logoUrl = deliveryUrl(logoPublicId(logoUrl || brandName), 'f_auto,q_auto,c_fill,w_240,h_240');
      }

      // Prefer Cloudinary URL in Mongo — never persist giant data-URIs when Cloudinary is up
      if (outletPhoto.startsWith('data:') && isCloudinaryConfigured()) {
        try {
          const uploaded = await uploadOutletPhoto(outletPhoto, brandName);
          outletPhoto = uploaded.url;
          logoUrl = uploaded.url;
        } catch (uploadErr) {
          console.error('Cloudinary outlet upload failed:', uploadErr.message);
          return res.status(502).json({
            success: false,
            message: 'Could not upload outlet photo to Cloudinary',
            detail: uploadErr.message
          });
        }
      } else if (outletPhoto.startsWith('data:')) {
        outletPhoto = outletPhoto.slice(0, 900000);
      }

      const doc = {
        brand: brandName,
        role: String(body.role).trim(),
        industryId: String(body.industryId).trim(),
        industryTitle: String(body.industryTitle || '').trim(),
        designationId: String(body.designationId).trim(),
        categoryIds,
        categories,
        category: body.category || industryToLegacyCategory(body.industryId),
        location: String(body.location).trim(),
        lat: Number.isFinite(Number(body.lat)) ? Number(body.lat) : 17.4326,
        lng: Number.isFinite(Number(body.lng)) ? Number(body.lng) : 78.4071,
        pay: pricing.pay,
        durationHours,
        skillLevel: pricing.skillLevel,
        feePercent: pricing.feePercent,
        posterPays: pricing.posterPays,
        frenviFee: pricing.frenviFee,
        payFloor: pricing.payFloor,
        workersNeeded: Math.max(1, Math.min(3, Number(body.workersNeeded) || 1)),
        startTime: String(body.startTime).trim(),
        endTime: String(body.endTime).trim(),
        date: String(body.date || 'Today').trim(),
        shiftDateIso: String(body.shiftDateIso || '').trim(),
        description: String(body.description || '').trim().slice(0, 500),
        workPhone: String(body.workPhone || phone).trim(),
        posterPhone: phone,
        posterName: String(body.posterName || body.brand).trim(),
        distanceKm: Number.isFinite(Number(body.distanceKm)) ? Number(body.distanceKm) : 1.5,
        logoUrl,
        outletPhoto,
        verifiedOnly: body.verifiedOnly !== false,
        minScoreRequired: Number.isFinite(Number(body.minScoreRequired))
          ? Number(body.minScoreRequired)
          : (pricing.skillLevel === 'skilled' ? 60 : 30),
        status,
        scheduledAt,
        active: status === 'LIVE',
        acceptedWorkers: [],
        reviewedAt: null,
        reviewedBy: '',
        rejectReason: ''
      };

      if (!isConnected()) {
        return res.status(503).json({
          success: false,
          message: 'Database offline — cannot post shift. Start MongoDB / check MONGODB_URI.'
        });
      }

      let saved;
      try {
        saved = await Shift.create(doc);
      } catch (dbErr) {
        console.error('Mongo create shift failed:', dbErr.message);
        return res.status(503).json({
          success: false,
          message: 'Could not save shift to MongoDB',
          detail: dbErr.message
        });
      }

      // Soft-link poster on User if present
      try {
        await User.findOneAndUpdate(
          { phone },
          {
            $setOnInsert: { phone, name: doc.posterName },
            $set: { updatedAt: new Date() }
          },
          { upsert: false }
        );
      } catch (e) { /* optional */ }

      const data = saved.toObject ? saved.toObject() : saved;
      console.log(
        `📝 [SHIFT] created id=${data._id} status=${status} brand=${doc.brand} pay=₹${pay} poster=${phone}`
      );

      if (status === 'LIVE') {
        broadcastShiftEvent(saved, 'created', [], true);
      }

      if (status === 'PENDING_REVIEW') {
        try {
          const io = req.app.get('socketio');
          if (io) {
            io.emit('new_boon_pending', {
              id: String(data._id || data.id),
              brand: doc.brand,
              role: doc.role,
              posterPhone: phone
            });
          }
        } catch (e) { /* optional */ }
      }

      const msg =
        doc.status === 'DRAFT'
          ? 'Draft saved'
          : doc.status === 'SCHEDULED'
            ? 'Shift scheduled'
            : 'Boon submitted for Frenvi review';
      return res.status(201).json({
        success: true,
        message: msg,
        data: { ...data, id: data._id || data.id }
      });
    } catch (err) {
      console.error('Create shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error creating shift' });
    }
  },

  /**
   * GET /api/shifts/admin/pending — boons awaiting Frenvi approval
   */
  /** Admin: every boon ever posted, with a lifecycle stage + counts per stage. */
  async getAdminAllBoons(req, res) {
    try {
      await promoteScheduledShifts();
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const shifts = await Shift.find({ status: { $ne: 'DRAFT' } })
        .select('-startOtp -startOtpExpires -endOtpHash -endOtpCode -endOtpExpires')
        .sort({ createdAt: -1 })
        .limit(1000)
        .lean();

      const stageOf = (s) => {
        const ws = String(s.workStatus || 'NONE');
        if (s.status === 'REJECTED') return 'rejected';
        if (s.status === 'CANCELLED') return 'cancelled';
        if (s.status === 'PENDING_REVIEW' || s.status === 'NEEDS_CHANGES') return 'pending';
        if (s.status === 'SCHEDULED') return 'scheduled';
        if (ws === 'COMPLETED') return 'completed';
        if (ws === 'IN_PROGRESS' || ws === 'COMPLETION_PENDING') return 'ongoing';
        if (s.status === 'EXPIRED') return 'expired';
        if (s.status === 'FILLED') return 'filled';
        if (s.status === 'LIVE') return 'live';
        return 'other';
      };

      const counts = { all: shifts.length };
      const data = shifts.map((s) => {
        const stage = stageOf(s);
        counts[stage] = (counts[stage] || 0) + 1;
        const workers = Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers : [];
        return {
          ...s,
          id: String(s._id),
          stage,
          acceptedCount: workers.length,
          photo: resolveShiftImage(s)
        };
      });
      return res.json({ success: true, data, counts });
    } catch (err) {
      console.error('Admin all boons error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async getPendingReview(req, res) {
    try {
      await promoteScheduledShifts();
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const shifts = await Shift.find({ status: 'PENDING_REVIEW' })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      const data = shifts.map((s) => ({
        ...s,
        id: String(s._id),
        photo: resolveShiftImage(s)
      }));
      return res.json({ success: true, data, count: data.length });
    } catch (err) {
      console.error('Get pending boons error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * POST /api/shifts/admin/:id/approve — make boon LIVE for doers
   */
  async approveShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const reviewer = String((req.body && req.body.reviewedBy) || 'Frenvi Admin').trim();
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Boon not found' });
      }
      if (shift.status !== 'PENDING_REVIEW' && shift.status !== 'SCHEDULED') {
        return res.status(400).json({
          success: false,
          message: `Cannot approve a boon with status ${shift.status}`
        });
      }
      shift.status = 'LIVE';
      shift.active = true;
      shift.reviewedAt = new Date();
      shift.reviewedBy = reviewer;
      shift.rejectReason = '';
      shift.adminFeedback = '';
      shift.feedbackAt = null;
      await shift.save();

      await notifyPosterBoonLive(shift);
      const matchNotify = await notifyMatchingDoers(shift);
      broadcastShiftEvent(shift, 'approved', [], true);

      console.log(
        `✅ [BOON APPROVE] id=${shift._id} by=${reviewer} matchNotified=${matchNotify.notified}`
      );
      const data = shift.toObject ? shift.toObject() : shift;
      return res.json({
        success: true,
        message: 'Boon approved — now live',
        data: {
          ...data,
          id: String(shift._id),
          matchingDoersNotified: matchNotify.notified
        }
      });
    } catch (err) {
      console.error('Approve shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error approving boon' });
    }
  },

  /**
   * POST /api/shifts/admin/:id/reject
   */
  async rejectShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const reviewer = String((req.body && req.body.reviewedBy) || 'Frenvi Admin').trim();
      const reason = String((req.body && (req.body.reason || req.body.feedback)) || '').trim();
      if (!reason || reason.length < 4) {
        return res.status(400).json({
          success: false,
          message: 'Write clear reject feedback for the poster (min 4 characters)'
        });
      }
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Boon not found' });
      }
      if (shift.status !== 'PENDING_REVIEW') {
        return res.status(400).json({
          success: false,
          message: `Cannot reject a boon with status ${shift.status}`
        });
      }
      shift.status = 'REJECTED';
      shift.active = false;
      shift.reviewedAt = new Date();
      shift.reviewedBy = reviewer;
      shift.rejectReason = reason.slice(0, 500);
      shift.adminFeedback = reason.slice(0, 1000);
      shift.feedbackAt = new Date();
      await shift.save();

      try {
        const poster = await User.findOne({ phone: shift.posterPhone });
        if (poster) {
          poster.notifications = poster.notifications || [];
          poster.notifications.unshift({
            title: 'Boon not approved',
            body: `${shift.role || 'Your boon'} was rejected. ${reason}`,
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
          await poster.save();
        }
      } catch (e) { /* optional */ }

      console.log(`⛔ [BOON REJECT] id=${shift._id} by=${reviewer}`);
      const data = shift.toObject ? shift.toObject() : shift;
      return res.json({
        success: true,
        message: 'Boon rejected',
        data: { ...data, id: String(shift._id) }
      });
    } catch (err) {
      console.error('Reject shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error rejecting boon' });
    }
  },

  /**
   * PUT /api/shifts/admin/:id — staff can edit boon details before approve
   */
  async adminUpdateShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const body = req.body || {};
      const reviewer = String(body.reviewedBy || 'Frenvi Admin').trim();
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Boon not found' });
      }
      if (!['PENDING_REVIEW', 'NEEDS_CHANGES', 'SCHEDULED', 'DRAFT'].includes(shift.status)) {
        return res.status(400).json({
          success: false,
          message: `Cannot edit a boon with status ${shift.status}`
        });
      }

      const textFields = [
        'brand',
        'role',
        'location',
        'startTime',
        'endTime',
        'date',
        'shiftDateIso',
        'description',
        'posterName',
        'workPhone'
      ];
      textFields.forEach((key) => {
        if (body[key] != null) shift[key] = String(body[key]).trim();
      });
      if (body.durationHours != null) {
        shift.durationHours = Math.max(1, Math.min(MAX_BOON_HOURS, Number(body.durationHours) || shift.durationHours));
      }
      if (body.skillLevel != null) {
        shift.skillLevel = pricingService.normalizeSkill(body.skillLevel);
      }
      if (body.pay != null || body.skillLevel != null || body.durationHours != null) {
        try {
          const pricing = await resolvePricingForPost(
            {
              durationHours: shift.durationHours,
              skillLevel: shift.skillLevel || body.skillLevel || 'newbie'
            },
            body.pay != null ? Number(body.pay) : Number(shift.pay)
          );
          shift.pay = pricing.pay;
          shift.payFloor = pricing.payFloor;
          shift.skillLevel = pricing.skillLevel;
          shift.feePercent = pricing.feePercent;
          shift.posterPays = pricing.posterPays;
          shift.frenviFee = pricing.frenviFee;
        } catch (priceErr) {
          return res.status(400).json({
            success: false,
            code: priceErr.code || 'PAY_BELOW_FLOOR',
            message: priceErr.message,
            data: priceErr.quote || null
          });
        }
      }
      if (body.lat != null && Number.isFinite(Number(body.lat))) shift.lat = Number(body.lat);
      if (body.lng != null && Number.isFinite(Number(body.lng))) shift.lng = Number(body.lng);
      const adminIndiaErr = indiaLocationError(shift.lat, shift.lng, { required: true });
      if (adminIndiaErr) {
        return res.status(400).json({ success: false, message: adminIndiaErr });
      }
      shift.reviewedBy = reviewer;
      shift.reviewedAt = new Date();
      await shift.save();

      console.log(`✏️ [BOON EDIT] id=${shift._id} by=${reviewer}`);
      const data = shift.toObject ? shift.toObject() : shift;
      return res.json({
        success: true,
        message: 'Boon updated',
        data: { ...data, id: String(shift._id), photo: resolveShiftImage(data) }
      });
    } catch (err) {
      console.error('Admin update shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error updating boon' });
    }
  },

  /**
   * POST /api/shifts/admin/:id/feedback — ask poster to fix & resubmit
   */
  async sendBoonFeedback(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const body = req.body || {};
      const reviewer = String(body.reviewedBy || 'Frenvi Admin').trim();
      const feedback = String(body.feedback || body.reason || '').trim();
      if (!feedback || feedback.length < 4) {
        return res.status(400).json({ success: false, message: 'Write clear feedback for the poster' });
      }
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Boon not found' });
      }
      if (!['PENDING_REVIEW', 'NEEDS_CHANGES', 'SCHEDULED'].includes(shift.status)) {
        return res.status(400).json({
          success: false,
          message: `Cannot send feedback for status ${shift.status}`
        });
      }

      // Optional: apply edits in the same request
      ['brand', 'role', 'location', 'startTime', 'endTime', 'date', 'description'].forEach((key) => {
        if (body[key] != null) shift[key] = String(body[key]).trim();
      });
      if (body.pay != null && Number.isFinite(Number(body.pay))) {
        shift.pay = Math.max(50, Number(body.pay));
      }

      // Needs changes only — do NOT mark as REJECTED (poster must be able to edit & resubmit)
      shift.status = 'NEEDS_CHANGES';
      shift.active = false;
      shift.adminFeedback = feedback.slice(0, 1000);
      shift.feedbackAt = new Date();
      shift.reviewedAt = new Date();
      shift.reviewedBy = reviewer;
      shift.rejectReason = '';
      await shift.save();

      try {
        const poster = await User.findOne({ phone: shift.posterPhone });
        if (poster) {
          poster.notifications = poster.notifications || [];
          poster.notifications.unshift({
            title: 'Frenvi feedback on your boon',
            body: feedback.slice(0, 180),
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
          await poster.save();
        }
      } catch (e) { /* optional */ }

      console.log(`💬 [BOON FEEDBACK] id=${shift._id} by=${reviewer}`);
      const data = shift.toObject ? shift.toObject() : shift;

      try {
        const io = req.app.get('socketio');
        if (io) {
          io.emit('boon_feedback_sent', {
            id: String(shift._id),
            posterPhone: shift.posterPhone,
            feedback: feedback.slice(0, 180),
            brand: shift.brand,
            role: shift.role
          });
        }
      } catch (e) { /* optional */ }

      return res.json({
        success: true,
        message: 'Feedback sent to poster',
        data: { ...data, id: String(shift._id) }
      });
    } catch (err) {
      console.error('Boon feedback error:', err);
      return res.status(500).json({ success: false, message: 'Server error sending feedback' });
    }
  },

  /**
   * PUT /api/shifts/:id — poster edits & resubmits after feedback
   */
  async updateMyShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const body = req.body || {};
      const phone = normalizePhone((req.auth && req.auth.phone) || body.phone || body.posterPhone);
      if (!phone) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Boon not found' });
      }
      if (normalizePhone(shift.posterPhone) !== phone) {
        return res.status(403).json({ success: false, message: 'Not your boon' });
      }
      if (!['NEEDS_CHANGES', 'REJECTED', 'DRAFT', 'PENDING_REVIEW'].includes(shift.status)) {
        return res.status(400).json({
          success: false,
          message: 'This boon can no longer be edited'
        });
      }

      const textFields = [
        'brand',
        'role',
        'location',
        'startTime',
        'endTime',
        'date',
        'shiftDateIso',
        'description',
        'workPhone',
        'posterName',
        'industryId',
        'industryTitle',
        'designationId'
      ];
      textFields.forEach((key) => {
        if (body[key] != null) shift[key] = String(body[key]).trim();
      });
      if (Array.isArray(body.categoryIds)) {
        shift.categoryIds = body.categoryIds.map((x) => String(x).trim()).filter(Boolean);
      }
      if (Array.isArray(body.categories)) {
        shift.categories = body.categories;
      }
      if (body.industryId) {
        shift.category = body.category || industryToLegacyCategory(body.industryId);
      }
      if (body.workersNeeded != null) {
        shift.workersNeeded = Math.max(1, Math.min(3, Number(body.workersNeeded) || 1));
      }
      if (body.outletPhoto != null && String(body.outletPhoto).trim()) {
        let outletPhoto = String(body.outletPhoto).trim();
        if (outletPhoto.startsWith('data:') && isCloudinaryConfigured()) {
          try {
            const uploaded = await uploadOutletPhoto(outletPhoto, shift.brand || 'outlet');
            outletPhoto = uploaded.url;
          } catch (e) {
            console.warn('Edit outlet photo upload failed:', e && e.message);
            outletPhoto = outletPhoto.slice(0, 900000);
          }
        } else if (outletPhoto.startsWith('data:')) {
          outletPhoto = outletPhoto.slice(0, 900000);
        }
        shift.outletPhoto = outletPhoto;
      }
      const windowErr = postingWindowError(shift.startTime, shift.endTime, shift.shiftDateIso, shift.date, {
        durationHours: body.durationHours,
        shiftEndDateIso: body.shiftEndDateIso
      });
      if (windowErr) {
        return res.status(400).json({ success: false, message: windowErr });
      }
      if (body.startTime != null || body.endTime != null) {
        // Times changed → duration (and therefore price) follows the real window
        const derivedHrs = scheduledHoursFromTimes(shift.startTime, shift.endTime);
        if (derivedHrs != null) body.durationHours = Math.round(derivedHrs);
      }
      if (body.durationHours != null) {
        shift.durationHours = Math.max(1, Math.min(MAX_BOON_HOURS, Number(body.durationHours) || shift.durationHours));
      }
      if (body.skillLevel != null) {
        shift.skillLevel = pricingService.normalizeSkill(body.skillLevel);
      }
      if (body.pay != null || body.skillLevel != null || body.durationHours != null || body.posterPays != null) {
        try {
          const payInput =
            body.pay != null
              ? Number(body.pay)
              : body.posterPays != null
                ? Number(body.posterPays)
                : Number(shift.pay);
          const pricing = await resolvePricingForPost(
            {
              durationHours: shift.durationHours,
              skillLevel: shift.skillLevel || 'newbie'
            },
            payInput
          );
          shift.pay = pricing.pay;
          shift.payFloor = pricing.payFloor;
          shift.skillLevel = pricing.skillLevel;
          shift.feePercent = pricing.feePercent;
          shift.posterPays = pricing.posterPays;
          shift.frenviFee = pricing.frenviFee;
        } catch (priceErr) {
          return res.status(400).json({
            success: false,
            code: priceErr.code || 'PAY_BELOW_FLOOR',
            message: priceErr.message,
            data: priceErr.quote || null
          });
        }
      }
      if (body.lat != null && Number.isFinite(Number(body.lat))) shift.lat = Number(body.lat);
      if (body.lng != null && Number.isFinite(Number(body.lng))) shift.lng = Number(body.lng);
      const editIndiaErr = indiaLocationError(shift.lat, shift.lng, { required: true });
      if (editIndiaErr) {
        return res.status(400).json({ success: false, message: editIndiaErr });
      }

      const resubmit = body.resubmit !== false;
      if (resubmit) {
        shift.status = 'PENDING_REVIEW';
        shift.active = false;
        // Keep last feedback visible until next review cycle clears it
      }
      await shift.save();

      if (resubmit) {
        try {
          const io = req.app.get('socketio');
          if (io) {
            io.emit('new_boon_pending', {
              id: String(shift._id),
              brand: shift.brand,
              role: shift.role,
              posterPhone: shift.posterPhone,
              resubmitted: true
            });
          }
        } catch (e) { /* optional */ }
      }

      const data = shift.toObject ? shift.toObject() : shift;
      return res.json({
        success: true,
        message: resubmit ? 'Boon resubmitted for review' : 'Boon updated',
        data: { ...data, id: String(shift._id), photo: resolveShiftImage(data) }
      });
    } catch (err) {
      console.error('Update my shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error updating boon' });
    }
  },

  /**
   * GET /api/shifts/mine?phone=
   */
  /**
   * POST /api/shifts/:id/cancel
   * Accepted doer cancels at least 30 minutes before shift start.
   * Re-opens the shift on Home and notifies nearby matching doers in the same category.
   */
  async cancelShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      const isPrimary = normalizePhone(shift.acceptedBy) === phone;
      const workers = Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers : [];
      const inWorkers = workers.some((w) => normalizePhone(w.phone) === phone);
      if (!isPrimary && !inWorkers) {
        return res.status(403).json({ success: false, message: 'You have not accepted this shift' });
      }
      if (['IN_PROGRESS', 'COMPLETION_PENDING', 'COMPLETED'].includes(shift.workStatus || 'NONE')) {
        return res.status(400).json({
          success: false,
          message: 'Work already started — cannot cancel now'
        });
      }

      // Enforce 30-minute lock before shift start
      const startMs = (() => {
        try {
          let baseDate = null;
          const iso = String(shift.shiftDateIso || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
            const [y, m, d] = iso.split('-').map(Number);
            baseDate = new Date(y, m - 1, d);
          } else {
            const raw = String(shift.date || '').trim();
            const now = new Date();
            if (/^today$/i.test(raw)) {
              baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            } else if (/^tomorrow$/i.test(raw)) {
              baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
            } else {
              const parsed = Date.parse(raw);
              if (!Number.isNaN(parsed)) {
                const pd = new Date(parsed);
                baseDate = new Date(pd.getFullYear(), pd.getMonth(), pd.getDate());
              }
            }
          }
          if (!baseDate) return null;
          const tm = String(shift.startTime || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
          if (!tm) return null;
          let hh = parseInt(tm[1], 10);
          const mm = parseInt(tm[2], 10) || 0;
          const ap = (tm[3] || '').toUpperCase();
          if (ap === 'PM' && hh < 12) hh += 12;
          if (ap === 'AM' && hh === 12) hh = 0;
          baseDate.setHours(hh, mm, 0, 0);
          return baseDate.getTime();
        } catch (_) {
          return null;
        }
      })();

      if (startMs != null && startMs - Date.now() < 30 * 60 * 1000) {
        return res.status(400).json({
          success: false,
          code: 'CANCEL_WINDOW_CLOSED',
          message: 'Cancellation is locked within 30 minutes of shift start'
        });
      }

      // Remove this doer from acceptedWorkers / acceptedBy and reopen shift on Home
      const remaining = workers.filter((w) => normalizePhone(w.phone) !== phone);
      shift.acceptedWorkers = remaining;
      if (remaining.length > 0) {
        shift.acceptedBy = normalizePhone(remaining[0].phone);
        shift.acceptedByName = remaining[0].name || '';
        shift.acceptedAt = remaining[0].acceptedAt || shift.acceptedAt;
      } else {
        shift.acceptedBy = null;
        shift.acceptedByName = '';
        shift.acceptedAt = null;
      }
      shift.status = 'LIVE';
      shift.active = true;
      shift.workStatus = 'NONE';
      shift.doerArrivedAt = null;
      shift.startOtp = '';
      shift.startOtpExpires = null;
      shift.cancelledByPhones = Array.isArray(shift.cancelledByPhones) ? shift.cancelledByPhones : [];
      if (!shift.cancelledByPhones.includes(phone)) {
        shift.cancelledByPhones.push(phone);
      }
      // Platform fee is only charged after the work is done — drop this doer's deferred fee
      shift.feeDeferredWorkers = (shift.feeDeferredWorkers || []).filter((p) => normalizePhone(p) !== phone);
      shift.markModified('feeDeferredWorkers');
      shift.markModified('acceptedWorkers');
      shift.markModified('cancelledByPhones');
      await shift.save();

      // Re-notify nearby matching doers in the same category (excluding poster & cancelling doer)
      const matchNotify = await notifyMatchingDoers(shift, {
        reopened: true,
        excludePhone: phone
      });
      broadcastShiftEvent(shift, 'doer_cancelled', [phone], true);

      // Notify poster that the shift reopened (redirect to Responses)
      try {
        const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
        if (poster) {
          pushUserNotification(poster, {
            title: 'Doer cancelled — boon is live again',
            body: `Your ${shift.role || 'boon'} at ${shift.brand || 'your outlet'} was cancelled by the doer and is back live for nearby matching doers.`,
            type: 'boon_accepted',
            meta: { shiftId: String(shift._id || ''), redirect: 'responses' }
          });
          await poster.save();
          pushFcm(poster, poster.notifications && poster.notifications[0]);
        }
      } catch (_) {}

      return res.json({
        success: true,
        message: 'Shift cancelled and reopened for nearby doers',
        data: {
          shiftId: String(shift._id),
          status: shift.status,
          matchingDoersNotified: matchNotify.notified
        }
      });
    } catch (err) {
      console.error('cancelShift error:', err);
      return res.status(500).json({ success: false, message: 'Server error cancelling shift' });
    }
  },

  /**
   * POST /api/shifts/:id/boost
   * Poster boosts a LIVE boon from Responses — ranks higher + re-notifies matching doers.
   */
  async boostShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (normalizePhone(shift.posterPhone) !== phone) {
        return res.status(403).json({ success: false, message: 'Only the poster can boost this boon' });
      }
      if (shift.status !== 'LIVE' || !shift.active) {
        return res.status(400).json({
          success: false,
          message: 'Boost is available only while the boon is live and open'
        });
      }
      if (shift.workStatus === 'IN_PROGRESS' || shift.workStatus === 'COMPLETION_PENDING' || shift.workStatus === 'COMPLETED') {
        return res.status(400).json({
          success: false,
          message: 'Work already started — boost is not needed'
        });
      }

      const rawAdd = req.body && (req.body.addAmount != null ? req.body.addAmount : req.body.boostAmount);
      const addAmount = Math.max(0, Math.round(Number(rawAdd) || 0));
      const MAX_BOOST_EXTRA = 999;
      const existingBoost = Math.max(0, Math.round(Number(shift.boostExtraPay || 0)));
      if (addAmount > MAX_BOOST_EXTRA) {
        return res.status(400).json({
          success: false,
          message: `Boost amount can be up to ₹${MAX_BOOST_EXTRA} only`
        });
      }
      if (existingBoost + addAmount > MAX_BOOST_EXTRA) {
        const remaining = Math.max(0, MAX_BOOST_EXTRA - existingBoost);
        return res.status(400).json({
          success: false,
          message: remaining > 0
            ? `Total boost can be up to ₹${MAX_BOOST_EXTRA} only (₹${remaining} remaining)`
            : `This boon already reached the ₹${MAX_BOOST_EXTRA} boost limit`
        });
      }
      if (addAmount > 0) {
        shift.pay = Math.round(Number(shift.pay || 0)) + addAmount;
        shift.boostExtraPay = existingBoost + addAmount;
        if (shift.posterPays != null) {
          shift.posterPays = Math.round(Number(shift.posterPays || 0)) + addAmount;
        }
      }

      shift.boosted = true;
      shift.urgent = true;
      shift.boostedAt = new Date();
      await shift.save();

      const matchNotify = await notifyMatchingDoers(shift, { boosted: true, addAmount });
      broadcastShiftEvent(shift, 'boosted', [], true);

      return res.json({
        success: true,
        message:
          (addAmount > 0 ? `Added +₹${addAmount} & boosted — ` : 'Boon boosted — ') +
          `${matchNotify.notified} matching doer${matchNotify.notified === 1 ? '' : 's'} notified`,
        data: {
          shiftId: String(shift._id),
          boosted: true,
          boostedAt: shift.boostedAt,
          addAmount,
          pay: shift.pay,
          matchingDoersNotified: matchNotify.notified
        }
      });
    } catch (err) {
      console.error('boostShift error:', err);
      return res.status(500).json({ success: false, message: 'Server error boosting boon' });
    }
  },

  async getMyShifts(req, res) {
    try {
      await promoteScheduledShifts();
      const phone = normalizePhone((req.auth && req.auth.phone) || req.query.phone);
      if (!phone) {
        return res.status(400).json({ success: false, message: 'phone is required' });
      }

      let shifts = [];
      try {
        shifts = await Shift.find({ posterPhone: phone })
          .sort({ createdAt: -1 })
          .limit(50)
          .lean();
      } catch (e) {
        console.warn('getMyPostedShifts DB error:', e && e.message);
        shifts = [];
      }

      const phoneSet = new Set();
      shifts.forEach((s) => {
        const p1 = normalizePhone(s.acceptedBy);
        if (p1.length === 10) phoneSet.add(p1);
        (Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers : []).forEach((w) => {
          const pw = normalizePhone(w && w.phone);
          if (pw.length === 10) phoneSet.add(pw);
        });
      });
      const acceptorPhones = Array.from(phoneSet);
      const usersByPhone = {};
      if (acceptorPhones.length) {
        try {
          const users = await User.find({ phone: { $in: acceptorPhones } })
            .select('phone name skillEvaluation')
            .lean();
          users.forEach((u) => {
            usersByPhone[u.phone] = u;
          });
        } catch (e) { /* optional */ }
      }

      const data = shifts.map((s) => {
        const photo = resolveShiftImage(s);
        const workersNeeded = Math.max(1, Math.min(3, Number(s.workersNeeded) || 1));
        const rawWorkers = Array.isArray(s.acceptedWorkers) ? s.acceptedWorkers : [];
        const seenAcc = new Set();
        const acceptors = [];
        rawWorkers.forEach((w) => {
          const pw = normalizePhone(w && w.phone);
          if (pw.length !== 10 || seenAcc.has(pw)) return;
          seenAcc.add(pw);
          const u = usersByPhone[pw];
          acceptors.push({
            phone: pw,
            name: (w && w.name) || (u && u.name) || 'Doer',
            acceptedAt: (w && w.acceptedAt) || null,
            score: (u && u.skillEvaluation && u.skillEvaluation.score) || null,
            grade: (u && u.skillEvaluation && u.skillEvaluation.grade) || ''
          });
        });
        const accPhone = normalizePhone(s.acceptedBy);
        if (accPhone.length === 10 && !seenAcc.has(accPhone)) {
          const u = usersByPhone[accPhone];
          acceptors.push({
            phone: accPhone,
            name: s.acceptedByName || (u && u.name) || 'Doer',
            acceptedAt: s.acceptedAt || null,
            score: (u && u.skillEvaluation && u.skillEvaluation.score) || null,
            grade: (u && u.skillEvaluation && u.skillEvaluation.grade) || ''
          });
        }
        const acceptor = acceptors[0] || null;
        // Never expose startOtp / endOtpHash to clients. End OTP plain → poster only while pending.
        const {
          startOtp,
          endOtpHash,
          endOtpCode,
          ...safe
        } = s;
        const workStatus = s.workStatus || 'NONE';
        const endOtpLive =
          workStatus === 'COMPLETION_PENDING' &&
          endOtpCode &&
          s.endOtpExpires &&
          new Date(s.endOtpExpires).getTime() > Date.now() &&
          !s.endOtpUsedAt;
        return {
          ...safe,
          id: String(s._id),
          photo,
          logoUrl: deliveryUrl(
            logoPublicId(s.logoUrl || s.brand || 'frenvi_logo'),
            'f_auto,q_auto,c_fill,w_240,h_240'
          ),
          acceptor,
          acceptors,
          workersNeeded,
          acceptedCount: acceptors.length,
          workStatus,
          doerArrivedAt: s.doerArrivedAt || null,
          workStartedAt: s.workStartedAt || null,
          awaitingStartCode: workStatus === 'AWAITING_START',
          // Poster-facing checkout OTP (never returned on worker my-shifts)
          endOtp: endOtpLive ? String(endOtpCode) : '',
          endOtpExpires: endOtpLive ? s.endOtpExpires : null,
          completionPending: workStatus === 'COMPLETION_PENDING',
          boosted: !!s.boosted,
          boostedAt: s.boostedAt || null,
          boostExtraPay: Number(s.boostExtraPay) || 0,
          posterPays: Number(s.posterPays) || Number(s.pay || 0),
          urgent: !!(s.urgent || s.boosted)
        };
      });

      console.log(`📋 [POSTER] mine phone=${phone} posts=${data.length} filled=${data.filter((s) => s.acceptedBy).length}`);

      return res.json({ success: true, data });
    } catch (err) {
      console.error('Get my shifts error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /**
   * POST /api/shifts/accept
   * Requires Aadhaar KYC + skill assessment.
   * Charges Hours→Fee% task fee (from pricing table / shift.feePercent) into pending wallet fees.
   * If pending fees already reached ₹100, worker must settle before accepting more.
   */
  async acceptShift(req, res) {
    try {
      const { shiftId, phone } = req.body || {};
      if (!shiftId) {
        return res.status(400).json({ success: false, message: 'Shift ID required' });
      }

      const workerPhone = normalizePhone((req.auth && req.auth.phone) || phone);
      if (!workerPhone) {
        return res.status(400).json({ success: false, message: 'Shift ID and phone required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }

      const user = await User.findOne({ phone: workerPhone });
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found. Please login again.' });
      }

      // Enforce admin Temporary / Permanent ban
      if (user.banType === 'PERMANENT') {
        return res.status(403).json({
          success: false,
          code: 'USER_BANNED',
          message: user.banReason
            ? `Account permanently banned: ${user.banReason}`
            : 'Your account is permanently banned from accepting boons. Contact FRENVI support.'
        });
      }
      if (user.banType === 'TEMPORARY') {
        const until = user.banUntil ? new Date(user.banUntil) : null;
        if (until && until.getTime() > Date.now()) {
          const untilStr = until.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
          return res.status(403).json({
            success: false,
            code: 'USER_BANNED',
            message: `Your account is temporarily banned until ${untilStr}${user.banReason ? ' (' + user.banReason + ')' : ''}.`
          });
        }
        // Temporary ban expired — auto-clear
        user.banType = 'NONE';
        user.banUntil = null;
        user.banReason = '';
        await user.save();
      }

      if (user.kycStatus !== 'VERIFIED') {
        return res.status(403).json({
          success: false,
          code: 'KYC_REQUIRED',
          message: 'Complete Aadhaar KYC before accepting tasks'
        });
      }

      if (isConfirmedUnderage(user)) {
        return res.status(403).json({
          success: false,
          code: 'UNDERAGE',
          message: MINOR_MESSAGE,
          data: { age: user.age, minAge: 18 }
        });
      }

      const skillScore = Number(
        (user.skillEvaluation && (user.skillEvaluation.score || user.skillEvaluation.totalScore)) || 0
      );
      const skillPassed = user.verified === true || skillScore > 30;
      if (!skillPassed) {
        return res.status(403).json({
          success: false,
          code: 'ASSESSMENT_REQUIRED',
          message: 'Complete your skill assessment before accepting tasks'
        });
      }

      const FEE_LIMIT = 100;
      const pendingFees = Number(user.taskFeePending) || 0;
      if (pendingFees >= FEE_LIMIT) {
        return res.status(402).json({
          success: false,
          code: 'FEE_LIMIT_REACHED',
          message: `Pay ₹${pendingFees} pending task fees in wallet before accepting more tasks`,
          data: {
            taskFeePending: pendingFees,
            feeLimit: FEE_LIMIT,
            walletBalance: Number(user.walletBalance) || 0
          }
        });
      }

      let shift = null;
      try {
        shift = await Shift.findById(shiftId);
      } catch (e) {
        shift = null;
      }
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (shift.status === 'CANCELLED') {
        return res.status(410).json({
          success: false,
          code: 'BOON_CANCELLED',
          message: 'The poster has cancelled this boon'
        });
      }
      if (shift.status === 'FILLED') {
        return res.status(409).json({ success: false, message: 'Shift already filled' });
      }
      const endMs = getShiftEndMs(shift);
      if (shift.status === 'EXPIRED' || (endMs != null && Date.now() >= endMs)) {
        if (shift.status !== 'EXPIRED') {
          shift.status = 'EXPIRED';
          shift.active = false;
          await shift.save();
        }
        return res.status(409).json({ success: false, message: 'This boon has expired' });
      }
      if (boonHasStarted(shift)) {
        return res.status(409).json({
          success: false,
          code: 'BOON_STARTED',
          message: `This boon has already started (${shift.startTime}). Boons can only be accepted before the start time.`
        });
      }

      const workerGender = normalizeGender(user.kycGender);
      if (workerGender && !shiftFitsGenderWindow(shift.startTime, shift.endTime, workerGender)) {
        return res.status(403).json({
          success: false,
          code: 'GENDER_HOURS',
          message: genderWindowMessage(workerGender),
          data: {
            gender: workerGender,
            startTime: shift.startTime,
            endTime: shift.endTime
          }
        });
      }

      const needed = Math.max(1, Math.min(3, Number(shift.workersNeeded) || 1));
      const workers = Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers.slice() : [];
      const legacyAcc = normalizePhone(shift.acceptedBy);
      if (legacyAcc.length === 10 && !workers.some((w) => normalizePhone(w && w.phone) === legacyAcc)) {
        workers.unshift({
          phone: legacyAcc,
          name: shift.acceptedByName || 'Doer',
          acceptedAt: shift.acceptedAt || new Date()
        });
      }
      if (workers.some((w) => normalizePhone(w && w.phone) === workerPhone) || legacyAcc === workerPhone) {
        return res.status(409).json({ success: false, message: 'You already accepted this shift' });
      }

      // Prevent accepting overlapping boons or boons within a 1-hour gap on the same date
      const newStart = timeLabelToMinutes(shift.startTime);
      const newEnd = timeLabelToMinutes(shift.endTime);
      const newDateKey = String(shift.shiftDateIso || '').trim().slice(0, 10) || String(shift.date || '').trim().toLowerCase();
      if (newStart != null && newEnd != null) {
        const myActiveShifts = await Shift.find({
          _id: { $ne: shift._id },
          status: { $nin: ['CANCELLED', 'EXPIRED'] },
          workStatus: { $ne: 'COMPLETED' },
          $or: [
            { acceptedBy: workerPhone },
            { 'acceptedWorkers.phone': workerPhone }
          ]
        }).lean();
        const conflict = myActiveShifts.find((ex) => {
          const exEndMs = getShiftEndMs(ex);
          if (exEndMs != null && Date.now() >= exEndMs) return false;
          const exDateKey = String(ex.shiftDateIso || '').trim().slice(0, 10) || String(ex.date || '').trim().toLowerCase();
          if (newDateKey && exDateKey && newDateKey !== exDateKey) return false;
          const exStart = timeLabelToMinutes(ex.startTime);
          const exEnd = timeLabelToMinutes(ex.endTime);
          if (exStart == null || exEnd == null) return false;
          return newStart < exEnd + 60 && newEnd + 60 > exStart;
        });
        if (conflict) {
          return res.status(409).json({
            success: false,
            code: 'TIME_CONFLICT',
            message: `Sir, you already have a boon at the same time (${conflict.startTime} – ${conflict.endTime}). Minimum 1 hour gap is required — you cannot accept this boon.`
          });
        }
      }
      if (workers.length >= needed) {
        shift.status = 'FILLED';
        shift.active = false;
        await shift.save();
        return res.status(409).json({ success: false, message: 'All slots for this shift are filled' });
      }

      const pay = Number(shift.pay) || 0;
      const feeQuote = await pricingService.acceptanceFeeForShift(shift);
      const fee = feeQuote.fee;
      const feePercent = feeQuote.feePercent;
      const reservedFees = await reservedDeferredFees(workerPhone, shift._id);
      if (pendingFees + reservedFees + fee > FEE_LIMIT) {
        return res.status(402).json({
          success: false,
          code: 'FEE_LIMIT_REACHED',
          message: `This task fee (₹${fee}, ${feePercent}%) would exceed the ₹${FEE_LIMIT} pending limit. Pay ₹${pendingFees} in wallet first.`,
          data: {
            taskFeePending: pendingFees,
            nextFee: fee,
            feePercent,
            feeLimit: FEE_LIMIT,
            walletBalance: Number(user.walletBalance) || 0
          }
        });
      }

      const acceptor = {
        phone: workerPhone,
        name: user.name || 'Doer',
        acceptedAt: new Date()
      };

      // ── ATOMIC CLAIM ──────────────────────────────────────────────────────────
      // Two doers tapping Accept at the same instant used to both pass the checks above
      // (each read "slot free") and both got confirmed. The slot is now claimed in ONE
      // database operation that only succeeds while a slot is still free, so exactly the
      // first request wins and everyone else is told it was just taken.
      const claimed = await Shift.findOneAndUpdate(
        {
          _id: shift._id,
          status: { $nin: ['CANCELLED', 'EXPIRED', 'FILLED'] },
          'acceptedWorkers.phone': { $ne: workerPhone },
          acceptedBy: { $ne: workerPhone },
          $expr: {
            $lt: [
              {
                $max: [
                  { $size: { $ifNull: ['$acceptedWorkers', []] } },
                  { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$acceptedBy', ''] } }, 0] }, 1, 0] }
                ]
              },
              needed
            ]
          }
        },
        {
          $push: { acceptedWorkers: acceptor },
          // Platform fee is charged when the work is COMPLETED, not now
          $addToSet: { feeDeferredWorkers: workerPhone }
        },
        { new: true }
      );

      if (!claimed) {
        const fresh = await Shift.findById(shift._id).select('status acceptedBy acceptedWorkers').lean();
        const mine =
          fresh &&
          (normalizePhone(fresh.acceptedBy) === workerPhone ||
            (fresh.acceptedWorkers || []).some((w) => normalizePhone(w && w.phone) === workerPhone));
        if (mine) {
          return res.status(409).json({ success: false, message: 'You already accepted this shift' });
        }
        if (fresh && fresh.status === 'CANCELLED') {
          return res.status(410).json({ success: false, code: 'BOON_CANCELLED', message: 'The poster has cancelled this boon' });
        }
        if (fresh && fresh.status === 'EXPIRED') {
          return res.status(409).json({ success: false, message: 'This boon has expired' });
        }
        console.log(`⛔ [ACCEPT] shift=${shift._id} doer=${workerPhone} lost the race — already taken`);
        return res.status(409).json({
          success: false,
          code: 'ALREADY_TAKEN',
          message: 'Sorry — another doer accepted this boon just before you.'
        });
      }

      // Legacy single-slot fields (older clients) — only the first doer sets them
      await Shift.updateOne(
        { _id: claimed._id, $or: [{ acceptedBy: null }, { acceptedBy: '' }, { acceptedBy: { $exists: false } }] },
        { $set: { acceptedBy: workerPhone, acceptedByName: acceptor.name, acceptedAt: acceptor.acceptedAt } }
      );
      const nowFilled = (claimed.acceptedWorkers || []).length >= needed;
      const extra = {};
      if (nowFilled) {
        extra.status = 'FILLED';
        extra.active = false;
      }
      if (!(Number(claimed.frenviFee) > 0)) extra.frenviFee = fee;
      if (Object.keys(extra).length) {
        await Shift.updateOne({ _id: claimed._id, status: { $nin: ['CANCELLED', 'EXPIRED'] } }, { $set: extra });
      }
      shift = await Shift.findById(claimed._id);

      // Boon is full → the other doers' "new matching boon" alerts for it are removed,
      // so nobody keeps getting (or tapping) a boon that is already taken.
      if (nowFilled) {
        try {
          const holders = (shift.acceptedWorkers || []).map((w) => normalizePhone(w && w.phone));
          await User.updateMany(
            {
              phone: { $nin: [normalizePhone(shift.posterPhone), ...holders] },
              'notifications.meta.shiftId': String(shift._id)
            },
            { $pull: { notifications: { 'meta.shiftId': String(shift._id), type: 'shift' } } }
          );
        } catch (cleanErr) {
          console.warn('⚠️ [ACCEPT] stale alert cleanup failed:', cleanErr && cleanErr.message);
        }
      }
      const paidFromWallet = 0;
      const addedToPending = 0;
      const posterPaysAmt = Math.round(Number(shift.posterPays || feeQuote.posterPays || 0) || (pay + fee));

      user.notifications = user.notifications || [];
      user.notifications.unshift({
        title: `Task confirmed — you earn ₹${pay}`,
        body:
          `${shift.role || 'Shift'} at ${shift.brand || 'the outlet'}. Poster pays ₹${posterPaysAmt} · your earnings ₹${pay}. ` +
          `The ₹${fee} platform fee is added to your Payments after the work is done — it is NOT cut from your earnings.`,
        type: 'shift',
        unread: true,
        meta: {
          kind: 'task_confirmed',
          shiftId: String(shift._id || ''),
          brand: shift.brand || '',
          role: shift.role || '',
          doerPay: pay,
          posterPays: posterPaysAmt,
          fee,
          feePercent,
          feeDeferred: true,
          feePaidFromWallet: false,
          redirect: 'my-shifts'
        },
        createdAt: new Date()
      });
      if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);
      await user.save();
      pushFcm(user, user.notifications && user.notifications[0]);

      // Notify the poster that somebody accepted their boon (redirects to Responses)
      try {
        const posterPhone = normalizePhone(shift.posterPhone);
        if (posterPhone.length === 10 && posterPhone !== workerPhone) {
          const poster = await User.findOne({ phone: posterPhone });
          if (poster) {
            const posterAmt = Number(shift.posterPays || pay || 0);
            // Only the doer's amount is shown in the notification
            const priceNote = `₹${pay.toLocaleString('en-IN')}`;
            pushUserNotification(poster, {
              title: 'Somebody accepted your boon!',
              body: `${acceptor.name} accepted ${shift.role || 'your boon'} at ${shift.brand || 'your outlet'} (${priceNote}). Tap to view Responses.`,
              type: 'boon_accepted',
              meta: {
                shiftId: String(shift._id || ''),
                doerPhone: workerPhone,
                doerName: acceptor.name,
                pay,
                posterPays: posterAmt,
                redirect: 'responses'
              }
            });
            await poster.save();
            pushFcm(poster, poster.notifications && poster.notifications[0]);
          }
        }
      } catch (notifyErr) {
        console.warn('⚠️ [ACCEPT] poster notify failed:', notifyErr && notifyErr.message);
      }

      console.log(
        `✅ [ACCEPT] shift=${shift._id} doer=${workerPhone} pay=₹${pay} fee=₹${fee} pending=₹${user.taskFeePending}`
      );
      broadcastShiftEvent(shift, 'accepted', [workerPhone], true);

      // DLT SMS — boon accepted (non-blocking)
      const boonLabel = [shift.brand, shift.role].filter(Boolean).join(' · ') || 'task';
      sendBoonAccepted(workerPhone, boonLabel).catch((e) => {
        console.warn('📱 [SMS] boon accepted failed:', e && e.message);
      });

      return res.json({
        success: true,
        message: paidFromWallet
          ? `Task accepted. You earn ₹${pay}.`
          : `Task accepted. You earn ₹${pay}. The ₹${fee} platform fee is added to your Payments after the work is done.`,
        data: {
          shift: shift.toObject ? shift.toObject() : shift,
          acceptedAt: new Date(),
          status: 'CONFIRMED',
          fee,
          feePercent,
          hours: feeQuote.hours,
          feePaidFromWallet: paidFromWallet,
          feeAddedToPending: addedToPending,
          taskFeePending: Number(user.taskFeePending) || 0,
          feeLimit: FEE_LIMIT,
          walletBalance: Number(user.walletBalance) || 0
        }
      });
    } catch (err) {
      console.error('Accept shift error:', err);
      return res.status(500).json({ success: false, message: 'Server error accepting shift' });
    }
  },

  /**
   * POST /api/shifts/:id/arrive
   * Doer checks in at the outlet. Only when within radius is START OTP revealed
   * (doer tells this code to the boon poster).
   */
  async arriveAtShift(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const lat = Number(req.body && req.body.lat);
      const lng = Number(req.body && req.body.lng);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return res.status(400).json({
          success: false,
          code: 'LOCATION_REQUIRED',
          message: 'Turn on location to confirm you reached the outlet'
        });
      }

      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (!isAssignedWorker(shift, phone)) {
        return res.status(403).json({ success: false, message: 'Only the accepted doer can check in' });
      }
      if (
        shift.workStatus === 'IN_PROGRESS' ||
        shift.workStatus === 'COMPLETION_PENDING' ||
        shift.workStatus === 'COMPLETED'
      ) {
        return res.json({
          success: true,
          message: 'Work already started',
          data: {
            workStatus: shift.workStatus,
            workStartedAt: shift.workStartedAt,
            alreadyStarted: true
          }
        });
      }

      const outletLat = Number(shift.lat);
      const outletLng = Number(shift.lng);
      if (!Number.isFinite(outletLat) || !Number.isFinite(outletLng)) {
        return res.status(400).json({
          success: false,
          message: 'This boon has no map pin — ask the poster to update the location'
        });
      }

      const distM = Math.round(haversineMeters(lat, lng, outletLat, outletLng));
      const radiusM = startOtpRadiusM();
      if (distM > radiusM) {
        return res.status(403).json({
          success: false,
          code: 'TOO_FAR',
          message: `You are about ${distM} m away. Get within ${radiusM} m of the outlet to unlock the start code.`,
          data: { distanceM: distM, radiusM }
        });
      }

      // Reuse unexpired OTP if doer taps again
      let otp = String(shift.startOtp || '');
      const stillValid =
        otp &&
        shift.startOtpExpires &&
        new Date(shift.startOtpExpires).getTime() > Date.now();
      if (!stillValid) {
        otp = String(Math.floor(1000 + Math.random() * 9000));
        shift.startOtp = otp;
        shift.startOtpExpires = new Date(Date.now() + 30 * 60 * 1000);
      }
      shift.workStatus = 'AWAITING_START';
      shift.doerArrivedAt = new Date();
      shift.doerArriveLat = lat;
      shift.doerArriveLng = lng;
      await shift.save();

      // Notify poster — they must enter the code the doer tells them
      try {
        const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
        if (poster) {
          poster.notifications = poster.notifications || [];
          poster.notifications.unshift({
            title: 'Doer arrived on site',
            body: `${shift.acceptedByName || 'Doer'} is at ${shift.brand || 'your outlet'}. Ask them for the 4-digit start code and enter it in Responses to begin.`,
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
          await poster.save();
        }
      } catch (e) { /* optional */ }

      console.log(
        `📍 [ARRIVE] shift=${shift._id} doer=${phone} dist=${distM}m otp=****`
      );

      broadcastShiftEvent(shift, 'arrived', [phone]);
      return res.json({
        success: true,
        message: 'You are at the outlet. Tell this code to the boon poster to start.',
        data: {
          shiftId: String(shift._id),
          workStatus: shift.workStatus,
          distanceM: distM,
          radiusM,
          outletLat,
          outletLng,
          startOtp: otp,
          startOtpExpires: shift.startOtpExpires,
          tellPoster: true
        }
      });
    } catch (err) {
      console.error('arriveAtShift error:', err);
      return res.status(500).json({ success: false, message: 'Server error checking arrival' });
    }
  },

  /**
   * POST /api/shifts/:id/confirm-start
   * Boon poster enters the start OTP (told by doer after geofence unlock).
   */
  async confirmStart(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const otp = String((req.body && (req.body.otp || req.body.startOtp)) || '').trim();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      if (!/^\d{4}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'Enter the 4-digit start code' });
      }

      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (normalizePhone(shift.posterPhone) !== phone) {
        return res.status(403).json({
          success: false,
          message: 'Only the boon poster can confirm start'
        });
      }
      if (
        shift.workStatus === 'IN_PROGRESS' ||
        shift.workStatus === 'COMPLETION_PENDING' ||
        shift.workStatus === 'COMPLETED'
      ) {
        return res.json({
          success: true,
          message: 'Work already started',
          data: { workStatus: shift.workStatus, workStartedAt: shift.workStartedAt }
        });
      }
      if (shift.workStatus !== 'AWAITING_START' || !shift.doerArrivedAt) {
        return res.status(400).json({
          success: false,
          code: 'DOER_NOT_ARRIVED',
          message: 'Wait until the doer reaches the outlet and unlocks the start code'
        });
      }
      if (
        !shift.startOtp ||
        !shift.startOtpExpires ||
        new Date(shift.startOtpExpires).getTime() < Date.now()
      ) {
        return res.status(400).json({
          success: false,
          code: 'OTP_EXPIRED',
          message: 'Start code expired. Ask the doer to tap “I’ve arrived” again.'
        });
      }
      if (String(shift.startOtp) !== otp) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_OTP',
          message: 'Incorrect start code. Ask the doer again.'
        });
      }

      shift.workStatus = 'IN_PROGRESS';
      shift.workStartedAt = new Date();
      shift.startOtp = '';
      shift.startOtpExpires = null;
      await shift.save();

      try {
        const doer = await User.findOne({ phone: normalizePhone(shift.acceptedBy) });
        if (doer) {
          doer.notifications = doer.notifications || [];
          doer.notifications.unshift({
            title: 'Work started',
            body: `${shift.posterName || 'Poster'} confirmed your start at ${shift.brand || 'the outlet'}. Good luck!`,
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (doer.notifications.length > 50) doer.notifications = doer.notifications.slice(0, 50);
          await doer.save();
        }
      } catch (e) { /* optional */ }

      console.log(`▶️ [START] shift=${shift._id} poster=${phone}`);
      broadcastShiftEvent(shift, 'started');

      return res.json({
        success: true,
        message: 'Boon started — work is in progress',
        data: {
          shiftId: String(shift._id),
          workStatus: shift.workStatus,
          workStartedAt: shift.workStartedAt
        }
      });
    } catch (err) {
      console.error('confirmStart error:', err);
      return res.status(500).json({ success: false, message: 'Server error confirming start' });
    }
  },

  /**
   * POST /api/shifts/:id/request-checkout
   * Worker finishes work → End OTP generated for POSTER (never returned to worker).
   */
  async requestCheckout(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const forceNew = !!(req.body && req.body.regenerate);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }

      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (!isAssignedWorker(shift, phone)) {
        return res.status(403).json({
          success: false,
          message: 'Only the assigned worker can request checkout'
        });
      }
      if (shift.workStatus === 'COMPLETED') {
        return res.json({
          success: true,
          message: 'Shift already completed',
          data: {
            workStatus: 'COMPLETED',
            completedAt: shift.completedAt,
            paymentStatus: shift.paymentStatus || 'NONE'
          }
        });
      }
      if (shift.workStatus !== 'IN_PROGRESS' && shift.workStatus !== 'COMPLETION_PENDING') {
        return res.status(400).json({
          success: false,
          code: 'NOT_IN_PROGRESS',
          message: 'Work must be in progress before requesting checkout'
        });
      }

      const stillValid =
        !forceNew &&
        shift.workStatus === 'COMPLETION_PENDING' &&
        shift.endOtpHash &&
        shift.endOtpExpires &&
        !shift.endOtpUsedAt &&
        new Date(shift.endOtpExpires).getTime() > Date.now();

      if (!stillValid) {
        const otp = makeEndOtp();
        shift.endOtpHash = hashEndOtp(otp, shift._id);
        shift.endOtpCode = otp; // poster-only display; cleared on verify
        shift.endOtpExpires = new Date(Date.now() + END_OTP_TTL_MS);
        shift.endOtpUsedAt = null;
        shift.endOtpWorkerPhone = phone;
        shift.checkoutRequestedAt = new Date();
        shift.workStatus = 'COMPLETION_PENDING';
        await shift.save();

        try {
          const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
          if (poster) {
            poster.notifications = poster.notifications || [];
            // Drop older checkout OTP notices for this boon so only the live code remains
            poster.notifications = poster.notifications.filter(
              (n) =>
                !(
                  n &&
                  n.meta &&
                  n.meta.kind === 'checkout_otp' &&
                  String(n.meta.shiftId || '') === String(shift._id)
                )
            );
            poster.notifications.unshift({
              title: `Checkout OTP: ${otp}`,
              body: `Tell ${shift.acceptedByName || 'the doer'} this code to finish the boon at ${
                shift.brand || 'your outlet'
              }.`,
              type: 'shift',
              unread: true,
              meta: {
                kind: 'checkout_otp',
                shiftId: String(shift._id),
                otp: String(otp),
                brand: shift.brand || ''
              },
              createdAt: new Date()
            });
            if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
            await poster.save();
          }
        } catch (e) { /* optional */ }

        console.log(`🏁 [CHECKOUT-REQ] shift=${shift._id} worker=${phone} ttlMs=${END_OTP_TTL_MS}`);
      }

      broadcastShiftEvent(shift, 'checkout_requested', [phone]);

      // Poster-only pop-up (any screen) with the live checkout OTP to read out to the doer
      try {
        if (shift.endOtpCode && shift.endOtpExpires && new Date(shift.endOtpExpires).getTime() > Date.now()) {
          realtimeBus.emitToPhones([shift.posterPhone], 'poster:checkout_otp', {
            shiftId: String(shift._id),
            otp: String(shift.endOtpCode),
            brand: shift.brand || '',
            role: shift.role || '',
            doerName: shift.acceptedByName || 'Doer',
            expiresAt: shift.endOtpExpires,
            ts: Date.now()
          });
        }
      } catch (_) {}
      return res.json({
        success: true,
        message:
          'Checkout requested. Ask the poster for the Worker Checkout OTP, then enter it here.',
        data: {
          shiftId: String(shift._id),
          workStatus: shift.workStatus,
          endOtpExpires: shift.endOtpExpires,
          checkoutRequestedAt: shift.checkoutRequestedAt,
          // Never return end OTP to the worker
          askPosterForOtp: true
        }
      });
    } catch (err) {
      console.error('requestCheckout error:', err);
      return res.status(500).json({ success: false, message: 'Server error requesting checkout' });
    }
  },

  /**
   * POST /api/shifts/:id/verify-end-otp
   * Worker enters End OTP (told by poster) → COMPLETED → payment selection unlocks.
   */
  async verifyEndOtp(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const otp = String((req.body && (req.body.otp || req.body.endOtp)) || '').trim();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      if (!/^\d{4}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'Enter the 4-digit checkout OTP' });
      }

      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (!isAssignedWorker(shift, phone)) {
        return res.status(403).json({
          success: false,
          message: 'Only the assigned worker can end this shift'
        });
      }
      if (shift.workStatus === 'COMPLETED') {
        const payAmounts = await resolveCheckoutPayAmounts(shift);
        return res.json({
          success: true,
          message: 'Shift already completed',
          data: {
            workStatus: 'COMPLETED',
            completedAt: shift.completedAt,
            paymentStatus: shift.paymentStatus || 'PENDING_SELECTION',
            openPaymentSelection: shift.paymentStatus !== 'CONFIRMED',
            ...payAmounts
          }
        });
      }
      if (shift.workStatus !== 'COMPLETION_PENDING') {
        return res.status(400).json({
          success: false,
          code: 'NOT_PENDING',
          message: 'Request checkout first so the poster can share the End OTP'
        });
      }
      if (shift.endOtpUsedAt) {
        return res.status(400).json({
          success: false,
          code: 'OTP_USED',
          message: 'This checkout OTP was already used'
        });
      }
      if (
        !shift.endOtpHash ||
        !shift.endOtpExpires ||
        new Date(shift.endOtpExpires).getTime() < Date.now()
      ) {
        return res.status(400).json({
          success: false,
          code: 'OTP_EXPIRED',
          message: 'Checkout OTP expired. Tap Finish Shift again to generate a new one for the poster.'
        });
      }
      if (shift.endOtpWorkerPhone && normalizePhone(shift.endOtpWorkerPhone) !== phone) {
        return res.status(403).json({
          success: false,
          message: 'This checkout OTP belongs to another worker'
        });
      }

      const expected = hashEndOtp(otp, shift._id);
      const got = String(shift.endOtpHash || '');
      const ea = Buffer.from(expected, 'utf8');
      const ga = Buffer.from(got, 'utf8');
      const otpOk = ea.length === ga.length && crypto.timingSafeEqual(ea, ga);
      if (!otpOk) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_OTP',
          message: 'Incorrect checkout OTP. Ask the poster again.'
        });
      }

      const completedAt = new Date();
      const started = shift.workStartedAt ? new Date(shift.workStartedAt).getTime() : null;
      const durationMin =
        started && completedAt.getTime() >= started
          ? Math.max(1, Math.round((completedAt.getTime() - started) / 60000))
          : Math.round((Number(shift.durationHours) || 1) * 60);

      shift.workStatus = 'COMPLETED';
      shift.completedAt = completedAt;
      shift.actualDurationMinutes = durationMin;
      shift.endOtpUsedAt = completedAt;
      shift.endOtpCode = '';
      shift.endOtpHash = '';
      shift.endOtpExpires = null;
      // Work is done → NOW the platform fee goes to the doer's Payments (wallet or pending dues)
      let feeCharged = 0;
      try {
        if (!Array.isArray(shift.feeChargedWorkers)) shift.feeChargedWorkers = [];
        const deferred = Array.isArray(shift.feeDeferredWorkers) ? shift.feeDeferredWorkers : [];
        if (deferred.includes(phone) && !shift.feeChargedWorkers.includes(phone)) {
          const worker = await User.findOne({ phone });
          if (worker) {
            const q = await pricingService.acceptanceFeeForShift(shift);
            const pay = Number(shift.pay) || 0;
            const posterPaysAmt = Math.round(Number(shift.posterPays) || pay + q.fee);
            const r = chargeDoerPlatformFee(worker, shift, {
              fee: q.fee,
              pay,
              posterPaysAmt,
              feePercent: q.feePercent,
              hours: q.hours
            });
            worker.notifications = worker.notifications || [];
            worker.notifications.unshift({
              title: `Work done — ₹${q.fee} platform fee added`,
              body: r.paidFromWallet > 0
                ? `₹${q.fee} platform fee for ${shift.brand || 'your boon'} was paid from your wallet. You earned ₹${pay}.`
                : `₹${q.fee} platform fee for ${shift.brand || 'your boon'} is added to your Payments. You earned ₹${pay} — the fee is not cut from it.`,
              type: 'pay',
              unread: true,
              meta: { kind: 'platform_fee', shiftId: String(shift._id || ''), fee: q.fee },
              createdAt: new Date()
            });
            if (worker.notifications.length > 50) worker.notifications = worker.notifications.slice(0, 50);
            await worker.save();
            shift.feeChargedWorkers.push(phone);
            feeCharged = q.fee;
          }
        }
      } catch (feeErr) {
        console.warn('⚠️ [END] platform fee charge failed:', feeErr && feeErr.message);
      }
      shift.paymentStatus = 'PENDING_SELECTION';
      shift.status = 'FILLED';
      shift.active = false;
      await shift.save();

      try {
        const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
        if (poster) {
          poster.notifications = (poster.notifications || []).filter(
            (n) =>
              !(
                n &&
                n.meta &&
                n.meta.kind === 'checkout_otp' &&
                String(n.meta.shiftId || '') === String(shift._id)
              )
          );
          poster.notifications.unshift({
            title: 'Shift completed',
            body: `${shift.acceptedByName || 'Worker'} verified checkout at ${
              shift.brand || 'your outlet'
            }.`,
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
          await poster.save();
        }
      } catch (e) { /* optional */ }

      console.log(`✅ [END] shift=${shift._id} worker=${phone} mins=${durationMin}`);

      broadcastShiftEvent(shift, 'completed', [phone]);
      const payAmounts = await resolveCheckoutPayAmounts(shift);
      return res.json({
        success: true,
        message: 'Shift successfully completed',
        data: {
          shiftId: String(shift._id),
          workStatus: 'COMPLETED',
          completedAt,
          actualDurationMinutes: durationMin,
          workStartedAt: shift.workStartedAt,
          brand: shift.brand,
          role: shift.role,
          paymentStatus: 'PENDING_SELECTION',
          openPaymentSelection: true,
          platformFeeCharged: feeCharged,
          ...payAmounts
        }
      });
    } catch (err) {
      console.error('verifyEndOtp error:', err);
      return res.status(500).json({ success: false, message: 'Server error verifying checkout OTP' });
    }
  },

  /**
   * POST /api/shifts/:id/confirm-payment
   * Worker selects Cash or UPI after COMPLETED.
   */
  async confirmPayment(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const id = req.params.id;
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const method = String((req.body && req.body.method) || '')
        .trim()
        .toUpperCase();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      if (method !== 'CASH' && method !== 'UPI') {
        return res.status(400).json({
          success: false,
          message: 'Select payment method: CASH or UPI'
        });
      }

      const shift = await Shift.findById(id);
      if (!shift) {
        return res.status(404).json({ success: false, message: 'Shift not found' });
      }
      if (!isAssignedWorker(shift, phone)) {
        return res.status(403).json({ success: false, message: 'Not your shift' });
      }
      if (shift.workStatus !== 'COMPLETED') {
        return res.status(400).json({
          success: false,
          message: 'Complete the shift with checkout OTP first'
        });
      }
      if (shift.paymentStatus === 'CONFIRMED') {
        return res.json({
          success: true,
          message: 'Payment already confirmed',
          data: {
            paymentStatus: 'CONFIRMED',
            paymentMethod: shift.paymentMethod,
            paymentConfirmedAt: shift.paymentConfirmedAt
          }
        });
      }

      shift.paymentMethod = method;
      shift.paymentStatus = 'CONFIRMED';
      shift.paymentConfirmedAt = new Date();
      await shift.save();
      broadcastShiftEvent(shift, 'payment_confirmed', [phone]);

      return res.json({
        success: true,
        message: method === 'CASH' ? 'Cash payment recorded' : 'UPI payment recorded',
        data: {
          shiftId: String(shift._id),
          paymentStatus: 'CONFIRMED',
          paymentMethod: method,
          paymentConfirmedAt: shift.paymentConfirmedAt,
          pay: shift.pay
        }
      });
    } catch (err) {
      console.error('confirmPayment error:', err);
      return res.status(500).json({ success: false, message: 'Server error confirming payment' });
    }
  },

  /**
   * POST /api/shifts/:id/poster-confirm-payment
   * Poster answers "Did you pay the doer?" (CASH or UPI) after the boon is COMPLETED.
   */
  async posterConfirmPayment(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const phone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const method = String((req.body && req.body.method) || '').trim().toUpperCase();
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Auth phone required' });
      }
      if (method !== 'CASH' && method !== 'UPI') {
        return res.status(400).json({ success: false, message: 'Select how you paid: CASH or UPI' });
      }
      const shift = await Shift.findById(req.params.id);
      if (!shift) return res.status(404).json({ success: false, message: 'Shift not found' });
      if (normalizePhone(shift.posterPhone) !== phone) {
        return res.status(403).json({ success: false, message: 'Not your boon' });
      }
      if (shift.workStatus !== 'COMPLETED') {
        return res.status(400).json({ success: false, message: 'Boon is not completed yet' });
      }
      if (shift.paymentStatus !== 'CONFIRMED') {
        return res.status(400).json({
          success: false,
          message: 'Wait until the doer marks cash or UPI, then confirm'
        });
      }
      if (shift.posterPaymentStatus !== 'CONFIRMED') {
        shift.posterPaymentStatus = 'CONFIRMED';
        shift.posterPaymentMethod = method;
        shift.posterPaymentConfirmedAt = new Date();
        await shift.save();
        broadcastShiftEvent(shift, 'poster_payment_confirmed', [phone]);
      }
      return res.json({
        success: true,
        message: 'Thanks — payment noted',
        data: {
          shiftId: String(shift._id),
          posterPaymentStatus: 'CONFIRMED',
          posterPaymentMethod: shift.posterPaymentMethod
        }
      });
    } catch (err) {
      console.error('posterConfirmPayment error:', err);
      return res.status(500).json({ success: false, message: 'Server error saving payment' });
    }
  },

  /**
   * Poster cancels an accepted worker from their boon (reopens the slot for other doers).
   * POST /api/shifts/:id/poster-cancel-worker
   */
  async posterCancelWorker(req, res) {
    try {
      const id = String((req.params && req.params.id) || '').trim();
      const posterPhone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const targetWorkerPhone = normalizePhone((req.body && req.body.workerPhone) || '');
      if (!id || posterPhone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Shift ID and poster auth required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const shift = await Shift.findById(id).catch(() => null);
      if (!shift) return res.status(404).json({ success: false, message: 'Boon not found' });
      if (normalizePhone(shift.posterPhone) !== posterPhone) {
        return res.status(403).json({ success: false, message: 'Only the poster can cancel a worker on this boon' });
      }
      if (shift.workStatus === 'COMPLETED') {
        return res.status(400).json({ success: false, message: 'Completed work cannot be cancelled' });
      }

      const workers = Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers.slice() : [];
      const removePhone = targetWorkerPhone || normalizePhone(shift.acceptedBy) || (workers[0] ? normalizePhone(workers[0].phone) : '');
      if (!removePhone) {
        return res.status(400).json({ success: false, message: 'No accepted worker on this boon' });
      }

      const remaining = workers.filter((w) => normalizePhone(w.phone) !== removePhone);
      shift.acceptedWorkers = remaining;
      if (remaining.length > 0) {
        shift.acceptedBy = normalizePhone(remaining[0].phone);
        shift.acceptedByName = remaining[0].name || '';
        shift.acceptedAt = remaining[0].acceptedAt || shift.acceptedAt;
      } else {
        shift.acceptedBy = null;
        shift.acceptedByName = '';
        shift.acceptedAt = null;
      }
      shift.status = 'LIVE';
      shift.active = true;
      shift.workStatus = 'NONE';
      shift.doerArrivedAt = null;
      shift.startOtp = '';
      shift.startOtpExpires = null;
      shift.cancelledByPhones = Array.isArray(shift.cancelledByPhones) ? shift.cancelledByPhones : [];
      if (!shift.cancelledByPhones.includes(removePhone)) {
        shift.cancelledByPhones.push(removePhone);
      }
      shift.feeDeferredWorkers = (shift.feeDeferredWorkers || []).filter((p) => normalizePhone(p) !== removePhone);
      shift.markModified('feeDeferredWorkers');
      shift.markModified('acceptedWorkers');
      shift.markModified('cancelledByPhones');
      await shift.save();

      // Notify the cancelled doer
      try {
        const doer = await User.findOne({ phone: removePhone });
        if (doer) {
          pushUserNotification(doer, {
            title: 'Booking cancelled by poster',
            body: `${shift.brand || 'The poster'} cancelled your ${shift.role || 'shift'} booking. You can accept other boons on Home.`,
            type: 'shift',
            meta: { shiftId: String(shift._id || '') }
          });
          await doer.save();
        }
      } catch (_) {}

      // Re-notify other nearby matching doers so the shift gets filled
      const matchNotify = await notifyMatchingDoers(shift, {
        reopened: true,
        excludePhone: removePhone
      });

      console.log(`🚫 [POSTER-CANCEL-WORKER] shift=${shift._id} poster=${posterPhone} removed=${removePhone} renotified=${matchNotify.notified}`);
      broadcastShiftEvent(shift, 'poster_cancelled_worker', [removePhone], true);
      return res.json({
        success: true,
        message: 'Worker cancelled. Your boon is live again for other nearby doers.',
        data: { shiftId: String(shift._id), status: shift.status, notifiedDoers: matchNotify.notified }
      });
    } catch (err) {
      console.error('posterCancelWorker error:', err);
      return res.status(500).json({ success: false, message: 'Could not cancel worker' });
    }
  },

  /**
   * Poster cancels the entire boon.
   * POST /api/shifts/:id/poster-cancel
   */
  async posterCancelShift(req, res) {
    try {
      const id = String((req.params && req.params.id) || '').trim();
      const posterPhone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      if (!id || posterPhone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Shift ID and poster auth required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const shift = await Shift.findById(id).catch(() => null);
      if (!shift) return res.status(404).json({ success: false, message: 'Boon not found' });
      if (normalizePhone(shift.posterPhone) !== posterPhone) {
        return res.status(403).json({ success: false, message: 'Only the poster can cancel this boon' });
      }
      if (shift.status === 'CANCELLED') {
        return res.status(409).json({ success: false, message: 'This boon is already cancelled' });
      }
      if (shift.status === 'EXPIRED') {
        return res.status(409).json({ success: false, message: 'This boon has already expired' });
      }
      if (
        shift.workStatus === 'COMPLETED' ||
        shift.workStatus === 'IN_PROGRESS' ||
        shift.workStatus === 'COMPLETION_PENDING' ||
        shift.workStatus === 'AWAITING_START' ||
        shift.doerArrivedAt
      ) {
        return res.status(400).json({
          success: false,
          message: 'This boon cannot be cancelled after the doer has arrived'
        });
      }

      // Free cancel until 30 mins before start; after that → ₹50 outstanding (must pay before next post)
      const startMs = shiftStartMsFromDoc(shift);
      // Only boons that are still open/accepted can incur the fee — never expired, rejected or draft ones
      const feeApplies = ['LIVE', 'SCHEDULED', 'FILLED'].includes(String(shift.status || '').toUpperCase());
      const lateCancel =
        feeApplies && startMs != null && startMs - Date.now() < POSTER_CANCEL_GRACE_MS;
      let lateFee = 0;
      let posterPenaltyPending = 0;

      if (lateCancel) {
        lateFee = POSTER_LATE_CANCEL_FEE;
        const poster = await User.findOne({ phone: posterPhone });
        if (poster) {
          poster.posterPenaltyPending = (Number(poster.posterPenaltyPending) || 0) + lateFee;
          poster.walletTransactions = poster.walletTransactions || [];
          poster.walletTransactions.unshift({
            type: 'penalty',
            amount: -lateFee,
            note: `Late cancellation charge (after 30‑min grace) · ${shift.brand || 'boon'}`,
            shiftId: String(shift._id || ''),
            createdAt: new Date()
          });
          poster.payouts = poster.payouts || [];
          poster.payouts.unshift({
            shiftId: String(shift._id || ''),
            brand: shift.brand || 'Frenvi',
            role: 'Late cancellation',
            kind: 'late_cancel',
            amount: -lateFee,
            hours: 0,
            paidAt: new Date(),
            note: `Outstanding −₹${lateFee} · cancel after grace · ${shift.brand || 'boon'}`,
            designation: String(shift.role || shift.designationTitle || '').trim(),
            startTime: String(shift.startTime || '').trim(),
            endTime: String(shift.endTime || '').trim(),
            shiftDate: String(shift.date || shift.shiftDateIso || '').trim(),
            side: 'poster'
          });
          pushUserNotification(poster, {
            title: `₹${lateFee} late cancellation charge`,
            body: `You cancelled after the 30‑min grace. Pay ₹${lateFee} in Wallet before posting another boon.`,
            type: 'pay',
            meta: {
              shiftId: String(shift._id || ''),
              penalty: lateFee,
              redirect: 'wallet'
            }
          });
          await poster.save();
          posterPenaltyPending = Number(poster.posterPenaltyPending) || lateFee;
        }
      }

      const affectedPhones = new Set();
      (Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers : []).forEach((w) => {
        const p = normalizePhone(w.phone);
        if (p.length === 10) affectedPhones.add(p);
      });
      const legacy = normalizePhone(shift.acceptedBy);
      if (legacy.length === 10) affectedPhones.add(legacy);

      const shiftSnapshot = shift.toObject ? shift.toObject() : { ...shift };
      // Always keep the record (never hard-delete) so it shows in the poster's History as
      // "Cancelled by you" — and accepted doers still see "Poster cancelled this boon".
      shift.status = 'CANCELLED';
      shift.active = false;
      shift.cancelledBy = 'POSTER';
      shift.cancelledAt = new Date();
      shift.cancelFee = lateFee;
      shift.boosted = false;
      await shift.save();
      shiftSnapshot.status = 'CANCELLED';

      // Other doers (who never accepted) get NO cancel notice — and their old
      // "new matching boon" alerts for this boon are removed so nothing stale is left.
      try {
        await User.updateMany(
          {
            phone: { $nin: [posterPhone, ...Array.from(affectedPhones)] },
            'notifications.meta.shiftId': String(shiftSnapshot._id || '')
          },
          { $pull: { notifications: { 'meta.shiftId': String(shiftSnapshot._id || '') } } }
        );
      } catch (e) {
        console.warn('poster-cancel: stale notification cleanup failed:', e && e.message);
      }

      for (const p of affectedPhones) {
        try {
          const doer = await User.findOne({ phone: p });
          if (doer) {
            pushUserNotification(doer, {
              title: 'Boon cancelled by the poster',
              body: `${shiftSnapshot.brand || 'The poster'} has cancelled the ${shiftSnapshot.role || 'boon'} you accepted. Check Home for other boons.`,
              type: 'shift',
              meta: {
                shiftId: String(shiftSnapshot._id || ''),
                cancelledBy: 'POSTER',
                redirect: 'my-shifts'
              }
            });
            await doer.save();
          }
        } catch (_) {}
      }

      console.log(
        `🗑 [POSTER-DELETE-BOON] shift=${shiftSnapshot._id} poster=${posterPhone} lateFee=₹${lateFee} notified=${affectedPhones.size}`
      );
      broadcastShiftEvent(shiftSnapshot, 'poster_deleted_boon', Array.from(affectedPhones), true);
      return res.json({
        success: true,
        message: lateFee
          ? `Boon cancelled. ₹${lateFee} late cancellation is due in Wallet — pay it before posting again.`
          : 'Boon cancelled.',
        data: {
          shiftId: String(shiftSnapshot._id),
          deleted: false,
          cancelled: true,
          lateCancel: !!lateFee,
          lateCancelFee: lateFee,
          posterPenaltyPending
        }
      });
    } catch (err) {
      console.error('posterCancelShift error:', err);
      return res.status(500).json({ success: false, message: 'Could not cancel boon' });
    }
  },

  /**
   * Poster (or doer) reports an issue on a shift — shown in Admin Reports.
   * POST /api/shifts/:id/report
   */
  async reportShiftUser(req, res) {
    try {
      const id = String((req.params && req.params.id) || '').trim();
      const reporterPhone = normalizePhone((req.auth && req.auth.phone) || (req.body && req.body.phone));
      const reason = String((req.body && req.body.reason) || '').trim();
      const note = String((req.body && req.body.note) || '').trim().slice(0, 600);
      const targetDoerPhone = normalizePhone((req.body && req.body.doerPhone) || '');
      if (!id || reporterPhone.length !== 10 || !reason) {
        return res.status(400).json({ success: false, message: 'Shift ID, auth, and reason are required' });
      }
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const shift = await Shift.findById(id).catch(() => null);
      if (!shift) return res.status(404).json({ success: false, message: 'Boon not found' });

      const posterPhone = normalizePhone(shift.posterPhone);
      const reportedBy = reporterPhone === posterPhone ? 'POSTER' : 'DOER';
      const workers = Array.isArray(shift.acceptedWorkers) ? shift.acceptedWorkers : [];
      const matchedWorker =
        workers.find((w) => normalizePhone(w.phone) === targetDoerPhone) || workers[0] || null;
      const doerPhone =
        targetDoerPhone ||
        (matchedWorker ? normalizePhone(matchedWorker.phone) : normalizePhone(shift.acceptedBy));
      const doerName =
        (matchedWorker && matchedWorker.name) || shift.acceptedByName || 'Doer';

      const doc = await Report.create({
        shiftId: String(shift._id),
        brand: shift.brand || '',
        role: shift.role || '',
        location: shift.location || '',
        pay: Number(shift.pay || 0),
        date: shift.date || '',
        posterPhone,
        posterName: shift.posterName || shift.brand || 'Poster',
        doerPhone,
        doerName,
        reportedBy,
        reason,
        note,
        status: 'OPEN'
      });

      console.log(`🚩 [REPORT] id=${doc._id} shift=${shift._id} by=${reportedBy} reason="${reason}" doer=${doerPhone}`);
      return res.json({
        success: true,
        message: 'Report submitted to Frenvi Admin. Our team will review and contact both parties.',
        data: doc
      });
    } catch (err) {
      console.error('reportShiftUser error:', err);
      return res.status(500).json({ success: false, message: 'Could not submit report' });
    }
  },

  /**
   * Admin — list all reports.
   * GET /api/shifts/admin/reports
   */
  async getAdminReports(req, res) {
    try {
      if (!isConnected()) {
        return res.status(503).json({ success: false, message: 'Database offline' });
      }
      const rows = await Report.find({}).sort({ createdAt: -1 }).limit(200).lean();
      return res.json({ success: true, data: rows });
    } catch (err) {
      console.error('getAdminReports error:', err);
      return res.status(500).json({ success: false, message: 'Could not load reports' });
    }
  },

  /**
   * Admin — update report status / admin note.
   * PATCH /api/shifts/admin/reports/:reportId
   */
  async updateAdminReport(req, res) {
    try {
      const reportId = String((req.params && req.params.reportId) || '').trim();
      const status = String((req.body && req.body.status) || '').toUpperCase();
      const adminNote = req.body && req.body.adminNote != null ? String(req.body.adminNote).trim().slice(0, 600) : undefined;
      const resolvedBy = String((req.body && req.body.resolvedBy) || 'Frenvi Admin').trim();
      if (!reportId) return res.status(400).json({ success: false, message: 'Report ID required' });
      if (!isConnected()) return res.status(503).json({ success: false, message: 'Database offline' });

      const report = await Report.findById(reportId).catch(() => null);
      if (!report) return res.status(404).json({ success: false, message: 'Report not found' });

      if (['OPEN', 'REVIEWED', 'RESOLVED'].includes(status)) {
        report.status = status;
        if (status === 'RESOLVED') {
          report.resolvedBy = resolvedBy;
          report.resolvedAt = new Date();
        }
      }
      if (adminNote !== undefined) report.adminNote = adminNote;
      await report.save();
      return res.json({ success: true, data: report });
    } catch (err) {
      console.error('updateAdminReport error:', err);
      return res.status(500).json({ success: false, message: 'Could not update report' });
    }
  },

  /**
   * Poster rates a worker after the boon is completed.
   * POST /api/shifts/:id/rate  { workerPhone, workerName, stars, comment }
   */
  async rateShift(req, res) {
    try {
      const id = String((req.params && req.params.id) || '').trim();
      const posterPhone = normalizePhone((req.user && req.user.phone) || '');
      const workerPhone = normalizePhone((req.body && (req.body.workerPhone || req.body.doerPhone)) || '');
      const workerName = String((req.body && (req.body.workerName || req.body.doerName)) || '').trim().slice(0, 80);
      const stars = Math.round(Number(req.body && req.body.stars));
      const comment = String((req.body && req.body.comment) || '').trim().slice(0, 400);

      if (!id) return res.status(400).json({ success: false, message: 'Shift ID required' });
      if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
        return res.status(400).json({ success: false, message: 'Please select a rating between 1 and 5 stars' });
      }
      if (!isConnected()) return res.status(503).json({ success: false, message: 'Database offline' });

      const shift = await Shift.findById(id).catch(() => null);
      if (!shift) return res.status(404).json({ success: false, message: 'Boon not found' });
      if (posterPhone && normalizePhone(shift.posterPhone) !== posterPhone) {
        return res.status(403).json({ success: false, message: 'Only the boon poster can rate this worker' });
      }
      if (String(shift.workStatus || '').toUpperCase() !== 'COMPLETED') {
        return res.status(400).json({ success: false, message: 'You can rate only after the boon is completed' });
      }

      if (!Array.isArray(shift.workerRatings)) shift.workerRatings = [];
      const idx = shift.workerRatings.findIndex(
        (r) => normalizePhone(r.workerPhone) === workerPhone
      );
      const entry = {
        workerPhone: workerPhone || normalizePhone(shift.acceptedBy || ''),
        workerName: workerName || shift.acceptedByName || 'Doer',
        stars,
        comment,
        ratedAt: new Date()
      };
      if (idx >= 0) {
        shift.workerRatings[idx] = entry;
      } else {
        shift.workerRatings.push(entry);
      }
      await shift.save();
      return res.json({ success: true, data: shift });
    } catch (err) {
      console.error('rateShift error:', err);
      return res.status(500).json({ success: false, message: 'Could not save rating' });
    }
  }
};

// Exposed for scripts/test-schedule.js
shiftController.__scheduling = { postingWindowError, scheduledHoursFromTimes, SAME_DAY_MSG };

module.exports = shiftController;
