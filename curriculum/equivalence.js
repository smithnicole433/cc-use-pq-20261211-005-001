export const APPROVAL_TYPES = Object.freeze(['full', 'theory']);
export const APPROVAL_STATUSES = Object.freeze(['pending', 'confirmed', 'revoked']);
export const APPROVAL_ACTIONS = Object.freeze([
  'approval-create', 'approval-update', 'approval-confirm', 'approval-revoke'
]);

export const approvalTypeLabels = Object.freeze({
  full: '整课免修',
  theory: '仅免听理论·补做实验'
});

export const approvalStatusLabels = Object.freeze({
  pending: '待确认',
  confirmed: '已生效',
  revoked: '已撤销'
});

export function approvalMap(approvals = []) {
  if (approvals instanceof Map) return approvals;
  return new Map((Array.isArray(approvals) ? approvals : Object.values(approvals ?? {}))
    .map(record => [record.id, record]));
}

/**
 * Published (released edition only) claim ledger per approval.
 * Draft groups never enter this ledger. Each plan contributes its current
 * released edition exactly once because Store.portfolio() selects p.release.
 */
export function publishedQuotaUsage(portfolioPlans = []) {
  const used = new Map();
  for (const plan of portfolioPlans) {
    for (const group of plan.groups ?? []) {
      used.set(group.approval, (used.get(group.approval) ?? 0) + group.size);
    }
  }
  return used;
}

function claimLedger(plan) {
  const claims = new Map();
  for (const group of plan.groups ?? []) {
    claims.set(group.approval, (claims.get(group.approval) ?? 0) + group.size);
  }
  return claims;
}

/**
 * Compliance audit for one unpublished candidate against current approval
 * records and the effective published portfolio. Quota projection replaces
 * the candidate plan's own previous release claim with its new draft claim.
 */
export function equivalenceAudit(plan, approvals, portfolioPlans = []) {
  const records = approvalMap(approvals);
  const published = publishedQuotaUsage(portfolioPlans);
  const ownReleased = portfolioPlans.find(item => item.id === plan.id);
  const ownPublished = publishedQuotaUsage(ownReleased ? [ownReleased] : []);
  const candidateClaims = claimLedger(plan);
  const evidence = [];
  const claims = [];

  for (const group of plan.groups ?? []) {
    const approval = records.get(group.approval);
    if (!approval) {
      evidence.push({ code: 'APPROVAL_MISSING', group: group.id, groupTitle: group.title,
        approval: group.approval });
      continue;
    }
    if (approval.status === 'pending') {
      evidence.push({ code: 'APPROVAL_UNCONFIRMED', group: group.id, groupTitle: group.title,
        approval: approval.id, status: approval.status });
    }
    if (approval.status === 'revoked') {
      evidence.push({ code: 'APPROVAL_REVOKED', group: group.id, groupTitle: group.title,
        approval: approval.id, status: approval.status });
    }
    if (approval.type === 'theory'
      && !(Number.isInteger(group.labTerm) && group.labTerm >= 1 && group.labTerm <= 6)) {
      evidence.push({ code: 'LAB_TERM_REQUIRED', group: group.id, groupTitle: group.title,
        approval: approval.id });
    }
  }

  for (const [approvalId, request] of candidateClaims) {
    const approval = records.get(approvalId);
    const publishedTotal = published.get(approvalId) ?? 0;
    const selfTotal = ownPublished.get(approvalId) ?? 0;
    const byOtherPlans = publishedTotal - selfTotal;
    const projected = byOtherPlans + request;
    const quota = approval?.quota ?? null;
    claims.push({
      approval: approvalId,
      request,
      published: publishedTotal,
      self: selfTotal,
      byOtherPlans,
      projected,
      quota,
      available: quota === null ? null : quota - byOtherPlans
    });
    if (approval && approval.status === 'confirmed' && projected > approval.quota) {
      evidence.push({
        code: 'QUOTA_EXCEEDED', approval: approvalId, quota: approval.quota,
        byOtherPlans, request, projected, excess: projected - approval.quota
      });
    }
  }

  return { passed: evidence.length === 0, evidence, claims };
}

export function equivalenceText(issue, names = new Map()) {
  const course = names.get(issue.approval) ?? issue.approval;
  switch (issue.code) {
    case 'APPROVAL_MISSING':
      return '群组 ' + issue.groupTitle + ' 关联的批文 ' + issue.approval + ' 不存在';
    case 'APPROVAL_UNCONFIRMED':
      return '群组 ' + issue.groupTitle + ' 的批文 ' + course + ' 尚未确认生效';
    case 'APPROVAL_REVOKED':
      return '群组 ' + issue.groupTitle + ' 的批文 ' + course + ' 已撤销';
    case 'LAB_TERM_REQUIRED':
      return '群组 ' + issue.groupTitle + ' 的理论免修批文 ' + course + ' 须指定 1 至 6 学期内的实验补修学期';
    case 'QUOTA_EXCEEDED':
      return '批文 ' + course + ' 核准上限 ' + issue.quota + ' 人，其他已发布方案占用 '
        + issue.byOtherPlans + ' 人，本方案申请 ' + issue.request + ' 人，合计 ' + issue.projected
        + ' 人，超出 ' + issue.excess + ' 人';
    default:
      return issue.code;
  }
}
