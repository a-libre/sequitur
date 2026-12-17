'use strict';
/* GET /api/status  tells the page what the site offers right now. It makes no model call. */

var gateway = require('../server/gateway.js');
var guard = require('../server/guard.js');

module.exports = function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('allow', 'GET'); return guard.send(res, 405, { code: 'bad_request' }); }
  var cfg = gateway.config();
  return guard.send(res, 200, {
    free: cfg.free,
    model: { label: cfg.model.label },
    maxChars: cfg.maxChars,
    artifactUrl: cfg.artifactUrl
  });
};
