import { assertFact, fields, identifier, label, number } from './input.js';
import { departmentNames, terms } from './catalog.js';

const policy = Object.freeze({ foundation: 10, maxCreditsPerTerm: 12, practiceCredits: 5 });

const GROUP_ID = /^[A-Z][A-Z0-9-]{0,23}$/;

function normalizeGroup(entry) {
  fields(entry, ['id', 'title', 'size', 'approval', 'labTerm'], '转入生群组');
  assertFact(typeof entry.id === 'string' && GROUP_ID.test(entry.id), 'GROUP_ID', '群组编号格式有误');
  const title = label(entry.title, '群组名称', 40);
  const size = number(entry.size, '群组人数', 1, 240);
  const approval = identifier(entry.approval, '认定批文编号');
  const labTerm = entry.labTerm === null
    ? null
    : number(entry.labTerm, '实验补修学期', 1, 6);
  return { id: entry.id, title, size, approval, labTerm };
}

export function normalizeProgram(input, catalog) {
  assertFact(input && typeof input === 'object' && !Array.isArray(input), 'FIELDS', '方案字段有误');
  for (const key of ['title', 'entrants', 'offerings']) {
    assertFact(Object.hasOwn(input, key), 'FIELDS', '方案字段有误',
      { required: ['title', 'entrants', 'offerings', 'groups'] });
  }
  const allowed = new Set(['title', 'entrants', 'offerings', 'groups']);
  assertFact(Object.keys(input).every(key => allowed.has(key)), 'FIELDS', '方案字段有误',
    { required: ['title', 'entrants', 'offerings', 'groups'] });
  assertFact(Array.isArray(input.offerings) && input.offerings.length >= 1 && input.offerings.length <= 40,
    'OFFERINGS', '方案须安排 1 至 40 门课程');
  const seen = new Set();
  const offerings = input.offerings.map(entry => {
    fields(entry, ['course', 'term'], '方案课程');
    const course = identifier(entry.course, '课程编号');
    assertFact(!seen.has(course), 'OFFERING_DUPLICATE', '同一方案内课程只能安排一次', { course });
    catalog.byId(course);
    seen.add(course);
    return { course, term: number(entry.term, '学期', 1, 6) };
  }).sort((a, b) => a.term - b.term || a.course.localeCompare(b.course, 'en'));

  const rawGroups = input.groups === undefined ? [] : input.groups;
  assertFact(Array.isArray(rawGroups) && rawGroups.length <= 40,
    'GROUPS', '转入生群组须为 0 至 40 个');
  const seenGroups = new Set();
  let transferEntrants = 0;
  const groups = rawGroups.map(entry => {
    const group = normalizeGroup(entry);
    assertFact(!seenGroups.has(group.id), 'GROUP_DUPLICATE', '群组编号不能重复', { group: group.id });
    seenGroups.add(group.id);
    transferEntrants += group.size;
    return group;
  });
  const entrants = number(input.entrants, '招生人数', 1, 240);
  assertFact(transferEntrants <= entrants, 'GROUP_ENROLLMENT',
    '各转入生群组人数之和不能超过方案总招生人数', { transfer: transferEntrants, entrants });
  return { title: label(input.title, '方案名称'), entrants, offerings, groups };
}

function requirementIssues(course, term, placement) {
  const issues = [];
  for (const prerequisite of course.requires) {
    const before = placement.get(prerequisite);
    if (before === undefined) issues.push({
      code: 'PREREQUISITE_MISSING', course: course.id, prerequisite, term
    });
    else if (before >= term) issues.push({
      code: 'PREREQUISITE_ORDER', course: course.id, prerequisite, term, prerequisiteTerm: before
    });
  }
  return issues;
}

function emptyTermLoads() {
  return terms.map(term => ({ term, credits: 0, courses: [] }));
}

function cohortLoads(program, catalog, resolveApproval) {
  const placement = new Map(program.offerings.map(row => [row.course, row.term]));
  const groups = program.groups ?? [];
  const transfer = groups.reduce((sum, group) => sum + group.size, 0);
  const cohorts = [{
    id: 'fresh', title: '普通新生', size: program.entrants - transfer, fresh: true,
    terms: emptyTermLoads(), recognitions: []
  }];

  for (const offering of program.offerings) {
    const course = catalog.byId(offering.course);
    const bucket = cohorts[0].terms[offering.term - 1];
    bucket.credits += course.credits;
    bucket.courses.push({ ...course, term: offering.term, scheduledTerm: offering.term });
  }

  for (const group of groups) {
    const cohort = {
      id: group.id, title: group.title, size: group.size, group,
      terms: emptyTermLoads(), recognitions: []
    };
    const approval = resolveApproval?.(group.approval);
    for (const offering of program.offerings) {
      const course = catalog.byId(offering.course);
      let creditTerm = offering.term;
      let recognition = null;
      if (approval && approval.course === offering.course) {
        recognition = {
          course: course.id, title: course.title, type: approval.type,
          quota: approval.quota, status: approval.status,
          scheduledTerm: offering.term, labTerm: group.labTerm
        };
        cohort.recognitions.push(recognition);
        if (approval.type === 'full') continue;
        if (approval.type === 'theory') {
          creditTerm = Number.isInteger(group.labTerm) ? group.labTerm : offering.term;
        }
      }
      const bucket = cohort.terms[creditTerm - 1];
      bucket.credits += course.credits;
      bucket.courses.push({
        ...course, term: creditTerm, scheduledTerm: offering.term,
        recognized: recognition?.type ?? null
      });
    }
    cohorts.push(cohort);
  }
  return { cohorts, placement };
}

function groupRequirementIssues(group, approval, placement, catalog) {
  const issues = [];
  const effective = new Map(placement);
  if (approval) {
    if (approval.type === 'full') effective.set(approval.course, 0);
    else if (approval.type === 'theory') {
      effective.set(approval.course, Number.isInteger(group.labTerm) ? group.labTerm : placement.get(approval.course) ?? 1);
    }
  }
  for (const offering of placement) {
    const [courseId, scheduledTerm] = offering;
    const course = catalog.byId(courseId);
    const boundHere = approval?.course === courseId;
    if (boundHere && approval.type === 'full') continue;
    const completionTerm = boundHere && approval.type === 'theory'
      ? (Number.isInteger(group.labTerm) ? group.labTerm : scheduledTerm)
      : scheduledTerm;
    for (const prerequisite of course.requires) {
      let before = effective.get(prerequisite);
      if (before === undefined && approval?.course === prerequisite) {
        before = approval.type === 'full' ? 0 : (Number.isInteger(group.labTerm) ? group.labTerm : 1);
      }
      if (before === undefined) {
        issues.push({
          code: 'GROUP_PREREQUISITE_MISSING', group: group.id, groupTitle: group.title,
          course: courseId, prerequisite, term: completionTerm
        });
      } else if (before >= completionTerm) {
        issues.push({
          code: 'GROUP_PREREQUISITE_ORDER', group: group.id, groupTitle: group.title,
          course: courseId, prerequisite, term: completionTerm, prerequisiteTerm: before
        });
      }
    }
  }
  return issues;
}

export function degreeAudit(program, catalog, resolveApproval) {
  const placement = new Map(program.offerings.map(row => [row.course, row.term]));
  const semester = terms.map(term => ({ term, credits: 0, courses: [] }));
  const evidence = [];
  const foundationDepartments = new Set();
  let foundationCredits = 0;
  let practiceCredits = 0;

  for (const course of catalog.inDependencyOrder()) {
    if (!placement.has(course.id)) continue;
    const term = placement.get(course.id);
    const row = { ...course, term };
    semester[term - 1].credits += course.credits;
    semester[term - 1].courses.push(row);
    evidence.push(...requirementIssues(course, term, placement));
    if (course.kind === 'basis') {
      foundationCredits += course.credits;
      foundationDepartments.add(course.department);
    }
    if (course.kind === 'practice') practiceCredits += course.credits;
  }

  if (foundationCredits < policy.foundation || foundationDepartments.size < 2) evidence.push({
    code: 'FOUNDATION_DEPTH', foundationCredits, required: policy.foundation,
    departments: [...foundationDepartments], requiredDepartments: 2
  });
  if (practiceCredits < policy.practiceCredits) evidence.push({
    code: 'PRACTICE_DEPTH', practiceCredits, required: policy.practiceCredits
  });
  for (const term of semester) if (term.credits > policy.maxCreditsPerTerm) evidence.push({
    code: 'TERM_CREDITS', term: term.term, credits: term.credits, max: policy.maxCreditsPerTerm
  });

  const { cohorts } = cohortLoads(program, catalog, resolveApproval);
  for (const cohort of cohorts) {
    if (cohort.fresh) continue;
    for (const term of cohort.terms) {
      if (term.credits > policy.maxCreditsPerTerm) evidence.push({
        code: 'GROUP_TERM_CREDITS', group: cohort.id, groupTitle: cohort.title,
        term: term.term, credits: term.credits, max: policy.maxCreditsPerTerm
      });
    }
    const approval = resolveApproval?.(cohort.group.approval) ?? undefined;
    evidence.push(...groupRequirementIssues(cohort.group, approval, placement, catalog));
  }

  return {
    semester,
    cohorts,
    foundationCredits,
    practiceCredits,
    foundations: [...foundationDepartments].map(key => departmentNames[key]),
    evidence,
    passed: evidence.length === 0
  };
}

export { policy as curriculumPolicy };
