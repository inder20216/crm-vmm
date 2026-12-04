import { useCallback, useMemo, useState, useEffect } from 'react';
import { vmm } from '../api/vmm';
import {
  useAmcVendors, refreshAmcVendors, addLocalAmcImports,
} from '../hooks/useAmcVendors';
import { AMC_SERVICE_TYPES } from '../data/amcVendors';
import {
  buildWarrantyMaster, saveWarrantyVendorLocal, importWarrantyVendorsLocal,
  setWarrantyVendorRemoteRows, upsertWarrantyVendorRemoteRow, clearWarrantyVendorLocal,
} from '../data/warrantyVendors';
import VendorImportModal from '../components/VendorImport/VendorImportModal';
import './AmcVendors.css';

const STORAGE_KEY = 'vmm_amc_vendors_local_edits';

const TYPE_CLASS = {
  'AC AMC':           'ac',
  'Lift AMC':         'lift',
  'Pest Control AMC': 'pest',
};

const EDITABLE_FIELDS = ['storeName', 'vendorName', 'vendorEmail', 'vendorPhone'];

function localEdits() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function applyLocalEdits(rows) {
  const edits = localEdits();
  return rows.map(r => edits[r.id] ? { ...r, ...edits[r.id], edited: true } : { ...r });
}

export default function AmcVendors() {
  const { rows: fetchedRows, source: hookSource, loading } = useAmcVendors();
  const [view, setView] = useState('amc');
  const [rowsData, setRowsData] = useState(() => applyLocalEdits(fetchedRows));
  const [sourceLabel, setSourceLabel] = useState(null);
  const [activeType, setActiveType] = useState('All');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ storeName: '', vendorName: '', vendorEmail: '', vendorPhone: '' });
  const [saveErr, setSaveErr] = useState('');
  const [saving, setSaving] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importNotice, setImportNotice] = useState('');

  // Warranty vendor email master — SQL when installed, browser fallback otherwise.
  const [warrantyRows, setWarrantyRows] = useState(() => buildWarrantyMaster());
  const [warrantySource, setWarrantySource] = useState('local');
  const [warrantyLoading, setWarrantyLoading] = useState(false);
  const [warrantyQuery, setWarrantyQuery] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [editingWarrantyId, setEditingWarrantyId] = useState(null);
  const [warrantyForm, setWarrantyForm] = useState({ vendorName: '', vendorEmail: '', vendorPhone: '' });
  const [warrantyErr, setWarrantyErr] = useState('');
  const [warrantySaving, setWarrantySaving] = useState(false);

  const source = sourceLabel || hookSource;

  useEffect(() => {
    setRowsData(applyLocalEdits(fetchedRows));
  }, [fetchedRows]);

  // Keep browser-local edits only as a fallback if the SQL API is unavailable.
  useEffect(() => {
    try {
      const edits = {};
      rowsData.filter(r => r.edited).forEach(r => {
        edits[r.id] = Object.fromEntries(EDITABLE_FIELDS.map(k => [k, r[k] || '']));
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(edits));
    } catch { /* storage unavailable — edits still live for this session */ }
  }, [rowsData]);

  const loadWarranty = useCallback(async () => {
    setWarrantyLoading(true);
    try {
      const rows = await vmm.getWarrantyVendors();
      setWarrantyVendorRemoteRows(rows);
      setWarrantyRows(buildWarrantyMaster());
      setWarrantySource('sql');
    } catch {
      setWarrantyRows(buildWarrantyMaster());
      setWarrantySource('local');
    } finally {
      setWarrantyLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'warranty') loadWarranty();
  }, [view, loadWarranty]);

  const counts = useMemo(() => ({
    All: rowsData.length,
    ...Object.fromEntries(AMC_SERVICE_TYPES.map(t => [
      t, rowsData.filter(r => r.serviceType === t).length,
    ])),
  }), [rowsData]);

  const editedCount = rowsData.filter(r => r.edited).length;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rowsData
      .filter(r => activeType === 'All' || r.serviceType === activeType)
      .filter(r => !q ||
        r.storeCode.toLowerCase().includes(q) ||
        (r.storeName || '').toLowerCase().includes(q) ||
        r.vendorName.toLowerCase().includes(q) ||
        (r.vendorEmail || '').toLowerCase().includes(q))
      .sort((a, b) =>
        AMC_SERVICE_TYPES.indexOf(a.serviceType) - AMC_SERVICE_TYPES.indexOf(b.serviceType) ||
        a.storeCode.localeCompare(b.storeCode));
  }, [rowsData, activeType, query]);

  const warrantyFiltered = useMemo(() => {
    const q = warrantyQuery.trim().toLowerCase();
    return warrantyRows
      .filter(r => !onlyMissing || !r.vendorEmail)
      .filter(r => !q ||
        r.vendorName.toLowerCase().includes(q) ||
        (r.vendorEmail || '').toLowerCase().includes(q) ||
        (r.vendorPhone || '').toLowerCase().includes(q) ||
        (r.source || '').toLowerCase().includes(q));
  }, [warrantyRows, warrantyQuery, onlyMissing]);

  const warrantyMissing = warrantyRows.filter(r => !r.vendorEmail).length;
  const warrantyWithEmail = warrantyRows.length - warrantyMissing;

  const editingRow = rowsData.find(r => r.id === editingId);
  const editingWarrantyRow = warrantyRows.find(r => r.id === editingWarrantyId);

  const openEdit = (r) => {
    setEditingId(r.id);
    setForm(Object.fromEntries(EDITABLE_FIELDS.map(k => [k, r[k] || ''])));
    setSaveErr('');
  };

  const saveEdit = async () => {
    if (!form.vendorName.trim()) {
      setSaveErr('Vendor name is required.');
      return;
    }
    const payload = {
      storeCode: editingRow.storeCode,
      serviceType: editingRow.serviceType,
      ...form,
      vendorName: form.vendorName.trim(),
    };
    setSaving(true);
    setSaveErr('');
    try {
      const saved = await vmm.saveAmcVendor(payload);
      setRowsData(prev => prev.map(r => r.id === editingRow.id ? { ...saved, edited: false } : r));
      const fresh = await refreshAmcVendors();
      setSourceLabel(fresh.source);
      setEditingId(null);
    } catch (err) {
      setRowsData(prev => prev.map(r => r.id === editingRow.id
        ? { ...r, ...form, vendorName: form.vendorName.trim(), edited: true }
        : r));
      setSaveErr(`SQL save failed (${err.message}). Kept locally instead.`);
    } finally {
      setSaving(false);
    }
  };

  const resetEdits = async () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    const fresh = await refreshAmcVendors();
    setSourceLabel(fresh.source);
    setRowsData(fresh.rows.map(r => applyLocalEdits([r])[0]));
  };

  const handleAmcImport = async (importRows) => {
    try {
      const result = await vmm.importAmcVendors(importRows);
      const fresh = await refreshAmcVendors();
      setSourceLabel(fresh.source);
      setRowsData(applyLocalEdits(fresh.rows));
      setImportNotice(`Imported ${result.imported ?? importRows.length} AMC vendor row(s) to SQL.`);
    } catch (err) {
      addLocalAmcImports(importRows);
      const fresh = await refreshAmcVendors();
      setSourceLabel(fresh.source);
      setRowsData(applyLocalEdits(fresh.rows));
      setImportNotice(`SQL import unavailable (${err.message}). Saved ${importRows.length} row(s) in this browser instead.`);
    }
  };

  const openWarrantyEdit = (r) => {
    setEditingWarrantyId(r.id);
    setWarrantyForm({
      vendorName: r.vendorName,
      vendorEmail: r.vendorEmail || '',
      vendorPhone: r.vendorPhone || '',
    });
    setWarrantyErr('');
  };

  const saveWarrantyEdit = async () => {
    if (!warrantyForm.vendorName.trim()) {
      setWarrantyErr('Vendor name is required.');
      return;
    }
    const row = {
      ...editingWarrantyRow,
      ...warrantyForm,
      vendorName: warrantyForm.vendorName.trim(),
      source: editingWarrantyRow.fromSql || editingWarrantyRow.localOverride
        ? (editingWarrantyRow.source || 'Manual edit')
        : 'Manual edit',
    };
    setWarrantySaving(true);
    setWarrantyErr('');
    try {
      const saved = await vmm.saveWarrantyVendor(row);
      clearWarrantyVendorLocal(row.vendorName);
      upsertWarrantyVendorRemoteRow(saved);
      setWarrantyRows(buildWarrantyMaster());
      setWarrantySource('sql');
      setEditingWarrantyId(null);
    } catch (err) {
      saveWarrantyVendorLocal(row);
      setWarrantyRows(buildWarrantyMaster());
      setWarrantySource('local');
      setWarrantyErr(`SQL save failed (${err.message}). Saved in this browser instead.`);
    } finally {
      setWarrantySaving(false);
    }
  };

  const handleWarrantyImport = async (importRows) => {
    try {
      const result = await vmm.importWarrantyVendors(importRows);
      for (const row of importRows) clearWarrantyVendorLocal(row.vendorName);
      await loadWarranty();
      setImportNotice(`Imported ${result.imported ?? importRows.length} warranty vendor row(s) to SQL.`);
    } catch (err) {
      importWarrantyVendorsLocal(importRows);
      setWarrantyRows(buildWarrantyMaster());
      setWarrantySource('local');
      setImportNotice(`SQL import unavailable (${err.message}). Saved ${importRows.length} row(s) in this browser instead.`);
    }
  };

  return (
    <div className="avm-page">
      <div className="avm-header">
        <div>
          <h2>{view === 'amc' ? 'AMC Vendors' : 'Warranty Vendor Emails'}</h2>
          <p>
            {view === 'amc'
              ? 'Store-wise vendors — AC AMC, Lift AMC and Pest Control AMC only'
              : 'OEM / brand email master used when a complaint is logged as Under Warranty'}
          </p>
        </div>
        <div className="avm-header-right">
          <div className="avm-view-switch" role="tablist" aria-label="Vendor data view">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'amc'}
              className={view === 'amc' ? 'active' : ''}
              onClick={() => setView('amc')}
            >AMC Vendors</button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'warranty'}
              className={view === 'warranty' ? 'active' : ''}
              onClick={() => setView('warranty')}
            >Warranty Emails</button>
          </div>

          {view === 'amc' && editedCount > 0 && (
            <>
              <span className="avm-edited-count">{editedCount} local edit{editedCount > 1 ? 's' : ''}</span>
              <button type="button" className="avm-reset" onClick={resetEdits}>Reset edits</button>
            </>
          )}

          <span className={`avm-source ${(view === 'amc' ? source : warrantySource) === 'sql' ? 'live' : 'fallback'}`}>
            {(view === 'amc' ? source : warrantySource) === 'sql' ? '● Live SQL' : '● Local fallback'}
          </span>
          <span className="avm-total">
            {view === 'amc' ? `${counts.All} records` : `${warrantyWithEmail} / ${warrantyRows.length} with email`}
          </span>
          {view === 'amc' && (
            <button type="button" className="avm-import" onClick={() => setImportOpen(true)}>
              ⬆ Import CSV
            </button>
          )}
          {view === 'warranty' && (
            <button type="button" className="avm-import" onClick={() => setImportOpen(true)}>
              ⬆ Import Emails
            </button>
          )}
        </div>
      </div>

      <div className="avm-toolbar">
        {view === 'amc' ? (
          <div className="avm-tabs" role="tablist" aria-label="AMC service type">
            {['All', ...AMC_SERVICE_TYPES].map(t => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={activeType === t}
                className={`avm-tab ${activeType === t ? 'active' : ''}`}
                onClick={() => setActiveType(t)}
              >
                {t}
                <span className="avm-tab-count">{counts[t] || 0}</span>
              </button>
            ))}
          </div>
        ) : (
          <label className="avm-only-missing">
            <input
              type="checkbox"
              checked={onlyMissing}
              onChange={e => setOnlyMissing(e.target.checked)}
            />
            Show only brands missing an email
          </label>
        )}
        <input
          className="avm-search"
          type="search"
          placeholder={view === 'amc' ? 'Search store code, vendor or email…' : 'Search brand, email, phone or source…'}
          value={view === 'amc' ? query : warrantyQuery}
          onChange={e => (view === 'amc' ? setQuery(e.target.value) : setWarrantyQuery(e.target.value))}
        />
      </div>

      <div className="avm-note">
        {view === 'amc' ? (
          <>
            Source table <code>vmm_amc_vendors</code> — restricted to three approved service types.
            Showing {rows.length} of {counts.All} records.
            {loading ? ' Loading live data…' : source === 'sql'
              ? ' Edits save directly to SQL.'
              : ' SQL unavailable — showing the local fallback copy.'}
          </>
        ) : (
          <>
            Source table <code>vmm_warranty_vendors</code> — used for Under Warranty routing before the
            store AMC / OEM matrix. Showing {warrantyFiltered.length} of {warrantyRows.length} brands.
            {warrantyLoading
              ? ' Loading live data…'
              : warrantySource === 'sql'
                ? ' Edits save directly to SQL.'
                : ' SQL table unavailable — showing the seeded local master.'}
            {warrantyMissing > 0 && ` ${warrantyMissing} brand(s) still need an email.`}
          </>
        )}
      </div>

      {importNotice && (
        <div className="avm-notice">
          <span>{importNotice}</span>
          <button type="button" onClick={() => setImportNotice('')} aria-label="Dismiss">×</button>
        </div>
      )}

      {view === 'amc' ? (
        <div className="avm-card">
          {rows.length === 0 ? (
            <div className="avm-empty">
              <div className="avm-empty-icon">🏭</div>
              <strong>No AMC vendors found</strong>
              <span>
                {query || activeType !== 'All'
                  ? 'Try a different filter or search term.'
                  : 'No store-wise vendor records are configured for this service type yet.'}
              </span>
            </div>
          ) : (
            <div className="avm-table-wrap">
              <table className="avm-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Store Code</th>
                    <th>Store Name</th>
                    <th>Service Type</th>
                    <th>Vendor Name</th>
                    <th>Vendor Email</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.id} className={i % 2 ? 'avm-row-alt' : ''}>
                      <td className="avm-num">{i + 1}</td>
                      <td className="avm-code">{r.storeCode}</td>
                      <td>{r.storeName || <span className="avm-muted">—</span>}</td>
                      <td>
                        <span className={`avm-badge avm-badge-${TYPE_CLASS[r.serviceType] || 'ac'}`}>
                          {r.serviceType}
                        </span>
                      </td>
                      <td className="avm-vendor">
                        {r.vendorName || <span className="avm-muted">—</span>}
                        {r.edited && <span className="avm-edited-tag" title="Saved locally only">local edit</span>}
                        {r.imported && <span className="avm-import-tag" title="Imported in this browser">imported</span>}
                      </td>
                      <td className="avm-email">{r.vendorEmail || <span className="avm-muted">—</span>}</td>
                      <td>
                        <button type="button" className="avm-edit" onClick={() => openEdit(r)}>
                          ✎ Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="avm-card">
          {warrantyFiltered.length === 0 ? (
            <div className="avm-empty">
              <div className="avm-empty-icon">✉️</div>
              <strong>No warranty vendors found</strong>
              <span>
                {warrantyQuery || onlyMissing
                  ? 'Try a different filter or search term.'
                  : 'Import a warranty email CSV or add emails from the data seed.'}
              </span>
            </div>
          ) : (
            <div className="avm-table-wrap">
              <table className="avm-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Brand / Vendor</th>
                    <th>Warranty Email</th>
                    <th>Phone</th>
                    <th>Source</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {warrantyFiltered.map((r, i) => (
                    <tr key={r.id} className={i % 2 ? 'avm-row-alt' : ''}>
                      <td className="avm-num">{i + 1}</td>
                      <td className="avm-vendor">
                        {r.vendorName}
                        {!r.vendorEmail && <span className="avm-missing-tag">no email</span>}
                        {r.localOverride && <span className="avm-edited-tag" title="Saved in browser only">local edit</span>}
                        {r.fromSql && <span className="avm-import-tag">SQL</span>}
                      </td>
                      <td className="avm-email">{r.vendorEmail || <span className="avm-muted">—</span>}</td>
                      <td className="avm-email">{r.vendorPhone || <span className="avm-muted">—</span>}</td>
                      <td className="avm-source-cell">{r.source || <span className="avm-muted">—</span>}</td>
                      <td>
                        <button type="button" className="avm-edit" onClick={() => openWarrantyEdit(r)}>
                          ✎ Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {editingRow && (
        <div
          className="avm-modal-overlay"
          onMouseDown={e => { if (e.target === e.currentTarget) setEditingId(null); }}
        >
          <div className="avm-modal" role="dialog" aria-modal="true" aria-label="Edit AMC vendor">
            <div className="avm-modal-head">
              <div>
                <h3>Edit AMC Vendor</h3>
                <p>{editingRow.storeCode} · {editingRow.serviceType}</p>
              </div>
              <button type="button" className="avm-modal-close" onClick={() => setEditingId(null)} aria-label="Close">×</button>
            </div>
            <div className="avm-modal-body">
              <div className="avm-field">
                <label>Store code</label>
                <input value={editingRow.storeCode} disabled />
              </div>
              <div className="avm-field">
                <label>Service type</label>
                <input value={editingRow.serviceType} disabled />
              </div>
              <div className="avm-field">
                <label>Store name</label>
                <input value={form.storeName} placeholder="e.g. Uttarkashi"
                  onChange={e => setForm(f => ({ ...f, storeName: e.target.value }))} />
              </div>
              <div className="avm-field">
                <label>Vendor name <span className="avm-req">*</span></label>
                <input value={form.vendorName} placeholder="Vendor / contractor name"
                  onChange={e => setForm(f => ({ ...f, vendorName: e.target.value }))} />
              </div>
              <div className="avm-field">
                <label>Vendor email</label>
                <input type="email" value={form.vendorEmail} placeholder="name@company.com"
                  onChange={e => setForm(f => ({ ...f, vendorEmail: e.target.value }))} />
              </div>
              <div className="avm-field">
                <label>Vendor phone</label>
                <input value={form.vendorPhone} placeholder="10-digit number"
                  onChange={e => setForm(f => ({ ...f, vendorPhone: e.target.value }))} />
              </div>
              {saveErr && <p className="avm-err">{saveErr}</p>}
            </div>
            <div className="avm-modal-actions">
              <button type="button" className="avm-btn-ghost" onClick={() => setEditingId(null)}>Cancel</button>
              <button type="button" className="avm-btn-primary" onClick={saveEdit} disabled={saving}>
                {saving ? 'Saving to SQL…' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingWarrantyRow && (
        <div
          className="avm-modal-overlay"
          onMouseDown={e => { if (e.target === e.currentTarget) setEditingWarrantyId(null); }}
        >
          <div className="avm-modal" role="dialog" aria-modal="true" aria-label="Edit warranty vendor">
            <div className="avm-modal-head">
              <div>
                <h3>Edit Warranty Vendor</h3>
                <p>{editingWarrantyRow.vendorName}</p>
              </div>
              <button type="button" className="avm-modal-close" onClick={() => setEditingWarrantyId(null)} aria-label="Close">×</button>
            </div>
            <div className="avm-modal-body">
              <div className="avm-field">
                <label>Brand / vendor name</label>
                <input value={warrantyForm.vendorName} disabled />
              </div>
              <div className="avm-field">
                <label>Warranty email(s)</label>
                <input
                  value={warrantyForm.vendorEmail}
                  placeholder="support@brand.com (comma-separate for multiple)"
                  onChange={e => setWarrantyForm(f => ({ ...f, vendorEmail: e.target.value }))}
                />
              </div>
              <div className="avm-field">
                <label>Phone</label>
                <input
                  value={warrantyForm.vendorPhone}
                  placeholder="1800-000-0000"
                  onChange={e => setWarrantyForm(f => ({ ...f, vendorPhone: e.target.value }))}
                />
              </div>
              <p className="avm-hint">
                Routing uses this address only when the complaint warranty status is <strong>Under Warranty</strong>.
              </p>
              {warrantyErr && <p className="avm-err">{warrantyErr}</p>}
            </div>
            <div className="avm-modal-actions">
              <button type="button" className="avm-btn-ghost" onClick={() => setEditingWarrantyId(null)}>Cancel</button>
              <button type="button" className="avm-btn-primary" onClick={saveWarrantyEdit} disabled={warrantySaving}>
                {warrantySaving ? 'Saving to SQL…' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      <VendorImportModal
        open={importOpen}
        kind={view}
        onClose={() => setImportOpen(false)}
        onImport={view === 'amc' ? handleAmcImport : handleWarrantyImport}
      />
    </div>
  );
}
