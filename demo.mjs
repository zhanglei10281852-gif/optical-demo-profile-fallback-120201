// 本地联调演示：跑 inputs/case.json 全流程，并附加半采用拦截、撤销、多门店接入、日志接续演示。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCase, runCase, buildFallbackScene } from './src/scenario.mjs';
import { StoreController } from './src/controller.mjs';
import { DomainError } from './src/reasons.mjs';

const line = title => console.log(`\n── ${title} ${'─'.repeat(Math.max(0, 64 - title.length))}`);

function show(entry) {
  console.log('•', entry.step, JSON.stringify(
    Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'step')),
    null, 0
  ));
}

async function main() {
  const caseData = await loadCase();

  line('1. case.json 全流程（回切 / 加载 / 收尾 / 恢复 / 入场 / 独立单屏）');
  const result = runCase(caseData);
  for (const entry of result.trace) show(entry);
  console.log('隔离区事件：', result.quarantine.map(item => `${item.type} -> ${item.code}`));
  console.log('已展示台账：', result.finalStatus.seen);
  console.log('当前指纹：', result.finalStatus.fingerprint.slice(0, 16), '…');

  line('2. 前台按"加载"不会换灯：半采用展柜被拦截，两屏必须逐一核对');
  const c2 = buildFallbackScene(caseData);
  // 只让 A 换说明卡：一块读新说明、一块还亮旧灯（加载按钮绝不会替 B 换灯）
  c2.ingest(['screenShown', 'A', 'c2']);
  const half = c2.mismatchReport('AB', 'p2', 'pair');
  console.log('半采用核对 ok =', half.ok);
  console.log('原因：', [...new Set(half.problems.map(item => item.code))]);
  console.log('结论：前台"加载"只发票，不逐屏核对通过就绝不开放下一组');

  line('3. 撤销：暂存可撤销；进行中的组只能完整结束');
  const c3 = runCase(caseData).controller;
  // g2 入场后再尝试撤销 AB，应被拒绝
  try {
    c3.undo('AB', 'g2');
  } catch (error) {
    console.log('• 进行中撤销被拒：', error.code, '-', error.message);
  }
  // 新开一个门店演示暂存撤销
  const fresh = new StoreController('S9');
  fresh.onboardBox({ id: 'X', fw: 'new' });
  fresh.onboardBox({ id: 'Y', fw: 'new' });
  fresh.registerProfile({ id: 'q1', lanes: [3, 0], card: 'k1' });
  fresh.registerStand({ id: 'XY', boxIds: ['X', 'Y'], mode: 'pair' });
  fresh.stageNext('XY', 'q1');
  console.log('• 暂存后：', fresh.describeBox('X').stagedProfile);
  console.log('• 撤销结果：', fresh.undo('XY'));
  console.log('• 撤销后：', fresh.describeBox('X').stagedProfile);

  line('4. 多门店接入：新门店登记新的盒、灯、屏并完成一次单屏示范');
  const other = new StoreController('S2');
  other.onboardBox({ id: 'D', fw: 'new', stableLanes: [1, 2], cards: ['c2'] });
  other.registerProfile({ id: 'p2', lanes: [1, 2], card: 'c2' });
  other.registerStand({ id: 'D', boxIds: ['D'], mode: 'single' });
  other.ingest(['adopted', 'D', 'p2', 'new']);
  other.ingest(['screenShown', 'D', 'c2']);
  other.readPhotometer('D');
  console.log('• S2 单屏核对：', other.verify('D', 'p2', 'single').ok);
  console.log('• S2 启动示范：', other.startSingle({ groupId: 'h1', standId: 'D', profileId: 'p2' }));
  console.log('• 查失配（无失配）：', other.mismatchReport('D', 'p2', 'single'));

  line('5. 接续：事件日志落盘后用新进程视角 resume，现场状态完全重建');
  const dir = await mkdtemp(join(tmpdir(), 'optical-demo-'));
  try {
    const logFile = join(dir, 'events.jsonl');
    const first = runCase(caseData, { storeId: 'S1', logFile }).controller;
    const before = first.fingerprint();
    const resumed = StoreController.resume('S1', logFile);
    console.log('• 重建指纹一致：', resumed.fingerprint() === before);
    console.log('• 重建后进行中/历史：', resumed.state.history.map(item => item.groupId),
      '当前组：', Object.values(resumed.state.sessions).map(item => item.groupId));
    console.log('• 重建后盒子状态：', resumed.describeBox('B'));
    const staleTicket = Object.values(resumed.state.tickets)[0];
    console.log('• 已领取票据：', staleTicket.code, staleTicket.status);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  line('6. 资格票与实物状态绑定：换固件后旧票变 STALE，必须重新从前台领取');
  const ticketDemo = new StoreController('S3');
  ticketDemo.onboardBox({ id: 'E', fw: 'new', cards: ['c1'] });
  ticketDemo.registerProfile({ id: 'p1', lanes: [2, 1], card: 'c1' });
  ticketDemo.registerStand({ id: 'E', boxIds: ['E'], mode: 'single' });
  ticketDemo.ingest(['adopted', 'E', 'p1', 'new']);
  ticketDemo.ingest(['screenShown', 'E', 'c1']);
  ticketDemo.readPhotometer('E');
  const issued = ticketDemo.requestTicket({ groupId: 'j1', standId: 'E', profileId: 'p1', mode: 'single' });
  console.log('• 发票据：', issued.ticket.code);
  ticketDemo.fallbackBox('E');
  try {
    ticketDemo.redeemTicket('j1');
  } catch (error) {
    console.log('• 实物变化后旧票入场被拒：', error.code, '-', error.message);
  }
  ticketDemo.restoreBox('E');
  ticketDemo.revokeTicket('j1');
  const reissued = ticketDemo.requestTicket({ groupId: 'j1', standId: 'E', profileId: 'p1', mode: 'single' });
  console.log('• 重新领取后入场：', ticketDemo.redeemTicket('j1').entered, '票据', reissued.ticket.code);

  console.log('\n全部演示完成。');
}

main().catch(error => {
  console.error(error instanceof DomainError ? `[${error.code}] ${error.message}` : error);
  process.exitCode = 1;
});
