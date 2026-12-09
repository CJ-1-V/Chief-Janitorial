/* cj-write-guard.js – Chief Janitorial only. Loaded before store-supabase.js.
   The live database is shared with UnScramble. This app may write a row only when its
   company_id is 'cj'. A save sends the keys that changed in this session, merged onto
   the current server value, so an incomplete local copy cannot wipe phone, email,
   profile, or anything else the screen never loaded.
   reg_account_save replaces the whole data object. The caller must pass the merged
   object from planSave, never the raw local copy. If the row cannot be read, or its
   company_id is not 'cj', planSave says skip and the caller must not write.
   A key removed during this session (present in the loaded copy, absent now) is
   deleted from the merged object, including inside nested objects. A key the loaded
   copy never had is not a delete. Null is stored only when the session sets null. */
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

  /* A delete is this sentinel, not null. Null is a real value a session can store.
     The sentinel never comes from account data, so it cannot collide with a field. */
  var DELETED = {};
  function isDeleted(v) { return v === DELETED; }
  function plain(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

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

  /* A key is a delete only when this session's loaded copy had it and the
     current copy does not. A key missing from both was never loaded, so it is
     not in the patch and the server value stays. Nested objects use the same rule. */
  function diffPatch(baseline, local) {
    var before = plain(baseline) ? baseline : {};
    var now = plain(local) ? local : {};
    return diffInto(before, now);
  }
  function diffInto(before, now) {
    var keys = {}, patch = {};
    Object.keys(before).forEach(function (key) { keys[key] = 1; });
    Object.keys(now).forEach(function (key) { keys[key] = 1; });
    Object.keys(keys).forEach(function (key) {
      var had = Object.prototype.hasOwnProperty.call(before, key);
      var has = Object.prototype.hasOwnProperty.call(now, key);
      if (had && !has) { patch[key] = DELETED; return; }
      if (!has) return;
      if (!had) { patch[key] = now[key]; return; }
      var b = before[key], n = now[key];
      if (plain(b) && plain(n)) {
        var nested = diffInto(b, n);
        if (Object.keys(nested).length) patch[key] = nested;
        return;
      }
      if (!same(b, n)) patch[key] = n;
    });
    return patch;
  }

  /* Apply the patch onto a copy of the server row. Delete markers remove the
     key. Other objects merge, so a field the session never loaded stays. */
  function mergePatch(server, patch) {
    var out = {};
    if (plain(server)) {
      try { out = JSON.parse(JSON.stringify(server)); } catch (e) { out = {}; }
      if (!plain(out)) out = {};
    }
    Object.keys(patch || {}).forEach(function (k) {
      var v = patch[k];
      if (isDeleted(v)) { delete out[k]; return; }
      if (plain(v)) {
        var cur = out[k];
        out[k] = mergePatch(plain(cur) ? cur : {}, v);
        return;
      }
      out[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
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
    isDeleted: isDeleted,
    diffPatch: diffPatch,
    mergePatch: mergePatch,
    planSave: planSave,
    guardWrite: guardWrite,
    reminderTargets: reminderTargets,
    resetWarnings: resetWarnings,
    stable: stable
  };
});
