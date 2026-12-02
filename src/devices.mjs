// 虚拟现场设备：灯箱（控制盒+灯道）、屏卡、光敏计。
// 全部使用内存中的虚拟光谱数组，不接任何真实硬件。

export class FirmwareError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FirmwareError';
    this.code = code;
  }
}

export const NEW_CAPS = ['pair', 'single', 'stage'];
export const OLD_CAPS = ['single'];

// 灯组：描述灯道数量与（旧设备常见的）固定稳定灯道
export class LightUnit {
  constructor({ id, laneCount = 2, stableLanes = null }) {
    this.id = id;
    this.laneCount = laneCount;
    this.stableLanes = stableLanes ? [...stableLanes] : null;
  }
}

// 屏卡：只能显示已挂载的说明卡版本
export class ScreenCard {
  constructor({ id, cards = [] }) {
    this.id = id;
    this.supportedCards = [...cards];
    this.current = null;
  }

  show(card) {
    if (!this.supportedCards.includes(card)) {
      throw new FirmwareError('CARD_NOT_SUPPORTED', `屏卡 ${this.id} 不支持说明卡 ${card}`);
    }
    this.current = card;
    return { type: 'screenShown', payload: [this.boxId, card] };
  }
}

// 虚拟灯箱：新固件可分灯道设定并暂存下一组；旧固件只能整组切换、不能暂存、不能参加对照
export class VirtualLightBox {
  #lanes = [];
  #staged = null;

  constructor({ id, fw = 'new', caps = null, laneCount = 2, stableLanes = null, cards = [] }) {
    this.id = id;
    this.fw = fw;
    this.hardwareCaps = caps ?? (fw === 'new' ? NEW_CAPS : OLD_CAPS);
    this.caps = [...this.hardwareCaps];
    this.laneCount = laneCount;
    this.light = new LightUnit({ id: `light-${id}`, laneCount, stableLanes });
    this.screen = new ScreenCard({ id: `screen-${id}`, cards });
    this.screen.boxId = id;
    this.currentProfile = null;
    this.#lanes = new Array(laneCount).fill(0);
  }

  get lanes() {
    return [...this.#lanes];
  }

  get stagedProfile() {
    return this.#staged ? { ...this.#staged } : null;
  }

  #assertLanes(profile) {
    if (profile.lanes.length !== this.laneCount) {
      throw new FirmwareError('LANE_COUNT', `灯箱 ${this.id} 灯道数与 ${profile.id} 不符`);
    }
  }

  // 采用某灯道版本。旧固件在单屏柜上可以整组切到一个固定配置；
  // 是否允许参加对照由控制层按展柜模式裁决，设备层只保证灯道数组被实际点亮。
  adopt(profile) {
    this.#assertLanes(profile);
    this.#lanes = [...profile.lanes];
    this.currentProfile = profile.id;
    return { type: 'adopted', payload: [this.id, profile.id, this.fw] };
  }

  // 暂存下一组设定：仅新固件支持
  stage(profile) {
    if (this.fw === 'old' || !this.caps.includes('stage')) {
      throw new FirmwareError('OLD_FW_NO_STAGE', `旧固件灯箱 ${this.id} 不能暂存下一组设定`);
    }
    this.#assertLanes(profile);
    this.#staged = { ...profile };
    return { type: 'stageAck', payload: [this.id, profile.id] };
  }

  // 当前示范结束后提交暂存
  commitStaged() {
    if (!this.#staged) {
      throw new FirmwareError('NOTHING_STAGED', `灯箱 ${this.id} 没有可提交的暂存设定`);
    }
    const profile = this.#staged;
    this.#staged = null;
    return this.adopt(profile);
  }

  // 中途回切旧固件：暂存设定丢失，但当前灯光保持不变（观众看到的组合不能被抹掉）
  fallback(fw = 'old') {
    this.fw = fw;
    this.caps = [...OLD_CAPS];
    this.#staged = null;
    return { type: 'fallback', payload: [this.id, fw] };
  }

  // 重新配对、恢复新固件
  restore(fw = 'new') {
    this.fw = fw;
    this.caps = [...this.hardwareCaps];
    return { type: 'restore', payload: [this.id, fw] };
  }

  // 事件日志接续时重建暂存缓冲（不经能力校验，因为日志已记录当时的成功暂存）
  restoreStaging(profile) {
    this.#staged = { ...profile };
  }

  clearStaging() {
    this.#staged = null;
  }
}

// 光敏计：按灯道分别观测，total 是仪表自己的总量读数（含环境底噪），
// 不能用 total 代替灯道数组做身份判断。
export class Photometer {
  constructor({ ambient = 0 } = {}) {
    this.ambient = ambient;
  }

  read(box) {
    const lanes = box.lanes;
    const total = lanes.reduce((sum, value) => sum + value, 0) + this.ambient;
    return { type: 'photo', payload: [box.id, lanes, total] };
  }
}
