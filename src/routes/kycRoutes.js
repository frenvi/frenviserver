const express = require('express');
const router = express.Router();
const digilockerKycController = require('../controllers/digilockerKycController');
const { requireAuth } = require('../middleware/auth');

// DigiLocker KYC (Cashfree Offline Aadhaar OTP / OKYC is discontinued)
router.get('/status', requireAuth, digilockerKycController.getStatus);
router.post('/digilocker/start', requireAuth, digilockerKycController.start);
router.get('/digilocker/status', requireAuth, digilockerKycController.pollStatus);

// Provider callbacks — public
router.get('/digilocker/callback', digilockerKycController.callback);
router.post('/webhooks/digilocker', digilockerKycController.webhook);

module.exports = router;
