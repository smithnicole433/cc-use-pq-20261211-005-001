import { terms, departmentNames } from '../curriculum/catalog.js';

const teachers = [
  ['math', 44, 20],
  ['systems', 50, 22],
  ['design', 43, 13]
];

const laboratories = [
  ['basic', 31, 14, '基础实验室'],
  ['advanced', 30, 10, '综合实验室'],
  ['compute', 35, 12, '计算实验室']
];

export function capacityCalendar() {
  return terms.flatMap(term => [
    ...teachers.map(([id, limit, protectedHours]) => ({
      type: 'teacher', id, title: departmentNames[id], limit, protectedHours, term
    })),
    ...laboratories.map(([id, limit, protectedHours, title]) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function resolveApproval(basis, id) {
  if (!basis) return undefined;
  if (basis instanceof Map) return basis.get(id);
  if (Array.isArray(basis)) return basis.find(record => record.id === id);
  return basis[id];
}

function approvalBasisFor(program, globalApprovals) {
  return program.approvalBasis ?? globalApprovals;
}

/**
 * Actual attendance of one course offering for a plan's subgroup partition.
 * Ordinary freshmen and groups without a recognition on this course attend
 * both theory and the regular lab. A full exemption skips both tracks.
 * A theory-only exemption skips theory and the regular lab at the offering
 * term; its makeup lab headcount lands on the group's designated labTerm.
 */
function courseAttendance(program, course, offeringTerm, approvals) {
  const basis = approvalBasisFor(program, approvals);
  const groups = program.groups ?? [];
  const transferred = groups.reduce((total, group) => total + group.size, 0);
  let theoryHeads = program.entrants - transferred;
  let regularLabHeads = program.entrants - transferred;
  const makeups = [];

  for (const group of groups) {
    const approval = resolveApproval(basis, group.approval);
    if (!approval || approval.course !== course.id) {
      theoryHeads += group.size;
      regularLabHeads += group.size;
      continue;
    }
    if (approval.type === 'full') continue;
    if (approval.type === 'theory') {
      const makeupTerm = Number.isInteger(group.labTerm) ? group.labTerm : offeringTerm;
      makeups.push({ term: makeupTerm, heads: group.size, group: group.id });
    }
  }
  return { theoryHeads, regularLabHeads, makeups };
}

function blockView(block, course) {
  const sections = Math.ceil(block.heads / course.seats);
  const entries = [...block.entries.entries()]
    .map(([program, entrants]) => ({ program, entrants }))
    .sort((left, right) => left.program.localeCompare(right.program, 'en'));
  return {
    heads: block.heads,
    sections,
    seats: sections * course.seats,
    hours: sections * (block.track === 'theory' ? course.teachingHours : course.labHours),
    entries,
    makeup: block.makeup
  };
}

function groupedOfferings(programs, catalog, approvals = []) {
  // One coalesced demand bucket per track, term, course and sharing scope.
  const buckets = new Map();
  function addEvent(track, term, course, scope, programId, heads, makeup) {
    if (!Number.isInteger(heads) || heads <= 0) return;
    const key = [track, term, course.id, scope].join('/');
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { track, term, course, scope, heads: 0, entries: new Map(), makeup: false };
      buckets.set(key, bucket);
    }
    bucket.heads += heads;
    bucket.entries.set(programId, (bucket.entries.get(programId) ?? 0) + heads);
    if (makeup) bucket.makeup = true;
  }

  for (const program of programs) {
    for (const { course: courseId, term } of program.offerings) {
      const course = catalog.byId(courseId);
      const scope = course.shareable ? 'shared' : program.id;
      const attendance = courseAttendance(program, course, term, approvals);
      addEvent('theory', term, course, scope, program.id, attendance.theoryHeads, false);
      if (course.lab) {
        addEvent('lab', term, course, scope, program.id, attendance.regularLabHeads, false);
        for (const makeup of attendance.makeups) {
          addEvent('lab', makeup.term, course, scope, program.id, makeup.heads, true);
        }
      }
    }
  }

  // Merge the theory block and the regular-lab block of the same offering
  // placement into one row; cross-term makeup labs remain lab-only rows.
  const rows = new Map();
  for (const bucket of buckets.values()) {
    const mergeKey = [bucket.term, bucket.course.id, bucket.scope].join('/');
    let row = rows.get(mergeKey);
    if (!row) {
      row = {
        course: bucket.course.id, title: bucket.course.title, term: bucket.term,
        department: bucket.course.department, lab: bucket.course.lab, scope: bucket.scope,
        theoryTrack: null, labTrack: null, makeup: false
      };
      rows.set(mergeKey, row);
    }
    const view = blockView(bucket, bucket.course);
    if (bucket.track === 'theory') row.theoryTrack = view;
    else row.labTrack = view;
    row.makeup = row.makeup || bucket.makeup;
  }

  return [...rows.values()].map(row => {
    const primary = row.theoryTrack ?? row.labTrack;
    return {
      course: row.course,
      title: row.title,
      term: row.term,
      department: row.department,
      lab: row.lab,
      entrants: primary.heads,
      sections: primary.sections,
      seats: primary.seats,
      teachingHours: row.theoryTrack?.hours ?? 0,
      labHours: row.labTrack?.hours ?? 0,
      theoryTrack: row.theoryTrack,
      labTrack: row.labTrack,
      entries: primary.entries,
      makeup: row.makeup
    };
  }).sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
    || left.entries[0].program.localeCompare(right.entries[0].program, 'en'));
}

function budgetKey(type, id, term) {
  return [type, id, term].join('/');
}

function recordUsage(rooms, type, id, term, hours, track) {
  const budget = rooms.get(budgetKey(type, id, term));
  budget.hours += hours;
  budget.uses.push({
    course: track.course, sections: track.sections, hours,
    members: track.entries.map(entry => entry.program)
  });
}

export function resourceAudit(programs, catalog, approvals = []) {
  const rooms = new Map(capacityCalendar().map(entry => [
    budgetKey(entry.type, entry.id, entry.term), { ...entry, hours: 0, uses: [] }
  ]));
  const offerings = groupedOfferings(programs, catalog, approvals);
  for (const group of offerings) {
    if (group.theoryTrack) {
      recordUsage(rooms, 'teacher', group.department, group.term,
        group.theoryTrack.hours, { course: group.course, ...group.theoryTrack });
    }
    if (group.lab && group.labTrack) {
      recordUsage(rooms, 'lab', group.lab, group.term,
        group.labTrack.hours, { course: group.course, ...group.labTrack });
    }
  }
  const budgets = [...rooms.values()].map(row => ({
    ...row,
    available: row.limit - row.protectedHours,
    remaining: row.limit - row.protectedHours - row.hours
  }));
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => ({
    code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
    demand: row.hours, available: row.available, excess: -row.remaining
  }));
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (row.hours === prior.hours) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
