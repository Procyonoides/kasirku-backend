const Transaction = require('../../models/transaction/Transaction');
const Finance = require('../../models/finance/Finance');
const { settledBetween, settledDate, dateRange, TIMEZONE } = require('../../utils/reportFilters');
const { getCashInEntries, buildCashflow, dayKey, AUTO_CATEGORIES } = require('../../utils/cashIn');

exports.salesReport = async (req, res, next) => {
  try {
    const { startDate, endDate, groupBy = 'day' } = req.query;
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC
    const format = groupBy === 'month' ? '%Y-%m' : '%Y-%m-%d';

    const data = await Transaction.aggregate([
      { $match: settledBetween(start, end) },
      { $group: {
        _id: { $dateToString: { format, date: settledDate, timezone: TIMEZONE } },
        revenue: { $sum: '$grandTotal' },
        transactions: { $sum: 1 },
        items: { $sum: {
          $reduce: {
            input: '$items', initialValue: 0,
            in: { $add: ['$$value', '$$this.qty'] }
          }
        }},
        // Profit = total dibayar - pajak - modal barang (sudah memperhitungkan diskon & biaya tambahan)
        profit: { $sum: {
          $subtract: [
            { $subtract: ['$grandTotal', { $ifNull: ['$tax', 0] }] },
            { $reduce: {
              input: '$items', initialValue: 0,
              in: { $add: ['$$value', { $multiply: ['$$this.buyPrice', '$$this.qty'] }] }
            } }
          ]
        }}
      }},
      { $sort: { '_id': 1 } }
    ]);

    res.json({ success: true, data });
  } catch (err) { next(err); }
};

exports.profitLoss = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    // Kategori Keuangan yang BUKAN bagian laba rugi:
    // - pembelian_stok: biaya barang sudah masuk lewat HPP saat barang terjual (kalau dihitung lagi = dobel)
    // - modal, pinjaman: uang masuk, tapi bukan pendapatan usaha
    // - penjualan, piutang_masuk: sudah dihitung otomatis dari transaksi kasir
    const EXCLUDED_EXPENSE = ['pembelian_stok'];
    const EXCLUDED_INCOME = ['modal', 'pinjaman', ...AUTO_CATEGORIES];

    const [salesData, expenses, income] = await Promise.all([
      Transaction.aggregate([
        { $match: settledBetween(start, end) },
        { $group: {
          _id: null,
          totalSales: { $sum: '$grandTotal' },
          totalTax: { $sum: { $ifNull: ['$tax', 0] } },
          totalCOGS: { $sum: {
            $reduce: { input: '$items', initialValue: 0,
              in: { $add: ['$$value', { $multiply: ['$$this.buyPrice', '$$this.qty'] }] }
            }
          }}
        }}
      ]),
      Finance.aggregate([
        { $match: { type: 'pengeluaran', category: { $nin: EXCLUDED_EXPENSE }, date: { $gte: start, $lte: end } } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } }
      ]),
      Finance.aggregate([
        { $match: { type: 'pemasukan', category: { $nin: EXCLUDED_INCOME }, date: { $gte: start, $lte: end } } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } }
      ])
    ]);

    // Pajak yang dipungut bukan milik toko, jadi tidak dihitung sebagai pendapatan (sama seperti Dashboard)
    const tax = salesData[0]?.totalTax || 0;
    const revenue = (salesData[0]?.totalSales || 0) - tax;
    const cogs = salesData[0]?.totalCOGS || 0;
    const grossProfit = revenue - cogs;
    const totalExpenses = expenses.reduce((s, e) => s + e.total, 0);
    const totalOtherIncome = income.reduce((s, i) => s + i.total, 0);
    const netProfit = grossProfit - totalExpenses + totalOtherIncome;

    res.json({ success: true, data: { revenue, tax, cogs, grossProfit, expenses, totalExpenses, otherIncome: income, totalOtherIncome, netProfit, period: { start, end } } });
  } catch (err) { next(err); }
};

exports.topProducts = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    const data = await Transaction.aggregate([
      { $match: settledBetween(start, end) },
      // Bagian pendapatan item setelah diskon transaksi & potongan poin (dibagi proporsional per item)
      { $addFields: { _net: { $cond: [{ $gt: ['$subtotal', 0] },
        { $divide: [{ $subtract: ['$subtotal', { $add: [{ $ifNull: ['$discountTotal', 0] }, { $ifNull: ['$pointsDiscount', 0] }] }] }, '$subtotal'] }, 0] } } },
      { $unwind: '$items' },
      { $group: {
        _id: '$items.product',
        productName: { $first: '$items.productName' },
        totalQty: { $sum: '$items.qty' },
        totalRevenue: { $sum: { $multiply: ['$items.subtotal', '$_net'] } },
        totalProfit: { $sum: { $subtract: [{ $multiply: ['$items.subtotal', '$_net'] }, { $multiply: ['$items.buyPrice', '$items.qty'] }] } }
      }},
      { $sort: { totalQty: -1 } },
      { $set: { totalRevenue: { $round: ['$totalRevenue', 0] }, totalProfit: { $round: ['$totalProfit', 0] } } },
      { $limit: limit }
    ]);

    res.json({ success: true, data });
  } catch (err) { next(err); }
};

exports.topCategories = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    const data = await Transaction.aggregate([
      { $match: settledBetween(start, end) },
      // Bagian pendapatan item setelah diskon transaksi & potongan poin (dibagi proporsional per item)
      { $addFields: { _net: { $cond: [{ $gt: ['$subtotal', 0] },
        { $divide: [{ $subtract: ['$subtotal', { $add: [{ $ifNull: ['$discountTotal', 0] }, { $ifNull: ['$pointsDiscount', 0] }] }] }, '$subtotal'] }, 0] } } },
      { $unwind: '$items' },
      { $lookup: {
        from: 'products',
        localField: 'items.product',
        foreignField: '_id',
        as: 'productData'
      }},
      { $unwind: { path: '$productData', preserveNullAndEmptyArrays: true } },
      { $group: {
        _id: '$productData.category',
        categoryName: { $first: '$productData.category' },
        totalQty: { $sum: '$items.qty' },
        totalRevenue: { $sum: { $multiply: ['$items.subtotal', '$_net'] } },
        totalProfit: { $sum: { $subtract: [{ $multiply: ['$items.subtotal', '$_net'] }, { $multiply: ['$items.buyPrice', '$items.qty'] }] } }
      }},
      { $lookup: {
        from: 'categories',
        localField: '_id',
        foreignField: '_id',
        as: 'category'
      }},
      { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
      { $project: {
        _id: 1,
        categoryName: { $ifNull: ['$category.name', 'Uncategorized'] },
        totalQty: 1,
        totalRevenue: 1,
        totalProfit: 1
      }},
      { $sort: { totalQty: -1 } },
      { $set: { totalRevenue: { $round: ['$totalRevenue', 0] }, totalProfit: { $round: ['$totalProfit', 0] } } },
      { $limit: limit }
    ]);

    res.json({ success: true, data });
  } catch (err) { next(err); }
};

exports.cashflow = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    // Catatan manual di menu Keuangan + kas masuk otomatis dari kasir (penjualan, uang muka, cicilan).
    // Catatan manual berkategori penjualan/piutang_masuk tidak dihitung lagi supaya tidak dobel.
    const [financeRecords, autoEntries] = await Promise.all([
      Finance.find({ date: { $gte: start, $lte: end }, category: { $nin: AUTO_CATEGORIES } }).sort('date'),
      getCashInEntries(start, end)
    ]);

    const entries = [
      ...financeRecords.map(r => ({
        day: dayKey(r.date), type: r.type, category: r.category, description: r.description, amount: r.amount
      })),
      ...autoEntries
    ];

    res.json({ success: true, data: buildCashflow(entries) });
  } catch (err) { next(err); }
};

exports.customPriceReport = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    const data = await Transaction.aggregate([
      { $match: settledBetween(start, end) },
      { $unwind: '$items' },
      { $match: { 'items.isCustomPrice': true } },
      { $lookup: {
        from: 'users',
        localField: 'cashier',
        foreignField: '_id',
        as: 'cashierData'
      }},
      { $unwind: { path: '$cashierData', preserveNullAndEmptyArrays: true } },
      { $project: {
        invoiceNumber: 1,
        createdAt: 1,
        cashierName: { $ifNull: ['$cashierData.name', '-'] },
        productName: '$items.productName',
        qty: '$items.qty',
        originalPrice: '$items.originalPrice',
        sellPrice: '$items.sellPrice',
        totalSelisih: { $multiply: [{ $subtract: ['$items.originalPrice', '$items.sellPrice'] }, '$items.qty'] }
      }},
      { $sort: { createdAt: -1 } }
    ]);

    const totalSelisih = data.reduce((s, d) => s + d.totalSelisih, 0);

    res.json({ success: true, data: { items: data, totalSelisih, count: data.length } });
  } catch (err) { next(err); }
};