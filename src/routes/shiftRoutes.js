const express = require('express');
const router = express.Router();
const shiftController = require('../controllers/shiftController');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const accountsController = require('../controllers/accountsController');

// Public browse — optional JWT so personalized filters can use auth phone later
router.get('/', optionalAuth, shiftController.getShifts);

// Admin boon review & reports (staff panel)
router.get('/admin/pending', shiftController.getPendingReview);
router.get('/admin/all', shiftController.getAdminAllBoons);
router.get('/admin/accounts', accountsController.getAccounts);
router.get('/admin/reports', shiftController.getAdminReports);
router.patch('/admin/reports/:reportId', shiftController.updateAdminReport);
router.put('/admin/:id', shiftController.adminUpdateShift);
router.post('/admin/:id/approve', shiftController.approveShift);
router.post('/admin/:id/reject', shiftController.rejectShift);
router.post('/admin/:id/feedback', shiftController.sendBoonFeedback);

// Account-bound shift actions
router.post('/work-phone/send-otp', requireAuth, shiftController.sendWorkPhoneOtp);
router.post('/work-phone/verify-otp', requireAuth, shiftController.verifyWorkPhoneOtp);
router.get('/mine', requireAuth, shiftController.getMyShifts);
router.put('/:id', requireAuth, shiftController.updateMyShift);
router.post('/:id/boost', requireAuth, shiftController.boostShift);
router.post('/', requireAuth, shiftController.createShift);
router.post('/accept', requireAuth, shiftController.acceptShift);
router.post('/:id/cancel', requireAuth, shiftController.cancelShift);
router.post('/:id/poster-cancel-worker', requireAuth, shiftController.posterCancelWorker);
router.post('/:id/poster-cancel', requireAuth, shiftController.posterCancelShift);
router.post('/:id/report', requireAuth, shiftController.reportShiftUser);
router.post('/:id/rate', requireAuth, shiftController.rateShift);
router.post('/:id/arrive', requireAuth, shiftController.arriveAtShift);
router.post('/:id/confirm-start', requireAuth, shiftController.confirmStart);
router.post('/:id/request-checkout', requireAuth, shiftController.requestCheckout);
router.post('/:id/verify-end-otp', requireAuth, shiftController.verifyEndOtp);
router.post('/:id/confirm-payment', requireAuth, shiftController.confirmPayment);
router.post('/:id/poster-confirm-payment', requireAuth, shiftController.posterConfirmPayment);

module.exports = router;
