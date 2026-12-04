/**
 * UPI payload validation, construction, and parsing utilities.
 */

const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}$/;

/**
 * Validate a UPI Virtual Payment Address (VPA).
 * @param {string} upiId
 * @returns {boolean}
 */
export function isValidUpiId(upiId) {
  if (typeof upiId !== 'string') return false;
  return UPI_ID_REGEX.test(upiId.trim());
}

/**
 * Build a standard `upi://pay` payment URI.
 * Uses percent-encoding (%20 for spaces) for broad UPI app compatibility.
 * @param {object} params
 * @param {string} params.pa - Payee VPA (UPI ID)
 * @param {string} params.pn - Payee Name
 * @param {string|number} [params.am] - Optional amount
 * @param {string} [params.cu='INR'] - Currency code
 * @param {string} [params.tn] - Optional transaction note
 * @returns {string}
 */
export function buildUpiUri({ pa, pn, am, cu = 'INR', tn, scheme = 'upi://pay' } = {}) {
  const cleanPa = (pa || '').trim();
  const cleanPn = (pn || '').trim();

  if (!isValidUpiId(cleanPa)) {
    throw new Error('Please enter a valid UPI ID (e.g. name@bank).');
  }
  if (!cleanPn) {
    throw new Error('Please enter a recipient name.');
  }

  const pairs = [
    ['pa', cleanPa],
    ['pn', cleanPn],
    ['cu', (cu || 'INR').trim().toUpperCase()],
  ];

  if (am !== undefined && am !== null && String(am).trim() !== '') {
    const num = Number(am);
    if (!Number.isFinite(num) || num <= 0) {
      throw new Error('Amount must be a positive number.');
    }
    pairs.push(['am', num.toFixed(2)]);
  }

  if (tn && String(tn).trim()) {
    pairs.push(['tn', String(tn).trim()]);
  }

  const query = pairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  return `${scheme}?${query}`;
}

/**
 * Parse a `upi://pay?...` URI into structured fields.
 * @param {string} uri
 * @returns {{ valid: boolean, pa?: string, pn?: string, am?: string, cu?: string, tn?: string, raw?: string, error?: string }}
 */
export function parseUpiUri(uri) {
  if (typeof uri !== 'string') {
    return { valid: false, error: 'Invalid URI payload.' };
  }

  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('upi://pay?')) {
    return { valid: false, error: 'Payload is not a valid upi://pay link.' };
  }

  const queryStr = trimmed.slice('upi://pay?'.length);
  const params = {};
  for (const part of queryStr.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = decodeURIComponent(part.slice(0, eqIdx)).toLowerCase();
    const val = decodeURIComponent(part.slice(eqIdx + 1).replace(/\+/g, ' '));
    params[key] = val;
  }

  if (!params.pa || !isValidUpiId(params.pa)) {
    return { valid: false, error: 'Embedded UPI ID is missing or invalid.' };
  }

  return {
    valid: true,
    pa: params.pa,
    pn: params.pn || 'Recipient',
    am: params.am || '',
    cu: params.cu || 'INR',
    tn: params.tn || '',
    raw: trimmed,
  };
}
