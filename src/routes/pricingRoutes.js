const express = require('express');
const router = express.Router();
const pricingController = require('../controllers/pricingController');

// Public — app post flow + admin both read the same table
router.get('/', pricingController.list);
router.get('/quote', pricingController.quote);

// Admin mutations (staff panel; no worker JWT required — same pattern as boon admin routes)
router.put('/', pricingController.replace);
router.put('/:hours', pricingController.upsert);
router.post('/reset', pricingController.reset);

module.exports = router;
