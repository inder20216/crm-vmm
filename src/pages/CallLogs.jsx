import { useState, useEffect, useRef } from 'react';
import { vmm } from '../api/vmm';
import './Dashboard.css';
import './CallLogs.css';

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

function clock(s) {
  const n = Number.isFinite(s) && s > 0 ? Math.floor(s) : 0;
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

function stamp(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

// Split the timestamp across two lines so the Time column stays narrow.
function datePart(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function timePart(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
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
  const [playingKey, setPlayingKey] = useState(null);
  const [audioTime, setAudioTime] = useState({ current: 0, duration: 0 });

  const LIMIT = 50;
  const API_LIMIT = 100; // server caps limit at 100
  const mounted = useRef(true);
  const requestIdRef = useRef(0);
  const audioRef = useRef(null);
  useEffect(() => {
    // React StrictMode remounts effects in dev; keep the guard valid after remount.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onEnded = () => { setPlayingKey(null); setAudioTime({ current: 0, duration: 0 }); };
    const onError = () => { setPlayingKey(null); setAudioTime({ current: 0, duration: 0 }); };
    const onTime = () => setAudioTime({
      current: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    });
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onTime);
    audio.addEventListener('durationchange', onTime);
    return () => {
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onTime);
      audio.removeEventListener('durationchange', onTime);
      audio.pause();
      audio.src = '';
    };
  }, []);

  const togglePlay = (key, url) => {
    const audio = audioRef.current;
    if (!audio || !url) return;
    if (playingKey === key) {
      audio.pause();
      setPlayingKey(null);
      return;
    }
    audio.pause();
    audio.src = url;
    setAudioTime({ current: 0, duration: 0 });
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (mounted.current) { setPlayingKey(null); setAudioTime({ current: 0, duration: 0 }); }
      });
    }
    setPlayingKey(key);
  };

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
    <div className="dashboard calllogs-page">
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
      <div className="stats-grid cl-stats">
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
      <div className="cl-toolbar">
        <form onSubmit={e => { e.preventDefault(); setQ(search.trim()); setOffset(0); }} className="cl-search">
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search phone, agent, transaction ID…"
            className="cl-input" />
          <button type="submit" className="cl-btn" aria-label="Search">🔍</button>
        </form>
        <select value={direction} onChange={e => { setDirection(e.target.value); setOffset(0); }} className="cl-select">
          <option value="">All directions</option>
          <option value="inbound">Inbound</option>
          <option value="outbound">Outbound</option>
        </select>
        <select value={disposition} onChange={e => { setDisposition(e.target.value); setOffset(0); }} className="cl-select">
          <option value="">All outcomes</option>
          <option value="answered">Answered</option>
          <option value="missed">Missed / Not connected</option>
        </select>
        {hasFilters && (
          <button onClick={clearFilters} className="cl-btn cl-btn-ghost">Clear</button>
        )}
        <span className="cl-spacer" />
        <button onClick={() => { setOffset(0); fetchLogs({ from, to, direction, disposition, q, limit: LIMIT, offset: 0 }); fetchStats(from, to); }}
          className="cl-btn cl-btn-primary">
          ↺ Refresh
        </button>
      </div>

      {/* Table card */}
      <div className="cl-card">
        {error && <p className="cl-error">{error}</p>}

        {loading && !logs ? (
          <p className="cl-msg">Loading…</p>
        ) : logs && logs.length === 0 ? (
          <p className="cl-msg">No calls for this period or filter.</p>
        ) : logs ? (
          <>
            <div className="cl-card-bar">
              <span className="cl-card-title">Call activity</span>
              <span className="cl-count">Showing {logs.length} of {total} calls</span>
            </div>
            <div className="cl-scroll">
              <table className="cl-table">
                <colgroup>
                  <col style={{ width: 116 }} />
                  <col style={{ width: 104 }} />
                  <col style={{ width: 168 }} />
                  <col style={{ width: 132 }} />
                  <col style={{ width: 132 }} />
                  <col style={{ width: 90 }} />
                  <col style={{ width: 144 }} />
                  <col style={{ width: 150 }} />
                  <col style={{ width: 88 }} />
                  <col style={{ width: 116 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type</th>
                    <th>Transaction ID</th>
                    <th>Phone</th>
                    <th>Outcome</th>
                    <th>Duration</th>
                    <th>Agent</th>
                    <th>Contact Name</th>
                    <th>Source</th>
                    <th>Recording</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((row, i) => {
                    const answered = (row.disposition || '').toLowerCase().includes('answer');
                    const isIn = row.direction !== 'outbound';
                    const agentName = row.agent_name || (row.agent_email ? row.agent_email.split('@')[0] : '—');
                    const playKey = String(row.id || row.call_txn_id || row.recording_url || i);
                    const isPlaying = playingKey === playKey;
                    const callSeconds = Number(row.duration_seconds) || 0;
                    const totalSeconds = isPlaying && audioTime.duration > 0 ? audioTime.duration : callSeconds;
                    const currentSeconds = isPlaying ? audioTime.current : 0;
                    const progress = totalSeconds > 0 ? Math.min(100, (currentSeconds / totalSeconds) * 100) : 0;
                    // Contact name comes straight from vmmdb employees via the phone join in the API.
                    return (
                      <tr key={row.id || i}>
                        <td title={stamp(row.started_at)}>
                          <span className="cl-date">{datePart(row.started_at)}</span>
                          <span className="cl-time">{timePart(row.started_at)}</span>
                        </td>
                        <td>
                          <span className={`cl-type ${isIn ? 'cl-type-in' : 'cl-type-out'}`}>
                            <span className="cl-arrow">{isIn ? '↙' : '↗'}</span>
                            {isIn ? 'Inbound' : 'Outbound'}
                          </span>
                        </td>
                        <td>
                          <span className="cl-txn" title={row.call_txn_id || ''}>{row.call_txn_id || '—'}</span>
                        </td>
                        <td title={row.phone || ''}><span className="cl-phone">{row.phone || '—'}</span></td>
                        <td title={row.disposition || ''}>
                          <span className={`cl-outcome ${answered ? 'cl-ok' : 'cl-bad'}`}>
                            {row.disposition || 'unknown'}
                          </span>
                        </td>
                        <td><span className="cl-duration">{dur(row.duration_seconds)}</span></td>
                        <td title={agentName}><span className="cl-agent">{agentName}</span></td>
                        <td title={row.contact_name || ''}>
                          <span className={row.contact_name ? 'cl-contact' : 'cl-muted'}>
                            {row.contact_name || '—'}
                          </span>
                        </td>
                        <td title={row.source || ''}><span className="cl-source">{row.source || 'widget'}</span></td>
                        <td>
                          {row.recording_url
                            ? (
                              <span className="cl-player">
                                <button
                                  type="button"
                                  className={`cl-play ${isPlaying ? 'cl-play-active' : ''}`}
                                  onClick={() => togglePlay(playKey, row.recording_url)}
                                  aria-pressed={isPlaying}
                                  aria-label={isPlaying ? 'Pause recording' : 'Play recording'}
                                  title={isPlaying ? 'Pause recording' : 'Play recording'}
                                >
                                  {isPlaying ? '⏸ Pause' : '▶ Play'}
                                </button>
                                <span className="cl-timebar">
                                  <span className="cl-timebar-fill" style={{ width: `${progress}%` }} />
                                </span>
                                <span className="cl-clock">
                                  {clock(currentSeconds)} / {clock(totalSeconds)}
                                </span>
                              </span>
                            )
                            : <span className="cl-player cl-player-empty"><span className="cl-muted">—</span></span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {logs.length < total && (
              <div className="cl-more">
                <button onClick={loadMore} disabled={loading || loadingAll} className="cl-btn">
                  {loading ? 'Loading…' : `Load more (${total - logs.length} remaining)`}
                </button>
                <button onClick={loadAll} disabled={loading || loadingAll} className="cl-btn cl-btn-primary">
                  {loadingAll ? 'Loading all…' : `Load all ${total}`}
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
      <audio ref={audioRef} preload="none" className="cl-audio" />
    </div>
  );
}
