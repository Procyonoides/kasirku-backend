require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const connectDB = require('./config/database');
const logger = require('./config/logger');
const errorHandler = require('./middleware/errorHandler');
const routes = require('./routes');

const app = express();
const PORT = process.env.PORT || 3000;

// Connect Database
connectDB();

// Static Files
const path = require('path');
const uploadPath = path.resolve(__dirname, '..', 'uploads');
console.log('Upload path:', uploadPath);
app.use('/uploads', express.static(uploadPath));

// Security Middleware
app.use(helmet());
// Origin yang diizinkan:
// - localhost / 127.0.0.1 dan alamat jaringan lokal (192.168.x.x, 10.x.x.x, 172.16-31.x.x),
//   supaya kasir bisa dibuka dari tablet/komputer lain di jaringan toko
// - FRONTEND_URL, dan daftar tambahan di CORS_ORIGINS (dipisah koma)
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;
const EXTRA_ORIGINS = [process.env.FRONTEND_URL, ...(process.env.CORS_ORIGINS || '').split(',')]
  .map(s => (s || '').trim()).filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Izinkan request tanpa origin (Postman, curl, dll)
    if (!origin) return callback(null, true);
    if (LOCAL_ORIGIN.test(origin) || EXTRA_ORIGINS.includes(origin)) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));

// Rate limit login/register SELALU aktif (juga saat NODE_ENV=development),
// supaya password tidak bisa ditebak berulang-ulang. Login yang berhasil tidak dihitung.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Terlalu banyak percobaan login, coba lagi dalam 15 menit.' }
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

// Rate limit umum — hanya aktif di production
if (process.env.NODE_ENV === 'production') {
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Terlalu banyak request, coba lagi nanti.' }
  });
  app.use('/api/', limiter);
}

// General Middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('combined', { stream: { write: msg => logger.info(msg.trim()) } }));



// Routes
app.use('/api', routes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', app: process.env.APP_NAME, timestamp: new Date() });
});

// Error Handler
app.use(errorHandler);

// Start Server
app.listen(PORT, () => {
  logger.info(`🚀 ${process.env.APP_NAME} Server running on port ${PORT}`);
  logger.info(`📡 Environment: ${process.env.NODE_ENV}`);
});

module.exports = app;