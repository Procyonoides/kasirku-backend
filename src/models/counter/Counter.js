const mongoose = require('mongoose');

// Penghitung nomor urut atomik (mis. nomor invoice).
// Satu dokumen per nama penghitung: { _id: 'invoice', seq: 123 }
const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 }
}, { versionKey: false });

const Counter = mongoose.model('Counter', counterSchema);

// Ambil nomor berikutnya. Ikut session transaksi kalau ada, supaya nomor tidak "terpakai"
// oleh transaksi yang akhirnya dibatalkan/diulang.
Counter.next = async (name, session = null) => {
  const doc = await Counter.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session }
  );
  return doc.seq;
};

// Pastikan penghitung tidak lebih kecil dari nilai yang sudah terpakai (aman dipanggil berulang kali)
Counter.ensureAtLeast = async (name, value) => {
  await Counter.updateOne({ _id: name }, { $max: { seq: value } }, { upsert: true });
};

module.exports = Counter;
