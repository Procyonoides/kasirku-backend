const mongoose = require('mongoose');
const logger = require('./logger');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI);
    logger.info(`✅ MongoDB Connected: ${conn.connection.host}`);

    // Penghitung nomor invoice harus mulai dari nomor tertinggi yang sudah ada
    const { syncInvoiceCounter } = require('../utils/invoiceCounter');
    const maxSeq = await syncInvoiceCounter();
    logger.info(`🧾 Penghitung invoice siap (nomor terakhir: ${maxSeq})`);

    const { syncSkuCounter } = require('../utils/skuCounter');
    await syncSkuCounter();

    const { runMigrations } = require('../utils/migrations');
    await runMigrations();

    mongoose.connection.on('error', (err) => {
      logger.error(`MongoDB Error: ${err.message}`);
    });

    mongoose.connection.on('disconnected', () => {
      logger.warn('MongoDB disconnected. Reconnecting...');
    });

  } catch (error) {
    logger.error(`❌ MongoDB Connection Failed: ${error.message}`);
    process.exit(1);
  }
};

module.exports = connectDB;