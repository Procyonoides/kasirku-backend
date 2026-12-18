const Finance = require('../../models/finance/Finance');
const { parsePaging } = require('../../utils/paging');
const { dateRange, startOfDay, endOfDay } = require('../../utils/reportFilters');

exports.getAll = async (req, res, next) => {
  try {
    const { type, category, startDate, endDate } = req.query;
    const { page, limit, skip } = parsePaging(req.query);
    const query = {};
    if (type) query.type = type;
    if (category) query.category = category;
    if (startDate || endDate) {
      query.date = {};
      if (startDate) query.date.$gte = startOfDay(startDate);
      if (endDate) query.date.$lte = endOfDay(endDate);
    }

    const total = await Finance.countDocuments(query);
    const records = await Finance.find(query)
      .populate('recordedBy', 'name')
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit);

    res.json({ success: true, data: records, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
  } catch (err) { next(err); }
};

exports.getSummary = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const { start, end } = dateRange(startDate, endDate); // WIB, bukan UTC

    const summary = await Finance.aggregate([
      { $match: { date: { $gte: start, $lte: end } } },
      { $group: { _id: '$type', total: { $sum: '$amount' } } }
    ]);

    const income = summary.find(s => s._id === 'pemasukan')?.total || 0;
    const expense = summary.find(s => s._id === 'pengeluaran')?.total || 0;
    res.json({ success: true, data: { income, expense, balance: income - expense } });
  } catch (err) { next(err); }
};

// Field yang boleh diisi dari form. recordedBy dan transactionRef diatur sistem.
const EDITABLE_FIELDS = ['type', 'category', 'amount', 'description', 'date', 'paymentMethod'];
const pickEditable = (body) => {
  const data = {};
  EDITABLE_FIELDS.forEach(k => { if (body[k] !== undefined) data[k] = body[k]; });
  return data;
};

exports.create = async (req, res, next) => {
  try {
    const record = await Finance.create({ ...pickEditable(req.body), recordedBy: req.user._id });
    res.status(201).json({ success: true, data: record });
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    const record = await Finance.findByIdAndUpdate(req.params.id, pickEditable(req.body), { returnDocument: 'after', runValidators: true });
    if (!record) return res.status(404).json({ success: false, message: 'Catatan keuangan tidak ditemukan.' });
    res.json({ success: true, data: record });
  } catch (err) { next(err); }
};

exports.delete = async (req, res, next) => {
  try {
    await Finance.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'Catatan keuangan dihapus.' });
  } catch (err) { next(err); }
};