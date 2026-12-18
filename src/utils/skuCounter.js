const Product = require('../models/product/Product');
const Counter = require('../models/counter/Counter');

// Samakan penghitung SKU dengan nomor PRD-xxxxx tertinggi yang sudah ada.
// Dipanggil saat server start dan setelah restore backup. Tidak pernah menurunkan nilai penghitung.
const syncSkuCounter = async () => {
  const [row] = await Product.aggregate([
    { $match: { sku: { $regex: '^PRD-\\d+$' } } },
    { $group: { _id: null, max: { $max: { $toLong: { $substrCP: ['$sku', 4, 20] } } } } }
  ]);
  const max = row ? Number(row.max) : 0;
  await Counter.ensureAtLeast('sku', max);
  return max;
};

module.exports = { syncSkuCounter };
