const PricingTier = require('../models/PricingTier');

/** Frenvi launch pricing (offer headroom) — source of truth until admin edits */
const LAUNCH_PRICING = [
  { hours: 1, feePercent: 16, newbiePayout: 140, skilledPayout: 170, posterPaysNewbie: 167, posterPaysSkilled: 202, feeNewbie: 27, feeSkilled: 32 },
  { hours: 2, feePercent: 15, newbiePayout: 280, skilledPayout: 340, posterPaysNewbie: 329, posterPaysSkilled: 400, feeNewbie: 49, feeSkilled: 60 },
  { hours: 3, feePercent: 14, newbiePayout: 420, skilledPayout: 510, posterPaysNewbie: 488, posterPaysSkilled: 593, feeNewbie: 68, feeSkilled: 83 },
  { hours: 4, feePercent: 13, newbiePayout: 560, skilledPayout: 680, posterPaysNewbie: 644, posterPaysSkilled: 782, feeNewbie: 84, feeSkilled: 102 },
  { hours: 5, feePercent: 12, newbiePayout: 700, skilledPayout: 850, posterPaysNewbie: 795, posterPaysSkilled: 966, feeNewbie: 95, feeSkilled: 116 },
  { hours: 6, feePercent: 11, newbiePayout: 840, skilledPayout: 1020, posterPaysNewbie: 944, posterPaysSkilled: 1146, feeNewbie: 104, feeSkilled: 126 },
  { hours: 7, feePercent: 10, newbiePayout: 980, skilledPayout: 1190, posterPaysNewbie: 1089, posterPaysSkilled: 1322, feeNewbie: 109, feeSkilled: 132 },
  { hours: 8, feePercent: 9, newbiePayout: 1120, skilledPayout: 1360, posterPaysNewbie: 1231, posterPaysSkilled: 1495, feeNewbie: 111, feeSkilled: 135 },
  { hours: 9, feePercent: 8, newbiePayout: 1260, skilledPayout: 1530, posterPaysNewbie: 1370, posterPaysSkilled: 1663, feeNewbie: 110, feeSkilled: 133 }
];

function normalizeSkill(skill) {
  const s = String(skill || 'newbie').trim().toLowerCase();
  if (s === 'skilled' || s === 'pro' || s === 'expert') return 'skilled';
  return 'newbie';
}

function clampHours(hours) {
  const h = Math.round(Number(hours) || 1);
  return Math.max(1, Math.min(9, h));
}

function rowToObject(doc) {
  if (!doc) return null;
  const o = doc.toObject ? doc.toObject() : { ...doc };
  return {
    hours: Number(o.hours),
    feePercent: Number(o.feePercent),
    newbiePayout: Number(o.newbiePayout),
    skilledPayout: Number(o.skilledPayout),
    posterPaysNewbie: Number(o.posterPaysNewbie),
    posterPaysSkilled: Number(o.posterPaysSkilled),
    feeNewbie: Number(o.feeNewbie),
    feeSkilled: Number(o.feeSkilled),
    active: o.active !== false
  };
}

function computeFromPayout(payout, feePercent) {
  const pay = Math.round(Number(payout) || 0);
  const pct = Number(feePercent) || 0;
  const rate = Math.max(0, Math.min(99.9, pct)) / 100;
  const posterPays = rate >= 1 ? pay : Math.round(pay / (1 - rate));
  const fee = Math.max(0, posterPays - pay);
  return { payout: pay, posterPays, fee, feePercent: pct };
}

async function seedIfEmpty() {
  try {
    const count = await PricingTier.countDocuments();
    if (count > 0) return { seeded: false, count };
    await PricingTier.insertMany(LAUNCH_PRICING.map((r) => ({ ...r, active: true })));
    console.log(`✅ [PRICING] Seeded ${LAUNCH_PRICING.length} launch pricing tiers`);
    return { seeded: true, count: LAUNCH_PRICING.length };
  } catch (err) {
    console.warn('⚠️ [PRICING] seed failed:', err && err.message);
    return { seeded: false, error: err && err.message };
  }
}

async function listTiers() {
  await seedIfEmpty();
  let rows = await PricingTier.find({ active: { $ne: false } }).sort({ hours: 1 }).lean();
  if (!rows.length) rows = LAUNCH_PRICING;
  return rows.map(rowToObject);
}

async function getTierForHours(hours) {
  const h = clampHours(hours);
  await seedIfEmpty();
  let row = await PricingTier.findOne({ hours: h, active: { $ne: false } }).lean();
  if (!row) row = LAUNCH_PRICING.find((r) => r.hours === h) || LAUNCH_PRICING[LAUNCH_PRICING.length - 1];
  return rowToObject(row);
}

/**
 * Quote floor + amounts for a boon length + skill band.
 * optionalPayout: if poster raised pay, recompute posterPays / fee (never below floor).
 */
async function quote(hours, skillLevel, optionalPayout) {
  const tier = await getTierForHours(hours);
  const skill = normalizeSkill(skillLevel);
  const floorPayout = skill === 'skilled' ? tier.skilledPayout : tier.newbiePayout;
  const floorPoster = skill === 'skilled' ? tier.posterPaysSkilled : tier.posterPaysNewbie;
  const floorFee = skill === 'skilled' ? tier.feeSkilled : tier.feeNewbie;

  let payout = floorPayout;
  if (optionalPayout != null && Number.isFinite(Number(optionalPayout))) {
    payout = Math.max(floorPayout, Math.round(Number(optionalPayout)));
  }

  const tip = Math.max(0, payout - floorPayout);
  // Tips/extra pay above floor have 0% deduction — 100% goes to the worker
  const posterPays = floorPoster + tip;
  const fee = floorFee;

  return {
    hours: tier.hours,
    skillLevel: skill,
    feePercent: tier.feePercent,
    floorPayout,
    payout,
    tip,
    posterPays,
    frenviFee: fee,
    canIncrease: true,
    canDecrease: false,
    tier
  };
}

async function upsertTier(hours, patch) {
  const h = clampHours(hours);
  const existing = await PricingTier.findOne({ hours: h });
  const next = {
    hours: h,
    feePercent: Number(patch.feePercent),
    newbiePayout: Number(patch.newbiePayout),
    skilledPayout: Number(patch.skilledPayout),
    posterPaysNewbie: Number(patch.posterPaysNewbie),
    posterPaysSkilled: Number(patch.posterPaysSkilled),
    feeNewbie: Number(patch.feeNewbie),
    feeSkilled: Number(patch.feeSkilled),
    active: patch.active !== false
  };

  const required = [
    'feePercent',
    'newbiePayout',
    'skilledPayout',
    'posterPaysNewbie',
    'posterPaysSkilled',
    'feeNewbie',
    'feeSkilled'
  ];
  for (const key of required) {
    if (!Number.isFinite(next[key]) || next[key] < 0) {
      const err = new Error(`Invalid ${key}`);
      err.code = 'INVALID_TIER';
      throw err;
    }
  }

  // Keep posterPays / fee consistent if admin only edits payout + %
  if (patch.autoCompute) {
    const n = computeFromPayout(next.newbiePayout, next.feePercent);
    const s = computeFromPayout(next.skilledPayout, next.feePercent);
    next.posterPaysNewbie = n.posterPays;
    next.feeNewbie = n.fee;
    next.posterPaysSkilled = s.posterPays;
    next.feeSkilled = s.fee;
  }

  if (existing) {
    Object.assign(existing, next);
    await existing.save();
    return rowToObject(existing);
  }
  const created = await PricingTier.create(next);
  return rowToObject(created);
}

async function replaceAll(tiers) {
  if (!Array.isArray(tiers) || !tiers.length) {
    const err = new Error('tiers array required');
    err.code = 'INVALID_TIERS';
    throw err;
  }
  const normalized = [];
  for (const t of tiers) {
    const h = clampHours(t.hours);
    const row = {
      hours: h,
      feePercent: Number(t.feePercent),
      newbiePayout: Number(t.newbiePayout),
      skilledPayout: Number(t.skilledPayout),
      posterPaysNewbie: Number(t.posterPaysNewbie),
      posterPaysSkilled: Number(t.posterPaysSkilled),
      feeNewbie: Number(t.feeNewbie),
      feeSkilled: Number(t.feeSkilled),
      active: t.active !== false
    };
    if (t.autoCompute) {
      const n = computeFromPayout(row.newbiePayout, row.feePercent);
      const s = computeFromPayout(row.skilledPayout, row.feePercent);
      row.posterPaysNewbie = n.posterPays;
      row.feeNewbie = n.fee;
      row.posterPaysSkilled = s.posterPays;
      row.feeSkilled = s.fee;
    }
    for (const key of Object.keys(row)) {
      if (key === 'active' || key === 'hours') continue;
      if (!Number.isFinite(row[key]) || row[key] < 0) {
        const err = new Error(`Invalid ${key} for ${h}h`);
        err.code = 'INVALID_TIER';
        throw err;
      }
    }
    normalized.push(row);
  }
  await PricingTier.deleteMany({});
  await PricingTier.insertMany(normalized);
  return listTiers();
}

/**
 * Doer acceptance fee for a shift — uses Hours → Fee % (not a flat 5%).
 * Prefer feePercent stored on the shift; else look up the tier by durationHours.
 * Fee = round(workerPay × feePercent / 100), minimum ₹1 when pay > 0.
 */
async function acceptanceFeeForShift(shiftLike) {
  const pay = Math.max(0, Math.round(Number(shiftLike && shiftLike.pay) || 0));
  let feePercent = Number(shiftLike && shiftLike.feePercent);
  const hours = clampHours(
    (shiftLike && (shiftLike.durationHours || shiftLike.hours)) || 1
  );

  if (!Number.isFinite(feePercent) || feePercent <= 0) {
    const tier = await getTierForHours(hours);
    feePercent = Number(tier && tier.feePercent) || 0;
  }

  feePercent = Math.max(0, Math.min(100, feePercent));
  const fee = pay > 0 ? Math.max(1, Math.round((pay * feePercent) / 100)) : 0;

  return {
    hours,
    feePercent,
    pay,
    fee
  };
}

module.exports = {
  LAUNCH_PRICING,
  normalizeSkill,
  clampHours,
  computeFromPayout,
  seedIfEmpty,
  listTiers,
  getTierForHours,
  quote,
  upsertTier,
  replaceAll,
  acceptanceFeeForShift
};
