const Transaction = require('../../models/transaction/Transaction');
const Product = require('../../models/product/Product');
const Customer = require('../../models/customer/Customer');
const { settledBetween, settledDate, todayRange, startOfDay, todayKey, TIMEZONE } = require('../../utils/reportFilters');
const { getCashIn } = require('../../utils/cashIn');

// Ringkasan transaksi lunas dalam satu rentang, dihitung di database (tidak memuat semua transaksi ke memori).
// Profit = total dibayar - pajak - modal barang (sudah memperhitungkan diskon, poin, dan biaya tambahan)
const summarize = async (start, end) => {
  const [row] = await Transaction.aggregate([
    { $match: settledBetween(start, end) },
    { $group: {
      _id: null,
      count: { $sum: 1 },
      revenue: { $sum: '$grandTotal' },
      profit: { $sum: { $subtract: [
        { $subtract: ['$grandTotal', { $ifNull: ['$tax', 0] }] },
        { $reduce: { input: '$items', initialValue: 0,
          in: { $add: ['$$value', { $multiply: ['$$this.buyPrice', '$$this.qty'] }] } } }
      ] } }
    } }
  ]);
  return row || { count: 0, revenue: 0, profit: 0 };
};

exports.getStats = async (req, res, next) => {
  try {
    // Semua batas hari memakai WIB
    const { start: today, end: endOfToday } = todayRange();
    const monthStart = startOfDay(todayKey().slice(0, 8) + '01');

    const [todaySum, monthSum, totalProducts, totalCustomers, debtors, lowStock] = await Promise.all([
      summarize(today, endOfToday),
      summarize(monthStart, endOfToday),
      Product.countDocuments({ isActive: true }),
      Customer.countDocuments({ isActive: true }),
      Customer.countDocuments({ isActive: true, currentDebt: { $gt: 0 } }),
      Product.countDocuments({ isActive: true, $expr: { $lte: ['$stock', '$minStock'] } })
    ]);

    res.json({
      success: true,
      data: {
        today: { transactions: todaySum.count, revenue: todaySum.revenue, profit: todaySum.profit },
        month: { transactions: monthSum.count, revenue: monthSum.revenue },
        inventory: { total: totalProducts, lowStock },
        customers: { total: totalCustomers, debtors }
      }
    });
  } catch (err) { next(err); }
};

exports.salesChart = async (req, res, next) => {
  try {
    const { period = '7d' } = req.query;
    let startDate;

    if (period === 'today') {
      startDate = todayRange().start; // 00:00 WIB hari ini

      const sales = await Transaction.aggregate([
        { $match: settledBetween(startDate, new Date()) },
        { $group: {
          _id: {
            $dateToString: {
              format: '%H:%M:%S',
              date: settledDate,
              timezone: TIMEZONE
            }
          },
          revenue: { $sum: '$grandTotal' },
          count: { $sum: 1 }
        }},
        { $sort: { '_id': 1 } }
      ]);

      return res.json({ success: true, data: sales, period });
    }

    // 7 hari atau 30 hari
    const days = period === '30d' ? 30 : 7;
    startDate = new Date(todayRange().start.getTime() - days * 24 * 60 * 60 * 1000); // 00:00 WIB, N hari lalu

    const sales = await Transaction.aggregate([
      { $match: settledBetween(startDate, new Date()) },
      { $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: settledDate, timezone: TIMEZONE } },
        revenue: { $sum: '$grandTotal' },
        count: { $sum: 1 }
      }},
      { $sort: { '_id': 1 } }
    ]);

    res.json({ success: true, data: sales, period });
  } catch (err) { next(err); }
};

exports.getRecent = async (req, res, next) => {
  try {
    const transactions = await Transaction.find({ status: { $ne: 'dibatalkan' } })
      .populate('customer', 'name')
      .populate('cashier', 'name')
      .sort({ createdAt: -1 })
      .limit(10);
    res.json({ success: true, data: transactions });
  } catch (err) { next(err); }
};

exports.getDailyRecap = async (req, res, next) => {
  try {
    const { start: today, end: endOfToday } = todayRange(); // WIB

    // Ambil semua transaksi hari ini
    const transactions = await Transaction.find(settledBetween(today, endOfToday)).populate('customer', 'name');

    // Breakdown pembayaran
    const paymentBreakdown = {};
    transactions.forEach(tx => {
      if (!paymentBreakdown[tx.paymentMethod]) {
        paymentBreakdown[tx.paymentMethod] = { count: 0, total: 0 };
      }
      paymentBreakdown[tx.paymentMethod].count += 1;
      paymentBreakdown[tx.paymentMethod].total += tx.grandTotal;
    });

    // Produk terlaris hari ini
    const productMap = {};
    transactions.forEach(tx => {
      tx.items.forEach(item => {
        if (!productMap[item.productName]) {
          productMap[item.productName] = { qty: 0, revenue: 0 };
        }
        productMap[item.productName].qty += item.qty;
        productMap[item.productName].revenue += item.subtotal;
      });
    });
    const topProducts = Object.entries(productMap)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);

    // Top pelanggan hari ini
    const customerMap = {};
    transactions.forEach(tx => {
      if (tx.customer) {
        const key = tx.customer._id.toString();
        if (!customerMap[key]) {
          customerMap[key] = { name: tx.customerName, total: 0, count: 0 };
        }
        customerMap[key].total += tx.grandTotal;
        customerMap[key].count += 1;
      }
    });
    const topCustomers = Object.values(customerMap)
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);

    // Kas masuk hari ini (uang yang benar-benar diterima, termasuk uang muka & cicilan hutang)
    const cashIn = await getCashIn(today, endOfToday);
    
    // Summary
    const totalRevenue = transactions.reduce((s, t) => s + t.grandTotal, 0);
    const totalProfit = transactions.reduce((sum, t) => {
      const cogs = t.items.reduce((c, i) => c + (i.buyPrice * i.qty), 0);
      return sum + (t.grandTotal - (t.tax || 0) - cogs);
    }, 0);

    res.json({
      success: true,
      data: {
        summary: {
          totalTransactions: transactions.length,
          totalRevenue,
          totalProfit,
          avgTransaction: transactions.length > 0 ? Math.round(totalRevenue / transactions.length) : 0
        },
        paymentBreakdown,
        cashIn,
        topProducts,
        topCustomers
      }
    });
  } catch (err) { next(err); }
};