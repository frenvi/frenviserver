<<<<<<< HEAD
const crypto = require('crypto');
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
const Shift = require('../models/Shift');
const User = require('../models/User');
const { isConnected } = require('../config/db');
const { isConfirmedUnderage, MINOR_MESSAGE } = require('../utils/ageFromDob');
const {
  uploadOutletPhoto,
  resolveShiftImage,
  logoPublicId,
  deliveryUrl,
  isConfigured: isCloudinaryConfigured
} = require('../services/cloudinaryMedia');
const { sendBoonAccepted } = require('../services/smsService');

<<<<<<< HEAD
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

=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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

<<<<<<< HEAD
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

=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
  const n = Number(process.env.START_OTP_RADIUS_M || 200);
  return Number.isFinite(n) && n > 30 ? n : 200;
}

<<<<<<< HEAD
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
  const boosted = !!(opts && opts.boosted);
  const title = boosted ? 'Boosted match near you' : 'New matching boon nearby';
  const roleLabel = shift.role || shift.designationTitle || 'shift';
  const brandLabel = shift.brand || 'an outlet';
  const shiftLat = Number(shift.lat);
  const shiftLng = Number(shift.lng);

  const query = {
    verified: true,
    assessedDesignationIds: designationId
  };
  if (posterPhone.length === 10) query.phone = { $ne: posterPhone };

  const users = await User.find(query).limit(300);
  let notified = 0;
  let skippedRadius = 0;
  let skippedNoLocation = 0;

  for (const u of users) {
    try {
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
      const body = boosted
        ? `${brandLabel} boosted a ${roleLabel} boon (${distLabel}${radiusLabel ? ', ' + radiusLabel : ''}). Open Home to accept.`
        : `${brandLabel} posted a ${roleLabel} boon (${distLabel}${radiusLabel ? ', ' + radiusLabel : ''}). Open Home to apply.`;

      pushUserNotification(u, {
        title,
        body,
        type: 'shift',
        meta: {
          shiftId: String(shift._id || ''),
          designationId,
          boosted: !!boosted,
          distanceKm: geo.distanceKm,
          workRadiusKm: geo.radiusKm
        }
      });
      await u.save();
      notified += 1;
    } catch (e) { /* continue */ }
  }
  console.log(
    `📣 [MATCH-NOTIFY] shift=${shift._id} desig=${designationId} notified=${notified} outOfRadius=${skippedRadius} noLoc=${skippedNoLocation} boosted=${!!boosted}`
  );
  return { notified, skippedRadius, skippedNoLocation };
}

async function notifyPosterBoonLive(shift) {
  try {
    const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
    if (!poster) return;
    pushUserNotification(poster, {
      title: 'Your boon is live',
      body: `${shift.role || 'Boon'} at ${shift.brand || 'your outlet'} is now live on FRENVI. Matching assessed doers in their work radius were notified.`,
      type: 'shift',
      meta: { shiftId: String(shift._id || '') }
    });
    await poster.save();
  } catch (e) { /* optional */ }
}

async function promoteScheduledShifts() {
  try {
    if (!isConnected()) return;
    const due = await Shift.find({
      status: 'SCHEDULED',
      scheduledAt: { $lte: new Date() }
    }).limit(50);
    for (const shift of due) {
      shift.status = 'LIVE';
      shift.active = true;
      await shift.save();
      await notifyPosterBoonLive(shift);
      await notifyMatchingDoers(shift);
    }
=======
async function promoteScheduledShifts() {
  try {
    if (!isConnected()) return;
    await Shift.updateMany(
      { status: 'SCHEDULED', scheduledAt: { $lte: new Date() } },
      { $set: { status: 'LIVE', active: true } }
    );
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
  } catch (e) { /* ignore */ }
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
  const pay = Number(body.pay);
  if (!Number.isFinite(pay) || pay < 50) errors.push('Pay must be at least ₹50');
  const phone = normalizePhone(body.posterPhone || body.phone);
  if (phone.length !== 10) errors.push('Valid poster phone is required');
  return { errors, phone, pay };
}

const shiftController = {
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
<<<<<<< HEAD
      // matchMine=1 (default when assessed) → only jobs for assessed designations
      const matchMineRaw = String(req.query.matchMine || '').toLowerCase();

      let workerScore = 0;
      let isVerified = false;
      let workerGender = '';
      let assessedDesignationIds = [];
      let workerLat = null;
      let workerLng = null;
      let workRadiusKm = 6;
=======

      let workerScore = 0;
      let isVerified = false;
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14

      if (phone) {
        try {
          const user = await User.findOne({ phone: normalizePhone(phone) });
          if (user) {
            isVerified = user.verified || false;
            workerScore = (user.skillEvaluation && user.skillEvaluation.score) || 0;
<<<<<<< HEAD
            workerGender = normalizeGender(user.kycGender);
            assessedDesignationIds = await ensureAssessedDesignations(user);
            if (Number.isFinite(Number(user.lat)) && Number.isFinite(Number(user.lng))) {
              workerLat = Number(user.lat);
              workerLng = Number(user.lng);
            }
            workRadiusKm = Math.max(1, Math.min(50, Number(user.workRadiusKm) || 6));
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
          }
        } catch (e) { /* ignore */ }
      }

<<<<<<< HEAD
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

=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      let shifts = [];
      try {
        const query = { active: true, status: status || 'LIVE' };
        if (industryId) query.industryId = industryId;
        if (designationId) query.designationId = designationId;
<<<<<<< HEAD
        else if (filterToAssessed) query.designationId = { $in: assessedDesignationIds };
        if (category && category !== 'all') query.category = category;

        // Boosted / urgent first, then newest
        shifts = await Shift.find(query)
          .sort({ boosted: -1, boostedAt: -1, urgent: -1, createdAt: -1, pay: -1 })
          .limit(100);
=======
        if (category && category !== 'all') query.category = category;

        shifts = await Shift.find(query).sort({ createdAt: -1, pay: -1 }).limit(100);
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      } catch (dbErr) {
        console.warn('getShifts DB error:', dbErr && dbErr.message);
        shifts = [];
      }

<<<<<<< HEAD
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
=======
      const enriched = shifts.map((shift) => {
        const s = shift.toObject ? shift.toObject() : { ...shift };
        const eligible = isVerified
          ? workerScore >= (s.minScoreRequired || 30)
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
<<<<<<< HEAD
          boosted: !!s.boosted,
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
=======
          eligible,
          lockedReason: eligible
            ? null
            : (isVerified
              ? `Requires Assessment score of ${s.minScoreRequired}+ (Your score: ${workerScore})`
              : 'Requires FRENVI Skill Verification')
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
        };
      });

      return res.json({
        success: true,
        data: enriched,
<<<<<<< HEAD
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
=======
        workerMeta: { isVerified, workerScore }
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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

      const durationHours = Math.max(1, Math.min(16, Number(body.durationHours) || 6));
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
        pay,
        durationHours,
<<<<<<< HEAD
        workersNeeded: Math.max(1, Math.min(3, Number(body.workersNeeded) || 1)),
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
          : 30,
        status,
        scheduledAt,
        active: status === 'LIVE',
<<<<<<< HEAD
        acceptedWorkers: [],
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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

<<<<<<< HEAD
      await notifyPosterBoonLive(shift);
      const matchNotify = await notifyMatchingDoers(shift);

      console.log(
        `✅ [BOON APPROVE] id=${shift._id} by=${reviewer} matchNotified=${matchNotify.notified}`
      );
=======
      try {
        const poster = await User.findOne({ phone: shift.posterPhone });
        if (poster) {
          poster.notifications = poster.notifications || [];
          poster.notifications.unshift({
            title: 'Your boon is live',
            body: `${shift.role || 'Boon'} at ${shift.brand || 'your outlet'} is now live on FRENVI.`,
            type: 'shift',
            unread: true,
            createdAt: new Date()
          });
          if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
          await poster.save();
        }
      } catch (e) { /* optional */ }

      console.log(`✅ [BOON APPROVE] id=${shift._id} by=${reviewer}`);
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      const data = shift.toObject ? shift.toObject() : shift;
      return res.json({
        success: true,
        message: 'Boon approved — now live',
<<<<<<< HEAD
        data: {
          ...data,
          id: String(shift._id),
          matchingDoersNotified: matchNotify.notified
        }
=======
        data: { ...data, id: String(shift._id) }
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
      const reason = String((req.body && req.body.reason) || 'Does not meet Frenvi guidelines').trim();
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
      shift.rejectReason = reason;
      shift.adminFeedback = reason;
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
      if (body.pay != null) {
        const pay = Number(body.pay);
        if (!Number.isFinite(pay) || pay < 50) {
          return res.status(400).json({ success: false, message: 'Pay must be at least ₹50' });
        }
        shift.pay = pay;
      }
      if (body.durationHours != null) {
        shift.durationHours = Math.max(1, Math.min(16, Number(body.durationHours) || shift.durationHours));
      }
      if (body.lat != null && Number.isFinite(Number(body.lat))) shift.lat = Number(body.lat);
      if (body.lng != null && Number.isFinite(Number(body.lng))) shift.lng = Number(body.lng);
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

      shift.status = 'NEEDS_CHANGES';
      shift.active = false;
      shift.adminFeedback = feedback.slice(0, 1000);
      shift.feedbackAt = new Date();
      shift.reviewedAt = new Date();
      shift.reviewedBy = reviewer;
      shift.rejectReason = feedback.slice(0, 500);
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
        'posterName'
      ];
      textFields.forEach((key) => {
        if (body[key] != null) shift[key] = String(body[key]).trim();
      });
      if (body.pay != null) {
        const pay = Number(body.pay);
        if (!Number.isFinite(pay) || pay < 50) {
          return res.status(400).json({ success: false, message: 'Pay must be at least ₹50' });
        }
        shift.pay = pay;
      }
      if (body.durationHours != null) {
        shift.durationHours = Math.max(1, Math.min(16, Number(body.durationHours) || shift.durationHours));
      }
      if (body.lat != null && Number.isFinite(Number(body.lat))) shift.lat = Number(body.lat);
      if (body.lng != null && Number.isFinite(Number(body.lng))) shift.lng = Number(body.lng);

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
<<<<<<< HEAD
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

      shift.boosted = true;
      shift.urgent = true;
      shift.boostedAt = new Date();
      await shift.save();

      const matchNotify = await notifyMatchingDoers(shift, { boosted: true });

      return res.json({
        success: true,
        message: `Boon boosted — ${matchNotify.notified} matching doer${matchNotify.notified === 1 ? '' : 's'} notified`,
        data: {
          shiftId: String(shift._id),
          boosted: true,
          boostedAt: shift.boostedAt,
          matchingDoersNotified: matchNotify.notified
        }
      });
    } catch (err) {
      console.error('boostShift error:', err);
      return res.status(500).json({ success: false, message: 'Server error boosting boon' });
    }
  },

=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
  async getMyShifts(req, res) {
    try {
      await promoteScheduledShifts();
      const phone = normalizePhone((req.auth && req.auth.phone) || req.query.phone);
      if (!phone) {
        return res.status(400).json({ success: false, message: 'phone is required' });
      }

      let shifts = [];
      try {
        shifts = await Shift.find({ posterPhone: phone }).sort({ createdAt: -1 }).limit(50).lean();
      } catch (e) {
        console.warn('getMyPostedShifts DB error:', e && e.message);
        shifts = [];
      }

      const acceptorPhones = [
        ...new Set(shifts.map((s) => normalizePhone(s.acceptedBy)).filter((p) => p.length === 10))
      ];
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
        const accPhone = normalizePhone(s.acceptedBy);
        const u = usersByPhone[accPhone];
        const acceptor = accPhone
          ? {
              phone: accPhone,
              name: s.acceptedByName || (u && u.name) || 'Doer',
              score: (u && u.skillEvaluation && u.skillEvaluation.score) || null,
              grade: (u && u.skillEvaluation && u.skillEvaluation.grade) || ''
            }
          : null;
<<<<<<< HEAD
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
=======
        // Never expose startOtp to poster list — they must hear it from the doer
        const { startOtp, ...safe } = s;
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
        return {
          ...safe,
          id: String(s._id),
          photo,
          logoUrl: deliveryUrl(
            logoPublicId(s.logoUrl || s.brand || 'frenvi_logo'),
            'f_auto,q_auto,c_fill,w_240,h_240'
          ),
          acceptor,
<<<<<<< HEAD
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
          urgent: !!(s.urgent || s.boosted)
=======
          workStatus: s.workStatus || 'NONE',
          doerArrivedAt: s.doerArrivedAt || null,
          workStartedAt: s.workStartedAt || null,
          awaitingStartCode: s.workStatus === 'AWAITING_START'
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
   * Requires Aadhaar KYC + skill assessment. Charges 5% task fee into pending wallet fees.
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
      if (shift.status === 'FILLED') {
        return res.status(409).json({ success: false, message: 'Shift already filled' });
      }

<<<<<<< HEAD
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
      if (workers.some((w) => String(w.phone) === workerPhone) || shift.acceptedBy === workerPhone) {
        return res.status(409).json({ success: false, message: 'You already accepted this shift' });
      }
      if (workers.length >= needed) {
        shift.status = 'FILLED';
        shift.active = false;
        await shift.save();
        return res.status(409).json({ success: false, message: 'All slots for this shift are filled' });
      }

=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      const pay = Number(shift.pay) || 0;
      const fee = Math.max(1, Math.round(pay * 0.05));
      if (pendingFees + fee > FEE_LIMIT) {
        return res.status(402).json({
          success: false,
          code: 'FEE_LIMIT_REACHED',
          message: `This task fee (₹${fee}) would exceed the ₹${FEE_LIMIT} pending limit. Pay ₹${pendingFees} in wallet first.`,
          data: {
            taskFeePending: pendingFees,
            nextFee: fee,
            feeLimit: FEE_LIMIT,
            walletBalance: Number(user.walletBalance) || 0
          }
        });
      }

<<<<<<< HEAD
      const acceptor = {
        phone: workerPhone,
        name: user.name || 'Doer',
        acceptedAt: new Date()
      };
      workers.push(acceptor);
      shift.acceptedWorkers = workers;
      // Keep legacy single-slot fields for older clients
      if (!shift.acceptedBy) {
        shift.acceptedBy = workerPhone;
        shift.acceptedByName = acceptor.name;
        shift.acceptedAt = acceptor.acceptedAt;
      }
      if (workers.length >= needed) {
        shift.status = 'FILLED';
        shift.active = false;
      }
=======
      shift.status = 'FILLED';
      shift.acceptedBy = workerPhone;
      shift.acceptedByName = user.name || 'Doer';
      shift.acceptedAt = new Date();
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      await shift.save();

      const wallet = Number(user.walletBalance) || 0;
      let paidFromWallet = 0;
      let addedToPending = fee;
      if (wallet >= fee) {
        user.walletBalance = wallet - fee;
        paidFromWallet = fee;
        addedToPending = 0;
        user.payouts = user.payouts || [];
        user.payouts.unshift({
          shiftId: String(shift._id || ''),
          brand: shift.brand || '',
          role: shift.role || '',
          amount: -fee,
          hours: 0,
          paidAt: new Date(),
          note: `5% acceptance fee for ${shift.brand || 'task'} (₹${pay})`
        });
      } else {
        user.taskFeePending = pendingFees + fee;
        user.payouts = user.payouts || [];
        user.payouts.unshift({
          shiftId: String(shift._id || ''),
          brand: shift.brand || '',
          role: shift.role || '',
          amount: -fee,
          hours: 0,
          paidAt: new Date(),
          note: `5% acceptance fee pending (₹${fee}) for ${shift.brand || 'task'}`
        });
      }

      user.notifications = user.notifications || [];
      user.notifications.unshift({
        title: `Task confirmed — ${shift.brand || 'Outlet'}`,
        body: `${shift.role || 'Shift'} · ₹${pay} · fee ₹${fee} (5%)${paidFromWallet ? ' paid from wallet' : ' added to pending fees'}`,
        type: 'shift',
        unread: true,
        createdAt: new Date()
      });
      if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);
      await user.save();

      console.log(
        `✅ [ACCEPT] shift=${shift._id} doer=${workerPhone} pay=₹${pay} fee=₹${fee} pending=₹${user.taskFeePending}`
      );

      // DLT SMS — boon accepted (non-blocking)
      const boonLabel = [shift.brand, shift.role].filter(Boolean).join(' · ') || 'task';
      sendBoonAccepted(workerPhone, boonLabel).catch((e) => {
        console.warn('📱 [SMS] boon accepted failed:', e && e.message);
      });

      return res.json({
        success: true,
        message: paidFromWallet
          ? `Task accepted. ₹${fee} (5%) fee deducted from wallet.`
          : `Task accepted. ₹${fee} (5%) fee added to pending (pay by ₹${FEE_LIMIT} limit).`,
        data: {
          shift: shift.toObject ? shift.toObject() : shift,
          acceptedAt: new Date(),
          status: 'CONFIRMED',
          fee,
          feePercent: 5,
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
<<<<<<< HEAD
      if (!isAssignedWorker(shift, phone)) {
        return res.status(403).json({ success: false, message: 'Only the accepted doer can check in' });
      }
      if (
        shift.workStatus === 'IN_PROGRESS' ||
        shift.workStatus === 'COMPLETION_PENDING' ||
        shift.workStatus === 'COMPLETED'
      ) {
=======
      if (normalizePhone(shift.acceptedBy) !== phone) {
        return res.status(403).json({ success: false, message: 'Only the accepted doer can check in' });
      }
      if (shift.workStatus === 'IN_PROGRESS' || shift.workStatus === 'COMPLETED') {
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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

      return res.json({
        success: true,
        message: 'You are at the outlet. Tell this code to the boon poster to start.',
        data: {
          shiftId: String(shift._id),
          workStatus: shift.workStatus,
          distanceM: distM,
          radiusM,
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
<<<<<<< HEAD
      if (
        shift.workStatus === 'IN_PROGRESS' ||
        shift.workStatus === 'COMPLETION_PENDING' ||
        shift.workStatus === 'COMPLETED'
      ) {
=======
      if (shift.workStatus === 'IN_PROGRESS' || shift.workStatus === 'COMPLETED') {
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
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
<<<<<<< HEAD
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
            poster.notifications.unshift({
              title: 'Worker checkout OTP ready',
              body: `${shift.acceptedByName || 'Worker'} requested checkout at ${
                shift.brand || 'your outlet'
              }. Open Responses and share the Worker Checkout OTP with them.`,
              type: 'shift',
              unread: true,
              createdAt: new Date()
            });
            if (poster.notifications.length > 50) poster.notifications = poster.notifications.slice(0, 50);
            await poster.save();
          }
        } catch (e) { /* optional */ }

        console.log(`🏁 [CHECKOUT-REQ] shift=${shift._id} worker=${phone} ttlMs=${END_OTP_TTL_MS}`);
      }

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
        return res.json({
          success: true,
          message: 'Shift already completed',
          data: {
            workStatus: 'COMPLETED',
            completedAt: shift.completedAt,
            paymentStatus: shift.paymentStatus || 'PENDING_SELECTION',
            openPaymentSelection: shift.paymentStatus !== 'CONFIRMED'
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
      shift.paymentStatus = 'PENDING_SELECTION';
      shift.status = 'FILLED';
      shift.active = false;
      await shift.save();

      try {
        const poster = await User.findOne({ phone: normalizePhone(shift.posterPhone) });
        if (poster) {
          poster.notifications = poster.notifications || [];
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

      return res.json({
        success: true,
        message: 'Shift successfully completed',
        data: {
          shiftId: String(shift._id),
          workStatus: 'COMPLETED',
          completedAt,
          actualDurationMinutes: durationMin,
          workStartedAt: shift.workStartedAt,
          pay: shift.pay,
          brand: shift.brand,
          role: shift.role,
          paymentStatus: 'PENDING_SELECTION',
          openPaymentSelection: true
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
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
  }
};

module.exports = shiftController;
