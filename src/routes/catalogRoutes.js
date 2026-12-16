const express = require('express');
const router = express.Router();
const catalogController = require('../controllers/catalogController');
const catalogAdmin = require('../controllers/catalogAdminController');

// GET /api/catalog — full userTypes + industries + designations (Cloudinary photos)
router.get('/', catalogController.getFullCatalog);

// GET /api/catalog/designations?industryId=&userTypeId=
router.get('/designations', catalogController.getDesignations);

// Admin: update Who-are-you / industry / designation / category photos
router.patch('/admin/photo', catalogController.updateCatalogPhoto);
router.put('/admin/photo', catalogController.updateCatalogPhoto);

// Admin: full CRUD — Who-are-you, industries, designations
router.post('/admin/item', catalogAdmin.createItem);
router.patch('/admin/item/:kind/:id', catalogAdmin.updateItem);
router.delete('/admin/item/:kind/:id', catalogAdmin.deleteItem);

// Admin: full CRUD — tasks (categories) inside a designation
router.post('/admin/category', catalogAdmin.createCategory);
router.patch('/admin/category/:designationId/:categoryId', catalogAdmin.updateCategory);
router.delete('/admin/category/:designationId/:categoryId', catalogAdmin.deleteCategory);

module.exports = router;
