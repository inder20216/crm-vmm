import { useState, useEffect, useRef } from 'react';
import { vmm } from '../api/vmm';

const isoDate = (d) => d.toISOString().split('T')[0];

const RANGES = [
  { label: 'Today',     range: () => { const t = isoDate(new Date()); return { from: t, to: t }; } },
  { label: 'Last 7d',   range: () => { const t = isoDate(new Date()); return { from: isoDate(new Date(Date.now() - 6 * 864e5)), to: t }; } },
  { label: 'Last 30d',  range: () => { const t = isoDate(new Date()); return { from: isoDate(new Date(Date.now() - 29 * 864e5)), to: t }; } },
  { label: 'All',       range: () => ({ from: '', to: '' }) },
];

function dur(s) {
  if (!s || s <= 0) return '—';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stamp(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

export default function CallLogs() {
  const [from, setFrom] = useState('');
  const [to, setTo]     = useState('');
  const [direction, setDirection] = useState('');
  const [disposition, setDisposition] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');

  const [logs,  setLogs]  = useState(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);

  const [stats, setStats]       = useState(null);
  const [loading, setLoading]   = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [error, setError]       = useState('');

  const LIMIT = 50;
  const API_LIMIT = 100; // server caps limit at 100
  const mounted = useRef(true);
  const requestIdRef = useRef(0);
  useEffect(() => {
    // React StrictMode remounts effects in dev; keep the guard valid after remount.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const uniqueLogs = (arr) => {
    const seen = new Set();
    return arr.filter(row => {
      const key = String(row.id || row.call_txn_id || `${row.started_at || ''}|${row.phone || ''}`);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const activeRange = RANGES.find(r => {
    const { from: rf, to: rt } = r.range();
    return rf === from && rt === to;
  })?.label;

  const fetchLogs = (params, append = false) => {
    const requestId = requestIdRef.current;
    setLoading(true);
    setError('');
    vmm.getCallLogs(params)
      .then(res => {
        if (!mounted.current || requestId !== requestIdRef.current) return;
        const newLogs = res.logs || [];
        setLogs(prev => uniqueLogs(append ? [...(prev || []), ...newLogs] : newLogs));
        setTotal(res.total || 0);
      })
      .catch(() => { if (mounted.current && requestId === requestIdRef.current) setError('Could not load call logs.'); })
      .finally(() => { if (mounted.current && requestId === requestIdRef.current) setLoading(false); });
  };

  const fetchStats = (f, t) => {
    setStatsLoading(true);
    vmm.getCallStats({ from: f, to: t })
      .then(res => { if (mounted.current) setStats(res.stats || null); })
      .catch(() => {})
      .finally(() => { if (mounted.current) setStatsLoading(false); });
  };

  useEffect(() => {
    requestIdRef.current += 1;
    setOffset(0);
    setLogs(null);
    fetchLogs({ from, to, direction, disposition, q, limit: LIMIT, offset: 0 });
    fetchStats(from, to);
  }, [from, to, direction, disposition, q]); // eslint-disable-line

  const loadMore = () => {
    const newOffset = offset + LIMIT;
    setOffset(newOffset);
    fetchLogs({ from, to, direction, disposition, q, limit: LIMIT, offset: newOffset }, true);
  };

  const loadAll = async () => {
    if (loading || loadingAll || !total) return;
    const requestId = requestIdRef.current;
    setLoadingAll(true);
    setError('');
    const base = { from, to, direction, disposition, q };
    const collected = [];
    try {
      let serverTotal = total;
      for (let off = 0; off < serverTotal || off === 0; off += API_LIMIT) {
        const res = await vmm.getCallLogs({ ...base, limit: API_LIMIT, offset: off });
        if (!mounted.current || requestId !== requestIdRef.current) return;
        const batch = res.logs || [];
        collected.push(...batch);
        serverTotal = res.total || 0;
        setLogs(uniqueLogs(collected));
        setTotal(serverTotal);
        setOffset(collected.length);
        if (batch.length < API_LIMIT) break;
      }
    } catch {
      if (mounted.current && requestId === requestIdRef.current) setError('Could not load all call logs.');
    } finally {
      if (mounted.current && requestId === requestIdRef.current) setLoadingAll(false);
    }
  };

  const setRange = (f, t) => { setFrom(f); setTo(t); };

  const clearFilters = () => {
    setDirection('');
    setDisposition('');
    setSearch('');
    setQ('');
  };

  const hasFilters = direction || disposition || q;

  return (
    <div className="dashboard">
      {/* Header + date range */}
      <div className="dash-top">
        <div className="page-heading">
          <h2>Call Logs</h2>
          <p>SparkTG call activity — VMM</p>
        </div>
        <div className="dash-filter-bar">
          {RANGES.map(r => (
            <button key={r.label}
              className={`dash-filter-btn${activeRange === r.label ? ' active' : ''}`}
              onClick={() => { const { from: f, to: t } = r.range(); setRange(f, t); }}>
              {r.label}
            </button>
          ))}
          <input type="date" value={from} className="dash-date-input"
            onChange={e => setRange(e.target.value, to)} />
          <span className="dash-range-sep">–</span>
          <input type="date" value={to} className="dash-date-input"
            onChange={e => setRange(from, e.target.value)} />
        </div>
      </div>

      {/* Stats tiles */}
      <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(148px,1fr))', marginBottom: 20 }}>
        <div className="stat-card stat-purple">
          <div className="stat-label">Total Calls</div>
          <div className="stat-value">{statsLoading ? '…' : (stats?.total ?? 0)}</div>
          <div className="stat-sub">{stats ? `${stats.inbound ?? 0} in · ${stats.outbound ?? 0} out` : ' '}</div>
        </div>
        <div className="stat-card stat-green">
          <div className="stat-label">Answered</div>
          <div className="stat-value">{statsLoading ? '…' : (stats?.answered ?? 0)}</div>
          <div className="stat-sub">Connected calls</div>
        </div>
        <div className="stat-card stat-red">
          <div className="stat-label">Missed</div>
          <div className="stat-value">{statsLoading ? '…' : (stats?.missed ?? 0)}</div>
          <div className="stat-sub">Not connected</div>
        </div>
        <div className="stat-card stat-amber">
          <div className="stat-label">Avg Duration</div>
          <div className="stat-value">{statsLoading ? '…' : dur(stats?.avg_duration ?? 0)}</div>
          <div className="stat-sub">Answered only</div>
        </div>
      </div>

      {/* Filter bar */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <form onSubmit={e => { e.preventDefault(); setQ(search.trim()); setOffset(0); }} style={{ display: 'flex', gap: 0 }}>
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search phone, agent, transaction ID…"
            style={{ padding: '7px 12px', border: '1px solid #e2e8f0', borderRadius: '7px 0 0 7px', fontSize: 13, width: 280, outline: 'none' }} />
          <button type="submit"
            style={{ padding: '7px 12px', border: '1px solid #e2e8f0', borderLeft: 'none', borderRadius: '0 7px 7px 0', background: '#f8fafc', fontSize: 13, cursor: 'pointer' }}>
            🔍
          </button>
        </form>
        <select value={direction} onChange={e => { setDirection(e.target.value); setOffset(0); }}
          style={{ padding: '7px 10px', border: '1px solid #e2e8f0', borderRadius: 7, fontSize: 13, background: '#fff' }}>
          <option value="">All directions</option>
          <option value="inbound">Inbound ↙</option>
          <option value="outbound">Outbound ↗</option>
        </select>
        <select value={disposition} onChange={e => { setDisposition(e.target.value); setOffset(0); }}
          style={{ padding: '7px 10px', border: '1px solid #e2e8f0', borderRadius: 7, fontSize: 13, background: '#fff' }}>
          <option value="">All outcomes</option>
          <option value="answered">Answered</option>
          <option value="missed">Missed / Not connected</option>
        </select>
        {hasFilters && (
          <button onClick={clearFilters}
            style={{ padding: '7px 12px', border: '1px solid #e2e8f0', borderRadius: 7, fontSize: 12, background: '#fff', cursor: 'pointer', color: '#64748b' }}>
            Clear
          </button>
        )}
        <button onClick={() => { setOffset(0); fetchLogs({ from, to, direction, disposition, q, limit: LIMIT, offset: 0 }); fetchStats(from, to); }}
          style={{ padding: '7px 14px', background: '#7c3aed', color: '#fff', border: 'none', borderRadius: 7, fontSize: 13, cursor: 'pointer', marginLeft: 'auto' }}>
          ↺ Refresh
        </button>
      </div>

      {/* Table card */}
      <div className="dash-card">
        {error && <p style={{ color: '#b91c1c', padding: '10px 16px', margin: 0, fontSize: 13 }}>{error}</p>}

        {loading && !logs ? (
          <p style={{ padding: 24, color: '#94a3b8', textAlign: 'center', margin: 0 }}>Loading…</p>
        ) : logs && logs.length === 0 ? (
          <p style={{ padding: 24, color: '#94a3b8', textAlign: 'center', margin: 0 }}>No calls for this period or filter.</p>
        ) : logs ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 16px 4px' }}>
              <span style={{ fontSize: 12, color: '#94a3b8' }}>
                Showing {logs.length} of {total} calls
              </span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="dash-table" style={{ minWidth: 980 }}>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type</th>
                    <th>Transaction ID</th>
                    <th>Phone</th>
                    <th>Outcome</th>
                    <th>Duration</th>
                    <th>Agent</th>
                    <th>Case / Contact</th>
                    <th>Source</th>
                    <th>Recording</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((row, i) => {
                    const answered = (row.disposition || '').toLowerCase().includes('answer');
                    const isIn = row.direction !== 'outbound';
                    const agentName = row.agent_name || (row.agent_email ? row.agent_email.split('@')[0] : '—');
                    const contactParts = [
                      row.contact_name,
                      row.contact_code ? `(${row.contact_code})` : '',
                      row.contact_store_name || row.contact_store_code ? `${row.contact_store_name || row.contact_store_code}` : '',
                    ].filter(Boolean);
                    return (
                      <tr key={row.id || i}>
                        <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{stamp(row.started_at)}</td>
                        <td>
                          <span style={{
                            fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                            background: isIn ? '#eff6ff' : '#faf5ff',
                            color: isIn ? '#1d4ed8' : '#7c3aed',
                          }}>
                            {isIn ? 'Inbound' : 'Outbound'}
                          </span>
                        </td>
                        <td style={{ fontFamily: 'monospace', fontSize: 12, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.call_txn_id || ''}>
                          {row.call_txn_id || '—'}
                        </td>
                        <td style={{ fontWeight: 600, fontFamily: 'monospace', fontSize: 13 }}>{row.phone || '—'}</td>
                        <td>
                          <span style={{
                            fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                            background: answered ? '#dcfce7' : '#fee2e2',
                            color: answered ? '#166534' : '#991b1b',
                          }}>
                            {row.disposition || 'unknown'}
                          </span>
                        </td>
                        <td style={{ fontFamily: 'monospace', fontSize: 13 }}>{dur(row.duration_seconds)}</td>
                        <td style={{ fontSize: 12 }}>{agentName}</td>
                        <td style={{ fontSize: 12, maxWidth: 260 }}>
                          {contactParts.length ? contactParts.join(' · ') : '—'}
                        </td>
                        <td style={{ fontSize: 11 }}>
                          <span style={{
                            background: row.source === 'webhook' ? '#ede9fe' : '#f1f5f9',
                            color: row.source === 'webhook' ? '#5b21b6' : '#475569',
                            padding: '2px 6px', borderRadius: 4, fontWeight: 600,
                          }}>
                            {row.source || 'widget'}
                          </span>
                        </td>
                        <td>
                          {row.recording_url
                            ? <a href={row.recording_url} target="_blank" rel="noopener noreferrer"
                                style={{ color: '#7c3aed', fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>▶ Play</a>
                            : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {logs.length < total && (
              <div style={{ display: 'flex', gap: 8, margin: '12px 16px' }}>
                <button onClick={loadMore} disabled={loading || loadingAll}
                  style={{ flex: 1, padding: '9px 0', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 7,
                    cursor: loading || loadingAll ? 'not-allowed' : 'pointer', fontSize: 13, color: '#475569' }}>
                  {loading ? 'Loading…' : `Load more (${total - logs.length} remaining)`}
                </button>
                <button onClick={loadAll} disabled={loading || loadingAll}
                  style={{ flex: 1, padding: '9px 0', background: '#7c3aed', color: '#fff', border: 'none', borderRadius: 7,
                    cursor: loading || loadingAll ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 700 }}>
                  {loadingAll ? 'Loading all…' : `Load all ${total}`}
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
