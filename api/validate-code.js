// One-time access-code check for the Assessment Simulation participant app.
//
// Needs a Postgres database (Neon via Vercel) with this table, shared with
// the admin tool's /api/generate-code, plus the env var below on this project:
//
//   CREATE TABLE assessment_access_codes (
//     code TEXT PRIMARY KEY,
//     first_name TEXT NOT NULL,
//     last_name TEXT NOT NULL,
//     date_generated TEXT NOT NULL,
//     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
//     used_at TIMESTAMPTZ
//   );
const postgres = require('postgres');

const connectionString =
  process.env.AIVA_ASSESSMENT_DB_DATABASE_URL ||
  process.env.AIVA_ASSESSMENT_DB_POSTGRES_URL;

let sql = null;
function getSql() {
  if (!sql) {
    if (!connectionString) throw new Error('No database connection string found in environment');
    sql = postgres(connectionString, { ssl: 'require' });
  }
  return sql;
}

// Must stay byte-for-byte identical to codeInitials()/codeChecksum() in
// index.html and in the admin tool (api/generate-code.js + index.html).
function codeInitials(first, last) {
  const a = (first||'').trim().charAt(0).toUpperCase();
  const b = (last||'').trim().charAt(0).toUpperCase();
  return (a + b) || 'XX';
}
function codeChecksum(first, last, dateStr) {
  const s = (first||'').trim().toUpperCase() + '|' + (last||'').trim().toUpperCase() + '|' + dateStr;
  let h = 5381;
  for (let i = 0; i < s.length; i++) { h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; }
  let b36 = h.toString(36).toUpperCase();
  if (b36.length < 4) b36 = ('0000' + b36).slice(-4);
  return b36.slice(-4);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ valid: false, reason: 'method_not_allowed' });
    return;
  }
  try {
    const { code, firstName, lastName } = req.body || {};
    if (!code || !firstName || !lastName) {
      res.status(400).json({ valid: false, reason: 'missing_fields' });
      return;
    }
    const m = String(code).trim().toUpperCase().match(/^([A-Z]{2})-(\d{8})-([A-Z0-9]{4})$/);
    if (!m) {
      res.status(200).json({ valid: false, reason: 'bad_format' });
      return;
    }
    const [, initials, dateStr, checksum] = m;
    if (initials !== codeInitials(firstName, lastName) || checksum !== codeChecksum(firstName, lastName, dateStr)) {
      res.status(200).json({ valid: false, reason: 'name_mismatch' });
      return;
    }

    const fullCode = initials + '-' + dateStr + '-' + checksum;
    const db = getSql();

    // Atomic claim: succeeds only if the row exists and is unused, so two
    // concurrent attempts with the same code can't both win.
    const claimed = await db`
      UPDATE assessment_access_codes
      SET used_at = now()
      WHERE code = ${fullCode} AND used_at IS NULL
      RETURNING code
    `;
    if (claimed.length > 0) {
      res.status(200).json({ valid: true });
      return;
    }
    const existing = await db`SELECT 1 FROM assessment_access_codes WHERE code = ${fullCode}`;
    res.status(200).json({ valid: false, reason: existing.length === 0 ? 'not_found' : 'already_used' });
  } catch (err) {
    console.error('validate-code error:', err);
    res.status(500).json({ valid: false, reason: 'server_error' });
  }
};
