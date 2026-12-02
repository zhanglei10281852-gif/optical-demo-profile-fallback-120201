// 用 inputs/case.json 驱动完整联调：引导设备 -> 回放已见历史 -> 按 inputs 逐步执行 -> 对 control 负例断言。
import { readFile } from 'node:fs/promises';
import { StoreController } from './controller.mjs';
import { EventStore } from './store.mjs';
import { DomainError } from './reasons.mjs';

export async function loadCase(filePath = new URL('../inputs/case.json', import.meta.url)) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

export function bootstrap(caseData, { storeId = 'S1', logFile = null } = {}) {
  const controller = new StoreController(storeId, new EventStore(logFile));
  const allCards = [...new Set(Object.values(caseData.profiles).map(profile => profile.card))];

  // 先登记灯道版本/说明卡版本，再接入盒、灯、屏（屏卡挂载全部已登记卡版本）
  for (const [id, profile] of Object.entries(caseData.profiles)) {
    controller.registerProfile({ id, ...profile });
  }
  for (const [id, descriptor] of Object.entries(caseData.boxes)) {
    const stableLanes = caseData.stableLanes?.[id] ?? null;
    controller.onboardBox({
      id, fw: descriptor.fw, caps: descriptor.cap, stableLanes, cards: allCards
    });
  }
  for (const [id, boxIds] of Object.entries(caseData.stands)) {
    controller.registerStand({ id, boxIds, mode: boxIds.length > 1 ? 'pair' : 'single' });
  }
  return controller;
}

// 用 inputs/case.json 驱动完整联调
export function replayHistory(controller, caseData) {
  return controller.ingestHistory(caseData.history);
}

// 构建回切刚发生、尚未恢复配对的现场（g1 仍在进行，B 停摆，A 已暂存 p2）
export function buildFallbackScene(caseData, options = {}) {
  const controller = bootstrap(caseData, options);
  const history = replayHistory(controller, caseData);
  if (!history.every(item => item.accepted)) throw new Error('历史事件应全部入账');
  controller.requestTicket({ groupId: 'g2', standId: 'AB', profileId: 'p2', mode: 'pair' });
  return controller;
}

function check(condition, message) {
  if (!condition) throw new Error('场景断言失败：' + message);
}

export function runCase(caseData, options = {}) {
  const trace = [];
  const record = (step, detail) => {
    const entry = { step, ...detail };
    trace.push(entry);
    return entry;
  };
  const expectError = (fn, code, step) => {
    try {
      fn();
    } catch (error) {
      check(error instanceof DomainError && error.code === code, `${step} 应拒绝并给出 ${code}，实际 ${error.code ?? error.message}`);
      return record(step, { rejected: code, message: error.message });
    }
    throw new Error(`场景断言失败：${step} 本应被拒绝（${code}）`);
  };

  const controller = bootstrap(caseData, options);
  const history = replayHistory(controller, caseData);
  check(history.every(item => item.accepted), '历史事件应全部入账');
  record('replay', {
    accepted: history.length,
    seen: controller.state.seen.map(item => `${item.standId}/${item.profileId}/${item.mode}`)
  });

  // 回切后现场核对 p2/AB：B 停摆且只有 A 暂存，必须查出全部失配，不能放行
  const blocked = controller.mismatchReport('AB', 'p2', 'pair');
  check(!blocked.ok, '回切期间 AB 对照 p2 不能通过核对');
  check(blocked.lookalikes.includes('p1'), 'p1 与 p2 总亮度相同、灯道不同，应列为外观相近版本');
  record('verify-blocked', {
    stand: 'AB', profile: 'p2',
    lookalikes: blocked.lookalikes,
    problemCodes: blocked.problems.map(item => item.code)
  });

  // inputs.need：前台加载下一组（只发票，不换灯）
  const [, groupId, mode, profileId, standId] = caseData.inputs.need;
  const ticket = controller.requestTicket({ groupId, standId, profileId, mode });
  check(ticket.ticket.groupId === 'g2' && ticket.repeated === false, 'g2 首次加载应发新票');
  // 重复按键：返回同一张票
  const repeated = controller.requestTicket({ groupId, standId, profileId, mode });
  check(repeated.repeated && repeated.ticket.code === ticket.ticket.code, '重复按键不能重复领取同一档');
  record('request', { groupId, ticket: ticket.ticket.code, repeated: false });
  record('request-repeat', { groupId, ticket: repeated.ticket.code, repeated: true });

  // 本组未结束，预约票不能入场（加载按钮没有开放下一组）
  expectError(() => controller.redeemTicket('g2'), 'SESSION_ACTIVE', 'enter-before-close');

  // inputs.independent：独立柜 C 的单屏请求（旧固件可承接单屏）
  const [, g3, singleMode, p1, standC] = caseData.inputs.independent;
  const ticketC = controller.requestTicket({ groupId: g3, standId: standC, profileId: p1, mode: singleMode });
  record('request-independent', { groupId: g3, ticket: ticketC.ticket.code });

  // 负例 control.late：回切期间迟到的 B 采用 p2，必须隔离且不能追认
  const late = controller.ingest(caseData.control.late);
  check(!late.accepted && late.code === 'LATE_ADOPTION_REJECTED', '迟到采用应被拒绝');
  check(controller.describeBox('B').currentProfile === 'p1', '被拒事件不得改变 B 的实际灯光');
  record('control-late', { rejected: late.code });

  // inputs.close：g1 完整结束
  const [, closeGroup, closeStand] = caseData.inputs.close;
  const close = controller.closeSession(closeGroup, closeStand);
  check(close.history.length === 1 && close.history[0].groupId === 'g1', 'g1 应完整结束并入历史');
  record('close', { groupId: closeGroup, historyCount: close.history.length });

  // 负例 control.wrongTotal：光敏读数外观相近（总亮度同为 3、灯道为 p1 的 [2,1]）不能升级成 p2
  const wrong = controller.ingestHistory([['photo', 'A', caseData.control.wrongTotal, 9]]);
  check(wrong[0].accepted, '光敏读数先入账');
  const drift = controller.mismatchReport('AB', 'p2', 'pair');
  check(drift.problems.some(item => item.code === 'LIGHT_DRIFT'), '外观相近读数必须判 LIGHT_DRIFT');
  record('control-wrong-total', {
    measured: caseData.control.wrongTotal,
    rejectedAs: 'LIGHT_DRIFT',
    note: '总亮度相同但灯道不同，p1 不能互代 p2'
  });

  // inputs.restore：B 恢复新固件并重新完成配对，两屏逐一采用、换卡、给光敏回报
  const restore = controller.ingestHistory(caseData.inputs.restore);
  check(restore.every(item => item.accepted), '恢复序列应全部入账');
  record('restore', { accepted: restore.length });

  const verified = controller.verify('AB', 'p2', 'pair');
  check(verified.ok, '恢复配对后 AB/p2 应通过逐屏核对');
  record('verify-restored', { ok: true, boxes: verified.boxes.map(item => item.boxId) });

  // 实物已从 p1/c1 换成 p2/c2：g2 的旧票与当前实物指纹脱钩，必须从前台重新发新票
  expectError(() => controller.redeemTicket('g2'), 'TICKET_STALE', 'stale-ticket');
  controller.revokeTicket('g2');
  const reissued = controller.requestTicket({ groupId: 'g2', standId: 'AB', profileId: 'p2', mode: 'pair' });
  check(reissued.repeated === false, '重新发放的应是新资格票');
  record('reissue-ticket', { groupId: 'g2', ticket: reissued.ticket.code });

  // inputs.take：第二组观众凭新票入场；重复入场被拒
  const [, takeGroup] = caseData.inputs.take;
  const entry = controller.redeemTicket(takeGroup);
  check(entry.entered === 'g2' && entry.wasShownBefore === false, 'g2 首次展示 p2/AB');
  record('take', entry);
  expectError(() => controller.redeemTicket('g2'), 'TICKET_ALREADY_TAKEN', 'take-repeat');

  // inputs.independentActual：独立柜 C 有真实光敏回报后做单屏
  const independent = controller.ingestHistory(caseData.inputs.independentActual);
  check(independent.every(item => true), 'C 单屏反馈应入账');
  const verifyC = controller.verify('C', 'p1', 'single');
  check(verifyC.ok, '旧固件单屏柜 C 应在真实光敏回报下通过核对');
  // g3 预约票早于真实光敏回报，实物变化后同样要重新领取
  expectError(() => controller.redeemTicket('g3'), 'TICKET_STALE', 'independent-stale');
  controller.revokeTicket('g3');
  const single = controller.startSingle({ groupId: 'g3', standId: 'C', profileId: 'p1' });
  check(single.entered === 'g3', 'g3 应能在独立柜启动单屏示范');
  record('independent-actual', { ...single, verified: true });

  return {
    controller,
    trace,
    finalStatus: controller.status(),
    quarantine: controller.quarantineList()
  };
}