// Ambil page/limit dari query dengan aman: nilai bukan angka, negatif, atau 0
// (yang di MongoDB berarti "tanpa batas") jatuh ke bawaan, dan limit dibatasi.
// maxLimit cukup besar untuk ekspor laporan (frontend meminta limit=9999).
const parsePaging = (query = {}, { defaultLimit = 20, maxLimit = 10000 } = {}) => {
  const p = parseInt(query.page, 10);
  const l = parseInt(query.limit, 10);
  const page = p > 0 ? p : 1;
  const limit = l > 0 ? Math.min(maxLimit, l) : defaultLimit;
  return { page, limit, skip: (page - 1) * limit };
};

module.exports = { parsePaging };
