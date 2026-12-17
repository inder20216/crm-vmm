import * as graph from '../auth/graphService';
import { computeMissedCalls, missedPhoneKey } from '../utils/missedCalls';

// Core CRM data is backed by SQL. During local development it is forced to the
// demo_vmm database through the Vite middleware; production keeps the live API.
// Email workflows stay on their own base so they do not accidentally hit the
// demo endpoint.
const LIVE_SQL = import.meta.env.VITE_API_BASE || 'https://automation.openmindhelpline.com/webhook';
const PHP = import.meta.env.VITE_PHP_BASE || LIVE_SQL;
const APP_BASE = import.meta.env.BASE_URL || '/';

// Dev: every SQL-backed CRM call goes to the local /demo-api middleware, which
// only accepts DB_NAME=demo_vmm. Live writes are therefore impossible locally.
const SQL = import.meta.env.DEV
  ? `${APP_BASE}demo-api`
  : (import.meta.env.VITE_SQL_API_BASE || LIVE_SQL);

// Self-hosted n8n — email workflows only (never redirected to the demo DB).
const BASE = import.meta.env.VITE_EMAIL_API_BASE || LIVE_SQL;

// Demo/test guard: outbound mail is suppressed while running in dev mode.
export const DEMO_MODE = import.meta.env.DEV && import.meta.env.VITE_ALLOW_LIVE_EMAIL !== 'true';
const demoEmailResult = (data = {}) => Promise.resolve({ success: true, demo: true, ...data });

// In dev, WIP records stay in this browser. They only hold parsed email fields
// used to continue the same case — never a live write to the email workflow.
const DEMO_WIP_KEY = 'vmm_demo_wips';
function readDemoWips() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DEMO_WIP_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
function writeDemoWips(wips) {
  localStorage.setItem(DEMO_WIP_KEY, JSON.stringify(wips));
}
function saveDemoWip(data = {}) {
  const id = String(data.emailId || data.id || '').trim();
  if (!id) return Promise.resolve({ success: false, error: 'emailId required' });
  const row = { ...data, emailId: id, id: data.id || id, updatedAt: new Date().toISOString() };
  const wips = readDemoWips();
  const at = wips.findIndex(w => String(w.emailId || w.id) === id);
  if (at >= 0) wips[at] = { ...wips[at], ...row };
  else wips.unshift(row);
  writeDemoWips(wips);
  return Promise.resolve({ success: true, wip: row });
}
function resolveDemoWip(emailId) {
  const id = String(emailId || '').trim();
  writeDemoWips(readDemoWips().filter(w => String(w.emailId || w.id) !== id));
  return Promise.resolve({ success: true });
}

// Cloud n8n — non-email workflows only
const CLOUD = import.meta.env.VITE_CLOUD_API_BASE || '/cloud-webhook';

async function throwWithServerError(r, path) {
  let serverMsg = '';
  try { serverMsg = (await r.json())?.error || ''; } catch { /* body wasn't JSON */ }
  throw new Error(serverMsg || `${path} failed: ${r.status}`);
}

async function get(base, path, params = {}) {
  const url = new URL(`${base}/${path}`, window.location.origin);
  Object.entries(params).forEach(([k, v]) => { if (v !== '' && v != null) url.searchParams.set(k, v); });
  const r = await fetch(url.toString());
  if (!r.ok) await throwWithServerError(r, path);
  return r.json();
}

// The employee endpoint only filters by `code` or `mobile`. When neither is
// available (common for store replies signed only with a name), it returns the
// full employee master, so cache that single response for the session.
let employeeListPromise = null;

async function getEmployeeList() {
  if (!employeeListPromise) {
    employeeListPromise = get(SQL, 'vmm-sp-employee')
      .then(r => r.employees || [])
      .catch(err => {
        employeeListPromise = null;
        throw err;
      });
  }
  return employeeListPromise;
}

// Full SQL employee directory, cached for the session. Unlike vmm-sp-employee
// this endpoint accepts no filter and returns every active employee, which lets
// the Call Logs page resolve contact names even when the deployed call-log API
// still returns an older payload without contact_name.
let employeeDirectoryPromise = null;
async function getEmployeeDirectory() {
  if (!employeeDirectoryPromise) {
    employeeDirectoryPromise = get(PHP, 'vmm-employees-list')
      .then(r => r.employees || [])
      .catch(() => {
        employeeDirectoryPromise = null;
        return [];
      });
  }
  return employeeDirectoryPromise;
}

function buildEmployeePhoneNames(employees) {
  const names = new Map();
  (employees || []).forEach(emp => {
    const name = String(emp.name || '').trim();
    if (!name) return;
    [emp.mobileno, emp.alternative].forEach(phone => {
      const key = missedPhoneKey(phone || '');
      if (!key) return;
      // Prefer a readable name over a numeric code-style placeholder.
      if (!names.has(key) || /^\d+$/.test(names.get(key))) names.set(key, name);
    });
  });
  return names;
}

async function post(base, path, body) {
  const r = await fetch(`${base}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) await throwWithServerError(r, path);
  return r.json();
}

// ── Missed calls — 4-round state machine ────────────────────────────────────
// `computeMissedCalls` lives in src/utils/missedCalls.js so the same rules can
// be tested and mirrored by server/webhook/index.php. Pending call-log rows are
// included: the dialer writes a row at call start, and most live rows have not
// been enriched with a SparkTG disposition.
const MISSED_LOG_CACHE_MS = 10000;
let missedLogCache = { at: 0, logs: [] };

async function getMissedCallLogs() {
  if (Date.now() - missedLogCache.at < MISSED_LOG_CACHE_MS) return missedLogCache.logs;
  const logs = [];
  const seen = new Set();
  let fetched = 0;
  for (let offset = 0; ; offset += 100) {
    const res = await get(PHP, 'vmm-call-logs', { limit: 100, offset });
    const batch = res.logs || [];
    batch.forEach(row => {
      const key = String(row.id || row.call_txn_id || `${row.started_at || ''}|${row.phone || ''}`);
      if (!seen.has(key)) {
        seen.add(key);
        logs.push(row);
      }
    });
    fetched += batch.length;
    if (batch.length < 100 || fetched >= (res.total || 0)) break;
  }
  missedLogCache = { at: Date.now(), logs };
  return logs;
}

// Store-wise AMC vendors: local Vite middleware in dev, PHP SQL API in production.
const AMC_READ_URL = import.meta.env.DEV
  ? `${APP_BASE}api/amc-vendors`
  : `${PHP}/vmm-amc-vendors`;
const AMC_WRITE_URL = import.meta.env.DEV
  ? `${APP_BASE}api/amc-vendors`
  : `${PHP}/vmm-amc-vendor-save`;
const AMC_IMPORT_URL = import.meta.env.DEV
  ? `${APP_BASE}api/amc-vendors/import`
  : `${PHP}/vmm-amc-vendors-import`;

// Warranty vendor email master. The dev middleware returns 503 until the
// vmm_warranty_vendors migration is applied; the UI then falls back to browser
// storage so routing and editing keep working on demo databases.
const WARRANTY_READ_URL = import.meta.env.DEV
  ? `${APP_BASE}api/warranty-vendors`
  : `${PHP}/vmm-warranty-vendors`;
const WARRANTY_WRITE_URL = import.meta.env.DEV
  ? `${APP_BASE}api/warranty-vendors`
  : `${PHP}/vmm-warranty-vendor-save`;
const WARRANTY_IMPORT_URL = import.meta.env.DEV
  ? `${APP_BASE}api/warranty-vendors/import`
  : `${PHP}/vmm-warranty-vendors-import`;

async function fetchAmcVendors() {
  const r = await fetch(AMC_READ_URL);
  if (!r.ok) throw new Error(`vmm-amc-vendors failed: ${r.status}`);
  const data = await r.json();
  return data.rows || [];
}

async function saveAmcVendorRow(row) {
  const r = await fetch(AMC_WRITE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(row),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw new Error(data.error || `AMC save failed: ${r.status}`);
  return data.row || row;
}

async function importAmcVendorRows(rows) {
  const r = await fetch(AMC_IMPORT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw new Error(data.error || `AMC import failed: ${r.status}`);
  return data;
}

async function fetchWarrantyVendors() {
  const r = await fetch(WARRANTY_READ_URL);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || `vmm-warranty-vendors failed: ${r.status}`);
  }
  const data = await r.json();
  return data.rows || [];
}

async function saveWarrantyVendorRow(row) {
  const r = await fetch(WARRANTY_WRITE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(row),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw new Error(data.error || `Warranty save failed: ${r.status}`);
  return data.row || row;
}

async function importWarrantyVendorRows(rows) {
  const r = await fetch(WARRANTY_IMPORT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw new Error(data.error || `Warranty import failed: ${r.status}`);
  return data;
}

// Build a Teams Adaptive Card payload from the same recipient resolution used
// by the real escalation email. The card is preview-only; no mail is sent.
function buildTeamsEscalationCard(data) {
  const built = graph.buildEscalationEmailContent(data);
  if (!built) throw new Error('No escalation recipients resolved');

  const complaints = Array.isArray(data.complaints) ? data.complaints : [];
  const nature = data.natureOfComplaint || complaints[0]?.natureOfProblem || '—';
  const lines = [
    `Store: ${data.storeName || ''} (${data.storeCode || ''})`,
    data.region ? `Region / Zone: ${data.region}${data.zone ? ` / ${data.zone}` : ''}` : '',
    `Product: ${data.productName || ''}`,
    `Nature: ${nature}`,
    data.vendorName ? `Vendor: ${data.vendorName}` : `Assigned FM: ${data.fmName || '—'}`,
    data.fmName ? `FM: ${data.fmName}${data.fmEmail ? ` <${data.fmEmail}>` : ''}` : '',
    ...complaints.flatMap(c => [
      `Complaint ${c.complaintno}`,
      `  Location: ${c.productLocation || '—'}`,
      `  Expected closure: ${c.edcDate || '—'}`,
      c.description ? `  Remarks: ${c.description}` : '',
    ]),
    data.vendorName || data.manualVendorEmail || data.amcVendorEmail
      ? 'Please attend the complaint and confirm assignment within 24 hours.'
      : 'Please attend to this complaint and coordinate with the store within 24 hours.',
    'DEMO PREVIEW ONLY — no email was sent.',
  ].filter(Boolean);

  return {
    kind: 'Escalation mail',
    to: (built.toEmail || '').split(',').map(s => s.trim()).filter(Boolean).join(', '),
    cc: (built.ccEmails || '').split(',').map(s => s.trim()).filter(Boolean).join(', '),
    subject: `[DEMO] for testing purpose only — ${built.subject}`,
    lines,
    sample: true,
  };
}

function htmlToPreviewLines(html = '') {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function buildTeamsFollowupCard(data = {}) {
  const lines = [
    ...htmlToPreviewLines(data.htmlBody || data.body || ''),
    'DEMO PREVIEW ONLY — no email was sent.',
  ].filter(Boolean);
  return {
    kind: 'Escalation follow-up mail',
    to: String(data.toEmail || '').split(/[,;]/).map(s => s.trim()).filter(Boolean).join(', '),
    cc: String(data.ccEmails || '').split(/[,;]/).map(s => s.trim()).filter(Boolean).join(', '),
    subject: `[DEMO] for testing purpose only — ${data.subject || '(no subject)'}`,
    lines,
    sample: true,
  };
}

async function postDemoTeamsPreview(card) {
  if (!DEMO_MODE) return;
  try {
    const status = await get(SQL, 'vmm-teams-status').catch(() => null);
    if (status?.configured) {
      await post(SQL, 'vmm-teams-preview', card);
    }
  } catch (err) {
    console.warn('Teams escalation preview failed:', err);
  }
}

export const vmm = {
  // ── SQL-backed CRM data (live n8n workflows) ────────
  lookupStore:       (code)   => get(SQL, 'vmm-sp-store',          { code }),
  lookupEmployee:         (code)   => get(SQL, 'vmm-sp-employee', { code }),
  lookupEmployeeByMobile: (mobile) => get(SQL, 'vmm-sp-employee', { mobile }),
  // Full master used as a fallback when AI/body text has no code or mobile.
  getEmployees:            ()       => getEmployeeList(),
  getProducts:       ()       => get(SQL, 'vmm-sp-products'),
  getNatures:        ()       => get(SQL, 'vmm-sp-natures'),
  getDelayReasons:   ()       => get(SQL, 'vmm-sp-delay-reasons'),
  getSheetMaster:    ()       => get(SQL, 'vmm-master-data'),
  saveMasterRow:     (sheet, action, row) => post(SQL, 'vmm-master-save', { sheet, action, row }),
  getVendors:        ()       => get(SQL, 'vmm-sp-vendors'),
  getAmcVendor:        (storeCode, product) => get(SQL, 'vmm-sp-amc-vendor', { storeCode, product }),
  // Store-wise AMC vendors now come from vmmdb.vmm_amc_vendors.
  getAmcVendors:      ()       => fetchAmcVendors(),
  saveAmcVendor:      (row)    => saveAmcVendorRow(row),
  importAmcVendors:   (rows)   => importAmcVendorRows(rows),
  // Warranty / OEM brand email master used by the Warranty vendor screen and
  // Under Warranty escalation routing.
  getWarrantyVendors: ()       => fetchWarrantyVendors(),
  saveWarrantyVendor: (row)    => saveWarrantyVendorRow(row),
  importWarrantyVendors: (rows) => importWarrantyVendorRows(rows),
  getEscalationMatrix: (params = {})        => get(SQL, 'vmm-sp-escalation-matrix', params),
  logComplaint:        (data)   => post(SQL, 'vmm-log-complaint',           data),
  polishRemarks:       (text)   => post(BASE, 'vmm-ai-polish',              { text }),
  getComplaint:        (complaintno) => get(SQL, 'vmm-get-complaint',       { complaintno }),
  sendEscalationEmail: async (data) => {
    if (DEMO_MODE) await postDemoTeamsPreview(buildTeamsEscalationCard(data));
    return graph.sendEscalationEmailDirect(data);
  },
  buildEscalationEmailContent: (data) => graph.buildEscalationEmailContent(data),
  resolveEscalationRecipients: (data) => graph.resolveEscalationRecipients(data),
  teamsStatus:                 ()     => get(SQL, 'vmm-teams-status'),
  postTeamsPreview:            (card) => post(SQL, 'vmm-teams-preview', card),
  previewEscalationInTeams:    (data) => post(SQL, 'vmm-teams-preview', buildTeamsEscalationCard(data)),
  sendClosureEmail:    (data)   => graph.sendClosureEmailDirect(data),
  polishRemarks:       (text)   => post(BASE, 'vmm-ai-polish',           { text }),
  getRecentComplaints: (code)   => get(PHP,  'vmm-recent-complaints',   { storeCode: code }),
  searchComplaints:    (params) => get(PHP, 'vmm-search-complaints',    params),
  dashboardStats:    (params = {}) => get(PHP, 'vmm-dashboard-stats', params),
  getComplaintDetail:(ref)    => get(PHP, 'vmm-complaint-detail',   { no: ref }),
  getUserRole:  (email)  => get(PHP, 'vmm-user-role',   { email }),
  lookupCaller:     (mobile) => get(PHP,  'vmm-sparktg-inbound',  { mobile }),
  addEmployee:      (data)   => post(PHP, 'vmm-add-employee',     data),
  listEmployees:    ()       => get(PHP,  'vmm-employees-list'),
  updateEmployee:   (data)   => post(PHP, 'vmm-update-employee',  data),
  getFollowUpComplaints: ()         => get(PHP,  'vmm-followup-complaints'),
  getStoreFollowups:    (code)     => get(PHP,  'vmm-store-followups',    { storecode: code }),
  getStoreEmployees:    (code)     => get(PHP,  'vmm-store-employees',    { storecode: code }),
  bulkNotConnected:     (data)     => post(PHP, 'vmm-bulk-not-connected', data),
  getFollowupUsers:     ()         => get(PHP,  'vmm-followup-users'),
  assignFollowups:      (data)     => post(PHP, 'vmm-assign-followup',   data),
  selfAssign:           (data)     => post(PHP, 'vmm-self-assign',        data),
  unassignFollowups:    (data)     => post(PHP, 'vmm-unassign-followup', data),
  queueEmail:           (data)     => post(PHP, 'vmm-queue-email',       data),
  getMyFollowups:       (userId)   => get(PHP,  'vmm-my-followups',      { user_id: userId }),
  updateComplaint:  (data)      => post(PHP, 'vmm-update-complaint',   data),
  escalateComplaint:(data)      => post(PHP, 'vmm-escalate-complaint', data),
  closeComplaint:   (data)      => post(PHP, 'vmm-close-complaint',    data),
  notConnected:     (data)      => post(PHP, 'vmm-not-connected',      data),
  updateEdc:        (data)      => post(PHP, 'vmm-update-edc',         data),

  // ── Email — inbox & thread via n8n; all sending via Graph API ───────────────
  emailClaim:          (data)   => post(BASE, 'vmm-email-claim',         data),
  fetchInbox:         ()        => get(BASE, 'vmm-email-inbox').then(r => ({ emails: r.emails || [], isIncremental: false })),
  resetInboxDelta:    ()        => Promise.resolve(),
  searchEmails:       (q)       => graph.searchEmails(q),
  searchSentEmails:   (q)       => graph.searchSentEmails(q),
  fetchSent:          ()        => graph.fetchSent(),
  fetchThread:        (convId)  => get(BASE, 'vmm-email-thread', { conversationId: convId }),
  sendEmailReply:     (data)    => graph.replyOnThread({ messageId: data.messageId, htmlBody: data.htmlBody, toEmail: data.toRecipients, ccEmails: data.ccRecipients }),
  categorizeEmail:    (messageId, categories) => graph.categorizeEmail(messageId, categories),
  markEmailRead:      (messageId) => graph.markAsRead(messageId),
  sendNewEmail:       (data)    => graph.sendSharedMailboxEmail(data),
  sendEmailServer:    (data)    => post(PHP,  'vmm-send-email', data),
  logEmailActivity:  (data)   => post(BASE,  'vmm-email-log-activity', data),
  searchSentEmail:(complaintno, date) => get(BASE, 'vmm-search-sent-email', { complaintno, ...(date ? { date } : {}) }),
  sendFollowupEmail: async (data) => {
    if (DEMO_MODE) {
      await postDemoTeamsPreview(buildTeamsFollowupCard(data));
      return demoEmailResult(data);
    }
    return post(BASE, 'vmm-send-followup-email', data);
  },

  // ── Cloud n8n — attachments, templates, AI ──────────
  fetchAttachments:   (msgId)   => get(CLOUD,  'vmm-fetch-attachments', { messageId: msgId }),
  getEmailTemplates:  ()        => get(CLOUD,  'vmm-email-templates'),
  parseEmail:         (data)    => post(BASE,  'vmm-parse-email',       data),

  // ── WIP Emails ──────────────────────────────────────
  // Dev keeps WIP locally so a follow-up can continue the same case without
  // touching the live email workflow. Production keeps the original n8n APIs.
  saveWip:        (data)    => DEMO_MODE ? saveDemoWip(data) : post(BASE, 'vmm-wip-save',    data),
  getOpenWips:    ()        => DEMO_MODE ? Promise.resolve({ wips: readDemoWips() }) : get(BASE, 'vmm-wip-list'),
  resolveWip:     (emailId) => DEMO_MODE ? resolveDemoWip(emailId) : post(BASE, 'vmm-wip-resolve', { emailId }),

  // ── Non-Trading Requests ─────────────────────────────
  listNtr:             ()      => get(BASE,  'vmm-ntr-list'),
  getNtrItems:         (id)    => get(BASE,  'vmm-ntr-items', { requestId: id }),
  validateNtrArticles: (items) => post(BASE, 'vmm-ntr-validate', { items }),
  saveNtr:             (data)  => post(BASE, 'vmm-ntr-save',     data),
  fetchNtrMasterXlsx:  ()      => post(BASE, 'vmm-ntr-fetch-xlsx', {}),
  sendNtrEmail:        (data)  => DEMO_MODE ? demoEmailResult(data) : post(BASE, 'vmm-ntr-email', data),

  // ── User Management ──────────────────────────────────
  listUsers:    ()       => get(BASE, 'vmm-users-list'),
  createUser:   (data)   => post(BASE, 'vmm-user-create', data),
  updateUser:   (data)   => post(BASE, 'vmm-user-update', data),
  deleteUser:   (data)   => post(BASE, 'vmm-user-delete', data),

  // ── Reports ──────────────────────────────────────────
  getReports:        ()       => get(BASE, 'vmm-reports'),

  // ── Store Vendor Master ──────────────────────────────
  svList:        (params = {})  => get(PHP,  'vmm-sv-list',       params),
  svSave:        (data)         => post(PHP, 'vmm-sv-save',       data),
  svDelete:      (id)           => post(PHP, 'vmm-sv-delete',     { id }),
  svImport:      (rows)         => post(PHP, 'vmm-sv-import',     { rows }),
  svForStore:    (store, product, contract = 'AMC') =>
                                   get(PHP, 'vmm-sv-for-store', { store, product, contract }),

  // ── Vendor Contacts — escalation matrix ─────────────────────────────────
  vcList:        (params = {})  => get(PHP,  'vmm-vc-list',       params),
  vcSave:        (data)         => post(PHP, 'vmm-vc-save',       data),
  vcDelete:      (id)           => post(PHP, 'vmm-vc-delete',     { id }),
  vcImport:      (rows)         => post(PHP, 'vmm-vc-import',     { rows }),

  // ── Missed Calls — Recent Missed / 2nd Round ─────────────────────────────
  callEvent:         (data) => post(PHP, 'vmm-call-event',         data),
  getMissedCalls:    async (force = false) => {
    if (force) missedLogCache = { at: 0, logs: [] };
    const [apiRes, logs] = await Promise.all([
      get(PHP, 'vmm-missed-calls').catch(() => ({ calls: [] })),
      getMissedCallLogs().catch(() => []),
    ]);

    // The call-log feed is authoritative: the state machine is deterministic
    // even while the deployed PHP endpoint may still run older logic. Use the
    // PHP response only for contact names, or as a fallback when logs fail.
    if (!logs.length) return apiRes.calls || [];
    const names = new Map(
      (apiRes.calls || [])
        .map(c => [missedPhoneKey(c.phone), c.contactName || ''])
        .filter(([key]) => key),
    );
    return computeMissedCalls(logs).map(c => ({
      ...c,
      contactName: names.get(missedPhoneKey(c.phone)) || '',
    }));
  },
  getMissedCallClaims: ()   => get(PHP,  'vmm-missed-call-claims').then(r => r.claims || []),
  claimMissedCall: (data)   => post(PHP, 'vmm-claim-missed-call', data),

  // ── Call Logs page ───────────────────────────────────────────────────────
  getCallLogs: async (params = {}) => {
    const res = await get(PHP, 'vmm-call-logs', params);
    const logs = res.logs || [];
    if (logs.every(row => row.contact_name)) return res;

    // Fallback for servers still running the older call-log query: resolve the
    // name from the same SQL employee master used by the employee screens.
    const names = buildEmployeePhoneNames(await getEmployeeDirectory());
    if (!names.size) return res;
    return {
      ...res,
      logs: logs.map(row => ({
        ...row,
        contact_name: row.contact_name || names.get(missedPhoneKey(row.phone || '')) || '',
      })),
    };
  },
  getCallStats: (params = {}) => get(PHP, 'vmm-call-stats', params),
};
