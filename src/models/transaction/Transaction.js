const mongoose = require('mongoose');
const Counter = require('../counter/Counter');

const transactionItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true },
  productSku: { type: String },
  qty: { type: Number, required: true, min: 1 },
  buyPrice: { type: Number, required: true },
  sellPrice: { type: Number, required: true },
  originalPrice: { type: Number },
  isCustomPrice: { type: Boolean, default: false },
  discount: { type: Number, default: 0 },
  subtotal: { type: Number, required: true }
}, { _id: false });

const transactionSchema = new mongoose.Schema({
  invoiceNumber: { type: String, unique: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
  customerName: { type: String, default: 'Umum' },
  items: [transactionItemSchema],
  subtotal: { type: Number, required: true },
  discountTotal: { type: Number, default: 0 },
  discountPercent: { type: Number, default: 0 },
  tax: { type: Number, default: 0 },
  taxPercent: { type: Number, default: 0 },
  surcharge: { type: Number, default: 0 },
  grandTotal: { type: Number, required: true },
  paymentMethod: {
    type: String,
    enum: ['tunai', 'transfer', 'qris', 'hutang', 'kartu_debit', 'kartu_kredit'],
    default: 'tunai'
  },
  amountPaid: { type: Number, default: 0 },
  change: { type: Number, default: 0 },
  isDebt: { type: Boolean, default: false },
  downPayment: { type: Number, default: 0 },
  downPaymentMethod: { type: String, enum: ['tunai', 'transfer', 'qris', 'kartu_debit', 'kartu_kredit'], default: 'tunai' },
  keptChange: { type: Number, default: 0 },
  pointsUsed: { type: Number, default: 0 },
  pointsEarned: { type: Number, default: 0 },
  pointsDiscount: { type: Number, default: 0 },
  debtPaidAt: { type: Date, default: null },
  notes: { type: String, default: '' },
  status: { type: String, enum: ['selesai', 'dibatalkan', 'hutang'], default: 'selesai' },
  cashier: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

// Index untuk filter yang sering dipakai (laporan, dashboard, daftar transaksi, hutang)
transactionSchema.index({ createdAt: -1 });
transactionSchema.index({ status: 1, createdAt: -1 });
transactionSchema.index({ status: 1, debtPaidAt: 1 });
transactionSchema.index({ customer: 1, createdAt: -1 });
transactionSchema.index({ isDebt: 1, status: 1 });

// Nomor urut invoice tertinggi yang sudah ada di database (dipakai sekali saat server start)
transactionSchema.statics.maxInvoiceSeq = async function () {
  const [row] = await this.aggregate([
    { $match: { invoiceNumber: { $regex: /^INV-\d{8}-\d+$/ } } },
    { $project: { seq: { $toInt: { $arrayElemAt: [{ $split: ['$invoiceNumber', '-'] }, 2] } } } },
    { $group: { _id: null, max: { $max: '$seq' } } }
  ]);
  return row ? row.max : 0;
};

transactionSchema.pre('save', async function () {
  if (!this.invoiceNumber) {
    // Tanggal menurut WIB, supaya transaksi dini hari tidak bertanggal kemarin
    const dateStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }).replace(/-/g, '');

    // Nomor urut dari penghitung atomik: cepat (tidak memindai semua transaksi) dan
    // dua transaksi bersamaan tidak akan mendapat nomor yang sama.
    const nextSeq = await Counter.next('invoice', this.$session());

    this.invoiceNumber = `INV-${dateStr}-${String(nextSeq).padStart(4, '0')}`;
  }
});

module.exports = mongoose.model('Transaction', transactionSchema);