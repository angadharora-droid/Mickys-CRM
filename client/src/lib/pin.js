// A 6-digit PIN can be used instead of a text password by everyone. Mirrors
// the server rule in server/src/validators/index.js.
export const PIN_PATTERN = /^\d{6}$/;

export const CREDENTIAL_HINT = 'A 6-digit PIN, or a password of at least 8 characters';

export const WEAK_PIN_MESSAGE =
  'That PIN is too easy to guess — avoid the same digit repeated or a run like 123456';

// Same digit repeated (111111) or a straight run up or down (123456, 654321).
export const isWeakPin = (pin) =>
  PIN_PATTERN.test(pin) &&
  (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin));
