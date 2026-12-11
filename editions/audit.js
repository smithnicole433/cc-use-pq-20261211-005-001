import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { equivalenceAudit } from '../curriculum/equivalence.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';

export function inputFingerprint(plan, portfolio, approvals = []) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition]),
    approvals: approvals.map(record => [record.id, record.version, record.status, record.quota, record.type])
  })).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog, approvals = []) {
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const approvalById = new Map(approvals.map(record => [record.id, record]));
  const degree = degreeAudit(plan, catalog, id => approvalById.get(id));
  const baseline = resourceAudit(portfolio, catalog);
  const capacity = resourceAudit([...unchanged, plan], catalog, approvals);
  const equivalence = equivalenceAudit(plan, approvals, portfolio);
  return {
    fingerprint: inputFingerprint(plan, portfolio, approvals),
    degree,
    capacity,
    equivalence,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({ program: item.id, edition: item.edition, entrants: item.entrants }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
