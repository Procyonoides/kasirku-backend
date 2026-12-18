const Product = require('../../models/product/Product');
const { parsePaging } = require('../../utils/paging');
const Transaction = require('../../models/transaction/Transaction');
const StockMovement = require('../../models/stock/StockMovement');
const mongoose = require('mongoose');

// Helper function to escape regex special characters
const escapeRegex = (str) => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

exports.getAll = async (req, res, next) => {
  try {
    const { category, search, status, inStock } = req.query;
    const { page, limit, skip } = parsePaging(req.query);
    const query = { isActive: true };

    if (category) query.category = category;
    if (inStock === 'true') query.stock = { $gt: 0 };
    if (status === 'habis') query.stock = 0;
    if (status === 'menipis') query.$expr = { $lte: ['$stock', '$minStock'] };
    if (search) {
      const escapedSearch = escapeRegex(search);
      query.$or = [
        { name: { $regex: escapedSearch, $options: 'i' } },
        { sku: { $regex: escapedSearch, $options: 'i' } },
        { barcode: { $regex: escapedSearch, $options: 'i' } }
      ];
    }

    const total = await Product.countDocuments(query);
    const products = await Product.find(query)
      .populate('category', 'name color')
      .populate('unit', 'name')
      .sort({ name: 1 })
      .skip(skip)
      .limit(limit);

    res.json({ success: true, data: products, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
  } catch (err) { next(err); }
};

// Produk terlaris (berdasarkan jumlah terjual) dalam N hari terakhir, untuk tab Terlaris di kasir
exports.getTopSelling = async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    const days = Math.min(Number(req.query.days) || 30, 365);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const top = await Transaction.aggregate([
      { $match: { createdAt: { $gte: since }, status: { $ne: 'dibatalkan' } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.product', sold: { $sum: '$items.qty' } } },
      { $sort: { sold: -1 } },
      { $limit: limit * 3 } // ambil lebih banyak: sebagian bisa tersaring (nonaktif atau stok habis)
    ]);

    const soldMap = new Map(top.map(t => [String(t._id), t.sold]));
    const products = await Product.find({ _id: { $in: top.map(t => t._id) }, isActive: true, stock: { $gt: 0 } })
      .populate('category', 'name color')
      .populate('unit', 'name');

    products.sort((a, b) => soldMap.get(String(b._id)) - soldMap.get(String(a._id)));
    res.json({ success: true, data: products.slice(0, limit) });
  } catch (err) { next(err); }
};

exports.getLowStock = async (req, res, next) => {
  try {
    const products = await Product.find({
      isActive: true,
      $expr: { $lte: ['$stock', '$minStock'] }
    }).populate('category', 'name').populate('unit', 'name').sort({ stock: 1 });
    res.json({ success: true, data: products });
  } catch (err) { next(err); }
};

exports.search = async (req, res, next) => {
  try {
    const { q } = req.query;
    if (!q || !q.trim()) {
      return res.json({ success: true, data: [] });
    }
    const escapedQ = escapeRegex(q.trim());
    const products = await Product.find({
      isActive: true,
      stock: { $gt: 0 },
      $or: [
        { name: { $regex: escapedQ, $options: 'i' } },
        { sku: { $regex: escapedQ, $options: 'i' } },
        { barcode: q.trim() }
      ]
    }).limit(10).select('name sku barcode sellPrice stock unit image').populate('unit', 'name');
    res.json({ success: true, data: products });
  } catch (err) { next(err); }
};

exports.getOne = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id).populate('category').populate('unit', 'name');
    if (!product) return res.status(404).json({ success: false, message: 'Produk tidak ditemukan.' });
    res.json({ success: true, data: product });
  } catch (err) { next(err); }
};

exports.create = async (req, res, next) => {
  try {
    const product = await Product.create(req.body);
    res.status(201).json({ success: true, message: 'Produk berhasil ditambahkan.', data: product });
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    const before = await Product.findById(req.params.id).select('stock name');
    if (!before) return res.status(404).json({ success: false, message: 'Produk tidak ditemukan.' });

    const product = await Product.findByIdAndUpdate(req.params.id, req.body, { returnDocument: 'after', runValidators: true });
    if (!product) return res.status(404).json({ success: false, message: 'Produk tidak ditemukan.' });

    // Stok diubah lewat form edit produk: catat sebagai koreksi
    if (product.stock !== before.stock) {
      await StockMovement.create({
        product: product._id,
        productName: product.name,
        type: 'koreksi',
        qty: Math.abs(product.stock - before.stock),
        stockBefore: before.stock,
        stockAfter: product.stock,
        note: 'Diubah lewat form edit produk',
        user: req.user._id
      });
    }

    res.json({ success: true, message: 'Produk berhasil diperbarui.', data: product });
  } catch (err) { next(err); }
};

// Tambah/kurangi stok manual. qty sudah divalidasi bilangan bulat >= 1 (validateStockUpdate).
// Perubahan dilakukan atomik dan dicatat ke riwayat stok dalam satu transaksi database.
exports.updateStock = async (req, res, next) => {
  try {
    const { qty, type, note = '' } = req.body;
    const delta = type === 'tambah' ? qty : -qty;

    const product = await mongoose.connection.transaction(async (session) => {
      const filter = { _id: req.params.id, isActive: true };
      if (type === 'kurang') filter.stock = { $gte: qty }; // tidak boleh sampai minus

      const updated = await Product.findOneAndUpdate(filter, { $inc: { stock: delta } }, { session, returnDocument: 'after' });
      if (!updated) {
        const exists = await Product.findOne({ _id: req.params.id, isActive: true }).session(session).select('stock');
        throw Object.assign(
          new Error(exists ? `Stok tidak mencukupi. Tersisa: ${exists.stock}` : 'Produk tidak ditemukan.'),
          { statusCode: exists ? 400 : 404 }
        );
      }

      await StockMovement.create([{
        product: updated._id,
        productName: updated.name,
        type,
        qty,
        stockBefore: updated.stock - delta,
        stockAfter: updated.stock,
        note,
        user: req.user._id
      }], { session });

      return updated;
    });

    res.json({ success: true, message: 'Stok berhasil diperbarui.', data: product });
  } catch (err) { next(err); }
};

// Riwayat perubahan stok manual satu produk (terbaru di atas)
exports.getStockHistory = async (req, res, next) => {
  try {
    const history = await StockMovement.find({ product: req.params.id })
      .populate('user', 'name')
      .sort({ createdAt: -1 })
      .limit(100);
    res.json({ success: true, data: history });
  } catch (err) { next(err); }
};

exports.delete = async (req, res, next) => {
  try {
    await Product.findByIdAndUpdate(req.params.id, { isActive: false });
    res.json({ success: true, message: 'Produk berhasil dihapus.' });
  } catch (err) { next(err); }
};