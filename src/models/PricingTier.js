const mongoose = require('mongoose');

/**
 * Launch pricing row — one per boon length (hours).
 * Poster can raise worker payout above newbie/skilled floor, never below.
 */
const PricingTierSchema = new mongoose.Schema(
  {
    hours: { type: Number, required: true, unique: true, min: 1, max: 16 },
    feePercent: { type: Number, required: true, min: 0, max: 100 },
    newbiePayout: { type: Number, required: true, min: 0 },
    skilledPayout: { type: Number, required: true, min: 0 },
    posterPaysNewbie: { type: Number, required: true, min: 0 },
    posterPaysSkilled: { type: Number, required: true, min: 0 },
    feeNewbie: { type: Number, required: true, min: 0 },
    feeSkilled: { type: Number, required: true, min: 0 },
    active: { type: Boolean, default: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model('PricingTier', PricingTierSchema);
