/* Owner sign-in on the CJ mock store, with Chief Janitorial and UnScramble accounts
   in the same memory. Local copies are missing the fields the Dec 9 incident wiped.
   Nothing here talks to Supabase. The mock server is a plain object. */
'use strict';
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var path = require('path');
var G = require('../js/cj-write-guard.js');

var CJ_REMINDER = ['Chief Janitorial: documents still needed before your next clean'];
var US_REMINDER = ['UnScramble: bring your work permit to the farm'];

function fullAccount(id, company, name) {
  return {
    id: id,
    company_id: company,
    data: {
      id: id,
      companyId: company,
      type: 'employee',
      name: name,
      username: name.toLowerCase().replace(/\s+/g, '') + '.fake',
      email: name.toLowerCase().replace(/\s+/g, '.') + '@example.com',
      phone: '9025550100',
      pickupAddress: '1 Fake Street, Charlottetown',
      clockReminders: company === 'us' ? US_REMINDER.slice() : [],
      profile: {
        firstName: name.split(' ')[0],
        lastName: name.split(' ')[1] || 'Tester',
        smsConsent: true,
        pickup: '1 Fake Street, Charlottetown',
        email: name.toLowerCase().replace(/\s+/g, '.') + '@example.com'
      }
    }
  };
}

/* What the CJ screen held: no phone, email, username, pickup, consent, or profile. */
function incompleteLocal(serverRow) {
  return {
    id: serverRow.id,
    companyId: serverRow.company_id,
    type: serverRow.data.type,
    name: serverRow.data.name,
    clockReminders: (serverRow.data.clockReminders || []).slice(),
    profile: {}
  };
}

function applyWrite(serverRow, plan) {
  if (plan.action !== 'write') return serverRow;
  return { id: serverRow.id, company_id: serverRow.company_id, data: plan.data };
}

test('owner login does not write UnScramble rows or drop fields', function () {
  G.resetWarnings();
  var warns = [];
  var orig = console.warn;
  console.warn = function (m) { warns.push(String(m)); };

  var owner = fullAccount('cj-owner', 'cj', 'Casey Owner');
  owner.data.type = 'admin';
  owner.data.officeRoles = ['owner'];
  owner.data.username = 'office';
  var cjWorker = fullAccount('cj-worker-1', 'cj', 'Casey Cleaner');
  cjWorker.data.username = 'employee1';
  var usAccounts = [];
  for (var i = 1; i <= 52; i++) usAccounts.push(fullAccount('us-worker-' + i, 'us', 'Uma Farmer' + i));

  var server = {};
  [owner, cjWorker].concat(usAccounts).forEach(function (row) { server[row.id] = JSON.parse(JSON.stringify(row)); });

  var local = {};
  Object.keys(server).forEach(function (id) { local[id] = incompleteLocal(server[id]); });
  var baseline = JSON.parse(JSON.stringify(local));

  /* Sign-in itself only touches the owner. It must not schedule the other accounts. */
  local[owner.id].lastLogin = '2026-12-09T22:54:06.000Z';
  var office = true;
  var me = local[owner.id];
  var everyone = Object.keys(local).map(function (id) { return local[id]; });
  assert.deepEqual(G.reminderTargets(office, me, everyone), []);

  var writes = [];
  function consider(id) {
    var row = server[id];
    var plan = G.planSave({
      id: id,
      localCompany: G.companyOf(local[id]),
      serverCompany: row.company_id,
      baseline: baseline[id],
      local: local[id],
      serverData: row.data,
      mustConfirmCompany: true
    });
    if (plan.action === 'write') writes.push({ id: id, company: row.company_id, data: plan.data });
    server[id] = applyWrite(row, plan);
    return plan;
  }

  var ownerPlan = consider(owner.id);
  consider(cjWorker.id);
  usAccounts.forEach(function (row) { consider(row.id); });

  assert.equal(ownerPlan.action, 'write');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, owner.id);
  assert.equal(writes.filter(function (w) { return w.company !== 'cj'; }).length, 0);
  assert.equal(server[owner.id].data.phone, '9025550100');
  assert.equal(server[owner.id].data.email, owner.data.email);
  assert.equal(server[owner.id].data.username, 'office');
  assert.equal(server[owner.id].data.profile.smsConsent, true);
  assert.equal(server[owner.id].data.lastLogin, '2026-12-09T22:54:06.000Z');
  assert.equal(server[cjWorker.id].data.phone, '9025550100');
  assert.equal(JSON.stringify(server[usAccounts[0].id].data), JSON.stringify(usAccounts[0].data));

  /* The old flush dirtied every worker by rewriting clockReminders, then saved
     the whole local object. The guard still refuses UnScramble and keeps fields. */
  usAccounts.forEach(function (row) { local[row.id].clockReminders = CJ_REMINDER.slice(); });
  local[cjWorker.id].clockReminders = CJ_REMINDER.slice();
  var incidentWrites = [];
  function considerDirty(id) {
    var row = server[id];
    var before = JSON.stringify(row.data);
    var plan = G.planSave({
      id: id,
      localCompany: G.companyOf(local[id]),
      serverCompany: row.company_id,
      baseline: baseline[id],
      local: local[id],
      serverData: row.data,
      mustConfirmCompany: true
    });
    if (plan.action === 'write') incidentWrites.push({ id: id, company: row.company_id });
    if (row.company_id !== 'cj') assert.equal(plan.action, 'skip');
    var next = applyWrite(row, plan);
    if (row.company_id !== 'cj') assert.equal(JSON.stringify(next.data), before);
    return next;
  }
  var cjAfter = considerDirty(cjWorker.id);
  usAccounts.forEach(function (row) { considerDirty(row.id); });
  assert.equal(incidentWrites.length, 1);
  assert.equal(incidentWrites[0].company, 'cj');
  assert.deepEqual(cjAfter.data.clockReminders, CJ_REMINDER);
  assert.equal(cjAfter.data.phone, '9025550100');
  assert.equal(cjAfter.data.email, 'casey.cleaner@example.com');
  assert.equal(cjAfter.data.username, 'employee1');
  assert.equal(cjAfter.data.pickupAddress, '1 Fake Street, Charlottetown');
  assert.equal(cjAfter.data.profile.smsConsent, true);
  assert.equal(cjAfter.data.profile.pickup, '1 Fake Street, Charlottetown');
  assert.equal(cjAfter.data.profile.firstName, 'Casey');
  assert.ok(warns.some(function (m) { return m.indexOf('company_id is "us"') >= 0; }));
  console.warn = orig;
});

test('a full local replace drops fields and the merge does not', function () {
  var server = fullAccount('cj-worker-1', 'cj', 'Casey Cleaner').data;
  var local = incompleteLocal({ id: 'cj-worker-1', company_id: 'cj', data: server });
  local.clockReminders = CJ_REMINDER.slice();
  var replaced = JSON.parse(JSON.stringify(local));
  assert.equal(replaced.phone, undefined);
  assert.equal(replaced.profile.smsConsent, undefined);
  var plan = G.planSave({
    id: 'cj-worker-1',
    serverCompany: 'cj',
    localCompany: 'cj',
    baseline: incompleteLocal({ id: 'cj-worker-1', company_id: 'cj', data: server }),
    local: local,
    serverData: server,
    mustConfirmCompany: true
  });
  assert.equal(plan.action, 'write');
  assert.equal(plan.data.phone, server.phone);
  assert.equal(plan.data.profile.smsConsent, true);
  assert.deepEqual(plan.data.clockReminders, CJ_REMINDER);
});

test('twenty client sites are not rewritten when nothing changed, and a partial edit keeps the server fields', function () {
  G.resetWarnings();
  var sites = [];
  for (var n = 1; n <= 20; n++) {
    var code = 'CJC' + String(100 + n);
    sites.push({
      id: 'site-' + code,
      company_id: 'cj',
      data: { id: 'site-' + code, code: code, name: code, companyId: 'cj', ownerName: 'Fake Owner ' + n, regHours: [2, 2, 2, 2, 2, 0, 0] }
    });
  }
  var usSite = { id: 'site-us', company_id: 'us', data: { id: 'site-us', code: 'ASR201', companyId: 'us', ownerName: 'Fake Farm', phone: '9025550199' } };
  var writes = [];
  sites.forEach(function (row) {
    var local = JSON.parse(JSON.stringify(row.data));
    var plan = G.planSave({ id: row.id, serverCompany: row.company_id, localCompany: 'cj', baseline: local, local: local, serverData: row.data, mustConfirmCompany: true });
    assert.equal(plan.action, 'noop');
    if (plan.action === 'write') writes.push(row.id);
  });
  var changed = JSON.parse(JSON.stringify(sites[0].data));
  delete changed.ownerName;
  var baseline = JSON.parse(JSON.stringify(changed));
  changed.regHours = [3, 2, 2, 2, 2, 0, 0];
  var edited = G.planSave({ id: sites[0].id, serverCompany: 'cj', localCompany: 'cj', baseline: baseline, local: changed, serverData: sites[0].data, mustConfirmCompany: true });
  assert.equal(edited.action, 'write');
  assert.equal(edited.data.ownerName, 'Fake Owner 1');
  assert.deepEqual(edited.data.regHours, [3, 2, 2, 2, 2, 0, 0]);
  assert.equal(edited.data.phone, undefined);
  var blocked = G.planSave({ id: usSite.id, serverCompany: 'us', localCompany: 'us', baseline: { code: 'ASR201' }, local: { code: 'ASR201', companyId: 'us', name: 'wiped' }, serverData: usSite.data, mustConfirmCompany: true });
  assert.equal(blocked.action, 'skip');
  assert.equal(writes.length, 0);
  var del = G.guardWrite('delete reg_client_sites', 'us', usSite.id);
  assert.equal(del.ok, false);
  var ins = G.guardWrite('insert reg_accounts', 'us', 'us-new');
  assert.equal(ins.ok, false);
  var okIns = G.guardWrite('insert', '', 'cj-new');
  assert.equal(okIns.ok, true);
});

function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

test('a session delete removes the key, including nested, and never-loaded keys stay', function () {
  var server = {
    phone: '9025550100',
    nickname: 'Pat',
    note: null,
    profile: {
      smsConsent: true,
      payRate: 17,
      pickup: '1 Fake Street',
      address: { line1: '1 Fake Street', line2: 'Unit 2', city: 'Charlottetown' }
    }
  };
  /* Loaded copy never included phone, note, profile.pickup, or address.city. */
  var baseline = {
    nickname: 'Pat',
    profile: {
      smsConsent: true,
      payRate: 17,
      address: { line1: '1 Fake Street', line2: 'Unit 2' }
    }
  };
  var local = {
    profile: {
      smsConsent: true,
      address: { line1: '1 Fake Street' }
    }
  };
  var patch = G.diffPatch(baseline, local);
  assert.equal(G.isDeleted(patch.nickname), true);
  assert.equal(G.isDeleted(patch.profile.payRate), true);
  assert.equal(G.isDeleted(patch.profile.address.line2), true);
  assert.equal(has(patch, 'phone'), false);
  assert.equal(has(patch, 'note'), false);
  assert.equal(has(patch.profile, 'pickup'), false);
  assert.equal(has(patch.profile.address, 'city'), false);

  var plan = G.planSave({
    id: 'cj-worker-1',
    serverCompany: 'cj',
    localCompany: 'cj',
    baseline: baseline,
    local: local,
    serverData: server,
    mustConfirmCompany: true
  });
  assert.equal(plan.action, 'write');
  assert.equal(has(plan.data, 'nickname'), false);
  assert.equal(plan.data.nickname, undefined);
  assert.equal(plan.data.phone, '9025550100');
  assert.equal(plan.data.note, null);
  assert.equal(has(plan.data.profile, 'payRate'), false);
  assert.equal(plan.data.profile.smsConsent, true);
  assert.equal(plan.data.profile.pickup, '1 Fake Street');
  assert.equal(plan.data.profile.address.line1, '1 Fake Street');
  assert.equal(has(plan.data.profile.address, 'line2'), false);
  assert.equal(plan.data.profile.address.city, 'Charlottetown');
  assert.equal(JSON.stringify(plan.data).indexOf('__cjDelete'), -1);

  /* Setting a value to null keeps the key. That is not a delete. */
  var cleared = G.planSave({
    id: 'cj-worker-1',
    serverCompany: 'cj',
    localCompany: 'cj',
    baseline: { nickname: 'Pat', phone: '9025550100' },
    local: { nickname: null, phone: '9025550100' },
    serverData: { nickname: 'Pat', phone: '9025550100', email: 'pat@example.com' },
    mustConfirmCompany: true
  });
  assert.equal(cleared.action, 'write');
  assert.equal(has(cleared.data, 'nickname'), true);
  assert.equal(cleared.data.nickname, null);
  assert.equal(cleared.data.email, 'pat@example.com');

  /* Deleting a whole object the session had loaded removes that key. */
  var dropped = G.planSave({
    id: 'cj-worker-1',
    serverCompany: 'cj',
    localCompany: 'cj',
    baseline: { profile: { payRate: 17 }, phone: '9025550100' },
    local: { phone: '9025550100' },
    serverData: { profile: { payRate: 17, pickup: '1 Fake Street' }, phone: '9025550100' },
    mustConfirmCompany: true
  });
  assert.equal(dropped.action, 'write');
  assert.equal(has(dropped.data, 'profile'), false);
  assert.equal(dropped.data.phone, '9025550100');
});

test('an unread row and a missing company are not written', function () {
  var noRead = G.planSave({ id: 'cj-1', serverCompany: '', localCompany: '', baseline: { name: 'A' }, local: { name: 'B' }, serverData: null, mustConfirmCompany: true });
  assert.equal(noRead.action, 'skip');
  var noCompany = G.planSave({ id: 'cj-1', serverCompany: '', localCompany: 'cj', baseline: {}, local: { name: 'B' }, serverData: { name: 'A', phone: '1' }, mustConfirmCompany: true });
  assert.equal(noCompany.action, 'skip');
});

test('the live save path no longer replaces account data with the local payload', function () {
  var src = fs.readFileSync(path.join(__dirname, '../js/store-supabase.js'), 'utf8');
  assert.equal(src.indexOf('p_data: JSON.parse(x.pl)'), -1);
  assert.ok(src.indexOf('planSave') > 0);
  assert.ok(src.indexOf('reminderTargets') > 0);
  assert.ok(src.indexOf(".eq('company_id', CO)") > 0);
  assert.ok(src.indexOf("CO !== 'cj'") > 0);
  var live = fs.readFileSync(path.join(__dirname, '../js/cj-live-store.js'), 'utf8');
  assert.ok(live.indexOf(".eq('company_id', 'cj')") > 0);
  assert.equal(live.indexOf(".delete().eq('id', bk).select"), -1);
});
