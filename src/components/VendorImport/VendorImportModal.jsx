import { useEffect, useRef, useState } from 'react';
import { AMC_SERVICE_TYPES, buildVendorImport } from '../../data/vendorCsv';
import './VendorImportModal.css';

const PREVIEW_LIMIT = 12;

export default function VendorImportModal({ open, kind = 'amc', onClose, onImport }) {
  const isAmc = kind !== 'warranty';
  const inputRef = useRef(null);

  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [defaultServiceType, setDefaultServiceType] = useState('');
  const [parsed, setParsed] = useState(null);
  const [parseError, setParseError] = useState('');
  const [importError, setImportError] = useState('');
  const [importing, setImporting] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRawText('');
    setFileName('');
    setDefaultServiceType('');
    setParsed(null);
    setParseError('');
    setImportError('');
    setImporting(false);
    setDragOver(false);
    if (inputRef.current) inputRef.current.value = '';
  }, [open, kind]);

  const parse = (text, serviceType) => {
    setImportError('');
    try {
      const result = buildVendorImport(kind, text, { defaultServiceType: serviceType });
      setParsed(result);
      setParseError(result.rows.length || result.errors.length ? '' : 'No data rows found in this file.');
    } catch (err) {
      setParsed(null);
      setParseError(err?.message || 'Could not read this CSV file.');
    }
  };

  const readFile = async (file) => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) {
      setParsed(null);
      setParseError('Please choose a .csv file.');
      return;
    }
    try {
      const text = await file.text();
      setRawText(text);
      setFileName(file.name);
      parse(text, defaultServiceType);
    } catch {
      setParseError('Could not read the selected file.');
    }
  };

  const handleServiceType = (value) => {
    setDefaultServiceType(value);
    if (rawText) parse(rawText, value);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    readFile(e.dataTransfer.files?.[0]);
  };

  const doImport = async () => {
    if (!parsed?.rows?.length) return;
    setImporting(true);
    setImportError('');
    try {
      await onImport(parsed.rows);
      onClose();
    } catch (err) {
      setImportError(err?.message || 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  if (!open) return null;

  const summary = parsed?.summary;
  const previewRows = parsed?.rows?.slice(0, PREVIEW_LIMIT) || [];
  const issues = [...(parsed?.errors || []), ...(parsed?.warnings || [])];
  const title = isAmc ? 'Import AMC vendors' : 'Import warranty vendor emails';
  const countLabel = `${parsed?.rows?.length || 0} row${parsed?.rows?.length === 1 ? '' : 's'}`;

  return (
    <div
      className="vim-overlay"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="vim-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="vim-head">
          <div>
            <h3>{title}</h3>
            <p>
              {isAmc
                ? 'CSV columns: store code, service type, vendor name, email, phone.'
                : 'CSV columns: brand / vendor name, email, phone (aliases optional).'}
            </p>
          </div>
          <button type="button" className="vim-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="vim-body">
          <div
            className={`vim-drop ${dragOver ? 'over' : ''} ${fileName ? 'has-file' : ''}`}
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={e => {
                readFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <div className="vim-drop-icon">⇪</div>
            <strong>{fileName || 'Choose a CSV file'}</strong>
            <span>or drag and drop it here</span>
            <button type="button" className="vim-btn-ghost" onClick={() => inputRef.current?.click()}>
              Browse…
            </button>
          </div>

          {isAmc && (
            <div className="vim-field">
              <label>Default service type <span>(used when the CSV has no service column)</span></label>
              <select value={defaultServiceType} onChange={e => handleServiceType(e.target.value)}>
                <option value="">— Detect from CSV —</option>
                {AMC_SERVICE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          )}

          {parseError && <p className="vim-error">{parseError}</p>}

          {summary && (
            <div className="vim-summary">
              <span className="ok">{summary.valid} ready</span>
              <span>{summary.total} data row{summary.total === 1 ? '' : 's'}</span>
              {summary.duplicates > 0 && <span className="warn">{summary.duplicates} duplicate{summary.duplicates === 1 ? '' : 's'} merged</span>}
              {summary.missingEmail > 0 && <span className="warn">{summary.missingEmail} without email</span>}
              {summary.skipped > 0 && <span className="bad">{summary.skipped} skipped</span>}
            </div>
          )}

          {issues.length > 0 && (
            <ul className="vim-issues">
              {issues.slice(0, 8).map((issue, i) => (
                <li key={i} className={/missing|unknown/i.test(issue.message) ? 'bad' : 'warn'}>
                  Line {issue.line}: {issue.message}
                </li>
              ))}
              {issues.length > 8 && <li>…and {issues.length - 8} more</li>}
            </ul>
          )}

          {previewRows.length > 0 && (
            <div className="vim-preview">
              <table>
                <thead>
                  {isAmc ? (
                    <tr>
                      <th>Store</th><th>Service</th><th>Vendor</th><th>Email</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>Brand / Vendor</th><th>Email</th><th>Phone</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {previewRows.map((row, i) => isAmc ? (
                    <tr key={`${row.storeCode}|${row.serviceType}|${i}`}>
                      <td className="vim-code">{row.storeCode}</td>
                      <td>{row.serviceType}</td>
                      <td>{row.vendorName}</td>
                      <td className="vim-email">{row.vendorEmail || <span className="vim-muted">—</span>}</td>
                    </tr>
                  ) : (
                    <tr key={`${row.vendorName}|${i}`}>
                      <td>{row.vendorName}</td>
                      <td className="vim-email">{row.vendorEmail || <span className="vim-muted">—</span>}</td>
                      <td className="vim-email">{row.vendorPhone || <span className="vim-muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {parsed.rows.length > PREVIEW_LIMIT && (
                <p>Showing the first {PREVIEW_LIMIT} of {parsed.rows.length} rows.</p>
              )}
            </div>
          )}

          {importError && <p className="vim-error">{importError}</p>}
        </div>

        <div className="vim-actions">
          <button type="button" className="vim-btn-ghost" onClick={onClose} disabled={importing}>Cancel</button>
          <button
            type="button"
            className="vim-btn-primary"
            onClick={doImport}
            disabled={!parsed?.rows?.length || importing}
          >
            {importing ? 'Importing…' : `Import ${countLabel}`}
          </button>
        </div>
      </div>
    </div>
  );
}
