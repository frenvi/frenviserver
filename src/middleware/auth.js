const crypto = require('crypto');
const jwt = require('jsonwebtoken');

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

function jwtSecret() {
  return process.env.JWT_SECRET || 'frenvi_secret_2026';
}

function accessExpires() {
  return process.env.JWT_EXPIRES || '7d';
}

function refreshDays() {
  const n = Number(process.env.JWT_REFRESH_DAYS || 90);
  return Number.isFinite(n) && n > 0 ? n : 90;
}

function maxDeviceSessions() {
  const n = Number(process.env.DEVICE_SESSION_LIMIT || 2);
  return Number.isFinite(n) && n > 0 ? Math.min(10, Math.round(n)) : 2;
}

function allowPhoneFallback() {
  const raw = String(process.env.ALLOW_PHONE_AUTH || '').toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no') return false;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  // Default ON during rollout — turn OFF after clients bootstrap JWT.
  return true;
}

function extractBearer(req) {
  const h = req.headers.authorization || req.headers.Authorization || '';
  const m = String(h).match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function attachAuth(req, payload, via) {
  const phone = normalizePhone(payload.phone);
  req.auth = {
    userId: payload.userId || payload.id || null,
    phone,
    role: payload.role || 'worker',
    deviceId: payload.deviceId || payload.did || '',
    via: via || 'jwt'
  };
  req.user = req.auth;
}

function signAccessToken(user, opts) {
  const options = opts || {};
  const payload = {
    userId: user._id || user.id,
    phone: normalizePhone(user.phone),
    role: user.role || 'worker'
  };
  const deviceId = String(options.deviceId || '').trim();
  if (deviceId) payload.deviceId = deviceId;
  return jwt.sign(payload, jwtSecret(), { expiresIn: accessExpires() });
}

/** @deprecated use signAccessToken */
function signUserToken(user) {
  return signAccessToken(user);
}

function issueRefreshToken() {
  const raw = crypto.randomBytes(48).toString('hex');
  const expiresAt = new Date(Date.now() + refreshDays() * 24 * 60 * 60 * 1000);
  return { raw, hash: hashToken(raw), expiresAt };
}

function normalizeDeviceId(raw) {
  const id = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '')
    .slice(0, 80);
  return id || '';
}

/**
 * Persist / rotate a device session. Max DEVICE_SESSION_LIMIT (default 2).
 * A new 3rd device replaces the oldest active session.
 */
async function persistDeviceSession(userDoc, refresh, opts) {
  if (!userDoc || typeof userDoc.save !== 'function') {
    return { deviceId: '', replacedOldest: false, devicesActive: 0 };
  }

  const options = opts || {};
  let deviceId = normalizeDeviceId(options.deviceId);
  if (!deviceId) {
    deviceId = 'd_' + crypto.randomBytes(10).toString('hex');
  }
  const userAgent = String(options.userAgent || '').slice(0, 200);
  const limit = maxDeviceSessions();

  let sessions = Array.isArray(userDoc.deviceSessions)
    ? userDoc.deviceSessions.map((s) => (s && s.toObject ? s.toObject() : { ...s }))
    : [];

  // Migrate legacy single refresh slot into deviceSessions once
  if (
    !sessions.length &&
    userDoc.refreshTokenHash &&
    String(userDoc.refreshTokenHash).length > 10
  ) {
    sessions.push({
      deviceId: 'legacy',
      refreshTokenHash: userDoc.refreshTokenHash,
      refreshTokenExpiresAt: userDoc.refreshTokenExpiresAt || null,
      userAgent: '',
      lastSeenAt: new Date(),
      createdAt: new Date()
    });
  }

  const now = new Date();
  const existingIdx = sessions.findIndex((s) => String(s.deviceId) === deviceId);
  let replacedOldest = false;

  const entry = {
    deviceId,
    refreshTokenHash: refresh.hash,
    refreshTokenExpiresAt: refresh.expiresAt,
    userAgent,
    lastSeenAt: now,
    createdAt:
      existingIdx >= 0 && sessions[existingIdx].createdAt
        ? sessions[existingIdx].createdAt
        : now
  };

  if (existingIdx >= 0) {
    sessions[existingIdx] = entry;
  } else {
    sessions.push(entry);
    while (sessions.length > limit) {
      sessions.sort((a, b) => {
        const ta = new Date(a.lastSeenAt || a.createdAt || 0).getTime();
        const tb = new Date(b.lastSeenAt || b.createdAt || 0).getTime();
        return ta - tb;
      });
      const removed = sessions.shift();
      if (removed && String(removed.deviceId) !== deviceId) replacedOldest = true;
    }
  }

  userDoc.deviceSessions = sessions;
  // Keep legacy fields aligned with this login (older clients / one-slot refresh)
  userDoc.refreshTokenHash = refresh.hash;
  userDoc.refreshTokenExpiresAt = refresh.expiresAt;
  await userDoc.save();

  return {
    deviceId,
    replacedOldest,
    devicesActive: sessions.length
  };
}

async function persistRefreshToken(userDoc, refresh) {
  return persistDeviceSession(userDoc, refresh, {});
}

async function issueTokenPair(userDoc, opts) {
  const options = opts || {};
  const refresh = issueRefreshToken();
  let deviceMeta = {
    deviceId: normalizeDeviceId(options.deviceId),
    replacedOldest: false,
    devicesActive: 0
  };

  try {
    deviceMeta = await persistDeviceSession(userDoc, refresh, options);
  } catch (e) {
    console.warn('[AUTH] device session persist failed:', e.message);
  }

  const accessToken = signAccessToken(userDoc, { deviceId: deviceMeta.deviceId });

  return {
    token: accessToken,
    refreshToken: refresh.raw,
    expiresIn: accessExpires(),
    refreshExpiresAt: refresh.expiresAt.toISOString(),
    deviceId: deviceMeta.deviceId,
    replacedOldest: !!deviceMeta.replacedOldest,
    devicesActive: Number(deviceMeta.devicesActive) || 0,
    deviceLimit: maxDeviceSessions()
  };
}

function injectUpgradeTokens(req, res) {
  if (!req.authUpgrade) return;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      if (!body.token) body.token = req.authUpgrade.token;
      if (!body.refreshToken && req.authUpgrade.refreshToken) {
        body.refreshToken = req.authUpgrade.refreshToken;
      }
      if (req.authUpgrade.deviceId && !body.deviceId) {
        body.deviceId = req.authUpgrade.deviceId;
      }
      body.authUpgraded = true;
    }
    return originalJson(body);
  };
}

function deviceStillActive(user, deviceId) {
  const did = String(deviceId || '').trim();
  if (!did) return true;
  const sessions = Array.isArray(user.deviceSessions) ? user.deviceSessions : [];
  // No deviceSessions yet (legacy account) — allow until next OTP login registers devices
  if (!sessions.length) return true;
  return sessions.some((s) => String(s.deviceId) === did);
}

/**
 * Require a valid JWT. Optionally falls back to phone= when ALLOW_PHONE_AUTH=true,
 * and auto-mints JWT+refresh so the client upgrades without re-login.
 */
function requireAuth(req, res, next) {
  const token = extractBearer(req);
  if (token) {
    try {
      const payload = jwt.verify(token, jwtSecret());
      const phone = normalizePhone(payload.phone);
      if (phone.length !== 10) {
        return res.status(401).json({
          success: false,
          code: 'AUTH_INVALID',
          message: 'Invalid token subject'
        });
      }
      attachAuth(req, payload, 'jwt');

      // Staff / admin JWTs are not device-capped
      const role = String(payload.role || 'worker');
      if (role !== 'worker' || !req.auth.deviceId) {
        return next();
      }

      const User = require('../models/User');
      const did = req.auth.deviceId;
      User.findOne({ phone })
        .select('deviceSessions')
        .then(async (user) => {
          if (user && !deviceStillActive(user, did)) {
            return res.status(401).json({
              success: false,
              code: 'DEVICE_REVOKED',
              message:
                'This number is already signed in on 2 other devices. Sign in again here to continue (oldest device was signed out).'
            });
          }
          // Touch lastSeenAt (at most every 10 min) so active devices aren't evicted as "oldest"
          try {
            if (user && Array.isArray(user.deviceSessions) && did) {
              const idx = user.deviceSessions.findIndex((s) => String(s.deviceId) === String(did));
              if (idx >= 0) {
                const prev = new Date(user.deviceSessions[idx].lastSeenAt || 0).getTime();
                if (!Number.isFinite(prev) || Date.now() - prev > 10 * 60 * 1000) {
                  user.deviceSessions[idx].lastSeenAt = new Date();
                  user.markModified('deviceSessions');
                  await user.save();
                }
              }
            }
          } catch (_) { /* non-fatal */ }
          return next();
        })
        .catch(() => next());
      return;
    } catch (err) {
      const expired = err && err.name === 'TokenExpiredError';
      return res.status(401).json({
        success: false,
        code: expired ? 'AUTH_EXPIRED' : 'AUTH_INVALID',
        message: expired
          ? 'Session expired — refresh or sign in again'
          : 'Invalid session — please sign in again',
        canRefresh: expired
      });
    }
  }

  if (allowPhoneFallback()) {
    const phone = normalizePhone(
      (req.body && req.body.phone) || req.query.phone || (req.params && req.params.phone)
    );
    if (phone.length === 10) {
      console.warn(`⚠️  [AUTH] phone fallback → will upgrade JWT for ${req.method} ${req.originalUrl} phone=${phone}`);
      req.auth = { userId: null, phone, role: 'worker', deviceId: '', via: 'phone' };
      req.user = req.auth;

      const User = require('../models/User');
      const deviceId = normalizeDeviceId(
        (req.body && req.body.deviceId) || req.headers['x-device-id']
      );
      User.findOne({ phone })
        .then(async (user) => {
          if (!user) {
            attachAuth(req, { phone, role: 'worker' }, 'phone');
            return next();
          }
          req.auth.userId = user._id;
          req.auth.role = user.role || 'worker';
          // Access-token only — do NOT rotate refresh / deviceSessions on every
          // phone-fallback request (that was signing users out constantly).
          try {
            const access = signAccessToken(user, { deviceId });
            req.authUpgrade = { token: access, deviceId: deviceId || undefined };
            if (deviceId) req.auth.deviceId = deviceId;
          } catch (e) {
            req.authUpgrade = null;
          }
          injectUpgradeTokens(req, res);
          return next();
        })
        .catch(() => {
          injectUpgradeTokens(req, res);
          return next();
        });
      return;
    }
  }

  return res.status(401).json({
    success: false,
    code: 'AUTH_REQUIRED',
    message: 'Sign in required'
  });
}

/** Attach JWT user if present; never blocks. */
function optionalAuth(req, _res, next) {
  const token = extractBearer(req);
  if (!token) return next();
  try {
    const payload = jwt.verify(token, jwtSecret());
    if (normalizePhone(payload.phone).length === 10) attachAuth(req, payload, 'jwt');
  } catch (_) {
    /* ignore */
  }
  return next();
}

module.exports = {
  requireAuth,
  optionalAuth,
  signUserToken,
  signAccessToken,
  issueTokenPair,
  issueRefreshToken,
  persistRefreshToken,
  persistDeviceSession,
  hashToken,
  normalizePhone,
  normalizeDeviceId,
  allowPhoneFallback,
  jwtSecret,
  accessExpires,
  refreshDays,
  maxDeviceSessions,
  deviceStillActive
};
