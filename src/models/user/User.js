const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  username: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true, minlength: 6 },
  role: { type: String, enum: ['owner', 'kasir', 'admin'], default: 'kasir' },
  avatar: { type: String, default: null },
  isActive: { type: Boolean, default: true },
  lastLogin: { type: Date, default: null },
  // Satu entri per perangkat yang login. Refresh token hanya disimpan sebagai hash SHA-256.
  sessions: {
    type: [{
      _id: false,
      sid: { type: String, required: true },
      tokenHash: { type: String, required: true },
      prevHash: { type: String, default: null },   // token sebelum rotasi terakhir (masa tenggang)
      rotatedAt: { type: Date, default: null },
      userAgent: { type: String, default: '' },
      createdAt: { type: Date, default: Date.now },
      expiresAt: { type: Date, required: true }
    }],
    default: [],
    select: false
  }
}, { timestamps: true });

userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.refreshToken;
  delete obj.sessions;
  return obj;
};

module.exports = mongoose.model('User', userSchema);