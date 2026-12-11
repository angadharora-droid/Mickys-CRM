// A login ID is an optional short sign-in name an admin sets per user, saved
// trimmed and lowercase ("Rakesh.K" becomes "rakesh.k"). Mirrors the server
// rule in server/src/validators/index.js.
export const LOGIN_ID_PATTERN = /^[a-z][a-z0-9._-]{2,29}$/;

export const LOGIN_ID_MESSAGE =
  'Login ID: 3 to 30 letters, numbers, dots, dashes or underscores, starting with a letter (for example rakesh.k).';
