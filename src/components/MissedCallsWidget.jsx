import { useState, useEffect, useCallback, useRef } from 'react';
import { vmm } from '../api/vmm';
import { useAuth } from '../context/AuthContext';
import './MissedCallsWidget.css';

const STAGE_LABEL   = { 1: 'Recent Missed', 2: '2nd Round', 3: '3rd Round', 4: '4th Round' };
const POLL_MS       = 15000;
const SKIP_MS       = 3 * 60 * 1000;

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
  const [roundsOpen,     setRoundsOpen]     = useState(false);
  const [list2Open,      setList2Open]      = useState(false);
  const [list3Open,      setList3Open]      = useState(false);
  const [list4Open,      setList4Open]      = useState(false);
  const [refreshing,     setRefreshing]     = useState(false);
  const recentlyDialed = useRef(new Map());

  const refresh = useCallback((force = false) => {
    // Keep rounds and claims independent: a failed claims endpoint must not
    // blank out otherwise valid missed-call counts.
    return Promise.allSettled([
      vmm.getMissedCalls(force),
      vmm.getMissedCallClaims(),
    ]).then(([callsResult, claimsResult]) => {
      if (callsResult.status === 'fulfilled') setCalls(callsResult.value);
      if (claimsResult.status !== 'fulfilled') return;
      const claims = claimsResult.value;
      const myId = String(currentUser?.id || currentUser?.email || '');
      const others = new Map();
      claims.forEach(c => { if (c.agent_id !== myId) others.set(c.phone, c); });
      setClaimedByOthers(others);
    });
  }, [currentUser]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    refresh(true).finally(() => setRefreshing(false));
  };

  useEffect(() => {
    refresh();
    const pollId = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, POLL_MS);

    // Refresh as soon as a callback ends/fails, without clobbering FollowUp's
    // global __vmmOnCall* callbacks — DialerPanel broadcasts a DOM event instead.
    let refreshTimers = [];
    const scheduleRefresh = () => {
      refreshTimers.forEach(clearTimeout);
      // Refresh once for the dialer event and again after SparkTG/PHP
      // enrichment has had time to write the real disposition.
      refreshTimers = [2000, 12000].map(delay => setTimeout(() => refresh(true), delay));
    };
    const onCallEvent = (ev) => {
      if (ev.detail?.type === 'ended' || ev.detail?.type === 'failed') scheduleRefresh();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh(true);
    };
    window.addEventListener('vmm-call-event', onCallEvent);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(pollId);
      refreshTimers.forEach(clearTimeout);
      window.removeEventListener('vmm-call-event', onCallEvent);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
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
      return true;
    }
    alert('Dialer not ready. Open the dialer panel (phone icon) and wait for it to connect.');
    return false;
  };

  const visibleCalls = calls.filter(c => !isRecentlyDialed(c.phone) && !claimedByOthers.has(c.phone));

  const callFifo = (stage) => {
    const bucket = visibleCalls
      .filter(c => c.stage === stage)
      .sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
    if (!bucket.length) return;
    if (typeof window.__vmmDial !== 'function') {
      alert('Dialer not ready. Open the dialer panel (phone icon) and wait for it to connect.');
      return;
    }
    claimLocally(bucket[0].phone);
    dial(bucket[0].phone);
  };

  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  visibleCalls.forEach(c => { counts[c.stage] = (counts[c.stage] || 0) + 1; });

  const stage1List = visibleCalls.filter(c => c.stage === 1).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
  const stage2List = visibleCalls.filter(c => c.stage === 2).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
  const stage3List = visibleCalls.filter(c => c.stage === 3).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));
  const stage4List = visibleCalls.filter(c => c.stage === 4).sort((a, b) => new Date(a.missedSince) - new Date(b.missedSince));

  return (
    <div className="mc-bar">
      {/* ── Recent Missed ── */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch' }}>
        <button type="button" className="mc-bar-btn mc-bar-btn--1" onClick={() => { if (counts[1] === 0) { alert('No Recent Missed calls.'); return; } callFifo(1); }} title="Call back the oldest Recent Missed (FIFO)">
          <span className="mc-bar-label">{STAGE_LABEL[1]}</span><span className="mc-bar-count">{counts[1]}</span>
        </button>
        <button type="button" onClick={handleManualRefresh} disabled={refreshing} title="Refresh now" style={{ background: 'none', border: 'none', cursor: refreshing ? 'default' : 'pointer', fontSize: 13, padding: '0 4px', color: '#64748b', animation: refreshing ? 'mc-spin 0.8s linear infinite' : 'none' }}>⟳</button>
        <button type="button" onClick={() => setListOpen(v => !v)} title="View list" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, padding: '0 4px', color: '#64748b' }}>{listOpen ? '▲' : '▾'}</button>
        {listOpen && (
          <div className="mc-list" style={{ position: 'absolute', top: '100%', left: 0 }}>
            <div className="mc-list-head"><span>Recent Missed ({stage1List.length})</span><button type="button" onClick={() => setListOpen(false)} className="mc-list-close">✕</button></div>
            {stage1List.length === 0 ? <div className="mc-list-empty">All clear.</div> : stage1List.map(c => (
              <div key={c.phone} className="mc-list-row"><div><div className="mc-list-phone">{c.contactName || c.phone}</div><div className="mc-list-since">{c.contactName ? `${c.phone} · ` : ''}missed {fmtSince(c.missedSince)}</div></div><button type="button" className="mc-call-btn" onClick={() => { if (typeof window.__vmmDial !== 'function') { alert('Dialer not ready.'); return; } claimLocally(c.phone); dial(c.phone); }}>Call</button></div>
            ))}
          </div>
        )}
      </div>
      {/* ── 2nd Round (contains 3rd & 4th as dropdowns inside) ── */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch' }}>
        <button type="button" className="mc-bar-btn mc-bar-btn--2" onClick={() => setRoundsOpen(v => !v)} title="Open rounds" style={{ position: 'relative' }}>
          <span className="mc-bar-label">2nd Round</span>
          <span className="mc-bar-count">{counts[2]}</span>
          {(counts[3] > 0 || counts[4] > 0) && (
            <span style={{ position: 'absolute', top: -3, right: -3, width: 8, height: 8, borderRadius: '50%', background: '#22c55e', border: '1.5px solid #fff' }} title="3rd/4th round has items" />
          )}
        </button>
        <button type="button" onClick={() => setRoundsOpen(v => !v)} title="Open" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, padding: '0 4px', color: '#64748b' }}>{roundsOpen ? '▲' : '▾'}</button>
        {roundsOpen && (
          <div className="mc-list" style={{ position: 'absolute', top: '100%', right: 0, minWidth: 300 }}>
            <div className="mc-list-head">
              <span>Follow-up rounds</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" onClick={handleManualRefresh} disabled={refreshing} title="Refresh rounds" style={{ background: 'none', border: 'none', cursor: refreshing ? 'default' : 'pointer', color: '#64748b', fontSize: 13, animation: refreshing ? 'mc-spin 0.8s linear infinite' : 'none' }}>⟳</button>
                <button type="button" onClick={() => setRoundsOpen(false)} className="mc-list-close">✕</button>
              </span>
            </div>
            {[2,3,4].map(stage => {
              const list = stage === 2 ? stage2List : stage === 3 ? stage3List : stage4List;
              const isOpen = stage === 2 ? list2Open : stage === 3 ? list3Open : list4Open;
              const setOpen = stage === 2 ? setList2Open : stage === 3 ? setList3Open : setList4Open;
              return (
                <div key={stage} style={{ borderBottom: stage < 4 ? '1px solid #e2e8f0' : 'none', padding: '6px 8px' }}>
                  <button type="button" onClick={() => { setOpen(v => !v); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, textAlign: 'left', width: '100%' }}>
                    <strong style={{ fontSize: 12 }}>{STAGE_LABEL[stage]}</strong> <span style={{ color: '#64748b', fontSize: 11 }}>({list.length})</span> <span style={{ fontSize: 11 }}>{isOpen ? '▲' : '▾'}</span>
                  </button>
                  {isOpen && (
                    <div style={{ marginTop: 6 }}>
                      {list.length === 0 ? <div className="mc-list-empty" style={{ padding: '4px 0' }}>None.</div> : list.slice(0, 5).map(c => (
                        <div key={c.phone} className="mc-list-row"><div><div className="mc-list-phone">{c.contactName || c.phone}</div><div className="mc-list-since">{c.contactName ? `${c.phone} · ` : ''}missed {fmtSince(c.missedSince)}</div></div><button type="button" className="mc-call-btn" onClick={() => { if (typeof window.__vmmDial !== 'function') { alert('Dialer not ready.'); return; } claimLocally(c.phone); dial(c.phone); }}>Call</button></div>
                      ))}
                      {list.length > 5 && <div style={{ fontSize: 11, color: '#64748b', padding: '2px 0' }}>+{list.length - 5} more</div>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
