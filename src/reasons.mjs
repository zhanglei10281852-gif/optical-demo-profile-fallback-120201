// 现场核对的失配原因目录。每个码都能回答"为什么这个组合不能放行"。
export const Reason = {
  UNKNOWN_BOX: 'UNKNOWN_BOX',                 // 设备未接入本门店
  UNKNOWN_STAND: 'UNKNOWN_STAND',             // 展柜不存在
  UNKNOWN_PROFILE: 'UNKNOWN_PROFILE',         // 灯道版本未登记
  UNKNOWN_CARD: 'UNKNOWN_CARD',               // 说明卡未登记
  FW_OLD_CANNOT_PAIR: 'FW_OLD_CANNOT_PAIR',   // 旧固件不能让两片保持同一参照条件
  FW_OLD_NO_STAGE: 'FW_OLD_NO_STAGE',         // 旧固件不能暂存下一组
  PROFILE_NOT_ADOPTED: 'PROFILE_NOT_ADOPTED', // 控制盒未采用该灯道版本
  ADOPTED_WRONG_PROFILE: 'ADOPTED_WRONG_PROFILE', // 实际采用的是另一版本
  LATE_ADOPTION_REJECTED: 'LATE_ADOPTION_REJECTED', // 回切期间上报的迟到采用，不能追认
  FW_MISMATCH: 'FW_MISMATCH',                 // 采用时固件与控制盒当前固件不一致
  CARD_MISMATCH: 'CARD_MISMATCH',             // 屏卡显示与灯道版本不匹配
  CARD_NOT_SHOWN: 'CARD_NOT_SHOWN',           // 屏卡未回报实际显示
  PHOTO_MISSING: 'PHOTO_MISSING',             // 没有真实光敏回报
  LIGHT_DRIFT: 'LIGHT_DRIFT',                 // 分灯道读数与版本不符（含外观相近、灯道不同）
  PHOTO_LANE_COUNT: 'PHOTO_LANE_COUNT',       // 光敏灯道数对不上
  HALF_ADOPTED: 'HALF_ADOPTED',               // 配对柜只有一屏采用新设定
  HALF_CARD: 'HALF_CARD',                     // 配对柜只有一屏换了说明卡
  HALF_PHOTO: 'HALF_PHOTO',                   // 配对柜只有一屏有光敏回报
  SESSION_ACTIVE: 'SESSION_ACTIVE',           // 本组观众尚未结束，不能换组
  SESSION_NOT_ACTIVE: 'SESSION_NOT_ACTIVE',   // 没有进行中的示范可收尾
  SESSION_ALREADY_CLOSED: 'SESSION_ALREADY_CLOSED', // 重复收尾
  SESSION_MODE: 'SESSION_MODE',               // 单屏/对照模式与展柜能力不符
  PROFILE_ALREADY_STAGED: 'PROFILE_ALREADY_STAGED', // 已有暂存，需先撤销
  NOTHING_STAGED: 'NOTHING_STAGED',           // 没有暂存可撤销/提交
  BOX_HALTED: 'BOX_HALTED',                   // 受影响部分已停摆，等重新配对
  TICKET_STALE: 'TICKET_STALE',               // 资格票绑定的实物状态已变化
  TICKET_NOT_ISSUED: 'TICKET_NOT_ISSUED',     // 前台未发放该档资格
  TICKET_ALREADY_TAKEN: 'TICKET_ALREADY_TAKEN', // 重复按键：同一档资格不能重复领取
  TICKET_NOT_VERIFIED: 'TICKET_NOT_VERIFIED', // 展柜现场核对未通过，资格不能入场
  TICKET_PROFILE_MISMATCH: 'TICKET_PROFILE_MISMATCH', // 入场组合与资格票不符
  EVENT_OUT_OF_ORDER: 'EVENT_OUT_OF_ORDER',   // 反馈顺序与已知现场状态矛盾
  NO_DEMONSTRATION_YET: 'NO_DEMONSTRATION_YET', // 没有可撤销的示范
  UNDO_REFUSED: 'UNDO_REFUSED'                // 进行中的组只能完整结束，不能撤销
};

export const reasonText = {
  UNKNOWN_BOX: '控制盒未在本门店登记',
  UNKNOWN_STAND: '展柜未在本门店登记',
  UNKNOWN_PROFILE: '灯道版本未登记',
  UNKNOWN_CARD: '说明卡版本未登记',
  FW_OLD_CANNOT_PAIR: '旧固件只能整组切换，无法让两片模型保持同一参照条件，禁止对照',
  FW_OLD_NO_STAGE: '旧固件不能在示范结束前暂存下一组设定',
  PROFILE_NOT_ADOPTED: '控制盒尚未采用该灯道版本，ack 不等于实际点亮',
  ADOPTED_WRONG_PROFILE: '控制盒实际采用的是另一个灯道版本',
  LATE_ADOPTION_REJECTED: '回切期间迟到的采用回报与固件状态矛盾，不能追认',
  FW_MISMATCH: '采用时回报的固件与控制盒当前固件不一致',
  CARD_MISMATCH: '屏卡说明与灯谱不是匹配版本',
  CARD_NOT_SHOWN: '屏卡未回报实际显示的说明卡',
  PHOTO_MISSING: '没有真实光敏回报，单屏也必须先有读数',
  LIGHT_DRIFT: '分灯道光敏读数与灯道版本不符：总亮度相同也不能互相替代',
  PHOTO_LANE_COUNT: '光敏读数灯道数与版本声明不符',
  HALF_ADOPTED: '配对柜只有一块屏采用了新设定，另一块仍亮旧灯',
  HALF_CARD: '配对柜只有一块屏换了说明卡',
  HALF_PHOTO: '配对柜只有一块屏有光敏回报',
  SESSION_ACTIVE: '当前观众组仍在进行，新一组必须等本组完整结束',
  SESSION_NOT_ACTIVE: '没有进行中的示范可收尾',
  SESSION_ALREADY_CLOSED: '该观众组已收尾，不能重复结束',
  SESSION_MODE: '单屏/对照模式与展柜设备能力不符',
  PROFILE_ALREADY_STAGED: '该柜已有暂存设定，请先撤销再暂存新设定',
  NOTHING_STAGED: '该柜没有暂存设定',
  BOX_HALTED: '该控制盒已停摆，等待重新配对后再操作',
  TICKET_STALE: '资格票绑定的实物指纹已变化，需从前台重新领取',
  TICKET_NOT_ISSUED: '前台没有发放该观众组的入场资格',
  TICKET_ALREADY_TAKEN: '该档资格已被领取，重复按键不会重复入场',
  TICKET_NOT_VERIFIED: '展柜现场核对未通过，资格票暂不能入场',
  TICKET_PROFILE_MISMATCH: '入场回报的组合与资格票登记的组合不一致',
  EVENT_OUT_OF_ORDER: '反馈事件与当前现场状态矛盾',
  NO_DEMONSTRATION_YET: '还没有已完成的示范可撤销',
  UNDO_REFUSED: '进行中的组必须完整结束，不能撤销'
};

export class DomainError extends Error {
  constructor(code, detail = '') {
    super(reasonText[code] + (detail ? `（${detail}）` : ''));
    this.name = 'DomainError';
    this.code = code;
  }
}
