// Shared request-body string validation. Keeps obviously-bad input (wrong
// type, empty, oversized) from ever reaching a SQL query, so callers get a
// clear 400 instead of the API 500ing on a raw driver/DB error.

const SHORT_MAX = 200; // title, hostName, apiKey
const LONG_MAX = 2000; // description, reason
const MESSAGE_MAX = 1000; // chat message body

// Validates a single string field.
//   required: true  -> missing/empty (after trim) is rejected with a 400
//   required: false -> missing/empty (after trim) resolves to `undefined`
//                       so the caller can fall back to its own default
// Returns { value } on success or { error } with a message ready for the
// client.
function cleanString(value, { fieldName, max, required = true }) {
  if (value === undefined || value === null) {
    return required ? { error: `${fieldName} is required` } : { value: undefined };
  }
  if (typeof value !== 'string') {
    return { error: `${fieldName} must be a string` };
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return required ? { error: `${fieldName} is required` } : { value: undefined };
  }
  if (trimmed.length > max) {
    return { error: `${fieldName} must be ${max} characters or fewer` };
  }

  return { value: trimmed };
}

// Validates the guest party-size field: a plain positive integer, capped so
// nobody can claim a party of a million and skew capacity planning.
function cleanPartySize(value, { fieldName = 'partySize', max = 50, required = false } = {}) {
  if (value === undefined || value === null) {
    return required ? { error: `${fieldName} is required` } : { value: 1 };
  }
  if (!Number.isInteger(value) || value < 1 || value > max) {
    return { error: `${fieldName} must be a whole number between 1 and ${max}` };
  }
  return { value };
}

module.exports = { cleanString, cleanPartySize, SHORT_MAX, LONG_MAX, MESSAGE_MAX };
