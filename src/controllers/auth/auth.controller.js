const jwt = require('jsonwebtoken');
const User = require('../../models/user/User');

const { hashToken, signAccess, signRefresh, startSession, ROTATION_GRACE_MS } = require('../../utils/session');

const invalidRefresh = (res) => res.status(401).json({ success: false, message: 'Sesi sudah berakhir. Silakan login kembali.' });

exports.login = async (req, res, next) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, message: 'Username dan password wajib diisi.' });

    const user = await User.findOne({ username }).select('+password +sessions');
    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ success: false, message: 'Username atau password salah.' });
    }
    if (!user.isActive) return res.status(403).json({ success: false, message: 'Akun tidak aktif.' });

    const { token, refreshToken } = startSession(user, req.get('user-agent'));
    user.lastLogin = new Date();
    await user.save({ validateBeforeSave: false });

    res.json({ success: true, message: 'Login berhasil.', data: { token, refreshToken, user } });
  } catch (err) { next(err); }
};

// Register publik HANYA untuk setup pertama (database belum punya user sama sekali).
// Akun yang dibuat selalu owner. Setelah itu, user baru dibuat owner lewat menu Users (/api/users).
exports.register = async (req, res, next) => {
  try {
    const { name, username, password } = req.body;
    if (!name || !username || !password) {
      return res.status(400).json({ success: false, message: 'Nama, username, dan password wajib diisi.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password minimal 6 karakter.' });
    }
    const userCount = await User.estimatedDocumentCount();
    if (userCount > 0) {
      return res.status(403).json({ success: false, message: 'Pendaftaran ditutup. Minta owner membuatkan akun lewat menu Users.' });
    }

    const user = new User({ name, username, password, role: 'owner' });
    const { token, refreshToken } = startSession(user, req.get('user-agent'));
    await user.save();

    res.status(201).json({ success: true, message: 'Akun berhasil dibuat.', data: { token, refreshToken, user } });
  } catch (err) { next(err); }
};

// Refresh token dirotasi: setiap dipakai, token lama diganti token baru.
// Token lama masih diterima 60 detik (ROTATION_GRACE_MS) (dua tab yang refresh bersamaan) dan
// hanya mendapat access token baru. Token lama yang dipakai setelah itu dianggap bocor -> sesi dicabut.
exports.refreshToken = async (req, res, next) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken || typeof refreshToken !== 'string') return invalidRefresh(res);

    let decoded;
    try { decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET); }
    catch { return invalidRefresh(res); }
    if (!decoded.sid) return invalidRefresh(res);

    const oldHash = hashToken(refreshToken);
    const next_ = signRefresh(decoded.id, decoded.sid);

    // Rotasi atomik: hanya berhasil kalau token ini masih token terbaru sesi tersebut
    const rotated = await User.findOneAndUpdate(
      { _id: decoded.id, isActive: true, sessions: { $elemMatch: { sid: decoded.sid, tokenHash: oldHash } } },
      { $set: {
          'sessions.$.tokenHash': next_.hash, 'sessions.$.prevHash': oldHash,
          'sessions.$.rotatedAt': new Date(), 'sessions.$.expiresAt': next_.expiresAt } },
      { returnDocument: 'after' }
    );
    if (rotated) {
      return res.json({ success: true, data: { token: signAccess(rotated._id, decoded.sid), refreshToken: next_.token } });
    }

    const user = await User.findOne({ _id: decoded.id, isActive: true }).select('+sessions');
    const session = user?.sessions.find(s => s.sid === decoded.sid);
    if (!session) return invalidRefresh(res);

    if (session.prevHash === oldHash && session.rotatedAt && Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS) {
      // Tab lain baru saja merotasi; refresh token barunya sudah ada di localStorage bersama
      return res.json({ success: true, data: { token: signAccess(user._id, decoded.sid) } });
    }

    // Token lama dipakai ulang di luar masa tenggang: cabut sesi ini
    await User.updateOne({ _id: user._id }, { $pull: { sessions: { sid: decoded.sid } } });
    return invalidRefresh(res);
  } catch (err) { next(err); }
};

// Tidak butuh access token yang masih berlaku: cukup refresh token (atau access token) milik sesi ini.
exports.logout = async (req, res, next) => {
  try {
    let id, sid;
    const { refreshToken } = req.body || {};
    if (typeof refreshToken === 'string' && refreshToken) {
      try { ({ id, sid } = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET, { ignoreExpiration: true })); } catch { /* abaikan */ }
    }
    const authHeader = req.headers.authorization;
    if (!sid && authHeader?.startsWith('Bearer ')) {
      try { ({ id, sid } = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET, { ignoreExpiration: true })); } catch { /* abaikan */ }
    }
    if (id && sid) await User.updateOne({ _id: id }, { $pull: { sessions: { sid } } });
    res.json({ success: true, message: 'Logout berhasil.' });
  } catch (err) { next(err); }
};

exports.getMe = async (req, res) => {
  res.json({ success: true, data: req.user });
};

exports.changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Password lama dan baru wajib diisi.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Password baru minimal 6 karakter.' });
    }
    const user = await User.findById(req.user._id).select('+password');

    if (!(await user.comparePassword(currentPassword))) {
      return res.status(400).json({ success: false, message: 'Password lama tidak sesuai.' });
    }

    user.password = newPassword;
    await user.save();
    // Keluarkan semua perangkat lain; sesi yang sedang dipakai tetap berjalan
    await User.updateOne({ _id: user._id }, { $pull: { sessions: { sid: { $ne: req.sessionId } } } });
    res.json({ success: true, message: 'Password berhasil diubah. Perangkat lain sudah dikeluarkan.' });
  } catch (err) { next(err); }
};

exports.updateProfile = async (req, res, next) => {
  try {
    const { name, username } = req.body;
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { name, username },
      { returnDocument: 'after', runValidators: true }
    );
    res.json({ success: true, message: 'Profil berhasil diperbarui.', data: user });
  } catch (err) { next(err); }
};