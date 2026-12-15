const express = require('express');
const router = express.Router();
const catalogController = require('../controllers/catalogController');

// GET /api/catalog — full userTypes + industries + designations (Cloudinary photos)
router.get('/', catalogController.getFullCatalog);

// GET /api/catalog/designations?industryId=&userTypeId=
router.get('/designations', catalogController.getDesignations);

// Admin: update Who-are-you / industry / designation / category photos
router.patch('/admin/photo', catalogController.updateCatalogPhoto);
router.put('/admin/photo', catalogController.updateCatalogPhoto);

module.exports = router;
