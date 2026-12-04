import { calculate, validateLimit, validateResult } from "./scoring.mjs";

const STATIONS = ["A", "B", "C"];
const MODES = ["demo", "event"];
const VIEW_ROLES = [...STATIONS, "TV"];
const ROLES = [...VIEW_ROLES, "admin"];
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_BODY_BYTES = 8192;

class RequestError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (message) => new RequestError(400, message);
const forbidden = (message = "呢條連結無權開啟呢個畫面或改分。") =>
  new RequestError(403, message);
const eventClosed = () =>
  new RequestError(403, "正式比賽未開放。老師開啟後，畫面會自動更新。", "event_closed");
const staleResult = () =>
  new RequestError(409, "本站成績或限時已更新。請關閉視窗，再開返最新紀錄。");
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function validation(action) {
  try {
    return action();
  } catch (error) {
    if (error?.check) throw badRequest(error.message);
    throw error;
  }
}

function readKeys(raw) {
  const keys = JSON.parse(raw);
  const values = [keys.admin, ...MODES.flatMap((mode) => VIEW_ROLES.map((role) => keys[mode]?.[role]))];
  if (values.some((key) => typeof key !== "string" || !TOKEN.test(key)) ||
      new Set(values).size !== values.length) {
    throw new Error("Invalid score keys");
  }
  return keys;
}

function readEvent(raw) {
  const event = JSON.parse(raw);
  if (!Array.isArray(event.teams) || !event.teams.length ||
      new Set(event.teams.map((team) => team.id)).size !== event.teams.length ||
      event.teams.some((team) => !/^T\d{2}$/.test(team.id) ||
        typeof team.school !== "string" || !Number.isInteger(team.number))) {
    throw new Error("Invalid event configuration");
  }
  const limitsFor = (limits) =>
    Object.fromEntries(STATIONS.map((station) => [
      station, limits[station] == null && station !== "B" ? null : validateLimit(station, limits[station]),
    ]));
  return {
    teams: event.teams.map(({ id, school, number }) => ({ id, school, number })),
    limits: { demo: limitsFor(event.demoLimits), event: limitsFor(event.limits) },
  };
}

function authorize(request, keys, mode, role) {
  const supplied = request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{16,128})$/)?.[1];
  const expected = role === "admin" ? keys.admin : keys[mode][role];
  if (!supplied) throw forbidden();
  let difference = supplied.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ (supplied.charCodeAt(i) || 0);
  }
  if (difference !== 0) throw forbidden();
}

function makeHeaders(configuredOrigin, requestOrigin) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
  });
  if (configuredOrigin && requestOrigin === configuredOrigin) {
    headers.set("Access-Control-Allow-Origin", configuredOrigin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    headers.set("Access-Control-Max-Age", "600");
  }
  return headers;
}

async function bodyFrom(request) {
  const isJson = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json";
  const length = Number(request.headers.get("Content-Length"));
  if (!isJson || length >= MAX_BODY_BYTES || !request.body) throw badRequest("請重新提交。");

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size >= MAX_BODY_BYTES) {
      await reader.cancel();
      throw badRequest("請重新提交。");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw badRequest("請重新提交。");
  }
  if (!object(body)) throw badRequest("請重新提交。");
  return body;
}

async function configure(db, event, mode) {
  await db.prepare("INSERT OR IGNORE INTO config (mode, limits) VALUES (?, ?)")
    .bind(mode, JSON.stringify(event.limits[mode])).run();
}

async function configFor(db, event, mode) {
  const query = db.prepare(
    "SELECT limits, draw, event_enabled, revision FROM config WHERE mode = ?",
  ).bind(mode);
  const existing = await query.first();
  if (existing) return existing;
  await configure(db, event, mode);
  return query.first();
}

function requireEnabled(mode, role, config) {
  if (mode === "event" && role !== "admin" && !config.event_enabled) throw eventClosed();
}

function toSnapshot(config, rows) {
  const results = {};
  const versions = {};
  for (const row of rows) {
    (versions[row.team] ??= {})[row.station] = row.version;
    if (row.result !== null) {
      (results[row.team] ??= {})[row.station] = JSON.parse(row.result);
    }
  }
  return { limits: JSON.parse(config.limits), results, versions, draw: config.draw };
}

async function snapshot(db, event, mode) {
  const config = db.prepare(
    "SELECT limits, draw, event_enabled, revision FROM config WHERE mode = ?",
  ).bind(mode);
  const marks = db.prepare("SELECT team, station, result, version FROM marks WHERE mode = ?").bind(mode);
  let [{ results: configs }, { results: rows }] = await db.batch([config, marks]);
  if (!configs.length) {
    await configure(db, event, mode);
    [{ results: configs }, { results: rows }] = await db.batch([config, marks]);
  }
  return { config: configs[0], ...toSnapshot(configs[0], rows) };
}

async function state(db, event, mode, role) {
  const { config, limits, draw, results, versions } = await snapshot(db, event, mode);
  requireEnabled(mode, role, config);
  const standings = calculate(event.teams, limits, results, draw);
  const scores = { mode, teams: event.teams, limits, ...standings };
  if (role === "TV") return { ...scores, results: {}, versions: {} };
  return { ...scores, results, versions, drawTeam: draw };
}

async function saveMark(db, event, mode, role, body) {
  const { team, station, version } = body;
  if (!event.teams.some(({ id }) => id === team) || !STATIONS.includes(station)) {
    throw badRequest("請揀有效嘅隊伍同站別。");
  }
  if (role !== "admin" && role !== station) throw forbidden();
  if (!Number.isSafeInteger(version) || version < 0) {
    throw badRequest("請重新開啟呢隊嘅成績。");
  }
  if (body.result !== null && !object(body.result)) throw badRequest("請填好要儲存嘅成績。");

  const config = await configFor(db, event, mode);
  requireEnabled(mode, role, config);
  const previousMark = db.prepare(
    "SELECT result, version FROM marks WHERE mode = ? AND team = ? AND station = ?",
  ).bind(mode, team, station);
  const previous = await previousMark.first();
  const previousVersion = previous?.version ?? 0;
  if (version !== previousVersion && version + 1 !== previousVersion) throw staleResult();

  let payload = null;
  if (body.result !== null) {
    const limit = JSON.parse(config.limits)[station];
    if (limit === null) throw badRequest("先填好本站正式限時，再入分。");
    payload = JSON.stringify(validation(() => validateResult(station, body.result, limit)));
  }
  // A judge can retry the identical request if the first reply was lost after commit.
  const wasSaved = (mark) => mark?.version === version + 1 && mark.result === payload;
  if (version !== previousVersion) {
    if (wasSaved(previous)) return;
    throw staleResult();
  }
  if (payload === (previous?.result ?? null)) return;

  // An independent station can write at the same time. The SQL condition only checks this mark,
  // its current time limit and whether judges still have access to event mode.
  const result = await db.prepare(`
    INSERT INTO marks (mode, team, station, result, version)
    SELECT mode, ?, ?, ?, ?
    FROM config
    WHERE mode = ? AND json_extract(limits, ?) IS json_extract(?, ?)
        AND (? OR mode = 'demo' OR event_enabled = 1)
        AND COALESCE((
          SELECT version FROM marks WHERE mode = config.mode AND team = ? AND station = ?
        ), 0) = ?
    ON CONFLICT(mode, team, station) DO UPDATE SET result = excluded.result, version = excluded.version
  `).bind(
    team, station, payload, version + 1, mode, `$.${station}`, config.limits, `$.${station}`,
    Number(role === "admin"), team, station, version,
  ).run();
  if (result.meta.changes === 0) {
    const current = await configFor(db, event, mode);
    requireEnabled(mode, role, current);
    if (wasSaved(await previousMark.first())) return;
    throw staleResult();
  }
}

async function saveLimits(db, event, mode, body) {
  const limits = {
    A: body.A == null ? null : validation(() => validateLimit("A", body.A)),
    B: 60,
    C: body.C == null ? null : validation(() => validateLimit("C", body.C)),
  };
  const data = JSON.stringify(limits);
  await configFor(db, event, mode);
  await db.prepare(`
    UPDATE config SET limits = ?, draw = NULL, revision = revision + 1
    WHERE mode = ? AND limits <> ?
  `).bind(data, mode, data).run();
}

async function saveDraw(db, event, mode, body) {
  const team = body.team ?? null;
  const { config, limits, results } = await snapshot(db, event, mode);
  if (team !== null) {
    const { candidates } = calculate(event.teams, limits, results).champion;
    if (candidates.length < 2 || !candidates.some(({ id }) => id === team)) {
      throw badRequest("只可以記錄並列總冠軍候選隊嘅抽籤結果。");
    }
  }
  const update = await db.prepare(`
    UPDATE config SET draw = ?, revision = revision + 1
    WHERE mode = ? AND revision = ?
  `).bind(team, mode, config.revision).run();
  if (update.meta.changes === 0) throw staleResult();
}

function demoResults(event) {
  const limits = event.limits.demo;
  const choices = {
    A: [{ g1: true, g2: true, landing: true }, { g1: true, g2: true, landing: false },
      { g1: true, g2: false, landing: false }, { g1: false, g2: false, landing: false }],
    B: [{ boxes: 7, returned: true }, { boxes: 6, returned: true },
      { boxes: 5, returned: false }, { boxes: 0, returned: false }],
    C: [{ l1: 10, l2: 10, h: 10 }, { l1: 5, l2: 10, h: 10 },
      { l1: 10, l2: 0, h: 10 }, { l1: 0, l2: 5, h: 0 }],
  };
  return event.teams.flatMap(({ id }, index) => STATIONS.map((station, column) => {
    const position = station === "A" && index < 2 ? 0 : (index + column) % choices[station].length;
    const details = choices[station][position];
    const score = station === "A" ? Object.values(details).filter(Boolean).length * 10 :
      station === "B" ? details.boxes + Number(details.returned) * 2 :
      details.l1 + details.l2 + details.h;
    const complete = station === "A" ? details.landing : station === "B" ? details.returned :
      Object.values(details).every((points) => points > 0);
    const seconds = Math.min(limits[station], station === "A" && index < 2 ? 30 :
      (320 + (index * 37 + column * 17) % 240) / 10);
    const sample = index === event.teams.length - 1 && station === "C"
      ? { status: "缺席", score: null, seconds: null }
      : { status: complete ? "完成" : "未完成", score, seconds, details };
    return { team: id, station, result: JSON.stringify(
      validateResult(station, sample, limits[station]),
    ) };
  }));
}

async function loadDemo(db, event) {
  const limits = JSON.stringify(event.limits.demo);
  const marks = JSON.stringify(demoResults(event));
  await configFor(db, event, "demo");
  await db.batch([
    db.prepare(`
      UPDATE config SET limits = ?, draw = NULL, revision = revision + 1 WHERE mode = 'demo'
    `).bind(limits),
    db.prepare("UPDATE marks SET result = NULL, version = version + 1 WHERE mode = 'demo'"),
    db.prepare(`
      INSERT INTO marks (mode, team, station, result, version)
      SELECT 'demo', json_extract(value, '$.team'), json_extract(value, '$.station'),
             json_extract(value, '$.result'), 1 FROM json_each(?) WHERE 1
      ON CONFLICT(mode, team, station) DO UPDATE SET result = excluded.result
    `).bind(marks),
  ]);
}

async function access(db, event, keys, body) {
  await configFor(db, event, "event");
  if (body !== undefined) {
    if (typeof body.eventEnabled !== "boolean") throw badRequest("請選擇開啟或關閉正式比賽連線。");
    await db.prepare("UPDATE config SET event_enabled = ? WHERE mode = 'event'")
      .bind(Number(body.eventEnabled)).run();
  }
  const config = await configFor(db, event, "event");
  const linksFor = (mode) => Object.fromEntries(VIEW_ROLES.map((role) => [role, keys[mode][role]]));
  return { eventEnabled: Boolean(config.event_enabled), keys: { demo: linksFor("demo"), event: linksFor("event") } };
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "GET" && path === "/health") return { application: "bckss-drone-scoring-online-v1" };
  if (!["GET", "POST"].includes(request.method)) throw new RequestError(405, "請用頁面提供嘅操作。");

  const mode = url.searchParams.get("mode") ?? "demo";
  const role = url.searchParams.get("role") ?? "";
  if (!MODES.includes(mode) || !ROLES.includes(role)) throw forbidden();

  const keys = readKeys(env.SCORE_KEYS_JSON);
  authorize(request, keys, mode, role);
  const event = readEvent(env.EVENT_JSON);
  const db = env.DB;

  if (request.method === "GET") {
    if (path === "/api/state") return state(db, event, mode, role);
    if (path === "/api/access" && role === "admin") return access(db, event, keys);
    if (path === "/api/access") throw forbidden();
  } else {
    if (role !== "admin" && (!STATIONS.includes(role) || path !== "/api/result")) throw forbidden();
    const body = await bodyFrom(request);
    if (path === "/api/result") {
      await saveMark(db, event, mode, role, body);
      try {
        return await state(db, event, mode, role);
      } catch (error) {
        // A teacher can close entry immediately after a judge's write commits.
        if (mode === "event" && STATIONS.includes(role) && error instanceof RequestError && error.code === "event_closed") {
          return { saved: true, eventClosed: true };
        }
        throw error;
      }
    }
    if (path === "/api/limits") await saveLimits(db, event, mode, body);
    else if (path === "/api/draw") await saveDraw(db, event, mode, body);
    else if (path === "/api/demo" && mode === "demo") await loadDemo(db, event);
    else if (path === "/api/access") return access(db, event, keys, body);
    else throw new RequestError(404, "搵唔到呢個動作。");
    return state(db, event, mode, role);
  }
  throw new RequestError(404, "搵唔到呢個頁面。");
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = makeHeaders(env.CORS_ORIGIN, origin);
    try {
      if (origin && origin !== env.CORS_ORIGIN) throw forbidden();
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers });
      }
      return Response.json(await route(request, env), { headers });
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 503;
      const message = error instanceof RequestError ? error.message : "網上資料暫時未能讀取或儲存，請稍後再試。";
      const code = error instanceof RequestError ? error.code : undefined;
      return Response.json({ error: message, code }, { status, headers });
    }
  },
};
