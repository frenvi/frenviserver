const express = require('express');
const router = express.Router();
const userDataController = require('../controllers/userDataController');
const fcmController = require('../controllers/fcmController');
const { requireAuth } = require('../middleware/auth');

// Cashfree browser return — no JWT (payment redirect)
router.get('/wallet/topup/return', userDataController.topUpReturn);

// Admin Doer Reliability Monitor & Ban controls
router.get('/admin/doer-monitor', userDataController.getDoerMonitor);
router.post('/admin/:phone/ban', userDataController.setUserBan);

// All account data requires auth (JWT preferred; phone fallback while ALLOW_PHONE_AUTH=true)
router.get('/me', requireAuth, userDataController.getMe);
router.patch('/me', requireAuth, userDataController.updateMe);
router.delete('/me', requireAuth, userDataController.deleteMe);
router.get('/wallet', requireAuth, userDataController.getWallet);
router.get('/stats', requireAuth, userDataController.getDoerStats);
router.post('/wallet/settle-fees', requireAuth, userDataController.settleTaskFees);
router.post('/wallet/share-pay-link', requireAuth, userDataController.createSharePayLink);
router.post('/wallet/topup', requireAuth, userDataController.topUpWallet);
router.post('/wallet/topup/confirm', requireAuth, userDataController.confirmTopUp);
router.post('/wallet/topup/sync', requireAuth, userDataController.syncTopUps);
router.post('/fcm-token', requireAuth, fcmController.registerToken);
router.delete('/fcm-token', requireAuth, fcmController.removeToken);
router.get('/notifications', requireAuth, userDataController.getNotifications);
router.post('/notifications/:id/read', requireAuth, userDataController.markNotificationRead);
router.post('/notifications/clear', requireAuth, userDataController.clearNotifications);
router.get('/my-shifts', requireAuth, userDataController.getMyAcceptedShifts);

module.exports = router;
