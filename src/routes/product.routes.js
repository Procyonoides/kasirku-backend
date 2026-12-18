const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const productController = require('../controllers/product/product.controller');
const upload = require('../config/multer');
const fs = require('fs');
const path = require('path');

// Hapus file foto produk dari disk. Hanya nama file yang dipakai (path.basename),
// jadi isi field image tidak bisa diarahkan ke file di luar folder uploads.
const removeImageFile = (image) => {
  if (!image) return;
  const filePath = path.join(upload.uploadDir, path.basename(String(image).split('?')[0]));
  try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* abaikan */ }
};
const { validateProductCreate, validateProductUpdate, validateProductSearch, validateId, validateStockUpdate, validate } = require('../middleware/validators');

router.use(authenticate);

router.get('/', productController.getAll);
router.get('/low-stock', productController.getLowStock);
router.get('/top-selling', productController.getTopSelling);
router.get('/search', validateProductSearch, validate, productController.search);
router.get('/:id', validateId, validate, productController.getOne);
router.post('/', authorize('owner', 'admin'), validateProductCreate, validate, productController.create);
router.put('/:id', authorize('owner', 'admin'), validateProductUpdate, validate, productController.update);
// Ubah stok manual: hanya owner/admin, dan setiap perubahan tercatat di riwayat stok
router.patch('/:id/stock', authorize('owner', 'admin'), validateStockUpdate, validate, productController.updateStock);
router.get('/:id/stock-history', authorize('owner', 'admin'), validateId, validate, productController.getStockHistory);
router.delete('/:id', authorize('owner'), validateId, validate, productController.delete);
router.post('/:id/upload-image', authorize('owner', 'admin'), validateId, validate, upload.single('image'), async (req, res, next) => {
  try {
    const product = await require('../models/product/Product').findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, message: 'Produk tidak ditemukan.' });

    if (!req.file) return res.status(400).json({ success: false, message: 'File foto wajib diupload.' });

    // Hapus foto lama kalau ada
    removeImageFile(product.image);

    // Simpan path relatif (bukan http://localhost:3000/...) supaya foto tampil dari perangkat mana pun
    product.image = `/uploads/products/${req.file.filename}`;
    await product.save();

    res.json({ success: true, message: 'Foto berhasil diupload.', data: product });
  } catch (err) { next(err); }
});

router.delete('/:id/delete-image', authorize('owner', 'admin'), validateId, validate, async (req, res, next) => {
  try {
    const product = await require('../models/product/Product').findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, message: 'Produk tidak ditemukan.' });

    if (product.image) {
      removeImageFile(product.image);
      product.image = null;
      await product.save();
    }

    res.json({ success: true, message: 'Foto berhasil dihapus.' });
  } catch (err) { next(err); }
});

module.exports = router;