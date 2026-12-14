import { useState, useEffect, useRef, useCallback } from 'react';
import { vmm } from '../api/vmm';
import { useAuth } from '../context/AuthContext';
import { HO_POC } from '../auth/escalationMatrix';
import './FollowUp.css';

// Fallback used until the API responds — keeps dropdowns populated instantly
// Labels must match Google Sheet (VMM Master Data → Delay Reason) exactly
const FALLBACK_DELAY_REASONS = {
  'Delay From Vendor Side': [
    { label: 'Quotation / Field Service Report not received from vendor', tat: 1 },
    { label: 'Material or Parts Not Available',                           tat: 3 },
    { label: 'Under Transit',                                             tat: 3 },
    { label: 'Work in progress',                                          tat: 1 },
    { label: 'Vendor Is Not Responding',                                  tat: 1 },
    { label: 'Vendor Visit Pending',                                      tat: 2 },
  ],
  'Delay From HO Team': [
    { label: 'Quotation Approval Pending',  tat: 1    },
    { label: 'Delay In Release Of PO',      tat: 2    },
    { label: 'Delay Due To Landlord',       tat: 15   },
    { label: 'Delay Due To Lapse Of AMC',   tat: 3    },
    { label: 'Vendor details not provided', tat: 2    },
    { label: 'Payment under process',       tat: null },
    { label: 'Vendor Has Payment Issues',   tat: 2    },
    { label: 'Under Transit',               tat: 3    },
    { label: 'Material To Be Dispatched',   tat: 2    },
  ],
  'Work Is Delayed Due To FM': [
    { label: 'Local vendor or Quotation is being arranged', tat: 2 },
    { label: 'Site inspection pending',                     tat: 2 },
    { label: 'Facility Manager is not responding',          tat: 1 },
  ],
  'Delay From Store': [
    { label: 'Store has rescheduled the work', tat: 3 },
    { label: 'Product under observation',      tat: 1 },
    { label: 'Store is not responding',        tat: 1 },
  ],
};

// Returns the next date from the payment cycle [7, 14, 21, 28].
// If today is the 25th → 28th this month. If today is ≥28 → 7th next month.
function nextPaymentCycleDate() {
  const today = new Date();
  const d = today.getDate();
  const next = [7, 14, 21, 28].find(day => day > d);
  return next
    ? new Date(today.getFullYear(), today.getMonth(), next)
    : new Date(today.getFullYear(), today.getMonth() + 1, 7);
}

function bufStr(v) {
  if (v == null) return '';
  if (typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data)) {
    try { return new TextDecoder().decode(new Uint8Array(v.data)); } catch { return ''; }
  }
  return String(v);
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDateTime(d) {
  if (!d) return '—';
  const dt = new Date(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    + ' ' + dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
}

const STATUS_COLORS = {
  Open: 'blue', Logged: 'blue', Escalated: 'red',
  Closed: 'green', Resolved: 'green',
  'Partially Closed': 'amber', 'Not Connected': 'orange',
};

export default function FollowUp() {
  const { currentUser } = useAuth();
  const isAdmin = currentUser?.role === 'admin';

  const [complaints, setComplaints] = useState([]);
  const [loading, setLoading]       = useState(true);
  const [selected, setSelected]     = useState(null);
  const [filter, setFilter]         = useState('all');
  const [search, setSearch]         = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [sortOrder, setSortOrder]   = useState('oldest');
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast]           = useState(null);
  const [logs, setLogs]             = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [storeComplaints, setStoreComplaints] = useState([]);
  const [storeLoading,    setStoreLoading]    = useState(false);
  const [storeUpdatedIds, setStoreUpdatedIds] = useState(new Set());

  // Assignment state
  const [users,             setUsers]             = useState([]);
  const [assignMode,        setAssignMode]        = useState(false);
  const [selectedIds,       setSelectedIds]       = useState(new Set());
  const [assignUserId,      setAssignUserId]      = useState('');
  const [assignedComplaints, setAssignedComplaints] = useState([]);
  const [assignedLoading,   setAssignedLoading]   = useState(false);
  const [selectedAgent,     setSelectedAgent]     = useState(null);
  const [qsMode,       setQsMode]       = useState('after');
  const [qsDate1,      setQsDate1]      = useState('');
  const [qsDate2,      setQsDate2]      = useState('');
  const [compactView,  setCompactView]  = useState(false);
  const [calledNums,      setCalledNums]      = useState(new Set());
  const [storeEmployees,  setStoreEmployees]  = useState([]);

  // Auto-dial state (refs keep callbacks stale-closure-free)
  const [autoMode,        setAutoMode]        = useState(false);
  const [autoQueue,       setAutoQueue]       = useState([]);
  const [autoIndex,       setAutoIndex]       = useState(0);
  const [autoCallState,   setAutoCallState]   = useState('idle'); // idle|dialing|form|auto-nc|disconnected
  const [isRedial,        setIsRedial]        = useState(false);
  const [showRedialModal, setShowRedialModal] = useState(false);
  const [redialCtx,       setRedialCtx]       = useState('nc');  // 'nc'|'done'|'disconnected'
  const [pinRemarks,      setPinRemarks]      = useState(false);
  const [dialingEmp,      setDialingEmp]      = useState(null);  // { name, designation, num }
  const autoModeRef      = useRef(false);
  const autoQueueRef     = useRef([]);
  const autoIndexRef     = useRef(0);
  const isRedialRef      = useRef(false);
  const autoCallStateRef = useRef('idle');
  const dialedPhoneRef      = useRef('');
  const txnIdRef            = useRef('');
  const pinRemarksRef       = useRef(false);
  const storeEmpQueueRef    = useRef([]);
  const storeEmpIdxRef      = useRef(0);
  const dialEmpAtIndexRef   = useRef(null);
  const inactiveNextIdxRef  = useRef(0);
  const callFormStartRef      = useRef(null);
  const dialTimeoutRef        = useRef(null);
  const callFailedHandledRef  = useRef(false);

  const [inactiveModal, setInactiveModal] = useState({ show: false, to: '', cc: '', complaint: null });

  const syncAutoMode      = (v) => { autoModeRef.current      = v; setAutoMode(v); };
  const syncAutoQueue     = (v) => { autoQueueRef.current     = v; setAutoQueue(v); };
  const syncAutoIndex     = (v) => { autoIndexRef.current     = v; setAutoIndex(v); };
  const syncIsRedial      = (v) => { isRedialRef.current      = v; setIsRedial(v); };
  const syncAutoCallState = (v) => { autoCallStateRef.current = v; setAutoCallState(v); };
  const syncPinRemarks    = (v) => { pinRemarksRef.current    = v; setPinRemarks(v); };

  // Form state
  const [method,       setMethod]       = useState('Call');
  const [txnId,        setTxnId]        = useState('');
  const [mobileCalled, setMobileCalled] = useState('');
  const [vendorTicket, setVendorTicket] = useState('');
  const [action,       setAction]       = useState('Partially Closed');
  const [delayMain,    setDelayMain]    = useState('');
  const [delaySub,     setDelaySub]     = useState('');
  const [newEdc,       setNewEdc]       = useState('');
  const [closedBy,     setClosedBy]     = useState('');
  const [remarks,      setRemarks]      = useState('');
  const [delayReasons, setDelayReasons] = useState(FALLBACK_DELAY_REASONS);

  // Load delay reasons from Google Sheet via n8n — updates TATs without a code deploy
  useEffect(() => {
    vmm.getDelayReasons()
      .then(res => {
        if (res.success && res.grouped && Object.keys(res.grouped).length > 0) {
          setDelayReasons(res.grouped);
        }
      })
      .catch(() => {}); // keep fallback on error
  }, []);

  // Load user list for assignment dropdown (admin only)
  useEffect(() => {
    if (!isAdmin) return;
    vmm.getFollowupUsers().then(res => { if (res.success) setUsers(res.users || []); }).catch(() => {});
  }, [isAdmin]);

  // Load assigned complaints: for agents on every tab, for admins only on "Assigned to Me"
  useEffect(() => {
    if (!currentUser?.id) return;
    if (isAdmin && filter !== 'mine') return;
    setAssignedLoading(true);
    vmm.getMyFollowups(currentUser.id)
      .then(res => {
        if (res.success && res.complaints.length > 0) setAssignedComplaints(res.complaints.map(c => ({
          ...c,
          complaintno:     bufStr(c.complaintno),
          current_status:  bufStr(c.status || c.current_status),
          store_code:      bufStr(c.storecode  || c.store_code),
          store_name:      bufStr(c.storename  || c.store_name),
          storeemail:      bufStr(c.storeemail),
          productname:     bufStr(c.productname),
          vendorname:      bufStr(c.vendorname),
          fm_name:         bufStr(c.fmname     || c.fm_name),
          fm_mobile:       bufStr(c.fm_mobile),
          fm_email:        bufStr(c.fmemail    || c.fm_email),
          empname:           bufStr(c.empname),
          empmobileno:       bufStr(c.empmobileno),
          emptalternativeno: bufStr(c.emptalternativeno),
          asmname:           bufStr(c.asmname),
          asmmobileno:       bufStr(c.asmmobileno),
          closuredate:      bufStr(c.edc        || c.closuredate),
          days_overdue:     parseInt(c.days_overdue) || 0,
          nc_count:         parseInt(c.nc_count)     || 0,
          managername:      bufStr(c.managername),
          managermobileno:  bufStr(c.managermobileno),
          last_remark:      bufStr(c.last_remark),
          last_delay_main:  bufStr(c.last_delay_main),
          last_delay_sub:   bufStr(c.last_delay_sub),
        })));
      })
      .catch(() => {})
      .finally(() => setAssignedLoading(false));
  }, [filter, currentUser?.id]);

  const fetchComplaints = useCallback(() => {
    vmm.getFollowUpComplaints()
      .then(res => {
        if (res.success) setComplaints(res.complaints.map(c => ({
          ...c,
          complaintno:      bufStr(c.complaintno),
          current_status:   bufStr(c.current_status),
          store_code:       bufStr(c.storecode    || c.store_code),
          store_name:       bufStr(c.storename    || c.store_name),
          storeemail:       bufStr(c.storeemail),
          store_address:    bufStr(c.storeaddress || c.store_address),
          store_city:       bufStr(c.storecity    || c.store_city),
          city:             bufStr(c.city),
          productname:      bufStr(c.productname),
          producttype:      bufStr(c.producttype),
          productlocation:  bufStr(c.productlocation),
          natureofproblem:  bufStr(c.natureofproblem),
          vendorname:       bufStr(c.vendorname),
          fm_name:          bufStr(c.fmname     || c.fm_name),
          fm_mobile:        bufStr(c.fm_mobile),
          fm_email:         bufStr(c.fmemail    || c.fm_email),
          empname:           bufStr(c.empname),
          empmobileno:       bufStr(c.empmobileno),
          emptalternativeno: bufStr(c.emptalternativeno),
          asmname:           bufStr(c.asmname),
          asmmobileno:       bufStr(c.asmmobileno),
          closuredate:       bufStr(c.edc       || c.closuredate),
          days_overdue:      parseInt(c.days_overdue) || 0,
          nc_count:          parseInt(c.nc_count)     || 0,
          assigned_uid:      c.assigned_uid ?? null,
          managername:       bufStr(c.managername),
          managermobileno:   bufStr(c.managermobileno),
          last_remark:      bufStr(c.last_remark),
          last_delay_main:  bufStr(c.last_delay_main),
          last_delay_sub:   bufStr(c.last_delay_sub),
        })));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchComplaints();
    const iv = setInterval(fetchComplaints, 60 * 1000);
    return () => clearInterval(iv);
  }, [fetchComplaints]);

  const showToast = (msg, type = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const resetForm = (c) => {
    setMethod('Call');
    // txnId and mobileCalled persist across complaints in the same call session;
    // they're refreshed by __vmmOnCallStarted when the next call connects.
    setVendorTicket('');
    setAction('');
    setDelayMain(''); setDelaySub(''); setNewEdc('');
    if (!pinRemarksRef.current) setRemarks('');
    setClosedBy('');
  };

  const changeAction = (val) => {
    setAction(val);
    setClosedBy('');
    if (val === 'Not Connected') {
      const d = new Date(); d.setDate(d.getDate() + 1);
      setNewEdc(d.toISOString().split('T')[0]);
      setMethod('Call');
      setDelayMain(''); setDelaySub('');
    } else if (val === 'Closed') {
      setNewEdc(new Date().toISOString().split('T')[0]);
      setDelayMain(''); setDelaySub('');
    } else {
      setNewEdc('');
      setDelayMain(''); setDelaySub('');
    }
  };

  const selectComplaint = (c, keepStorePanel = false) => {
    setSubmitting(false);
    if (c?.store_code && selected?.store_code && c.store_code !== selected.store_code) {
      syncPinRemarks(false);
      setRemarks('');
    }
    setSelected(c);
    setCalledNums(new Set());
    setStoreEmployees([]);
    resetForm(c);
    setLogs([]);
    setLogsLoading(true);
    vmm.getComplaintDetail(c.id)
      .then(res => { if (res.success) setLogs((res.logs || []).map(l => ({ ...l, status: bufStr(l.status), remarks: bufStr(l.remarks) }))); })
      .catch(() => {})
      .finally(() => setLogsLoading(false));
    if (!keepStorePanel) {
      setStoreComplaints([]);
      setStoreUpdatedIds(new Set());
    }
    if (c.store_code) {
      setStoreLoading(true);
      vmm.getStoreFollowups(c.store_code)
        .then(res => { if (res.success) setStoreComplaints(res.complaints || []); })
        .catch(() => {})
        .finally(() => setStoreLoading(false));
      vmm.getStoreEmployees(c.store_code)
        .then(res => { if (res.success) setStoreEmployees(res.employees || []); })
        .catch(() => {});
    }
  };

  const handleCallStore = (num) => {
    const n = (num || selected?.empmobileno || '').replace(/\D/g, '');
    if (!n) return;
    setMobileCalled(n);
    setCalledNums(prev => new Set([...prev, n]));
    changeAction('Not Connected');
    window.__vmmDial?.(n);
  };

  const handleBulkNC = async () => {
    if (!storeComplaints.length || submitting) return;
    setSubmitting(true);
    try {
      const ids = storeComplaints.map(c => c.id);
      const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
      const bncEdc = tomorrow.toISOString().split('T')[0];
      const res = await vmm.bulkNotConnected({
        complaintIds: ids,
        remarks: 'Call initiated however could not be connected. Hence, we have sent a followup email for status update',
        uid: currentUser?.id || 1,
        newClosureDate: bncEdc,
        mobileCalled,
        txnId,
      });
      if (res?.success) {
        showToast(`NC logged for ${res.logged} complaint(s)${res.emailSent ? ' · email sent to store' : ''}`, 'ok');
        // Queue one SharePoint row per complaint for Power Automate
        storeComplaints.forEach(c => {
          vmm.queueEmail({
            complaint_no: c.complaintno,
            cc_emails:    [selected?.fm_email, selected?.storeemail].filter(Boolean).join(';'),
            email_body:   `Complaint ${c.complaintno} — ${selected?.store_code} ${bufStr(selected?.store_name)}\nAction: Not Connected\nEDC: ${bncEdc}`,
            trigger_type: 'NC',
          }).catch(() => {});
        });
        const idSet = new Set(ids);
        const bncDaysOverdue = Math.round((new Date().setHours(0,0,0,0) - new Date(bncEdc).setHours(0,0,0,0)) / 86400000);
        setComplaints(prev => prev.map(c => idSet.has(c.id) ? { ...c, current_status: 'Not Connected', nc_count: (c.nc_count || 0) + 1, closuredate: bncEdc, days_overdue: bncDaysOverdue, last_remark: 'Call initiated however could not be connected. Hence, we have sent a followup email for status update' } : c));
        setStoreComplaints([]);
        setLogsLoading(true);
        vmm.getComplaintDetail(selected.id)
          .then(r => { if (r.success) setLogs((r.logs || []).map(l => ({ ...l, status: bufStr(l.status), remarks: bufStr(l.remarks) }))); })
          .catch(() => {})
          .finally(() => setLogsLoading(false));
      } else {
        showToast(res?.message || 'Bulk NC failed', 'err');
      }
    } catch { showToast('Connection error. Please try again.', 'err'); }
    finally { setSubmitting(false); }
  };

  const todayStr  = () => new Date().toISOString().split('T')[0];
  const daysAgo   = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().split('T')[0]; };

  const selectByEdc = (test) => {
    const matches = displayed.filter(c => {
      if (!c.closuredate) return false;
      return test(String(c.closuredate).substring(0, 10));
    });
    setSelectedIds(prev => { const n = new Set(prev); matches.forEach(c => n.add(c.id)); return n; });
  };

  const selectByMonth = (month) => {
    if (!month) return;
    selectByEdc(edc => edc.startsWith(month));
  };

  const handleQsApply = () => {
    if (!qsDate1) return;
    if (qsMode === 'after')                     selectByEdc(edc => edc > qsDate1);
    else if (qsMode === 'before')               selectByEdc(edc => edc < qsDate1);
    else if (qsMode === 'custom')               selectByEdc(edc => edc === qsDate1);
    else if (qsMode === 'between' && qsDate2)   selectByEdc(edc => edc >= qsDate1 && edc <= qsDate2);
  };

  // ── Auto-dial helpers ────────────────────────────────────────────────────────
  // Dial the employee at position idx within the current store's emp queue.
  // If all exhausted → trigger auto-NC.
  const dialEmpAtIndex = useCallback((idx) => {
    const emps = storeEmpQueueRef.current;
    if (idx >= emps.length) {
      syncAutoCallState('auto-nc');
      return;
    }
    const emp = emps[idx];
    storeEmpIdxRef.current = idx;
    const phone = (emp.mobileno || '').replace(/\D/g, '');
    if (!phone) { syncAutoCallState('auto-nc'); return; }
    dialedPhoneRef.current = phone;
    callFormStartRef.current = null;
    setDialingEmp({ name: emp.name, designation: emp.designation, num: emp.mobileno, isAlt: emp.isAlt || false });
    syncAutoCallState('dialing');
    window.__vmmDial?.(phone);
    // Fallback: if hide_dialer never fires (SIP 480/stuck), force NC advance after 45s
    // Safe for real calls: hide_dialer fires and clears this before it triggers
    if (dialTimeoutRef.current) clearTimeout(dialTimeoutRef.current);
    dialTimeoutRef.current = setTimeout(() => {
      if (!autoModeRef.current) return;
      const cs = autoCallStateRef.current;
      if (cs !== 'dialing' && cs !== 'form') return;
      dialTimeoutRef.current = null;
      // Directly apply NC logic — don't go through __vmmOnCallEnded (avoids 20s threshold confusion)
      const nextEmpIdx = storeEmpIdxRef.current + 1;
      if (nextEmpIdx < storeEmpQueueRef.current.length) {
        dialEmpAtIndexRef.current?.(nextEmpIdx);
      } else {
        syncAutoCallState('auto-nc');
      }
    }, 45000);
  }, []);

  // Keep stable ref so __vmmOnCallEnded (registered once) can always call the latest version
  useEffect(() => { dialEmpAtIndexRef.current = dialEmpAtIndex; }, [dialEmpAtIndex]);

  const dialAutoNext = useCallback((nextIdx) => {
    const queue = autoQueueRef.current;
    if (nextIdx >= queue.length) {
      syncAutoMode(false);
      syncAutoCallState('idle');
      setShowRedialModal(false);
      return;
    }
    syncAutoIndex(nextIdx);
    syncIsRedial(false);
    setShowRedialModal(false);
    const c = queue[nextIdx];
    selectComplaint(c);

    if (c.store_code) {
      vmm.getStoreEmployees(c.store_code)
        .then(res => {
          const all = (res.employees || []).filter(e => String(e.status) === '1');
          if (!all.length) {
            // No active contacts — pause and show email modal for agent to confirm/edit
            inactiveNextIdxRef.current = nextIdx;
            setInactiveModal({ show: true, to: c.storeemail || '', cc: '', complaint: c });
            return;
          }
          // Build flat dial queue: all employees in SM→ASM→others order (from SQL),
          // primary number first then alternate number for each employee.
          const phoneQueue = [];
          all.forEach(e => {
            const pri = (e.mobileno    || '').replace(/\D/g, '');
            const alt = (e.alternative || '').replace(/\D/g, '');
            if (pri) phoneQueue.push({ name: e.name, designation: e.designation, mobileno: pri });
            if (alt && alt !== pri) phoneQueue.push({ name: e.name, designation: e.designation, mobileno: alt, isAlt: true });
          });
          storeEmpQueueRef.current = phoneQueue;
          storeEmpIdxRef.current = 0;
          dialEmpAtIndexRef.current?.(0);
        })
        .catch(() => dialAutoNext(nextIdx + 1));
    } else {
      dialAutoNext(nextIdx + 1);
    }
  }, []);

  const doAutoNC = useCallback(async () => {
    const c = autoQueueRef.current[autoIndexRef.current];
    if (!c) return;
    // Show processing popup immediately so the agent sees what's happening
    setRedialCtx('processing');
    setShowRedialModal(true);
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
    const bncEdc = tomorrow.toISOString().split('T')[0];
    try {
      await vmm.notConnected({
        complaintId:    c.id,
        complaintno:    c.complaintno,
        remarks:        'Call initiated however could not be connected. Hence, we have sent a followup email for status update',
        uid:            currentUser?.id || 1,
        newClosureDate: bncEdc,
        suppressEmail:  isRedialRef.current,
        followupMethod: 'Call',
        mobileCalled:   dialedPhoneRef.current || '',
        txnId:          txnIdRef.current || '',
      });
      const ncRemark = 'Call initiated however could not be connected. Hence, we have sent a followup email for status update';
      const upd = { current_status: 'Not Connected', nc_count: (c.nc_count || 0) + 1, closuredate: bncEdc, last_remark: ncRemark };
      setComplaints(prev         => prev.map(x => x.id === c.id ? { ...x, ...upd } : x));
      setAssignedComplaints(prev => prev.map(x => x.id === c.id ? { ...x, ...upd } : x));
      setSelected(prev           => prev?.id === c.id ? { ...prev, ...upd } : prev);
      vmm.queueEmail({
        complaint_no: c.complaintno,
        cc_emails:    [c.fm_email, c.storeemail].filter(Boolean).join(';'),
        email_body:   `Complaint ${c.complaintno} — ${c.store_code} ${bufStr(c.store_name)}\nAction: Not Connected (Auto Dial)\nEDC: ${bncEdc}`,
        trigger_type: 'NC',
      }).catch(() => {});
    } catch { /* silent */ }
    syncAutoCallState('idle');
    // Transition popup to done state — agent chooses Redial or Next
    setRedialCtx('nc');
  }, []);

  const startAutoDial = () => {
    const queue = assignedComplaints
      .filter(c => !['Closed','Resolved'].includes(c.current_status))
      .sort((a, b) => new Date(a.closuredate || '9999') - new Date(b.closuredate || '9999'));
    if (!queue.length) { showToast('No assigned complaints to dial', 'err'); return; }
    syncAutoQueue(queue);
    syncAutoMode(true);
    dialAutoNext(0);
  };

  const stopAutoDial = () => { syncAutoMode(false); syncAutoCallState('idle'); setShowRedialModal(false); };

  const handleRedial = () => {
    setShowRedialModal(false);
    syncIsRedial(true);
    storeEmpIdxRef.current = 0;
    dialEmpAtIndexRef.current?.(0);
  };

  const handleTryAlternate = () => {
    setShowRedialModal(false);
    const nextIdx = storeEmpIdxRef.current + 1;
    if (nextIdx < storeEmpQueueRef.current.length) {
      dialEmpAtIndexRef.current?.(nextIdx);
    } else {
      // No more numbers — go to NC flow
      syncAutoCallState('auto-nc');
    }
  };

  const handleInactiveEmailSend = async () => {
    const { to, cc, complaint } = inactiveModal;
    setInactiveModal(prev => ({ ...prev, show: false }));
    const edc = new Date(); edc.setDate(edc.getDate() + 1);
    try {
      await vmm.notConnected({
        complaintId: complaint.id, complaintno: complaint.complaintno,
        remarks: 'All store contacts inactive — email sent to store',
        uid: currentUser?.id || 1,
        newClosureDate: edc.toISOString().split('T')[0],
        followupMethod: 'Email',
        toOverride: to,
        ccEmails: cc.split(',').map(s => s.trim()).filter(Boolean),
      });
    } catch {}
    dialAutoNext(inactiveNextIdxRef.current + 1);
  };

  const handleInactiveEmailSkip = () => {
    setInactiveModal(prev => ({ ...prev, show: false }));
    dialAutoNext(inactiveNextIdxRef.current + 1);
  };

  const handleContinueNext = async () => {
    setShowRedialModal(false);
    if (redialCtx === 'disconnected') {
      // Call ended without form submit — log NC then advance
      await doAutoNC();
    } else {
      dialAutoNext(autoIndexRef.current + 1);
    }
  };

  // Helper: advance to next employee (NC path) — used by both explicit failure and fallback
  const advanceAfterFailure = useCallback(() => {
    if (dialTimeoutRef.current) { clearTimeout(dialTimeoutRef.current); dialTimeoutRef.current = null; }
    if (!autoModeRef.current) return;
    const nextEmpIdx = storeEmpIdxRef.current + 1;
    if (nextEmpIdx < storeEmpQueueRef.current.length) {
      dialEmpAtIndexRef.current?.(nextEmpIdx);
    } else {
      syncAutoCallState('auto-nc');
    }
  }, []);

  // Register call event callbacks once (use refs — no stale closures)
  useEffect(() => {
    // SparkTG explicit failure: CallFailed / no_answer / missed → advance immediately
    window.__vmmOnCallFailed = () => {
      if (!autoModeRef.current) return;
      callFailedHandledRef.current = true;
      advanceAfterFailure();
    };

    // hide_dialer fired: if __vmmOnCallFailed already handled it, skip.
    // If call lasted < 10 s (SIP 480 / busy / no-answer) → advance; else real call ended → popup.
    window.__vmmOnCallEnded = () => {
      if (dialTimeoutRef.current) { clearTimeout(dialTimeoutRef.current); dialTimeoutRef.current = null; }
      if (callFailedHandledRef.current) { callFailedHandledRef.current = false; return; }
      if (!autoModeRef.current) return;
      const cs = autoCallStateRef.current;
      if (cs === 'dialing') {
        advanceAfterFailure();
      } else if (cs === 'form') {
        const elapsed = callFormStartRef.current ? (Date.now() - callFormStartRef.current) / 1000 : 999;
        if (elapsed < 10) {
          // Very short — failed dial (SIP 480, busy, no answer) — treat as NC and advance
          advanceAfterFailure();
        } else {
          // Real conversation that ended — show disconnected/redial popup
          syncAutoCallState('disconnected');
          setRedialCtx('disconnected');
          setShowRedialModal(true);
        }
      }
    };

    return () => { delete window.__vmmOnCallFailed; delete window.__vmmOnCallEnded; };
  }, [advanceAfterFailure]);

  // React to auto-dial state transitions
  useEffect(() => {
    if (autoCallState === 'auto-nc') doAutoNC();
  }, [autoCallState, doAutoNC]);

  const handleUnassign = async (complaintId) => {
    try {
      await vmm.unassignFollowups({ complaint_ids: [complaintId] });
      setComplaints(prev => prev.map(c => c.id === complaintId ? { ...c, assigned_uid: null } : c));
      showToast('Complaint unassigned.');
    } catch { showToast('Failed to unassign.', 'err'); }
  };

  const [selfAssigning, setSelfAssigning] = useState(false);
  const handleSelfAssign = async () => {
    if (selfAssigning || activeAssigned.length > 0) return;
    setSelfAssigning(true);
    try {
      const res = await vmm.selfAssign({ user_id: currentUser.id });
      if (res.assigned > 0) {
        showToast(`${res.assigned} complaint(s) from ${res.stores} store(s) assigned to you`, 'ok');
        // Refresh assigned complaints
        vmm.getMyFollowups(currentUser.id).then(r => {
          if (r.success) setAssignedComplaints(r.complaints || []);
        }).catch(() => {});
        setFilter('mine');
      } else {
        showToast('No pending unassigned cases available', 'info');
      }
    } catch (err) {
      if (err?.message?.includes('complete_existing')) {
        showToast('Complete your current assigned cases first', 'err');
      } else {
        showToast('Could not assign cases. Try again.', 'err');
      }
    }
    setSelfAssigning(false);
  };

  const handleAssign = async () => {
    if (!assignUserId || !selectedIds.size || submitting) return;
    setSubmitting(true);
    try {
      const assignments = [...selectedIds].map(id => ({ complaint_id: id, user_id: parseInt(assignUserId) }));
      const res = await vmm.assignFollowups({ assignments, assigned_by: currentUser?.id || 0 });
      if (res?.success !== false) {
        const name = users.find(u => String(u.id) === String(assignUserId))?.name || 'user';
        showToast(`${res.assigned} complaint(s) assigned to ${name}`, 'ok');
        // Update assigned_uid in local state so drilldown reflects new agent immediately
        const newUid = parseInt(assignUserId);
        setComplaints(prev => prev.map(c => selectedIds.has(c.id) ? { ...c, assigned_uid: newUid } : c));
        setSelectedIds(new Set());
        setAssignMode(false);
        setAssignUserId('');
      } else {
        showToast('Assignment failed', 'err');
      }
    } catch { showToast('Connection error', 'err'); }
    finally { setSubmitting(false); }
  };

  // Auto-populate txnId/mobileCalled from SparkTG; auto-transition to form in auto-dial
  useEffect(() => {
    window.__vmmOnCallStarted = (callId, phone) => {
      if (callId) { setTxnId(String(callId)); txnIdRef.current = String(callId); }
      if (phone)  setMobileCalled(phone.replace(/\D/g, ''));
      if (autoModeRef.current && autoCallStateRef.current === 'dialing') {
        callFormStartRef.current = Date.now();
        syncAutoCallState('form');
      }
    };
    return () => { delete window.__vmmOnCallStarted; };
  }, []);

  // Only show complaints where EDC is today or past — applied in the frontend so
  // future-EDC cases never appear in any list or KPI count, even with stale server data.
  const edcTodayStr = new Date().toISOString().split('T')[0];
  const isFutureEdc = (c) => c.closuredate && String(c.closuredate).slice(0, 10) > edcTodayStr;
  const activeCmps  = complaints.filter(c => !isFutureEdc(c));
  const activeAssigned = assignedComplaints.filter(c => !isFutureEdc(c));

  const overdue     = activeCmps.filter(c => c.days_overdue > 0);
  const today       = activeCmps.filter(c => {
    if (!c.closuredate) return false;
    return String(c.closuredate).startsWith(edcTodayStr);
  });
  const dueTotal = activeCmps;

  const agentSummary = (() => {
    if (filter !== 'assigned') return [];
    const map = {};
    activeCmps.forEach(c => {
      if (!c.assigned_uid) return;
      const uid = String(c.assigned_uid);
      if (!map[uid]) {
        const user = users.find(u => String(u.id) === uid);
        map[uid] = { id: uid, name: user?.name || `Agent #${uid}`, count: 0 };
      }
      map[uid].count++;
    });
    return Object.values(map).sort((a, b) => b.count - a.count);
  })();

  const sourceList = (filter === 'mine') ? activeAssigned
    : (filter === 'assigned' && selectedAgent) ? activeCmps.filter(c => String(c.assigned_uid) === String(selectedAgent.id))
    : activeCmps;

  const displayed = sourceList
    .filter(c => {
      if (filter === 'assigned' && !selectedAgent) return false;
      if (filter === 'overdue')    return c.days_overdue > 0;
      if (filter === 'today')      return today.some(t => t.id === c.id);
      if (filter === 'unassigned') return !c.assigned_uid;
      return true; // 'all', 'mine', 'assigned' (with selectedAgent)
    })
    .filter(c => {
      if (!search.trim()) return true;
      const s = search.toLowerCase();
      return (c.complaintno || '').toLowerCase().includes(s)
          || (c.store_code  || '').toLowerCase().includes(s)
          || (c.store_name  || '').toLowerCase().includes(s)
          || (c.productname || '').toLowerCase().includes(s)
          || (c.vendorname  || '').toLowerCase().includes(s);
    })
    .filter(c => {
      if (!dateFilter) return true;
      return String(c.closuredate || '').startsWith(dateFilter);
    })
    .sort((a, b) => {
      const da = new Date(a.closuredate || '9999-12-31');
      const db = new Date(b.closuredate || '9999-12-31');
      return sortOrder === 'oldest' ? da - db : db - da;
    }
    );

  // EDC date picker constraints
  const minDate = new Date().toISOString().split('T')[0];
  const isPaymentCycle = delaySub === 'Payment under process';
  const currentSubTat = delaySub
    ? ((delayReasons[delayMain] || []).find(r => r.label === delaySub)?.tat ?? null)
    : null;
  const maxDate = (() => {
    if (isPaymentCycle) return nextPaymentCycleDate().toISOString().split('T')[0];
    // Use delay reason TAT if available, else fall back to complaint's original TAT
    const tatDays = currentSubTat ?? (selected ? Number(selected.tat || 0) : 0);
    if (!tatDays) return undefined;
    const d = new Date(); d.setDate(d.getDate() + tatDays);
    return d.toISOString().split('T')[0];
  })();

  const handleSubmit = async () => {
    if (!selected) return;
    if ((action === 'Partially Closed' || action === 'Escalated' || action === 'Closed' || action === 'Updated') && !newEdc) {
      showToast('Date of closure is required', 'err'); return;
    }
    if (!remarks.trim() && action !== 'Closed' && action !== 'Not Connected') {
      showToast('Please add remarks', 'err'); return;
    }

    setSubmitting(true);
    try {
      const uid = currentUser?.id || 1;
      const nextLevel = (selected.escalationlevel || 0) + 1;
      let res;

      if (action === 'Not Connected') {
        const hoEmail = (HO_POC[selected.productname] || HO_POC['DEFAULT'])?.email || '';
        res = await vmm.notConnected({
          complaintId: selected.id,
          complaintno: selected.complaintno,
          remarks: 'Call initiated however could not be connected. Hence, we have sent a followup email for status update',
          uid,
          txnId,
          mobileCalled,
          newClosureDate: newEdc || '',
          escalationLevel: nextLevel,
          hoEmail,
          delayMain,
          delaySub,
        });
      } else if (action === 'Updated') {
        res = await vmm.updateComplaint({
          complaintId:    selected.id,
          followupMethod: 'EDC Followup',
          newClosureDate: newEdc,
          delayMain, delaySub,
          remarks,
          uid,
        });
      } else if (action === 'Note') {
        res = await vmm.logEmailActivity({
          complaintNo: selected.complaintno,
          remarks,
          newStatus: selected.current_status || 'Open',
          uid,
        });
      } else {
        res = await vmm.closeComplaint({
          complaintId: selected.id,
          closureStatus: action,
          followupMethod: action === 'Updated' ? 'EDC Followup' : method,
          txnId: method === 'Call' ? txnId : '',
          mobileCalled: method === 'Call' ? mobileCalled : '',
          emailSubject: method === 'Email Reply' ? txnId : '',
          vendorTicketNo: method === 'Vendor Update' ? vendorTicket : '',
          delayMain, delaySub,
          remarks,
          uid,
          escalationLevel: nextLevel,
          newClosureDate: (action === 'Partially Closed' || action === 'Escalated') ? newEdc : '',
          closureDate: action === 'Closed' ? newEdc : '',
          closedBy:    action === 'Closed' ? closedBy : '',
        });
      }

      if (res?.success !== false && !res?.error) {
        showToast(`${selected.complaintno} updated — ${action}`, 'ok');

        // Queue email notification → SharePoint → Power Automate
        if (['Not Connected', 'Escalated', 'Partially Closed', 'Closed'].includes(action)) {
          const ccParts = [selected.fm_email, selected.storeemail].filter(Boolean);
          vmm.queueEmail({
            complaint_no: selected.complaintno,
            cc_emails:    ccParts.join(';'),
            email_body:   `Complaint ${selected.complaintno} — ${selected.store_code} ${bufStr(selected.store_name)}\nAction: ${action}\nRemarks: ${remarks || '—'}\nEDC: ${newEdc || selected.closuredate || '—'}`,
            trigger_type: action === 'Not Connected' ? 'NC' : action === 'Escalated' ? 'Escalation' : 'Connected',
          }).catch(() => {});
        }

        if (autoModeRef.current) {
          syncAutoCallState('idle');
          setRedialCtx('done');
          setShowRedialModal(true);
        }

        // Email is sent server-side inside vmm-not-connected PHP endpoint

        // Track this complaint as updated + find next in store panel
        const doneId = selected.id;
        const updatedIds = new Set([...storeUpdatedIds, doneId]);
        setStoreUpdatedIds(updatedIds);

        const nextInStore = storeComplaints.find(
          c => c.id !== doneId && !updatedIds.has(c.id) && !['Closed','Resolved'].includes(c.current_status)
        );

        if (action === 'Closed' || action === 'Resolved') {
          setComplaints(prev        => prev.filter(c => c.id !== doneId));
          setAssignedComplaints(prev => prev.filter(c => c.id !== doneId));
          setStoreComplaints(prev   => prev.filter(c => c.id !== doneId));
          vmm.sendClosureEmail({
            storeCode:     selected.store_code   || '',
            storeName:     bufStr(selected.store_name) || '',
            storeEmail:    selected.storeemail   || '',
            fmEmail:       selected.fm_email     || '',
            fmName:        selected.fm_name      || '',
            productName:   bufStr(selected.productname) || '',
            complaintno:   selected.complaintno  || '',
            closureStatus: action,
            closureDate:   newEdc || new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' }),
            closedBy,
            remarks,
          }).catch(() => {});
          if (nextInStore) {
            selectComplaint({ ...nextInStore, store_code: selected.store_code, storeemail: selected.storeemail, fm_email: selected.fm_email, fm_name: selected.fm_name }, true);
          } else {
            setSelected(null);
          }
        } else if (action === 'Updated') {
          // Update EDC: keep complaint in list, update closuredate + last remark in local state
          const edcUpdate = { closuredate: newEdc, last_remark: remarks, last_delay_main: delayMain, last_delay_sub: delaySub };
          setComplaints(prev       => prev.map(c => c.id !== doneId ? c : { ...c, ...edcUpdate }));
          setAssignedComplaints(prev => prev.map(c => c.id !== doneId ? c : { ...c, ...edcUpdate }));
          setSelected(prev => prev ? { ...prev, ...edcUpdate } : null);
        } else if (action === 'Note') {
          // Note: keep complaint in list, just reload logs
          setSelected(prev => prev ? { ...prev } : null);
          setLogsLoading(true);
          vmm.getComplaintDetail(doneId)
            .then(r => { if (r.success) setLogs((r.logs || []).map(l => ({ ...l, status: bufStr(l.status), remarks: bufStr(l.remarks) }))); })
            .catch(() => {})
            .finally(() => setLogsLoading(false));
        } else {
          // NC / Escalated / Partially Closed
          setComplaints(prev       => prev.filter(c => c.id !== doneId));
          setAssignedComplaints(prev => prev.filter(c => c.id !== doneId));
          setStoreComplaints(prev  => prev.filter(c => c.id !== doneId));
          if (nextInStore) {
            selectComplaint({ ...nextInStore, store_code: selected.store_code, storeemail: selected.storeemail, fm_email: selected.fm_email, fm_name: selected.fm_name }, true);
          } else {
            setSelected(null);
          }
        }
      } else {
        showToast(res?.message || res?.error || 'Update failed', 'err');
      }
    } catch {
      showToast('Connection error. Please try again.', 'err');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fu-page">
      {toast && <div className={`fu-toast fu-toast-${toast.type}`}>{toast.msg}</div>}

      {/* ── Header ── */}
      <div className="fu-header">
        <div>
          <h1 className="fu-title">Follow-up Complaints</h1>
          <p className="fu-subtitle">Open cases requiring action</p>
        </div>
        <div className="fu-header-stats">
          <div className="fu-hstat fu-hstat-red">
            <span>{overdue.length}</span>
            Overdue
            {(() => {
              const oldest = overdue.reduce((o, c) => !o || new Date(c.closuredate) < new Date(o.closuredate) ? c : o, null);
              return oldest ? <div className="fu-hstat-sub">since {fmtDate(oldest.closuredate)}</div> : null;
            })()}
          </div>
          <div className="fu-hstat fu-hstat-amber"><span>{today.length}</span>Due Today</div>
          <div className="fu-hstat fu-hstat-blue"><span>{dueTotal.length}</span>Total Open</div>
        </div>
      </div>

      {/* ── Self-assign button (agents only) ── */}
      {!isAdmin && (
        <div className="fu-selfassign-bar">
          <button
            className="fu-selfassign-btn"
            onClick={handleSelfAssign}
            disabled={selfAssigning || activeAssigned.length > 0}
            title={activeAssigned.length > 0 ? 'Complete your current cases before picking new ones' : 'Auto-assign next 10 stores to yourself'}
          >
            {selfAssigning ? '⏳ Assigning…' : activeAssigned.length > 0 ? `📋 ${new Set(activeAssigned.map(c => c.store_code)).size} store(s) in progress` : '⚡ Pick My Cases'}
          </button>
          {activeAssigned.length > 0 && (
            <span className="fu-selfassign-hint">Complete all assigned cases to unlock</span>
          )}
        </div>
      )}

      <div className="fu-body">

        {/* ── Left: Complaint List ── */}
        <div className="fu-list-panel">
          <div className="fu-list-toolbar">
            <div className="fu-filter-tabs">
              {(isAdmin
                ? [['all','All'], ['overdue','Overdue'], ['today','Due Today'], ['unassigned','Unassigned'], ['assigned','All Assigned']]
                : [['all','All'], ['overdue','Overdue'], ['today','Due Today'], ['mine','Assigned to Me']]
              ).map(([k,l]) => (
                <button key={k} className={`fu-ftab${filter===k?' active':''}`} onClick={() => { setFilter(k); setAssignMode(false); setSelectedIds(new Set()); setSelectedAgent(null); }}>{l}</button>
              ))}
            </div>
            {isAdmin && filter !== 'assigned' && (
              <button
                className={`fu-assign-toggle${assignMode ? ' active' : ''}`}
                onClick={() => { setAssignMode(a => !a); setSelectedIds(new Set()); setAssignUserId(''); }}
              >
                {assignMode ? '✕ Cancel' : '⊕ Assign'}
              </button>
            )}
            {assignMode && (
              <div className="fu-quickselect">
                <div className="fu-qs-header">
                  <span className="fu-qs-label">Quick Select</span>
                  {selectedIds.size > 0
                    ? <button className="fu-qs-clear" onClick={() => setSelectedIds(new Set())}>✕ Clear ({selectedIds.size})</button>
                    : <span className="fu-qs-hint">Select complaints below or use filters</span>
                  }
                </div>

                <div className="fu-qs-presets">
                  <button className="fu-qs-btn" onClick={() => selectByEdc(edc => edc === daysAgo(1))}>Yesterday</button>
                  <button className="fu-qs-btn" onClick={() => selectByEdc(edc => edc >= daysAgo(6) && edc <= todayStr())}>Last 6 days</button>
                  <button className="fu-qs-btn" onClick={() => selectByEdc(edc => edc >= daysAgo(30) && edc <= todayStr())}>Last 30 days</button>
                  <span className="fu-qs-divider" />
                  <select className="fu-qs-mode" value={qsMode} onChange={e => { setQsMode(e.target.value); setQsDate1(''); setQsDate2(''); }}>
                    <option value="after">After date</option>
                    <option value="before">Before date</option>
                    <option value="between">Between dates</option>
                    <option value="custom">Specific date</option>
                  </select>
                  <input type="date" className="fu-qs-date" value={qsDate1} onChange={e => setQsDate1(e.target.value)} />
                  {qsMode === 'between' && <>
                    <span className="fu-qs-to">–</span>
                    <input type="date" className="fu-qs-date" value={qsDate2} onChange={e => setQsDate2(e.target.value)} />
                  </>}
                  <button className="fu-qs-apply" onClick={handleQsApply} disabled={!qsDate1 || (qsMode === 'between' && !qsDate2)}>+ Add</button>
                  <span className="fu-qs-divider" />
                  <span className="fu-qs-group-label">Month</span>
                  <input type="month" className="fu-qs-date" onChange={e => { selectByMonth(e.target.value); e.target.value = ''; }} />
                </div>
              </div>
            )}
            {assignMode && selectedIds.size > 0 && (
              <div className="fu-assign-bar">
                <span className="fu-assign-count">{selectedIds.size} selected</span>
                <select className="fu-assign-user" value={assignUserId} onChange={e => setAssignUserId(e.target.value)}>
                  <option value="">— Assign to —</option>
                  {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                <button className="fu-assign-btn" onClick={handleAssign} disabled={!assignUserId || submitting}>
                  {submitting ? 'Assigning…' : 'Assign →'}
                </button>
              </div>
            )}
            <input
              className="fu-search"
              placeholder="Search complaint / store / product…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <div className="fu-list-controls">
              <input
                type="date"
                className="fu-date-filter"
                title="Filter by EDC date"
                value={dateFilter}
                onChange={e => setDateFilter(e.target.value)}
              />
              {dateFilter && (
                <button className="fu-clear-date" onClick={() => setDateFilter('')} title="Clear date filter">✕</button>
              )}
              <button
                className={`fu-sort-btn${sortOrder === 'oldest' ? ' active' : ''}`}
                onClick={() => setSortOrder(o => o === 'oldest' ? 'newest' : 'oldest')}
                title={sortOrder === 'oldest' ? 'Showing oldest first — click for newest' : 'Showing newest first — click for oldest'}
              >
                {sortOrder === 'oldest' ? '↑ Oldest' : '↓ Newest'}
              </button>
              <button
                className={`fu-sort-btn${compactView ? ' active' : ''}`}
                onClick={() => setCompactView(v => !v)}
                title={compactView ? 'Switch to individual complaint view' : 'Switch to compact store view'}
              >
                {compactView ? '≡ Detail' : '⊞ Store'}
              </button>
            </div>
          </div>

          {filter === 'mine' && !autoMode && (
            <button
              className="fu-autodial-start"
              onClick={startAutoDial}
              disabled={assignedComplaints.filter(c => !['Closed','Resolved'].includes(c.current_status)).length === 0}
            >
              ⚡ Start Auto-Dial
              {assignedComplaints.length > 0
                ? ` (${assignedComplaints.filter(c => !['Closed','Resolved'].includes(c.current_status)).length} cases)`
                : ' — no cases assigned yet'}
            </button>
          )}

          {filter === 'assigned' && selectedAgent && (
            <div className="fu-agent-back-bar">
              <button className="fu-agent-back-btn" onClick={() => setSelectedAgent(null)}>← All Assigned</button>
              <span className="fu-agent-back-name">{selectedAgent.name}</span>
              <span className="fu-agent-back-count">{displayed.length} complaint{displayed.length !== 1 ? 's' : ''}</span>
            </div>
          )}

          {filter === 'assigned' && !selectedAgent ? (
            agentSummary.length === 0
              ? <div className="fu-list-empty">No complaints assigned yet.</div>
              : <div className="fu-agent-cards">
                  {agentSummary.map(a => (
                    <div key={a.id} className="fu-agent-card" onClick={() => setSelectedAgent(a)}>
                      <span className="fu-agent-card-name">{a.name}</span>
                      <span className="fu-agent-card-count">{a.count}</span>
                      <span className="fu-agent-card-label">complaint{a.count !== 1 ? 's' : ''}</span>
                    </div>
                  ))}
                </div>
          ) : (loading && filter !== 'mine') || (assignedLoading && filter === 'mine') ? (
            <div className="fu-list-empty">Loading…</div>
          ) : displayed.length === 0 ? (
            <div className="fu-list-empty">
              {filter === 'mine' ? 'No complaints assigned to you.'
                : filter === 'assigned' ? 'No complaints for this agent.'
                : 'No complaints found.'}
            </div>
          ) : compactView ? (() => {
            // Build store groups
            const storeMap = new Map();
            for (const c of displayed) {
              const key = c.store_code || '—';
              if (!storeMap.has(key)) storeMap.set(key, { store_code: c.store_code, store_name: bufStr(c.store_name), fm_name: c.fm_name || c.fmname || '', complaints: [], overdue: 0, minEdc: null, assignedUids: new Set() });
              const g = storeMap.get(key);
              g.complaints.push(c);
              if ((c.days_overdue ?? 0) > 0) g.overdue++;
              if (c.assigned_uid != null) g.assignedUids.add(c.assigned_uid);
              const edc = c.closuredate || c.edc || null;
              if (edc && (!g.minEdc || edc < g.minEdc)) g.minEdc = edc;
            }
            // Badge counts reflect ALL active complaints at the store (matches drill-down)
            for (const [key, g] of storeMap) {
              const all = activeCmps.filter(c => (c.store_code || '—') === key);
              g.totalCount   = all.length;
              g.totalOverdue = all.filter(c => (c.days_overdue ?? 0) > 0).length;
            }
            const groups = [...storeMap.values()].sort((a, b) => {
              const da = new Date(a.minEdc || '9999-12-31');
              const db = new Date(b.minEdc || '9999-12-31');
              return sortOrder === 'oldest' ? da - db : db - da;
            });
            // In assign mode hide stores already assigned to any agent
            const displayGroups = assignMode ? groups.filter(g => g.assignedUids.size === 0) : groups;
            return (
              <div className="fu-list">
                {displayGroups.map(g => {
                  const allSel = assignMode && g.complaints.length > 0 && g.complaints.every(c => selectedIds.has(c.id));
                  const someSel = assignMode && !allSel && g.complaints.some(c => selectedIds.has(c.id));
                  return (
                    <div
                      key={g.store_code}
                      className={`fu-store-group-row${allSel ? ' fu-row-selected' : ''}${someSel ? ' fu-row-partial' : ''}`}
                      onClick={() => {
                        if (assignMode) {
                          setSelectedIds(prev => {
                            const next = new Set(prev);
                            if (allSel) g.complaints.forEach(c => next.delete(c.id));
                            else g.complaints.forEach(c => next.add(c.id));
                            return next;
                          });
                        } else {
                          selectComplaint(g.complaints[0]);
                        }
                      }}
                    >
                      {assignMode && (
                        <input
                          type="checkbox"
                          className="fu-row-check"
                          readOnly
                          checked={allSel}
                          ref={el => { if (el) el.indeterminate = someSel; }}
                          onClick={e => e.stopPropagation()}
                        />
                      )}
                      <div className="fu-sgr-main">
                        <span className="fu-sgr-code">{g.store_code}</span>
                        <span className="fu-sgr-name">{g.store_name}</span>
                      </div>
                      <div className="fu-sgr-meta">
                        {g.totalOverdue > 0 && <span className="fu-badge fu-badge-red">{g.totalOverdue} overdue</span>}
                        {(g.totalCount - g.totalOverdue) > 0 && <span className="fu-badge fu-badge-blue">{g.totalCount - g.totalOverdue} pending</span>}
                      </div>
                      {g.fm_name && <div className="fu-sgr-fm">FM: {g.fm_name}</div>}
                    </div>
                  );
                })}
              </div>
            );
          })() : (
            <div className="fu-list">
              {displayed.map(c => (
                <div
                  key={c.id}
                  className={`fu-row${selected?.id === c.id ? ' active' : ''}${c.days_overdue > 0 ? ' overdue' : ''}${assignMode && selectedIds.has(c.id) ? ' fu-row-selected' : ''}`}
                  onClick={() => {
                    if (assignMode) {
                      setSelectedIds(prev => {
                        const next = new Set(prev);
                        next.has(c.id) ? next.delete(c.id) : next.add(c.id);
                        return next;
                      });
                    } else {
                      selectComplaint(c);
                    }
                  }}
                >
                  {assignMode && (
                    <input type="checkbox" className="fu-row-check" readOnly checked={selectedIds.has(c.id)} onClick={e => e.stopPropagation()} />
                  )}
                  <div className="fu-row-top">
                    <span className="fu-row-no">{c.complaintno}</span>
                    <div className="fu-row-badges">
                      {c.days_overdue > 0 && <span className="fu-badge fu-badge-red">{c.days_overdue}d late</span>}
                      {c.nc_count > 0 && <span className="fu-badge fu-badge-orange">NC×{c.nc_count}</span>}
                      <span className={`fu-badge fu-badge-status-${(c.current_status||'Open').toLowerCase().replace(/\s+/g,'-')}`}>
                        {c.current_status || 'Open'}
                      </span>
                    </div>
                  </div>
                  <div className="fu-row-store">{c.store_code} · {bufStr(c.store_name)}</div>
                  <div className="fu-row-product">{bufStr(c.productname)} {c.vendorname ? `· ${c.vendorname}` : ''}</div>
                  <div className="fu-row-edc">EDC: {fmtDate(c.closuredate)}</div>
                  {c.last_delay_main && (
                    <div className="fu-row-delay">⏳ {c.last_delay_main}{c.last_delay_sub ? ` — ${c.last_delay_sub}` : ''}</div>
                  )}
                  {filter === 'assigned' && selectedAgent && (
                    <button
                      className="fu-unassign-btn"
                      onClick={e => { e.stopPropagation(); handleUnassign(c.id); }}
                      title="Remove assignment"
                    >✕ Unassign</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── Redial / Continue Modal ── */}
        {showRedialModal && (
          <div className="fu-redial-overlay">
            <div className="fu-redial-modal">
              <div className="fu-rm-icon">
                {redialCtx === 'processing' ? '⏳'
                  : redialCtx === 'done'    ? '✅'
                  : redialCtx === 'nc'      ? '📵' : '⚠️'}
              </div>
              <h3 className="fu-rm-title">
                {redialCtx === 'processing'   ? 'Not Connected'
                  : redialCtx === 'done'      ? 'Submitted!'
                  : redialCtx === 'nc'        ? 'Not Connected — Logged'
                  : 'Call Ended'}
              </h3>
              <p className="fu-rm-body">
                {redialCtx === 'processing'   ? 'Updating case & sending email…'
                  : redialCtx === 'done'      ? 'Follow-up logged. What next?'
                  : redialCtx === 'nc'        ? 'NC logged & email queued. What next?'
                  : 'Call ended before submission. Continue will log this as NC.'}
              </p>
              {redialCtx !== 'processing' && (
              <div className="fu-rm-btns">
                <button className="fu-rm-redial" onClick={handleRedial}>📞 Redial</button>
                {redialCtx === 'disconnected' && storeEmpQueueRef.current.length > storeEmpIdxRef.current + 1 && (
                  <button className="fu-rm-redial" onClick={handleTryAlternate}>🔄 Try alternate</button>
                )}
                <button className="fu-rm-next" onClick={handleContinueNext}>
                  {redialCtx === 'disconnected' ? '📵 NC & Next' : '→ Next'}
                </button>
              </div>
              )}
              {redialCtx !== 'processing' && (
              <button className="fu-rm-stop" onClick={stopAutoDial}>⏹ Stop Auto-Dial</button>
              )}
            </div>
          </div>
        )}

        {/* ── All-Inactive Email Modal ── */}
        {inactiveModal.show && (
          <div className="fu-redial-overlay">
            <div className="fu-redial-modal" style={{ maxWidth: 420 }}>
              <div className="fu-rm-icon">📧</div>
              <h3 className="fu-rm-title">All Contacts Inactive</h3>
              <p className="fu-rm-body" style={{ marginBottom: 12 }}>
                No active numbers for <strong>{inactiveModal.complaint?.store_code} — {inactiveModal.complaint?.store_name}</strong>.<br/>Send an email to the store?
              </p>
              <div style={{ display:'flex', flexDirection:'column', gap:8, textAlign:'left', marginBottom:14 }}>
                <div>
                  <label style={{ fontSize:11, fontWeight:700, color:'#64748b', display:'block', marginBottom:3 }}>TO</label>
                  <input
                    className="fu-input"
                    value={inactiveModal.to}
                    onChange={e => setInactiveModal(prev => ({ ...prev, to: e.target.value }))}
                    placeholder="Store email"
                  />
                </div>
                <div>
                  <label style={{ fontSize:11, fontWeight:700, color:'#64748b', display:'block', marginBottom:3 }}>CC (comma-separated)</label>
                  <input
                    className="fu-input"
                    value={inactiveModal.cc}
                    onChange={e => setInactiveModal(prev => ({ ...prev, cc: e.target.value }))}
                    placeholder="e.g. manager@company.com, hoteam@company.com"
                  />
                </div>
              </div>
              <div className="fu-rm-btns">
                <button className="fu-rm-next" onClick={handleInactiveEmailSend} disabled={!inactiveModal.to}>📧 Send & Next</button>
                <button className="fu-rm-redial" onClick={handleInactiveEmailSkip}>⏭ Skip</button>
              </div>
              <button className="fu-rm-stop" onClick={stopAutoDial}>⏹ Stop Auto-Dial</button>
            </div>
          </div>
        )}

        {/* ── Right: Action Panel ── */}
        <div className="fu-action-panel">
          {/* Auto-dial banner */}
          {autoMode && (
            <div className={`fu-ad-banner fu-ad-${autoCallState}`}>
              <div className="fu-ad-top">
                <div className="fu-ad-progress">
                  <span className="fu-ad-label">⚡ Auto-Dial</span>
                  <span className="fu-ad-count">{autoIndex + 1} / {autoQueue.length}</span>
                  <span className="fu-ad-cno">{autoQueue[autoIndex]?.complaintno}</span>
                </div>
                <button className="fu-ad-stop" onClick={stopAutoDial}>⏹ Stop</button>
              </div>
              {autoCallState === 'dialing' && (
                <div className="fu-ad-actions">
                  <div className="fu-ad-ringing">
                    📡 Dialing
                    {dialingEmp && <span className="fu-ad-emp"> {dialingEmp.name} ({dialingEmp.designation || 'Store'}) — {dialingEmp.num}</span>}
                    <span className="fu-ad-hint-sub"> — fill in details while waiting</span>
                  </div>
                </div>
              )}
              {autoCallState === 'form' && (
                <div className="fu-ad-form-hint">
                  📞 Call in progress
                  {dialingEmp && <span className="fu-ad-emp"> — {dialingEmp.name} ({dialingEmp.designation || 'Store'})</span>}
                  <span className="fu-ad-hint-sub"> — fill in details and submit</span>
                </div>
              )}
              {(autoCallState === 'auto-nc' || autoCallState === 'idle') && autoMode && (
                <div className="fu-ad-form-hint fu-ad-processing">⏳ Processing…</div>
              )}
            </div>
          )}

          {!selected ? (
            <div className="fu-no-selection">
              <div className="fu-no-sel-icon">↖</div>
              <p>Select a complaint from the list to start follow-up</p>
            </div>
          ) : (
            <>
              {/* Complaint summary card */}
              <div className="fu-complaint-card">
                <div className="fu-cc-top">
                  <span className="fu-cc-no">{selected.complaintno}</span>
                  <span className={`fu-badge fu-badge-status-${(selected.current_status||'Open').toLowerCase().replace(/\s+/g,'-')}`}>
                    {selected.current_status || 'Open'}
                  </span>
                  {selected.days_overdue > 0 && (
                    <span className="fu-badge fu-badge-red">{selected.days_overdue}d overdue</span>
                  )}
                </div>
                <div className="fu-cc-grid">
                  <div className="fu-cc-field"><span>Store</span><strong>{selected.store_code} — {bufStr(selected.store_name)}</strong></div>
                  {(selected.store_address || selected.store_city) && (
                    <div className="fu-cc-field fu-cc-field-full"><span>Address</span><strong>{[selected.store_address, selected.store_city].filter(Boolean).join(', ')}</strong></div>
                  )}
                  <div className="fu-cc-field"><span>Product</span><strong>{bufStr(selected.productname)} ({selected.producttype})</strong></div>
                  <div className="fu-cc-field"><span>Vendor</span><strong>{selected.vendorname || '—'}</strong></div>
                  <div className="fu-cc-field"><span>Location</span><strong>{selected.productlocation || '—'}</strong></div>
                  <div className="fu-cc-field"><span>FM</span><strong>{selected.fm_name || '—'} {selected.fm_email ? `· ${selected.fm_email}` : ''}</strong></div>
                  <div className="fu-cc-field fu-cc-field-full">
                    <span>Call Queue</span>
                    <div className="fu-call-queue">
                      {storeEmployees.length === 0 ? (
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>Loading…</span>
                      ) : (() => {
                        const rows = [];
                        storeEmployees.forEach(emp => {
                          const active = String(emp.status) === '1';
                          if (emp.mobileno && emp.mobileno !== '0') rows.push({ name: emp.name, desig: emp.designation, num: emp.mobileno, active });
                          if (emp.alternative && emp.alternative !== '0') rows.push({ name: emp.name, desig: `${emp.designation} (Alt)`, num: emp.alternative, active });
                        });
                        return rows.filter(r => r.num).map((r, i) => {
                          const clean = r.num.replace(/\D/g, '');
                          const called = calledNums.has(clean);
                          return (
                            <div key={i} className={`fu-cq-row${called ? ' fu-cq-called' : ''}${!r.active ? ' fu-cq-inactive' : ''}`}>
                              <span className="fu-cq-idx">{i + 1}</span>
                              <div className="fu-cq-info">
                                <span className="fu-cq-label">{r.desig ? `${r.desig} — ` : ''}{r.name}</span>
                                <span className="fu-cq-num">{r.num}</span>
                              </div>
                              <span className={`fu-cq-status-tag ${r.active ? 'fu-cq-tag-active' : 'fu-cq-tag-inactive'}`}>{r.active ? 'Active' : 'Inactive'}</span>
                              <button
                                className={`fu-call-btn${called ? ' fu-call-btn-done' : ''}`}
                                onClick={() => handleCallStore(r.num)}
                                disabled={!r.active}
                                title={!r.active ? 'Inactive — will not be called' : called ? `Called — dial again` : `Call ${r.num}`}
                              >
                                {called ? '✓ Retry' : '📞 Call'}
                              </button>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                  <div className="fu-cc-field"><span>EDC</span><strong style={{ color: selected.days_overdue > 0 ? '#dc2626' : 'inherit' }}>{fmtDate(selected.closuredate)}</strong></div>
                  {selected.last_delay_main && (
                    <div className="fu-cc-field"><span>Delay Reason</span><strong style={{ color:'#92400e' }}>{selected.last_delay_main}{selected.last_delay_sub ? ` — ${selected.last_delay_sub}` : ''}</strong></div>
                  )}
                  {(() => {
                    const reminderCount = logs.filter(l => l.status === 'Escalated').length;
                    if (reminderCount === 0) return null;
                    const over = reminderCount >= 3;
                    return (
                      <div className="fu-cc-field">
                        <span>Reminders Sent</span>
                        <strong style={{ color: over ? '#dc2626' : '#92400e', display:'flex', alignItems:'center', gap:6 }}>
                          {reminderCount}
                          {over && <span style={{ fontSize:11, background:'#fef2f2', color:'#dc2626', border:'1px solid #fecaca', borderRadius:4, padding:'1px 6px' }}>3+ — close from our side</span>}
                        </strong>
                      </div>
                    );
                  })()}
                </div>
                {selected.last_remark && (
                  <div className="fu-cc-last-remark">Last: {bufStr(selected.last_remark)}</div>
                )}
              </div>

              {/* ── Store Complaints Panel ── */}
              {(storeLoading || storeComplaints.length > 0) && (
                <div className="fu-store-panel">
                  <div className="fu-store-panel-title">
                    <span>All open complaints at this store{storeComplaints.length > 0 ? ` (${storeComplaints.length})` : ''}
                      {storeUpdatedIds.size > 0 && (
                        <span style={{ marginLeft:8, fontSize:11, background: storeUpdatedIds.size >= storeComplaints.length ? '#dcfce7' : '#fef9c3', color: storeUpdatedIds.size >= storeComplaints.length ? '#15803d' : '#92400e', border: `1px solid ${storeUpdatedIds.size >= storeComplaints.length ? '#86efac' : '#fcd34d'}`, borderRadius:4, padding:'1px 7px', fontWeight:600 }}>
                          {storeUpdatedIds.size} of {storeComplaints.length} updated{storeUpdatedIds.size >= storeComplaints.length ? ' ✓' : ''}
                        </span>
                      )}
                    </span>
                    {storeLoading && <span className="fu-store-loading"> Loading…</span>}
                    {!storeLoading && storeComplaints.length > 0 && (
                      <button
                        className="fu-bulk-nc-btn"
                        onClick={handleBulkNC}
                        disabled={submitting}
                        title="Log Not Connected for all open complaints at this store and send one consolidated email"
                      >
                        📵 Mark All NC ({storeComplaints.length})
                      </button>
                    )}
                  </div>
                  {storeComplaints.length > 0 && (
                    <table className="fu-store-table">
                      <tbody>
                        {storeComplaints.map(c => (
                          <tr key={c.id} className={`${c.id === selected?.id ? 'fu-store-row-active' : ''} ${storeUpdatedIds.has(c.id) ? 'fu-store-row-done' : ''}`} onClick={() => selectComplaint({ ...selected, ...c, store_code: selected.store_code }, true)}>
                            <td className="fu-st-no">{bufStr(c.complaintno)}</td>
                            <td className="fu-st-prod">{bufStr(c.productname)}</td>
                            <td className="fu-st-edc">{fmtDate(c.edc)}</td>
                            <td className="fu-st-late">
                              {parseInt(c.days_overdue) > 0
                                ? <span className="fu-badge fu-badge-red">{c.days_overdue}d late</span>
                                : <span className="fu-badge fu-badge-status-open">Due</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* ── Case History ── */}
              <div className="fu-history">
                <div className="fu-history-title">
                  Case History
                  {logsLoading && <span className="fu-history-loading"> Loading…</span>}
                  {!logsLoading && <span className="fu-history-count">{logs.length} entries</span>}
                </div>
                {!logsLoading && logs.length === 0 ? (
                  <div className="fu-history-empty">No activity recorded yet.</div>
                ) : (
                  <table className="fu-log-table">
                    <thead>
                      <tr>
                        <th>Date / Time</th>
                        <th>Remarks</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.map((l, i) => {
                        const sc         = STATUS_COLORS[l.status] || 'blue';
                        const dMain      = bufStr(l.reasonfordelay);
                        const dSub       = bufStr(l.subreasonfordelay);
                        const escEdc     = bufStr(l.closuredate) || (l.fupdonevia === 'EDC Followup' ? (() => { const m = (bufStr(l.remarks)||'').match(/EDC updated to (\d{4}-\d{2}-\d{2})/); return m ? m[1] : null; })() : null);
                        const closeEdc   = bufStr(l.closureinformdate);
                        return (
                          <tr key={l.id || i}>
                            <td className="fu-log-date">
                              {fmtDateTime(l.created)}
                              {bufStr(l.updated_by) && <div style={{ marginTop:2, fontSize:10, color:'var(--fu-muted,#6b7280)' }}>{bufStr(l.updated_by)}</div>}
                            </td>
                            <td className="fu-log-remarks">
                              <div>{bufStr(l.remarks) || '—'}</div>
                              {dMain && (
                                <div style={{ marginTop:4 }}>
                                  <span style={{ display:'inline-block', padding:'2px 8px', borderRadius:6, fontSize:10, fontWeight:700, background:'#fef3c7', color:'#92400e' }}>
                                    ⏳ {dMain}{dSub ? ` — ${dSub}` : ''}
                                  </span>
                                </div>
                              )}
                              {escEdc && (
                                <div style={{ marginTop:3, fontSize:11, color:'#6d28d9' }}>
                                  📅 EDC — <strong>{fmtDate(escEdc)}</strong>
                                </div>
                              )}
                              {closeEdc && (
                                <div style={{ marginTop:3, fontSize:11, color:'#16a34a' }}>
                                  ✓ Closure date — <strong>{fmtDate(closeEdc)}</strong>
                                </div>
                              )}
                            </td>
                            <td><span className={`fu-log-status fu-log-status-${sc}`}>{l.status || 'Open'}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* ── Action Form ── */}
              <div className="fu-form">
                <div className="fu-form-section-title">Follow-up Action</div>

                {/* Method — hidden for Not Connected (always Call) */}
                {action !== 'Not Connected' && (
                  <div className="fu-form-row">
                    <label className="fu-label">Follow-up Method</label>
                    <div className="fu-method-btns">
                      {[['Call','📞'], ['Email Reply','📧'], ['Vendor Update','🏭']].map(([m, icon]) => (
                        <button key={m} className={`fu-method-btn${method===m?' active':''}`} onClick={() => setMethod(m)}>
                          {icon} {m}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {method === 'Call' && (
                  <div className="fu-two-col">
                    <div className="fu-form-field">
                      <label className="fu-label">TXN / Call ID</label>
                      <input className="fu-input" placeholder="SparkTG TXN ID" value={txnId} onChange={e => setTxnId(e.target.value)} />
                    </div>
                    <div className="fu-form-field">
                      <label className="fu-label">Mobile Called</label>
                      <input className="fu-input" placeholder="Number dialled" value={mobileCalled} onChange={e => setMobileCalled(e.target.value)} />
                    </div>
                  </div>
                )}
                {method === 'Email Reply' && (
                  <div className="fu-form-field">
                    <label className="fu-label">Email Subject / Reference</label>
                    <input className="fu-input" placeholder="Subject of email sent" value={txnId} onChange={e => setTxnId(e.target.value)} />
                  </div>
                )}
                {method === 'Vendor Update' && (
                  <div className="fu-form-field">
                    <label className="fu-label">Vendor Ticket No</label>
                    <input className="fu-input" placeholder="Vendor's ticket / reference number" value={vendorTicket} onChange={e => setVendorTicket(e.target.value)} />
                  </div>
                )}

                {/* Status */}
                <div className="fu-form-row">
                  <label className="fu-label">Status After Follow-up</label>
                  <div className="fu-action-btns">
                    {[
                      ['Closed',           'Closed / Resolved'],
                      ['Partially Closed', 'Partially Closed'],
                      ['Escalated',        `Escalated${logs.filter(l => l.status === 'Escalated').length > 0 ? ` (${logs.filter(l => l.status === 'Escalated').length} sent)` : ''}`],
                      ['Not Connected',    'Not Connected'],
                      ['Updated',          'Update EDC'],
                    ].map(([val, lbl]) => (
                      <button
                        key={val}
                        className={`fu-action-btn fu-action-${val.toLowerCase().replace(/\s+/g,'-')}${action===val?' active':''}`}
                        onClick={() => changeAction(val)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Not Connected info */}
                {action === 'Not Connected' && (
                  <div style={{ padding: '10px 14px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, fontSize: 12, color: '#92400e', margin: '4px 0' }}>
                    ⚡ EDC auto-set to <strong>tomorrow ({newEdc})</strong>. A reminder email will be sent to the store automatically.
                  </div>
                )}

                {/* Delay reason — for Partially Closed, Escalated, Closed, Not Connected */}
                {(action === 'Partially Closed' || action === 'Escalated' || action === 'Closed' || action === 'Not Connected') && (
                  <div className="fu-two-col">
                    <div className="fu-form-field">
                      <label className="fu-label">Delay Reason — Main</label>
                      <select className="fu-select" value={delayMain} onChange={e => { setDelayMain(e.target.value); setDelaySub(''); if (action !== 'Closed') setNewEdc(''); }}>
                        <option value="">— Select —</option>
                        {Object.keys(delayReasons).map(k => <option key={k} value={k}>{k}</option>)}
                      </select>
                    </div>
                    <div className="fu-form-field">
                      <label className="fu-label">Delay Reason — Sub</label>
                      <select className="fu-select" value={delaySub} disabled={!delayMain} onChange={e => {
                        const sub = e.target.value;
                        setDelaySub(sub);
                        if (action !== 'Closed' && action !== 'Not Connected') {
                          if (sub === 'Payment under process') {
                            setNewEdc(nextPaymentCycleDate().toISOString().split('T')[0]);
                          } else {
                            const item = (delayReasons[delayMain] || []).find(r => r.label === sub);
                            if (item?.tat) {
                              const d = new Date(); d.setDate(d.getDate() + item.tat);
                              setNewEdc(d.toISOString().split('T')[0]);
                            }
                          }
                        }
                      }}>
                        <option value="">— Select —</option>
                        {(delayReasons[delayMain] || []).map(r => (
                          <option key={r.label} value={r.label}>
                            {r.tat ? `${r.label} (${r.tat}d)` : r.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {/* Date field */}
                {(action === 'Partially Closed' || action === 'Escalated' || action === 'Not Connected' || action === 'Closed') && (
                  <div className="fu-form-field">
                    <label className="fu-label">
                      {action === 'Closed'        ? 'Date of Closure (as per info received)'
                        : action === 'Not Connected' ? 'Revised EDC (Today + 3 Days)'
                        : 'New Closure Date'}
                      {action !== 'Not Connected' && <span className="fu-req"> *</span>}
                    </label>
                    <input
                      className="fu-input"
                      type="date"
                      value={newEdc}
                      min={action !== 'Closed' ? minDate : undefined}
                      max={action === 'Closed' ? minDate : maxDate}
                      onChange={e => setNewEdc(e.target.value)}
                    />
                  </div>
                )}

                {/* Case Closed By — only for Closed */}
                {action === 'Closed' && (
                  <div className="fu-form-field">
                    <label className="fu-label">Case Closed By</label>
                    <input className="fu-input" placeholder="Name of person who confirmed closure" value={closedBy} onChange={e => setClosedBy(e.target.value)} />
                  </div>
                )}

                {/* Remarks */}
                <div className="fu-form-field">
                  <label className="fu-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>Remarks {(action !== 'Closed' && action !== 'Not Connected') && <span className="fu-req">*</span>}</span>
                    <button
                      type="button"
                      className={`fu-pin-btn${pinRemarks ? ' active' : ''}`}
                      onClick={() => syncPinRemarks(!pinRemarks)}
                      title={pinRemarks ? 'Remarks pinned — same for all complaints. Click to unpin.' : 'Pin remarks to reuse across all complaints'}
                    >
                      {pinRemarks ? '📌 Pinned' : '📌 Pin for all'}
                    </button>
                  </label>
                  <textarea
                    className="fu-textarea"
                    placeholder="Add follow-up notes, vendor response, next steps…"
                    rows={3}
                    value={remarks}
                    onChange={e => setRemarks(e.target.value)}
                  />
                </div>

                <button
                  className={`fu-submit-btn${action ? ` fu-submit-${action.toLowerCase().replace(/\s+/g,'-')}` : ''}`}
                  onClick={handleSubmit}
                  disabled={submitting || !action}
                >
                  {submitting ? 'Saving…' : action ? `Submit — ${action}` : 'Select an action above'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
