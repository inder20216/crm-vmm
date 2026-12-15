// Pure 4-round missed-call state machine shared by the client fallback and its
// tests. The PHP endpoint mirrors this logic in server/webhook/index.php.

export const MISSED_LOOKBACK_MS = 15 * 86400000;

const MISSED_DISPOSITION_RE =
  /no[\s_-]*answer|not\s+answer(?:ed)?|unanswer|missed|failed|busy|reject|declin|abandon|answering\s+machine|voicemail|voice\s+mail|hang\s*up/i;
const CONNECTED_DISPOSITION_RE = /answer(?:ed)?|connect(?:ed)?|completed|success/i;

// Group short, +91-prefixed and local 10-digit forms of the same number.
export function missedPhoneKey(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.length < 10 ? digits.padStart(10, '0') : digits;
}

export function missedLogTime(value) {
  if (typeof value === 'number') return value;
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const t = new Date(normalized);
  return Number.isNaN(t.getTime()) ? 0 : t.getTime();
}

function isConnectedCall(row) {
  const disposition = String(row?.disposition ?? '');
  if (MISSED_DISPOSITION_RE.test(disposition)) return false;
  if (CONNECTED_DISPOSITION_RE.test(disposition)) return true;
  return Number(row?.duration_seconds) > 0;
}

function outputPhone(phone) {
  const raw = String(phone ?? '');
  return raw.length > 0 && raw.length < 10 ? `+91${raw}` : raw;
}

/**
 * Recent Missed / 2nd / 3rd / 4th rounds.
 *
 * - An inbound missed call starts (or restarts) the streak at stage 1.
 * - Each non-connected outbound callback advances the streak by one stage.
 * - A connected call clears the streak.
 * - A fourth failed callback clears the streak (the number drops off all rounds).
 *
 * `now` is injectable so the state machine can be tested deterministically.
 */
export function computeMissedCalls(logs, now = Date.now()) {
  const cutoff = now - MISSED_LOOKBACK_MS;
  const byPhone = new Map();

  (logs || []).forEach(row => {
    if (!row?.phone || !row?.started_at) return;
    const time = missedLogTime(row.started_at);
    if (!time || time < cutoff) return;
    const key = missedPhoneKey(row.phone);
    if (!key) return;
    if (!byPhone.has(key)) byPhone.set(key, []);
    byPhone.get(key).push(row);
  });

  const result = [];
  byPhone.forEach(rows => {
    rows.sort((a, b) => (
      missedLogTime(a.started_at) - missedLogTime(b.started_at) ||
      String(a.id ?? a.call_txn_id ?? '').localeCompare(String(b.id ?? b.call_txn_id ?? ''))
    ));

    let streakStart = null;
    let attempts = 0;

    rows.forEach(row => {
      if (isConnectedCall(row)) {
        streakStart = null;
        attempts = 0;
        return;
      }

      const direction = String(row.direction ?? '').toLowerCase();
      if (direction === 'inbound') {
        streakStart = row;
        attempts = 0;
      } else if (direction === 'outbound' && streakStart) {
        attempts += 1;
        if (attempts >= 4) {
          streakStart = null;
          attempts = 0;
        }
      }
    });

    if (!streakStart) return;
    result.push({
      phone: outputPhone(streakStart.phone),
      stage: Math.min(attempts + 1, 4),
      missedSince: streakStart.started_at,
      contactName: '',
    });
  });

  return result;
}
