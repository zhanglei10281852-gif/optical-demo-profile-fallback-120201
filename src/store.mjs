// 追加式事件日志 + 纯函数状态归约。所有现场反馈与前台指令都先成为事件，再改变状态。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DomainError, Reason } from './reasons.mjs';

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

export function sha256(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export class EventStore {
  #file = null;
  events = [];

  constructor(filePath = null) {
    this.#file = filePath;
    if (filePath && existsSync(filePath)) {
      const text = readFileSync(filePath, 'utf8');
      this.events = text.trim() ? text.trim().split('\n').map(line => JSON.parse(line)) : [];
    }
  }

  get filePath() {
    return this.#file;
  }

  append(type, payload, at = new Date().toISOString()) {
    const event = { seq: this.events.length, type, payload, at };
    this.events.push(event);
    if (this.#file) {
      mkdirSync(dirname(this.#file), { recursive: true });
      appendFileSync(this.#file, JSON.stringify(event) + '\n');
    }
    return event;
  }

  replay() {
    return reduce(this.events);
  }
}

const initialState = () => ({
  boxes: {},
  stands: {},
  profiles: {},
  sessions: {},   // 按展柜隔离：独立柜可在对照柜进行中并行示范
  history: [],
  seen: [],
  photos: {},
  screens: {},
  stageAcks: {},
  tickets: {},
  quarantine: []
});

export function reduce(events) {
  const state = initialState();
  for (const event of events) apply(state, event);
  return state;
}

export function activeSession(state, standId) {
  return state.sessions[standId] ?? null;
}

function apply(state, event) {
  const { type, payload, seq } = event;
  switch (type) {
    case 'boxOnboarded': {
      state.boxes[payload.id] = {
        id: payload.id,
        fw: payload.fw,
        caps: [...payload.caps],
        hardwareCaps: [...payload.hardwareCaps],
        halted: false,
        currentProfile: null,
        adoptFw: null,
        lightId: payload.lightId,
        screenId: payload.screenId,
        cards: [...(payload.cards ?? [])],
        stableLanes: payload.stableLanes ? [...payload.stableLanes] : null
      };
      return;
    }
    case 'profileRegistered':
      state.profiles[payload.id] = { id: payload.id, lanes: [...payload.lanes], card: payload.card };
      return;
    case 'standRegistered':
      state.stands[payload.id] = { id: payload.id, boxIds: [...payload.boxIds], mode: payload.mode };
      return;
    case 'adopted': {
      const [boxId, profileId, fw] = payload;
      const box = mustBox(state, boxId);
      if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
      if (box.halted) throw new DomainError(Reason.LATE_ADOPTION_REJECTED, `${boxId} 采用 ${profileId}`);
      if (box.fw !== fw) throw new DomainError(Reason.FW_MISMATCH, `${boxId} 回报 ${fw}，当前 ${box.fw}`);
      box.currentProfile = profileId;
      box.adoptFw = fw;
      delete state.stageAcks[boxId];
      return;
    }
    case 'fallback': {
      const [boxId, fw] = payload;
      const box = mustBox(state, boxId);
      box.fw = fw;
      box.caps = ['single'];
      box.halted = true; // 受影响部分停摆，等重新配对；当前灯光保持不变
      delete state.stageAcks[boxId];
      return;
    }
    case 'restore': {
      const [boxId, fw] = payload;
      const box = mustBox(state, boxId);
      box.fw = fw;
      box.caps = [...box.hardwareCaps];
      box.halted = false;
      return;
    }
    case 'stageAck': {
      const [boxId, profileId] = payload;
      const box = mustBox(state, boxId);
      if (box.halted) throw new DomainError(Reason.BOX_HALTED, boxId);
      if (box.fw === 'old' || !box.caps.includes('stage')) {
        throw new DomainError(Reason.FW_OLD_NO_STAGE, boxId);
      }
      if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
      state.stageAcks[boxId] = profileId;
      return;
    }
    case 'screenShown': {
      const [boxId, card] = payload;
      mustBox(state, boxId);
      state.screens[boxId] = card;
      return;
    }
    case 'photo': {
      const [boxId, lanes] = payload;
      mustBox(state, boxId);
      state.photos[boxId] = { lanes: [...lanes], total: payload[2], seq };
      return;
    }
    case 'enterSeen': {
      const [groupId, standId, profileId] = payload;
      if (!state.stands[standId]) throw new DomainError(Reason.UNKNOWN_STAND, standId);
      if (!state.profiles[profileId]) throw new DomainError(Reason.UNKNOWN_PROFILE, profileId);
      if (state.sessions[standId]) throw new DomainError(Reason.EVENT_OUT_OF_ORDER, `${groupId} 与进行中组冲突`);
      state.sessions[standId] = {
        groupId, standId, mode: state.stands[standId].mode, profileId,
        status: 'active', openedSeq: seq, closedSeq: null
      };
      const key = sha256({ standId, profileId, mode: state.stands[standId].mode });
      if (!state.seen.some(item => item.key === key)) {
        state.seen.push({ key, standId, profileId, mode: state.stands[standId].mode, groupId, seq });
      }
      return;
    }
    case 'exitSeen': {
      const [groupId, standId] = payload;
      const current = state.sessions[standId];
      if (!current) throw new DomainError(Reason.SESSION_NOT_ACTIVE, groupId);
      if (current.groupId !== groupId) {
        throw new DomainError(Reason.EVENT_OUT_OF_ORDER, `收尾 ${groupId} 与进行中组 ${current.groupId} 不符`);
      }
      current.status = 'closed';
      current.closedSeq = seq;
      state.history.push(current);
      delete state.sessions[standId];
      return;
    }
    case 'ticketIssued':
      state.tickets[payload.groupId] = { ...payload, status: 'issued', issuedSeq: seq };
      return;
    case 'ticketTaken': {
      const ticket = state.tickets[payload.groupId];
      if (!ticket) throw new DomainError(Reason.TICKET_NOT_ISSUED, payload.groupId);
      ticket.status = 'taken';
      ticket.takenSeq = seq;
      return;
    }
    case 'ticketRevoked':
      delete state.tickets[payload.groupId];
      return;
    case 'stagingRevoked':
      for (const boxId of state.stands[payload.standId].boxIds) delete state.stageAcks[boxId];
      return;
    case 'quarantine':
      state.quarantine.push(payload);
      return;
    default:
      throw new DomainError(Reason.EVENT_OUT_OF_ORDER, `未知事件 ${type}`);
  }
}

function mustBox(state, boxId) {
  const box = state.boxes[boxId];
  if (!box) throw new DomainError(Reason.UNKNOWN_BOX, boxId);
  return box;
}

// 实物指纹：资格票与当前实物状态绑定，换过固件/灯/屏/当前组合都会换指纹；
// 暂存缓冲是待生效的临时状态，不计入（暂存本身不改变实物）。
export function fingerprintOf(state) {
  const boxes = Object.fromEntries(Object.values(state.boxes).map(box => [box.id, {
    fw: box.fw,
    caps: [...box.caps].sort(),
    halted: box.halted,
    currentProfile: box.currentProfile,
    lightId: box.lightId,
    screenId: box.screenId,
    cards: [...(box.cards ?? [])].sort()
  }]));
  const screens = { ...state.screens };
  const photos = Object.fromEntries(Object.entries(state.photos).map(([boxId, photo]) => [boxId, photo.lanes]));
  return sha256({ boxes, screens, photos, stands: state.stands, profiles: state.profiles });
}
