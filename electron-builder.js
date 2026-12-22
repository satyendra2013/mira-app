/**
 * electron-builder.js
 *
 * electron-builder discovers this file BEFORE electron-builder.config.js
 * (JS files are checked in alphabetical discovery order).
 *
 * This file simply re-exports the canonical configuration so there is only
 * ONE source of truth: electron-builder.config.js
 *
 * DO NOT add config here — edit electron-builder.config.js instead.
 */
module.exports = require('./electron-builder.config.js')
