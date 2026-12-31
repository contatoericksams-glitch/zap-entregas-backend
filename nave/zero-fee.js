"use strict";

const STANDARD_FEE_PERCENT = 15;
const HEARTBEAT_GRACE_MS = 2 * 60 * 1000;
const DEFAULT_SLOT_COUNT = 20;
const DEFAULT_HOUR_THRESHOLD = 6;

function saoPauloDay(instant = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

function shiftDay(day, delta) {
  const [year, month, date] = day.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, date + delta));
  return utc.toISOString().slice(0, 10);
}

function dayBounds(day) {
  const start = zonedMidnight(day);
  const end = zonedMidnight(shiftDay(day, 1));
  return { start, end };
}

function zonedMidnight(day) {
  const guess = new Date(day + "T00:00:00-03:00");
  const shown = saoPauloDay(guess);
  if (shown === day && saoPauloDay(new Date(guess.getTime() - 1000)) !== day) return guess;
  for (const offset of ["-02:00", "-03:00", "-04:00"]) {
    const candidate = new Date(day + "T00:00:00" + offset);
    if (saoPauloDay(candidate) === day && saoPauloDay(new Date(candidate.getTime() - 1000)) !== day) return candidate;
  }
  return guess;
}

function sessionEnd(session, now = new Date()) {
  if (session.endedAt) return new Date(session.endedAt);
  const last = new Date(session.lastHeartbeatAt);
  if (now.getTime() - last.getTime() > HEARTBEAT_GRACE_MS) return last;
  return now;
}

function onlineSecondsForDay(sessions, day, now = new Date()) {
  const { start, end } = dayBounds(day);
  let ms = 0;
  for (const session of sessions) {
    const from = Math.max(new Date(session.startedAt).getTime(), start.getTime());
    const to = Math.min(sessionEnd(session, now).getTime(), end.getTime());
    if (to > from) ms += to - from;
  }
  return Math.floor(ms / 1000);
}

function isEligible(previousOnlineSeconds, hourThreshold = DEFAULT_HOUR_THRESHOLD) {
  return previousOnlineSeconds >= hourThreshold * 3600;
}

function compareCandidates(a, b) {
  const aNever = a.lastZeroFeeDay == null;
  const bNever = b.lastZeroFeeDay == null;
  if (aNever !== bNever) return aNever ? -1 : 1;
  if (!aNever && a.lastZeroFeeDay !== b.lastZeroFeeDay) return a.lastZeroFeeDay < b.lastZeroFeeDay ? -1 : 1;
  if (a.previousOnlineSeconds !== b.previousOnlineSeconds) return b.previousOnlineSeconds - a.previousOnlineSeconds;
  const aApproved = a.approvedAt || "";
  const bApproved = b.approvedAt || "";
  if (aApproved !== bApproved) return aApproved < bApproved ? -1 : 1;
  return String(a.id).localeCompare(String(b.id));
}

function selectZeroFeeSlots(candidates, slotCount = DEFAULT_SLOT_COUNT) {
  return candidates.filter((candidate) => candidate.eligible).sort(compareCandidates).slice(0, slotCount);
}

function feePercent({ programEnabled, assigned }) {
  if (!programEnabled) return STANDARD_FEE_PERCENT;
  return assigned ? 0 : STANDARD_FEE_PERCENT;
}

function startZeroFeeJob(db) {
  if (!db) return;
  const run = () => {
    const day = saoPauloDay(new Date());
    Promise.resolve(db.rpc("nave_close_stale_online_sessions"))
      .then(() => db.rpc("nave_assign_zero_fee_day", { p_day: day }))
      .catch(() => {});
  };
  run();
  const timer = setInterval(run, 5 * 60 * 1000);
  timer.unref();
}

module.exports = {
  STANDARD_FEE_PERCENT,
  HEARTBEAT_GRACE_MS,
  DEFAULT_SLOT_COUNT,
  DEFAULT_HOUR_THRESHOLD,
  saoPauloDay,
  shiftDay,
  dayBounds,
  sessionEnd,
  onlineSecondsForDay,
  isEligible,
  selectZeroFeeSlots,
  feePercent,
  startZeroFeeJob,
};
