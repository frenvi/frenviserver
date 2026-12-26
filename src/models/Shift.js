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
    /** Worker payout (floor from pricing table; poster may raise, never lower) */
    pay: { type: Number, required: true, min: 50 },
    durationHours: { type: Number, default: 6, min: 1, max: 9 },
    /** Pricing band used for floor: newbie | skilled */
    skillLevel: {
      type: String,
      enum: ['newbie', 'skilled'],
      default: 'newbie',
      index: true
    },
    feePercent: { type: Number, default: 0, min: 0, max: 100 },
    /** Total poster charge = worker payout + Frenvi fee */
    posterPays: { type: Number, default: 0, min: 0 },
    frenviFee: { type: Number, default: 0, min: 0 },
    /** Snapshot of pricing floor at post time */
    payFloor: { type: Number, default: 0, min: 0 },
    /** How many people the poster needs for this boon (1–3). */
    workersNeeded: { type: Number, default: 1, min: 1, max: 3 },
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
    workerRatings: [
      {
        workerPhone: { type: String, default: '' },
        workerName: { type: String, default: '' },
        stars: { type: Number, min: 1, max: 5, required: true },
        comment: { type: String, default: '' },
        ratedAt: { type: Date, default: Date.now }
      }
    ],
    verifiedOnly: { type: Boolean, default: true },
    minScoreRequired: { type: Number, default: 30 },
    /** Poster boost from Responses — ranks higher + re-notifies matching doers */
    boosted: { type: Boolean, default: false, index: true },
    boostedAt: { type: Date, default: null },
    boostExtraPay: { type: Number, default: 0 },
    /** Who cancelled it (kept so accepted doers can still see "Poster cancelled this boon") */
    cancelledBy: { type: String, enum: ['', 'POSTER', 'ADMIN'], default: '' },
    cancelledAt: { type: Date, default: null },
    /** Late-cancel charge applied to the poster when they cancelled (0 = free cancel) */
    cancelFee: { type: Number, default: 0 },
    noShowPenaltyApplied: { type: Boolean, default: false },
    noShowPenaltyAmount: { type: Number, default: 0 },
    urgent: { type: Boolean, default: false },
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
    /** First acceptor (legacy single-slot field). Prefer acceptedWorkers for multi-slot. */
    acceptedBy: { type: String, default: null },
    acceptedByName: { type: String, default: '' },
    acceptedAt: { type: Date, default: null },
    /** Reminder offsets already sent after accept: "30", "15", "5" */
    remindersSent: { type: [String], default: [] },
    cancelledByPhones: { type: [String], default: [] },
    /** Doers whose platform fee is charged when the work is COMPLETED (not at acceptance). */
    feeDeferredWorkers: { type: [String], default: [] },
    feeChargedWorkers: { type: [String], default: [] },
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
    reviewedAt: { type: Date, default: null },
    reviewedBy: { type: String, default: '' },
    rejectReason: { type: String, default: '' },
    /** Feedback from Frenvi team — shown to poster so they can fix & resubmit */
    adminFeedback: { type: String, default: '', maxlength: 1000 },
    feedbackAt: { type: Date, default: null },
    /**
     * Work lifecycle:
     * START — doer arrives → OTP to doer → poster enters → IN_PROGRESS
     * END   — doer requests checkout → OTP to poster → doer enters → COMPLETED
     */
    workStatus: {
      type: String,
      enum: ['NONE', 'AWAITING_START', 'IN_PROGRESS', 'COMPLETION_PENDING', 'COMPLETED'],
      default: 'NONE',
      index: true
    },
    doerArrivedAt: { type: Date, default: null },
    doerArriveLat: { type: Number, default: null },
    doerArriveLng: { type: Number, default: null },
    startOtp: { type: String, default: '' },
    startOtpExpires: { type: Date, default: null },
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
    paymentConfirmedAt: { type: Date, default: null },
    /** Poster's own "did you pay?" answer after COMPLETED */
    posterPaymentStatus: {
      type: String,
      enum: ['NONE', 'CONFIRMED'],
      default: 'NONE'
    },
    posterPaymentMethod: {
      type: String,
      enum: ['', 'CASH', 'UPI'],
      default: ''
    },
    posterPaymentConfirmedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

ShiftSchema.index({ active: 1, status: 1, pay: -1 });
ShiftSchema.index({ industryId: 1, designationId: 1, active: 1 });

module.exports = mongoose.model('Shift', ShiftSchema);
