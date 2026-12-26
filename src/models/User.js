const mongoose = require('mongoose');

const PayoutSchema = new mongoose.Schema(
  {
    shiftId: { type: String, default: '' },
    brand: { type: String, default: '' },
    role: { type: String, default: '' },
    amount: { type: Number, default: 0 },
    hours: { type: Number, default: 0 },
    paidAt: { type: Date, default: Date.now },
    note: { type: String, default: '' },
    /** doer | poster | wallet — keeps each Payments tab on its own history */
    side: { type: String, default: '' },
    /** late_cancel | late_cancel_paid | task_fee_settle … — drives the receipt layout */
    kind: { type: String, default: '' },
    /** Pricing snapshot for Gross / fees / Net display */
    doerPay: { type: Number, default: 0 },
    posterPays: { type: Number, default: 0 },
    frenviFee: { type: Number, default: 0 },
    feePercent: { type: Number, default: 0 },
    /** Boon schedule / designation for receipts */
    designation: { type: String, default: '' },
    startTime: { type: String, default: '' },
    endTime: { type: String, default: '' },
    shiftDate: { type: String, default: '' }
  },
  { _id: true }
);

const NotificationSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    body: { type: String, default: '' },
    type: {
      type: String,
      enum: ['shift', 'pay', 'system', 'review', 'otp', 'boon_accepted'],
      default: 'system'
    },
    unread: { type: Boolean, default: true },
    meta: { type: Object, default: {} },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: true }
);

const UserSchema = new mongoose.Schema({
  phone: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  username: {
    type: String,
    trim: true,
    lowercase: true,
    default: null
  },
  email: {
    type: String,
    trim: true,
    lowercase: true,
    default: null
  },
  passwordHash: {
    type: String,
    default: null
  },
  department: {
    type: String,
    enum: ['none', 'admin', 'marketing', 'boarding'],
    default: 'none'
  },
  title: {
    type: String,
    default: ''
  },
  avatar: {
    type: String,
    default: '👤'
  },
  name: {
    type: String,
    default: 'Worker',
    trim: true
  },
  role: {
    type: String,
    enum: ['worker', 'assessor', 'admin', 'marketing', 'boarding'],
    default: 'worker'
  },
  banType: {
    type: String,
    enum: ['NONE', 'TEMPORARY', 'PERMANENT'],
    default: 'NONE'
  },
  banUntil: {
    type: Date,
    default: null
  },
  banReason: {
    type: String,
    default: ''
  },
  bannedAt: {
    type: Date,
    default: null
  },
  assessmentStatus: {
    type: String,
    enum: ['NEW', 'BOOKED', 'IN_PROGRESS', 'COMPLETED', 'REASSESSMENT_PENDING'],
    default: 'NEW'
  },
  /** Absolute end of a failed/disqualified assessment lock. Wall clock, survives app restarts. */
  assessmentCooldownUntil: {
    type: Date,
    default: null
  },
  activeBookingId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Assessment',
    default: null
  },
  skillEvaluation: {
    score: { type: Number },
    grade: { type: String, default: '' },
    skillBadge: { type: String, default: '' },
    evaluatedBy: { type: String, default: '' },
    evaluatedAt: { type: Date, default: null },
    feedback: { type: String, default: '' },
    /** Primary designation from the passed assessment (e.g. cleaning role) */
    designationId: { type: String, default: '' },
    designationTitle: { type: String, default: '' }
  },
  /**
   * Designations the doer passed assessment for — used to filter home jobs
   * and to notify them when a matching boon goes live.
   */
  assessedDesignationIds: { type: [String], default: [], index: true },
  assessedDesignationTitles: { type: [String], default: [] },
  verified: {
    type: Boolean,
    default: false
  },
  /** Identity KYC via Cashfree Secure ID (DigiLocker primary; legacy OKYC preserved) */
  kycStatus: {
    type: String,
    enum: ['NEW', 'PENDING', 'VERIFIED', 'FAILED'],
    default: 'NEW',
    index: true
  },
  kycRefId: { type: String, default: '' },
  /** DigiLocker verification_id currently in progress / last completed */
  digilockerVerificationId: { type: String, default: '' },
  /** AADHAAR | PAN | DRIVING_LICENSE (DigiLocker); empty for legacy OKYC */
  kycDocumentType: { type: String, default: '' },
  aadhaarLast4: { type: String, default: '' },
  kycName: { type: String, default: '' },
  kycDob: { type: String, default: '' },
  dateOfBirth: { type: Date, default: null },
  age: { type: Number, default: null },
  /** null = unknown (not KYC'd yet); true/false only after verified DOB */
  isAdult: { type: Boolean, default: null },
  kycRejectedReason: { type: String, default: '' },
  kycGender: { type: String, default: '' },
  kycAddress: { type: String, default: '' },
  kycVerifiedAt: { type: Date, default: null },
  /** cashfree (Aadhaar OTP OKYC) | cashfree_digilocker (legacy) */
  kycSource: { type: String, default: '' },
  upiId: { type: String, default: '' },
  city: { type: String, default: 'Hyderabad' },
  locationLabel: { type: String, default: '' },
  lat: { type: Number, default: null },
  lng: { type: Number, default: null },
  workRadiusKm: { type: Number, default: 6, min: 1, max: 50 },
  preferredShiftTimes: { type: String, default: 'Early morning, evenings' },
  lang: { type: String, default: 'en' },
  userTypeId: { type: String, default: '' },
  walletBalance: { type: Number, default: 0 },
  /** Sum of Hours→Fee% task-acceptance fees not yet settled (block new accepts at ₹100) */
  taskFeePending: { type: Number, default: 0, min: 0 },
  /**
   * Poster outstanding (e.g. ₹50 late cancel after 30‑min grace).
   * Must be cleared before posting another boon.
   */
  posterPenaltyPending: { type: Number, default: 0, min: 0 },
  walletTransactions: {
    type: [
      {
        type: { type: String, default: 'adjustment' },
        amount: { type: Number, default: 0 },
        note: { type: String, default: '' },
        shiftId: { type: String, default: '' },
        createdAt: { type: Date, default: Date.now }
      }
    ],
    default: []
  },
  /** Pending Cashfree PG wallet top-ups (credited after payment success) */
  pendingTopups: {
    type: [
      {
        orderId: { type: String, required: true },
        amount: { type: Number, required: true },
        status: {
          type: String,
          enum: ['PENDING', 'PAID', 'FAILED', 'EXPIRED'],
          default: 'PENDING'
        },
        createdAt: { type: Date, default: Date.now },
        paidAt: { type: Date, default: null }
      }
    ],
    default: []
  },
  /** Friend share-to-pay (Cashfree Payment Link or PG checkout session fallback) */
  pendingSharePays: {
    type: [
      {
        linkId: { type: String, required: true },
        amount: { type: Number, required: true },
        amountPaid: { type: Number, default: 0 },
        linkUrl: { type: String, default: '' },
        paymentSessionId: { type: String, default: '' },
        kind: { type: String, enum: ['link', 'order'], default: 'link' },
        side: { type: String, enum: ['doer', 'poster'], default: 'doer' },
        status: {
          type: String,
          enum: ['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED'],
          default: 'PENDING'
        },
        createdAt: { type: Date, default: Date.now },
        paidAt: { type: Date, default: null }
      }
    ],
    default: []
  },
  payouts: { type: [PayoutSchema], default: [] },
  notifications: { type: [NotificationSchema], default: [] },
  /** Sliding refresh session (hashed). Access JWT is short-lived; this renews it. */
  refreshTokenHash: { type: String, default: '' },
  refreshTokenExpiresAt: { type: Date, default: null },
  /**
   * Active app devices for this phone (max 2).
   * A 3rd login replaces the oldest session so only 2 devices stay signed in.
   */
  deviceSessions: {
    type: [
      {
        deviceId: { type: String, required: true, trim: true },
        refreshTokenHash: { type: String, default: '' },
        refreshTokenExpiresAt: { type: Date, default: null },
        userAgent: { type: String, default: '' },
        lastSeenAt: { type: Date, default: Date.now },
        createdAt: { type: Date, default: Date.now }
      }
    ],
    default: []
  },
  /** FCM device tokens for instant boon alerts. Multiple devices per user. */
  fcmTokens: {
    type: [
      {
        token: { type: String, required: true, trim: true },
        deviceId: { type: String, default: '', trim: true },
        updatedAt: { type: Date, default: Date.now }
      }
    ],
    default: []
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('User', UserSchema);
