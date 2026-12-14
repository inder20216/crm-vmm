import { useState, useEffect, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { vmm } from '../api/vmm';
import './VendorManagement.css';

const PRODUCTS      = ['All', 'AC', 'Lift', 'Pest Control', 'Sensormatic', 'Fire', 'Other'];
const CONTRACT_TYPES = ['AMC', 'Warranty', 'HO', 'Local'];
const ESCL_PRODUCTS = ['All', 'AC', 'Lift', 'Sensormatic', 'LED Light', 'Pest Control', 'Fire', 'Servo', 'Genset', 'Other'];

const EMPTY_SV = {
  id: null, store_code: '', store_name: '', state: '', region: '',
  product_type: 'AC', contract_type: 'AMC',
  vendor_name: '', vendor_email: '', vendor_contact: '', vendor_mobile: '',
  amc_start: '', amc_end: '', notes: '',
};
const EMPTY_VC = {
  id: null, vendor_name: '', product_type: 'AC', region: '', state: '', city: '',
  escalation_level: 1, contact_name: '', contact_role: '', contact_email: '',
  contact_mobile: '', contact_phone: '', notes: '',
};

const SV_COLS = [
  { key: 'store_code',    label: 'Code',     w: 70  },
  { key: 'store_name',    label: 'Store',    w: 150 },
  { key: 'state',         label: 'State',    w: 110 },
  { key: 'region',        label: 'Region',   w: 70  },
  { key: 'product_type',  label: 'Product',  w: 100 },
  { key: 'contract_type', label: 'Type',     w: 70  },
  { key: 'vendor_name',   label: 'Vendor',   w: 170 },
  { key: 'vendor_email',  label: 'Email',    w: 180 },
  { key: 'vendor_contact',label: 'Contact',  w: 100 },
  { key: 'vendor_mobile', label: 'Mobile',   w: 100 },
  { key: 'amc_start',     label: 'AMC Start',w: 85  },
  { key: 'amc_end',       label: 'AMC End',  w: 85  },
];
const SV_TEMPLATE_COLS = [
  'store_code','store_name','state','region','product_type','contract_type',
  'vendor_name','vendor_email','vendor_contact','vendor_mobile','amc_start','amc_end','notes',
];

const VC_COLS = [
  { key: 'vendor_name',      label: 'Vendor',  w: 160 },
  { key: 'product_type',     label: 'Product', w: 100 },
  { key: 'region',           label: 'Region',  w: 90  },
  { key: 'state',            label: 'State',   w: 110 },
  { key: 'escalation_level', label: 'Level',   w: 55  },
  { key: 'contact_name',     label: 'Contact', w: 140 },
  { key: 'contact_role',     label: 'Role',    w: 120 },
  { key: 'contact_email',    label: 'Email',   w: 180 },
  { key: 'contact_mobile',   label: 'Mobile',  w: 110 },
];

function fmt(d) {
  if (!d) return '';
  try { return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); }
  catch { return d; }
}
function contractBadge(ct) {
  const map = { AMC: '#d1fae5:#065f46', Warranty: '#ede9fe:#5b21b6', HO: '#fef3c7:#92400e', Local: '#f1f5f9:#334155' };
  const [bg, fg] = (map[ct] || '#f1f5f9:#334155').split(':');
  return <span style={{ background: bg, color: fg, borderRadius: 4, padding: '2px 7px', fontSize: 11, fontWeight: 700 }}>{ct}</span>;
}
function levelBadge(l) {
  const cols = ['#e0f2fe:#0369a1','#d1fae5:#065f46','#fef3c7:#92400e','#fee2e2:#991b1b','#f3e8ff:#6b21a8'];
  const [bg, fg] = (cols[+l] || cols[1]).split(':');
  const lbl = +l === 0 ? 'Central' : `L${l}`;
  return <span style={{ background: bg, color: fg, borderRadius: 4, padding: '2px 7px', fontSize: 11, fontWeight: 700 }}>{lbl}</span>;
}

// ─── Store Vendors tab ───────────────────────────────────────────────────────
function StoreVendors() {
  const [rows, setRows]           = useState([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState('');
  const [tab, setTab]             = useState('All');
  const [search, setSearch]       = useState('');
  const [contract, setContract]   = useState('');
  const [stateF, setStateF]       = useState('');
  const [modal, setModal]         = useState(null);
  const [saving, setSaving]       = useState(false);
  const [deleting, setDeleting]   = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importRows, setImportRows] = useState([]);
  const [importErr, setImportErr]   = useState('');
  const [importing, setImporting]   = useState(false);
  const [importResult, setImportResult] = useState(null);
  const fileRef = useRef();

  // Bulk selection
  const [selected, setSelected]   = useState(new Set());
  const [bulkModal, setBulkModal] = useState(false);
  const [bulkField, setBulkField] = useState('contract_type');
  const [bulkValue, setBulkValue] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(''); setSelected(new Set());
    try {
      const params = {};
      if (tab !== 'All') params.product  = tab;
      if (contract)      params.contract = contract;
      if (stateF)        params.state    = stateF;
      if (search)        params.search   = search;
      const res = await vmm.svList(params);
      setRows(res.rows || []);
    } catch { setError('Failed to load vendor data'); }
    setLoading(false);
  }, [tab, contract, stateF, search]);

  useEffect(() => { load(); }, [load]);

  const allStates = [...new Set(rows.map(r => r.state).filter(Boolean))].sort();
  const allChecked = rows.length > 0 && selected.size === rows.length;
  const someChecked = selected.size > 0 && selected.size < rows.length;

  function toggleRow(id) {
    setSelected(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
  }
  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(rows.map(r => r.id)));
  }

  async function handleSave() {
    if (!modal.vendor_name.trim()) return;
    setSaving(true);
    try { await vmm.svSave(modal); setModal(null); load(); } catch { /* ignore */ }
    setSaving(false);
  }

  async function handleDelete(id) {
    setDeleting(id);
    try { await vmm.svDelete(id); load(); } catch { /* ignore */ }
    setDeleting(null);
  }

  async function handleBulkDelete() {
    if (!selected.size) return;
    if (!window.confirm(`Delete ${selected.size} selected entries?`)) return;
    setBulkSaving(true);
    for (const id of selected) {
      try { await vmm.svDelete(id); } catch { /* ignore */ }
    }
    setBulkSaving(false);
    setBulkModal(false);
    load();
  }

  async function handleBulkEdit() {
    if (!selected.size || !bulkValue.trim()) return;
    setBulkSaving(true);
    for (const id of selected) {
      const row = rows.find(r => r.id === id);
      if (!row) continue;
      try { await vmm.svSave({ ...row, [bulkField]: bulkValue }); } catch { /* ignore */ }
    }
    setBulkSaving(false);
    setBulkModal(false);
    load();
  }

  function handleFile(e) {
    const file = e.target.files[0]; if (!file) return;
    setImportErr(''); setImportRows([]);
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const wb = XLSX.read(ev.target.result, { type: 'array', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json(ws, { defval: '' });
        const norm = data.map(row => {
          const out = {};
          Object.entries(row).forEach(([k, v]) => {
            out[k.trim().toLowerCase().replace(/\s+/g, '_')] = typeof v === 'object' && v instanceof Date
              ? v.toISOString().slice(0, 10) : String(v ?? '').trim();
          });
          return out;
        }).filter(r => r.vendor_name || r.vendorname || r.amc_vendor_name);
        const mapped = norm.map(r => ({
          store_code:    r.store_code    || r.storecode    || r.code        || r.st_cd    || '',
          store_name:    r.store_name    || r.storename    || r.store       || r.name     || '',
          state:         r.state         || r.statename    || '',
          region:        r.region        || r.new_region   || '',
          product_type:  r.product_type  || r.product      || '',
          contract_type: r.contract_type || r.type         || 'AMC',
          vendor_name:   r.vendor_name   || r.vendorname   || r.amc_vendor_name || r.pest_vendor || '',
          vendor_email:  r.vendor_email  || r.amc_vendor_mail_id || r.email_id || r.email || '',
          vendor_contact:r.vendor_contact|| r.contact_name || r.amc_contact_person_name || '',
          vendor_mobile: r.vendor_mobile || r.mobile       || r.amc_mobile_no || r.contact_no || '',
          amc_start:     r.amc_start     || r.amc_start    || '',
          amc_end:       r.amc_end       || r.amc_end      || '',
          notes:         r.notes         || '',
        })).filter(r => r.vendor_name);
        if (!mapped.length) { setImportErr('No valid rows found. Check vendor_name column exists.'); return; }
        setImportRows(mapped);
      } catch { setImportErr('Could not read file. Use .xlsx or .csv format.'); }
    };
    reader.readAsArrayBuffer(file);
  }

  async function handleImport() {
    if (!importRows.length) return;
    setImporting(true); setImportResult(null);
    try {
      const res = await vmm.svImport(importRows);
      setImportResult(res); setImportRows([]);
      if (fileRef.current) fileRef.current.value = '';
      load();
    } catch { setImportErr('Import failed. Please try again.'); }
    setImporting(false);
  }

  function handleExport() {
    const data = rows.map(r => SV_TEMPLATE_COLS.reduce((o, k) => { o[k] = r[k] || ''; return o; }, {}));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Vendors');
    XLSX.writeFile(wb, `vmm_vendors_${tab.replace(/ /g,'_')}_${new Date().toISOString().slice(0,10)}.xlsx`);
  }

  function handleTemplate() {
    const example = [{
      store_code:'HA04', store_name:'KARIMNAGAR', state:'TELANGANA', region:'XR10-B',
      product_type:'AC', contract_type:'AMC',
      vendor_name:'DEVI AIRCONDITIONING SOLUTIONS', vendor_email:'vendor@example.com',
      vendor_contact:'Rakesh', vendor_mobile:'9876543210',
      amc_start:'2024-04-01', amc_end:'2025-03-31', notes:'',
    }];
    const ws = XLSX.utils.json_to_sheet(example);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Vendors');
    XLSX.writeFile(wb, 'vmm_vendor_import_template.xlsx');
  }

  const BULK_FIELDS = [
    { key: 'contract_type', label: 'Contract Type' },
    { key: 'product_type',  label: 'Product Type'  },
    { key: 'vendor_name',   label: 'Vendor Name'   },
    { key: 'vendor_email',  label: 'Vendor Email'  },
    { key: 'vendor_mobile', label: 'Vendor Mobile' },
    { key: 'region',        label: 'Region'        },
    { key: 'state',         label: 'State'         },
  ];

  return (
    <>
      <div className="vm-header">
        <div>
          <h1 className="vm-title">Store Vendor Master</h1>
          <p className="vm-sub">Store-wise vendor list — AC, Lift, Pest Control, Sensormatic, Fire & more</p>
        </div>
        <div className="vm-header-actions">
          <button className="vm-btn vm-btn-outline" onClick={handleTemplate}>⬇ Template</button>
          <button className="vm-btn vm-btn-outline" onClick={handleExport} disabled={!rows.length}>⬇ Export</button>
          <button className="vm-btn vm-btn-import" onClick={() => { setImportOpen(true); setImportResult(null); setImportErr(''); setImportRows([]); }}>📤 Import</button>
          <button className="vm-btn vm-btn-primary" onClick={() => setModal({ ...EMPTY_SV })}>+ Add</button>
        </div>
      </div>

      <div className="vm-tabs">
        {PRODUCTS.map(p => (
          <button key={p} className={`vm-tab ${tab === p ? 'active' : ''}`} onClick={() => setTab(p)}>{p}</button>
        ))}
      </div>

      <div className="vm-filters">
        <input className="vm-search" placeholder="Search store, vendor, state…" value={search} onChange={e => setSearch(e.target.value)} />
        <select className="vm-select" value={contract} onChange={e => setContract(e.target.value)}>
          <option value="">All Contract Types</option>
          {CONTRACT_TYPES.map(c => <option key={c}>{c}</option>)}
        </select>
        <select className="vm-select" value={stateF} onChange={e => setStateF(e.target.value)}>
          <option value="">All States</option>
          {allStates.map(s => <option key={s}>{s}</option>)}
        </select>
        <span className="vm-count">{loading ? '…' : `${rows.length} records`}</span>
      </div>

      {/* Bulk action bar */}
      {selected.size > 0 && (
        <div className="vm-bulk-bar">
          <span><strong>{selected.size}</strong> selected</span>
          <button className="vm-btn vm-btn-outline" style={{ padding: '5px 12px', fontSize: 12 }}
            onClick={() => { setBulkField('contract_type'); setBulkValue(''); setBulkModal(true); }}>
            ✏ Bulk Edit
          </button>
          <button className="vm-btn" style={{ padding: '5px 12px', fontSize: 12, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5' }}
            onClick={handleBulkDelete} disabled={bulkSaving}>
            {bulkSaving ? '…' : '🗑 Bulk Delete'}
          </button>
          <button className="vm-btn vm-btn-outline" style={{ padding: '5px 12px', fontSize: 12 }}
            onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      {error && <div className="vm-error">{error}</div>}

      <div className="vm-table-wrap">
        <table className="vm-table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input type="checkbox" checked={allChecked} ref={el => { if (el) el.indeterminate = someChecked; }}
                  onChange={toggleAll} />
              </th>
              {SV_COLS.map(c => <th key={c.key} style={{ minWidth: c.w }}>{c.label}</th>)}
              <th style={{ minWidth: 80 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading
              ? <tr><td colSpan={SV_COLS.length + 2} className="vm-loading">Loading…</td></tr>
              : rows.length === 0
                ? <tr><td colSpan={SV_COLS.length + 2} className="vm-empty">No records found.</td></tr>
                : rows.map(row => (
                  <tr key={row.id} className={selected.has(row.id) ? 'vm-row-selected' : ''}>
                    <td><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleRow(row.id)} /></td>
                    <td><code>{row.store_code || '—'}</code></td>
                    <td>{row.store_name || '—'}</td>
                    <td>{row.state || '—'}</td>
                    <td>{row.region || '—'}</td>
                    <td><span className="vm-prod">{row.product_type}</span></td>
                    <td>{contractBadge(row.contract_type)}</td>
                    <td className="vm-vendor-name">{row.vendor_name}</td>
                    <td className="vm-email">{row.vendor_email
                      ? row.vendor_email.split(',').map((e, i) => <span key={i} className="vm-email-chip" title={e.trim()}>{e.trim()}</span>)
                      : '—'}</td>
                    <td>{row.vendor_contact || '—'}</td>
                    <td>{row.vendor_mobile || '—'}</td>
                    <td>{fmt(row.amc_start)}</td>
                    <td>{fmt(row.amc_end)}</td>
                    <td>
                      <div className="vm-row-actions">
                        <button className="vm-act-edit" onClick={() => setModal({ ...row })}>Edit</button>
                        <button className="vm-act-del" disabled={deleting === row.id}
                          onClick={() => { if (window.confirm(`Delete ${row.store_code || row.state} — ${row.vendor_name}?`)) handleDelete(row.id); }}>
                          {deleting === row.id ? '…' : 'Del'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
            }
          </tbody>
        </table>
      </div>

      {/* Add/Edit Modal */}
      {modal && (
        <div className="vm-modal-bg" onClick={e => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="vm-modal">
            <div className="vm-modal-header">
              <h2>{modal.id ? 'Edit Vendor Entry' : 'Add Vendor Entry'}</h2>
              <button className="vm-modal-close" onClick={() => setModal(null)}>×</button>
            </div>
            <div className="vm-modal-body">
              <div className="vm-form-grid">
                <label>Product Type *
                  <select value={modal.product_type} onChange={e => setModal(m => ({ ...m, product_type: e.target.value }))}>
                    {['AC','Lift','Pest Control','Sensormatic','Fire','Escalator','Genset','LED Light','Servo','Other'].map(p => <option key={p}>{p}</option>)}
                  </select>
                </label>
                <label>Contract Type *
                  <select value={modal.contract_type} onChange={e => setModal(m => ({ ...m, contract_type: e.target.value }))}>
                    {CONTRACT_TYPES.map(c => <option key={c}>{c}</option>)}
                  </select>
                </label>
                <label>Store Code
                  <input value={modal.store_code} onChange={e => setModal(m => ({ ...m, store_code: e.target.value.toUpperCase() }))} placeholder="e.g. HA04" />
                </label>
                <label>Store Name
                  <input value={modal.store_name} onChange={e => setModal(m => ({ ...m, store_name: e.target.value }))} placeholder="e.g. KARIMNAGAR" />
                </label>
                <label>State
                  <input value={modal.state} onChange={e => setModal(m => ({ ...m, state: e.target.value }))} placeholder="e.g. TELANGANA" />
                </label>
                <label>Region
                  <input value={modal.region} onChange={e => setModal(m => ({ ...m, region: e.target.value }))} placeholder="e.g. XR10-B" />
                </label>
                <label className="vm-full">Vendor Name *
                  <input value={modal.vendor_name} onChange={e => setModal(m => ({ ...m, vendor_name: e.target.value }))} placeholder="Vendor company name" />
                </label>
                <label className="vm-full">Vendor Email(s)
                  <input value={modal.vendor_email} onChange={e => setModal(m => ({ ...m, vendor_email: e.target.value }))} placeholder="email@vendor.com, email2@vendor.com" />
                </label>
                <label>Contact Person
                  <input value={modal.vendor_contact} onChange={e => setModal(m => ({ ...m, vendor_contact: e.target.value }))} placeholder="Name" />
                </label>
                <label>Mobile
                  <input value={modal.vendor_mobile} onChange={e => setModal(m => ({ ...m, vendor_mobile: e.target.value }))} placeholder="98XXXXXXXX" />
                </label>
                <label>AMC Start
                  <input type="date" value={modal.amc_start ? modal.amc_start.slice(0,10) : ''} onChange={e => setModal(m => ({ ...m, amc_start: e.target.value }))} />
                </label>
                <label>AMC End
                  <input type="date" value={modal.amc_end ? modal.amc_end.slice(0,10) : ''} onChange={e => setModal(m => ({ ...m, amc_end: e.target.value }))} />
                </label>
                <label className="vm-full">Notes
                  <input value={modal.notes} onChange={e => setModal(m => ({ ...m, notes: e.target.value }))} placeholder="Optional notes" />
                </label>
              </div>
            </div>
            <div className="vm-modal-footer">
              <button className="vm-btn vm-btn-outline" onClick={() => setModal(null)}>Cancel</button>
              <button className="vm-btn vm-btn-primary" disabled={saving || !modal.vendor_name.trim()} onClick={handleSave}>
                {saving ? 'Saving…' : modal.id ? 'Save Changes' : 'Add Entry'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Edit Modal */}
      {bulkModal && (
        <div className="vm-modal-bg" onClick={e => { if (e.target === e.currentTarget) setBulkModal(false); }}>
          <div className="vm-modal" style={{ maxWidth: 460 }}>
            <div className="vm-modal-header">
              <h2>Bulk Edit — {selected.size} rows</h2>
              <button className="vm-modal-close" onClick={() => setBulkModal(false)}>×</button>
            </div>
            <div className="vm-modal-body">
              <div className="vm-form-grid">
                <label className="vm-full">Field to update
                  <select value={bulkField} onChange={e => { setBulkField(e.target.value); setBulkValue(''); }}>
                    {BULK_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                  </select>
                </label>
                <label className="vm-full">New value
                  {bulkField === 'contract_type'
                    ? <select value={bulkValue} onChange={e => setBulkValue(e.target.value)}>
                        <option value="">— select —</option>
                        {CONTRACT_TYPES.map(c => <option key={c}>{c}</option>)}
                      </select>
                    : bulkField === 'product_type'
                      ? <select value={bulkValue} onChange={e => setBulkValue(e.target.value)}>
                          <option value="">— select —</option>
                          {['AC','Lift','Pest Control','Sensormatic','Fire','Escalator','Genset','LED Light','Servo','Other'].map(p => <option key={p}>{p}</option>)}
                        </select>
                      : <input value={bulkValue} onChange={e => setBulkValue(e.target.value)} placeholder={`New ${BULK_FIELDS.find(f=>f.key===bulkField)?.label}`} />
                  }
                </label>
              </div>
              <p style={{ fontSize: 12, color: '#64748b', marginTop: 10 }}>
                This will update <strong>{bulkField}</strong> to the new value for all {selected.size} selected rows.
              </p>
            </div>
            <div className="vm-modal-footer">
              <button className="vm-btn vm-btn-outline" onClick={() => setBulkModal(false)}>Cancel</button>
              <button className="vm-btn vm-btn-primary" disabled={bulkSaving || !bulkValue.trim()} onClick={handleBulkEdit}>
                {bulkSaving ? 'Applying…' : `Apply to ${selected.size} rows`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {importOpen && (
        <div className="vm-modal-bg" onClick={e => { if (e.target === e.currentTarget) setImportOpen(false); }}>
          <div className="vm-modal vm-modal-wide">
            <div className="vm-modal-header">
              <h2>Import from Excel</h2>
              <button className="vm-modal-close" onClick={() => setImportOpen(false)}>×</button>
            </div>
            <div className="vm-modal-body">
              <div className="vm-import-info">
                <p>Upload an <strong>.xlsx</strong> file. Required column: <code>vendor_name</code>. Variants like <code>AMC Vendor Name</code>, <code>Pest Vendor</code>, <code>Email ID</code> are recognised.</p>
                <p>Existing records (matched by store + product + contract type) will be <strong>updated</strong>; new ones inserted.</p>
              </div>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="vm-file-input" />
              {importErr && <p className="vm-import-err">{importErr}</p>}
              {importRows.length > 0 && (
                <div className="vm-import-preview">
                  <p><strong>{importRows.length} rows ready</strong> — first 5 shown:</p>
                  <div className="vm-table-wrap" style={{ maxHeight: 180 }}>
                    <table className="vm-table vm-table-sm">
                      <thead><tr><th>Store</th><th>Product</th><th>Type</th><th>Vendor</th><th>Email</th></tr></thead>
                      <tbody>
                        {importRows.slice(0, 5).map((r, i) => (
                          <tr key={i}>
                            <td>{r.store_code || '—'}</td><td>{r.product_type || '—'}</td>
                            <td>{r.contract_type || '—'}</td><td>{r.vendor_name}</td>
                            <td className="vm-email">{r.vendor_email || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {importResult && (
                <div className="vm-import-result">
                  ✓ Import complete — <strong>{importResult.inserted}</strong> added, <strong>{importResult.updated}</strong> updated, <strong>{importResult.skipped}</strong> skipped
                </div>
              )}
            </div>
            <div className="vm-modal-footer">
              <button className="vm-btn vm-btn-outline" onClick={() => setImportOpen(false)}>Close</button>
              <button className="vm-btn vm-btn-primary" disabled={importing || !importRows.length} onClick={handleImport}>
                {importing ? 'Importing…' : `Import ${importRows.length} Rows`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ─── Escalation Contacts tab ─────────────────────────────────────────────────
function EscalationContacts() {
  const [rows, setRows]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  const [prodTab, setProdTab] = useState('All');
  const [search, setSearch]   = useState('');
  const [levelF, setLevelF]   = useState('');
  const [modal, setModal]     = useState(null);
  const [saving, setSaving]   = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importRows, setImportRows] = useState([]);
  const [importErr, setImportErr]   = useState('');
  const [importing, setImporting]   = useState(false);
  const [importResult, setImportResult] = useState(null);
  const fileRef = useRef();

  // Bulk selection
  const [selected, setSelected]   = useState(new Set());
  const allChecked = rows.length > 0 && selected.size === rows.length;
  const someChecked = selected.size > 0 && selected.size < rows.length;

  const load = useCallback(async () => {
    setLoading(true); setError(''); setSelected(new Set());
    try {
      const params = {};
      if (prodTab !== 'All') params.product = prodTab;
      if (levelF)            params.level   = levelF;
      if (search)            params.search  = search;
      const res = await vmm.vcList(params);
      setRows(res.rows || []);
    } catch { setError('Failed to load escalation contacts'); }
    setLoading(false);
  }, [prodTab, levelF, search]);

  useEffect(() => { load(); }, [load]);

  function toggleRow(id) {
    setSelected(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
  }
  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(rows.map(r => r.id)));
  }

  async function handleSave() {
    if (!modal.vendor_name.trim() || !modal.product_type.trim()) return;
    setSaving(true);
    try { await vmm.vcSave(modal); setModal(null); load(); } catch { /* ignore */ }
    setSaving(false);
  }

  async function handleDelete(id) {
    setDeleting(id);
    try { await vmm.vcDelete(id); load(); } catch { /* ignore */ }
    setDeleting(null);
  }

  async function handleBulkDelete() {
    if (!selected.size) return;
    if (!window.confirm(`Delete ${selected.size} selected contacts?`)) return;
    for (const id of selected) { try { await vmm.vcDelete(id); } catch { /* ignore */ } }
    load();
  }

  function handleFile(e) {
    const file = e.target.files[0]; if (!file) return;
    setImportErr(''); setImportRows([]);
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const wb = XLSX.read(ev.target.result, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json(ws, { defval: '' });
        const norm = data.map(row => {
          const out = {};
          Object.entries(row).forEach(([k, v]) => {
            out[k.trim().toLowerCase().replace(/[\s/]+/g, '_')] = String(v ?? '').trim();
          });
          return out;
        });
        const mapped = norm.map(r => ({
          vendor_name:      r.vendor_name   || r.vendor        || '',
          product_type:     r.product_type  || r.product       || '',
          region:           r.region        || '',
          state:            r.state         || '',
          city:             r.city          || '',
          escalation_level: r.escalation_level || r.level      || '1',
          contact_name:     r.contact_name  || r.name          || r.spoc || '',
          contact_role:     r.contact_role  || r.role          || r.designation || '',
          contact_email:    r.contact_email || r.email         || '',
          contact_mobile:   r.contact_mobile|| r.mobile        || '',
          contact_phone:    r.contact_phone || r.phone         || '',
          notes:            r.notes         || '',
        })).filter(r => r.vendor_name);
        if (!mapped.length) { setImportErr('No valid rows found. Check vendor_name column.'); return; }
        setImportRows(mapped);
      } catch { setImportErr('Could not read file.'); }
    };
    reader.readAsArrayBuffer(file);
  }

  async function handleImport() {
    if (!importRows.length) return;
    setImporting(true); setImportResult(null);
    try {
      const res = await vmm.vcImport(importRows);
      setImportResult(res); setImportRows([]);
      if (fileRef.current) fileRef.current.value = '';
      load();
    } catch { setImportErr('Import failed.'); }
    setImporting(false);
  }

  function handleExport() {
    const cols = ['vendor_name','product_type','region','state','city','escalation_level',
                  'contact_name','contact_role','contact_email','contact_mobile','contact_phone','notes'];
    const data = rows.map(r => cols.reduce((o, k) => { o[k] = r[k] || ''; return o; }, {}));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Escalation Contacts');
    XLSX.writeFile(wb, `vmm_escalation_contacts_${new Date().toISOString().slice(0,10)}.xlsx`);
  }

  const allVendors = [...new Set(rows.map(r => r.vendor_name).filter(Boolean))].sort();

  return (
    <>
      <div className="vm-header">
        <div>
          <h1 className="vm-title">Escalation Contact Matrix</h1>
          <p className="vm-sub">Vendor escalation contacts by region/state and level (L1→L4)</p>
        </div>
        <div className="vm-header-actions">
          <button className="vm-btn vm-btn-outline" onClick={handleExport} disabled={!rows.length}>⬇ Export</button>
          <button className="vm-btn vm-btn-import" onClick={() => { setImportOpen(true); setImportResult(null); setImportErr(''); setImportRows([]); }}>📤 Import</button>
          <button className="vm-btn vm-btn-primary" onClick={() => setModal({ ...EMPTY_VC })}>+ Add</button>
        </div>
      </div>

      <div className="vm-tabs">
        {ESCL_PRODUCTS.map(p => (
          <button key={p} className={`vm-tab ${prodTab === p ? 'active' : ''}`} onClick={() => setProdTab(p)}>{p}</button>
        ))}
      </div>

      <div className="vm-filters">
        <input className="vm-search" placeholder="Search vendor, contact, region, state…" value={search} onChange={e => setSearch(e.target.value)} />
        <select className="vm-select" value={levelF} onChange={e => setLevelF(e.target.value)}>
          <option value="">All Levels</option>
          <option value="0">Central/Helpdesk</option>
          <option value="1">L1</option>
          <option value="2">L2</option>
          <option value="3">L3</option>
          <option value="4">L4</option>
        </select>
        <span className="vm-count">{loading ? '…' : `${rows.length} contacts`}</span>
      </div>

      {selected.size > 0 && (
        <div className="vm-bulk-bar">
          <span><strong>{selected.size}</strong> selected</span>
          <button className="vm-btn" style={{ padding: '5px 12px', fontSize: 12, background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5' }}
            onClick={handleBulkDelete}>🗑 Bulk Delete</button>
          <button className="vm-btn vm-btn-outline" style={{ padding: '5px 12px', fontSize: 12 }}
            onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      {error && <div className="vm-error">{error}</div>}

      <div className="vm-table-wrap">
        <table className="vm-table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input type="checkbox" checked={allChecked} ref={el => { if (el) el.indeterminate = someChecked; }}
                  onChange={toggleAll} />
              </th>
              {VC_COLS.map(c => <th key={c.key} style={{ minWidth: c.w }}>{c.label}</th>)}
              <th style={{ minWidth: 80 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading
              ? <tr><td colSpan={VC_COLS.length + 2} className="vm-loading">Loading…</td></tr>
              : rows.length === 0
                ? <tr><td colSpan={VC_COLS.length + 2} className="vm-empty">No contacts found. Import the escalation matrix data to populate.</td></tr>
                : rows.map(row => (
                  <tr key={row.id} className={selected.has(row.id) ? 'vm-row-selected' : ''}>
                    <td><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleRow(row.id)} /></td>
                    <td className="vm-vendor-name">{row.vendor_name}</td>
                    <td><span className="vm-prod">{row.product_type}</span></td>
                    <td>{row.region || '—'}</td>
                    <td>{row.state || '—'}</td>
                    <td>{levelBadge(row.escalation_level)}</td>
                    <td>{row.contact_name || '—'}</td>
                    <td style={{ fontSize: 12, color: '#64748b' }}>{row.contact_role || '—'}</td>
                    <td className="vm-email">{row.contact_email
                      ? row.contact_email.split(',').map((e, i) => <span key={i} className="vm-email-chip" title={e.trim()}>{e.trim()}</span>)
                      : '—'}</td>
                    <td>{row.contact_mobile || '—'}</td>
                    <td>
                      <div className="vm-row-actions">
                        <button className="vm-act-edit" onClick={() => setModal({ ...row })}>Edit</button>
                        <button className="vm-act-del" disabled={deleting === row.id}
                          onClick={() => { if (window.confirm(`Delete contact ${row.contact_name} (${row.vendor_name})?`)) handleDelete(row.id); }}>
                          {deleting === row.id ? '…' : 'Del'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
            }
          </tbody>
        </table>
      </div>

      {/* Add/Edit Modal */}
      {modal && (
        <div className="vm-modal-bg" onClick={e => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="vm-modal">
            <div className="vm-modal-header">
              <h2>{modal.id ? 'Edit Contact' : 'Add Escalation Contact'}</h2>
              <button className="vm-modal-close" onClick={() => setModal(null)}>×</button>
            </div>
            <div className="vm-modal-body">
              <div className="vm-form-grid">
                <label className="vm-full">Vendor Name *
                  {allVendors.length > 0
                    ? <select value={modal.vendor_name} onChange={e => setModal(m => ({ ...m, vendor_name: e.target.value }))}>
                        <option value="">— select or type below —</option>
                        {allVendors.map(v => <option key={v}>{v}</option>)}
                      </select>
                    : <input value={modal.vendor_name} onChange={e => setModal(m => ({ ...m, vendor_name: e.target.value }))} placeholder="Vendor name" />
                  }
                  {allVendors.length > 0 && (
                    <input style={{ marginTop: 4 }} value={modal.vendor_name} onChange={e => setModal(m => ({ ...m, vendor_name: e.target.value }))} placeholder="Or type new vendor name" />
                  )}
                </label>
                <label>Product Type *
                  <select value={modal.product_type} onChange={e => setModal(m => ({ ...m, product_type: e.target.value }))}>
                    {['AC','Lift','Pest Control','Sensormatic','Fire','LED Light','Servo','Genset','Other'].map(p => <option key={p}>{p}</option>)}
                  </select>
                </label>
                <label>Escalation Level
                  <select value={modal.escalation_level} onChange={e => setModal(m => ({ ...m, escalation_level: e.target.value }))}>
                    <option value="0">0 — Central/Helpdesk</option>
                    <option value="1">1 — L1</option>
                    <option value="2">2 — L2</option>
                    <option value="3">3 — L3</option>
                    <option value="4">4 — L4</option>
                  </select>
                </label>
                <label>Region
                  <input value={modal.region} onChange={e => setModal(m => ({ ...m, region: e.target.value }))} placeholder="e.g. NORTH" />
                </label>
                <label>State
                  <input value={modal.state} onChange={e => setModal(m => ({ ...m, state: e.target.value }))} placeholder="e.g. DELHI" />
                </label>
                <label>City
                  <input value={modal.city} onChange={e => setModal(m => ({ ...m, city: e.target.value }))} placeholder="e.g. New Delhi" />
                </label>
                <label>Contact Name
                  <input value={modal.contact_name} onChange={e => setModal(m => ({ ...m, contact_name: e.target.value }))} placeholder="Person name" />
                </label>
                <label>Role / Designation
                  <input value={modal.contact_role} onChange={e => setModal(m => ({ ...m, contact_role: e.target.value }))} placeholder="e.g. Service Head" />
                </label>
                <label className="vm-full">Email(s)
                  <input value={modal.contact_email} onChange={e => setModal(m => ({ ...m, contact_email: e.target.value }))} placeholder="email@vendor.com, email2@vendor.com" />
                </label>
                <label>Mobile
                  <input value={modal.contact_mobile} onChange={e => setModal(m => ({ ...m, contact_mobile: e.target.value }))} placeholder="98XXXXXXXX" />
                </label>
                <label>Phone / Tollfree
                  <input value={modal.contact_phone} onChange={e => setModal(m => ({ ...m, contact_phone: e.target.value }))} placeholder="1800-XXXXXXXX" />
                </label>
                <label className="vm-full">Notes
                  <input value={modal.notes} onChange={e => setModal(m => ({ ...m, notes: e.target.value }))} placeholder="Optional notes" />
                </label>
              </div>
            </div>
            <div className="vm-modal-footer">
              <button className="vm-btn vm-btn-outline" onClick={() => setModal(null)}>Cancel</button>
              <button className="vm-btn vm-btn-primary" disabled={saving || !modal.vendor_name.trim()} onClick={handleSave}>
                {saving ? 'Saving…' : modal.id ? 'Save Changes' : 'Add Contact'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {importOpen && (
        <div className="vm-modal-bg" onClick={e => { if (e.target === e.currentTarget) setImportOpen(false); }}>
          <div className="vm-modal vm-modal-wide">
            <div className="vm-modal-header">
              <h2>Import Escalation Contacts</h2>
              <button className="vm-modal-close" onClick={() => setImportOpen(false)}>×</button>
            </div>
            <div className="vm-modal-body">
              <div className="vm-import-info">
                <p>Upload an <strong>.xlsx</strong> file with columns: <code>vendor_name</code>, <code>product_type</code>, <code>region</code>, <code>state</code>, <code>escalation_level</code>, <code>contact_name</code>, <code>contact_role</code>, <code>contact_email</code>, <code>contact_mobile</code>.</p>
                <p>Existing contacts (matched by vendor + product + level + region + state + name) will be updated.</p>
              </div>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="vm-file-input" />
              {importErr && <p className="vm-import-err">{importErr}</p>}
              {importRows.length > 0 && (
                <div className="vm-import-preview">
                  <p><strong>{importRows.length} rows ready</strong> — first 5 shown:</p>
                  <div className="vm-table-wrap" style={{ maxHeight: 180 }}>
                    <table className="vm-table vm-table-sm">
                      <thead><tr><th>Vendor</th><th>Product</th><th>Level</th><th>Region/State</th><th>Contact</th></tr></thead>
                      <tbody>
                        {importRows.slice(0, 5).map((r, i) => (
                          <tr key={i}>
                            <td>{r.vendor_name}</td><td>{r.product_type}</td>
                            <td>L{r.escalation_level}</td>
                            <td>{[r.region, r.state].filter(Boolean).join(' / ') || '—'}</td>
                            <td>{r.contact_name || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {importResult && (
                <div className="vm-import-result">
                  ✓ Import complete — <strong>{importResult.inserted}</strong> added, <strong>{importResult.updated}</strong> updated, <strong>{importResult.skipped}</strong> skipped
                </div>
              )}
            </div>
            <div className="vm-modal-footer">
              <button className="vm-btn vm-btn-outline" onClick={() => setImportOpen(false)}>Close</button>
              <button className="vm-btn vm-btn-primary" disabled={importing || !importRows.length} onClick={handleImport}>
                {importing ? 'Importing…' : `Import ${importRows.length} Rows`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ─── Main page ───────────────────────────────────────────────────────────────
export default function VendorManagement() {
  const [page, setPage] = useState('store');

  return (
    <div className="vm-wrap">
      <div className="vm-page-tabs">
        <button className={`vm-page-tab ${page === 'store' ? 'active' : ''}`} onClick={() => setPage('store')}>
          🏪 Store Vendors
        </button>
        <button className={`vm-page-tab ${page === 'escl' ? 'active' : ''}`} onClick={() => setPage('escl')}>
          📋 Escalation Matrix
        </button>
      </div>
      {page === 'store' ? <StoreVendors /> : <EscalationContacts />}
    </div>
  );
}
