import { WARRANTY_VENDORS } from '../components/CaseLogging/caseWorkflow';

// Warranty-vendor email master.
//
// The workbook has no populated AC/Lift warranty-email column, so this master is
// seeded only with addresses that already exist in the workbook OEM escalation
// matrices / Sensomatic AMC sheet. Brands without a known address stay blank
// until an admin adds one from the Warranty Vendor Emails page.
//
// Changes are saved to vmm_warranty_vendors when that table/API is available,
// and mirrored to localStorage so the CRM remains usable before the migration
// is applied. Routing always prefers the master over the generic OEM matrix.

export const WARRANTY_MASTER_STORAGE_KEY = 'vmm_warranty_vendor_master';

// SQL rows are cached in memory so synchronous routing (resolveVendorEmail,
// getWarrantyVendorEmail) can use them without an async call in the send path.
let remoteRows = [];

const SEED = [
  {
    vendorName: 'Adtech',
    vendorEmail: 'ajay@adtechindia.in, reji@adtechindia.in',
    vendorPhone: '9650706661, 9895714127',
    source: 'Sensomatic AMC list',
    aliases: ['adtech', 'sensormatic'],
  },
  {
    vendorName: 'Blue Star',
    vendorEmail: 'nadhelpdesk@bluestarindia.com',
    vendorPhone: '1800 209 1144 / 1860 266 6666',
    source: 'Blue Star escalation matrix',
    aliases: ['bluestar'],
  },
  {
    vendorName: 'Carrier',
    vendorEmail: 'customersupport@carrier.com',
    vendorPhone: '1800-3000-3545, 1800-1021-421',
    source: 'AC AMC list',
    aliases: ['carrier'],
  },
  {
    vendorName: 'Cummins',
    vendorEmail: 'meghana.borulkar@cummins.com',
    vendorPhone: '',
    source: 'OEM escalation matrix',
    aliases: ['cummins'],
  },
  {
    vendorName: 'Fuji Electric',
    vendorEmail: 'support.fei@fujielectric.com',
    vendorPhone: '078-1000-9955',
    source: 'Fuji Electric escalation matrix',
    aliases: ['fujielectric', 'fujitech'],
  },
  {
    vendorName: 'Hitachi',
    vendorEmail: 'corporateserve@jci-hitachi.com',
    vendorPhone: '07947563202',
    source: 'JCI Hitachi escalation matrix',
    aliases: ['jcihitachi', 'johnson', 'johnsoncontrols'],
  },
  {
    vendorName: 'Hublit',
    vendorEmail: 'customer.care@hublit.com',
    vendorPhone: '9289426248',
    source: 'All LED vendor escalation matrix',
    aliases: ['hublit'],
  },
  {
    vendorName: 'Kirloskar',
    vendorEmail: 'ashish.pandey@kirloskar.com',
    vendorPhone: '',
    source: 'OEM escalation matrix',
    aliases: ['kirloskar'],
  },
  {
    vendorName: 'KONE',
    vendorEmail: 'rupesh.sanodiya@kone.com',
    vendorPhone: '18001081234 / 18004254254',
    source: 'KONE escalation matrix',
    aliases: ['kone'],
  },
  {
    vendorName: 'Krykard Atandra',
    vendorEmail: 'customer.support@atandra.in',
    vendorPhone: '+91 9025107000',
    source: 'KRYKARD / Atandra escalation matrix',
    aliases: ['atandra', 'krykard'],
  },
  {
    vendorName: 'Renesola',
    vendorEmail: 'varun.kumar@renesolaindia.com',
    vendorPhone: '8130467555',
    source: 'All LED vendor escalation matrix',
    aliases: ['renesola'],
  },
  {
    vendorName: 'Surya',
    vendorEmail: 'info.eopl@theladdagroup.com',
    vendorPhone: '9968862355',
    source: 'All LED vendor escalation matrix',
    aliases: ['surya'],
  },
];

export const WARRANTY_VENDOR_SEED = SEED;

function norm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function canonicalName(value) {
  return norm(value) || 'unknown';
}

function emptyOverrides() {
  return {};
}

function readOverrides() {
  if (typeof window === 'undefined' || !window.localStorage) return emptyOverrides();
  try {
    const parsed = JSON.parse(window.localStorage.getItem(WARRANTY_MASTER_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return emptyOverrides();
  }
}

function writeOverrides(overrides) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(WARRANTY_MASTER_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Browser storage can be unavailable in private mode — SQL remains the
    // shared source when it is configured.
  }
}

function seedRows() {
  const byKey = new Map();
  for (const row of SEED) {
    const key = canonicalName(row.vendorName);
    byKey.set(key, {
      ...row,
      id: key,
      aliases: [...new Set([row.vendorName, ...(row.aliases || [])])],
      seeded: true,
    });
  }

  // Keep every brand from the New Case warranty selector visible so an admin can
  // fill the missing addresses from one screen instead of hunting for names.
  for (const name of WARRANTY_VENDORS) {
    const key = canonicalName(name);
    if (!byKey.has(key)) {
      byKey.set(key, {
        id: key,
        vendorName: name,
        vendorEmail: '',
        vendorPhone: '',
        source: 'Warranty vendor master',
        aliases: [name],
        seeded: true,
      });
    }
  }
  return byKey;
}

/** Replace the in-memory SQL cache used by synchronous routing helpers. */
export function setWarrantyVendorRemoteRows(rows = []) {
  remoteRows = Array.isArray(rows) ? rows.filter(row => row?.vendorName) : [];
}

/** Add or replace one SQL row after a successful save/import. */
export function upsertWarrantyVendorRemoteRow(row) {
  if (!row?.vendorName) return;
  const key = canonicalName(row.vendorName);
  const existing = remoteRows.find(item => canonicalName(item.vendorName) === key);
  const merged = {
    ...existing,
    ...row,
    vendorName: row.vendorName || existing?.vendorName || '',
    aliases: [...new Set([
      ...(existing?.aliases || []),
      row.vendorName,
      ...(row.aliases || []),
    ])],
  };
  remoteRows = existing
    ? remoteRows.map(item => (canonicalName(item.vendorName) === key ? merged : item))
    : [...remoteRows, merged];
}

/** Drop a browser override once the same row has been saved to SQL. */
export function clearWarrantyVendorLocal(vendorName) {
  const key = canonicalName(vendorName);
  const overrides = readOverrides();
  if (!overrides[key]) return;
  delete overrides[key];
  writeOverrides(overrides);
}

/**
 * Merge seeded rows, SQL rows and browser overrides into one editable list.
 * Precedence: browser override → SQL row → workbook seed.
 */
export function buildWarrantyMaster(rows = remoteRows) {
  const byKey = seedRows();

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.vendorName) continue;
    const key = canonicalName(row.vendorName);
    const current = byKey.get(key) || {};
    byKey.set(key, {
      ...current,
      ...row,
      id: row.id || key,
      vendorName: row.vendorName || current.vendorName || '',
      vendorEmail: row.vendorEmail || '',
      vendorPhone: row.vendorPhone || '',
      source: row.source || current.source || 'SQL warranty master',
      aliases: [...new Set([
        ...(current.aliases || []),
        row.vendorName,
        ...(row.aliases || []),
      ])],
      seeded: !!current.seeded,
      fromSql: true,
    });
  }

  const overrides = readOverrides();
  for (const [key, override] of Object.entries(overrides)) {
    if (!override || !override.vendorName) continue;
    const current = byKey.get(key) || {};
    byKey.set(key, {
      ...current,
      ...override,
      id: override.id || current.id || key,
      vendorName: override.vendorName || current.vendorName || '',
      vendorEmail: override.vendorEmail || '',
      vendorPhone: override.vendorPhone || '',
      source: override.source || current.source || 'Local override',
      aliases: [...new Set([...(current.aliases || []), override.vendorName, ...(override.aliases || [])])],
      seeded: !!current.seeded,
      localOverride: true,
    });
  }

  return [...byKey.values()]
    .sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

export function saveWarrantyVendorLocal(row) {
  if (!row?.vendorName) return;
  const key = canonicalName(row.vendorName);
  const overrides = readOverrides();
  overrides[key] = {
    id: row.id || key,
    vendorName: row.vendorName,
    vendorEmail: row.vendorEmail || '',
    vendorPhone: row.vendorPhone || '',
    source: row.source || 'Local override',
    aliases: row.aliases || [row.vendorName],
  };
  writeOverrides(overrides);
}

export function importWarrantyVendorsLocal(rows = []) {
  const overrides = readOverrides();
  const currentByKey = new Map(
    buildWarrantyMaster().map(row => [canonicalName(row.vendorName), row])
  );
  for (const row of rows) {
    if (!row?.vendorName) continue;
    const key = canonicalName(row.vendorName);
    const existing = overrides[key] || {};
    const current = currentByKey.get(key) || {};
    overrides[key] = {
      id: row.id || existing.id || current.id || key,
      vendorName: row.vendorName,
      // A blank CSV cell must not erase an address that is already on file.
      vendorEmail: row.vendorEmail || existing.vendorEmail || current.vendorEmail || '',
      vendorPhone: row.vendorPhone || existing.vendorPhone || current.vendorPhone || '',
      source: row.source || existing.source || current.source || 'CSV import',
      aliases: [...new Set([
        ...(current.aliases || []),
        ...(existing.aliases || []),
        ...(row.aliases || []),
        row.vendorName,
      ])],
    };
  }
  writeOverrides(overrides);
}

/** Find the best warranty-master entry for a brand / vendor name. */
export function findWarrantyVendor(vendorName) {
  const wanted = norm(vendorName);
  if (!wanted) return null;

  const rows = buildWarrantyMaster();
  const exact = rows.find(row => {
    const names = [row.vendorName, ...(row.aliases || [])].map(norm).filter(Boolean);
    return names.includes(wanted);
  });
  if (exact) return exact;

  // Fuzzy match covers sheet spellings such as "CARRIER AIRCONDITIONING" or
  // "KRYCARD ATANDRA". Prefer the longest matching vendor name.
  return rows
    .filter(row => {
      const names = [row.vendorName, ...(row.aliases || [])].map(norm).filter(Boolean);
      return names.some(name => name.length >= 3 && (wanted.includes(name) || name.includes(wanted)));
    })
    .sort((a, b) => b.vendorName.length - a.vendorName.length)[0] || null;
}

export function getWarrantyVendorEmail(vendorName) {
  const row = findWarrantyVendor(vendorName);
  return row?.vendorEmail ? String(row.vendorEmail).trim() : '';
}
