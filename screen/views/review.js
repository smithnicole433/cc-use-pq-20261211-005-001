import { el, form, input, labeled, listing } from '../elements.js';
import { equivalenceText } from '../../curriculum/equivalence.js';

const labels = { degree: '培养审阅', capacity: '资源审阅' };

function signatureView(item) {
  if (item.valid) return '已签署 · ' + item.recorded.note;
  return item.recorded ? '签署依据已变化，需重新确认' : '待签署';
}

export async function render(context) {
  const data = await context.get('review');
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '签署发布'));

  const equivalence = data.equivalence ?? { passed: true, evidence: [] };
  pane.append(el('h3', '批文认定核对'),
    el('p', equivalence.passed ? '群组批文均已生效，名额投影未突破核准上限'
      : '存在 ' + equivalence.evidence.length + ' 项批文认定问题，须先在「群组认定」修正',
      equivalence.passed ? 'muted' : 'problem'));
  if (!equivalence.passed) {
    const issues = el('ul', undefined, 'records problem');
    for (const issue of equivalence.evidence) issues.append(el('li', equivalenceText(issue)));
    pane.append(issues);
  }

  for (const item of data.signatures) {
    const action = labels[item.key];
    const check = data[item.key];
    pane.append(el('h3', action), el('p', signatureView(item), item.valid ? 'muted' : undefined));
    if (!check.passed) {
      pane.append(el('p', '仍有 ' + check.evidence.length + ' 项未解决事项', 'problem'));
    } else if (!item.valid) {
      const note = input('note', 'text');
      note.maxLength = 160;
      pane.append(form('签署' + action, [labeled(action + '意见', note)], values =>
        context.submit('sign', { key: item.key, note: values.get('note'), fingerprint: data.fingerprint },
          data.version)));
    }
  }
  if (data.signatures.every(item => item.valid) && equivalence.passed) {
    const note = input('note', 'text');
    note.maxLength = 160;
    pane.append(form('发布版本', [labeled('发布说明', note)], values =>
      context.submit('publish', { note: values.get('note') }, data.version)));
  } else if (!equivalence.passed) {
    pane.append(listing(['批文认定未通过，当前两项签署不能用于发版；修正批文绑定后旧签署将自动失效并重审。']));
  } else {
    pane.append(listing(['发布需要与当前候选和生效供给一致的两项签署。']));
  }
  return pane;
}
