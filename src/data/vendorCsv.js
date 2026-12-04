// CSV parsing + mapping for the AMC and warranty-vendor import screens.
//
// The workbook exports are messy: quoted commas, BOM markers, "1. a@b.com
// 2. c@d.com" email cells, service types written as AC/Lift/Pest and extra
// unnamed columns. Keep one tolerant parser and map headers by alias instead
// of trusting column order.

export const AMC_SERVICE_TYPES = ['AC AMC', 'Lift AMC', 'Pest Control AMC'];

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Parse a CSV document into an array of rows (array of cell strings). */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (ch === '\r') {
      // Treat bare CR as a line break; CRLF is handled by the following LF.
      if (src[i + 1] !== '\n') {
        row.push(field);
        field = '';
        rows.push(row);
        row = [];
      }
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.length > 1 || String(row[0] || '').trim() !== '') rows.push(row);

  return rows.filter(r => r.some(c => String(c ?? '').trim() !== ''));
}

export function normalizeHeader(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Convert a CSV document into objects keyed by normalised header names. */
export function csvToRecords(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { headers: [], records: [] };

  const headers = rows[0].map(h => String(h ?? '').trim());
  const keys = headers.map(normalizeHeader);
  const records = rows.slice(1).map(cells => {
    const record = {};
    keys.forEach((key, i) => {
      if (!key) return;
      const value = String(cells[i] ?? '').trim();
      if (value !== '' || record[key] === undefined) record[key] = value;
    });
    return record;
  }).filter(record => Object.values(record).some(v => String(v || '').trim() !== ''));

  return { headers, records };
}

// ── Cell helpers ─────────────────────────────────────────────────────────────

function pick(record, aliases) {
  for (const alias of aliases) {
    const key = normalizeHeader(alias);
    if (key && Object.prototype.hasOwnProperty.call(record, key) && String(record[key] || '').trim()) {
      return record[key];
    }
  }
  return '';
}

/** Extract every valid address, de-duplicated case-insensitively. */
export function extractEmails(value) {
  const out = [];
  const seen = new Set();
  for (const raw of String(value || '').match(EMAIL_RE) || []) {
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

/** Keep phone-like tokens; drop URLs, labels and short fragments. */
export function cleanPhones(value) {
  const seen = new Set();
  const out = [];
  for (const token of String(value || '').split(/[\r\n,;/|]+/)) {
    const clean = token.trim()
      .replace(/^\d+[.)]\s*/, '')
      .replace(/\s+/g, ' ');
    if (!clean) continue;
    if (clean.replace(/\D/g, '').length < 6) continue;
    if (/^https?:|www\./i.test(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.join(', ');
}

const SERVICE_ALIASES = {
  ac: 'AC AMC',
  'ac amc': 'AC AMC',
  'air conditioner': 'AC AMC',
  'air conditioning': 'AC AMC',
  'air conditioner amc': 'AC AMC',
  lift: 'Lift AMC',
  'lift amc': 'Lift AMC',
  elevator: 'Lift AMC',
  escalator: 'Lift AMC',
  pest: 'Pest Control AMC',
  'pest control': 'Pest Control AMC',
  'pest control amc': 'Pest Control AMC',
  'pestcontrol amc': 'Pest Control AMC',
};

export function normalizeServiceType(value) {
  return SERVICE_ALIASES[normalizeHeader(value)] || '';
}

// ── AMC mapping ──────────────────────────────────────────────────────────────

const AMC_ALIASES = {
  // Header spellings come from the July 2025 workbook exports:
  // AC AMC List (ST_CD / AMC Vendor Name / AMC Mobile No. / AMC Vendor Mail Id),
  // Lift vendor store (Store / Vendor/supplying / Mail Id / Contact details),
  // PestVendor-Store wise (Code / Name / Pest Vendor / Contact No. / Email ID),
  // Sensomatic AMC (ST_CD / Vendor Name / Email Id / Mobile No.).
  storeCode: ['store code', 'storecode', 'st cd', 'stcd', 'st code', 'st cde', 'store id', 'store', 'code'],
  storeName: ['store name', 'storename', 'st name', 'outlet', 'store description', 'store location', 'store'],
  serviceType: ['service type', 'servicetype', 'amc type', 'amc service type', 'type of contract', 'contract type', 'service', 'type'],
  vendorName: [
    'vendor name', 'vendorname', 'amc vendor name', 'amc vendor', 'vendor supplying',
    'supplying vendor', 'pest vendor', 'pest control vendor', 'vendor', 'contractor',
  ],
  vendorEmail: ['vendor email', 'vendoremail', 'amc vendor mail id', 'vendor mail id', 'email id', 'mail id', 'email address', 'e mail', 'email'],
  vendorPhone: [
    'vendor phone', 'vendorphone', 'amc mobile no', 'amc mobile number', 'amc contact no',
    'mobile no', 'mobile number', 'contact no', 'contact number', 'contact details', 'phone', 'mobile',
  ],
};

export function mapAmcRecord(record, defaultServiceType = '') {
  const storeCode = String(pick(record, AMC_ALIASES.storeCode) || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  const storeName = String(pick(record, AMC_ALIASES.storeName) || '').trim();
  const serviceType = normalizeServiceType(pick(record, AMC_ALIASES.serviceType))
    || normalizeServiceType(defaultServiceType);
  const vendorName = String(pick(record, AMC_ALIASES.vendorName) || '').trim();
  const vendorEmail = extractEmails(pick(record, AMC_ALIASES.vendorEmail)).join(', ');
  const vendorPhone = cleanPhones(pick(record, AMC_ALIASES.vendorPhone));
  return { storeCode, storeName, serviceType, vendorName, vendorEmail, vendorPhone };
}

/**
 * Parse an AMC vendor CSV.
 * @returns {{kind:'amc', rows:Array, errors:Array, warnings:Array, summary:object}}
 */
export function buildAmcImport(text, { defaultServiceType = '' } = {}) {
  const { records } = csvToRecords(text);
  const rows = [];
  const errors = [];
  const warnings = [];
  const seen = new Map();
  let duplicates = 0;
  let missingEmail = 0;

  records.forEach((record, index) => {
    const line = index + 2;
    const mapped = mapAmcRecord(record, defaultServiceType);

    if (!mapped.storeCode) {
      errors.push({ line, message: 'Missing store code' });
      return;
    }
    if (!mapped.vendorName) {
      errors.push({ line, message: 'Missing vendor name' });
      return;
    }
    if (!mapped.serviceType) {
      errors.push({ line, message: 'Missing or unknown service type (use AC AMC, Lift AMC or Pest Control AMC)' });
      return;
    }
    if (!mapped.vendorEmail) {
      missingEmail += 1;
      warnings.push({ line, message: `No valid email for ${mapped.storeCode} — row kept without email` });
    }

    const key = `${mapped.serviceType}|${mapped.storeCode}`;
    if (seen.has(key)) {
      duplicates += 1;
      const existing = rows[seen.get(key)];
      // Keep the latest row, but never let a blank cell erase a good value.
      rows[seen.get(key)] = {
        ...existing,
        ...mapped,
        storeName: mapped.storeName || existing.storeName,
        vendorEmail: mapped.vendorEmail || existing.vendorEmail,
        vendorPhone: mapped.vendorPhone || existing.vendorPhone,
      };
      return;
    }

    seen.set(key, rows.length);
    rows.push(mapped);
  });

  return {
    kind: 'amc',
    rows,
    errors,
    warnings,
    summary: {
      total: records.length,
      valid: rows.length,
      duplicates,
      missingEmail,
      skipped: errors.length,
    },
  };
}

// ── Warranty mapping ─────────────────────────────────────────────────────────

const WARRANTY_ALIASES = {
  vendorName: [
    'vendor name', 'vendorname', 'warranty vendor', 'warranty vendor name', 'brand',
    'brand name', 'manufacturer', 'manufacturer name', 'oem', 'oem name', 'vendor',
  ],
  vendorEmail: [
    'vendor email', 'vendoremail', 'warranty email', 'warranty email id', 'warranty mail id',
    'email id', 'mail id', 'email address', 'e mail', 'support email', 'email',
  ],
  vendorPhone: [
    'vendor phone', 'vendorphone', 'warranty mobile no', 'warranty phone',
    'mobile no', 'mobile number', 'contact no', 'contact number', 'contact', 'phone', 'mobile',
  ],
  aliases: ['aliases', 'alias', 'alias names', 'alternate names', 'alternate name', 'also known as'],
  source: ['source', 'source of email', 'notes', 'remarks'],
};

export function normalizeVendorKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function mapWarrantyRecord(record) {
  const vendorName = String(pick(record, WARRANTY_ALIASES.vendorName) || '').trim();
  const vendorEmail = extractEmails(pick(record, WARRANTY_ALIASES.vendorEmail)).join(', ');
  const vendorPhone = cleanPhones(pick(record, WARRANTY_ALIASES.vendorPhone));
  const aliasesRaw = String(pick(record, WARRANTY_ALIASES.aliases) || '')
    .split(/[,;|]+/)
    .map(a => a.trim())
    .filter(Boolean);
  const source = String(pick(record, WARRANTY_ALIASES.source) || 'CSV import').trim();
  return { vendorName, vendorEmail, vendorPhone, aliases: aliasesRaw, source };
}

/**
 * Parse a warranty-vendor email CSV.
 * @returns {{kind:'warranty', rows:Array, errors:Array, warnings:Array, summary:object}}
 */
export function buildWarrantyImport(text) {
  const { records } = csvToRecords(text);
  const rows = [];
  const errors = [];
  const warnings = [];
  const seen = new Map();
  let duplicates = 0;
  let missingEmail = 0;

  records.forEach((record, index) => {
    const line = index + 2;
    const mapped = mapWarrantyRecord(record);

    if (!mapped.vendorName) {
      errors.push({ line, message: 'Missing brand / vendor name' });
      return;
    }
    if (!mapped.vendorEmail) {
      missingEmail += 1;
      warnings.push({ line, message: `No valid email for ${mapped.vendorName} — brand kept without email` });
    }

    const key = normalizeVendorKey(mapped.vendorName);
    const row = {
      ...mapped,
      id: key,
      aliases: [...new Set([mapped.vendorName, ...mapped.aliases])],
    };
    if (seen.has(key)) {
      duplicates += 1;
      const existing = rows[seen.get(key)];
      rows[seen.get(key)] = {
        ...existing,
        ...row,
        vendorEmail: row.vendorEmail || existing.vendorEmail,
        vendorPhone: row.vendorPhone || existing.vendorPhone,
        aliases: [...new Set([...(existing.aliases || []), ...(row.aliases || [])])],
      };
      return;
    }

    seen.set(key, rows.length);
    rows.push(row);
  });

  return {
    kind: 'warranty',
    rows,
    errors,
    warnings,
    summary: {
      total: records.length,
      valid: rows.length,
      duplicates,
      missingEmail,
      skipped: errors.length,
    },
  };
}

export function buildVendorImport(kind, text, options = {}) {
  return kind === 'warranty'
    ? buildWarrantyImport(text)
    : buildAmcImport(text, options);
}
