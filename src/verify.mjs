// 现场核对：用控制盒反馈（采用状态）、光敏计（分灯道）、屏卡（实际显示）三路独立证据，
// 与灯道版本/说明卡的登记版本逐项比对。总亮度只作记录，不参与身份判断。
import { DomainError, Reason } from './reasons.mjs';
import { sha256 } from './store.mjs';

export const totalBrightness = lanes => lanes.reduce((sum, value) => sum + value, 0);

export function lanesEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]);
}

// 相同总亮度、不同灯道分配的"外观相近"版本——不能互代
export function lookalikesOf(state, profileId) {
  const profile = state.profiles[profileId];
  if (!profile) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
  const wantedTotal = totalBrightness(profile.lanes);
  return Object.values(state.profiles)
    .filter(other => other.id !== profileId
      && totalBrightness(other.lanes) === wantedTotal
      && !lanesEqual(other.lanes, profile.lanes))
    .map(other => other.id);
}

function checkBox(state, boxId, profile, mode) {
  const box = state.boxes[boxId];
  const reasons = [];
  if (!box) return { boxId, ok: false, reasons: [{ code: Reason.UNKNOWN_BOX, detail: boxId }] };

  if (mode === 'pair' && (!box.caps.includes('pair') || box.fw === 'old')) {
    reasons.push({ code: Reason.FW_OLD_CANNOT_PAIR, detail: boxId });
  }
  if (box.halted) reasons.push({ code: Reason.BOX_HALTED, detail: boxId });

  if (!box.currentProfile) {
    reasons.push({ code: Reason.PROFILE_NOT_ADOPTED, detail: boxId });
  } else if (box.currentProfile !== profile.id) {
    reasons.push({ code: Reason.ADOPTED_WRONG_PROFILE, detail: `${boxId} 实际为 ${box.currentProfile}` });
  }
  if (box.adoptFw && box.adoptFw !== box.fw) {
    reasons.push({ code: Reason.FW_MISMATCH, detail: `${boxId} 采用时 ${box.adoptFw}，当前 ${box.fw}` });
  }

  const card = state.screens[boxId];
  if (!card) {
    reasons.push({ code: Reason.CARD_NOT_SHOWN, detail: boxId });
  } else if (card !== profile.card) {
    reasons.push({ code: Reason.CARD_MISMATCH, detail: `${boxId} 显示 ${card}，应配 ${profile.card}` });
  }

  const photo = state.photos[boxId];
  if (!photo) {
    reasons.push({ code: Reason.PHOTO_MISSING, detail: boxId });
  } else {
    if (photo.lanes.length !== profile.lanes.length) {
      reasons.push({ code: Reason.PHOTO_LANE_COUNT, detail: boxId });
    } else if (!lanesEqual(photo.lanes, profile.lanes)) {
      reasons.push({
        code: Reason.LIGHT_DRIFT,
        detail: `${boxId} 实测 [${photo.lanes}]，版本 ${profile.id} 要求 [${profile.lanes}]`
      });
    }
    if (box.stableLanes && !lanesEqual(box.stableLanes, photo.lanes)) {
      reasons.push({
        code: Reason.LIGHT_DRIFT,
        detail: `${boxId} 实测 [${photo.lanes}] 偏离灯具声明稳定灯道 [${box.stableLanes}]`
      });
    }
  }

  return { boxId, ok: reasons.length === 0, reasons };
}

export function verifyStand(state, standId, profileId, mode) {
  const stand = state.stands[standId];
  if (!stand) throw new DomainError(Reason.UNKNOWN_STAND, standId);
  const profile = state.profiles[profileId];
  if (!profile) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
  if (!['single', 'pair'].includes(mode)) throw new DomainError(Reason.SESSION_MODE, mode);
  if (mode === 'pair' && stand.boxIds.length < 2) throw new DomainError(Reason.SESSION_MODE, '该柜只有单屏');

  const boxes = stand.boxIds.map(boxId => checkBox(state, boxId, profile, mode));
  const reasons = boxes.flatMap(result => result.reasons.map(reason => ({ ...reason, boxId: result.boxId })));

  if (mode === 'pair') {
    const adopted = boxes.filter(item => !item.reasons.some(r =>
      r.code === Reason.PROFILE_NOT_ADOPTED || r.code === Reason.ADOPTED_WRONG_PROFILE));
    if (adopted.length > 0 && adopted.length < boxes.length) {
      reasons.push({ code: Reason.HALF_ADOPTED, detail: standId });
    }
    const carded = boxes.filter(item => !item.reasons.some(r =>
      r.code === Reason.CARD_NOT_SHOWN || r.code === Reason.CARD_MISMATCH));
    if (carded.length > 0 && carded.length < boxes.length) {
      reasons.push({ code: Reason.HALF_CARD, detail: standId });
    }
    const photoed = boxes.filter(item => !item.reasons.some(r =>
      r.code === Reason.PHOTO_MISSING || r.code === Reason.PHOTO_LANE_COUNT || r.code === Reason.LIGHT_DRIFT));
    if (photoed.length > 0 && photoed.length < boxes.length) {
      reasons.push({ code: Reason.HALF_PHOTO, detail: standId });
    }
  }

  return {
    ok: reasons.length === 0,
    standId,
    profileId,
    mode,
    expectedCard: profile.card,
    expectedLanes: [...profile.lanes],
    expectedTotal: totalBrightness(profile.lanes),
    lookalikes: lookalikesOf(state, profileId),
    boxes,
    reasons
  };
}

// 已展示组合台账：同一展柜+版本+模式只记一次，中途见过的组合不能编成从未显示过
export function hasShownBefore(state, standId, profileId, mode) {
  const key = sha256({ standId, profileId, mode });
  return state.seen.some(item => item.key === key);
}
