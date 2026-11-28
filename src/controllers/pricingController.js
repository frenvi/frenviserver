const pricingService = require('../services/pricingService');

const pricingController = {
  /** GET /api/pricing — full launch table */
  async list(req, res) {
    try {
      const tiers = await pricingService.listTiers();
      return res.json({
        success: true,
        data: tiers,
        meta: {
          model: 'launch',
          note: 'Poster can raise worker payout above floor; cannot reduce below floor'
        }
      });
    } catch (err) {
      console.error('pricing list error:', err);
      return res.status(500).json({ success: false, message: 'Could not load pricing' });
    }
  },

  /** GET /api/pricing/quote?hours=6&skill=newbie&payout=900 */
  async quote(req, res) {
    try {
      const body = req.body || {};
      const hours = Number(req.query.hours || body.hours);
      const skill = req.query.skill || req.query.skillLevel || body.skillLevel || 'newbie';
      const payout =
        req.query.payout != null && req.query.payout !== ''
          ? Number(req.query.payout)
          : body.payout != null && body.payout !== ''
            ? Number(body.payout)
            : null;
      const q = await pricingService.quote(hours, skill, payout);
      return res.json({ success: true, data: q });
    } catch (err) {
      console.error('pricing quote error:', err);
      return res.status(500).json({ success: false, message: 'Could not quote pricing' });
    }
  },

  /** PUT /api/pricing — replace full table (admin) */
  async replace(req, res) {
    try {
      const tiers = req.body.tiers || req.body.data || req.body;
      const list = await pricingService.replaceAll(Array.isArray(tiers) ? tiers : []);
      return res.json({ success: true, data: list, message: 'Pricing table updated' });
    } catch (err) {
      const status = err.code === 'INVALID_TIER' || err.code === 'INVALID_TIERS' ? 400 : 500;
      return res.status(status).json({
        success: false,
        code: err.code || 'PRICING_SAVE_FAILED',
        message: err.message || 'Could not save pricing'
      });
    }
  },

  /** PUT /api/pricing/:hours — update one row */
  async upsert(req, res) {
    try {
      const hours = Number(req.params.hours);
      const row = await pricingService.upsertTier(hours, req.body || {});
      return res.json({ success: true, data: row, message: `${row.hours}h tier updated` });
    } catch (err) {
      const status = err.code === 'INVALID_TIER' ? 400 : 500;
      return res.status(status).json({
        success: false,
        code: err.code || 'PRICING_SAVE_FAILED',
        message: err.message || 'Could not save tier'
      });
    }
  },

  /** POST /api/pricing/reset — restore launch defaults */
  async reset(req, res) {
    try {
      const list = await pricingService.replaceAll(pricingService.LAUNCH_PRICING);
      return res.json({ success: true, data: list, message: 'Restored launch pricing' });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message || 'Reset failed' });
    }
  }
};

module.exports = pricingController;
