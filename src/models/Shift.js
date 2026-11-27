const mongoose = require('mongoose');

const CategorySchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    desc: { type: String, default: '' }
  },
  { _id: false }
);

const ShiftSchema = new mongoose.Schema(
  {
    brand: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true },
    industryId: { type: String, required: true, index: true },
    industryTitle: { type: String, default: '' },
    designationId: { type: String, required: true, index: true },
    categoryIds: { type: [String], default: [] },
    categories: { type: [CategorySchema], default: [] },
    /** legacy coarse bucket kept for older clients */
    category: {
      type: String,
      enum: ['dining', 'retail', 'logistics', 'warehouse', 'events', 'marketing', 'media', 'all'],
      default: 'dining',
      index: true
    },
    location: { type: String, required: true, trim: true },
    lat: { type: Number, default: 17.4326 },
    lng: { type: Number, default: 78.4071 },
    pay: { type: Number, required: true, min: 50 },
    durationHours: { type: Number, default: 6, min: 1, max: 16 },
<<<<<<< HEAD
    /** How many people the poster needs for this boon (1–3). */
    workersNeeded: { type: Number, default: 1, min: 1, max: 3 },
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    date: { type: String, default: 'Today' },
    shiftDateIso: { type: String, default: '' },
    description: { type: String, default: '', maxlength: 500 },
    workPhone: { type: String, default: '' },
    posterPhone: { type: String, required: true, index: true },
    posterName: { type: String, default: '' },
    distanceKm: { type: Number, default: 1.5 },
    logoUrl: { type: String, default: 'frenvi_logo.png' },
    outletPhoto: { type: String, default: '' },
    rating: { type: String, default: 'New ★' },
    verifiedOnly: { type: Boolean, default: true },
    minScoreRequired: { type: Number, default: 30 },
<<<<<<< HEAD
    /** Poster boost from Responses — ranks higher + re-notifies matching doers */
    boosted: { type: Boolean, default: false, index: true },
    boostedAt: { type: Date, default: null },
    urgent: { type: Boolean, default: false },
=======
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
    status: {
      type: String,
      enum: [
        'DRAFT',
        'PENDING_REVIEW',
        'NEEDS_CHANGES',
        'SCHEDULED',
        'LIVE',
        'FILLED',
        'CANCELLED',
        'EXPIRED',
        'REJECTED'
      ],
      default: 'PENDING_REVIEW',
      index: true
    },
    /** When status is SCHEDULED — auto-promotes to LIVE at this time */
    scheduledAt: { type: Date, default: null, index: true },
    active: { type: Boolean, default: false, index: true },
<<<<<<< HEAD
    /** First acceptor (legacy single-slot field). Prefer acceptedWorkers for multi-slot. */
    acceptedBy: { type: String, default: null },
    acceptedByName: { type: String, default: '' },
    acceptedAt: { type: Date, default: null },
    /** Acceptances for multi-person posts (up to workersNeeded). */
    acceptedWorkers: {
      type: [
        {
          phone: { type: String, required: true },
          name: { type: String, default: '' },
          acceptedAt: { type: Date, default: Date.now }
        }
      ],
      default: []
    },
=======
    acceptedBy: { type: String, default: null },
    acceptedByName: { type: String, default: '' },
    acceptedAt: { type: Date, default: null },
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
    reviewedAt: { type: Date, default: null },
    reviewedBy: { type: String, default: '' },
    rejectReason: { type: String, default: '' },
    /** Feedback from Frenvi team — shown to poster so they can fix & resubmit */
    adminFeedback: { type: String, default: '', maxlength: 1000 },
    feedbackAt: { type: Date, default: null },
    /**
<<<<<<< HEAD
     * Work lifecycle:
     * START — doer arrives → OTP to doer → poster enters → IN_PROGRESS
     * END   — doer requests checkout → OTP to poster → doer enters → COMPLETED
     */
    workStatus: {
      type: String,
      enum: ['NONE', 'AWAITING_START', 'IN_PROGRESS', 'COMPLETION_PENDING', 'COMPLETED'],
=======
     * Geofenced start-work flow:
     * doer arrives on-site → OTP shown to doer → poster enters OTP to start.
     */
    workStatus: {
      type: String,
      enum: ['NONE', 'AWAITING_START', 'IN_PROGRESS', 'COMPLETED'],
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
      default: 'NONE',
      index: true
    },
    doerArrivedAt: { type: Date, default: null },
    doerArriveLat: { type: Number, default: null },
    doerArriveLng: { type: Number, default: null },
    startOtp: { type: String, default: '' },
    startOtpExpires: { type: Date, default: null },
<<<<<<< HEAD
    workStartedAt: { type: Date, default: null },
    /** End / checkout OTP (HMAC hash stored; plain code only for poster while pending) */
    endOtpHash: { type: String, default: '' },
    endOtpCode: { type: String, default: '' },
    endOtpExpires: { type: Date, default: null },
    endOtpUsedAt: { type: Date, default: null },
    endOtpWorkerPhone: { type: String, default: '' },
    checkoutRequestedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    actualDurationMinutes: { type: Number, default: null },
    /** After COMPLETED — worker selects how they got paid */
    paymentStatus: {
      type: String,
      enum: ['NONE', 'PENDING_SELECTION', 'CONFIRMED'],
      default: 'NONE'
    },
    paymentMethod: {
      type: String,
      enum: ['', 'CASH', 'UPI'],
      default: ''
    },
    paymentConfirmedAt: { type: Date, default: null }
=======
    workStartedAt: { type: Date, default: null }
>>>>>>> ea075ffaaee34523dbf0dce6614371553b068d14
  },
  { timestamps: true }
);

ShiftSchema.index({ active: 1, status: 1, pay: -1 });
ShiftSchema.index({ industryId: 1, designationId: 1, active: 1 });

module.exports = mongoose.model('Shift', ShiftSchema);
