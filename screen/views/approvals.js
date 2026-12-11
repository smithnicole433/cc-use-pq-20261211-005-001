import { button, chooser, el, form, input, labeled, listing } from '../elements.js';

const TYPE_LABELS = { full: '整课免修', theory: '免听理论·补实验' };
const STATUS_LABELS = { pending: '待确认', confirmed: '已生效', revoked: '已撤销' };

function actionRecord(action, id, version, data) {
  const request = 'WEB-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase();
  return { request, action, id, version, data };
}

async function postAction(get, record) {
  return get('/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(record)
  });
}

function cardLine(approval, courseTitle) {
  return approval.id + ' · ' + courseTitle + ' · ' + TYPE_LABELS[approval.type]
    + ' · 核准 ' + approval.quota + ' 人 · 已发布占用 ' + approval.used + ' 人 · 可用 '
    + approval.available + ' 人 · ' + STATUS_LABELS[approval.status];
}

export async function render(context) {
  const { get, active } = context;
  const catalog = await get('/api/catalog');
  const courseNames = new Map(catalog.map(course => [course.id, course.title]));
  const pane = el('section', undefined, 'pane approvals-pane');
  pane.append(
    el('h2', '等效认定批文'),
    el('p', '开课教学部按课程签发批文，明确认定类型与跨方案累计核准名额；只有已生效批文可作为候选方案的认定依据。已发布版本永久冻结发版时的批文依据。', 'muted'));

  const notice = el('p', '', 'muted');
  notice.setAttribute('role', 'status');
  const listRegion = el('div', undefined, 'approval-list');

  async function refresh() {
    if (!active()) return;
    const data = await get('/api/approvals');
    if (!active()) return;
    listRegion.replaceChildren();
    if (!data.approvals.length) {
      listRegion.append(el('p', '尚未签发批文', 'muted'));
      return;
    }
    for (const approval of data.approvals) {
      const card = el('div', undefined, 'approval-card');
      card.dataset.approvalId = approval.id;
      const title = el('h3', approval.id + ' · ' + (courseNames.get(approval.course) ?? approval.course));
      const line = el('p', cardLine(approval, courseNames.get(approval.course) ?? approval.course),
        approval.status === 'revoked' ? 'problem' : 'muted');
      const tags = el('div', undefined, 'tags');
      tags.append(el('span', TYPE_LABELS[approval.type], 'tag'),
        el('span', STATUS_LABELS[approval.status], 'tag tag-' + approval.status));
      card.append(title, tags, line);

      async function run(action, version, data) {
        notice.className = 'muted';
        notice.textContent = '正在提交';
        try {
          await postAction(get, actionRecord(action, approval.id, version, data));
          notice.textContent = '批文已更新';
          await refresh();
        } catch (error) {
          notice.className = 'problem';
          notice.textContent = error.message;
        }
      }

      if (approval.status === 'pending') {
        card.append(button('确认生效', () => run('approval-confirm', approval.version, {})));
      } else if (approval.status === 'confirmed') {
        const adjust = el('details');
        adjust.append(el('summary', '调整类型与名额'));
        const quota = input('quota', 'number', String(approval.quota));
        quota.min = '1'; quota.max = '1000';
        const type = chooser('type', [['full', '整课免修'], ['theory', '仅免听理论·补做实验']], approval.type);
        const adjustForm = form('保存调整', [
          labeled('调整核准名额', quota),
          labeled('调整认定类型', type)
        ], values => run('approval-update', approval.version, {
          quota: Number(values.get('quota')), type: values.get('type')
        }));
        adjust.append(adjustForm);
        card.append(adjust, button('撤销批文', () => run('approval-revoke', approval.version, {})));
      } else {
        card.append(el('p', '已撤销批文不得再作为审阅与发布依据。', 'problem'));
      }
      listRegion.append(card);
    }
  }

  const idInput = input('aid', 'text');
  idInput.placeholder = 'EQ-PHY-A-01';
  idInput.pattern = '[A-Z][A-Z0-9-]{1,23}';
  const courseSelect = chooser('course', catalog.map(course => [course.id, course.id + ' · ' + course.title]));
  const typeSelect = chooser('type', [['full', '整课免修（不计负荷、不占课时）'],
    ['theory', '仅免听理论（须指定实验补修学期）']], 'theory');
  const quotaInput = input('quota', 'number', '10');
  quotaInput.min = '1'; quotaInput.max = '1000';
  const statusSelect = chooser('status', [['confirmed', '签发即确认生效'], ['pending', '先签发为待确认']], 'confirmed');

  const issueForm = form('签发批文', [
    labeled('批文编号', idInput),
    labeled('认定课程', courseSelect),
    labeled('认定类型', typeSelect),
    labeled('核准总人数上限（跨方案累计）', quotaInput),
    labeled('确认生效状态', statusSelect)
  ], async values => {
    const id = values.get('aid').trim();
    await postAction(get, actionRecord('approval-create', id, 0, {
      course: values.get('course'),
      type: values.get('type'),
      quota: Number(values.get('quota')),
      status: values.get('status')
    }));
    notice.className = 'muted';
    notice.textContent = '批文 ' + id + ' 已签发';
    idInput.value = '';
    await refresh();
  });
  issueForm.dataset.issueForm = 'approvals';

  pane.append(
    el('h3', '签发新批文'),
    issueForm,
    el('h3', '已签发批文'),
    notice,
    listRegion);
  await refresh();
  return pane;
}
