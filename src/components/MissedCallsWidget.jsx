import { useState, useEffect, useCallback, useRef } from 'react';
import { vmm } from '../api/vmm';
import { useAuth } from '../context/AuthContext';
import './MissedCallsWidget.css';

const STAGE_LABEL   = { 1: 'Recent Missed', 2: '2nd Round' };
const POLL_MS       = 30000;          // 30 s — was 10 s
const SKIP_MS       = 3 * 60 * 1000; // keep just-dialed numbers out of FIFO for 3 min

function fmtSince(dt) {
  const d = new Date(dt);
  if (isNaN(d)) return dt;
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export default function MissedCallsWidget() {
  const { currentUser } = useAuth();
  const [calls,          setCalls]          = useState([]);
  const [claimedByOthers, setClaimedByOthers] = useState(new Map());
  const [listOpen,       setListOpen]       = useState(false);
  const [list2Open,      setList2Open]      = useState(false);
  const [refreshing,     setRefreshing]     = useState(false);
  const recentlyDialed = useRef(new Map());

  const refresh = useCallback(() => {
    return Promise.all([
      vmm.getMissedCalls(),
      vmm.getMissedCallClaims(),
    ]).then(([calls, claims]) => {
      setCalls(calls);
      const myId = String(currentUser?.id || currentUser?.email || '');
      const others = new Map();
      claims.forEach(c => { if (c.agent_id !== myId) others.set(c.phone, c); });
      setClaimedByOthers(others);
    }).catch(() => {}); // silently ignore poll errors
  }, [currentUser]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    refresh().finally(() => setRefreshing(false));
  };

  useEffect(() => {
    refresh();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const isRecentlyDialed = (phone) => {
    const at = recentlyDialed.current.get(phone);
    if (at === undefined) return false;
    if (Date.now() - at >= SKIP_MS) { recentlyDialed.current.delete(phone); return false; }
    return true;
  };

  const claimLocally = (phone) => {
    recentlyDialed.current.set(phone, Date.now());
    setCalls(prev => prev.filter(c => c.phone !== phone));
    // agentId stored as string to match claim TTL filter comparison
    vmm.claimMissedCall({
      phone,
      agentId:   String(currentUser?.id || currentUser?.email || ''),
      agentName: currentUser?.name || '',
    }).catch(() => {});
  };

  const dial = (phone) => {
    if (typeof window.__vmmDial === 'function') {
      window.__vmmDial(phone);
    }
  };

  const visibleCalls = calls.filter(c => !isRecentlyDialed(c.phone) && !claimedByOthers.has(c.phone));

  const callFifo = (stage) => {
    const bucket = visibleCalls
      .filter(c => c.stage === stage)
      .sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
    if (!bucket.length) return;
    claimLocally(bucket[0].phone);
    dial(bucket[0].phone);
  };

  const counts = { 1: 0, 2: 0 };
  visibleCalls.forEach(c => { counts[c.stage] = (counts[c.stage] || 0) + 1; });

  const stage1List = visibleCalls.filter(c => c.stage === 1).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
  const stage2List = visibleCalls.filter(c => c.stage === 2).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));

  return (
    <div className="mc-bar">
      {/* ── Recent Missed ── */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch' }}>
        <button
          type="button"
          className="mc-bar-btn mc-bar-btn--1"
          onClick={() => callFifo(1)}
          disabled={counts[1] === 0}
          title="Call back the oldest Recent Missed (FIFO)"
        >
          <span className="mc-bar-label">{STAGE_LABEL[1]}</span>
          <span className="mc-bar-count">{counts[1]}</span>
        </button>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={refreshing}
          title="Refresh now"
          style={{
            background: 'none', border: 'none', cursor: refreshing ? 'default' : 'pointer',
            fontSize: 13, padding: '0 4px', color: '#64748b',
            animation: refreshing ? 'mc-spin 0.8s linear infinite' : 'none',
          }}
        >⟳</button>
        <button
          type="button"
          onClick={() => setListOpen(v => !v)}
          title="View list"
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, padding: '0 4px', color: '#64748b' }}
        >{listOpen ? '▲' : '▾'}</button>

        {listOpen && (
          <div className="mc-list" style={{ position: 'absolute', top: '100%', left: 0 }}>
            <div className="mc-list-head">
              <span>Recent Missed ({stage1List.length})</span>
              <button type="button" onClick={() => setListOpen(false)} className="mc-list-close">✕</button>
            </div>
            {stage1List.length === 0
              ? <div className="mc-list-empty">All clear.</div>
              : stage1List.map(c => (
                <div key={c.phone} className="mc-list-row">
                  <div>
                    <div className="mc-list-phone">{c.contactName || c.phone}</div>
                    <div className="mc-list-since">{c.contactName ? `${c.phone} · ` : ''}missed {fmtSince(c.missedSince)}</div>
                  </div>
                  <button
                    type="button"
                    className="mc-call-btn"
                    onClick={() => { claimLocally(c.phone); dial(c.phone); }}
                  >Call</button>
                </div>
              ))
            }
          </div>
        )}
      </div>

      {/* ── 2nd Round ── */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch' }}>
        <button
          type="button"
          className="mc-bar-btn mc-bar-btn--2"
          onClick={() => callFifo(2)}
          disabled={counts[2] === 0}
          title="Call back the oldest 2nd Round (FIFO)"
        >
          <span className="mc-bar-label">{STAGE_LABEL[2]}</span>
          <span className="mc-bar-count">{counts[2]}</span>
        </button>
        <button
          type="button"
          onClick={() => setList2Open(v => !v)}
          title="View 2nd Round list — pick directly"
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, padding: '0 4px', color: '#64748b' }}
        >{list2Open ? '▲' : '▾'}</button>

        {list2Open && (
          <div className="mc-list" style={{ position: 'absolute', top: '100%', right: 0 }}>
            <div className="mc-list-head">
              <span>2nd Round ({stage2List.length})</span>
              <button type="button" onClick={() => setList2Open(false)} className="mc-list-close">✕</button>
            </div>
            {stage2List.length === 0
              ? <div className="mc-list-empty">Nothing pending — all clear.</div>
              : stage2List.map(c => (
                <div key={c.phone} className="mc-list-row">
                  <div>
                    <div className="mc-list-phone">{c.contactName || c.phone}</div>
                    <div className="mc-list-since">{c.contactName ? `${c.phone} · ` : ''}missed {fmtSince(c.missedSince)}</div>
                  </div>
                  <button
                    type="button"
                    className="mc-call-btn"
                    onClick={() => { claimLocally(c.phone); dial(c.phone); }}
                  >Call</button>
                </div>
              ))
            }
          </div>
        )}
      </div>
    </div>
  );
}
