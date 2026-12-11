import { chooser, el, labeled, listing } from '../elements.js';

function capacityLine(row) {
  return row.title + ' · 已占 ' + row.hours + 'h · 保留 ' + row.protectedHours
    + 'h · 剩余 ' + row.remaining + 'h';
}

function trackText(track, kind) {
  if (!track) return null;
  const who = kind === 'lab' ? '进实验室 ' : '实际听课 ';
  const label = kind === 'lab' ? '实验时数' : '教师课时';
  const makeup = kind === 'lab' && track.makeup ? '（含当期补做转入生）' : '';
  return who + track.heads + ' 人' + makeup + ' · 班额折算 ' + track.sections
    + ' 个班（' + track.seats + ' 人容量）· ' + label + ' ' + track.hours + 'h';
}

function offeringRow(row) {
  const item = el('li', undefined, 'track-row');
  item.append(el('strong', row.title + ' · 第 ' + row.term + ' 学期 · ' + row.course));
  const theory = trackText(row.theoryTrack, 'theory');
  if (theory) item.append(el('p', theory, 'track-line'));
  const lab = trackText(row.labTrack, 'lab');
  if (lab) item.append(el('p', lab, 'track-line'));
  item.append(el('p', '构成：' + row.entries.map(entry => entry.program + ' ' + entry.entrants + ' 人').join('、'),
    'muted'));
  return item;
}

export async function render(context) {
  const data = await context.get('allocation');
  const pane = el('section', undefined, 'pane');
  const period = chooser('period', [1, 2, 3, 4, 5, 6].map(term => [term, '第 ' + term + ' 学期']));
  const content = el('div', undefined, 'details');
  const usage = el('div');
  const groups = el('div');

  function refresh() {
    const term = Number(period.value);
    const budgets = data.budgets.filter(row => row.term === term);
    usage.replaceChildren(el('h3', '可用容量'), ...budgets.map(row => {
      const detail = el('details');
      detail.append(el('summary', capacityLine(row), row.remaining < 0 ? 'problem' : undefined));
      detail.append(row.uses.length ? listing(row.uses.map(use =>
        use.course + ' · ' + use.sections + ' 个班 · ' + use.hours + 'h · ' + use.members.join('、')))
        : el('p', '本学期无占用', 'muted'));
      return detail;
    }));
    const offerings = data.offerings.filter(row => row.term === term);
    if (offerings.length) {
      const list = el('ul', undefined, 'records track-list');
      for (const row of offerings) list.append(offeringRow(row));
      groups.replaceChildren(el('h3', '理论 / 实验双轨分班'), list);
    } else {
      groups.replaceChildren(el('h3', '理论 / 实验双轨分班'),
        el('p', '本学期无开课', 'muted'));
    }
  }

  period.addEventListener('change', refresh);
  const changed = data.changes.map(row =>
    row.pool + ' · 学期 ' + row.term + ' · ' + row.before + 'h → ' + row.after + 'h');
  content.append(usage, groups);
  pane.append(el('h3', '资源占用'), el('p', data.passed ? '供给充足' : '存在资源超额',
    data.passed ? 'muted' : 'problem'), labeled('核对学期', period), content);
  if (data.equivalence && !data.equivalence.passed) {
    const issues = el('ul', undefined, 'records problem');
    for (const issue of data.equivalence.evidence) {
      issues.append(el('li', issue.code === 'QUOTA_EXCEEDED'
        ? '批文 ' + issue.approval + ' 名额不足：发布后合计 ' + issue.projected + ' / 上限 ' + issue.quota
        : '批文认定问题：' + issue.code));
    }
    pane.append(el('h3', '批文认定影响发布'), issues);
  }
  if (changed.length) pane.append(el('h3', '相对生效方案的变动'), listing(changed));
  refresh();
  return pane;
}
