import { useEffect, useRef, useState, useCallback } from 'react';
import { vmm } from '../api/vmm';
import { useAuth } from '../context/AuthContext';

// SparkTG numeric status → display label + colour
const STATUS_META = {
  0:  { label: 'Available',                   color: '#16a34a', bg: '#dcfce7' },
  1:  { label: 'Meal',                         color: '#d97706', bg: '#fef3c7' },
  3:  { label: 'Short Break',                  color: '#ea580c', bg: '#ffedd5' },
  7:  { label: 'Offline',                      color: '#dc2626', bg: '#fee2e2' },
  18: { label: 'Discussion / Meeting',         color: '#7c3aed', bg: '#ede9fe' },
};
function statusMeta(code, breakNm) {
  if (code === null || code === undefined) return { label: 'Unknown', color: '#6b7280', bg: '#f3f4f6' };
  if (STATUS_META[code]) return STATUS_META[code];
  // Unknown code — use break_name or fallback
  const lbl = breakNm || `Status ${code}`;
  return { label: lbl, color: '#0369a1', bg: '#e0f2fe' };
}

function fmtTime(secs) {
  if (!secs || secs <= 0) return '—';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return '<1m';
}

function fmtClock(isoOrMysql) {
  if (!isoOrMysql) return '—';
  const d = new Date(isoOrMysql.replace(' ', 'T') + 'Z');
  if (isNaN(d)) return '—';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
}

function elapsed(isoOrMysql) {
  if (!isoOrMysql) return 0;
  const d = new Date(isoOrMysql.replace(' ', 'T') + 'Z');
  return Math.floor((Date.now() - d.getTime()) / 1000);
}

const REFRESH_MS   = 20_000;
const AUTO_FIX_MS  = 120_000; // re-sync from SparkTG every 2 min (safe: only writes on actual change)

// Agents excluded from the supervisor view (non-operational / admin / test accounts)
const EXCLUDED_PREFIXES = new Set(['intern', 'appuser', 'naveen', 'amandeep', 'inder', 'deepansh', 'ajay', 'nezam', 'vmm.helpdesk']);

export default function AgentStatusReport() {
  const { currentUser } = useAuth();
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'superadmin';

  const [agents,    setAgents]    = useState([]);
  const [asOf,      setAsOf]      = useState(null);
  const [loading,   setLoading]   = useState(true);
  const [fixBusy,   setFixBusy]   = useState(false);
  const [fixMsg,    setFixMsg]    = useState('');
  const [error,     setError]     = useState('');
  const timerRef    = useRef(null);
  const fixTimerRef = useRef(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const r = await vmm.getAgentStatusReport();
      const filtered = (r.agents || []).filter(ag => {
        const prefix = ag.agentEmail.split('@')[0].toLowerCase();
        return !EXCLUDED_PREFIXES.has(prefix);
      });
      setAgents(filtered);
      setAsOf(r.asOf || null);
    } catch {
      if (!silent) setError('Could not load agent status.');
    } finally {
      setLoading(false);
    }
  }, []);

  const autoFix = useCallback(async () => {
    try {
      await vmm.fixAgentStatus();
      load(true);
    } catch { /* silent — only writes on actual status change, errors ignored */ }
  }, [load]);

  useEffect(() => {
    load();
    autoFix(); // sync from SparkTG on page open
    timerRef.current    = setInterval(() => load(true), REFRESH_MS);
    fixTimerRef.current = setInterval(autoFix, AUTO_FIX_MS);
    return () => {
      clearInterval(timerRef.current);
      clearInterval(fixTimerRef.current);
    };
  }, [load, autoFix]);

  const handleRefresh = () => {
    clearInterval(timerRef.current);
    clearInterval(fixTimerRef.current);
    load();
    autoFix();
    timerRef.current    = setInterval(() => load(true), REFRESH_MS);
    fixTimerRef.current = setInterval(autoFix, AUTO_FIX_MS);
  };

  const handleFix = async () => {
    setFixBusy(true);
    setFixMsg('');
    try {
      const r = await vmm.fixAgentStatus();
      setFixMsg(`Fixed ${r.fixed} of ${r.agentsChecked} agents.`);
      load(true);
    } catch (e) {
      setFixMsg(e?.error || 'SparkTG live API endpoint not configured — contact telephonycloud support.');
    } finally {
      setFixBusy(false);
    }
  };

  // Columns definition (matches screenshot order)
  const COLS = [
    { key: 'availableS',   label: 'IDLE TIME',                        sub: '(TODAY)' },
    { key: 'talkS',        label: 'TALK TIME',                        sub: '(TODAY)' },
    { key: 'shortBreakS',  label: 'SHORT BREAK',                      sub: '(TODAY)' },
    { key: 'mealS',        label: 'MEAL',                             sub: '(TODAY)' },
    { key: 'trainingNjS',  label: 'NEW JOINEE TRAINING',              sub: '(TODAY)' },
    { key: 'trainingPrS',  label: 'PROCESS TRAINING',                 sub: '(TODAY)' },
    { key: 'discussionS',  label: 'DISCUSSION / MEETING / GUIDANCE',  sub: '(TODAY)' },
    { key: 'softskillS',   label: 'SOFT SKILL SESSION',               sub: '(TODAY)' },
    { key: 'offlineS',     label: 'OFFLINE',                          sub: '(TODAY)' },
  ];

  const asOfLabel = asOf
    ? `Updated ${fmtClock(asOf)} · refreshes every 20s`
    : '';

  return (
    <div style={{ padding: '24px 28px', fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif", minHeight: '100vh', background: '#f9fafb' }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 4 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#111827' }}>Agent Status</h1>
            <button
              onClick={handleRefresh}
              disabled={loading}
              style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 12, fontWeight: 500, color: '#374151', cursor: 'pointer' }}
            >
              <span style={{ fontSize: 11 }}>↻</span> Refresh now
            </button>
            {isAdmin && (
              <button
                onClick={handleFix}
                disabled={fixBusy}
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', background: fixBusy ? '#fef3c7' : '#fffbeb', border: '1px solid #f59e0b', borderRadius: 6, fontSize: 12, fontWeight: 600, color: '#92400e', cursor: 'pointer' }}
              >
                ⚡ Fix Status
              </button>
            )}
            {fixMsg && <span style={{ fontSize: 12, color: fixMsg.includes('Fixed') ? '#16a34a' : '#dc2626' }}>{fixMsg}</span>}
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#6b7280' }}>
            Today only — totals build from when this report went live, not retroactively.{asOfLabel && ` ${asOfLabel}.`}
          </p>
        </div>
      </div>

      {error && (
        <div style={{ marginTop: 16, padding: '10px 14px', background: '#fee2e2', borderRadius: 6, fontSize: 13, color: '#7f1d1d' }}>{error}</div>
      )}

      {/* Table */}
      <div style={{ marginTop: 20, overflowX: 'auto', borderRadius: 10, border: '1px solid #e5e7eb', background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.04)' }}>
        {loading && agents.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>Loading…</div>
        ) : agents.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>No agents found.</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ background: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                <th style={thStyle('left', 160)}>AGENT</th>
                <th style={thStyle('center', 80)}>FIRST<br/>LOGIN</th>
                <th style={thStyle('center', 170)}>CURRENT STATUS</th>
                {COLS.map(c => (
                  <th key={c.key} style={thStyle('center', 100)}>
                    {c.label}<br/><span style={{ fontWeight: 400, fontSize: 10, color: '#9ca3af' }}>{c.sub}</span>
                  </th>
                ))}
                <th style={thStyle('center', 90)}>LAST<br/>LOGOUT</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((ag, idx) => {
                const meta    = statusMeta(ag.currentStatus, ag.currentBreakNm);
                const sinceS  = ag.currentSince ? elapsed(ag.currentSince) : 0;
                const isOnCall = ag.currentBreakNm?.toLowerCase().includes('on call') || ag.currentStatus === null;
                const statusLabel = ag.currentStatus !== null
                  ? (meta.label + (sinceS > 0 ? ` · ${fmtTime(sinceS)}` : ''))
                  : '—';

                return (
                  <tr key={ag.agentEmail}
                      style={{ borderBottom: idx < agents.length - 1 ? '1px solid #f3f4f6' : 'none', background: idx % 2 === 0 ? '#fff' : '#fafafa' }}>

                    {/* Agent */}
                    <td style={{ padding: '12px 16px', fontWeight: 600, color: '#111827', whiteSpace: 'nowrap' }}>
                      {ag.agentName}
                      <span style={{ marginLeft: 4, fontWeight: 400, fontSize: 11, color: '#9ca3af' }}>
                        ({ag.agentEmail.split('@')[0]})
                      </span>
                    </td>

                    {/* First Login */}
                    <td style={{ padding: '12px 8px', textAlign: 'center', color: '#374151', fontWeight: 500 }}>
                      {fmtClock(ag.firstLoginAt)}
                    </td>

                    {/* Current Status */}
                    <td style={{ padding: '12px 8px', textAlign: 'center' }}>
                      {ag.currentStatus !== null ? (
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 5,
                          padding: '3px 10px', borderRadius: 20,
                          background: meta.bg, color: meta.color,
                          fontWeight: 600, fontSize: 11, whiteSpace: 'nowrap',
                        }}>
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: meta.color, flexShrink: 0 }} />
                          {statusLabel}
                        </span>
                      ) : (
                        <span style={{ color: '#9ca3af' }}>—</span>
                      )}
                    </td>

                    {/* Break-time columns */}
                    {COLS.map(c => (
                      <td key={c.key} style={{ padding: '12px 8px', textAlign: 'center', color: '#374151' }}>
                        {fmtTime(ag[c.key])}
                      </td>
                    ))}

                    {/* Last Logout */}
                    <td style={{ padding: '12px 8px', textAlign: 'center', color: '#374151' }}>
                      {fmtClock(ag.lastLogoutAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Legend */}
      <div style={{ marginTop: 16, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        {Object.entries(STATUS_META).map(([code, m]) => (
          <span key={code} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#6b7280' }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: m.color }} />
            {m.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function thStyle(align, minWidth) {
  return {
    padding: '10px 8px',
    textAlign: align,
    fontSize: 10,
    fontWeight: 700,
    color: '#6b7280',
    letterSpacing: '.04em',
    textTransform: 'uppercase',
    whiteSpace: 'nowrap',
    minWidth,
  };
}
