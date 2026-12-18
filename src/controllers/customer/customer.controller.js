const Customer = require('../../models/customer/Customer');
const { parsePaging } = require('../../utils/paging');
const Transaction = require('../../models/transaction/Transaction');
const PointHistory = require('../../models/customer/PointHistory');
const DebtPayment = require('../../models/customer/DebtPayment');

// Helper function to escape regex special characters (prevent DOS attacks)
const escapeRegex = (str) => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

exports.getAll = async (req, res, next) => {
  try {
    const { search } = req.query;
    const { page, limit, skip } = parsePaging(req.query);
    const query = { isActive: true };
    if (search) {
      const escapedSearch = escapeRegex(search);
      query.$or = [
        { name: { $regex: escapedSearch, $options: 'i' } },
        { phone: { $regex: escapedSearch, $options: 'i' } }
      ];
    }

    const total = await Customer.countDocuments(query);
    const customers = await Customer.find(query).sort('name').skip(skip).limit(limit);
    res.json({ success: true, data: customers, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
  } catch (err) { next(err); }
};

exports.getDebtors = async (req, res, next) => {
  try {
    const customers = await Customer.find({ isActive: true, currentDebt: { $gt: 0 } }).sort({ currentDebt: -1 });
    const totalDebt = customers.reduce((s, c) => s + c.currentDebt, 0);
    res.json({ success: true, data: customers, totalDebt });
  } catch (err) { next(err); }
};

exports.getDebtReminders = async (req, res, next) => {
  try {
    const thresholdDays = parseInt(req.query.days) || 7; // piutang dianggap "perlu ditagih" kalau usianya >= sekian hari
    const debtors = await Customer.find({ isActive: true, currentDebt: { $gt: 0 } }).sort({ currentDebt: -1 });

    // Transaksi hutang tertua per pelanggan sebagai patokan "sejak kapan berhutang" (satu query untuk semua)
    const oldestRows = debtors.length ? await Transaction.aggregate([
      { $match: { customer: { $in: debtors.map(c => c._id) }, status: 'hutang' } },
      { $sort: { createdAt: 1 } },
      { $group: { _id: '$customer', createdAt: { $first: '$createdAt' }, invoiceNumber: { $first: '$invoiceNumber' } } }
    ]) : [];
    const oldestMap = new Map(oldestRows.map(r => [String(r._id), r]));

    const results = [];
    for (const c of debtors) {
      const oldestDebt = oldestMap.get(String(c._id));

      const sinceDate = oldestDebt ? oldestDebt.createdAt : c.lastTransactionAt;
      const daysOutstanding = sinceDate
        ? Math.floor((Date.now() - new Date(sinceDate).getTime()) / 86400000)
        : 0;

      if (daysOutstanding >= thresholdDays) {
        results.push({
          customerId: c._id,
          name: c.name,
          phone: c.phone,
          currentDebt: c.currentDebt,
          oldestInvoice: oldestDebt?.invoiceNumber || null,
          daysOutstanding
        });
      }
    }

    // Hutang tanpa pelanggan terdaftar: tidak punya Customer.currentDebt, jadi dihitung per transaksi
    const anonDebts = await Transaction.find({ customer: null, isDebt: true, status: 'hutang' })
      .select('createdAt invoiceNumber grandTotal downPayment notes');

    if (anonDebts.length) {
      const paidAgg = await DebtPayment.aggregate([
        { $match: { transaction: { $in: anonDebts.map(t => t._id) } } },
        { $group: { _id: '$transaction', total: { $sum: '$amountPaid' } } }
      ]);
      const paidMap = new Map(paidAgg.map(p => [String(p._id), p.total]));

      for (const t of anonDebts) {
        const remaining = t.grandTotal - (t.downPayment || 0) - (paidMap.get(String(t._id)) || 0);
        if (remaining <= 0) continue;

        const days = Math.floor((Date.now() - new Date(t.createdAt).getTime()) / 86400000);
        if (days < thresholdDays) continue;

        results.push({
          customerId: null,
          transactionId: t._id,
          isAnonymous: true,
          name: (t.notes || '').replace('[Hutang tanpa pelanggan terdaftar]', '').trim() || 'Tanpa nama',
          phone: null,
          currentDebt: remaining,
          oldestInvoice: t.invoiceNumber,
          daysOutstanding: days
        });
      }
    }

    results.sort((a, b) => b.daysOutstanding - a.daysOutstanding);
    const totalDebt = results.reduce((s, r) => s + r.currentDebt, 0);

    res.json({ success: true, data: { customers: results, totalDebt, count: results.length, thresholdDays } });
  } catch (err) { next(err); }
};

exports.getOne = async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan.' });
    res.json({ success: true, data: customer });
  } catch (err) { next(err); }
};

exports.getTransactions = async (req, res, next) => {
  try {
    const transactions = await Transaction.find({ customer: req.params.id }).sort({ createdAt: -1 }).limit(50);
    res.json({ success: true, data: transactions });
  } catch (err) { next(err); }
};

// Hanya field profil yang boleh diisi dari form. Saldo hutang, poin, dan statistik
// diatur oleh sistem (transaksi/pembayaran), jadi tidak boleh dikirim langsung lewat body.
const EDITABLE_FIELDS = ['name', 'phone', 'email', 'address', 'notes'];
const pickEditable = (req) => {
  const data = {};
  EDITABLE_FIELDS.forEach(k => { if (req.body[k] !== undefined) data[k] = req.body[k]; });
  // Limit kredit hanya boleh diatur owner/admin
  if (req.body.creditLimit !== undefined && ['owner', 'admin'].includes(req.user.role)) {
    data.creditLimit = Math.max(0, Number(req.body.creditLimit) || 0);
  }
  return data;
};

exports.create = async (req, res, next) => {
  try {
    const customer = await Customer.create(pickEditable(req));
    res.status(201).json({ success: true, data: customer });
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    const customer = await Customer.findByIdAndUpdate(req.params.id, pickEditable(req), { returnDocument: 'after', runValidators: true });
    if (!customer) return res.status(404).json({ success: false, message: 'Pelanggan tidak ditemukan.' });
    res.json({ success: true, data: customer });
  } catch (err) { next(err); }
};

exports.delete = async (req, res, next) => {
  try {
    await Customer.findByIdAndUpdate(req.params.id, { isActive: false });
    res.json({ success: true, message: 'Pelanggan dihapus.' });
  } catch (err) { next(err); }
};

exports.getPointHistory = async (req, res, next) => {
  try {
    const history = await PointHistory.find({ customer: req.params.id })
      .sort({ createdAt: -1 })
      .limit(20);
    
    const customer = await Customer.findById(req.params.id);
    
    res.json({ 
      success: true, 
      data: history,
      currentPoints: customer?.points || 0
    });
  } catch (err) { next(err); }
};