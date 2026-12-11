import { button, chooser, el, form, input, labeled, listing } from '../elements.js';

function editor(catalog, current, submit, create = false) {
  const id = input('id', 'text');
  id.pattern = '[A-Z][A-Z0-9-]{1,23}';
  const title = input('title', 'text', current.title);
  title.maxLength = 80;
  const entrants = input('entrants', 'number', current.entrants);
  entrants.min = 1;
  entrants.max = 240;
  const rows = el('div');
  const options = catalog.map(course => [course.id, course.id + ' · ' + course.title]);

  function add(item = { course: catalog[0].id, term: 1 }) {
    const row = el('div', undefined, 'term-row');
    const course = chooser('course', options, item.course);
    const term = input('term', 'number', item.term);
    term.min = 1;
    term.max = 6;
    const drop = button('移除', () => {
      if (rows.children.length > 1) row.remove();
    });
    row.append(labeled('课程', course), labeled('学期', term), drop);
    rows.append(row);
  }

  for (const item of current.offerings) add(item);
  if (!rows.children.length) add();
  const controls = create ? [labeled('方案编号', id)] : [];
  controls.push(labeled('方案名称', title), labeled('招生人数', entrants), rows,
    button('添加课程', () => {
      if (rows.children.length < 40) add();
    }));
  const groups = current.groups ?? [];
  return form(create ? '登记候选' : '保存候选', controls, data => {
    const terms = data.getAll('term').map(Number);
    const offerings = data.getAll('course').map((course, index) => ({ course, term: terms[index] }));
    return submit(data.get('id'), {
      title: data.get('title'), entrants: Number(data.get('entrants')), offerings, groups
    });
  });
}

export function registration(catalog, submit) {
  const pane = el('section', undefined, 'pane');
  pane.append(el('h2', '登记候选'), editor(catalog, { title: '', entrants: '', offerings: [] }, submit, true));
  return pane;
}

function issueText(issue, names) {
  const course = names.get(issue.course) ?? issue.course;
  const prior = names.get(issue.prerequisite) ?? issue.prerequisite;
  const who = issue.groupTitle ? '群组「' + issue.groupTitle + '」：' : '';
  switch (issue.code) {
    case 'PREREQUISITE_MISSING': return course + ' 缺少先修 ' + prior;
    case 'PREREQUISITE_ORDER': return course + ' 需在 ' + prior + ' 之后开设';
    case 'GROUP_PREREQUISITE_MISSING': return who + course + ' 缺少先修 ' + prior;
    case 'GROUP_PREREQUISITE_ORDER':
      return who + course + '（第 ' + issue.term + ' 学期完成）依赖 ' + prior
        + '，其补修/完成落点为第 ' + issue.prerequisiteTerm + ' 学期，下游须排在其后';
    case 'GROUP_TERM_CREDITS':
      return who + '第 ' + issue.term + ' 学期修读 ' + issue.credits + ' 学分，限额 ' + issue.max;
    case 'FOUNDATION_DEPTH': return '基础覆盖需至少 10 学分且涉及两个教学部门';
    case 'PRACTICE_DEPTH': return '实践覆盖不足 5 学分';
    case 'TERM_CREDITS': return '学期 ' + issue.term + ' 有 ' + issue.credits + ' 学分，限额 ' + issue.max;
    case 'APPROVAL_MISSING': return who + '关联批文 ' + issue.approval + ' 不存在';
    case 'APPROVAL_UNCONFIRMED': return who + '批文 ' + issue.approval + ' 尚未确认生效';
    case 'APPROVAL_REVOKED': return who + '批文 ' + issue.approval + ' 已撤销';
    case 'LAB_TERM_REQUIRED': return who + '理论免修批文须指定实验补修学期';
    case 'QUOTA_EXCEEDED': return '批文 ' + issue.approval + ' 名额不足：发布后合计 ' + issue.projected
      + ' / 上限 ' + issue.quota;
  }
  return issue.code;
}

function cohortView(cohort, names) {
  const card = el('div', undefined, 'cohort-card');
  card.append(el('h4', (cohort.fresh ? '普通新生' : cohort.title) + ' · ' + cohort.size + ' 人'));
  for (const recognition of cohort.recognitions ?? []) {
    card.append(el('p', '认定 ' + recognition.title + '（'
      + (recognition.type === 'full' ? '整课免修，不计负荷与课时'
        : '仅免听理论，实验补修落点第 ' + recognition.labTerm + ' 学期') + '）', 'muted'));
  }
  for (const term of cohort.terms.filter(item => item.courses.length)) {
    const line = el('div', undefined, 'cohort-term' + (term.credits > 12 ? ' problem' : ''));
    line.append(el('strong', '第' + term.term + '学期：' + term.credits + ' 学分'));
    line.append(listing(term.courses.map(course => {
      let text = course.title + ' · ' + course.credits + ' 学分';
      if (course.recognized === 'theory' && course.term !== course.scheduledTerm) {
        text += '（理论原在第 ' + course.scheduledTerm + ' 学期，学分计入补修学期）';
      } else if (course.recognized === 'theory') {
        text += '（含当期实验补做）';
      }
      return text;
    })));
    card.append(line);
  }
  return card;
}

export async function render(context) {
  const data = await context.get('curriculum');
  const names = new Map(data.catalog.map(course => [course.id, course.title]));
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '培养安排'), el('p', '基础覆盖 ' + data.foundationCredits + ' 学分 · ' + data.foundations.join('、')));
  if (data.evidence.length) {
    const issues = listing(data.evidence.map(issue => issueText(issue, names)));
    issues.classList.add('problem');
    pane.append(issues);
  }
  for (const term of data.semester.filter(item => item.courses.length)) {
    pane.append(el('h3', '第 ' + term.term + ' 学期 · ' + term.credits + ' 学分'),
      listing(term.courses.map(course => course.title + ' · ' + course.credits + ' 学分'
        + (course.requires.length ? ' · 先修 ' + course.requires.map(id => names.get(id)).join('、') : ''))));
  }
  if ((data.cohorts ?? []).length > 1 || (data.plan.groups ?? []).length) {
    pane.append(el('h3', '分群组单学期负荷（每群组每学期 ≤ 12 学分）'),
      ...data.cohorts.map(cohort => cohortView(cohort, names)));
  }
  const edit = el('details');
  edit.append(el('summary', '修改候选方案'), editor(data.catalog, data.plan, (_, value) =>
    context.submit('revise', value, data.version)));
  pane.append(edit);
  return pane;
}
