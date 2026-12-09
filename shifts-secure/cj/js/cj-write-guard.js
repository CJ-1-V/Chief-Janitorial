/* cj-write-guard.js – Chief Janitorial only. Loaded before store-supabase.js.
   The live database is shared with UnScramble. This app may write a row only when its
   company_id is 'cj'. A save sends the keys that changed in this session, merged onto
   the current server value, so an incomplete local copy cannot wipe phone, email,
   profile, or anything else the screen never loaded.
   reg_account_save replaces the whole data object. The caller must pass the merged
   object from planSave, never the raw local copy. If the row cannot be read, or its
   company_id is not 'cj', planSave says skip and the caller must not write. */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CJ_WRITE_GUARD = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';
  var warned = {};

  function warn(reason) {
    if (!reason || warned[reason]) return;
    warned[reason] = 1;
    try { console.warn('[cj-guard] ' + reason); } catch (e) {}
  }
  function resetWarnings() { warned = {}; }

  function companyOf(row) {
    if (!row || typeof row !== 'object') return '';
    var c = row.company_id || row.companyId || '';
    if (c === 'cj' || c === 'us') return c;
    if (row.usCrew === true || row.crewView === true) return 'us';
    if (row.firm && (row.firm.companyId === 'cj' || row.firm.companyId === 'us')) return row.firm.companyId;
    return '';
  }

  /* Key order must not count as a change. Arrays keep their order. */
  function stable(v) {
    return JSON.stringify(v, function (k, val) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
      var o = {}, keys = Object.keys(val).sort();
      for (var i = 0; i < keys.length; i++) o[keys[i]] = val[keys[i]];
      return o;
    });
  }
  function same(a, b) { return stable(a) === stable(b); }

  /* Keys present on the server and missing from both the loaded copy and the
     current copy are not in this patch, so a later merge leaves them alone. */
  function diffPatch(baseline, local) {
    var before = baseline && typeof baseline === 'object' ? baseline : {};
    var now = local && typeof local === 'object' ? local : {};
    var keys = {}, patch = {}, k;
    Object.keys(before).forEach(function (key) { keys[key] = 1; });
    Object.keys(now).forEach(function (key) { keys[key] = 1; });
    Object.keys(keys).forEach(function (key) {
      if (same(before[key], now[key])) return;
      if (!Object.prototype.hasOwnProperty.call(now, key)) patch[key] = null;
      else patch[key] = now[key];
    });
    return patch;
  }

  /* Objects merge one level at a time. A local profile that only has a pay rate
     does not erase the server profile's other keys. Arrays and scalars replace. */
  function mergePatch(server, patch) {
    var out = JSON.parse(JSON.stringify(server == null ? {} : server));
    Object.keys(patch || {}).forEach(function (k) {
      var v = patch[k];
      var cur = out[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) out[k] = mergePatch(cur, v);
      else out[k] = v;
    });
    return out;
  }

  /* opts.serverCompany is the company_id column, read fresh. It wins over the
     local object. mustConfirmCompany is set for updates: no read, no write. */
  function planSave(opts) {
    opts = opts || {};
    var localCo = opts.localCompany || companyOf(opts.local);
    var serverCo = opts.serverCompany || '';
    var id = opts.id ? ' id=' + opts.id : '';
    if ((serverCo && serverCo !== 'cj') || (localCo && localCo !== 'cj')) {
      var shown = (serverCo && serverCo !== 'cj') ? serverCo : localCo;
      var reason = 'skipped write because company_id is "' + shown + '", not "cj"';
      warn(reason + id);
      return { action: 'skip', reason: reason };
    }
    if (opts.mustConfirmCompany && serverCo !== 'cj') {
      var unconfirmed = 'skipped write because company_id was not confirmed as cj';
      warn(unconfirmed + id);
      return { action: 'skip', reason: unconfirmed };
    }
    var patch = diffPatch(opts.baseline, opts.local);
    if (!Object.keys(patch).length) return { action: 'noop', reason: 'no change' };
    if (opts.mustConfirmCompany && (!opts.serverData || typeof opts.serverData !== 'object')) {
      var unread = 'skipped write because the current row could not be read';
      warn(unread + id);
      return { action: 'skip', reason: unread };
    }
    var data = opts.serverData ? mergePatch(opts.serverData, patch) : JSON.parse(JSON.stringify(opts.local || {}));
    if (opts.serverData && same(data, opts.serverData)) return { action: 'noop', reason: 'server already matches' };
    return { action: 'write', data: data, patch: patch };
  }

  /* Inserts may omit company (the caller stamps 'cj'). Updates and deletes must
     already know the row is 'cj'. */
  function guardWrite(op, company, id) {
    var tail = id ? ' id=' + id : '';
    if (company && company !== 'cj') {
      var reason = 'skipped ' + op + ' because company_id is "' + company + '", not "cj"';
      warn(reason + tail);
      return { ok: false, reason: reason };
    }
    if (!company && op !== 'insert') {
      var unconfirmed = 'skipped ' + op + ' because company_id was not confirmed as cj';
      warn(unconfirmed + tail);
      return { ok: false, reason: unconfirmed };
    }
    return { ok: true, company: 'cj' };
  }

  /* Office sign-in used to recompute clock reminders for every worker and then
     save each one. That is a background write of accounts nobody edited.
     Reminders on screen come from clockDocItems, not from this stored list. */
  function reminderTargets() { return []; }

  return {
    companyOf: companyOf,
    diffPatch: diffPatch,
    mergePatch: mergePatch,
    planSave: planSave,
    guardWrite: guardWrite,
    reminderTargets: reminderTargets,
    resetWarnings: resetWarnings,
    stable: stable
  };
});
