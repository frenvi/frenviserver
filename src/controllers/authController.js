const User = require('../models/User');
const { expandDesignationIds } = require('../utils/designationEquivalence');
const jwt = require('jsonwebtoken');
const { isConnected } = require('../config/db');
const { STAFF_ACCOUNTS, hashPassword, verifyPassword, publicStaff } = require('../data/staffAccounts');
const {
  signAccessToken,
  issueTokenPair,
  hashToken,
  allowPhoneFallback,
  normalizePhone,
  normalizeDeviceId,
  maxDeviceSessions
} = require('../middleware/auth');
const { isSmsConfigured, getSmsConfig } = require('../config/sms');
const { sendLoginOtp } = require('../services/smsService');

// In-memory fallback if MongoDB connection is pending
const fallbackUsers = {};
const fallbackStaff = {};
const otpStore = {};

function signStaffToken(user) {
  const jwtSecret = process.env.JWT_SECRET || 'frenvi_secret_2026';
  return jwt.sign(
    {
      userId: user._id,
      phone: user.phone,
      role: user.role,
      department: user.department,
      username: user.username
    },
    jwtSecret,
    { expiresIn: '12h' }
  );
}

function verifyAdminFromReq(req) {
  try {
    const auth = String((req.headers && req.headers.authorization) || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) return null;
    const jwtSecret = process.env.JWT_SECRET || 'frenvi_secret_2026';
    const decoded = jwt.verify(token, jwtSecret);
    if (decoded && (decoded.role === 'admin' || decoded.department === 'admin')) {
      return decoded;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function toStaffPayload(user) {
  return {
    id: user._id,
    username: user.username,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    department: user.department,
    title: user.title || '',
    avatar: user.avatar || '👤'
  };
}

const authController = {
  /**
   * Check whether a phone already has an account (no OTP sent).
   * Used so the app can ask for name only on first signup.
   */
  async checkPhone(req, res) {
    try {
      const phone = normalizePhone(
        (req.body && req.body.phone) || (req.query && req.query.phone)
      );
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid 10-digit mobile number required' });
      }

      let user = null;
      try {
        if (isConnected()) {
          user = await User.findOne({ phone }).select('name phone').lean();
        }
      } catch (_) {
        user = null;
      }
      if (!user && fallbackUsers[phone]) {
        user = fallbackUsers[phone];
      }

      const exists = !!user;
      const name = user && user.name ? String(user.name).trim() : '';
      // Only brand-new numbers see the name step; returning users go straight to OTP.
      const isNewUser = !exists;

      console.log(
        `👤 [AUTH] check-phone +91 ${phone} → ${exists ? 'exists' : 'new'}` +
          (exists && name ? ` name=${name}` : '')
      );

      return res.json({
        success: true,
        exists,
        isNewUser,
        name: exists ? name : '',
        askName: isNewUser
      });
    } catch (err) {
      console.error('Check phone error:', err);
      return res.status(500).json({ success: false, message: 'Server error checking phone' });
    }
  },

  // 1. Send OTP (via smslogin.co DLT when configured)
  async sendOtp(req, res) {
    try {
      const phone = normalizePhone(req.body && req.body.phone);
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid 10-digit mobile number required' });
      }

      const generatedOtp = String(Math.floor(1000 + Math.random() * 9000));
      otpStore[phone] = { otp: generatedOtp, expires: Date.now() + 5 * 60 * 1000 };

      const cfg = getSmsConfig();
      let smsSent = false;
      let smsError = null;

      const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';

      if (isSmsConfigured()) {
        const sms = await sendLoginOtp(phone, generatedOtp);
        smsSent = !!sms.success;
        if (!sms.success) {
          smsError = sms.message || 'SMS gateway error';
          console.warn(`📱 [AUTH] SMS failed for +91 ${phone}: ${smsError}`);
          // Production: hard-fail unless SMS_RETURN_OTP=true (local debugging override)
          if (isProd && !cfg.returnOtpInResponse) {
            delete otpStore[phone];
            return res.status(502).json({
              success: false,
              code: 'SMS_SEND_FAILED',
              message: 'Could not send OTP SMS. Please try again in a moment.'
            });
          }
          console.warn(`📱 [AUTH] SMS failed — OTP for +91 ${phone}: ${generatedOtp} (dev/SMS_RETURN_OTP)`);
        } else {
          console.log(`📱 [AUTH] OTP SMS sent to +91 ${phone}`);
        }
      } else if (isProd && !cfg.returnOtpInResponse) {
        delete otpStore[phone];
        return res.status(503).json({
          success: false,
          code: 'SMS_NOT_CONFIGURED',
          message: 'SMS gateway is not configured on the server'
        });
      } else {
        console.warn(
          `📱 [AUTH] SMS not configured — OTP for +91 ${phone}: ${generatedOtp} (set SMS_API_KEY to enable)`
        );
      }

      const payload = {
        success: true,
        message: smsSent ? 'OTP sent to your mobile' : 'OTP generated',
        smsSent,
        channel: smsSent ? 'sms' : 'dev'
      };
      // Never echo OTP in production responses (user reads it from SMS)
      if (cfg.returnOtpInResponse) {
        payload.otp = generatedOtp;
      }
      if (smsError && cfg.returnOtpInResponse) {
        payload.smsWarning = smsError;
      }
      return res.json(payload);
    } catch (err) {
      console.error('Send OTP error:', err);
      return res.status(500).json({ success: false, message: 'Server error sending OTP' });
    }
  },

  // 2. Verify OTP & Authenticate
  async verifyOtp(req, res) {
    try {
      const phone = normalizePhone(req.body && req.body.phone);
      const name = req.body && req.body.name;
      const otp = req.body && req.body.otp;
      const deviceId = normalizeDeviceId(
        (req.body && req.body.deviceId) || req.headers['x-device-id']
      );
      if (!phone || phone.length !== 10 || !otp) {
        return res.status(400).json({ success: false, message: 'Phone and OTP are required' });
      }

      const pending = otpStore[phone];
      if (!pending || String(pending.otp) !== String(otp) || Date.now() > pending.expires) {
        return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
      }
      delete otpStore[phone];

      let user = null;
      try {
        user = await User.findOne({ phone });
        if (!user) {
          user = await User.create({
            phone,
            name: (name && String(name).trim()) || 'Worker',
            role: 'worker',
            assessmentStatus: 'NEW',
            city: 'Hyderabad',
            walletBalance: 0,
            notifications: [
              {
                title: 'Welcome to Frenvi',
                body: 'Complete skill assessment to unlock shifts near you.',
                type: 'system',
                unread: true,
                createdAt: new Date()
              }
            ]
          });
        } else {
          // Existing account: keep their name. Only fill if missing / placeholder.
          const incoming = name ? String(name).trim() : '';
          const current = user.name ? String(user.name).trim() : '';
          const needsName = !current || current.toLowerCase() === 'worker';
          if (needsName && incoming && incoming.toLowerCase() !== 'worker') {
            user.name = incoming;
            await user.save();
          }
        }
      } catch (dbErr) {
        // Use resilient in-memory fallback if MongoDB is offline
        if (!fallbackUsers[phone]) {
          fallbackUsers[phone] = {
            _id: 'user_' + phone,
            phone,
            name: name || 'Worker',
            role: 'worker',
            assessmentStatus: 'NEW',
            verified: false,
            walletBalance: 0,
            city: 'Hyderabad'
          };
        }
        user = fallbackUsers[phone];
      }

      let tokens = { token: signAccessToken(user, { deviceId }) };
      if (user && typeof user.save === 'function') {
        try {
          tokens = await issueTokenPair(user, {
            deviceId,
            userAgent: req.headers['user-agent'] || ''
          });
        } catch (e) {
          console.warn('[AUTH] issueTokenPair note:', e.message);
        }
      }

      const limit = maxDeviceSessions();
      if (tokens.replacedOldest) {
        console.log(
          `📱 [AUTH] phone=${phone} logged in on new device — oldest of ${limit} sessions replaced`
        );
      }

      return res.json({
        success: true,
        token: tokens.token,
        refreshToken: tokens.refreshToken || null,
        expiresIn: tokens.expiresIn || null,
        refreshExpiresAt: tokens.refreshExpiresAt || null,
        deviceId: tokens.deviceId || deviceId || null,
        devicesActive: tokens.devicesActive || null,
        deviceLimit: limit,
        replacedOldest: !!tokens.replacedOldest,
        message: tokens.replacedOldest
          ? `Signed in. This number can stay active on ${limit} devices — the oldest device was signed out.`
          : undefined,
        user: {
          id: user._id,
          phone: user.phone,
          name: user.name,
          role: user.role,
          assessmentStatus: user.assessmentStatus,
          verified: user.verified,
          skillEvaluation: user.skillEvaluation || {},
          assessedDesignationIds: expandDesignationIds(user.assessedDesignationIds),
          assessedDesignationTitles: Array.isArray(user.assessedDesignationTitles)
            ? user.assessedDesignationTitles
            : [],
          // KYC must ship on login — otherwise clients re-prompt registered users
          kycStatus: user.kycStatus || 'NEW',
          kycVerified: user.kycStatus === 'VERIFIED',
          aadhaarLast4: user.aadhaarLast4 || '',
          kycName: user.kycName || '',
          kycDob: user.kycDob || '',
          dateOfBirth: user.dateOfBirth || null,
          age: user.age != null ? Number(user.age) : null,
          isAdult: user.isAdult == null ? null : !!user.isAdult,
          kycRejectedReason: user.kycRejectedReason || '',
          kycGender: user.kycGender || '',
          gender: user.kycGender || '',
          kycVerifiedAt: user.kycVerifiedAt || null,
          upiId: user.upiId || '',
          city: user.city || 'Hyderabad',
          locationLabel: user.locationLabel || '',
          lang: user.lang || 'en',
          userTypeId: user.userTypeId || '',
          walletBalance: Number(user.walletBalance) || 0
        }
      });
    } catch (err) {
      console.error('Verify OTP error:', err);
      return res.status(500).json({ success: false, message: 'Server error during verification' });
    }
  },

  /**
   * Upgrade old local sessions (phone, no JWT) → JWT + refresh.
   * Only available while ALLOW_PHONE_AUTH=true.
   */
  async bootstrap(req, res) {
    try {
      if (!allowPhoneFallback()) {
        return res.status(403).json({
          success: false,
          code: 'BOOTSTRAP_DISABLED',
          message: 'Phone bootstrap disabled — sign in with OTP'
        });
      }
      const phone = normalizePhone(req.body && req.body.phone);
      const deviceId = normalizeDeviceId(
        (req.body && req.body.deviceId) || req.headers['x-device-id']
      );
      if (phone.length !== 10) {
        return res.status(400).json({ success: false, message: 'Valid phone required' });
      }

      let user = null;
      try {
        user = await User.findOne({ phone });
      } catch (e) {
        user = fallbackUsers[phone] || null;
      }
      if (!user) {
        return res.status(404).json({
          success: false,
          code: 'USER_NOT_FOUND',
          message: 'No account for this phone — sign in with OTP'
        });
      }

      let tokens = { token: signAccessToken(user, { deviceId }) };
      if (typeof user.save === 'function') {
        tokens = await issueTokenPair(user, {
          deviceId,
          userAgent: req.headers['user-agent'] || ''
        });
      }

      console.log(`🔄 [AUTH] bootstrap upgraded phone=${phone} device=${tokens.deviceId || deviceId || '-'}`);
      return res.json({
        success: true,
        authUpgraded: true,
        token: tokens.token,
        refreshToken: tokens.refreshToken || null,
        expiresIn: tokens.expiresIn || null,
        refreshExpiresAt: tokens.refreshExpiresAt || null,
        deviceId: tokens.deviceId || deviceId || null,
        devicesActive: tokens.devicesActive || null,
        deviceLimit: maxDeviceSessions(),
        replacedOldest: !!tokens.replacedOldest,
        user: {
          id: user._id,
          phone: user.phone,
          name: user.name,
          role: user.role,
          assessmentStatus: user.assessmentStatus || 'NEW',
          verified: !!user.verified,
          kycStatus: user.kycStatus || 'NEW',
          kycVerified: user.kycStatus === 'VERIFIED',
          kycName: user.kycName || '',
          age: user.age != null ? Number(user.age) : null,
          isAdult: user.isAdult == null ? null : !!user.isAdult,
          kycRejectedReason: user.kycRejectedReason || '',
          kycGender: user.kycGender || '',
          walletBalance: Number(user.walletBalance) || 0
        }
      });
    } catch (err) {
      console.error('Bootstrap auth error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  /** Exchange refreshToken for a new access (+ rotated refresh) token pair. */
  async refresh(req, res) {
    try {
      const raw = String((req.body && req.body.refreshToken) || '').trim();
      const deviceIdHint = normalizeDeviceId(
        (req.body && req.body.deviceId) || req.headers['x-device-id']
      );
      if (!raw || raw.length < 20) {
        return res.status(400).json({
          success: false,
          code: 'REFRESH_REQUIRED',
          message: 'refreshToken required'
        });
      }

      const hash = hashToken(raw);
      const now = new Date();
      let user = null;
      try {
        user = await User.findOne({
          $or: [
            { refreshTokenHash: hash, refreshTokenExpiresAt: { $gt: now } },
            {
              deviceSessions: {
                $elemMatch: {
                  refreshTokenHash: hash,
                  refreshTokenExpiresAt: { $gt: now }
                }
              }
            }
          ]
        });
      } catch (e) {
        user = null;
      }

      if (!user) {
        return res.status(401).json({
          success: false,
          code: 'REFRESH_INVALID',
          message: 'Refresh session expired — please sign in again'
        });
      }

      let sessionDeviceId = deviceIdHint;
      const sessions = Array.isArray(user.deviceSessions) ? user.deviceSessions : [];
      const matched = sessions.find((s) => String(s.refreshTokenHash) === hash);
      if (matched && matched.deviceId) {
        sessionDeviceId = String(matched.deviceId);
      } else if (!sessionDeviceId && String(user.refreshTokenHash) === hash) {
        sessionDeviceId = 'legacy';
      }

      const tokens = await issueTokenPair(user, {
        deviceId: sessionDeviceId,
        userAgent: req.headers['user-agent'] || ''
      });
      return res.json({
        success: true,
        token: tokens.token,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
        refreshExpiresAt: tokens.refreshExpiresAt,
        deviceId: tokens.deviceId || sessionDeviceId || null,
        devicesActive: tokens.devicesActive || null,
        deviceLimit: maxDeviceSessions()
      });
    } catch (err) {
      console.error('Refresh auth error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  // 3. Get Authenticated User Profile
  async getProfile(req, res) {
    try {
      const phone = String((req.auth && req.auth.phone) || req.query.phone || '')
        .replace(/\D/g, '')
        .slice(-10);
      if (!phone) return res.status(400).json({ success: false, message: 'User identifier required' });

      let user = null;
      try {
        user = await User.findOne({ phone }).populate('activeBookingId');
      } catch (e) {
        user = fallbackUsers[phone];
      }

      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      return res.json({ success: true, user });
    } catch (err) {
      console.error('Get profile error:', err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }
  },

  async seedStaffAccounts() {
    for (const account of STAFF_ACCOUNTS) {
      const record = {
        phone: account.phone,
        username: account.username,
        email: account.email,
        name: account.name,
        role: account.role,
        department: account.department,
        title: account.title,
        avatar: account.avatar,
        passwordHash: hashPassword(account.password),
        assessmentStatus: 'COMPLETED',
        verified: true
      };

      fallbackStaff[account.username] = { ...record, _id: 'staff_' + account.username };

      if (!isConnected()) continue;

      try {
        const existing = await User.findOne({ $or: [{ username: account.username }, { phone: account.phone }] });
        if (!existing) {
          await User.create(record);
        } else {
          existing.username = account.username;
          existing.email = account.email;
          existing.role = account.role;
          existing.department = account.department;
          existing.title = account.title;
          existing.avatar = account.avatar;
          existing.passwordHash = hashPassword(account.password);
          existing.name = account.name;
          await existing.save();
        }
      } catch (_) {
        // Mongo unavailable — in-memory staff store is already filled
      }
    }

    console.log('👤 [AUTH] Staff logins ready: admin, neha, rohan, priya, rajesh, anita');
  },

  async getStaffDirectory(req, res) {
    const grouped = {
      admin: [],
      marketing: [],
      boarding: []
    };
    const seen = new Set();
    const pushMember = (account) => {
      if (!account || !account.username) return;
      const uname = String(account.username).toLowerCase();
      if (seen.has(uname)) return;
      const dept = grouped[account.department] ? account.department : null;
      if (!dept) return;
      seen.add(uname);
      grouped[dept].push(publicStaff(account));
    };

    STAFF_ACCOUNTS.forEach(pushMember);
    Object.values(fallbackStaff).forEach(pushMember);
    if (isConnected()) {
      try {
        const dbStaff = await User.find({
          department: { $in: ['admin', 'marketing', 'boarding'] },
          username: { $exists: true, $ne: '' }
        }).lean();
        dbStaff.forEach(pushMember);
      } catch (_) {}
    }

    return res.json({
      success: true,
      data: grouped,
      departments: [
        {
          id: 'admin',
          title: 'Main Admin',
          subtitle: 'Monitor completed vs remaining assessments across the desk.',
          icon: '👔'
        },
        {
          id: 'marketing',
          title: 'Marketing',
          subtitle: 'Track worker onboarding funnel and campaign-ready certified talent.',
          icon: '📣'
        },
        {
          id: 'boarding',
          title: 'Boarding Members',
          subtitle: 'Log in and run video assessments from the live worker queue.',
          icon: '👩‍💼'
        }
      ]
    });
  },

  async staffLogin(req, res) {
    try {
      const username = String(req.body.username || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      const department = String(req.body.department || '').trim().toLowerCase();

      if (!username || !password || !department) {
        return res.status(400).json({ success: false, message: 'Username, password and department are required' });
      }

      let user = fallbackStaff[username];
      if (isConnected()) {
        try {
          const dbUser = await User.findOne({ username });
          if (dbUser) user = dbUser;
        } catch (_) {
          // keep memory fallback
        }
      }

      if (!user || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ success: false, message: 'Invalid username or password' });
      }

      if (user.department !== department) {
        return res.status(403).json({
          success: false,
          message: `This login belongs to ${user.department}. Open that team card instead.`
        });
      }

      const token = signStaffToken(user);
      return res.json({
        success: true,
        token,
        user: toStaffPayload(user)
      });
    } catch (err) {
      console.error('Staff login error:', err);
      return res.status(500).json({ success: false, message: 'Server error during staff login' });
    }
  },

  /** Admin-only: list all staff / employees */
  async listStaff(req, res) {
    const admin = verifyAdminFromReq(req);
    if (!admin) return res.status(403).json({ success: false, message: 'Main Admin login required' });
    try {
      const byUser = new Map();
      const add = (u) => {
        if (!u || !u.username) return;
        const uname = String(u.username).toLowerCase();
        byUser.set(uname, {
          username: uname,
          name: u.name || uname,
          email: u.email || '',
          phone: u.phone || '',
          department: u.department || 'boarding',
          role: u.role || u.department || 'boarding',
          title: u.title || '',
          avatar: u.avatar || '👤'
        });
      };
      STAFF_ACCOUNTS.forEach(add);
      Object.values(fallbackStaff).forEach(add);
      if (isConnected()) {
        const dbStaff = await User.find({
          department: { $in: ['admin', 'marketing', 'boarding'] },
          username: { $exists: true, $ne: '' }
        }).lean();
        dbStaff.forEach(add);
      }
      return res.json({ success: true, data: Array.from(byUser.values()) });
    } catch (err) {
      console.error('listStaff error:', err);
      return res.status(500).json({ success: false, message: 'Failed to load staff list' });
    }
  },

  /** Admin-only: add a new employee and assign their password */
  async createStaff(req, res) {
    const admin = verifyAdminFromReq(req);
    if (!admin) return res.status(403).json({ success: false, message: 'Main Admin login required' });
    try {
      const username = String(req.body.username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
      const name = String(req.body.name || '').trim();
      const email = String(req.body.email || '').trim().toLowerCase();
      const rawPhone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
      const password = String(req.body.password || '');
      const department = String(req.body.department || 'boarding').trim().toLowerCase();
      const title = String(req.body.title || '').trim() || 'Team Member';
      const avatar = String(req.body.avatar || '').trim() || (department === 'admin' ? '👔' : department === 'marketing' ? '📣' : '👤');

      if (!username || username.length < 2) {
        return res.status(400).json({ success: false, message: 'Username is required (at least 2 letters/numbers)' });
      }
      if (!name) {
        return res.status(400).json({ success: false, message: 'Employee name is required' });
      }
      if (!password || password.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
      }
      if (!['admin', 'marketing', 'boarding'].includes(department)) {
        return res.status(400).json({ success: false, message: 'Department must be admin, marketing, or boarding' });
      }

      const phone = rawPhone.length === 10 ? rawPhone : ('90' + String(Date.now()).slice(-8));
      const record = {
        phone,
        username,
        email: email || `${username}@frenvi.com`,
        name,
        role: department,
        department,
        title,
        avatar,
        passwordHash: hashPassword(password),
        assessmentStatus: 'COMPLETED',
        verified: true
      };

      if (isConnected()) {
        const exists = await User.findOne({ username });
        if (exists) {
          return res.status(409).json({ success: false, message: `Username "${username}" already exists` });
        }
        await User.create(record);
      } else if (fallbackStaff[username]) {
        return res.status(409).json({ success: false, message: `Username "${username}" already exists` });
      }

      fallbackStaff[username] = { ...record, _id: 'staff_' + username };
      return res.status(201).json({
        success: true,
        message: `Employee "${name}" created`,
        data: publicStaff(record)
      });
    } catch (err) {
      console.error('createStaff error:', err);
      return res.status(500).json({ success: false, message: err.message || 'Failed to create employee' });
    }
  },

  /** Admin-only: change or reset an employee's password */
  async updateStaffPassword(req, res) {
    const admin = verifyAdminFromReq(req);
    if (!admin) return res.status(403).json({ success: false, message: 'Main Admin login required' });
    try {
      const username = String(req.params.username || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      if (!username || !password || password.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
      }
      const newHash = hashPassword(password);
      let updated = false;
      if (isConnected()) {
        const dbUser = await User.findOne({ username });
        if (dbUser) {
          dbUser.passwordHash = newHash;
          await dbUser.save();
          updated = true;
        }
      }
      if (fallbackStaff[username]) {
        fallbackStaff[username].passwordHash = newHash;
        updated = true;
      }
      if (!updated) {
        return res.status(404).json({ success: false, message: `Employee "${username}" not found` });
      }
      return res.json({ success: true, message: `Password updated for "${username}"` });
    } catch (err) {
      console.error('updateStaffPassword error:', err);
      return res.status(500).json({ success: false, message: 'Failed to update password' });
    }
  },

  /** Admin-only: delete an employee (cannot delete main admin) */
  async deleteStaff(req, res) {
    const admin = verifyAdminFromReq(req);
    if (!admin) return res.status(403).json({ success: false, message: 'Main Admin login required' });
    try {
      const username = String(req.params.username || '').trim().toLowerCase();
      if (!username || username === 'admin') {
        return res.status(400).json({ success: false, message: 'Cannot delete the main admin account' });
      }
      if (isConnected()) {
        await User.deleteOne({ username, department: { $in: ['admin', 'marketing', 'boarding'] } });
      }
      delete fallbackStaff[username];
      return res.json({ success: true, message: `Employee "${username}" removed` });
    } catch (err) {
      console.error('deleteStaff error:', err);
      return res.status(500).json({ success: false, message: 'Failed to delete employee' });
    }
  }
};

module.exports = authController;
