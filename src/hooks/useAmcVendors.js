import { useEffect, useState } from 'react';
import { vmm } from '../api/vmm';
import { AMC_VENDOR_ROWS } from '../data/amcVendors';

let cachedRows = null;
let cachedSource = 'local';
let inFlight = null;

const IMPORT_STORAGE_KEY = 'vmm_amc_vendor_imports';

const localRows = () => AMC_VENDOR_ROWS.map(r => ({ ...r }));

function rowId(row) {
  return row.id || `${row.serviceType}|${row.storeCode}`;
}

function readLocalImports() {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(IMPORT_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalImports(rows) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(IMPORT_STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // Storage can be unavailable in private mode — the SQL import remains the
    // shared source when the table is configured.
  }
}

function mergeLocalImports(baseRows) {
  const byId = new Map((baseRows || []).map(r => [rowId(r), { ...r }]));
  for (const row of readLocalImports()) {
    if (!row || !row.serviceType || !row.storeCode) continue;
    const id = rowId(row);
    const current = byId.get(id) || {};
    byId.set(id, {
      ...current,
      ...row,
      id,
      // A blank CSV cell must not erase a value that is already on file.
      storeName: row.storeName || current.storeName || '',
      vendorEmail: row.vendorEmail || current.vendorEmail || '',
      vendorPhone: row.vendorPhone || current.vendorPhone || '',
      imported: true,
    });
  }
  return [...byId.values()];
}

/** Keep imported rows visible when the SQL write is unavailable. */
export function addLocalAmcImports(rows) {
  const existing = new Map(readLocalImports().map(r => [rowId(r), r]));
  for (const row of rows || []) {
    const storeCode = String(row.storeCode || '').trim().toUpperCase();
    const serviceType = String(row.serviceType || '').trim();
    const vendorName = String(row.vendorName || '').trim();
    if (!storeCode || !serviceType || !vendorName) continue;
    const id = `${serviceType}|${storeCode}`;
    const current = existing.get(id) || {};
    existing.set(id, {
      ...current,
      id,
      storeCode,
      storeName: row.storeName || current.storeName || '',
      serviceType,
      vendorName,
      vendorEmail: row.vendorEmail || current.vendorEmail || '',
      vendorPhone: row.vendorPhone || current.vendorPhone || '',
    });
  }
  writeLocalImports([...existing.values()]);
}

export function clearLocalAmcImports() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try { window.localStorage.removeItem(IMPORT_STORAGE_KEY); } catch { /* ignore */ }
}

export async function loadAmcVendors(force = false) {
  if (!force && cachedRows) return { rows: cachedRows, source: cachedSource };
  if (inFlight) return inFlight;

  inFlight = vmm.getAmcVendors()
    .then(rows => {
      cachedRows = mergeLocalImports(rows);
      cachedSource = 'sql';
      return { rows: cachedRows, source: 'sql' };
    })
    .catch(() => {
      cachedRows = mergeLocalImports(localRows());
      cachedSource = 'local';
      return { rows: cachedRows, source: 'local' };
    })
    .finally(() => { inFlight = null; });

  return inFlight;
}

export function useAmcVendors() {
  const [state, setState] = useState({
    rows: cachedRows || mergeLocalImports(localRows()),
    source: cachedRows ? cachedSource : 'local',
    loading: !cachedRows,
  });

  useEffect(() => {
    let alive = true;
    loadAmcVendors().then(result => {
      if (alive) setState({ ...result, loading: false });
    });
    return () => { alive = false; };
  }, []);

  return state;
}

export async function refreshAmcVendors() {
  return loadAmcVendors(true);
}
