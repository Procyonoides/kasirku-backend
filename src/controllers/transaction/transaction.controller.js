const Transaction = require('../../models/transaction/Transaction');
const { parsePaging } = require('../../utils/paging');
const Product = require('../../models/product/Product');
const Customer = require('../../models/customer/Customer');
const DebtPayment = require('../../models/customer/DebtPayment');
const mongoose = require('mongoose');
const PointHistory = require('../../models/customer/PointHistory');
const Finance = require('../../models/finance/Finance');
const { settledBetween, startOfDay, endOfDay, todayRange } = require('../../utils/reportFilters');

// Escape karakter khusus regex supaya pencarian aman (mis. tanda kurung, titik)
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Error dengan status HTTP (dibaca errorHandler lewat err.statusCode). Dipakai untuk kesalahan
// input pengguna (stok kurang, poin kurang, dll) supaya tidak dibalas 500.
const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// Semua nominal dibulatkan ke Rupiah utuh supaya tidak muncul pecahan seperti Rp 4.999,9999
const roundRp = (n) => Math.round(Number(n) || 0);

const POINT_VALUE = 100; // 1 poin = Rp 100
const PAYMENT_METHODS = ['tunai', 'transfer', 'qris', 'kartu_debit', 'kartu_kredit'];

// Ringkasan penjualan per produk berdasarkan filter item (nama/SKU dan/atau kategori)
// Transaksi dibatalkan tidak dihitung, kecuali memang difilter status "dibatalkan"
const buildProductSummary = async (query, { productRegex, categoryProductIds }) => {
  const match = { ...query, status: query.status || { $ne: 'dibatalkan' } };
  if (match.customer) match.customer = new mongoose.Types.ObjectId(match.customer);

  // Syarat per item (setelah $unwind, nama field diawali "items.")
  const itemStage = {};
  if (categoryProductIds) itemStage['items.product'] = { $in: categoryProductIds };
  if (productRegex) {
    itemStage.$or = [{ 'items.productName': productRegex }, { 'items.productSku': productRegex }];
  }

  const [byProduct, transactionCount] = await Promise.all([
    Transaction.aggregate([
      { $match: match },
      { $unwind: '$items' },
      { $match: itemStage },
      { $group: {
        _id: '$items.product',
        productName: { $first: '$items.productName' },
        totalQty: { $sum: '$items.qty' },
        totalRevenue: { $sum: '$items.subtotal' }
      }},
      { $sort: { totalQty: -1 } },
      { $limit: 50 }
    ]),
    Transaction.countDocuments(match)
  ]);

  return {
    totals: {
      totalQty: byProduct.reduce((s, p) => s + p.totalQty, 0),
      totalRevenue: byProduct.reduce((s, p) => s + p.totalRevenue, 0),
      transactionCount
    },
    byProduct
  };
};

// Total hutang yang belum lunas untuk transaksi yang cocok dengan filter
const buildDebtSummary = async (query) => {
  const debts = await Transaction.find({ ...query, isDebt: true }).select('grandTotal downPayment');
  const ids = debts.map(t => t._id);

  const [paid] = ids.length
    ? await DebtPayment.aggregate([
        { $match: { transaction: { $in: ids } } },
        { $group: { _id: null, total: { $sum: '$amountPaid' } } }
      ])
    : [];

  const totalDebt = debts.reduce((s, t) => s + t.grandTotal - (t.downPayment || 0), 0);
  return { count: debts.length, totalRemaining: Math.max(0, totalDebt - (paid ? paid.total : 0)) };
};

exports.getAll = async (req, res, next) => {
  try {
    const { startDate, endDate, status, paymentMethod, product, category, search, sort } = req.query;
    const { page, limit, skip } = parsePaging(req.query);
    const query = {};

    if (status) query.status = status;
    if (paymentMethod) query.paymentMethod = paymentMethod;
    if (req.query.customer) query.customer = req.query.customer;
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = startOfDay(startDate); // WIB
      if (endDate) query.createdAt.$lte = endOfDay(endDate);
    }

    // Filter berdasarkan produk (nama/SKU) dan/atau kategori.
    // Item transaksi tidak menyimpan kategori, jadi dicari lewat daftar produk di kategori itu.
    // $elemMatch memastikan SATU item yang sama memenuhi semua syarat.
    let productRegex = null;
    let categoryProductIds = null;
    const itemMatch = {};

    if (category) {
      categoryProductIds = await Product.find({ category }).distinct('_id');
      itemMatch.product = { $in: categoryProductIds };
    }
    if (product && product.trim()) {
      productRegex = { $regex: escapeRegex(product.trim()), $options: 'i' };
      itemMatch.$or = [{ productName: productRegex }, { productSku: productRegex }];
    }
    const hasItemFilter = Object.keys(itemMatch).length > 0;
    if (hasItemFilter) query.items = { $elemMatch: itemMatch };

    // Cari teks bebas: nomor invoice, nama pelanggan, atau catatan
    if (search && search.trim()) {
      const textRegex = { $regex: escapeRegex(search.trim()), $options: 'i' };
      query.$and = [{ $or: [{ invoiceNumber: textRegex }, { customerName: textRegex }, { notes: textRegex }] }];
    }

    const total = await Transaction.countDocuments(query);
    const transactions = await Transaction.find(query)
      .populate('customer', 'name phone')
      .populate('cashier', 'name')
      .sort({ createdAt: sort === 'oldest' ? 1 : -1 })
      .skip(skip)
      .limit(limit);

    // Sisa hutang per transaksi hutang di halaman ini
    const debtIds = transactions.filter(t => t.isDebt).map(t => t._id);
    const paidMap = new Map();
    if (debtIds.length > 0) {
      const paidRows = await DebtPayment.aggregate([
        { $match: { transaction: { $in: debtIds } } },
        { $group: { _id: '$transaction', total: { $sum: '$amountPaid' } } }
      ]);
      paidRows.forEach(r => paidMap.set(String(r._id), r.total));
    }
    const data = transactions.map(t => {
      const obj = t.toJSON();
      if (t.isDebt) {
        obj.debtRemaining = Math.max(0, t.grandTotal - (t.downPayment || 0) - (paidMap.get(String(t._id)) || 0));
      }
      return obj;
    });

    const response = { success: true, data, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
    if (hasItemFilter) response.productSummary = await buildProductSummary(query, { productRegex, categoryProductIds });
    if (status === 'hutang') response.debtSummary = await buildDebtSummary(query);

    // Total pendapatan (status selesai) dari SEMUA hasil filter, bukan hanya halaman yang tampil.
    // Kalau filter status memilih status lain (hutang/dibatalkan), tidak ada yang berstatus selesai -> 0.
    if (query.status && query.status !== 'selesai') {
      response.totalRevenue = 0;
    } else {
      const revenueMatch = { ...query, status: 'selesai' };
      if (revenueMatch.customer) revenueMatch.customer = new mongoose.Types.ObjectId(revenueMatch.customer);
      const [revenue] = await Transaction.aggregate([
        { $match: revenueMatch },
        { $group: { _id: null, total: { $sum: '$grandTotal' } } }
      ]);
      response.totalRevenue = revenue ? revenue.total : 0;
    }

    res.json(response);
  } catch (err) { next(err); }
};

exports.getToday = async (req, res, next) => {
  try {
    const { start, end } = todayRange(); // WIB

    const transactions = await Transaction.find(settledBetween(start, end))
      .populate('customer', 'name').sort({ createdAt: -1 });

    const totalRevenue = transactions.reduce((sum, t) => sum + t.grandTotal, 0);
    const totalProfit = transactions.reduce((sum, t) => {
      return sum + t.items.reduce((s, i) => s + ((i.sellPrice - i.buyPrice) * i.qty), 0);
    }, 0);

    res.json({ success: true, data: transactions, summary: { total: transactions.length, totalRevenue, totalProfit } });
  } catch (err) { next(err); }
};

exports.getOne = async (req, res, next) => {
  try {
    const transaction = await Transaction.findById(req.params.id)
      .populate('customer')
      .populate('cashier', 'name')
      .populate({
        path: 'items.product',
        select: 'name sku category',
        populate: {
          path: 'category',
          select: 'name'
        }
      });
    if (!transaction) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });
    res.json({ success: true, data: transaction });
  } catch (err) { next(err); }
};

exports.create = async (req, res, next) => {
  try {
    // connection.transaction() otomatis mengulang kalau bentrok dengan transaksi lain
    // (mis. dua kasir menjual produk yang sama bersamaan), jadi semua nilai dihitung di dalam callback.
    const transaction = await mongoose.connection.transaction(async (session) => {
      const {
        items, customerId, paymentMethod, amountPaid, discountAmount: discountAmountInput, discountPercent,
        surcharge, taxPercent, notes, pointsUsed, downPayment: downPaymentInput,
        downPaymentMethod: downPaymentMethodInput, keepChange
      } = req.body;

      let subtotal = 0;
      const transactionItems = [];

      for (const item of items) {
        const qty = Number(item.qty);

        // Kurangi stok secara atomik: hanya berhasil kalau produk aktif dan stoknya cukup
        const product = await Product.findOneAndUpdate(
          { _id: item.productId, isActive: true, stock: { $gte: qty } },
          { $inc: { stock: -qty } },
          { session, returnDocument: 'before' }
        );
        if (!product) {
          const existing = await Product.findById(item.productId).session(session).select('name stock isActive');
          if (!existing || !existing.isActive) throw httpError(400, 'Produk tidak ditemukan atau sudah nonaktif.');
          throw httpError(400, `Stok ${existing.name} tidak mencukupi. Tersisa: ${existing.stock}`);
        }

        let sellPrice = product.sellPrice;
        let isCustomPrice = false;
        if (item.customPrice !== undefined && item.customPrice !== null && item.customPrice !== '') {
          const customPrice = Number(item.customPrice);
          if (isNaN(customPrice) || customPrice < 0) {
            throw httpError(400, `Harga custom untuk ${product.name} tidak valid.`);
          }
          sellPrice = roundRp(customPrice);
          isCustomPrice = true;
        }

        const gross = sellPrice * qty;
        const itemDiscount = Math.min(roundRp(item.discount), gross);
        const itemSubtotal = gross - itemDiscount;
        subtotal += itemSubtotal;

        transactionItems.push({
          product: product._id,
          productName: product.name,
          productSku: product.sku,
          qty,
          buyPrice: product.buyPrice,
          sellPrice,
          originalPrice: product.sellPrice,
          isCustomPrice,
          discount: itemDiscount,
          subtotal: itemSubtotal
        });
      }

      // Diskon: frontend mengirim nominal Rupiah (discountAmount). discountPercent tetap didukung untuk klien lama.
      const discountAmount = (discountAmountInput !== undefined && discountAmountInput !== null)
        ? roundRp(discountAmountInput)
        : roundRp(subtotal * ((Number(discountPercent) || 0) / 100));
      if (discountAmount > subtotal) throw httpError(400, 'Diskon melebihi subtotal belanja.');

      const afterDiscount = subtotal - discountAmount;
      const taxPct = Number(taxPercent) || 0;
      const taxAmount = roundRp(afterDiscount * (taxPct / 100));
      const surchargeAmount = Math.max(0, roundRp(surcharge)); // biaya tambahan / pembulatan
      const totalBeforePoints = afterDiscount + taxAmount + surchargeAmount;

      // Pelanggan (kalau dipilih harus benar-benar ada dan aktif)
      let customer = null;
      if (customerId) {
        customer = await Customer.findOne({ _id: customerId, isActive: true }).session(session);
        if (!customer) throw httpError(400, 'Pelanggan tidak ditemukan atau sudah dihapus.');
      }

      // Poin hanya untuk pelanggan terdaftar, tidak boleh melebihi saldo, dan tidak boleh melebihi nilai belanja
      const pointsToUse = Number(pointsUsed) || 0;
      if (pointsToUse > 0) {
        if (!customer) throw httpError(400, 'Poin hanya bisa dipakai oleh pelanggan terdaftar.');
        if (pointsToUse > customer.points) throw httpError(400, `Poin tidak mencukupi. Saldo: ${customer.points} poin.`);
        const maxUsable = Math.floor(totalBeforePoints / POINT_VALUE);
        if (pointsToUse > maxUsable) {
          throw httpError(400, `Poin yang dipakai melebihi total belanja (maksimal ${maxUsable} poin).`);
        }
      }
      const pointsDiscount = pointsToUse * POINT_VALUE;
      const grandTotal = Math.max(0, totalBeforePoints - pointsDiscount);

      const isDebt = paymentMethod === 'hutang';
      const isCash = paymentMethod === 'tunai';
      const paid = roundRp(amountPaid);
      if (isCash && paid < grandTotal) {
        throw httpError(400, `Uang diterima (Rp ${paid.toLocaleString('id-ID')}) kurang dari total (Rp ${grandTotal.toLocaleString('id-ID')}).`);
      }
      const change = isCash ? paid - grandTotal : 0;

      // Kembalian tidak diambil: hanya untuk pembayaran tunai yang memang ada kembaliannya
      const keptChange = (keepChange === true && isCash && change > 0) ? change : 0;

      // Uang muka (hutang sebagian): hanya berlaku untuk metode hutang
      const downPayment = isDebt ? Math.max(0, roundRp(downPaymentInput)) : 0;
      if (isDebt && downPayment > 0 && downPayment >= grandTotal) {
        throw httpError(400, 'Uang muka harus kurang dari total. Untuk bayar penuh, pilih metode pembayaran Tunai.');
      }

      // Metode pembayaran uang muka (kalau tidak dikirim, dianggap tunai seperti sebelumnya)
      const downPaymentMethod = downPaymentMethodInput || 'tunai';
      if (downPayment > 0 && !PAYMENT_METHODS.includes(downPaymentMethod)) {
        throw httpError(400, 'Metode pembayaran uang muka tidak valid.');
      }
      const debtAmount = isDebt ? grandTotal - downPayment : 0; // sisa yang benar-benar jadi hutang

      // Limit kredit (0 = tanpa batas)
      if (isDebt && customer && customer.creditLimit > 0 && customer.currentDebt + debtAmount > customer.creditLimit) {
        const sisaLimit = Math.max(0, customer.creditLimit - customer.currentDebt);
        throw httpError(400, `Melebihi limit kredit ${customer.name}. Sisa limit: Rp ${sisaLimit.toLocaleString('id-ID')}.`);
      }

      const pointsEarned = customer ? Math.floor(grandTotal / 10000) : 0;

      const transaction = new Transaction({
        items: transactionItems,
        customer: customer ? customer._id : null,
        customerName: customer ? customer.name : 'Umum',
        subtotal,
        discountTotal: discountAmount,
        discountPercent: subtotal > 0 ? Math.round((discountAmount / subtotal) * 10000) / 100 : 0,
        tax: taxAmount,
        taxPercent: taxPct,
        surcharge: surchargeAmount,
        grandTotal,
        paymentMethod,
        amountPaid: isCash ? paid : (paid || grandTotal),
        change,
        isDebt,
        downPayment,
        downPaymentMethod: downPayment > 0 ? downPaymentMethod : 'tunai',
        keptChange,
        status: isDebt ? 'hutang' : 'selesai',
        notes,
        pointsUsed: pointsToUse,
        pointsEarned,
        pointsDiscount,
        cashier: req.user._id
      });

      if (customer) {
        if (isDebt) customer.currentDebt += debtAmount;
        customer.totalTransactions += 1;
        customer.totalSpent += grandTotal;
        customer.lastTransactionAt = new Date();

        // Kurangi poin yang dipakai
        if (pointsToUse > 0) {
          await PointHistory.create([{
            customer: customer._id,
            transaction: transaction._id,
            type: 'used',
            points: pointsToUse,
            description: 'Penukaran poin',
            balanceBefore: customer.points,
            balanceAfter: customer.points - pointsToUse
          }], { session });
          customer.points -= pointsToUse;
        }

        // Tambah poin dari transaksi
        if (pointsEarned > 0) {
          await PointHistory.create([{
            customer: customer._id,
            transaction: transaction._id,
            type: 'earned',
            points: pointsEarned,
            description: 'Poin dari transaksi',
            balanceBefore: customer.points,
            balanceAfter: customer.points + pointsEarned
          }], { session });
          customer.points += pointsEarned;
        }

        await customer.save({ session });
      }

      await transaction.save({ session });

      // Kembalian yang tidak diambil dicatat otomatis sebagai pemasukan lain di Keuangan
      if (keptChange > 0) {
        await Finance.create([{
          type: 'pemasukan',
          category: 'lain_lain_masuk',
          amount: keptChange,
          description: `Kembalian tidak diambil (${transaction.invoiceNumber})`,
          transactionRef: transaction._id,
          paymentMethod: 'tunai',
          recordedBy: req.user._id
        }], { session });
      }

      return transaction;
    });

    res.status(201).json({ success: true, message: 'Transaksi berhasil.', data: transaction });
  } catch (err) { next(err); }
};

exports.cancel = async (req, res, next) => {
  try {
    await mongoose.connection.transaction(async (session) => {
      // Ubah status secara atomik: kalau dua orang menekan "Batalkan" bersamaan,
      // hanya satu yang berhasil, jadi stok/poin tidak dikembalikan dua kali.
      const transaction = await Transaction.findOneAndUpdate(
        { _id: req.params.id, status: { $ne: 'dibatalkan' } },
        { $set: { status: 'dibatalkan', isDebt: false } },
        { session, returnDocument: 'before' }
      );
      if (!transaction) {
        const exists = await Transaction.exists({ _id: req.params.id }).session(session);
        throw exists ? httpError(400, 'Transaksi sudah dibatalkan.') : httpError(404, 'Transaksi tidak ditemukan.');
      }

      // Hutang yang sudah ada cicilan susulan tidak boleh dibatalkan (throw = semua perubahan di atas dibatalkan)
      if (transaction.paymentMethod === 'hutang') {
        const cicilan = await DebtPayment.countDocuments({ transaction: transaction._id }).session(session);
        if (cicilan > 0) {
          throw httpError(400, 'Transaksi hutang yang sudah ada pembayaran cicilan tidak bisa dibatalkan.');
        }
      }

      for (const item of transaction.items) {
        await Product.updateOne({ _id: item.product }, { $inc: { stock: item.qty } }, { session });
      }

      // Pelanggan terdaftar: balikkan statistik, saldo hutang, dan poin dari transaksi ini
      if (transaction.customer) {
        const customer = await Customer.findById(transaction.customer).session(session);
        if (customer) {
          if (transaction.isDebt) {
            customer.currentDebt = Math.max(0, customer.currentDebt - (transaction.grandTotal - (transaction.downPayment || 0)));
          }
          customer.totalTransactions = Math.max(0, customer.totalTransactions - 1);
          customer.totalSpent = Math.max(0, customer.totalSpent - transaction.grandTotal);

          // Poin yang dipakai dikembalikan
          const pointsUsed = transaction.pointsUsed || 0;
          if (pointsUsed > 0) {
            await PointHistory.create([{
              customer: customer._id,
              transaction: transaction._id,
              type: 'earned',
              points: pointsUsed,
              description: `Poin dikembalikan (pembatalan ${transaction.invoiceNumber})`,
              balanceBefore: customer.points,
              balanceAfter: customer.points + pointsUsed
            }], { session });
            customer.points += pointsUsed;
          }

          // Poin yang didapat dari transaksi ini ditarik kembali
          const pointsEarned = transaction.pointsEarned || 0;
          if (pointsEarned > 0) {
            const balanceAfter = Math.max(0, customer.points - pointsEarned);
            await PointHistory.create([{
              customer: customer._id,
              transaction: transaction._id,
              type: 'used',
              points: customer.points - balanceAfter,
              description: `Poin dibatalkan (pembatalan ${transaction.invoiceNumber})`,
              balanceBefore: customer.points,
              balanceAfter
            }], { session });
            customer.points = balanceAfter;
          }

          await customer.save({ session });
        }
      }

      // Kembalian yang tidak diambil ikut dibatalkan (catatan pemasukan di Keuangan dihapus)
      if (transaction.keptChange > 0) {
        await Finance.deleteMany({ transactionRef: transaction._id }, { session });
      }
    });

    res.json({ success: true, message: 'Transaksi dibatalkan dan stok dikembalikan.' });
  } catch (err) { next(err); }
};

// Hapus permanen — SENGAJA dibatasi ketat:
// - hanya owner
// - hanya transaksi yang statusnya sudah 'dibatalkan'
// Transaksi 'selesai'/'hutang' tidak pernah boleh dihapus permanen,
// supaya laporan keuangan & riwayat pelanggan tetap konsisten.
exports.remove = async (req, res, next) => {
  try {
    const transaction = await Transaction.findById(req.params.id);
    if (!transaction) return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan.' });

    if (transaction.status !== 'dibatalkan') {
      return res.status(400).json({
        success: false,
        message: 'Hanya transaksi berstatus "dibatalkan" yang bisa dihapus permanen. Batalkan transaksi ini dulu.'
      });
    }

    await Transaction.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'Transaksi berhasil dihapus permanen.' });
  } catch (err) { next(err); }
};

// Total semua pembayaran hutang yang sudah masuk untuk satu transaksi
const getTotalDebtPaid = async (transactionId, session = null) => {
  const [row] = await DebtPayment.aggregate([
    { $match: { transaction: new mongoose.Types.ObjectId(transactionId) } },
    { $group: { _id: null, total: { $sum: '$amountPaid' } } }
  ]).session(session);
  return row ? row.total : 0;
};

// Info hutang satu transaksi: total, sudah dibayar, sisa, dan riwayat pembayaran
exports.getDebtInfo = async (req, res, next) => {
  try {
    const transaction = await Transaction.findById(req.params.id);
    if (!transaction || transaction.paymentMethod !== 'hutang') {
      return res.status(404).json({ success: false, message: 'Data hutang tidak ditemukan.' });
    }

    const payments = await DebtPayment.find({ transaction: transaction._id })
      .populate('recordedBy', 'name')
      .sort({ createdAt: 1 });
    const downPayment = transaction.downPayment || 0;
    const totalPaid = downPayment + payments.reduce((s, p) => s + p.amountPaid, 0);

    res.json({
      success: true,
      data: {
        invoiceNumber: transaction.invoiceNumber,
        customerName: transaction.customerName,
        notes: transaction.notes,
        status: transaction.status,
        isDebt: transaction.isDebt,
        grandTotal: transaction.grandTotal,
        downPayment,
        totalPaid,
        remaining: Math.max(0, transaction.grandTotal - totalPaid),
        payments
      }
    });
  } catch (err) { next(err); }
};

exports.payDebt = async (req, res, next) => {
  try {
    const { paymentMethod = 'tunai', notes = '' } = req.body;
    const amountPaid = roundRp(req.body.amountPaid);

    if (!Number.isFinite(Number(req.body.amountPaid)) || amountPaid <= 0) {
      return res.status(400).json({ success: false, message: 'Nominal pembayaran harus lebih dari 0.' });
    }
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      return res.status(400).json({ success: false, message: 'Metode pembayaran tidak valid.' });
    }

    const remaining = await mongoose.connection.transaction(async (session) => {
      // Update kecil ini "mengunci" dokumen transaksi: dua pembayaran yang masuk bersamaan
      // akan bentrok (write conflict) dan salah satunya diulang dengan data terbaru,
      // jadi total cicilan tidak bisa melebihi sisa hutang.
      const transaction = await Transaction.findOneAndUpdate(
        { _id: req.params.id, isDebt: true, status: 'hutang' },
        { $set: { updatedAt: new Date() } },
        { session, returnDocument: 'after', timestamps: false }
      );
      if (!transaction) {
        const existing = await Transaction.findById(req.params.id).session(session).select('status');
        if (existing && existing.status === 'dibatalkan') throw httpError(400, 'Transaksi ini sudah dibatalkan.');
        if (existing && existing.status === 'selesai') throw httpError(400, 'Hutang ini sudah lunas.');
        throw httpError(404, 'Data hutang tidak ditemukan.');
      }

      // Sisa hutang dihitung dari SEMUA pembayaran sebelumnya, bukan hanya pembayaran ini
      const debtTotal = transaction.grandTotal - (transaction.downPayment || 0); // yang benar-benar berhutang
      const paidBefore = await getTotalDebtPaid(transaction._id, session);
      const remainingBefore = debtTotal - paidBefore;

      if (amountPaid > remainingBefore) {
        throw httpError(400, `Nominal melebihi sisa hutang (Rp ${Math.max(0, remainingBefore).toLocaleString('id-ID')}).`);
      }

      const remainingAfter = remainingBefore - amountPaid;
      if (remainingAfter <= 0) {
        transaction.status = 'selesai';
        transaction.isDebt = false;
        transaction.debtPaidAt = new Date();
      }

      if (transaction.customer) {
        await Customer.updateOne({ _id: transaction.customer }, { $inc: { currentDebt: -amountPaid } }, { session });
      }

      await DebtPayment.create([{
        customer: transaction.customer || null,
        transaction: transaction._id,
        totalDebt: debtTotal,
        amountPaid,
        remainingDebt: Math.max(0, remainingAfter),
        paymentMethod,
        notes,
        recordedBy: req.user._id
      }], { session });

      await transaction.save({ session });
      return Math.max(0, remainingAfter);
    });

    res.json({ success: true, message: 'Pembayaran hutang berhasil dicatat.', remainingDebt: remaining });
  } catch (err) { next(err); }
};
