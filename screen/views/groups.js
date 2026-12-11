import { button, chooser, el, form, input, labeled, listing } from '../elements.js';
import { equivalenceText } from '../../curriculum/equivalence.js';

const TYPE_LABELS = { full: '整课免修', theory: '免听理论·补实验' };

function approvalOption(approval, names) {
  const course = names.get(approval.course) ?? approval.course;
  const state = approval.status === 'confirmed' ? '已生效'
    : approval.status === 'pending' ? '待确认' : '已撤销';
  return [approval.id, approval.id + ' · ' + course + ' · ' + TYPE_LABELS[approval.type]
    + ' · ' + state + ' · 可用 ' + approval.available + '/' + approval.quota];
}

export async function render(context) {
  const view = await context.get('groups');
  const plan = view.plan;
  const names = new Map(view.catalog.map(course => [course.id, course.title]));
  const approvals = view.approvals;
  const byId = new Map(approvals.map(approval => [approval.id, approval]));
  const pane = el('section', undefined, 'pane groups-pane');

  const transferred = plan.groups.reduce((sum, group) => sum + group.size, 0);
  const partition = el('p', '', 'fact-line');
  partition.append(el('strong', '招生总数 ' + plan.entrants + ' 人'));
  partition.append(document.createTextNode('；转入群组合计 ' + transferred + ' 人；普通新生 '
    + (plan.entrants - transferred) + ' 人（各群组互不重叠）。'));
  pane.append(el('h3', '群组认定'),
    el('h3', '转入生群组与批文绑定'), partition);

  if (!view.equivalence.passed) {
    const issues = el('ul', undefined, 'records problem');
    for (const issue of view.equivalence.evidence) {
      issues.append(el('li', equivalenceText(issue, names)));
    }
    pane.append(el('h3', '批文认定未通过'), issues);
  } else if (view.equivalence.claims.length) {
    pane.append(el('p', '批文名额投影均在核准上限内；草稿申领不计入生效供给。', 'muted'));
  }
  if (view.equivalence.claims.length) {
    pane.append(listing(view.equivalence.claims.map(claim =>
      claim.approval + '：本方案申请 ' + claim.request + ' 人，其他已发布方案占用 '
      + claim.byOtherPlans + ' 人，发布后合计 ' + claim.projected + ' / 上限 ' + claim.quota)));
  }

  const rows = el('div', undefined, 'group-rows');

  function updatePartition() {
    const total = [...rows.querySelectorAll('[name=gsize]')]
      .reduce((sum, control) => sum + (Number(control.value) || 0), 0);
    partition.replaceChildren();
    partition.append(el('strong', '招生总数 ' + plan.entrants + ' 人'));
    partition.append(document.createTextNode('；表单内群组合计 ' + total + ' 人；普通新生 '
      + (plan.entrants - total) + ' 人。' + (total > plan.entrants ? ' 超出招生总数！' : '')));
    partition.className = total > plan.entrants ? 'fact-line problem' : 'fact-line';
  }

  function addRow(initial = {}, index = 0) {
    const row = el('div', undefined, 'group-row');
    const id = input('gid', 'text', initial.id ?? 'G' + (index + 1));
    id.pattern = '[A-Z][A-Z0-9-]{0,23}';
    const title = input('gtitle', 'text', initial.title ?? '转入群组 ' + (index + 1));
    title.maxLength = 40;
    const size = input('gsize', 'number', initial.size === undefined ? '' : String(initial.size));
    size.min = '1'; size.max = '240';
    const approval = chooser('gapproval',
      approvals.length ? approvals.map(approval => approvalOption(approval, names)) : [['', '尚无批文，请先在「等效批文」签发']],
      initial.approval ?? approvals[0]?.id ?? '');
    const labTerm = chooser('glab',
      [['', '不适用']].concat([1, 2, 3, 4, 5, 6].map(term => [String(term), '第 ' + term + ' 学期'])),
      initial.labTerm === null || initial.labTerm === undefined ? '' : String(initial.labTerm));
    const hint = el('small', '', 'muted group-hint');

    function syncHint() {
      const current = byId.get(approval.value);
      if (current?.type === 'theory') {
        labTerm.required = true;
        hint.textContent = '理论免听：整课学分计入第 ' + (labTerm.value || '?') + ' 补修学期负荷，下游课程须排在其后。';
      } else {
        labTerm.required = false;
        hint.textContent = current ? TYPE_LABELS[current.type] + '：该课不计群组修读负荷与课时，但保留基础覆盖与先修满足。'
          : '请选择已签发批文。';
      }
    }
    approval.addEventListener('change', syncHint);
    labTerm.addEventListener('change', syncHint);
    const remove = button('移除群组', () => {
      if (rows.children.length > 1) {
        row.remove();
        updatePartition();
      }
    });
    const actions = el('div', undefined, 'group-actions');
    actions.append(remove);
    row.append(
      labeled('群组编号', id),
      labeled('群组名称', title),
      labeled('群组人数', size),
      labeled('认定批文', approval),
      labeled('实验补修学期', labTerm),
      hint,
      actions);
    rows.append(row);
    syncHint();
  }

  plan.groups.forEach((group, index) => addRow(group, index));
  if (!rows.children.length) addRow({}, 0);
  rows.addEventListener('input', updatePartition);
  rows.addEventListener('change', updatePartition);

  const addButton = button('添加群组', () => addRow({}, rows.children.length));
  const editor = form('保存群组认定', [rows, addButton], async values => {
    if (!approvals.length) throw new Error('尚无可用批文，请先在顶部「等效批文」中签发');
    const ids = values.getAll('gid');
    const titles = values.getAll('gtitle');
    const sizes = values.getAll('gsize');
    const selected = values.getAll('gapproval');
    const labs = values.getAll('glab');
    const groups = ids.map((rawId, index) => {
      const id = rawId.trim();
      const title = titles[index].trim();
      const size = Number(sizes[index]);
      const approvalId = selected[index];
      const approval = byId.get(approvalId);
      if (!/^[A-Z][A-Z0-9-]{0,23}$/.test(id)) throw new Error('群组 ' + (index + 1) + ' 编号格式有误');
      if (!title) throw new Error('群组 ' + id + ' 名称不能为空');
      if (!Number.isSafeInteger(size) || size < 1 || size > 240) throw new Error('群组 ' + id + ' 人数须为 1 至 240 的整数');
      if (!approval) throw new Error('群组 ' + id + ' 关联的批文不存在');
      let labTerm = null;
      if (approval.type === 'theory') {
        labTerm = Number(labs[index]);
        if (!Number.isInteger(labTerm) || labTerm < 1 || labTerm > 6) {
          throw new Error('群组 ' + id + ' 是理论免听批文，必须指定 1 至 6 学期内的实验补修学期');
        }
      }
      return { id, title, size, approval: approvalId, labTerm };
    });
    const seen = new Set();
    for (const group of groups) {
      if (seen.has(group.id)) throw new Error('群组编号重复：' + group.id);
      seen.add(group.id);
    }
    const total = groups.reduce((sum, group) => sum + group.size, 0);
    if (total > plan.entrants) {
      throw new Error('转入生群组人数合计 ' + total + ' 超过方案总招生人数 ' + plan.entrants);
    }
    await context.submit('revise', {
      title: plan.title,
      entrants: plan.entrants,
      offerings: plan.offerings,
      groups
    }, view.version);
  });

  pane.append(editor,
    el('p', '保存后请到「培养安排」核对分群组学期学分（每群组每学期不超过 12 学分），到「资源占用」核对理论与实验双轨分班。', 'muted'));
  updatePartition();
  return pane;
}
