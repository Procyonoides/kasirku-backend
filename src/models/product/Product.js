const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  sku: { type: String, unique: true, sparse: true },
  barcode: { type: String, sparse: true },
  category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
  description: { type: String, default: '' },
  image: { type: String, default: null },
  buyPrice: { type: Number, required: true, min: 0 },
  sellPrice: { type: Number, required: true, min: 0 },
  stock: { type: Number, default: 0, min: 0 },
  minStock: { type: Number, default: 5 },
  unit: { type: mongoose.Schema.Types.ObjectId, ref: 'Unit', default: null },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

productSchema.virtual('profitMargin').get(function () {
  if (this.buyPrice === 0) return 0;
  return (((this.sellPrice - this.buyPrice) / this.buyPrice) * 100).toFixed(2);
});

productSchema.virtual('stockStatus').get(function () {
  if (this.stock === 0) return 'habis';
  if (this.stock <= this.minStock) return 'menipis';
  return 'aman';
});

productSchema.index({ isActive: 1, name: 1 });
productSchema.index({ category: 1 });

productSchema.set('toJSON', { virtuals: true });
productSchema.set('toObject', { virtuals: true });

// SKU otomatis dari penghitung atomik. Dulu memakai countDocuments()+1, yang bentrok
// setelah ada produk dihapus atau saat dua produk dibuat bersamaan.
productSchema.pre('save', async function () {
  if (this.sku) return;
  const Counter = require('../counter/Counter');
  const Product = mongoose.model('Product');
  for (let i = 0; i < 20; i++) {
    const candidate = `PRD-${String(await Counter.next('sku', this.$session())).padStart(5, '0')}`;
    // Lewati nomor yang sudah dipakai (mis. SKU yang diketik manual)
    if (!(await Product.exists({ sku: candidate }).session(this.$session()))) { this.sku = candidate; return; }
  }
  throw new Error('Gagal membuat SKU otomatis.');
});

module.exports = mongoose.model('Product', productSchema);