const jwt = require('jsonwebtoken');
const User = require('../models/user/User');

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Token tidak ditemukan.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const user = await User.findById(decoded.id).select('-password +sessions');
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Akun tidak valid atau tidak aktif.' });
    }
    // Sesi harus masih ada: logout, ganti/reset password, atau token lama (sebelum ada sesi) -> ditolak
    if (!decoded.sid || !user.sessions.some(s => s.sid === decoded.sid)) {
      return res.status(401).json({ success: false, message: 'Sesi sudah berakhir. Silakan login kembali.' });
    }

    req.sessionId = decoded.sid;
    user.sessions = undefined;
    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Token kadaluarsa.', expired: true });
    }
    return res.status(401).json({ success: false, message: 'Token tidak valid.' });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Akses ditolak. Role '${req.user.role}' tidak memiliki izin ini.`
      });
    }
    next();
  };
};

module.exports = { authenticate, authorize };