"use strict";

const parameters = new URLSearchParams(window.location.search);
const stations = ["A", "B", "C"];
const roles = [...stations, "TV", "admin"];
const requestedRole = parameters.get("role");
const role = roles.includes(requestedRole) ? requestedRole : "admin";
const judgeStation = stations.includes(role) ? role : null;
const display = role === "TV";
const admin = role === "admin";
const mode = parameters.get("mode") === "demo" ? "demo" : "event";
const accessKey = new URLSearchParams(window.location.hash.slice(1)).get("key") || "";
const backend = String(window.SCORE_API_BASE || "").replace(/\/+$/, "");
const requestTimeoutMs = 10000;
const names = { A: "A 站穿越圈", B: "B 站氣流", C: "C 站火星補給", overall: "全場積分" };
const rules = {
  A: { max: 30, step: 10, description: "兩圈同終點降落都有效先記完成，共 30 分。未完成最多 20 分。" },
  B: { max: 9, step: 1, description: "有效返 H 才算完成。完成最少 2 分，未完成最多 7 分。" },
  C: { max: 30, step: 5, description: "L1、L2 同終點 H 三點都有分先算完成。未完成最多 20 分，原始分以 5 分為單位。" },
};
const availableTabs = [...stations, "overall"];
const requestedStation = parameters.get("station");
let current = judgeStation ?? (availableTabs.includes(requestedStation) ? requestedStation : display ? "overall" : "A");
let data;
let previous = "";
let previousTable = "";
let activeResult;
let resultSaving = false;
let refreshing = false;
let busy = false;
let mutationEpoch = 0;
let limitsDirty = false;
let eventPaused = false;
let previousDrawOptions;
let previousDrawTeam;

const byId = (id) => document.getElementById(id);
const judgeRules = JSON.parse(byId("judge-rule-content").textContent);
const qrDialog = byId("qr-dialog");
const modeLabel = mode === "demo" ? "示範資料" : "正式比賽";
function accessLink(linkRole, linkMode, key) {
  const url = new URL("./index.html", location.href);
  url.search = new URLSearchParams({ role: linkRole, mode: linkMode });
  url.hash = new URLSearchParams({ key });
  return url.href;
}
const html = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
const value = (number) => number === null || number === undefined ? "—" : html(number);
const clock = (seconds) => seconds === null || seconds === undefined ? "—" : Number(seconds).toFixed(1);
const stationChip = (mark) => {
  if (!mark?.status) return '<span class="status-chip" data-status="待輸入">待輸入</span>';
  if (mark.message && !mark.recorded && mark.status !== "待重賽") {
    return `<span class="status-chip" data-status="檢查">待核對</span>`;
  }
  return `<span class="status-chip" data-status="${html(mark.status)}">${html(mark.status)}</span>`;
};
const rankLabel = (row) => row.rank == null ? "—" : `${row.tied ? "並列 " : ""}${html(row.rank)}`;
const teamCell = (row) => `<div class="team-label"><strong>${html(row.school)}</strong><small>${html(row.id)} · 第 ${row.number} 隊</small></div>`;

async function api(resource, body) {
  if (!backend) throw new Error("計分服務網址未設定。");
  const query = new URLSearchParams({ mode, role });
  const headers = new Headers({ Authorization: `Bearer ${accessKey}` });
  const controller = new AbortController();
  const options = { cache: "no-store", headers, signal: controller.signal };
  if (body !== undefined) {
    Object.assign(options, { method: "POST", body: JSON.stringify(body) });
    headers.set("Content-Type", "application/json");
  }
  const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
  try {
    const response = await fetch(`${backend}/api/${resource}?${query}`, options);
    const result = await response.json().catch(error => {
      if (controller.signal.aborted) throw error;
      return null;
    });
    if (!response.ok) {
      const message = result?.error || "暫時未能讀取計分。";
      throw Object.assign(new Error(message), { status: response.status, code: result?.code });
    }
    if (!result) throw new Error("暫時未能讀取計分。");
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("連線逾時。請檢查網絡再試。");
    if (error instanceof TypeError) throw new Error("連接唔到計分台。請檢查網絡再試。");
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function flash(message, kind = "success", target = byId("feedback")) {
  target.textContent = message;
  target.dataset.kind = kind;
  target.hidden = !message;
}

function setupLogin() {
  const login = byId("login-form");
  login.elements.role.value = requestedRole ? role : "A";
  login.elements.mode.value = mode;
  login.addEventListener("submit", event => {
    event.preventDefault();
    const key = login.elements.key.value.trim();
    if (!key) return;
    const url = new URL(accessLink(login.elements.role.value, login.elements.mode.value, key));
    if (url.pathname === location.pathname && url.search === location.search) {
      history.replaceState(null, "", url);
      location.reload();
    } else {
      location.assign(url);
    }
  });
}

function preparePage() {
  document.body.dataset.view = display ? "display" : "entry";
  document.body.dataset.audience = judgeStation ? "judge" : display ? "tv" : "admin";
  byId("mode-chip").textContent = modeLabel;
  byId("mode-chip").dataset.mode = mode;
  const otherMode = byId("other-mode");
  otherMode.href = accessLink(role, mode === "demo" ? "event" : "demo", accessKey);
  otherMode.textContent = mode === "demo" ? "切換正式比賽" : "切換示範資料";
  if (display) {
    document.title = "正覺無人機挑戰賽 · 成績顯示";
    byId("page-heading").textContent = "成績顯示";
    byId("page-description").textContent = "三站成績同全場排名自動更新。";
    byId("intro-actions").innerHTML = '<button class="button secondary" type="button" id="full-screen">全螢幕</button>';
    byId("full-screen").addEventListener("click", async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        flash("呢個瀏覽器未能開啟全螢幕。", "error");
      }
    });
    document.addEventListener("fullscreenchange", () => {
      byId("full-screen").textContent = document.fullscreenElement ? "離開全螢幕" : "全螢幕";
    });
  } else if (judgeStation) {
    document.title = `${names[judgeStation]} · 裁判入分`;
    byId("page-heading").textContent = `${names[judgeStation]} · 裁判入分`;
    byId("page-description").textContent = "選隊伍，填本站分項同停錶秒數。";
    byId("score-tabs").hidden = true;
  } else {
    byId("page-heading").textContent = "老師總控";
    byId("page-description").textContent = "派發三站連結、管理比賽設定同核對成績。";
    byId("intro-actions").innerHTML = `<button class="button primary" id="show-access" type="button">派發網址／QR Code</button>
      ${mode === "demo" ? '<button class="button secondary" id="load-demo" type="button">載入示範成績</button>' : ""}`;
    byId("show-access").addEventListener("click", () => {
      const panel = byId("access-tools");
      panel.open = true;
      panel.scrollIntoView({ block: "nearest" });
    });
    byId("setup-hint").textContent = mode === "demo"
      ? "調整示範用限時。"
      : "按核定秒數設定各站正賽限時。B 站固定 60 秒。";
    byId("load-demo")?.addEventListener("click", async () => {
      if (Object.values(data?.results || {}).some(row => Object.keys(row).length > 0) &&
          !window.confirm("用示範成績取代現有示範資料？")) return;
      await perform("demo", {}, "已載入示範成績。");
    });
    byId("event-toggle").addEventListener("click", () => {
      if (accessConfig?.eventEnabled && !window.confirm("關閉正式比賽連線？三站同電視會即時失去存取。")) return;
      void loadAccess(!accessConfig?.eventEnabled);
    });
    window.addEventListener("focus", () => { if (data) void loadAccess(); });
  }
  byId("score-tabs").addEventListener("click", event => {
    const button = event.target.closest("[data-station]");
    if (!button || judgeStation) return;
    current = button.dataset.station;
    const url = new URL(window.location.href);
    url.searchParams.set("station", current);
    history.replaceState(null, "", url);
    render();
  });
  byId("results-table").addEventListener("click", event => {
    const button = event.target.closest("[data-team]");
    if (button) openResult(button.dataset.team);
  });
  byId("access-gate").hidden = true;
  byId("intro-actions").hidden = true;
  flash("連接計分台中…", "warning", byId("network-notice"));
}

let accessConfig;
let loadingAccess = false;
async function loadAccess(enabled) {
  if (loadingAccess) return;
  loadingAccess = true;
  const toggle = byId("event-toggle");
  toggle.disabled = true;
  try {
    accessConfig = await api("access", enabled === undefined ? undefined : { eventEnabled: enabled });
    const eventEnabled = accessConfig.eventEnabled;
    toggle.textContent = eventEnabled ? "關閉正式比賽連線" : "開啟正式比賽連線";
    toggle.classList.toggle("danger", eventEnabled);
    toggle.classList.toggle("primary", !eventEnabled);
    flash(eventEnabled ? "正式比賽連線已開啟。" : "正式比賽連線已關閉。",
      eventEnabled ? "success" : "warning", byId("event-state"));
    renderDeviceLinks("demo");
    renderDeviceLinks("event");
    byId("event-links-section").hidden = !eventEnabled;
    if (!eventEnabled && qrDialog.open && byId("qr-mode").dataset.mode === "event") qrDialog.close();
  } catch (error) {
    flash(error.message, "error", byId("event-state"));
  } finally {
    loadingAccess = false;
    toggle.disabled = !accessConfig;
  }
}

async function showDeviceQr(address, title, dataset) {
  try {
    const { default: createQr } = await import("./vendor/qrcode-2.0.4.mjs");
    if (qrDialog.open || byId("access-tools").hidden || (dataset === "event" && !accessConfig?.eventEnabled)) return;

    const qr = createQr(0, "M");
    qr.addData(address);
    qr.make();

    const canvas = byId("qr-canvas");
    const modules = qr.getModuleCount();
    const modulePixels = 8;
    const quietModules = 4;
    canvas.width = canvas.height = (modules + 2 * quietModules) * modulePixels;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000";
    for (let row = 0; row < modules; row++) {
      for (let column = 0; column < modules; column++) {
        if (qr.isDark(row, column)) {
          context.fillRect((column + quietModules) * modulePixels, (row + quietModules) * modulePixels, modulePixels, modulePixels);
        }
      }
    }
    const badge = byId("qr-mode");
    badge.dataset.mode = dataset;
    badge.textContent = dataset === "event" ? "正式比賽" : "示範資料";
    byId("qr-title").textContent = title;
    canvas.setAttribute("aria-label", `${badge.textContent} · ${title} QR Code`);
    qrDialog.showModal();
  } catch {
    flash("暫時未能顯示 QR Code。可以用「複製網址」。", "error", byId("link-feedback"));
  }
}

function renderDeviceLinks(dataset) {
  const target = byId(dataset + "-links");
  target.replaceChildren();
  for (const device of [...stations, "TV"]) {
    const key = accessConfig.keys?.[dataset]?.[device];
    if (!key) continue;
    const address = accessLink(device, dataset, key);
    const title = device === "TV" ? "電視成績顯示" : names[device];
    const row = document.createElement("li");
    const label = document.createElement("strong");
    label.textContent = title;
    const actions = document.createElement("div");
    actions.className = "device-link-actions";
    const open = document.createElement("a");
    Object.assign(open, { className: "button secondary", textContent: "開啟", href: address, target: "_blank", rel: "noopener noreferrer" });
    open.setAttribute("aria-label", `開啟 ${title}`);
    const copy = document.createElement("button");
    Object.assign(copy, { className: "button secondary", type: "button", textContent: "複製網址" });
    copy.setAttribute("aria-label", `複製 ${title} 網址`);
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(address);
        flash(`已複製${title}網址。`, "success", byId("link-feedback"));
      } catch {
        flash("長按「開啟」即可複製網址。", "warning", byId("link-feedback"));
      }
    });
    const qr = document.createElement("button");
    Object.assign(qr, { className: "button secondary", type: "button", textContent: "QR Code" });
    qr.setAttribute("aria-label", `顯示 ${title} QR Code`);
    qr.addEventListener("click", () => void showDeviceQr(address, title, dataset));
    actions.append(open, copy, qr);
    row.append(label, actions);
    target.append(row);
  }
}

function renderJudgeRules() {
  const details = byId("judge-rules");
  const rules = judgeRules.stations[current];
  details.hidden = !data || display || !rules;
  if (details.hidden) return;

  const limit = data?.limits[current];
  const label = limit == null ? "正賽限時待陳老師核定"
    : `${mode === "demo" && current !== "B" ? "彩排" : "限時"} ${limit} 秒`;
  byId("judge-rule-limit").textContent = `滿分 ${rules.max} · ${label}`;

  if (details.dataset.station === current) return;
  details.dataset.station = current;
  details.open = false;
  const steps = (rows) => rows.map(([title, detail]) =>
    `<div><dt>${html(title)}</dt><dd>${html(detail)}</dd></div>`).join("");
  byId("judge-rule-body").innerHTML = `<h2>${html(current)} 站 ${html(rules.title)}</h2>
    <p class="notice"><strong>${html(rules.highlight)}</strong></p>
    <dl class="judge-rule-steps">${steps(rules.steps)}</dl>
    ${rules.trialNote ? `<p class="notice">${html(rules.trialNote)}</p>` : ""}
    <h3>三站都要做</h3><dl class="judge-rule-steps">${steps(judgeRules.shared)}</dl>`;
}

function render() {
  const overall = current === "overall";
  for (const button of byId("score-tabs").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.station === current);
  }
  byId("panel-title").textContent = names[current];
  renderJudgeRules();
  if (!data) return;
  if (!judgeStation) renderProgress();
  const relevant = overall ? data.progress : data.progress.stations[current];
  byId("panel-badge").textContent = relevant.complete ? "已收齊" : "暫計";
  byId("panel-badge").dataset.status = relevant.complete ? "完成" : "待輸入";
  byId("panel-hint").textContent = overall
    ? (data.progress.complete ? "按總積分、各名次次數及三站排名總秒排位。" : "每隊三站齊先顯示總積分。全場收齊後先出總排名。")
    : `滿分 ${rules[current].max} 分 · ${data.limits[current] == null ? "正式限時待確認" : `限時 ${data.limits[current]} 秒`}`;
  const toolbarHint = byId("toolbar-hint");
  toolbarHint.textContent = `${relevant.recorded} / ${relevant.expected} 已收分`;
  if (admin && !overall && data.limits[current] == null) {
    toolbarHint.insertAdjacentHTML("beforeend", '　<a href="#limits-form">設定限時</a>');
  }
  if (judgeStation && data.limits[current] == null) {
    toolbarHint.insertAdjacentText("beforeend", " · 請等老師設定本站限時");
  }
  byId("table-note").textContent = overall
    ? "總冠軍須至少一站有有效正分。完全同績保留並列。"
    : "先比原始分，再比完成狀態及排名時間。完全同績平分佔用名次嘅積分。";
  const markup = overall ? overallTable() : stationTable();
  if (markup !== previousTable) {
    byId("results-table").innerHTML = markup;
    previousTable = markup;
  }
  if (admin) renderSettings();
}

function renderProgress() {
  const container = byId("progress");
  const items = [{ label: "全場收分", progress: data.progress },
    ...stations.map(station => ({ label: names[station], progress: data.progress.stations[station] }))];
  const markup = items.map(item => `<div class="summary-item"><span>${item.label}</span>
    <strong>${item.progress.recorded}<small> / ${item.progress.expected}</small></strong></div>`).join("");
  if (container.innerHTML !== markup) container.innerHTML = markup;
}

function stationTable() {
  const rows = [...data.stations[current]];
  if (display) rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
  else rows.sort((a, b) => a.id.localeCompare(b.id));
  const body = rows.map(row => {
    const raw = data.results[row.id]?.[current];
    return `<tr ${row.rank === 1 ? 'class="is-podium"' : ""}>
      ${judgeStation ? "" : `<td class="position">${rankLabel(row)}</td>`}<th scope="row">${teamCell(row)}</th>
      <td class="metric">${value(row.score)}</td><td>${stationChip(row)}</td>
      <td class="metric">${display ? clock(row.rankingSeconds) : value(raw?.seconds)}</td>
      ${judgeStation ? "" : `<td class="metric">${value(row.points)}</td>`}
      ${display ? "" : `<td><button type="button" class="button secondary" data-team="${row.id}"
        aria-label="${raw ? "修改" : "輸入"} ${row.id} ${current} 站成績" ${data.limits[current] == null ? "disabled" : ""}>${raw ? "改分" : "入分"}</button></td>`}
    </tr>`;
  }).join("");
  return `<table class="result-table"><thead><tr>
    ${judgeStation ? "" : '<th scope="col">名次</th>'}<th scope="col">隊伍</th><th scope="col">原始分</th><th scope="col">狀態</th>
    <th scope="col">${display ? "排名秒數" : "實測秒數"}</th>${judgeStation ? "" : '<th scope="col">分站積分</th>'}
    ${display ? "" : '<th scope="col">操作</th>'}</tr></thead><tbody>${body}</tbody></table>`;
}

function overallTable() {
  const rows = [...data.overall].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    (b.pointsTotal ?? -1) - (a.pointsTotal ?? -1) || a.id.localeCompare(b.id));
  const rankCounts = new Map();
  for (const { rank } of rows) {
    if (rank != null) rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1);
  }
  const body = rows.map(row => `<tr ${row.rank === 1 ? 'class="is-podium"' : ""}>
    <td class="position">${rankLabel({ ...row, tied: rankCounts.get(row.rank) > 1 })}</td><th scope="row">${teamCell(row)}</th>
    ${stations.map(station => `<td class="metric">${value(row.stationPoints[station])}</td>`).join("")}
    <td class="metric"><strong>${value(row.pointsTotal)}</strong></td>
    <td class="metric">${row.recordedStations} / 3</td>
  </tr>`).join("");
  const champion = data.champion;
  let banner = "";
  if (data.progress.complete) {
    const info = champion.team
      ? `${html(champion.team.school)} · ${html(champion.team.id)} 第 ${champion.team.number} 隊`
      : html(champion.status);
    banner = `<div class="notice"><strong>總冠軍</strong>　${info}</div>`;
  }
  return `${banner}<table class="result-table"><thead><tr>
    <th scope="col">全場名次</th><th scope="col">隊伍</th><th scope="col">A 積分</th><th scope="col">B 積分</th>
    <th scope="col">C 積分</th><th scope="col">總積分</th><th scope="col">已收站數</th>
    </tr></thead><tbody>${body}</tbody></table>`;
}

function renderSettings() {
  const limits = byId("limits-form");
  if (!limitsDirty) {
    for (const station of ["A", "C"]) limits.elements[station].value = data.limits[station] ?? "";
  }
  const eligible = data.champion.candidates;
  const drawPanel = byId("draw-panel");
  drawPanel.hidden = eligible.length < 2;
  const select = byId("draw-form").elements.team;
  const markup = '<option value="">選擇隊伍</option>' + eligible.map(team =>
    `<option value="${html(team.id)}">${html(team.id)} · ${html(team.school)} 第 ${team.number} 隊</option>`).join("");
  const optionsChanged = markup !== previousDrawOptions;
  const winnerChanged = data.drawTeam !== previousDrawTeam;
  const selection = winnerChanged ? data.drawTeam : select.value;
  if (optionsChanged) {
    select.innerHTML = markup;
    previousDrawOptions = markup;
  }
  if (optionsChanged || winnerChanged) {
    select.value = eligible.some(team => team.id === selection) ? selection : "";
    previousDrawTeam = data.drawTeam;
  }
}

const choice = (name, label, options) => `<fieldset class="entry-choice">
  <legend>${label}</legend><div class="choice-options" style="--choices:${options.length}">${options.map((points) =>
    `<label class="point-choice"><input type="radio" name="${name}" value="${points}"><span>${points}</span></label>`).join("")}</div>
</fieldset>`;
const checkChoice = (name, label, points) => `<label class="check-choice">
  <input type="checkbox" name="${name}"><span>${label}</span><small>+${points} 分</small>
</label>`;
const flightStatuses = ["完成", "未完成"];

function setupStationEntry(station, details) {
  const target = byId("station-entry");
  if (station === "A") {
    target.innerHTML = `<h3>有效項目</h3><div class="check-grid">
      ${checkChoice("g1", "G1 第一圈", 10)}
      ${checkChoice("g2", "G2 第二圈", 10)}
      ${checkChoice("landing", "F 終點降落", 10)}
    </div><p class="muted">先過齊兩圈，先可以計 F 終點降落。</p>`;
  } else if (station === "B") {
    target.innerHTML = `${choice("boxes", "吹箱分（普通箱 1 分，中間箱 2 分）", [0, 1, 2, 3, 4, 5, 6, 7])}
      ${checkChoice("returned", "有效返 H", 2)}`;
  } else {
    target.innerHTML = `${choice("l1", "L1 降落分", [0, 5, 10])}
      ${choice("l2", "L2 降落分", [0, 5, 10])}
      ${choice("h", "H 終點降落分", [0, 5, 10])}
      <p class="muted">掂淺色內圈且未掂紅色外圈 10 分；掂紅色外圈 5 分；兩圈均未掂到或未到達 0 分。</p>`;
  }
  for (const input of target.querySelectorAll("input")) {
    if (input.type === "radio") input.checked = details?.[input.name] === Number(input.value);
    else input.checked = details?.[input.name] === true;
  }
}

function openResult(teamId) {
  if (!data || display || current === "overall" || (judgeStation && current !== judgeStation) || data.limits[current] == null) return;
  const team = data.teams.find(row => row.id === teamId);
  if (!team) return;
  const original = data.results[teamId]?.[current];
  const legacy = flightStatuses.includes(original?.status) && !original.details;
  activeResult = { team: teamId, station: current, version: data.versions[teamId]?.[current] ?? 0, legacy };
  byId("result-title").textContent = names[current];
  byId("result-team").textContent = `${teamId} · ${team.school} 第 ${team.number} 隊`;
  const fields = resultForm.elements;
  fields.entryKind.value = original?.status && !flightStatuses.includes(original.status) ? original.status : "flight";
  fields.status.value = legacy ? original.status : "未完成";
  fields.score.value = legacy ? original.score : "";
  fields.seconds.value = original?.seconds ?? "";
  fields.score.max = rules[current].max;
  fields.score.step = rules[current].step;
  setupStationEntry(current, original?.details);
  byId("station-rule").textContent = `限時 ${data.limits[current]} 秒。`;
  byId("clear-result").hidden = !original;
  flash("", "error", byId("result-error"));
  refreshResultPreview();
  dialog.showModal();
  byId("result-title").focus();
}

function detailedScore() {
  const fields = resultForm.elements;
  let details, complete, score;
  if (activeResult.station === "A") {
    details = { g1: fields.g1.checked, g2: fields.g2.checked, landing: fields.landing.checked };
    complete = details.g1 && details.g2 && details.landing;
    score = Object.values(details).filter(Boolean).length * 10;
  } else if (activeResult.station === "B") {
    const boxes = fields.boxes.value;
    if (boxes === "") return null;
    details = { boxes: Number(boxes), returned: fields.returned.checked };
    complete = details.returned;
    score = details.boxes + (complete ? 2 : 0);
  } else {
    const values = [fields.l1.value, fields.l2.value, fields.h.value];
    if (values.includes("")) return null;
    const [l1, l2, h] = values.map(Number);
    details = { l1, l2, h };
    complete = l1 > 0 && l2 > 0 && h > 0;
    score = l1 + l2 + h;
  }
  return { status: complete ? "完成" : "未完成", score, details };
}

function refreshResultPreview() {
  const fields = resultForm.elements;
  const flying = fields.entryKind.value === "flight";
  const legacy = activeResult.legacy;
  byId("station-entry").hidden = !flying || legacy;
  byId("legacy-entry").hidden = !flying || !legacy;
  byId("flight-footer").hidden = !flying;
  fields.seconds.disabled = !flying;
  fields.seconds.required = flying;
  fields.status.disabled = !flying || !legacy;
  fields.score.disabled = !flying || !legacy;
  fields.score.required = flying && legacy;
  if (activeResult.station === "A") {
    fields.landing.disabled = !fields.g1.checked || !fields.g2.checked;
    if (fields.landing.disabled) fields.landing.checked = false;
  }
  const mark = flying
    ? (legacy ? { score: asNumber(fields.score), status: fields.status.value } : detailedScore())
    : null;
  byId("preview-score").textContent = mark?.score ?? "—";
  byId("preview-status").textContent = mark?.status ?? "待輸入";
  byId("preview-status").dataset.status = mark?.status ?? "待輸入";
  byId("save-result").disabled = resultSaving || eventPaused || (flying && !mark);
  byId("clear-result").disabled = resultSaving || eventPaused;
}

async function perform(path, body, success, target = byId("feedback"), keepNotice = true) {
  if (busy) return false;
  busy = true;
  mutationEpoch++;
  try {
    const next = await api(path, body);
    if (next.saved && next.eventClosed) {
      showEventPaused("正式比賽未開放。老師開啟後，畫面會自動更新。");
      if (keepNotice) flash(success + "正式比賽已關閉。");
      return true;
    }
    previous = JSON.stringify(next);
    data = next;
    render();
    if (keepNotice) flash(success);
    return true;
  } catch (error) {
    if (error.code === "event_closed") showEventPaused(error.message);
    else flash(error.message || "暫時未能儲存。", "error", target);
    return false;
  } finally {
    busy = false;
  }
}

const asNumber = (field) => field.value === "" || field.disabled ? null : field.valueAsNumber;
const resultForm = byId("result-form");
const limitsForm = byId("limits-form");
const dialog = byId("result-dialog");

function closeResult() {
  dialog.close();
  byId("results-table").querySelector(`[data-team="${activeResult.team}"]`)?.focus({ preventScroll: true });
}

resultForm.addEventListener("input", () => refreshResultPreview());
resultForm.addEventListener("change", () => refreshResultPreview());
byId("use-details").addEventListener("click", () => {
  activeResult.legacy = false;
  refreshResultPreview();
  byId("station-entry").querySelector("input:not(:disabled)")?.focus();
});
const closeButton = resultForm.querySelector("[data-close]");
closeButton.addEventListener("click", closeResult);
dialog.addEventListener("cancel", event => { if (resultSaving) event.preventDefault(); });

async function commitResult(result, message) {
  if (resultSaving || eventPaused) return;
  const { team, station, version } = activeResult;
  resultSaving = true;
  closeButton.disabled = true;
  refreshResultPreview();
  try {
    if (await perform("result", { team, station, version, result }, message, byId("result-error"))) closeResult();
  } finally {
    resultSaving = false;
    closeButton.disabled = false;
    refreshResultPreview();
  }
}
resultForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = resultForm.elements;
  const kind = fields.entryKind.value;
  const score = activeResult.legacy
    ? { status: fields.status.value, score: asNumber(fields.score) }
    : detailedScore();
  if (kind === "flight" && !score) return;
  const result = kind === "flight" ? { ...score, seconds: asNumber(fields.seconds) }
    : { status: kind, score: null, seconds: null };
  await commitResult(result, "成績已儲存。");
});
byId("clear-result").addEventListener("click", async () => {
  if (!window.confirm("清除呢一隊嘅本站紀錄？")) return;
  await commitResult(null, "已清除本站紀錄。");
});
limitsForm.addEventListener("input", () => { limitsDirty = true; });
limitsForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (await perform("limits", { A: asNumber(limitsForm.elements.A), C: asNumber(limitsForm.elements.C) }, "限時已儲存。")) {
    limitsDirty = false;
    renderSettings();
  }
});
byId("draw-form").addEventListener("submit", async event => {
  event.preventDefault();
  await perform("draw", { team: event.currentTarget.elements.team.value }, "抽籤結果已儲存。");
});

let refreshTimer;
function setAccessVisible(enabled, showLogin = true) {
  byId("access-gate").hidden = enabled || !showLogin;
  byId("mode-chip").hidden = !enabled;
  byId("other-mode").hidden = !enabled || !admin;
  byId("intro-actions").hidden = !enabled;
  byId("access-tools").hidden = !enabled || !admin;
  byId("entry-only").hidden = !enabled || !admin;
  byId("progress").hidden = !enabled || Boolean(judgeStation);
  byId("panel-title").closest(".panel").hidden = !enabled;
  if (!enabled) byId("judge-rules").hidden = true;
  if (!enabled && qrDialog.open) qrDialog.close();
}

function showEventPaused(message) {
  eventPaused = true;
  setAccessVisible(false, false);
  flash(message, "warning", byId("network-notice"));
  if (dialog.open) {
    flash("正式入分已暫停。已輸入嘅分數同秒數會保留。", "warning", byId("result-error"));
    refreshResultPreview();
  }
}

async function refresh() {
  if (document.hidden || refreshing || busy) return;
  refreshing = true;
  const epoch = mutationEpoch;
  try {
    const next = await api("state");
    if (busy || epoch !== mutationEpoch) return;
    const wasPaused = eventPaused;
    eventPaused = false;
    const fingerprint = JSON.stringify(next);
    if (fingerprint !== previous || wasPaused) {
      const first = !data;
      previous = fingerprint;
      data = next;
      render();
      if (admin && first) void loadAccess();
    }
    byId("network-notice").hidden = true;
    setAccessVisible(true);
    if (wasPaused && dialog.open) {
      const error = byId("result-error");
      if (error.dataset.kind === "warning") flash("", "error", error);
      refreshResultPreview();
    }
  } catch (error) {
    if (busy || epoch !== mutationEpoch) return;
    if (error.code === "event_closed") {
      showEventPaused(error.message);
      return;
    }
    const expired = error.status === 401 || error.status === 403;
    if (expired) {
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      if (dialog.open) closeResult();
      data = undefined;
      byId("results-table").replaceChildren();
      setAccessVisible(false);
      flash(error.message || "連結已失效，請向老師攞最新網址。", "error", byId("network-notice"));
    } else {
      flash("暫時連接唔到計分台。請檢查網絡，畫面會自動重試。", "warning", byId("network-notice"));
    }
  } finally {
    refreshing = false;
  }
}

setupLogin();
if (accessKey) {
  preparePage();
  refreshTimer = window.setInterval(refresh, 3000);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  void refresh();
}
