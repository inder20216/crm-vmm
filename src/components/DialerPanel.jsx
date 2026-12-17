import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { vmm } from '../api/vmm';
import { useAuth } from '../context/AuthContext';
import './DialerPanel.css';

const WIDGET_URL = import.meta.env.VITE_SPARKTG_WIDGET_URL || '';

function normalizePhone(raw) {
  if (!raw) return '';
  const s = (raw || '').replace(/[\s\-()]/g, '');
  if (/^\+91(\d{10})$/.test(s)) return s.slice(3);
  if (/^91(\d{10})$/.test(s))   return s.slice(2);
  if (/^0(\d{10})$/.test(s))    return s.slice(1);
  return s;
}

export default function DialerPanel() {
  if (!WIDGET_URL) return null;

  const { currentUser } = useAuth();
  const navigate        = useNavigate();
  const iframeRef       = useRef(null);
  const hasAutoSso        = useRef(false);
  const pendingOutbound   = useRef(false);
  const lastCallDirection = useRef(null);
  const activeCallId      = useRef(null); // tracks callId across show_dialer → hide_dialer

  const [open,       setOpen]       = useState(false);
  const [ready,      setReady]      = useState(false);
  const [ssoStatus,  setSsoStatus]  = useState('pending');
  const [callState,  setCallState]  = useState(null);
  const [callerInfo, setCallerInfo] = useState(null);
  const [lookingUp,  setLookingUp]  = useState(false);
  const [showReg,    setShowReg]    = useState(false);
  const [regForm,    setRegForm]    = useState({ name: '', code: '', storeCode: '', designation: '' });
  const [regLoading, setRegLoading] = useState(false);
  const [regError,   setRegError]   = useState('');

  const sendToWidget = useCallback((event, data = {}) => {
    iframeRef.current?.contentWindow?.postMessage({ event, data }, '*');
  }, []);

  // Broadcast call lifecycle inside the app so widgets such as missed-call
  // rounds can refresh immediately without overwriting FollowUp's callbacks.
  const emitCallEvent = useCallback((type, detail = {}) => {
    window.dispatchEvent(new CustomEvent('vmm-call-event', { detail: { type, ...detail } }));
  }, []);

  useEffect(() => {
    const onMessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object' || !msg.event) return;
      const { event, data } = msg;
      // DEBUG — remove after confirming event names
      console.log('[VMM-DEBUG] SparkTG PostMessage:', event, JSON.stringify(data));

      switch (event) {
        case 'ready_for_events':
          setReady(true);
          if (!hasAutoSso.current && currentUser?.email) {
            hasAutoSso.current = true;
            sendToWidget('login_sso_email', { email: currentUser.email, force: true });
          }
          break;

        case 'login_sso_complete':
          setSsoStatus(data?.status === 'success' ? 'success' : 'failed');
          break;

        case 'show_dialer': {
          const isOutbound = pendingOutbound.current;
          pendingOutbound.current = false;
          lastCallDirection.current = isOutbound ? 'outbound' : 'inbound';
          const phone = normalizePhone(data?.caller?.phone || '');
          const callId = data?.callId || null;
          const direction = isOutbound ? 'outbound' : 'inbound';
          activeCallId.current = callId;
          setCallState({ phone, callId, direction, ended: false });
          setOpen(true);
          emitCallEvent('started', { callId, phone, direction });
          if (isOutbound && callId) window.__vmmOnCallStarted?.(callId, phone);
          // Log call start for missed-calls tracking (mirrors PSRI's call_log_upsert)
          if (callId) {
            vmm.callEvent({
              event: 'started', callId, phone, direction,
              agentEmail: currentUser?.email || '',
              startedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
            }).catch(() => {});
          }
          if (!isOutbound && phone) {
            setCallerInfo(null);
            setLookingUp(true);
            vmm.lookupCaller(phone)
              .then(res => setCallerInfo(res))
              .catch(() => setCallerInfo({ found: false, mobile: phone, error: true }))
              .finally(() => setLookingUp(false));
          }
          break;
        }

        case 'hide_dialer': {
          const endedCallId = activeCallId.current;
          activeCallId.current = null;
          setCallState(prev => prev ? { ...prev, ended: true } : null);
          emitCallEvent('ended', { callId: endedCallId });
          if (lastCallDirection.current === 'outbound') window.__vmmOnCallEnded?.();
          // Log call end so PHP can enrich with SparkTG disposition + duration
          if (endedCallId) {
            vmm.callEvent({
              event: 'ended', callId: endedCallId,
              agentEmail: currentUser?.email || '',
              endedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
            }).catch(() => {});
          }
          lastCallDirection.current = null;
          break;
        }

        // Agent status change — feeds vmm_agent_status_log (supervisor report)
        case 'status_change_complete': {
          if (!currentUser?.email) break;
          const sc = data?.status ?? data?.status_id ?? null;
          if (sc === null || sc === undefined) break;
          vmm.logAgentStatus({
            email:     currentUser.email,
            status:    sc,
            breakId:   data?.break_id   ?? data?.breakId   ?? null,
            breakName: data?.break_name ?? data?.breakName ?? '',
            startedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
          }).then(() => vmm.fixAgentStatus()).catch(() => {});
          break;
        }

        // SparkTG explicit failure events — fire immediately, no duration guessing
        case 'CallFailed':
        case 'call_failed':
        case 'no_answer':
        case 'missed':
          emitCallEvent('failed', { direction: lastCallDirection.current });
          if (lastCallDirection.current === 'outbound') window.__vmmOnCallFailed?.();
          break;

        default: break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sendToWidget, emitCallEvent, currentUser?.email]);

  const handleDial = useCallback((numberToDial) => {
    const raw = (numberToDial || '').replace(/\D/g, '');
    if (!raw || raw.length < 6) return;
    const phone = raw.length === 10 ? `+91${raw}` : raw;
    pendingOutbound.current = true;
    sendToWidget('click_to_call', { phone });
    setCallState({ phone: raw, callId: null, direction: 'outbound', ended: false });
    setOpen(true);
  }, [sendToWidget]);

  useEffect(() => {
    window.__vmmDial = handleDial;
    return () => { delete window.__vmmDial; };
  }, [handleDial]);

  const dismissCall = () => {
    setCallState(null); setCallerInfo(null);
    setShowReg(false); setRegForm({ name: '', code: '', storeCode: '', designation: '' }); setRegError('');
  };
  const openComplaint = (id) => { navigate(`/complaints/${id}`); dismissCall(); };

  const handleRegister = async () => {
    setRegError('');
    if (!regForm.name.trim() || !regForm.code.trim() || !regForm.storeCode.trim()) {
      setRegError('Name, Employee Code and Store Code are required'); return;
    }
    setRegLoading(true);
    try {
      await vmm.addEmployee({ ...regForm, mobile: callState.phone });
      setShowReg(false);
      setLookingUp(true);
      const res = await vmm.lookupCaller(callState.phone);
      setCallerInfo(res);
    } catch (err) {
      setRegError(err.message || 'Could not register employee');
    } finally {
      setRegLoading(false); setLookingUp(false);
    }
  };

  const statusClass = ready && ssoStatus === 'success' ? 'dp-dot--green'
    : ready ? 'dp-dot--yellow'
    : 'dp-dot--grey';

  return (
    <>
      {/* ── Incoming call popup ── */}
      {callState && callState.direction === 'inbound' && !callState.ended && (
        <div className="dp-incoming-overlay">
          <div className="dp-incoming-card">
            <div className="dp-incoming-header">
              <div className="dp-ring-icon">📞</div>
              <div>
                <div className="dp-incoming-label">Incoming Call</div>
                <div className="dp-incoming-number">{callState.phone || 'Unknown'}</div>
              </div>
              <button className="dp-incoming-dismiss" onClick={dismissCall}>✕</button>
            </div>

            {lookingUp && <div className="dp-lookup-hint">Looking up caller…</div>}

            {callerInfo && !lookingUp && (
              callerInfo.found ? (
                <div className="dp-caller-info">
                  <div className="dp-caller-store">
                    <strong>{callerInfo.store?.storeName}</strong>
                    <span className="dp-caller-code">{callerInfo.store?.storeCode}</span>
                  </div>
                  {callerInfo.store?.smName      && <div className="dp-caller-contact">SM: {callerInfo.store.smName}</div>}
                  {callerInfo.store?.managerName && <div className="dp-caller-contact">Manager: {callerInfo.store.managerName}</div>}
                  {callerInfo.complaints?.length > 0 ? (
                    <div className="dp-open-complaints">
                      <div className="dp-complaints-label">Open complaints ({callerInfo.openCount})</div>
                      <div className="dp-complaints-list">
                        {callerInfo.complaints.map(cmp => (
                          <button key={cmp.id} className="dp-complaint-row" onClick={() => openComplaint(cmp.id)}>
                            <span className="dp-cno">{cmp.complaintno}</span>
                            <span className="dp-cprod">{cmp.productname}</span>
                            <span className="dp-cstatus">{cmp.currentStatus || 'Open'}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="dp-no-complaints">No open complaints for this store</div>
                  )}
                  {callerInfo.historical?.length > 0 && (
                    <div className="dp-open-complaints" style={{ marginTop: 6 }}>
                      <div className="dp-complaints-label" style={{ color: '#64748b' }}>Recent closed (90d)</div>
                      <div className="dp-complaints-list">
                        {callerInfo.historical.map(cmp => (
                          <button key={cmp.id} className="dp-complaint-row" style={{ opacity: .7 }} onClick={() => openComplaint(cmp.id)}>
                            <span className="dp-cno">{cmp.complaintno}</span>
                            <span className="dp-cprod">{cmp.productname}</span>
                            <span className="dp-cstatus" style={{ color: '#16a34a' }}>Closed</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : callerInfo.error ? (
                <div className="dp-caller-unknown">Could not look up caller</div>
              ) : showReg ? (
                <div className="dp-reg-form">
                  <div className="dp-reg-title">Register New Employee</div>
                  <input className="dp-reg-input" placeholder="Employee Name *" value={regForm.name}
                    onChange={e => setRegForm(f => ({ ...f, name: e.target.value }))} />
                  <input className="dp-reg-input" placeholder="Employee Code *" value={regForm.code}
                    onChange={e => setRegForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} />
                  <input className="dp-reg-input" placeholder="Store Code *" value={regForm.storeCode}
                    onChange={e => setRegForm(f => ({ ...f, storeCode: e.target.value.toUpperCase() }))} />
                  <select className="dp-reg-input" value={regForm.designation}
                    onChange={e => setRegForm(f => ({ ...f, designation: e.target.value }))}>
                    <option value="">Designation (optional)</option>
                    <option value="SM">SM</option>
                    <option value="ASM">ASM</option>
                    <option value="Staff">Staff</option>
                    <option value="Security">Security</option>
                    <option value="Other">Other</option>
                  </select>
                  {regError && <div className="dp-reg-error">{regError}</div>}
                  <div className="dp-reg-actions">
                    <button className="dp-reg-btn-cancel" onClick={() => { setShowReg(false); setRegError(''); }}>Cancel</button>
                    <button className="dp-reg-btn-save" onClick={handleRegister} disabled={regLoading}>
                      {regLoading ? 'Saving…' : 'Register'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="dp-caller-unknown">
                  <div>No employee found for this number</div>
                  <button className="dp-reg-trigger" onClick={() => setShowReg(true)}>+ Register New Employee</button>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* ── SparkTG iframe — always in DOM so it receives events even when hidden ── */}
      <iframe
        ref={iframeRef}
        src={WIDGET_URL}
        allow="microphone; camera; autoplay; speaker-selection"
        title="SparkTG Dialer"
        className={`dp-stg-iframe${open ? ' dp-stg-iframe--visible' : ''}`}
      />

      {/* ── Toggle FAB ── */}
      <button
        className="dp-fab"
        onClick={() => setOpen(o => !o)}
        title={open ? 'Hide Dialer' : 'Open Dialer'}
      >
        <span>📞</span>
        <span className={`dp-dot ${statusClass}`} />
      </button>
    </>
  );
}
