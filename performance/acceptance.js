import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { seed } from '../editions/demo.js';
import { build } from './build.js';
import { browserProcess, handset, sample } from './device.js';

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

function requested(profile, path) {
  return profile.resources.some(entry => entry.path === path);
}

async function assertNoOverflow(page, stage) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    bodyScrollWidth: document.body.scrollWidth
  }));
  assert.ok(metrics.scrollWidth <= metrics.innerWidth,
    stage + ' 横向溢出: ' + JSON.stringify(metrics));
  assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth + 1,
    stage + ' body 横向溢出: ' + JSON.stringify(metrics));
}

async function issueApproval(page, values) {
  const issueForm = page.locator('form[data-issue-form="approvals"]');
  await issueForm.getByLabel('批文编号', { exact: true }).fill(values.id);
  await issueForm.getByLabel('认定课程').selectOption(values.course);
  await issueForm.getByLabel('认定类型').selectOption(values.type);
  await issueForm.getByLabel('核准总人数上限（跨方案累计）', { exact: true }).fill(String(values.quota));
  await issueForm.getByLabel('确认生效状态').selectOption(values.status ?? 'confirmed');
  await issueForm.getByRole('button', { name: '签发批文', exact: true }).click();
  await page.getByText('批文 ' + values.id + ' 已签发').waitFor();
  await page.locator('.approval-card', { hasText: values.id }).waitFor();
}

async function scenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 47);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const stages = {};
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    stages.initial = await sample(page, 'directory-ready');
    assert.equal(stages.initial.scripts.requests, 1);
    assert.equal(stages.initial.data.requests, 1);
    assert.ok(requested(stages.initial, '/api/plans'));
    assert.ok(stages.initial.data.body < 1900);
    await assertNoOverflow(page, 'directory-ready');

    // 1) 开课教学部签发两份已确认批文（整课免修 + 理论免听补实验）
    await page.getByRole('button', { name: '等效批文', exact: true }).click();
    await page.getByRole('heading', { name: '等效认定批文', exact: true }).waitFor();
    await issueApproval(page, { id: 'EQ-MATH-A', course: 'MATH-A', type: 'full', quota: 12 });
    await issueApproval(page, { id: 'EQ-MATE', course: 'MATE-A', type: 'theory', quota: 8 });
    stages.approvals = await sample(page, 'approvals-issued');
    assert.ok(requested(stages.approvals, '/api/approvals'));
    if (mode === 'split') {
      assert.ok(stages.approvals.resources.some(item => /\/approvals-.*\.js$/.test(item.path)));
    }
    await assertNoOverflow(page, 'approvals');

    // 2) 打开 PILOT-01，划分两个互不重叠的转入生群组并绑定批文
    await page.getByRole('button', { name: /^PILOT-01/ }).first().click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    stages.overview = await sample(page, 'plan-open');

    await openTab(page, '群组认定');
    await page.locator('.group-row').first().getByLabel('群组人数').waitFor();
    const row1 = page.locator('.group-row').nth(0);
    await row1.getByLabel('群组编号').fill('G1');
    await row1.getByLabel('群组名称').fill('代数免修组');
    await row1.getByLabel('群组人数').fill('6');
    await row1.getByLabel('认定批文').selectOption('EQ-MATH-A');
    await page.getByRole('button', { name: '添加群组', exact: true }).click();
    const row2 = page.locator('.group-row').nth(1);
    await row2.getByLabel('群组编号').fill('G2');
    await row2.getByLabel('群组名称').fill('材料补修组');
    await row2.getByLabel('群组人数').fill('4');
    await row2.getByLabel('认定批文').selectOption('EQ-MATE');
    await row2.getByLabel('实验补修学期').selectOption('3');
    await page.getByRole('button', { name: '保存群组认定', exact: true }).click();
    await page.getByText('已保存', { exact: true }).waitFor();

    await openTab(page, '群组认定');
    await page.getByText('表单内群组合计 10 人；普通新生 10 人。').waitFor();
    assert.equal(await page.locator('.group-row').nth(1).getByLabel('实验补修学期').inputValue(), '3');
    stages.groupsSaved = await sample(page, 'groups-saved');
    assert.ok(requested(stages.groupsSaved, '/api/plans/PILOT-01/groups'));
    if (mode === 'split') {
      assert.ok(stages.groupsSaved.resources.some(item => /\/groups-.*\.js$/.test(item.path)));
    }
    await assertNoOverflow(page, 'groups');

    // 3) 培养安排：分群组单学期负荷与基础覆盖
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    await page.locator('.cohort-card', { hasText: '普通新生 · 10 人' }).waitFor();
    await page.locator('.cohort-card', { hasText: '代数免修组' }).getByText('第1学期：3 学分').waitFor();
    const g2Card = page.locator('.cohort-card', { hasText: '材料补修组' });
    await g2Card.getByText('第2学期：4 学分').waitFor();
    await g2Card.getByText('第3学期：6 学分').waitFor();
    stages.curriculum = await sample(page, 'curriculum-open');
    assert.ok(requested(stages.curriculum, '/api/plans/PILOT-01/curriculum'));
    assert.ok(!requested(stages.curriculum, '/api/plans/PILOT-01/allocation'));
    if (mode === 'split') {
      assert.ok(stages.curriculum.resources.some(item => /\/curriculum-.*\.js$/.test(item.path)));
      assert.ok(!stages.curriculum.resources.some(item => /\/(allocation|review|history)-.*\.js$/.test(item.path)));
    }

    // 4) 招生 35：保留群组，综合实验室第 4 学期超额 -4h
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('35');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText(/当前候选 v\d+ · 35 人/).waitFor();
    await openTab(page, '资源占用');
    await page.getByText('存在资源超额').waitFor();
    await page.getByLabel('核对学期').selectOption('4');
    await page.getByText(/综合实验室 .*剩余 -4h/).waitFor();
    stages.over = await sample(page, 'capacity-failed');
    await assertNoOverflow(page, 'capacity-failed');

    // 调回 25 人（群组随完整方案一并保留）
    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('25');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText(/当前候选 v\d+ · 25 人/).waitFor();

    // 5) 核对双轨分班：理论听课与进实验室分别折算
    await openTab(page, '资源占用');
    await page.locator('.track-row', { hasText: '实验物理' }).first().waitFor();
    await page.getByText(/实际听课 25 人 · 班额折算 2 个班（48 人容量）· 教师课时 14h/).waitFor();
    await page.getByText(/实际听课 19 人 · 班额折算 1 个班（32 人容量）· 教师课时 6h/).waitFor();
    await page.getByLabel('核对学期').selectOption('3');
    await page.getByText(/基础实验室 · 已占 16h · 保留 14h · 剩余 1h/).waitFor();
    const makeupRow = page.locator('.track-row', { hasText: '材料与结构' })
      .filter({ hasText: '含当期补做转入生' });
    await makeupRow.getByText(/进实验室 4 人（含当期补做转入生） · 班额折算 1 个班（24 人容量）· 实验时数 4h/).waitFor();
    stages.dualTrack = await sample(page, 'dual-track');
    await assertNoOverflow(page, 'dual-track');

    // 6) 两项签署 + 发布（发布版 2，含群组与批文依据）
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('春季转入分群组认定后批准');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();

    // 7) 历史快照与版本对比包含群组认定差异
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 25 人', { exact: true }).waitFor();
    await page.getByText('转入群组认定差异').waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '读取候选操作' }).click();
    await page.getByText(/候选 v\d+.*发布版 2/).waitFor();
    stages.edition = await sample(page, 'edition-comparison');
    assert.ok(requested(stages.edition, '/api/plans/PILOT-01/compare'));
    assert.ok(requested(stages.edition, '/api/plans/PILOT-01/editions/1'));

    // 8) 生效供给池级溯源：第 4 学期综合实验室与第 3 学期基础实验室补做构成
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText('· 已用 16h · 保留 10h · 余量 4h', { exact: false }).waitFor();
    stages.supply = await sample(page, 'supply-summary');
    assert.ok(!requested(stages.supply, '/api/portfolio/pool'));
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    await page.getByText(/智能制造实验 · 2 个班 · 16h · PILOT-01 25 人/).waitFor();
    stages.pool = await sample(page, 'supply-attribution');
    assert.ok(requested(stages.pool, '/api/portfolio/pool'));
    await assertNoOverflow(page, 'supply-pool');

    await page.getByLabel('学期').selectOption('3');
    await page.getByText(/基础实验室 · 已用 16h · 保留 14h · 余量 1h/).waitFor();
    await page.getByRole('button', { name: '基础实验室', exact: true }).click();
    await page.getByText(/材料与结构 · 1 个班 · 4h · PILOT-01 4 人 · 进实验室 4 人（含当期补做）/).waitFor();
    await page.getByText(/信号与测量 · 2 个班 · 12h · PILOT-01 25 人/).waitFor();
    stages.poolTrace = await sample(page, 'pool-trace');

    // 9) 事后撤销 EQ-MATE：已发布快照与池级明细必须保持发版当时冻结构成
    await page.getByRole('button', { name: '等效批文', exact: true }).click();
    await page.getByRole('heading', { name: '等效认定批文', exact: true }).waitFor();
    const mateCard = page.locator('.approval-card', { hasText: 'EQ-MATE' });
    await mateCard.getByRole('button', { name: '撤销批文' }).click();
    await page.locator('.approval-card', { hasText: 'EQ-MATE' })
      .getByText('已撤销批文不得再作为审阅与发布依据。').waitFor();

    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('3');
    await page.getByText(/基础实验室 · 已用 16h · 保留 14h · 余量 1h/).waitFor();
    await page.getByRole('button', { name: '基础实验室', exact: true }).click();
    await page.getByText(/材料与结构 · 1 个班 · 4h · PILOT-01 4 人/).waitFor();
    stages.poolFrozen = await sample(page, 'pool-frozen-after-revoke');
    await assertNoOverflow(page, 'frozen-pool');

    stages.end = await sample(page, 'journey-end');
    assert.ok(stages.end.cls <= 0.05, '全程累计 CLS 超过 0.05: ' + stages.end.cls);
    assert.deepEqual(errors, []);

    return {
      profile: Object.values(stages),
      stageNames: Object.keys(stages),
      editions: store.history('PILOT-01'),
      frozen1: store.edition('PILOT-01', 1),
      frozen2: store.edition('PILOT-01', 2),
      difference: store.difference('PILOT-01', 1, 2),
      approvals: store.approvalList(),
      poolBasicTerm3: store.publishedPool(3, 'lab', 'basic'),
      overview: store.overview('PILOT-01')
    };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

await build();
const browser = await browserProcess();
const modes = (process.env.ACCEPT_MODES || 'split,single').split(',').map(item => item.trim()).filter(Boolean);
try {
  const results = {};
  for (const mode of modes) results[mode] = await scenario(browser, mode);
  const split = results.split;
  const single = results.single;
  if (split) {
    assert.ok(split.profile[0].scripts.body <= 9500,
      'split 首屏脚本 ' + split.profile[0].scripts.body + ' 字节超过 9500');
  }
  if (split && single) {
    assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body,
      'single 首屏脚本未超过 split 的 1.45 倍');
    assert.deepEqual(split.editions, single.editions);
    assert.deepEqual(split.difference, single.difference);
    assert.deepEqual(split.frozen1, single.frozen1);
    assert.deepEqual(split.frozen2, single.frozen2);
    assert.deepEqual(split.approvals, single.approvals);
    assert.deepEqual(split.poolBasicTerm3, single.poolBasicTerm3);
    assert.deepEqual(split.overview, single.overview);
  }
  const primary = split ?? single;
  const summary = {
    chromium: browser.version(),
    modes,
    sameOutcomes: Boolean(split && single),
    splitEntryBytes: split?.profile[0].scripts.body,
    singleEntryBytes: single?.profile[0].scripts.body,
    plansBodyBytes: primary.profile[0].data.body,
    maxCls: Math.max(...Object.values(results).flatMap(result => result.profile.map(item => item.cls))),
    splitStages: split?.stageNames,
    editions: primary.editions.map(item => [item.edition, item.entrants, item.groupCount]),
    approvals: primary.approvals.map(item => [item.id, item.type, item.quota, item.status, item.used])
  };
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
}
