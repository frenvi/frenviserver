const Shift = require('../models/Shift');
const Assessment = require('../models/Assessment');
const User = require('../models/User');
const fcmService = require('./fcmService');
const { isConnected } = require('../config/db');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const BOON_OFFSETS_MIN = [30, 15, 5];
const ASSESS_OFFSETS_MIN = [30, 10, 5];
const TICK_MS = 30 * 1000;

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

function istYmdFromMs(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function parseClock(raw) {
  const tm = String(raw || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!tm) return null;
  let hh = parseInt(tm[1], 10);
  const mm = parseInt(tm[2], 10) || 0;
  const ap = (tm[3] || '').toUpperCase();
  if (ap === 'PM' && hh < 12) hh += 12;
  if (ap === 'AM' && hh === 12) hh = 0;
  if (hh > 23 || mm > 59) return null;
  return { hh, mm };
}

function istWallMs(ymd, clock) {
  if (!ymd || !clock) return null;
  return Date.UTC(ymd.y, ymd.m - 1, ymd.d, clock.hh, clock.mm, 0, 0) - IST_OFFSET_MS;
}

function shiftStartMs(shift) {
  try {
    let ymd = null;
    const iso = String((shift && shift.shiftDateIso) || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) {
      ymd = { y: +iso[1], m: +iso[2], d: +iso[3] };
    } else if (shift && shift.date) {
      const raw = String(shift.date).trim();
      if (/^today$/i.test(raw)) ymd = istYmdFromMs(Date.now());
      else if (/^tomorrow$/i.test(raw)) ymd = istYmdFromMs(Date.now() + 24 * 60 * 60 * 1000);
      else {
        const parsed = Date.parse(raw + ' 12:00:00 GMT+0530');
        const parsed2 = Number.isNaN(parsed) ? Date.parse(raw) : parsed;
        if (!Number.isNaN(parsed2)) ymd = istYmdFromMs(parsed2);
      }
    }
    return istWallMs(ymd, parseClock(shift && shift.startTime));
  } catch (_) {
    return null;
  }
}

function assessmentStartMs(booking) {
  const iso = String((booking && booking.scheduledDate) || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!iso) return null;
  return istWallMs(
    { y: +iso[1], m: +iso[2], d: +iso[3] },
    parseClock(booking && booking.slotTime)
  );
}

/**
 * Which reminder is due now. Offsets are checked from the largest window down.
 * A 30-minute reminder still fires if the tick lands a little late, as long as
 * the next closer reminder has not opened yet.
 */
function dueReminderMinutes(startMs, nowMs, offsetsMin, alreadySent) {
  if (!startMs || !nowMs || startMs <= nowMs) return null;
  const remaining = startMs - nowMs;
  const sent = new Set((alreadySent || []).map(String));
  const offsets = (offsetsMin || []).slice().sort((a, b) => b - a);
  for (let i = 0; i < offsets.length; i += 1) {
    const mins = offsets[i];
    const nextMins = offsets[i + 1] || 0;
    if (remaining <= mins * 60 * 1000 && remaining > nextMins * 60 * 1000) {
      return sent.has(String(mins)) ? null : mins;
    }
  }
  return null;
}

function minutesUntil(startMs, nowMs) {
  return Math.max(1, Math.round((startMs - nowMs) / 60000));
}

function boonPhones(shift) {
  const phones = new Set();
  const poster = normalizePhone(shift && shift.posterPhone);
  if (poster.length === 10) phones.add(poster);
  const accepted = normalizePhone(shift && shift.acceptedBy);
  if (accepted.length === 10) phones.add(accepted);
  (Array.isArray(shift && shift.acceptedWorkers) ? shift.acceptedWorkers : []).forEach((row) => {
    const p = normalizePhone(row && row.phone);
    if (p.length === 10) phones.add(p);
  });
  return [...phones];
}

async function notifyPhone(phone, notif) {
  const user = await User.findOne({ phone });
  if (!user) return;
  user.notifications = user.notifications || [];
  user.notifications.unshift({
    title: notif.title,
    body: notif.body || '',
    type: notif.type || 'system',
    unread: true,
    meta: notif.meta || {},
    createdAt: new Date()
  });
  if (user.notifications.length > 50) user.notifications = user.notifications.slice(0, 50);
  await user.save();
  const saved = user.notifications[0];
  fcmService.sendToUser(user, saved).catch((e) => {
    console.warn('⚠️ [REMINDER-FCM] send failed:', e && e.message);
  });
}

async function sendBoonReminder(shift, mins, nowMs, startMs) {
  const left = minutesUntil(startMs, nowMs);
  const label = left === mins ? `${mins} minutes` : `${left} minutes`;
  const where = [shift.role, shift.brand].filter(Boolean).join(' at ');
  const when = [shift.date || shift.shiftDateIso, shift.startTime].filter(Boolean).join(', ');
  const phones = boonPhones(shift);
  for (const phone of phones) {
    const isPoster = phone === normalizePhone(shift.posterPhone);
    const title = isPoster
      ? `Your boon starts in ${label}`
      : `Your accepted boon starts in ${label}`;
    const body = isPoster
      ? `${where || 'Your boon'} starts in ${label}${when ? ` (${when})` : ''}.`
      : `${where || 'Your boon'} starts in ${label}${when ? ` (${when})` : ''}. Get ready to check in.`;
    await notifyPhone(phone, {
      title,
      body,
      type: 'shift',
      meta: {
        kind: 'reminder',
        reminderKey: `boon:${String(shift._id)}:${mins}`,
        shiftId: String(shift._id),
        role: shift.role || '',
        brand: shift.brand || '',
        startTime: shift.startTime || '',
        redirect: isPoster ? 'responses' : 'my-shifts'
      }
    });
  }
}

async function sendAssessmentReminder(booking, mins, nowMs, startMs) {
  const left = minutesUntil(startMs, nowMs);
  const label = left === mins ? `${mins} minutes` : `${left} minutes`;
  const titleName = booking.designationTitle || 'skill assessment';
  const when = [booking.scheduledDateFormatted || booking.scheduledDate, booking.slotTime]
    .filter(Boolean)
    .join(', ');
  await notifyPhone(normalizePhone(booking.userPhone), {
    title: `Assessment starts in ${label}`,
    body: `Your ${titleName} video assessment starts in ${label}${when ? ` (${when})` : ''}. Join on time.`,
    type: 'system',
    meta: {
      kind: 'reminder',
      reminderKey: `assess:${String(booking._id)}:${mins}`,
      assessmentId: String(booking._id),
      redirect: 'skill'
    }
  });
}

async function tickBoonReminders(nowMs) {
  const shifts = await Shift.find({
    status: { $in: ['LIVE', 'SCHEDULED', 'FILLED'] },
    workStatus: { $nin: ['IN_PROGRESS', 'COMPLETION_PENDING', 'COMPLETED'] },
    $or: [
      { acceptedBy: { $nin: [null, ''] } },
      { 'acceptedWorkers.0': { $exists: true } }
    ]
  })
    .select('brand role date shiftDateIso startTime posterPhone acceptedBy acceptedWorkers remindersSent status workStatus')
    .limit(200);

  for (const shift of shifts) {
    const startMs = shiftStartMs(shift);
    const mins = dueReminderMinutes(startMs, nowMs, BOON_OFFSETS_MIN, shift.remindersSent);
    if (!mins) continue;
    const claimed = await Shift.findOneAndUpdate(
      { _id: shift._id, remindersSent: { $ne: String(mins) } },
      { $addToSet: { remindersSent: String(mins) } },
      { new: true }
    );
    if (!claimed) continue;
    try {
      await sendBoonReminder(claimed, mins, nowMs, startMs);
      console.log(`⏰ [REMINDER] boon=${claimed._id} ${mins}m`);
    } catch (e) {
      console.warn('⚠️ [REMINDER] boon send failed:', e && e.message);
    }
  }
}

async function tickAssessmentReminders(nowMs) {
  const bookings = await Assessment.find({
    type: 'SCHEDULED',
    status: { $in: ['CONFIRMED', 'RESCHEDULED'] },
    scheduledDate: { $nin: [null, ''] },
    slotTime: { $nin: [null, ''] }
  })
    .select('userPhone designationTitle scheduledDate scheduledDateFormatted slotTime remindersSent status type')
    .limit(200);

  for (const booking of bookings) {
    const startMs = assessmentStartMs(booking);
    const mins = dueReminderMinutes(startMs, nowMs, ASSESS_OFFSETS_MIN, booking.remindersSent);
    if (!mins) continue;
    const claimed = await Assessment.findOneAndUpdate(
      { _id: booking._id, remindersSent: { $ne: String(mins) } },
      { $addToSet: { remindersSent: String(mins) } },
      { new: true }
    );
    if (!claimed) continue;
    try {
      await sendAssessmentReminder(claimed, mins, nowMs, startMs);
      console.log(`⏰ [REMINDER] assessment=${claimed._id} ${mins}m`);
    } catch (e) {
      console.warn('⚠️ [REMINDER] assessment send failed:', e && e.message);
    }
  }
}

async function tickReminders(nowMs = Date.now()) {
  if (!isConnected()) return;
  await tickBoonReminders(nowMs);
  await tickAssessmentReminders(nowMs);
}

function startReminderTicker() {
  if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
  const tick = setInterval(() => {
    tickReminders().catch((e) => {
      console.warn('⚠️ [REMINDER] tick failed:', e && e.message);
    });
  }, TICK_MS);
  if (tick && typeof tick.unref === 'function') tick.unref();
  tickReminders().catch(() => {});
  console.log('⏰ Reminder ticker started (boon 30/15/5, assessment 30/10/5)');
}

module.exports = {
  BOON_OFFSETS_MIN,
  ASSESS_OFFSETS_MIN,
  shiftStartMs,
  assessmentStartMs,
  dueReminderMinutes,
  tickReminders,
  startReminderTicker
};
