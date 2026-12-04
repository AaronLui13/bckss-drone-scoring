import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../worker.mjs";

const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const limits = { A: 90, B: 60, C: 60 };
const teams = [{ id: "T01", school: "測試學校", number: 1 }];
const roles = (mode) => Object.fromEntries(
  ["A", "B", "C", "TV"].map((role) => [role, `test-${mode}-${role}-0000000000000000`]),
);
const keys = { admin: "test-admin-0000000000000000", demo: roles("demo"), event: roles("event") };

function setup(context) {
  const sqlite = new DatabaseSync(":memory:");
  context.after(() => sqlite.close());
  sqlite.exec(schema);
  const env = {
    EVENT_JSON: JSON.stringify({ teams, limits, demoLimits: limits }),
    SCORE_KEYS_JSON: JSON.stringify(keys),
    DB: {
      prepare(sql) {
        const sqliteStatement = sqlite.prepare(sql);
        return {
          bind(...values) {
            return {
              first: () => sqliteStatement.get(...values) ?? null,
              all: () => ({ results: sqliteStatement.all(...values) }),
              run: () => ({ meta: { changes: sqliteStatement.run(...values).changes } }),
            };
          },
        };
      },
      batch(statements) {
        return statements.map((statement) => statement.all());
      },
    },
  };

  return async (endpoint, { role = "A", mode = "demo", body, token } = {}) => {
    const accessKey = token ?? (role === "admin" ? keys.admin : keys[mode][role]);
    const headers = { Authorization: `Bearer ${accessKey}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const request = new Request(`https://test.invalid/api/${endpoint}?mode=${mode}&role=${role}`, {
      headers,
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await worker.fetch(request, env);
    return { status: response.status, data: await response.json() };
  };
}

const entry = {
  team: "T01",
  station: "A",
  version: 0,
  result: { status: "完成", score: 30, seconds: 23, details: { g1: true, g2: true, landing: true } },
};

test("an identical put or clear can be retried after its reply is lost", async (context) => {
  const api = setup(context);
  for (let i = 0; i < 2; i++) {
    const { status, data } = await api("result", { body: entry });
    assert.equal(status, 200);
    assert.equal(data.versions.T01.A, 1);
    assert.deepEqual(data.results.T01.A, entry.result);
  }
  const changed = { ...entry, result: { ...entry.result, seconds: 24 } };
  assert.equal((await api("result", { body: changed })).status, 409);

  const clear = { ...entry, version: 1, result: null };
  for (let i = 0; i < 2; i++) {
    const { status, data } = await api("result", { body: clear });
    assert.equal(status, 200);
    assert.equal(data.versions.T01.A, 2);
    assert.equal(data.results.T01, undefined);
  }
});

test("two identical writes in flight make a single version change", async (context) => {
  const api = setup(context);
  const responses = await Promise.all([
    api("result", { body: entry }),
    api("result", { body: entry }),
  ]);
  for (const { status, data } of responses) {
    assert.equal(status, 200);
    assert.equal(data.versions.T01.A, 1);
  }
});

test("a valid formal link can distinguish a paused competition from an invalid key", async (context) => {
  const api = setup(context);
  const paused = await api("state", { mode: "event" });
  assert.equal(paused.status, 403);
  assert.equal(paused.data.code, "event_closed");
  const invalid = await api("state", { mode: "event", token: keys.demo.A });
  assert.equal(invalid.status, 403);
  assert.equal(invalid.data.code, undefined);

  const opened = await api("access", { role: "admin", mode: "event", body: { eventEnabled: true } });
  assert.equal(opened.status, 200);
  const state = await api("state", { mode: "event" });
  assert.equal(state.status, 200);
  assert.equal(state.data.progress.recorded, 0);
});
