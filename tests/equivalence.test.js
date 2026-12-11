import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../editions/store.js';
import { alternative, manufacturing, seed } from '../editions/demo.js';
import { application } from '../server/http.js';
import { buildCatalog } from '../curriculum/catalog.js';
import { degreeAudit } from '../curriculum/program.js';
import { resourceAudit } from '../allocation/budget.js';
import { rejects, setup } from './scenario.js';

function eqActor(store, prefix = 'EQT') {
  let n = 0;
  function send(action, id, version, data, request) {
    const input = { id, request: request ?? prefix + '-' + (++n), version, action, data };
    return { input, out: store.execute(input) };
  }
  return {
    send,
    issue: (id, data, version = 0) => send('approval-create', id, version, data),
    update: (id, version, data) => send('approval-update', id, version, data),
    confirm: (id, version) => send('approval-confirm', id, version, {}),
    revoke: (id, version) => send('approval-revoke', id, version, {})
  };
}

function groupedProgram(entrants, groups) {
  return { ...manufacturing(entrants), groups };
}

function groupedAlternative(entrants, groups) {
  return { ...alternative(entrants), groups };
}

function budget(audit, type, id, term) {
  return audit.budgets.find(row => row.type === type && row.id === id && row.term === term);
}

test('approval documents support issue, confirm, adjust, revoke, replay and validation', context => {
  const { store } = setup(context);
  const eq = eqActor(store);

  const pending = eq.issue('EQ-MA', { course: 'MATH-A', type: 'full', quota: 12, status: 'pending' });
  assert.equal(pending.out.approval.version, 1);
  assert.equal(pending.out.replayed, false);
  const list = store.approvalList();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].id, list[0].status, list[0].used, list[0].available],
    ['EQ-MA', 'pending', 0, 12]);

  assert.deepEqual(store.execute(pending.input), { ...pending.out, replayed: true });
  rejects(() => store.execute({ ...pending.input,
    data: { ...pending.input.data, quota: 9 } }), 'REQUEST_USED');

  rejects(() => eq.issue('EQ-LAB', { course: 'MATH-A', type: 'theory', quota: 3, status: 'confirmed' }),
    'APPROVAL_LAB');
  rejects(() => eq.issue('EQ-BAD1', { course: 'MATH-A', type: 'full', quota: 0, status: 'confirmed' }),
    'NUMBER', { minimum: 1, maximum: 1000 });
  rejects(() => eq.issue('EQ-BAD2', { course: 'MATH-A', type: 'mixed', quota: 3, status: 'confirmed' }),
    'CHOICE');
  rejects(() => eq.issue('EQ-BAD3', { course: 'MATH-A', type: 'full', quota: 3, status: 'draft' }),
    'CHOICE');
  rejects(() => eq.issue('EQ-MA', { course: 'MATH-A', type: 'full', quota: 12, status: 'confirmed' }),
    'DUPLICATE_APPROVAL');
  rejects(() => eq.update('EQ-MA', 0, { quota: 5, type: 'full' }), 'STALE_APPROVAL', { version: 1 });

  const updated = eq.update('EQ-MA', 1, { quota: 5, type: 'full' });
  assert.equal(updated.out.approval.version, 2);
  assert.equal(updated.out.approval.quota, 5);

  rejects(() => eq.confirm('EQ-PH', 1), 'NOT_FOUND');
  const pendingPh = eq.issue('EQ-PH', { course: 'PHY-A', type: 'theory', quota: 8, status: 'pending' });
  const confirmedPh = eq.confirm('EQ-PH', pendingPh.out.approval.version);
  assert.equal(confirmedPh.out.approval.status, 'confirmed');
  assert.equal(confirmedPh.out.approval.version, 2);
  rejects(() => eq.confirm('EQ-PH', 2), 'APPROVAL_STATE');
  rejects(() => eq.confirm('EQ-PH', 1), 'STALE_APPROVAL', { version: 2 });

  const revoked = eq.revoke('EQ-MA', updated.out.approval.version);
  assert.equal(revoked.out.approval.status, 'revoked');
  assert.equal(revoked.out.approval.version, 3);
  rejects(() => eq.update('EQ-MA', 3, { quota: 9, type: 'full' }), 'APPROVAL_REVOKED');
  rejects(() => eq.revoke('EQ-MA', 3), 'APPROVAL_STATE');
  rejects(() => store.approvalDetail('NOPE'), 'NOT_FOUND');
  assert.deepEqual(store.approvalList().map(item => item.id), ['EQ-MA', 'EQ-PH']);
});

test('group partition is normalized, bounded by enrollment and kept across revisions', context => {
  const { store, create, revise } = setup(context);
  create('GRP-01', groupedProgram(20, [
    { id: 'G1', title: ' 免修一组 ', size: 6, approval: 'EQ-MA', labTerm: null },
    { id: 'G2', title: '补修二组', size: 4, approval: 'EQ-PH', labTerm: 3 }
  ]));
  const plan = store.plan('GRP-01');
  assert.equal(plan.groups[0].title, '免修一组');
  assert.deepEqual(plan.groups.map(group => [group.id, group.size, group.labTerm]),
    [['G1', 6, null], ['G2', 4, 3]]);
  assert.equal(plan.version, 1);

  rejects(() => create('GRP-02', groupedProgram(10, [
    { id: 'G1', title: '超载组', size: 11, approval: 'EQ-MA', labTerm: null }
  ])), 'GROUP_ENROLLMENT', { transfer: 11, entrants: 10 });
  rejects(() => revise('GRP-01', groupedProgram(20, [
    { id: 'G1', title: '重复', size: 2, approval: 'EQ-MA', labTerm: null },
    { id: 'G1', title: '重复', size: 2, approval: 'EQ-PH', labTerm: 3 }
  ])), 'GROUP_DUPLICATE', { group: 'G1' });
  rejects(() => revise('GRP-01', groupedProgram(20, [
    { id: 'G1', title: '坏学期', size: 2, approval: 'EQ-PH', labTerm: 7 }
  ])), 'NUMBER');
  rejects(() => revise('GRP-01', { ...groupedProgram(20, []), draft: true }), 'FIELDS');
  rejects(() => revise('GRP-01', {
    ...groupedProgram(20, [{ id: 'G1', title: 'x', size: 2, approval: 'EQ-MA' }])
  }), 'FIELDS');
  assert.equal(store.plan('GRP-01').version, 1);
  assert.equal(store.plan('GRP-01').groups.length, 2);

  revise('GRP-01', manufacturing(22));
  assert.deepEqual(store.plan('GRP-01').groups, []);
  assert.equal(store.plan('GRP-01').entrants, 22);
});

test('cohort loads shift theory credits to makeup terms and enforce ordering and the 12-credit cap', context => {
  const { store, create, revise } = setup(context);
  const eq = eqActor(store);
  eq.issue('EQ-MA', { course: 'MATH-A', type: 'full', quota: 12, status: 'confirmed' });
  eq.issue('EQ-MATE', { course: 'MATE-A', type: 'theory', quota: 8, status: 'confirmed' });
  create('COH-01', groupedProgram(25, [
    { id: 'G1', title: '代数免修', size: 6, approval: 'EQ-MA', labTerm: null },
    { id: 'G2', title: '材料补修', size: 4, approval: 'EQ-MATE', labTerm: 3 }
  ]));

  const cur = store.curriculum('COH-01');
  assert.equal(cur.passed, true);
  assert.equal(cur.foundationCredits, 14);
  const byId = new Map(cur.cohorts.map(cohort => [cohort.id, cohort]));
  const termsOf = cohort => cohort.terms.filter(term => term.credits).map(term => `t${term.term}:${term.credits}`);
  assert.deepEqual(termsOf(byId.get('fresh')), ['t1:7', 't2:7', 't3:3', 't4:5']);
  assert.deepEqual(termsOf(byId.get('G1')), ['t1:3', 't2:7', 't3:3', 't4:5']);
  assert.deepEqual(termsOf(byId.get('G2')), ['t1:7', 't2:4', 't3:6', 't4:5']);
  assert.ok(cur.evidence.every(issue => !String(issue.code).startsWith('GROUP_')));

  revise('COH-01', groupedProgram(25, [
    { id: 'G1', title: '代数免修', size: 6, approval: 'EQ-MA', labTerm: null },
    { id: 'G2', title: '材料补修', size: 4, approval: 'EQ-MATE', labTerm: 4 }
  ]));
  const delayed = store.curriculum('COH-01');
  const order = delayed.evidence.find(issue => issue.code === 'GROUP_PREREQUISITE_ORDER'
    && issue.group === 'G2' && issue.course === 'LAB-B' && issue.prerequisite === 'MATE-A');
  assert.ok(order, 'makeup at term 4 must place LAB-B (term 4) after it');
  assert.deepEqual([order.term, order.prerequisiteTerm], [4, 4]);

  const catalog = buildCatalog();
  const overloaded = manufacturing(20);
  overloaded.offerings.push({ course: 'CODE-A', term: 4 });
  overloaded.groups = [{ id: 'GX', title: '超载组', size: 5, approval: 'APX', labTerm: 4 }];
  const fakeApproval = { id: 'APX', course: 'MATH-B', type: 'theory' };
  const audit = degreeAudit(overloaded, catalog, id => id === 'APX' ? fakeApproval : undefined);
  const cap = audit.evidence.find(issue => issue.code === 'GROUP_TERM_CREDITS'
    && issue.group === 'GX' && issue.term === 4);
  assert.ok(cap);
  assert.equal(cap.credits, 13);
  assert.equal(cap.max, 12);
});

test('dual-track audit separates theory attendance from lab entrants and merges makeup demand across plans', () => {
  const catalog = buildCatalog();
  const approvals = [
    { id: 'A', course: 'MATH-A', type: 'full', quota: 10, status: 'confirmed' },
    { id: 'B', course: 'PHY-A', type: 'theory', quota: 10, status: 'confirmed' }
  ];
  const p1 = { id: 'P-1', ...groupedProgram(20, [
    { id: 'G1', title: '代数免修', size: 6, approval: 'A', labTerm: null },
    { id: 'G2', title: '物理补修', size: 4, approval: 'B', labTerm: 3 }
  ]) };
  const audit = resourceAudit([p1], catalog, approvals);
  assert.equal(budget(audit, 'teacher', 'math', 1).hours, 13);
  assert.equal(budget(audit, 'lab', 'basic', 1).hours, 6);
  assert.equal(budget(audit, 'lab', 'basic', 3).hours, 12);
  const phyRows = audit.offerings.filter(row => row.course === 'PHY-A');
  assert.deepEqual(phyRows.map(row => [row.term, row.theoryTrack?.heads ?? null,
    row.theoryTrack?.sections ?? null, row.labTrack?.heads ?? null,
    row.labTrack?.sections ?? null, row.labTrack?.makeup ?? false]),
    [[1, 16, 1, 16, 1, false], [3, null, null, 4, 1, true]]);
  const mathRow = audit.offerings.find(row => row.course === 'MATH-A');
  assert.equal(mathRow.theoryTrack.heads, 14);
  assert.deepEqual(mathRow.entries, [{ program: 'P-1', entrants: 14 }]);

  const p2 = { id: 'P-2', ...groupedProgram(20, [
    { id: 'GX', title: '物理补修二', size: 8, approval: 'B', labTerm: 3 }
  ]) };
  const combined = resourceAudit([p1, p2], catalog, approvals);
  const makeup = combined.offerings.find(row => row.course === 'PHY-A' && row.term === 3 && row.labTrack?.makeup);
  assert.equal(makeup.labTrack.heads, 12);
  assert.deepEqual(makeup.labTrack.entries,
    [{ program: 'P-1', entrants: 4 }, { program: 'P-2', entrants: 8 }]);
  assert.equal(budget(combined, 'lab', 'basic', 3).hours, 18);
  assert.equal(budget(combined, 'lab', 'basic', 1).hours, 12);
});

test('published claims enforce quota across plans; drafts never reserve; lowering and republishing frees ledger', context => {
  const { store, create, revise, approve } = setup(context);
  const eq = eqActor(store);
  eq.issue('EQ-A', { course: 'MATH-A', type: 'full', quota: 10, status: 'confirmed' });
  const plan = (id, size) => create(id, groupedProgram(10, [
    { id: 'G1', title: '转组', size, approval: 'EQ-A', labTerm: null }
  ]));

  plan('PLAN-1', 6);
  approve('PLAN-1');
  assert.equal(store.approvalDetail('EQ-A').used, 6);

  plan('PLAN-2', 5);
  const blocked = store.review('PLAN-2');
  assert.equal(blocked.equivalence.passed, false);
  assert.equal(blocked.equivalence.evidence[0].code, 'QUOTA_EXCEEDED');
  assert.equal(blocked.equivalence.claims[0].projected, 11);
  assert.equal(store.approvalDetail('EQ-A').used, 6);
  rejects(() => approve('PLAN-2'), 'AUDIT_FAILED');
  assert.deepEqual(store.history('PLAN-2'), []);

  revise('PLAN-2', groupedAlternative(10, [
    { id: 'G1', title: '转组', size: 4, approval: 'EQ-A', labTerm: null }
  ]));
  approve('PLAN-2');
  assert.equal(store.approvalDetail('EQ-A').used, 10);

  plan('PLAN-3', 1);
  rejects(() => approve('PLAN-3'), 'AUDIT_FAILED');
  assert.equal(store.approvalDetail('EQ-A').used, 10);

  revise('PLAN-1', groupedProgram(10, [
    { id: 'G1', title: '转组', size: 3, approval: 'EQ-A', labTerm: null }
  ]));
  approve('PLAN-1');
  assert.equal(store.approvalDetail('EQ-A').used, 7);

  approve('PLAN-3');
  assert.equal(store.approvalDetail('EQ-A').used, 8);
  assert.deepEqual(store.candidates({ limit: 24 }).plans.map(item => item.id),
    ['PLAN-1', 'PLAN-2', 'PLAN-3']);
});

test('pending and revoked approvals block release; adjustments invalidate signatures; snapshots freeze basis', context => {
  const { store, create, sign, publish, approve } = setup(context);
  const eq = eqActor(store);
  eq.issue('EQ-F', { course: 'MATE-A', type: 'theory', quota: 8, status: 'confirmed' });
  create('PLAN-F', groupedProgram(16, [
    { id: 'G1', title: '材料补修', size: 4, approval: 'EQ-F', labTerm: 3 }
  ]));
  const review0 = store.review('PLAN-F');
  assert.equal(review0.equivalence.passed, true);
  assert.equal(review0.degree.passed, true);
  sign('PLAN-F', 'degree', review0.fingerprint);
  sign('PLAN-F', 'capacity', review0.fingerprint);
  publish('PLAN-F', '首版含群组认定');
  const frozen = store.edition('PLAN-F', 1);
  assert.equal(frozen.approvals[0].id, 'EQ-F');
  assert.equal(frozen.approvals[0].quota, 8);
  assert.equal(frozen.approvals[0].status, 'confirmed');
  const poolBefore = store.publishedPool(3, 'lab', 'basic');

  eq.update('EQ-F', 1, { quota: 3, type: 'theory' });
  const review1 = store.review('PLAN-F');
  assert.notEqual(review1.fingerprint, review0.fingerprint);
  assert.ok(review1.signatures.every(item => !item.valid));
  assert.equal(review1.equivalence.evidence[0].code, 'QUOTA_EXCEEDED');
  rejects(() => publish('PLAN-F'), 'AUDIT_FAILED');

  eq.revoke('EQ-F', 2);
  const review2 = store.review('PLAN-F');
  assert.ok(review2.equivalence.evidence.some(issue => issue.code === 'APPROVAL_REVOKED'));
  rejects(() => publish('PLAN-F'), 'AUDIT_FAILED');

  assert.deepEqual(store.edition('PLAN-F', 1), frozen);
  assert.deepEqual(store.publishedPool(3, 'lab', 'basic'), poolBefore);
  const frozenMakeup = store.edition('PLAN-F', 1).audit.capacity.offerings
    .find(row => row.course === 'MATE-A' && row.term === 3 && row.labTrack?.makeup);
  assert.ok(frozenMakeup);
  assert.equal(frozenMakeup.labTrack.heads, 4);

  eq.issue('EQ-P', { course: 'MATH-A', type: 'full', quota: 5, status: 'pending' });
  create('PLAN-P', groupedAlternative(16, [
    { id: 'G1', title: '待确认免修', size: 2, approval: 'EQ-P', labTerm: null }
  ]));
  const pendingReview = store.review('PLAN-P');
  assert.equal(pendingReview.equivalence.passed, false);
  assert.ok(pendingReview.equivalence.evidence.some(issue => issue.code === 'APPROVAL_UNCONFIRMED'));
  rejects(() => publish('PLAN-P'), 'AUDIT_FAILED');
  eq.confirm('EQ-P', 1);
  approve('PLAN-P');
  assert.equal(store.history('PLAN-P').length, 1);
});

test('HTTP exposes approvals, grouped plan view and keeps the directory body bounded', async context => {
  const dist = await mkdtemp(join(tmpdir(), 'curriculum-eq-'));
  const store = new Store(':memory:');
  const server = application(store, dist);
  context.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    store.close();
    await rm(dist, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options) => fetch(origin + path, options);

  seed(store, 47);
  const plansBody = await (await request('/api/plans')).text();
  assert.ok(Buffer.byteLength(plansBody) < 1900, 'directory body ' + Buffer.byteLength(plansBody));

  let res = await request('/api/approvals');
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).approvals, []);

  res = await request('/api/actions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'EQ-HTTP-1', request: 'EQ-HTTP-REQ-1', version: 0, action: 'approval-create',
      data: { course: 'MATE-A', type: 'theory', quota: 6, status: 'confirmed' }
    })
  });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.approval.id, 'EQ-HTTP-1');

  res = await request('/api/approvals/EQ-HTTP-1');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).quota, 6);
  res = await request('/api/approvals/MISSING');
  assert.equal(res.status, 404);

  const groups = await (await request('/api/plans/PILOT-01/groups')).json();
  assert.equal(groups.version, 2);
  assert.deepEqual(groups.plan.groups, []);
  assert.equal(groups.approvals[0].id, 'EQ-HTTP-1');
  assert.equal(groups.equivalence.passed, true);
});
