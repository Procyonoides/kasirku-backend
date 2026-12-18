const mongoose = require('mongoose');

// Riwayat perubahan stok manual (tambah/kurang/koreksi lewat edit produk),
// supaya selalu jelas siapa mengubah stok, kapan, dan dari berapa ke berapa.
// Perubahan stok dari transaksi penjualan/pembatalan sudah tercatat di Transaction.
const stockMovementSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true },
  type: { type: String, enum: ['tambah', 'kurang', 'koreksi'], required: true },
  qty: { type: Number, required: true },            // selalu positif
  stockBefore: { type: Number, required: true },
  stockAfter: { type: Number, required: true },
  note: { type: String, default: '' },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

stockMovementSchema.index({ product: 1, createdAt: -1 });

module.exports = mongoose.model('StockMovement', stockMovementSchema);
