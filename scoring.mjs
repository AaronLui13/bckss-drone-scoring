const STATIONS = ["A", "B", "C"];
const NO_FLIGHT = ["缺席", "違規"];
const STATUSES = ["完成", "未完成", ...NO_FLIGHT, "待重賽"];
const MAX_SCORE = { A: 30, B: 9, C: 30 };
const SCORE_STEP = { A: 10, B: 1, C: 5 };
const MIN_COMPLETE_SCORE = { A: 30, B: 2, C: 15 };
const MAX_INCOMPLETE_SCORE = { A: 20, B: 7, C: 20 };
const MIN_COMPLETE_SECONDS = { A: 2, B: 2, C: 0.1 };
const DECIMAL = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;
const DECIMAL_DIGIT = /\p{Decimal_Number}/u;

export class InputError extends Error {
  constructor(check, message) {
    super(message);
    this.name = "InputError";
    this.check = check;
  }
}

function empty(value) {
  return value == null || (typeof value === "string" && value.trim() === "");
}

function asciiDigit(digit) {
  if (digit >= "0" && digit <= "9") return digit;
  const codePoint = digit.codePointAt(0);
  let first = codePoint;
  while (DECIMAL_DIGIT.test(String.fromCodePoint(first - 1))) first--;
  return String((codePoint - first) % 10);
}

function decimal(value, check, message) {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new InputError(check, message);
  }
  const source = String(value).trim().replaceAll("_", "").replace(/\p{Decimal_Number}/gu, asciiDigit);
  const match = DECIMAL.exec(source);
  const numeric = Number(source);
  if (!match || !Number.isFinite(numeric)) throw new InputError(check, message);

  // Retain the exact decimal digits for checks before rounding the stopwatch time.
  const fraction = match[3] ?? match[4] ?? "";
  const significant = ((match[2] ?? "") + fraction).replace(/^0+/, "");
  if (significant === "") return { sign: 0, digits: "0", point: 1, value: 0 };
  const digits = significant.replace(/0+$/, "");
  const point = significant.length + Number(match[5] ?? 0) - fraction.length;
  return { sign: match[1] === "-" ? -1 : 1, digits, point, value: numeric };
}

function compareDecimal(left, right) {
  if (left.sign !== right.sign) return left.sign - right.sign;
  if (left.sign === 0) return 0;
  if (left.point !== right.point) return left.sign * (left.point > right.point ? 1 : -1);
  const width = Math.max(left.digits.length, right.digits.length);
  const a = left.digits.padEnd(width, "0");
  const b = right.digits.padEnd(width, "0");
  return a === b ? 0 : left.sign * (a > b ? 1 : -1);
}

function tenths(seconds) {
  const parsed = decimal(seconds, "檢查時間", "請輸入有效時間。");
  const places = parsed.point + 1;
  if (places < 0) return 0;
  const whole = Number(parsed.digits.slice(0, places).padEnd(places, "0"));
  const roundUp = parsed.digits[places] >= "5";
  return parsed.sign * (whole + Number(roundUp));
}

export function validateLimit(station, value) {
  const check = "檢查限時";
  if (station === "B") {
    const message = "B 站正賽限時要填 60 秒。";
    if (compareDecimal(decimal(value, check, message), decimal(60)) !== 0) {
      throw new InputError(check, message);
    }
    return 60;
  }
  if (!STATIONS.includes(station)) throw new Error("請選 A、B 或 C 站。");
  if (empty(value)) throw new InputError(check, `請先設定 ${station} 站正式限時。`);
  const message = `${station} 站限時要由 0.1 至 90 秒，最多一位小數。`;
  const number = decimal(value, check, message);
  if (compareDecimal(number, decimal(0.1)) < 0 || compareDecimal(number, decimal(90)) > 0
      || number.digits.length > number.point + 1) {
    throw new InputError(check, message);
  }
  return number.value;
}

function validateDetails(station, details, score, status) {
  const error = message => new InputError("檢查各項得分", message);
  if (typeof details !== "object" || Array.isArray(details)) throw error("請核對本站明細。");
  let values;
  let expectedScore;
  let complete;
  if (station === "A") {
    const { g1, g2, landing } = details;
    if (![g1, g2, landing].every(value => typeof value === "boolean")) {
      throw error("請核對兩個圈及終點降落。");
    }
    complete = g1 && g2 && landing;
    if (landing && !complete) throw error("A 站要先穿過兩個圈，終點降落先計分。");
    expectedScore = [g1, g2, landing].filter(Boolean).length * 10;
    values = { g1, g2, landing };
  } else if (station === "B") {
    const { boxes, returned } = details;
    if (!Number.isInteger(boxes) || boxes < 0 || boxes > 7 || typeof returned !== "boolean") {
      throw error("請核對吹箱分數（0 至 7 分）及有冇有效返回 H。");
    }
    complete = returned;
    expectedScore = boxes + (returned ? 2 : 0);
    values = { boxes, returned };
  } else {
    const { l1, l2, h } = details;
    const points = [l1, l2, h];
    if (!points.every(value => [0, 5, 10].includes(value))) {
      throw error("L1、L2 同 H 各填 0、5 或 10 分。");
    }
    complete = points.every(value => value > 0);
    expectedScore = l1 + l2 + h;
    values = { l1, l2, h };
  }
  if (expectedScore !== score || complete !== (status === "完成")) {
    throw error("各項得分同總分或完成狀態未對得上，請再核對。");
  }
  return values;
}

export function validateResult(station, result, limit) {
  limit = validateLimit(station, limit);
  const { status, score: rawScore, seconds: rawSeconds, details } = result;
  if (empty(status)) throw new InputError("欠狀態", "請選擇出賽狀態。");
  if (!STATUSES.includes(status)) {
    throw new InputError("檢查狀態", "請選完成、未完成、缺席、違規或待重賽。");
  }

  if (status === "待重賽") return { status, score: null, seconds: null };
  if (NO_FLIGHT.includes(status)) {
    if (empty(rawScore)) return { status, score: null, seconds: null };
    const message = "缺席或違規只可留空或填 0 分。";
    if (decimal(rawScore, "檢查原始分", message).sign !== 0) {
      throw new InputError("檢查原始分", message);
    }
    return { status, score: 0, seconds: null };
  }

  if (empty(rawScore)) throw new InputError("欠原始分", "請輸入原始分。");
  const maximum = MAX_SCORE[station];
  const step = SCORE_STEP[station];
  const unit = step === 1 ? "整數" : `${step} 嘅倍數`;
  const scoreMessage = `${station} 站原始分要介乎 0 至 ${maximum}，並且係${unit}。`;
  const score = decimal(rawScore, "檢查原始分", scoreMessage);
  if (score.sign < 0 || score.digits.length > score.point
      || compareDecimal(score, decimal(maximum)) > 0 || score.value % step !== 0) {
    throw new InputError("檢查原始分", scoreMessage);
  }

  if (empty(rawSeconds)) throw new InputError("欠實測秒", "請輸入秒錶實測時間。");
  const timeMessage = "實測時間要填 0 或至少 0.1 秒。";
  const seconds = decimal(rawSeconds, "檢查時間", timeMessage);
  if (seconds.sign !== 0 && compareDecimal(seconds, decimal(0.1)) < 0) {
    throw new InputError("檢查時間", timeMessage);
  }
  if (status === "完成") {
    const minimum = MIN_COMPLETE_SECONDS[station];
    if (compareDecimal(seconds, decimal(minimum)) < 0 || compareDecimal(seconds, decimal(limit)) > 0) {
      throw new InputError("檢查時間", `${station} 站完成時間要在 ${minimum} 至 ${limit} 秒之間。`);
    }
    const threshold = MIN_COMPLETE_SCORE[station];
    if (score.value < threshold) {
      throw new InputError("檢查完成", `${station} 站記完成，原始分至少要有 ${threshold} 分。`);
    }
  } else if (score.value > MAX_INCOMPLETE_SCORE[station]) {
    throw new InputError("檢查完成", `${station} 站記未完成，原始分最多係 ${MAX_INCOMPLETE_SCORE[station]} 分。`);
  }

  const normalized = { status, score: score.value, seconds: seconds.value };
  if (details != null) normalized.details = validateDetails(station, details, normalized.score, status);
  return normalized;
}

function stationRecord(team, station, limit, result, limitError) {
  const row = {
    ...team, status: result.status || null, score: result.score ?? null, seconds: result.seconds ?? null,
    check: "未輸入", message: null, recorded: false, complete: false, rankingSeconds: null,
    rank: null, points: null, tied: false,
  };
  if (limitError) return { ...row, check: limitError.check, message: limitError.message };
  if ([result.status, result.score, result.seconds].every(empty)) return row;
  try {
    const { status, score, seconds } = validateResult(station, result, limit);
    Object.assign(row, { status, score, seconds });
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { ...row, check: error.check, message: error.message };
  }
  if (row.status === "待重賽") return { ...row, check: row.status };

  row.recorded = true;
  row.complete = row.status === "完成";
  row.rankingSeconds = tenths(row.complete ? row.seconds : limit) / 10;
  if (NO_FLIGHT.includes(row.status)) return { ...row, check: row.status, points: 0 };
  return { ...row, check: "有效" };
}

function compareKeys(left, right) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function rankAmong(key, keys) {
  return 1 + keys.filter(other => compareKeys(other, key) > 0).length;
}

function stationRanks(rows, teamCount) {
  // Compare score, flight completion and ranking time, in that order.
  const ranked = rows.filter(row => row.check === "有效");
  const keys = ranked.map(row => [row.score, Number(row.complete), -tenths(row.rankingSeconds)]);
  for (const [index, row] of ranked.entries()) {
    const key = keys[index];
    row.rank = rankAmong(key, keys);
    const ties = keys.filter(other => compareKeys(other, key) === 0).length;
    row.points = (2 * (teamCount + 1 - row.rank) - (ties - 1)) / 2;
    row.tied = ties > 1;
  }
}

function teamTotal(team, stationRows) {
  const rows = Object.values(stationRows);
  const recorded = rows.filter(row => row.recorded);
  const valid = rows.filter(row => row.check === "有效");
  return {
    ...team, rank: null, candidateRank: null,
    stationRanks: Object.fromEntries(STATIONS.map(station => [station, stationRows[station].rank])),
    stationPoints: Object.fromEntries(STATIONS.map(station => [station, stationRows[station].points])),
    recordedStations: recorded.length,
    validStations: valid.length,
    pointsTotal: recorded.length === 3 ? recorded.reduce((total, row) => total + row.points, 0) : null,
    rankingSeconds: recorded.length === 3
      ? recorded.reduce((total, row) => total + tenths(row.rankingSeconds), 0) / 10
      : null,
    scoreTotal: valid.reduce((total, row) => total + row.score, 0),
  };
}

function overallKey(row, teamCount) {
  const rankCounts = Array(teamCount).fill(0);
  for (const rank of Object.values(row.stationRanks)) {
    if (rank != null) rankCounts[rank - 1]++;
  }
  return [row.pointsTotal, ...rankCounts, -tenths(row.rankingSeconds)];
}

function rankTotals(rows, teamCount) {
  const eligible = rows.filter(row => row.validStations > 0);
  const keys = eligible.map(row => overallKey(row, teamCount));
  const positive = keys.filter((_, index) => eligible[index].scoreTotal > 0);
  for (const [index, row] of eligible.entries()) {
    row.rank = rankAmong(keys[index], keys);
    if (row.scoreTotal > 0) row.candidateRank = rankAmong(keys[index], positive);
  }
}

function champion(complete, rows, drawTeam) {
  const candidates = rows
    .filter(row => row.candidateRank === 1)
    .map(({ id, school, number }) => ({ id, school, number }));
  let team = null;
  let status;
  if (!complete) status = "待齊成績";
  else if (candidates.length === 0) status = "待裁定（無有效正分）";
  else if (candidates.length === 1) {
    status = "已確認";
    team = candidates[0];
  } else if (!drawTeam) status = "完全同績，待抽籤";
  else {
    team = candidates.find(candidate => candidate.id === drawTeam) ?? null;
    status = team ? "已確認" : "請輸入候選隊號";
  }
  return { status, team, candidates };
}

export function calculate(teams, limits, results, drawTeam = null) {
  const teamCount = teams.length;
  const stations = {};
  const counts = {};
  for (const station of STATIONS) {
    let limit = null;
    let limitError = null;
    try {
      limit = validateLimit(station, limits[station]);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      limitError = error;
    }
    const rows = teams.map(team => stationRecord(
      team, station, limit, results[team.id]?.[station] ?? {}, limitError,
    ));
    stationRanks(rows, teamCount);
    stations[station] = rows;
    const recorded = rows.filter(row => row.recorded).length;
    counts[station] = { recorded, expected: teamCount, complete: recorded === teamCount };
  }

  const recorded = Object.values(counts).reduce((total, station) => total + station.recorded, 0);
  const expected = teamCount * STATIONS.length;
  const progress = { recorded, expected, stations: counts, complete: recorded === expected };
  const overall = teams.map((team, index) => teamTotal(team, Object.fromEntries(
    STATIONS.map(station => [station, stations[station][index]]),
  )));
  if (progress.complete) rankTotals(overall, teamCount);
  for (const rows of [...Object.values(stations), overall]) {
    rows.sort((a, b) => (a.rank ?? teamCount + 1) - (b.rank ?? teamCount + 1));
  }

  return { stations, overall, progress, champion: champion(progress.complete, overall, drawTeam) };
}
