const ApiError = require('../utils/ApiError');

// Mirror the browser's phone checks for direct API requests. Screen size
// is only available on the client. Device hints do not replace desk checks.
module.exports = function pmsDevice(req, _res, next) {
  const ua = req.get('user-agent') || '';
  const tablet = /iPad|Tablet|PlayBook|Silk\//i.test(ua);
  const phone = req.get('sec-ch-ua-mobile') === '?1' ||
    /iPhone|iPod|Windows Phone|Opera Mini|Android.*Mobile|BlackBerry|BB10|KaiOS/i.test(ua);
  if (phone && !tablet) return next(ApiError.forbidden('Open PMS on a computer or tablet.'));
  return next();
};
