const express = require('express');
const router = express.Router();
const kycController = require('../controllers/kycController');
const digilockerKycController = require('../controllers/digilockerKycController');
const { requireAuth } = require('../middleware/auth');

// Shared status (Aadhaar OTP controller — covers verified users from either path)
router.get('/status', requireAuth, kycController.getStatus);

// Aadhaar OTP (OKYC) — age / gender eligibility
router.post('/send-otp', requireAuth, kycController.sendOtp);
router.post('/verify-otp', requireAuth, kycController.verifyOtp);

// DigiLocker Aadhaar
router.post('/digilocker/start', requireAuth, digilockerKycController.start);
router.get('/digilocker/status', requireAuth, digilockerKycController.pollStatus);
router.get('/digilocker/callback', digilockerKycController.callback);
router.post('/webhooks/digilocker', digilockerKycController.webhook);

module.exports = router;
