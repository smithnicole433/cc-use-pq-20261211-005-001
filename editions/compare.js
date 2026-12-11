import { capacityChanges } from '../allocation/budget.js';

function placementMap(snapshot) {
  return new Map(snapshot.plan.offerings.map(item => [item.course, item.term]));
}

function groupMap(snapshot) {
  return new Map((snapshot.plan.groups ?? []).map(group => [group.id, group]));
}

function groupShape(group) {
  if (!group) return null;
  return { id: group.id, title: group.title, size: group.size, approval: group.approval, labTerm: group.labTerm };
}

export function compareEditions(before, after) {
  const earlier = placementMap(before);
  const later = placementMap(after);
  const courses = [...new Set([...earlier.keys(), ...later.keys()])].sort();
  const earlierGroups = groupMap(before);
  const laterGroups = groupMap(after);
  const groupIds = [...new Set([...earlierGroups.keys(), ...laterGroups.keys()])].sort();
  return {
    from: before.plan.edition, to: after.plan.edition,
    entrants: { before: before.plan.entrants, after: after.plan.entrants },
    foundation: { before: before.audit.degree.foundationCredits, after: after.audit.degree.foundationCredits },
    offerings: courses.flatMap(course => {
      const previous = earlier.get(course) ?? null;
      const next = later.get(course) ?? null;
      return previous === next ? [] : [{ course, before: previous, after: next }];
    }),
    groups: groupIds.flatMap(id => {
      const previous = groupShape(earlierGroups.get(id));
      const next = groupShape(laterGroups.get(id));
      if (JSON.stringify(previous) === JSON.stringify(next)) return [];
      return [{ group: id, before: previous, after: next }];
    }),
    approvals: {
      before: (before.approvals ?? []).map(record => ({ id: record.id, type: record.type, quota: record.quota, status: record.status })),
      after: (after.approvals ?? []).map(record => ({ id: record.id, type: record.type, quota: record.quota, status: record.status }))
    },
    resources: capacityChanges(before.audit.capacity, after.audit.capacity),
    portfolios: [before.audit.comparableEditions, after.audit.comparableEditions]
  };
}
