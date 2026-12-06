const crypto = require('crypto');
// CSV helpers. Cells starting with = + - @ are prefixed with ' so spreadsheets never run them as formulas.
const cell = (v) => {
  let t = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t;
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};
const toCsv = (head, rows) => '﻿' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
const fmt = (d, tz, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', ...opts });
const ist = (d, tz) => {
  if (!d) return '';
  const p = Object.fromEntries(fmt(d, tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
};
const parts = (d, tz) => ({
  hour: Number(fmt(d, tz, { hour: '2-digit' }).format(new Date(d))),
  weekday: fmt(d, tz, { weekday: 'long' }).format(new Date(d)),
});
const hash = (t) => crypto.createHash('sha256').update('order:' + t).digest('hex').slice(0, 12);
const send = (res, name, head, rows) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` }).send(toCsv(head, rows));
module.exports = { toCsv, ist, parts, hash, send };
