const Transaction = require('../models/transaction/Transaction');
const Counter = require('../models/counter/Counter');

// Samakan penghitung invoice dengan nomor tertinggi yang sudah ada di database.
// Dipanggil saat server start dan setelah restore backup. Tidak pernah menurunkan nilai penghitung.
const syncInvoiceCounter = async () => {
  const max = await Transaction.maxInvoiceSeq();
  await Counter.ensureAtLeast('invoice', max);
  return max;
};

module.exports = { syncInvoiceCounter };
