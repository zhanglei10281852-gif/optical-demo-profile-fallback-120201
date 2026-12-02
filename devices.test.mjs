import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualLightBox, Photometer } from './src/devices.mjs';
import { StoreController } from './src/controller.mjs';
import { verifyStand, lanesEqual, totalBrightness } from './src/verify.mjs';

const p1 = { id: 'p1', lanes: [2, 1], card: 'c1' };
const p2 = { id: 'p2', lanes: [1, 2], card: 'c2' };

function pairStore() {
  const store = new StoreController('T');
  store.onboardBox({ id: 'A', fw: 'new', cards: ['c1', 'c2'] });
  store.onboardBox({ id: 'B', fw: 'new', cards: ['c1', 'c2'] });
  store.registerProfile(p1);
  store.registerProfile(p2);
  store.registerStand({ id: 'AB', boxIds: ['A', 'B'], mode: 'pair' });
  return store;
}

test('新固件灯箱：分灯道采用、暂存、提交互不串灯', () => {
  const box = new VirtualLightBox({ id: 'A', fw: 'new', cards: ['c1', 'c2'] });
  box.adopt(p1);
  assert.deepEqual(box.lanes, [2, 1]);
  box.stage(p2);
  // 暂存不改变当前灯光
  assert.deepEqual(box.lanes, [2, 1]);
  assert.equal(box.stagedProfile.id, 'p2');
  box.commitStaged();
  assert.deepEqual(box.lanes, [1, 2]);
  assert.equal(box.stagedProfile, null);
});

test('旧固件灯箱：不能暂存；回切丢暂存但保留当前灯光', () => {
  const box = new VirtualLightBox({ id: 'B', fw: 'new', cards: ['c1', 'c2'] });
  box.adopt(p1);
  box.stage(p2);
  box.fallback('old');
  assert.deepEqual(box.lanes, [2, 1], '回切不得抹掉观众正在看的灯光');
  assert.equal(box.stagedProfile, null);
  assert.deepEqual(box.caps, ['single']);
  assert.throws(() => box.stage(p2), error => error.code === 'OLD_FW_NO_STAGE');
  box.restore('new');
  assert.deepEqual([...box.caps].sort(), ['pair', 'single', 'stage'].sort());
});

test('光敏计按灯道读数，总量含环境底噪且不能代替灯道身份', () => {
  const box = new VirtualLightBox({ id: 'A', fw: 'new' });
  box.adopt(p1);
  const meter = new Photometer({ ambient: 4 });
  const payload = meter.read(box).payload;
  assert.deepEqual(payload[1], [2, 1]);
  assert.equal(payload[2], 7); // 2+1+4
  assert.equal(totalBrightness(payload[1]), totalBrightness(p2.lanes));
  assert.equal(lanesEqual(payload[1], p2.lanes), false);
});

test('屏卡只能显示已挂载的说明卡版本', () => {
  const box = new VirtualLightBox({ id: 'A', fw: 'new', cards: ['c1'] });
  assert.throws(() => box.screen.show('c2'), error => error.code === 'CARD_NOT_SUPPORTED');
  box.screen.show('c1');
  assert.equal(box.screen.current, 'c1');
});

test('配对柜半采用：一屏新灯一屏旧灯时 HALF_ADOPTED/HALF_CARD 全部报出', () => {
  const store = pairStore();
  store.ingest(['adopted', 'A', 'p2', 'new']);
  store.ingest(['adopted', 'B', 'p1', 'new']); // B 仍亮旧灯
  store.ingest(['screenShown', 'A', 'c2']);    // 只有 A 换了新说明
  store.ingest(['screenShown', 'B', 'c1']);    // B 仍显示旧说明
  store.readPhotometer('A');
  store.readPhotometer('B');
  const report = verifyStand(store.state, 'AB', 'p2', 'pair');
  assert.equal(report.ok, false);
  const codes = report.reasons.map(item => item.code);
  assert.ok(codes.includes('HALF_ADOPTED'));
  assert.ok(codes.includes('HALF_CARD'));
  assert.ok(codes.includes('ADOPTED_WRONG_PROFILE'));
  assert.ok(codes.includes('CARD_MISMATCH'));
});

test('缺光敏回报的屏报 PHOTO_MISSING，配对柜升级为 HALF_PHOTO', () => {
  const store = pairStore();
  for (const boxId of ['A', 'B']) {
    store.ingest(['adopted', boxId, 'p2', 'new']);
    store.ingest(['screenShown', boxId, 'c2']);
  }
  store.readPhotometer('A'); // 只有 A 有回报
  const report = verifyStand(store.state, 'AB', 'p2', 'pair');
  assert.equal(report.ok, false);
  const codes = report.reasons.map(item => item.code);
  assert.ok(codes.includes('PHOTO_MISSING'));
  assert.ok(codes.includes('HALF_PHOTO'));
});

test('灯道数不符报 PHOTO_LANE_COUNT，灯具声明稳定灯道漂移也拦截', () => {
  const store = new StoreController('T');
  store.onboardBox({ id: 'C', fw: 'old', stableLanes: [2, 1], cards: ['c1'] });
  store.registerProfile(p1);
  store.registerStand({ id: 'C', boxIds: ['C'], mode: 'single' });
  store.ingest(['adopted', 'C', 'p1', 'old']);
  store.ingest(['screenShown', 'C', 'c1']);
  store.ingestHistory([['photo', 'C', [9], 9]]);
  const report = verifyStand(store.state, 'C', 'p1', 'single');
  assert.ok(report.reasons.some(item => item.code === 'PHOTO_LANE_COUNT'));
  // 正确灯道数但偏离灯具声明的稳定灯道
  store.ingestHistory([['photo', 'C', [1, 2], 3]]);
  const drift = verifyStand(store.state, 'C', 'p1', 'single');
  assert.ok(drift.reasons.some(item => item.code === 'LIGHT_DRIFT'));
});

test('单屏柜只允许 single 模式，模式与柜型不符直接拒绝', () => {
  const store = new StoreController('T');
  store.onboardBox({ id: 'C', fw: 'old', cards: ['c1'] });
  store.registerProfile(p1);
  store.registerStand({ id: 'C', boxIds: ['C'], mode: 'single' });
  assert.throws(() => verifyStand(store.state, 'C', 'p1', 'pair'),
    error => error.code === 'SESSION_MODE');
});

test('外部不能编造 photo 事件：普通 ingest 拒绝，只能走光敏计或可信历史', () => {
  const store = pairStore();
  const fake = store.ingest(['photo', 'A', [1, 2], 3]);
  assert.equal(fake.accepted, false);
  assert.equal(fake.code, 'EVENT_OUT_OF_ORDER');
  const real = store.readPhotometer('A');
  assert.deepEqual(real[1], [0, 0]);
});

test('未登记设备/版本/展柜的反馈全部隔离且带原因码', () => {
  const store = pairStore();
  const unknownBox = store.ingest(['adopted', 'Z', 'p1', 'new']);
  assert.equal(unknownBox.accepted, false);
  assert.equal(unknownBox.code, 'UNKNOWN_BOX');
  const unknownProfile = store.ingest(['adopted', 'A', 'nope', 'new']);
  assert.equal(unknownProfile.accepted, false);
  assert.equal(unknownProfile.code, 'UNKNOWN_PROFILE');
  assert.equal(store.quarantineList().length, 2);
});

test('固件能力边界：旧盒接入对照柜在登记阶段即被拒', () => {
  const store = new StoreController('T');
  store.onboardBox({ id: 'O', fw: 'old', caps: ['single'], cards: ['c1'] });
  store.onboardBox({ id: 'N', fw: 'new', cards: ['c1'] });
  store.registerProfile(p1);
  assert.throws(() => store.registerStand({ id: 'ON', boxIds: ['O', 'N'], mode: 'pair' }),
    error => error.code === 'FW_OLD_CANNOT_PAIR');
});

test('隔离事件不改设备状态：被拒采用后灯箱保持原灯道', () => {
  const store = pairStore();
  store.ingest(['adopted', 'A', 'p1', 'new']);
  const rejected = store.ingest(['adopted', 'A', 'p2', 'weird-fw']);
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.code, 'FW_MISMATCH');
  assert.equal(store.describeBox('A').currentProfile, 'p1');
  assert.deepEqual(store.boxes.get('A').lanes, [2, 1]);
});
