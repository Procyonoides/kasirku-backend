// Uji end-to-end API KasirKu.
//
// Memakai database UJI terpisah (kasirku_e2e_test di server MongoDB yang sama dengan .env)
// yang dikosongkan di awal dan dihapus di akhir; database toko tidak disentuh.
// Butuh MongoDB replica set yang sedang berjalan (sama seperti server).
//
//   npm run test:e2e
const path = require('path');
const fs = require('fs');
const BACKEND = path.resolve(__dirname, '..');
const TEST_DB = 'kasirku_e2e_test';

require('dotenv').config({ quiet: true, path: path.join(BACKEND, '.env') });
const base = new URL(process.env.MONGODB_URI);
base.pathname = '/' + TEST_DB;
process.env.MONGODB_URI = base.toString();
process.env.PORT = '3999';
process.env.NODE_ENV = 'development';

const mongoose = require('mongoose');

const API = 'http://localhost:3999/api';
let token = '';
const call = async (method, url, body, as = token) => {
  const isForm = body instanceof FormData;
  const r = await fetch(API + url, {
    method,
    headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(as ? { Authorization: 'Bearer ' + as } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const oid = (id) => new mongoose.Types.ObjectId(id);

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};

(async () => {
  // Kosongkan database uji DULU, baru jalankan server (yang lalu menyinkronkan penghitung & migrasi)
  const pre = await mongoose.createConnection(process.env.MONGODB_URI).asPromise();
  if (pre.name !== TEST_DB) throw new Error('Bukan database uji! ' + pre.name);
  await pre.dropDatabase();
  await pre.close();

  require(path.join(BACKEND, 'src/server.js'));
  while (mongoose.connection.readyState !== 1) await new Promise(r => setTimeout(r, 100));
  if (mongoose.connection.name !== TEST_DB) throw new Error('Bukan database uji! ' + mongoose.connection.name);
  const db = mongoose.connection.db;
  // Tunggu startup selesai (penghitung SKU disinkronkan setelah invoice) dan server mendengarkan
  while (!(await db.collection('counters').findOne({ _id: 'sku' }))) await new Promise(r => setTimeout(r, 100));
  while (!(await fetch(API + '/auth/me').then(() => true, () => false))) await new Promise(r => setTimeout(r, 100));

  console.log('\n#1 Register hanya untuk setup pertama');
  let r = await call('POST', '/auth/register', { name: 'Owner', username: 'owner1', password: 'rahasia1' });
  check('register pertama = owner', r.status === 201 && r.body.data.user.role === 'owner', JSON.stringify(r.body));
  r = await call('POST', '/auth/register', { name: 'Penyusup', username: 'hacker', password: 'rahasia1', role: 'owner' });
  check('register kedua ditolak 403', r.status === 403, r.status);
  r = await call('POST', '/auth/login', { username: 'owner1', password: 'rahasia1' });
  token = r.body.data.token;
  const ownerRefresh = r.body.data.refreshToken;

  // data dasar
  const catId = (await db.collection('categories').insertOne({ name: 'Umum', isActive: true })).insertedId.toString();
  const unitId = (await db.collection('units').insertOne({ name: 'pcs', isActive: true })).insertedId.toString();
  const rA = await call('POST', '/products', { name: 'Produk A', buyPrice: 6000, sellPrice: 10000, stock: 50, category: catId, unit: unitId }); if (!rA.body.data) console.log('  PRODUK GAGAL', rA.status, JSON.stringify(rA.body)); const pA = rA.body.data;
  const pB = (await call('POST', '/products', { name: 'Produk B', buyPrice: 1000, sellPrice: 2000, stock: 3, category: catId, unit: unitId })).body.data;
  r = await call('POST', '/customers', { name: 'Budi', phone: '0812', points: 99999, currentDebt: 0 });
  const cust = r.body.data;
  check('buat pelanggan mengabaikan field points', cust.points === 0, JSON.stringify(cust));
  await db.collection('customers').updateOne({ _id: new mongoose.Types.ObjectId(cust._id) }, { $set: { points: 150 } });

  console.log('\n#2 Validasi poin & pembayaran di server');
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 100000, pointsUsed: 50 });
  check('poin tanpa pelanggan ditolak 400', r.status === 400, JSON.stringify(r.body));
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 5000 });
  check('tunai kurang bayar ditolak 400', r.status === 400 && /kurang/.test(r.body.message), JSON.stringify(r.body));
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 10000, customerId: cust._id, pointsUsed: 120 });
  check('poin melebihi nilai belanja ditolak (maks 100)', r.status === 400 && /maksimal 100/.test(r.body.message), JSON.stringify(r.body));
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 10000, pointsUsed: -5, customerId: cust._id });
  check('poin negatif ditolak validator', r.status === 400, JSON.stringify(r.body));
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 10000, customerId: cust._id, pointsUsed: 100 });
  check('pakai 100 poin -> total Rp 0', r.status === 201 && r.body.data.grandTotal === 0, JSON.stringify(r.body));
  let c = await db.collection('customers').findOne({ _id: new mongoose.Types.ObjectId(cust._id) });
  check('sisa poin pelanggan 50', c.points === 50, c.points);
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 999 }], paymentMethod: 'tunai', amountPaid: 1e9 });
  check('stok kurang = 400 (bukan 500)', r.status === 400 && /Stok/.test(r.body.message), JSON.stringify(r.body));

  console.log('\n#2b Diskon nominal dibulatkan');
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 10000, discountAmount: 3333.4 });
  check('diskon 3333 -> total 6667 (bulat)', r.status === 201 && r.body.data.discountTotal === 3333 && r.body.data.grandTotal === 6667, JSON.stringify(r.body.data && { d: r.body.data.discountTotal, g: r.body.data.grandTotal }));
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 100000, discountPercent: 33.333 });
  check('klien lama (discountPercent) tetap jalan, total bulat', r.status === 201 && Number.isInteger(r.body.data.grandTotal), JSON.stringify(r.body.data && r.body.data.grandTotal));

  console.log('\n#4 Penjualan bersamaan (stok B = 3, 6 kasir sekaligus)');
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    call('POST', '/transactions', { items: [{ productId: pB._id, qty: 1 }], paymentMethod: 'tunai', amountPaid: 2000 })));
  const ok = results.filter(x => x.status === 201);
  check('tepat 3 transaksi berhasil', ok.length === 3, results.map(x => x.status).join(','));
  const pBnow = await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(pB._id) });
  check('stok B = 0, tidak minus', pBnow.stock === 0, pBnow.stock);
  const invs = await db.collection('transactions').distinct('invoiceNumber');
  const total = await db.collection('transactions').countDocuments();
  check('semua nomor invoice unik', invs.length === total, `${invs.length}/${total}`);

  console.log('\n#4 Bayar hutang bersamaan (hutang 20.000, 3x bayar 10.000)');
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 2 }], paymentMethod: 'hutang', customerId: cust._id });
  const debtTx = r.body.data;
  check('transaksi hutang dibuat', r.status === 201 && debtTx.status === 'hutang', JSON.stringify(r.body));
  const pays = await Promise.all([1, 2, 3].map(() => call('POST', `/transactions/debt/${debtTx._id}/pay`, { amountPaid: 10000, paymentMethod: 'tunai' })));
  check('tepat 2 pembayaran diterima', pays.filter(x => x.status === 200).length === 2, pays.map(x => x.status + ':' + x.body.message).join(' | '));
  const paidSum = (await db.collection('debtpayments').find({ transaction: new mongoose.Types.ObjectId(debtTx._id) }).toArray()).reduce((s, p) => s + p.amountPaid, 0);
  check('total cicilan = 20.000 (tidak lebih)', paidSum === 20000, paidSum);
  c = await db.collection('customers').findOne({ _id: new mongoose.Types.ObjectId(cust._id) });
  check('hutang pelanggan kembali 0', c.currentDebt === 0, c.currentDebt);

  console.log('\n#4 Batal bersamaan (3x klik batal)');
  const stockBefore = (await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(pA._id) })).stock;
  r = await call('POST', '/transactions', { items: [{ productId: pA._id, qty: 4 }], paymentMethod: 'tunai', amountPaid: 40000, keepChange: false });
  const cancelTx = r.body.data;
  const cancels = await Promise.all([1, 2, 3].map(() => call('PATCH', `/transactions/${cancelTx._id}/cancel`)));
  check('tepat 1 pembatalan berhasil', cancels.filter(x => x.status === 200).length === 1, cancels.map(x => x.status).join(','));
  const stockAfter = (await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(pA._id) })).stock;
  check('stok kembali tepat sekali', stockAfter === stockBefore, `${stockBefore} -> ${stockAfter}`);

  console.log('\n#5 Laba Rugi & tanggal WIB');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const before = (await call('GET', `/reports/profit-loss?startDate=${today}&endDate=${today}`)).body.data;
  await call('POST', '/finance', { date: new Date().toISOString(), type: 'pengeluaran', category: 'pembelian_stok', amount: 500000, description: 'Kulakan' });
  await call('POST', '/finance', { date: new Date().toISOString(), type: 'pemasukan', category: 'modal', amount: 1000000, description: 'Setor modal' });
  await call('POST', '/finance', { date: new Date().toISOString(), type: 'pengeluaran', category: 'listrik', amount: 100000, description: 'Listrik' });
  const after = (await call('GET', `/reports/profit-loss?startDate=${today}&endDate=${today}`)).body.data;
  check('pembelian stok & modal tidak mengubah laba; listrik mengurangi 100rb', after.netProfit === before.netProfit - 100000, `${before.netProfit} -> ${after.netProfit}`);
  r = await call('GET', `/reports/sales?startDate=${today}&endDate=${today}`);
  check('laporan penjualan hari ini muncul di tanggal WIB', r.body.data.length === 1 && r.body.data[0]._id === today, JSON.stringify(r.body.data));
  r = await call('GET', '/dashboard/stats');
  check('dashboard stats (aggregate) jalan', r.status === 200 && r.body.data.today.transactions > 0, JSON.stringify(r.body));
  r = await call('GET', '/customers/debt-reminders?days=0');
  check('pengingat hutang jalan', r.status === 200, JSON.stringify(r.body));

  console.log('\n#6 Pelanggan: field sistem tidak bisa diubah lewat form');
  await db.collection('customers').updateOne({ _id: new mongoose.Types.ObjectId(cust._id) }, { $set: { currentDebt: 70000 } });
  r = await call('PUT', `/customers/${cust._id}`, { name: 'Budi S', currentDebt: 0, points: 99999 });
  c = await db.collection('customers').findOne({ _id: new mongoose.Types.ObjectId(cust._id) });
  check('nama berubah, hutang & poin tetap', c.name === 'Budi S' && c.currentDebt === 70000 && c.points !== 99999, JSON.stringify({ n: c.name, d: c.currentDebt, p: c.points }));

  console.log('\n#7 Hak akses per role');
  r = await call('POST', '/users', { name: 'Kasir Satu', username: 'kasir1', password: 'rahasia1', role: 'kasir' });
  check('owner membuat akun kasir', r.status === 201, JSON.stringify(r.body));
  const kasirId = r.body.data._id;
  r = await call('POST', '/auth/login', { username: 'kasir1', password: 'rahasia1' });
  const kasirToken = r.body.data.token;
  for (const url of ['/reports/sales', '/reports/profit-loss', '/reports/top-products', '/finance']) {
    r = await call('GET', url, null, kasirToken);
    check(`kasir ditolak di ${url} (403)`, r.status === 403, r.status);
  }
  r = await call('GET', '/reports/top-categories', null, kasirToken);
  check('kasir tetap bisa memuat top-categories (dashboard)', r.status === 200, r.status);
  r = await call('PATCH', `/products/${pA._id}/stock`, { type: 'tambah', qty: 1 }, kasirToken);
  check('kasir tidak bisa mengubah stok (403)', r.status === 403, r.status);

  console.log('\n#8 Ubah stok: validasi, atomik, riwayat');
  const stokA = (await db.collection('products').findOne({ _id: oid(pA._id) })).stock;
  r = await call('PATCH', `/products/${pA._id}/stock`, { type: 'tambah', qty: 5, note: 'Kulakan' });
  check('tambah 5', r.status === 200 && r.body.data.stock === stokA + 5, JSON.stringify(r.body));
  r = await call('PATCH', `/products/${pA._id}/stock`, { type: 'kurang', qty: 99999 });
  check('kurangi melebihi stok ditolak 400', r.status === 400, JSON.stringify(r.body));
  r = await call('PATCH', `/products/${pA._id}/stock`, { type: 'tambah', qty: -3 });
  check('qty negatif ditolak 400', r.status === 400, r.status);
  r = await call('PATCH', `/products/${pA._id}/stock`, { type: 'hapus', qty: 1 });
  check('tipe tidak dikenal ditolak 400', r.status === 400, r.status);
  const kurangBersamaan = await Promise.all(Array.from({ length: 4 }, () =>
    call('PATCH', `/products/${pB._id}/stock`, { type: 'tambah', qty: 2 })));
  check('4 penambahan bersamaan semua tercatat', kurangBersamaan.every(x => x.status === 200)
    && (await db.collection('products').findOne({ _id: oid(pB._id) })).stock === 8, kurangBersamaan.map(x => x.status).join(','));
  r = await call('GET', `/products/${pA._id}/stock-history`);
  const h = r.body.data && r.body.data[0];
  check('riwayat stok mencatat sebelum/sesudah', r.status === 200 && h && h.type === 'tambah' && h.qty === 5
    && h.stockBefore === stokA && h.stockAfter === stokA + 5 && h.note === 'Kulakan', JSON.stringify(h));

  console.log('\n#9 Foto produk disimpan sebagai path relatif');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData();
  fd.append('image', new Blob([png], { type: 'image/png' }), 'tes.png');
  r = await call('POST', `/products/${pA._id}/upload-image`, fd);
  const img = r.body.data && r.body.data.image;
  const imgFile = img && path.join(BACKEND, 'uploads', 'products', path.basename(img));
  check('path foto relatif /uploads/products/...', r.status === 200 && /^\/uploads\/products\/[^/]+\.png$/.test(img), JSON.stringify(r.body));
  check('file tersimpan di kasirku-backend/uploads/products', imgFile && fs.existsSync(imgFile), imgFile);
  const served = img && await fetch('http://localhost:3999' + img);
  check('foto bisa diakses lewat /uploads', served && served.status === 200, served && served.status);
  r = await call('DELETE', `/products/${pA._id}/delete-image`);
  check('hapus foto menghapus filenya', r.status === 200 && !fs.existsSync(imgFile), r.status);
  r = await call('POST', `/products/${pA._id}/upload-image`, new FormData());
  check('upload tanpa file ditolak 400', r.status === 400, r.status);

  console.log('\n#10 Sesi login & refresh token');
  // Uji rotasi memakai sesi (perangkat) tersendiri; sesi utama dipakai uji berikutnya
  r = await call('POST', '/auth/login', { username: 'owner1', password: 'rahasia1' });
  const rotRefresh = r.body.data.refreshToken;
  r = await call('POST', '/auth/refresh-token', { refreshToken: rotRefresh });
  const pair2 = r.body.data || {};
  check('refresh memberi access & refresh token baru', r.status === 200 && pair2.token && pair2.refreshToken && pair2.refreshToken !== rotRefresh, JSON.stringify(r.body));
  r = await call('POST', '/auth/refresh-token', { refreshToken: rotRefresh });
  check('token lama dalam masa tenggang: access token saja', r.status === 200 && r.body.data.token && !r.body.data.refreshToken, JSON.stringify(r.body));
  r = await call('POST', '/auth/refresh-token', { refreshToken: pair2.refreshToken });
  const pair3 = r.body.data || {};
  check('refresh token baru bisa dipakai', r.status === 200 && pair3.refreshToken, JSON.stringify(r.body));
  await db.collection('users').updateOne({ username: 'owner1' }, { $set: { 'sessions.$[].rotatedAt': new Date(Date.now() - 5 * 60 * 1000) } });
  r = await call('POST', '/auth/refresh-token', { refreshToken: pair2.refreshToken });
  check('token lama dipakai ulang setelah masa tenggang ditolak', r.status === 401, r.status);
  r = await call('GET', '/auth/me', null, pair3.token);
  check('...dan sesi itu dicabut (access token ikut ditolak)', r.status === 401, r.status);
  r = await call('POST', '/auth/refresh-token', { refreshToken: 'bukan-token' });
  check('refresh token rusak -> 401', r.status === 401, r.status);
  r = await call('GET', '/auth/me');
  check('sesi login pertama tidak terpengaruh', r.status === 200, r.status);

  r = await call('POST', '/auth/login', { username: 'owner1', password: 'rahasia1' });
  const other = r.body.data;
  r = await call('POST', '/auth/logout', { refreshToken: other.refreshToken }, null);
  check('logout tanpa access token berhasil', r.status === 200, r.status);
  r = await call('GET', '/auth/me', null, other.token);
  check('access token sesi yang logout langsung ditolak', r.status === 401, r.status);
  r = await call('POST', '/auth/refresh-token', { refreshToken: other.refreshToken });
  check('refresh token sesi yang logout ditolak', r.status === 401, r.status);

  const jwt = require('jsonwebtoken');
  const owner = await db.collection('users').findOne({ username: 'owner1' });
  const legacy = jwt.sign({ id: owner._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  r = await call('GET', '/auth/me', null, legacy);
  check('token format lama (tanpa sesi) ditolak', r.status === 401, r.status);
  check('refresh token tidak disimpan polos', !JSON.stringify(owner).includes(ownerRefresh) && owner.sessions.every(s => s.tokenHash.length === 64), '');

  r = await call('PATCH', `/users/${kasirId}/reset-password`, { newPassword: 'barubaru1', confirmPassword: 'barubaru1' });
  check('owner reset password kasir', r.status === 200, JSON.stringify(r.body));
  r = await call('GET', '/auth/me', null, kasirToken);
  check('sesi kasir dicabut setelah reset password', r.status === 401, r.status);

  r = await call('POST', '/auth/login', { username: 'owner1', password: 'rahasia1' });
  const device2 = r.body.data;
  r = await call('PUT', '/auth/change-password', { currentPassword: 'rahasia1', newPassword: 'rahasia2' });
  check('ganti password', r.status === 200, JSON.stringify(r.body));
  r = await call('GET', '/auth/me');
  check('sesi yang dipakai ganti password tetap jalan', r.status === 200, r.status);
  r = await call('GET', '/auth/me', null, device2.token);
  check('perangkat lain dikeluarkan', r.status === 401, r.status);

  console.log('\n#11 SKU produk dari penghitung');
  const skus = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    call('POST', '/products', { name: 'SKU ' + i, buyPrice: 1, sellPrice: 2, stock: 1, category: catId, unit: unitId })));
  const skuList = skus.map(x => x.body.data && x.body.data.sku);
  check('5 produk dibuat bersamaan, SKU unik', skus.every(x => x.status === 201) && new Set(skuList).size === 5, skuList.join(','));
  await call('DELETE', `/products/${skus[0].body.data._id}`);
  r = await call('POST', '/products', { name: 'Setelah hapus', buyPrice: 1, sellPrice: 2, stock: 1, category: catId, unit: unitId });
  check('SKU setelah ada produk dihapus tidak bentrok', r.status === 201 && !skuList.includes(r.body.data.sku), JSON.stringify(r.body.data && r.body.data.sku));

  console.log('\n#12 Batas limit query');
  r = await call('GET', '/customers?limit=100000');
  check('limit raksasa dibatasi 10.000', r.status === 200 && r.body.pagination.limit === 10000, JSON.stringify(r.body.pagination));
  for (const q of ['limit=abc&page=xyz', 'limit=0', 'limit=-5&page=-2']) {
    r = await call('GET', '/transactions?' + q);
    check(`limit/page tidak valid (${q}) -> bawaan`, r.status === 200 && r.body.pagination.limit === 20 && r.body.pagination.page === 1, JSON.stringify(r.body.pagination));
  }
  r = await call('GET', '/reports/top-products?limit=99999');
  check('top-products limit > 100 ditolak validator', r.status === 400, r.status);

  console.log('\n#13 Laba produk terlaris memperhitungkan diskon transaksi & poin');
  const txs = await db.collection('transactions').find({ status: 'selesai' }).toArray();
  let expProfit = 0;
  for (const t of txs) {
    const f = t.subtotal > 0 ? (t.subtotal - (t.discountTotal || 0) - (t.pointsDiscount || 0)) / t.subtotal : 0;
    for (const it of t.items) if (String(it.product) === pA._id) expProfit += it.subtotal * f - it.buyPrice * it.qty;
  }
  r = await call('GET', `/reports/top-products?startDate=${today}&endDate=${today}`);
  const rowA = r.body.data.find(x => String(x._id) === pA._id);
  check('laba Produk A = pendapatan bersih - HPP', rowA && rowA.totalProfit === Math.round(expProfit), JSON.stringify({ api: rowA && rowA.totalProfit, exp: Math.round(expProfit) }));

  console.log(`\nHasil: ${pass} lulus, ${fail} gagal`);
  await mongoose.connection.dropDatabase();
  console.log('Database uji dihapus.');
  process.exit(fail ? 1 : 0);
})().catch(async e => {
  console.error('ERROR', e);
  try { if (mongoose.connection.name === TEST_DB) await mongoose.connection.dropDatabase(); } catch {}
  process.exit(1);
});
