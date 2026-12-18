/**
 * Aturan laporan: omzet dihitung saat transaksi LUNAS.
 * - Transaksi biasa  -> tanggal penjualan (createdAt)
 * - Transaksi hutang -> tanggal dilunasi (debtPaidAt)
 * Hutang yang belum lunas (status "hutang") tidak ikut dihitung.
 */

// Semua tanggal laporan memakai waktu toko (WIB), bukan UTC dan bukan zona waktu komputer server
const TIMEZONE = 'Asia/Jakarta';
const TZ_OFFSET = '+07:00';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// "YYYY-MM-DD" hari ini menurut WIB
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: TIMEZONE });

// Awal hari (00:00:00.000 WIB) dari "YYYY-MM-DD". new Date('2026-12-01') akan dibaca sebagai
// 00:00 UTC = 07:00 WIB, sehingga penjualan jam 00:00-07:00 hilang dari laporan.
const startOfDay = (value) => {
  if (!value) return null;
  return DATE_ONLY.test(value) ? new Date(`${value}T00:00:00.000${TZ_OFFSET}`) : new Date(value);
};

// Akhir hari (23:59:59.999 WIB) dari "YYYY-MM-DD"
const endOfDay = (value) => {
  if (!value) return null;
  return DATE_ONLY.test(value) ? new Date(`${value}T23:59:59.999${TZ_OFFSET}`) : new Date(value);
};

// Rentang laporan dari query ?startDate=&endDate=. Bawaan: tanggal 1 bulan ini s/d sekarang (WIB).
const dateRange = (startDate, endDate) => {
  const start = startOfDay(startDate) || startOfDay(todayKey().slice(0, 8) + '01');
  const end = endOfDay(endDate) || new Date();
  return { start, end };
};

// Rentang "hari ini" menurut WIB
const todayRange = () => {
  const key = todayKey();
  return { start: startOfDay(key), end: endOfDay(key) };
};

// Kondisi query: transaksi lunas yang tanggal lunasnya jatuh di antara start dan end
const settledBetween = (start, end = new Date(8.64e15)) => ({
  status: 'selesai',
  $or: [
    { debtPaidAt: { $gte: start, $lte: end } },
    { debtPaidAt: null, createdAt: { $gte: start, $lte: end } }
  ]
});

// Ekspresi aggregate: tanggal efektif transaksi (untuk $group / $dateToString)
const settledDate = { $ifNull: ['$debtPaidAt', '$createdAt'] };

module.exports = { settledBetween, settledDate, dateRange, todayRange, startOfDay, endOfDay, todayKey, TIMEZONE };
