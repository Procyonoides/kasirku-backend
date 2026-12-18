const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { validateReportFilters, validate } = require('../middleware/validators');
const reportController = require('../controllers/report/report.controller');

router.use(authenticate);

// Kategori terlaris dipakai Dashboard (semua role). Laporan lain hanya owner/admin, sama dengan menu Laporan.
const reportRoles = authorize('owner', 'admin');

router.get('/sales', reportRoles, validateReportFilters, validate, reportController.salesReport);
router.get('/profit-loss', reportRoles, validateReportFilters, validate, reportController.profitLoss);
router.get('/top-products', reportRoles, validateReportFilters, validate, reportController.topProducts);
router.get('/top-categories', validateReportFilters, validate, reportController.topCategories);
router.get('/cashflow', reportRoles, validateReportFilters, validate, reportController.cashflow);
router.get('/custom-price', reportRoles, validateReportFilters, validate, reportController.customPriceReport);

module.exports = router;