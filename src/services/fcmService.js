const User = require('../models/User');
const { getMessaging, isConfigured, initFirebaseAdmin } = require('../config/firebaseAdmin');

const MAX_TOKENS_PER_USER = 10;
const INVALID_TOKEN_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
  'messaging/invalid-argument'
]);

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

function normalizeDeviceId(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '')
    .slice(0, 80);
}

function isValidFcmToken(token) {
  const t = String(token || '').trim();
  return t.length >= 32 && t.length <= 4096 && !/\s/.test(t);
}

function isVersionConflict(err) {
  const msg = String((err && err.message) || '');
  return Boolean(
    err &&
      (err.name === 'VersionError' ||
        err.code === 11000 ||
        msg.includes('No matching document found'))
  );
}

async function saveUserWithRetry(loadAndMutate) {
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await loadAndMutate();
    } catch (err) {
      lastErr = err;
      if (!isVersionConflict(err) || attempt === 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function stringifyData(payload) {
  const out = {};
  Object.keys(payload || {}).forEach((key) => {
    const value = payload[key];
    if (value == null) {
      out[key] = '';
    } else if (typeof value === 'object') {
      out[key] = JSON.stringify(value);
    } else {
      out[key] = String(value);
    }
  });
  return out;
}

function notificationToData(notif) {
  const meta = (notif && notif.meta) || {};
  return stringifyData({
    notifId: notif && notif._id ? String(notif._id) : '',
    title: (notif && notif.title) || '',
    body: (notif && notif.body) || '',
    type: (notif && notif.type) || 'system',
    createdAtMs: notif && notif.createdAt ? new Date(notif.createdAt).getTime() : Date.now(),
    shiftId: meta.shiftId || '',
    role: meta.role || '',
    brand: meta.brand || '',
    location: meta.location || '',
    distanceKm: meta.distanceKm != null ? meta.distanceKm : '',
    workRadiusKm: meta.workRadiusKm != null ? meta.workRadiusKm : '',
    hours: meta.hours != null ? meta.hours : '',
    startTime: meta.startTime || '',
    endTime: meta.endTime || '',
    pay: meta.pay != null ? meta.pay : meta.doerPay || '',
    doerPay: meta.doerPay != null ? meta.doerPay : '',
    posterPays: meta.posterPays != null ? meta.posterPays : '',
    fee: meta.fee != null ? meta.fee : '',
    boostExtraPay: meta.boostExtraPay != null ? meta.boostExtraPay : '',
    addAmount: meta.addAmount != null ? meta.addAmount : '',
    boosted: meta.boosted ? 'true' : 'false',
    isNewBoon: meta.isNewBoon ? 'true' : 'false',
    redirect: meta.redirect || '',
    kind: meta.kind || '',
    reminderKey: meta.reminderKey || ''
  });
}

async function registerToken(phone, token, deviceId) {
  const p = normalizePhone(phone);
  const t = String(token || '').trim();
  const d = normalizeDeviceId(deviceId);
  if (p.length !== 10) {
    const err = new Error('Valid phone required');
    err.status = 400;
    throw err;
  }
  if (!isValidFcmToken(t)) {
    const err = new Error('Valid FCM token required');
    err.status = 400;
    throw err;
  }
  return saveUserWithRetry(async () => {
    const user = await User.findOne({ phone: p });
    if (!user) {
      const err = new Error('User not found');
      err.status = 404;
      throw err;
    }

    const now = new Date();
    let tokens = Array.isArray(user.fcmTokens) ? user.fcmTokens.map((row) => ({
      token: String(row.token || ''),
      deviceId: String(row.deviceId || ''),
      updatedAt: row.updatedAt || now
    })) : [];

    tokens = tokens.filter((row) => row.token && row.token !== t && (!d || row.deviceId !== d));
    tokens.push({ token: t, deviceId: d, updatedAt: now });
    tokens.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    user.fcmTokens = tokens.slice(0, MAX_TOKENS_PER_USER);
    user.markModified('fcmTokens');
    await user.save();
    return { count: user.fcmTokens.length };
  });
}

async function removeToken(phone, token, deviceId) {
  const p = normalizePhone(phone);
  if (p.length !== 10) {
    const err = new Error('Valid phone required');
    err.status = 400;
    throw err;
  }
  const t = String(token || '').trim();
  const d = normalizeDeviceId(deviceId);
  return saveUserWithRetry(async () => {
    const user = await User.findOne({ phone: p });
    if (!user) return { count: 0 };
    const before = Array.isArray(user.fcmTokens) ? user.fcmTokens.length : 0;
    user.fcmTokens = (user.fcmTokens || []).filter((row) => {
      if (t && String(row.token) === t) return false;
      if (d && String(row.deviceId) === d) return false;
      return true;
    });
    user.markModified('fcmTokens');
    await user.save();
    return { count: user.fcmTokens.length, removed: Math.max(0, before - user.fcmTokens.length) };
  });
}

async function removeInvalidTokens(phone, badTokens) {
  const p = normalizePhone(phone);
  if (p.length !== 10 || !badTokens || !badTokens.length) return;
  await User.updateOne(
    { phone: p },
    { $pull: { fcmTokens: { token: { $in: badTokens } } } }
  );
}

async function sendToUser(user, notif) {
  if (!user) return { sent: 0, skipped: true };
  if (!isConfigured()) initFirebaseAdmin();
  const messaging = getMessaging();
  if (!messaging) return { sent: 0, skipped: true, reason: 'FCM_NOT_CONFIGURED' };

  const tokens = [...new Set((user.fcmTokens || []).map((row) => String(row.token || '').trim()).filter(isValidFcmToken))];
  if (!tokens.length) return { sent: 0, skipped: true, reason: 'NO_TOKENS' };

  const data = notificationToData(notif);
  const response = await messaging.sendEachForMulticast({
    tokens,
    data,
    android: {
      priority: 'high',
      ttl: 60 * 60 * 1000
    }
  });

  const bad = [];
  (response.responses || []).forEach((item, idx) => {
    if (item && item.success) return;
    const code = item && item.error && item.error.code;
    if (INVALID_TOKEN_CODES.has(code)) bad.push(tokens[idx]);
  });
  if (bad.length) {
    await removeInvalidTokens(user.phone, bad);
  }
  return {
    sent: response.successCount || 0,
    failed: response.failureCount || 0,
    removed: bad.length
  };
}

async function sendToPhone(phone, notif) {
  const p = normalizePhone(phone);
  if (p.length !== 10) return { sent: 0, skipped: true };
  const user = await User.findOne({ phone: p }).select('phone fcmTokens');
  return sendToUser(user, notif);
}

module.exports = {
  isValidFcmToken,
  normalizeDeviceId,
  registerToken,
  removeToken,
  sendToUser,
  sendToPhone,
  notificationToData
};
