const express = require('express');
const router = express.Router();
const kycController = require('../controllers/kycController');
const { requireAuth } = require('../middleware/auth');

// Aadhaar OTP KYC only (age / gender eligibility)
router.get('/status', requireAuth, kycController.getStatus);
router.post('/send-otp', requireAuth, kycController.sendOtp);
router.post('/verify-otp', requireAuth, kycController.verifyOtp);

module.exports = router;
