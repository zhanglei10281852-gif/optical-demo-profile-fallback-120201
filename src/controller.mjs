// 门店示范控制器：把虚拟灯箱/屏卡/光敏计与追加式事件日志联调起来。
// 所有写操作都经过设备确认 -> 事件落账 -> 状态归约；现场反馈失败只进隔离区，不改现场状态。
import { VirtualLightBox, Photometer, FirmwareError } from './devices.mjs';
import { EventStore, fingerprintOf, reduce, activeSession } from './store.mjs';
import { DomainError, Reason, reasonText } from './reasons.mjs';
import { verifyStand, hasShownBefore } from './verify.mjs';

export class StoreController {
  constructor(storeId = 'S1', store = new EventStore()) {
    this.storeId = storeId;
    this.store = store;
    this.boxes = new Map();
    this.photometers = new Map();
    this._resync();
  }

  get state() {
    return reduce(this.store.events);
  }

  fingerprint() {
    return fingerprintOf(this.state);
  }

  // 从事件日志重建内存现场（接续能力的核心）
  _resync() {
    this.boxes.clear();
    this.photometers.clear();
    const state = this.state;
    for (const box of Object.values(state.boxes)) {
      const virtual = new VirtualLightBox({ id: box.id, fw: box.fw, caps: box.hardwareCaps, cards: box.cards ?? [] });
      this.boxes.set(box.id, virtual);
      this.photometers.set(box.id, new Photometer());
    }
    for (const [boxId, profileId] of Object.entries(state.stageAcks)) {
      this.boxes.get(boxId)?.restoreStaging(state.profiles[profileId]);
    }
    for (const box of Object.values(state.boxes)) {
      if (box.currentProfile) {
        this.boxes.get(box.id)?.adopt(state.profiles[box.currentProfile]);
      }
    }
    for (const [boxId, card] of Object.entries(state.screens)) {
      const virtual = this.boxes.get(boxId);
      if (virtual) virtual.screen.current = card;
    }
    // 后登记的说明卡版本补挂到全部屏卡
    const allCards = [...new Set(Object.values(state.profiles).map(profile => profile.card))];
    for (const virtual of this.boxes.values()) {
      for (const card of allCards) {
        if (!virtual.screen.supportedCards.includes(card)) virtual.screen.supportedCards.push(card);
      }
    }
  }

  static resume(storeId, filePath) {
    const controller = new StoreController(storeId, new EventStore(filePath));
    controller._resync();
    return controller;
  }

  // ---------- 门店接入：新的盒、灯、屏 ----------
  onboardBox({ id, fw = 'new', caps = null, laneCount = 2, stableLanes = null, cards = [] }) {
    if (this.state.boxes[id]) throw new DomainError(Reason.UNKNOWN_BOX, `${id} 已登记，请先撤销后重新接入`);
    const virtual = new VirtualLightBox({ id, fw, caps, laneCount, stableLanes, cards });
    this.boxes.set(id, virtual);
    this.photometers.set(id, new Photometer());
    this.store.append('boxOnboarded', {
      id, fw, caps: [...virtual.caps], hardwareCaps: [...virtual.hardwareCaps],
      lightId: virtual.light.id, screenId: virtual.screen.id, stableLanes,
      cards: [...virtual.screen.supportedCards]
    });
    return this.describeBox(id);
  }

  registerProfile(profile) {
    if (this.state.profiles[profile.id]) throw new DomainError(Reason.UNKNOWN_PROFILE, `${profile.id} 已登记`);
    this.store.append('profileRegistered', { ...profile, lanes: [...profile.lanes] });
    // 屏卡可显示任何已登记版本；新登记的卡版本同步给所有已接入屏卡
    for (const virtual of this.boxes.values()) {
      if (!virtual.screen.supportedCards.includes(profile.card)) virtual.screen.supportedCards.push(profile.card);
    }
    return profile;
  }

  registerStand({ id, boxIds, mode }) {
    const state = this.state;
    for (const boxId of boxIds) {
      if (!state.boxes[boxId]) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    }
    if (mode === 'pair') {
      if (boxIds.length < 2) throw new DomainError(Reason.SESSION_MODE, '对照柜至少需要两块屏');
      for (const boxId of boxIds) {
        const box = state.boxes[boxId];
        if (box.fw === 'old' || !box.caps.includes('pair')) {
          throw new DomainError(Reason.FW_OLD_CANNOT_PAIR, boxId);
        }
      }
    }
    this.store.append('standRegistered', { id, boxIds: [...boxIds], mode });
    return this.state.stands[id];
  }

  describeBox(boxId) {
    const state = this.state;
    const box = state.boxes[boxId];
    if (!box) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    return {
      boxId, fw: box.fw, caps: [...box.caps], halted: box.halted,
      currentProfile: box.currentProfile, stagedProfile: state.stageAcks[boxId] ?? null,
      screenShown: state.screens[boxId] ?? null
    };
  }

  // ---------- 现场反馈统一入口 ----------
  ingest(event) {
    const [type, ...rest] = event;
    try {
      this.#preflight(type, rest);
      this.#driveDevice(type, rest);
      this.store.append(type, rest);
      return { accepted: true, type, payload: rest };
    } catch (error) {
      const code = error instanceof DomainError ? error.code
        : error instanceof FirmwareError ? error.code
        : Reason.EVENT_OUT_OF_ORDER;
      const record = { type, payload: rest, code, message: reasonText[code] ?? error.message };
      this.store.append('quarantine', record);
      return { accepted: false, ...record };
    }
  }

  // 追加事件前先按当前状态裁决，避免设备被改到一半再被归约拒绝
  #preflight(type, rest) {
    const state = this.state;
    switch (type) {
      case 'adopted': {
        const [boxId, profileId, fw] = rest;
        const box = state.boxes[boxId];
        if (!box) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
        if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
        if (box.halted) throw new DomainError(Reason.LATE_ADOPTION_REJECTED, `${boxId} 采用 ${profileId}`);
        if (!fw || box.fw !== fw) {
          throw new DomainError(Reason.FW_MISMATCH, `${boxId} 回报 ${fw ?? '缺固件字段'}，当前 ${box.fw}`);
        }
        return;
      }
      case 'fallback':
        if (!state.boxes[rest[0]]) throw new DomainError(Reason.UNKNOWN_BOX, rest[0]);
        return;
      case 'restore':
        if (!state.boxes[rest[0]]) throw new DomainError(Reason.UNKNOWN_BOX, rest[0]);
        return;
      case 'stageAck': {
        const [boxId, profileId] = rest;
        const box = state.boxes[boxId];
        if (!box) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
        if (box.halted) throw new DomainError(Reason.BOX_HALTED, boxId);
        if (box.fw === 'old' || !box.caps.includes('stage')) {
          throw new DomainError(Reason.FW_OLD_NO_STAGE, boxId);
        }
        if (state.stageAcks[boxId]) throw new DomainError(Reason.PROFILE_ALREADY_STAGED, boxId);
        if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
        return;
      }
      case 'screenShown': {
        const [boxId, card] = rest;
        if (!state.boxes[boxId]) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
        if (!Object.values(state.profiles).some(profile => profile.card === card)) {
          throw new DomainError(Reason.UNKNOWN_CARD, card);
        }
        return;
      }
      case 'enterSeen': {
        if (state.sessions[rest[1]]) throw new DomainError(Reason.EVENT_OUT_OF_ORDER, `${rest[0]} 与进行中组冲突`);
        return;
      }
      case 'exitSeen':
        if (!state.sessions[rest[1]]) throw new DomainError(Reason.SESSION_NOT_ACTIVE, rest[0]);
        return;
      default:
        throw new DomainError(Reason.EVENT_OUT_OF_ORDER, type);
    }
  }

  #driveDevice(type, rest) {
    const state = this.state;
    switch (type) {
      case 'adopted':
        this.#box(rest[0]).adopt(state.profiles[rest[1]]);
        return;
      case 'fallback':
        this.#box(rest[0]).fallback(rest[1]);
        return;
      case 'restore':
        this.#box(rest[0]).restore(rest[1]);
        return;
      case 'stageAck':
        this.#box(rest[0]).stage(state.profiles[rest[1]]);
        return;
      case 'screenShown':
        this.#box(rest[0]).screen.show(rest[1]);
        return;
      case 'enterSeen':
      case 'exitSeen':
        return; // 纯归约事件，无设备动作
      default:
        throw new DomainError(Reason.EVENT_OUT_OF_ORDER, type);
    }
  }

  // 可信历史重放（如 inputs/case.json 的回放）：photo 只能经光敏计或此入口入账
  ingestHistory(events) {
    const results = [];
    for (const event of events) {
      const [type, ...rest] = event;
      if (type === 'photo') {
        this.store.append(type, rest);
        results.push({ accepted: true, type, payload: rest });
      } else {
        results.push(this.ingest(event));
      }
    }
    this._resync();
    return results;
  }

  #box(boxId) {
    const virtual = this.boxes.get(boxId);
    if (!virtual) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    return virtual;
  }

  // 真实光敏采集（单屏与配对柜都必须有真实回报）
  readPhotometer(boxId) {
    const meter = this.photometers.get(boxId);
    if (!meter) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    const event = meter.read(this.#box(boxId));
    this.store.append(event.type, event.payload);
    return event.payload;
  }

  // ---------- 前台：暂存 / 加载 / 资格 ----------
  // 新控制盒可在当前示范结束前暂存下一组；暂存不换灯，故不要求本组已结束
  stageNext(standId, profileId) {
    const state = this.state;
    const stand = state.stands[standId];
    if (!stand) throw new DomainError(Reason.UNKNOWN_STAND, standId);
    if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
    // 先对整柜统一预检，避免一半盒子暂存成功、另一半被拒
    for (const boxId of stand.boxIds) this.#preflight('stageAck', [boxId, profileId]);
    const results = [];
    for (const boxId of stand.boxIds) {
      results.push(this.ingest(['stageAck', boxId, profileId]));
    }
    if (results.some(result => !result.accepted)) {
      return { staged: false, standId, profileId, results };
    }
    return { staged: true, standId, profileId, results, fingerprint: this.fingerprint() };
  }

  undoStaging(standId) {
    const state = this.state;
    const stand = state.stands[standId];
    if (!stand) throw new DomainError(Reason.UNKNOWN_STAND, standId);
    if (activeSession(state, standId)) throw new DomainError(Reason.UNDO_REFUSED, '该柜有进行中的组');
    if (!stand.boxIds.some(boxId => state.stageAcks[boxId])) {
      throw new DomainError(Reason.NOTHING_STAGED, standId);
    }
    this.store.append('stagingRevoked', { standId });
    for (const boxId of stand.boxIds) this.boxes.get(boxId)?.clearStaging();
    return { undone: 'staging', standId, fingerprint: this.fingerprint() };
  }

  // 前台"加载"按钮只发资格票（可在本组进行中预约），绝不直接换灯：
  // 两屏可能一个读新说明一个还亮旧灯，能否入场由 redeemTicket 的现场核对裁决
  requestTicket({ groupId, standId, profileId, mode }) {
    const state = this.state;
    if (!state.stands[standId]) throw new DomainError(Reason.UNKNOWN_STAND, standId);
    if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
    // 幂等：重复按键返回同一张票，不会重复领取同一档
    const existing = state.tickets[groupId];
    if (existing) return { ticket: existing, repeated: true, fingerprint: existing.fingerprint };
    const ticket = {
      code: `T-${this.storeId}-${groupId}`,
      groupId, standId, profileId, mode,
      fingerprint: this.fingerprint(),
      issuedAt: new Date().toISOString()
    };
    this.store.append('ticketIssued', ticket);
    return { ticket, repeated: false };
  }

  revokeTicket(groupId) {
    const state = this.state;
    const ticket = state.tickets[groupId];
    if (!ticket) throw new DomainError(Reason.TICKET_NOT_ISSUED, groupId);
    if (ticket.status === 'taken') throw new DomainError(Reason.UNDO_REFUSED, '资格已入场，只能完整结束该组');
    this.store.append('ticketRevoked', { groupId });
    return { revoked: groupId };
  }

  // 入场闸口：票与当前实物指纹绑定 + 现场核对全通过才放行
  redeemTicket(groupId) {
    const state = this.state;
    const ticket = state.tickets[groupId];
    if (!ticket) throw new DomainError(Reason.TICKET_NOT_ISSUED, groupId);
    if (ticket.status === 'taken') throw new DomainError(Reason.TICKET_ALREADY_TAKEN, groupId);
    if (activeSession(state, ticket.standId)) {
      throw new DomainError(Reason.SESSION_ACTIVE, `进行中：${state.sessions[ticket.standId].groupId}`);
    }
    if (ticket.fingerprint !== this.fingerprint()) throw new DomainError(Reason.TICKET_STALE, groupId);
    const report = verifyStand(state, ticket.standId, ticket.profileId, ticket.mode);
    if (!report.ok) throw new DomainError(Reason.TICKET_NOT_VERIFIED, ticket.code);
    const wasShown = hasShownBefore(state, ticket.standId, ticket.profileId, ticket.mode);
    const entered = this.ingest(['enterSeen', groupId, ticket.standId, ticket.profileId]);
    if (!entered.accepted) throw new DomainError(Reason.EVENT_OUT_OF_ORDER, entered.message);
    this.store.append('ticketTaken', { groupId });
    return { entered: groupId, ticket: ticket.code, wasShownBefore: wasShown };
  }

  closeSession(groupId, standId) {
    const state = this.state;
    const current = activeSession(state, standId);
    if (!current) {
      const closed = state.history.some(item => item.groupId === groupId);
      throw new DomainError(closed ? Reason.SESSION_ALREADY_CLOSED : Reason.SESSION_NOT_ACTIVE, groupId);
    }
    const result = this.ingest(['exitSeen', groupId, standId]);
    if (!result.accepted) throw new DomainError(result.code, result.message);
    return { closed: groupId, history: [...this.state.history] };
  }

  // 回切旧固件：当前组保持可完整结束；受影响盒停摆，暂存清空
  fallbackBox(boxId, fw = 'old') {
    const state = this.state;
    if (!state.boxes[boxId]) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    const result = this.ingest(['fallback', boxId, fw]);
    const session = Object.values(state.sessions).find(item =>
      state.stands[item.standId].boxIds.includes(boxId)) ?? null;
    return {
      ...result,
      activeGroup: session ? { groupId: session.groupId, standId: session.standId } : null,
      policy: session
        ? '当前组保留并可完整结束；停摆盒不接受新采用，等恢复配对'
        : '无进行中组；停摆盒等恢复配对后才能承接下一组'
    };
  }

  restoreBox(boxId, fw = 'new') {
    if (!this.state.boxes[boxId]) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
    return this.ingest(['restore', boxId, fw]);
  }

  // 有真实光敏回报的单屏示范（回切期间可独立承接）
  startSingle({ groupId, standId, profileId }) {
    const state = this.state;
    const stand = state.stands[standId];
    if (!stand) throw new DomainError(Reason.UNKNOWN_STAND, standId);
    if (stand.mode !== 'single' || stand.boxIds.length !== 1) {
      throw new DomainError(Reason.SESSION_MODE, '该接口只接单屏柜');
    }
    const boxId = stand.boxIds[0];
    if (state.boxes[boxId].halted) throw new DomainError(Reason.BOX_HALTED, boxId);
    if (!state.photos[boxId]) throw new DomainError(Reason.PHOTO_MISSING, boxId);
    const request = this.requestTicket({ groupId, standId, profileId, mode: 'single' });
    return { ...this.redeemTicket(groupId), ticket: request.ticket.code };
  }

  // 综合撤销：优先撤销未使用的暂存或未领取的票；进行中的组只能收尾
  undo(standId, groupId = null) {
    const state = this.state;
    const stand = state.stands[standId];
    if (!stand) throw new DomainError(Reason.UNKNOWN_STAND, standId);
    if (activeSession(state, standId)) throw new DomainError(Reason.UNDO_REFUSED, state.sessions[standId].groupId);
    if (stand.boxIds.some(boxId => state.stageAcks[boxId])) return this.undoStaging(standId);
    if (groupId && state.tickets[groupId]) return this.revokeTicket(groupId);
    throw new DomainError(Reason.NOTHING_STAGED, standId);
  }

  // ---------- 查询 ----------
  verify(standId, profileId, mode) {
    return verifyStand(this.state, standId, profileId, mode);
  }

  mismatchReport(standId, profileId, mode) {
    const report = this.verify(standId, profileId, mode);
    return {
      ok: report.ok,
      standId,
      profileId,
      mode,
      lookalikes: report.lookalikes,
      problems: report.reasons.map(item => ({ ...item, text: reasonText[item.code] }))
    };
  }

  quarantineList() {
    return this.store.events.filter(event => event.type === 'quarantine').map(event => event.payload);
  }

  shownBefore(standId, profileId, mode) {
    return hasShownBefore(this.state, standId, profileId, mode);
  }

  status() {
    const state = this.state;
    return {
      storeId: this.storeId,
      fingerprint: this.fingerprint(),
      boxes: Object.fromEntries(Object.keys(state.boxes).map(id => [id, this.describeBox(id)])),
      stands: state.stands,
      profiles: state.profiles,
      sessions: state.sessions,
      history: state.history,
      tickets: state.tickets,
      seen: state.seen.map(({ standId, profileId, mode, groupId }) => ({ standId, profileId, mode, groupId })),
      quarantine: this.quarantineList()
    };
  }
}
