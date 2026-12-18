const Product = require('../models/product/Product');
const User = require('../models/user/User');
const logger = require('../config/logger');

// Migrasi kecil yang aman dijalankan berulang kali saat server start.
const runMigrations = async () => {
  // Foto produk dulu disimpan sebagai URL lengkap (mis. http://localhost:3000/uploads/products/x.jpg),
  // sehingga tidak tampil di perangkat lain di jaringan toko. Ubah menjadi path relatif /uploads/...
  const res = await Product.updateMany(
    { image: { $regex: '^https?://[^/]+/uploads/' } },
    [{ $set: { image: { $concat: ['/uploads/', { $arrayElemAt: [{ $split: ['$image', '/uploads/'] }, 1] }] } } }],
    { updatePipeline: true }
  );
  if (res.modifiedCount) logger.info(`🖼️  ${res.modifiedCount} URL foto produk diubah ke path relatif`);

  // Refresh token lama (satu per user, disimpan polos) diganti sistem sesi per perangkat
  await User.updateMany({ refreshToken: { $exists: true } }, { $unset: { refreshToken: 1 } });
};

module.exports = { runMigrations };
