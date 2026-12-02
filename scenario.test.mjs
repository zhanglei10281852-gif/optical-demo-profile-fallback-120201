import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCase, runCase, bootstrap, replayHistory, buildFallbackScene } from './src/scenario.mjs';
import { StoreController } from './src/controller.mjs';
import { lanesEqual, totalBrightness, lookalikesOf } from './src/verify.mjs';
import { canonical, sha256 } from './src/store.mjs';

const caseData = await loadCase();

test('完整 case.json：回切、加载、收尾、恢复、重新发票、入场、独立单屏全部按规则走通', () => {
  const result = runCase(caseData);
  assert.equal(result.trace.length >= 14, true);
  assert.deepEqual(result.quarantine.map(item => item.code), ['LATE_ADOPTION_REJECTED']);
  const seenKeys = result.finalStatus.seen.map(item => `${item.standId}/${item.profileId}/${item.mode}`);
  assert.deepEqual(seenKeys.sort(), ['AB/p1/pair', 'AB/p2/pair', 'C/p1/single'].sort());
  assert.equal(result.finalStatus.boxes.B.fw, 'new');
  assert.equal(result.finalStatus.boxes.B.halted, false);
  assert.equal(result.finalStatus.boxes.B.currentProfile, 'p2');
});

test('相同总亮度的两个灯道版本不是同一组合：p1 与 p2 互不为替身', () => {
  assert.equal(totalBrightness([2, 1]), totalBrightness([1, 2]));
  assert.equal(lanesEqual([2, 1], [1, 2]), false);
  const controller = bootstrap(caseData);
  assert.deepEqual(lookalikesOf(controller.state, 'p2'), ['p1']);
  // 外观相近读数被核为 LIGHT_DRIFT，不能升级成 p2
  const fallback = buildFallbackScene(caseData);
  fallback.ingestHistory([['photo', 'A', [2, 1], 9]]);
  const report = fallback.mismatchReport('AB', 'p2', 'pair');
  assert.ok(report.problems.some(item => item.code === 'LIGHT_DRIFT'));
});

test('旧固件不能参加对照：C 只能单屏，B 回切后 AB 对照被阻断', () => {
  const fallback = buildFallbackScene(caseData);
  const report = fallback.verify('AB', 'p2', 'pair');
  assert.equal(report.ok, false);
  const codes = report.reasons.map(item => item.code);
  assert.ok(codes.includes('FW_OLD_CANNOT_PAIR'));
  assert.ok(codes.includes('BOX_HALTED'));
  // 旧固件也不能暂存（停摆裁决优先；恢复后再验证旧能力语义）
  const stage = fallback.ingest(['stageAck', 'B', 'p2']);
  assert.equal(stage.accepted, false);
  assert.ok(['BOX_HALTED', 'FW_OLD_NO_STAGE'].includes(stage.code));
  // 登记一个用旧盒做对照的展柜应直接被拒
  assert.throws(() => fallback.registerStand({ id: 'X', boxIds: ['C', 'A'], mode: 'pair' }),
    error => error.code === 'FW_OLD_CANNOT_PAIR');
});

test('回切后当前组可完整结束，迟到的采用回报被隔离且不改变灯光', () => {
  const fallback = buildFallbackScene(caseData);
  const late = fallback.ingest(caseData.control.late);
  assert.equal(late.accepted, false);
  assert.equal(late.code, 'LATE_ADOPTION_REJECTED');
  assert.equal(fallback.describeBox('B').currentProfile, 'p1');
  assert.equal(fallback.describeBox('B').fw, 'old');
  // g1 仍可完整结束
  const closed = fallback.closeSession('g1', 'AB');
  assert.deepEqual(closed.history.map(item => item.groupId), ['g1']);
  // 重复收尾被拒
  assert.throws(() => fallback.closeSession('g1', 'AB'),
    error => error.code === 'SESSION_ALREADY_CLOSED');
});

test('前台加载只发票不换灯；重复按键幂等；票与实物指纹绑定', () => {
  const fallback = buildFallbackScene(caseData);
  const first = fallback.requestTicket({ groupId: 'g9', standId: 'AB', profileId: 'p2', mode: 'pair' });
  const second = fallback.requestTicket({ groupId: 'g9', standId: 'AB', profileId: 'p2', mode: 'pair' });
  assert.equal(first.repeated, false);
  assert.equal(second.repeated, true);
  assert.equal(second.ticket.code, first.ticket.code);
  // 发票没有动任何灯
  assert.equal(fallback.describeBox('A').currentProfile, 'p1');
  assert.equal(fallback.describeBox('B').currentProfile, 'p1');
  // 进行中组不能入场
  assert.throws(() => fallback.redeemTicket('g9'), error => error.code === 'SESSION_ACTIVE');
  fallback.closeSession('g1', 'AB');
  // 回切未恢复，核对不过，仍不能入场
  assert.throws(() => fallback.redeemTicket('g9'), error => error.code === 'TICKET_NOT_VERIFIED');
});

test('恢复配对并完成两屏逐一采用/换卡/光敏后，对照核对通过', () => {
  const fallback = buildFallbackScene(caseData);
  fallback.closeSession('g1', 'AB');
  const results = fallback.ingestHistory(caseData.inputs.restore);
  assert.ok(results.every(item => item.accepted));
  const report = fallback.verify('AB', 'p2', 'pair');
  assert.equal(report.ok, true);
  assert.deepEqual(report.boxes.map(item => item.boxId), ['A', 'B']);
});

test('资格票在实物变化后失效，必须重新发放；重复入场被拒', () => {
  const fallback = buildFallbackScene(caseData);
  fallback.closeSession('g1', 'AB');
  fallback.ingestHistory(caseData.inputs.restore);
  // 旧票绑定的是 p1/c1 的实物，恢复后已是 p2/c2
  assert.throws(() => fallback.redeemTicket('g2'), error => error.code === 'TICKET_STALE');
  fallback.revokeTicket('g2');
  fallback.requestTicket({ groupId: 'g2', standId: 'AB', profileId: 'p2', mode: 'pair' });
  const entry = fallback.redeemTicket('g2');
  assert.equal(entry.entered, 'g2');
  assert.throws(() => fallback.redeemTicket('g2'), error => error.code === 'TICKET_ALREADY_TAKEN');
});

test('独立柜可在对照柜进行中并行做有真实光敏回报的单屏示范', () => {
  const fallback = buildFallbackScene(caseData); // g1 仍在 AB 进行
  assert.equal(fallback.state.sessions.AB.groupId, 'g1');
  fallback.ingestHistory(caseData.inputs.independentActual);
  assert.equal(fallback.verify('C', 'p1', 'single').ok, true);
  // 没有光敏回报时单屏不能启动
  const bare = new StoreController('T1');
  bare.onboardBox({ id: 'Z', fw: 'old', cards: ['c1'] });
  bare.registerProfile({ id: 'p1', lanes: [2, 1], card: 'c1' });
  bare.registerStand({ id: 'Z', boxIds: ['Z'], mode: 'single' });
  assert.throws(() => bare.startSingle({ groupId: 'w1', standId: 'Z', profileId: 'p1' }),
    error => error.code === 'PHOTO_MISSING');
  // C 柜凭真实回报启动（先按独立流程发新票）
  fallback.requestTicket({ groupId: 'g3', standId: 'C', profileId: 'p1', mode: 'single' });
  const single = fallback.startSingle({ groupId: 'g3', standId: 'C', profileId: 'p1' });
  assert.equal(single.entered, 'g3');
  assert.deepEqual(Object.keys(fallback.state.sessions).sort(), ['AB', 'C']);
});

test('已展示组合台账：中途见过的组合不能编成从未显示过', () => {
  const fallback = buildFallbackScene(caseData);
  assert.equal(fallback.shownBefore('AB', 'p1', 'pair'), true);
  assert.equal(fallback.shownBefore('AB', 'p2', 'pair'), false);
  fallback.closeSession('g1', 'AB');
  fallback.ingestHistory(caseData.inputs.restore);
  fallback.revokeTicket('g2');
  fallback.requestTicket({ groupId: 'g2', standId: 'AB', profileId: 'p2', mode: 'pair' });
  const entry = fallback.redeemTicket('g2');
  assert.equal(entry.wasShownBefore, false);
  // 再次以同组合开场应识别为曾经展示
  fallback.closeSession('g2', 'AB');
  assert.equal(fallback.shownBefore('AB', 'p2', 'pair'), true);
});

test('撤销：未用暂存和未领取的票可撤销；进行中的组只能收尾', () => {
  const fresh = new StoreController('U1');
  fresh.onboardBox({ id: 'X', fw: 'new' });
  fresh.onboardBox({ id: 'Y', fw: 'new' });
  fresh.registerProfile({ id: 'q1', lanes: [3, 0], card: 'k1' });
  fresh.registerStand({ id: 'XY', boxIds: ['X', 'Y'], mode: 'pair' });
  fresh.stageNext('XY', 'q1');
  assert.equal(fresh.describeBox('X').stagedProfile, 'q1');
  fresh.undo('XY');
  assert.equal(fresh.describeBox('X').stagedProfile, null);
  // 没有可撤销对象时报错
  assert.throws(() => fresh.undo('XY'), error => error.code === 'NOTHING_STAGED');
  // 票据撤销：暂存提交采用后发票，再撤销未领取的票
  fresh.stageNext('XY', 'q1');
  fresh.ingest(['adopted', 'X', 'q1', 'new']);
  fresh.ingest(['adopted', 'Y', 'q1', 'new']);
  fresh.ingest(['screenShown', 'X', 'k1']);
  fresh.ingest(['screenShown', 'Y', 'k1']);
  fresh.readPhotometer('X');
  fresh.readPhotometer('Y');
  fresh.requestTicket({ groupId: 'u1', standId: 'XY', profileId: 'q1', mode: 'pair' });
  fresh.undo('XY', 'u1');
  assert.equal(fresh.state.tickets.u1, undefined);
});

test('事件日志接续：落盘后 resume 的指纹、会话、票据与现场完全一致', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'optical-resume-'));
  try {
    const logFile = join(dir, 'events.jsonl');
    const result = runCase(caseData, { storeId: 'S1', logFile });
    const before = result.controller.fingerprint();
    const resumed = StoreController.resume('S1', logFile);
    assert.equal(resumed.fingerprint(), before);
    assert.deepEqual(Object.keys(resumed.state.sessions).sort(), ['AB', 'C']);
    assert.equal(resumed.state.tickets.g2.status, 'taken');
    assert.equal(resumed.describeBox('B').currentProfile, 'p2');
    assert.deepEqual(resumed.boxes.get('B').lanes, [1, 2]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('多门店接入与失配查询：新门店登记盒/灯/屏后可开始示范并查因', () => {
  const store = new StoreController('S2');
  store.onboardBox({ id: 'D', fw: 'new', stableLanes: [1, 2], cards: ['c2'] });
  store.registerProfile({ id: 'p2', lanes: [1, 2], card: 'c2' });
  store.registerStand({ id: 'D', boxIds: ['D'], mode: 'single' });
  store.ingest(['adopted', 'D', 'p2', 'new']);
  store.ingest(['screenShown', 'D', 'c2']);
  // 未采光敏前的失配报告应明确指出 PHOTO_MISSING
  const missing = store.mismatchReport('D', 'p2', 'single');
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.some(item => item.code === 'PHOTO_MISSING'));
  store.readPhotometer('D');
  assert.equal(store.mismatchReport('D', 'p2', 'single').ok, true);
  const started = store.startSingle({ groupId: 'h1', standId: 'D', profileId: 'p2' });
  assert.equal(started.entered, 'h1');
});

test('指纹工具：规范化 JSON 对键序不敏感，内容变化则哈希变化', () => {
  assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
  assert.notEqual(sha256({ lanes: [2, 1] }), sha256({ lanes: [1, 2] }));
  assert.equal(sha256({ lanes: [2, 1] }), sha256({ lanes: [2, 1] }));
});

test('历史回放后设备内存现场与归约状态一致', () => {
  const controller = bootstrap(caseData);
  replayHistory(controller, caseData);
  assert.deepEqual(controller.boxes.get('B').lanes, [2, 1]);
  assert.equal(controller.boxes.get('B').fw, 'old');
  assert.equal(controller.boxes.get('A').screen.current, 'c1');
  assert.equal(controller.state.photos.B.lanes[0], 2);
});
