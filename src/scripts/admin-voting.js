import { getVotingResults, readDocument, saveDocument, watchCollection } from "../lib/firebase.js";
import { fromLocalInput, toLocalInput } from "../lib/deadlines.js";
import { groupClass } from "../lib/groups.js";
import { CLASSES } from "./course.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const msOf = value => value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : Number(value || 0));
const classLabel = id => CLASSES[id]?.short || CLASSES[id]?.name || id || "—";
const pct = (n, total) => total ? `${Math.round(n * 100 / total)}%` : "0%";

function addStyles() {
  if ($("adminVotingStyles")) return;
  const style = el("style");
  style.id = "adminVotingStyles";
  style.textContent = `
    .vote-tabs { margin: 0 0 18px; }
    .vote-tab-panel[hidden] { display: none; }
    .vote-config { padding: 22px; margin: 0; }
    .vote-config-head,.vote-table-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; }
    .vote-config h2,.vote-table-head h2 { margin:0 0 4px; font-size:1.1rem; }
    .vote-config-head { margin-bottom:18px; }
    .vote-config .cfg-toggle { display:flex; align-items:center; gap:12px; padding:12px 14px; background:#FFF7F1; border-radius:14px; cursor:pointer; }
    .vote-config .cfg-toggle-text { display:grid; gap:2px; }
    .vote-config .cfg-toggle-text small { color:var(--muted); font-weight:400; }
    .vote-time-grid { margin:16px 0 8px; }
    .vote-time-grid input { display:block; width:100%; min-width:0; margin-top:5px; font:inherit; padding:9px 10px; border:1px solid var(--line); border-radius:10px; color:var(--ink); background:#fff; }
    .vote-config-actions { display:flex; justify-content:flex-end; margin-top:14px; }
    .vote-config #voteTimeHint { font-size:.85rem; }
    .vote-stats { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; margin:0 0 24px; }
    .vote-stat { background:#fff; border:1px solid var(--line); border-radius:16px; padding:16px 18px; }
    .vote-stat span { display:block; color:var(--muted); font-size:.85rem; }
    .vote-stat strong { display:block; margin-top:4px; font-size:1.55rem; letter-spacing:-.03em; }
    .vote-filter-bar { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; }
    .vote-filter-bar > span { font-size:.85rem; font-weight:600; }
    .vote-filter-bar .seg { margin:0; }
    .vote-table-head { align-items:center; margin:0 0 10px; }
    .vote-rank-table td { vertical-align:middle; }
    .vote-project { font-weight:650; }
    .vote-topic { display:block; color:var(--muted); font-size:.83rem; font-weight:400; }
    .vote-count { font:600 .92rem var(--f-mono); white-space:nowrap; }
    .vote-share { min-width:100px; }
    .vote-share-track { height:7px; border-radius:99px; overflow:hidden; background:#F1ECE6; margin-bottom:4px; }
    .vote-share-track i { display:block; height:100%; background:var(--orange); border-radius:inherit; }
    .vote-rank { font:700 .95rem var(--f-mono); color:var(--orange-deep); }
    @media(max-width:650px) { .vote-tabs .seg-btn { flex:1; justify-content:center; } .vote-filter-bar { align-items:flex-start; flex-direction:column; gap:4px; } .vote-config { padding:17px 14px; } .vote-config-head { flex-direction:column; } .vote-stats { grid-template-columns:1fr 1fr; gap:8px; } .vote-stat { padding:13px; } .vote-stat strong { font-size:1.3rem; } .vote-time-grid { grid-template-columns:1fr; } .vote-table-head { align-items:flex-end; } }
  `;
  document.head.append(style);
}

export function startAdminVoting() {
  addStyles();
  let topics = new Map(), classFilter = "all";
  let stopped = false;
  const voteTabs = [...document.querySelectorAll("#voteTabs [data-vote-tab]")];
  const stopTopics = watchCollection("topics", rows => {
    topics = new Map(rows.map(topic => [topic.id, topic.name || ""]));
    if (lastResult) render(lastResult);
  }, error => { $("voteErr").textContent = `Không tải được tên đề tài: ${error.message}`; });
  let lastResult = null;

  const setStatus = config => {
    const now = Date.now(), start = msOf(config?.startAt), end = msOf(config?.endAt);
    let text = "Đang tắt", kind = "";
    if (config?.enabled) {
      if (start && now < start) text = "Chưa mở";
      else if (end && now >= end) text = "Đã kết thúc";
      else { text = "Đang mở"; kind = "open"; }
    }
    $("voteStatus").textContent = text;
    $("voteStatus").dataset.s = kind;
  };

  const renderStats = result => {
    const projects = Array.isArray(result?.projects) ? result.projects : [];
    const totalVotes = Number(result?.totalVotes ?? projects.reduce((sum, project) => sum + Number(project.votes || 0), 0));
    $("voteStats").replaceChildren(
      stat("Tổng lượt bình chọn", totalVotes.toLocaleString("vi-VN")),
      stat("Dự án tham gia", projects.length.toLocaleString("vi-VN"))
    );
    $("voteSummary").textContent = `${projects.length} dự án · ${totalVotes} lượt bình chọn`;
  };
  const stat = (label, value) => {
    const card = el("div", "vote-stat");
    card.append(el("span", "", label), el("strong", "", value));
    return card;
  };

  const renderClassFilters = projects => {
    const choices = [
      { id: "all", label: "Tất cả" },
      ...Object.entries(CLASSES).map(([id, cls]) => ({ id, label: cls.short })),
    ];
    $("voteClassFilters").replaceChildren(...choices.map(choice => {
      const count = choice.id === "all" ? projects.length : projects.filter(project => groupClass(project) === choice.id).length;
      const button = el("button", "seg-btn", choice.label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(classFilter === choice.id));
      button.append(el("span", "seg-n", String(count)));
      button.addEventListener("click", () => {
        classFilter = choice.id;
        if (lastResult) render(lastResult);
      });
      return button;
    }));
  };

  function render(result) {
    const projects = [...(Array.isArray(result?.projects) ? result.projects : [])]
      .sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0) || String(a.name || "").localeCompare(String(b.name || ""), "vi"));
    const totalVotes = Number(result?.totalVotes ?? projects.reduce((sum, project) => sum + Number(project.votes || 0), 0));
    renderStats({ ...result, projects, totalVotes });
    renderClassFilters(projects);
    const visibleProjects = classFilter === "all" ? projects : projects.filter(project => groupClass(project) === classFilter);
    const scope = classFilter === "all" ? "" : ` thuộc lớp ${classLabel(classFilter)}`;
    $("voteRankMeta").textContent = visibleProjects.length ? `${visibleProjects.length} dự án${scope} · xếp theo số lượt bình chọn` : `Chưa có dự án${scope}.`;
    $("voteEmpty").textContent = classFilter === "all" ? "Chưa có dự án trong danh sách bình chọn." : `Không có dự án thuộc lớp ${classLabel(classFilter)}.`;
    $("voteEmpty").hidden = visibleProjects.length > 0;
    $("voteRows").replaceChildren(...visibleProjects.map((project, index) => {
      const votes = Number(project.votes || 0);
      const tr = el("tr");
      tr.append(el("td", "vote-rank", String(index + 1)));
      const title = el("td");
      title.append(el("span", "vote-project", project.name || "Dự án chưa đặt tên"));
      const topic = topics.get(project.topicId);
      if (topic) title.append(el("span", "vote-topic", topic));
      tr.append(title, el("td", "", classLabel(groupClass(project))), el("td", "", project.memberCount == null ? "—" : String(project.memberCount)), el("td", "vote-count", votes.toLocaleString("vi-VN")));
      const share = el("td", "vote-share");
      const track = el("span", "vote-share-track");
      const fill = el("i");
      fill.style.width = pct(votes, totalVotes);
      track.append(fill);
      share.append(track, el("small", "muted", pct(votes, totalVotes)));
      tr.append(share);
      return tr;
    }));
  }

  async function refresh() {
    $("voteErr").textContent = "";
    $("voteRefresh").disabled = true;
    $("voteRankMeta").textContent = "Đang tải kết quả…";
    try {
      const result = await getVotingResults();
      if (stopped) return;
      lastResult = result;
      render(result);
    } catch (error) {
      console.error(error);
      $("voteRankMeta").textContent = "";
      $("voteErr").textContent = error.code === "permission-denied" ? "Bạn không có quyền xem kết quả bình chọn." : `Không tải được kết quả: ${error.message}`;
    } finally {
      $("voteRefresh").disabled = false;
    }
  }

  async function loadConfig() {
    try {
      const config = await readDocument("voteConfig/config") || {};
      $("voteEnabled").checked = config.enabled === true;
      $("voteStartAt").value = toLocalInput(msOf(config.startAt) || null);
      $("voteEndAt").value = toLocalInput(msOf(config.endAt) || null);
      setStatus(config);
    } catch (error) {
      $("voteConfigErr").textContent = `Không tải được cài đặt: ${error.message}`;
    }
  }

  const onRefresh = () => refresh();
  const showVoteTab = tab => {
    voteTabs.forEach(button => {
      const selected = button.dataset.voteTab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.setAttribute("aria-pressed", String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    $("voteResultsPanel").hidden = tab !== "results";
    $("voteConfigPanel").hidden = tab !== "config";
  };
  const onVoteTabClick = event => {
    const button = event.target.closest("[data-vote-tab]");
    if (button) showVoteTab(button.dataset.voteTab);
  };
  const onVoteTabKeydown = event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const current = voteTabs.indexOf(event.target.closest("[data-vote-tab]"));
    if (current < 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? voteTabs.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + voteTabs.length) % voteTabs.length;
    voteTabs[next].focus();
    showVoteTab(voteTabs[next].dataset.voteTab);
  };
  const onConfigSubmit = async event => {
    event.preventDefault();
    $("voteConfigErr").textContent = "";
    const startAt = fromLocalInput($("voteStartAt").value);
    const endAt = fromLocalInput($("voteEndAt").value);
    if (startAt === null || endAt === null) {
      $("voteConfigErr").textContent = "Hãy đặt cả giờ bắt đầu và giờ kết thúc.";
      return;
    }
    if (startAt !== null && endAt !== null && endAt <= startAt) {
      $("voteConfigErr").textContent = "Giờ kết thúc phải sau giờ bắt đầu.";
      return;
    }
    const config = { enabled: $("voteEnabled").checked, startAt, endAt };
    const button = $("voteConfigSave");
    button.disabled = true;
    try {
      await saveDocument("voteConfig/config", config);
      setStatus(config);
      $("voteTimeHint").textContent = "Đã lưu cài đặt bình chọn.";
    } catch (error) {
      $("voteConfigErr").textContent = error.code === "permission-denied" ? "Bạn không có quyền thay đổi cài đặt." : `Không lưu được cài đặt: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  };
  $("voteTabs").addEventListener("click", onVoteTabClick);
  $("voteTabs").addEventListener("keydown", onVoteTabKeydown);
  showVoteTab("results");
  $("voteRefresh").addEventListener("click", onRefresh);
  $("voteConfigForm").addEventListener("submit", onConfigSubmit);

  loadConfig();
  refresh();
  const poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  return () => {
    stopped = true;
    clearInterval(poll);
    stopTopics();
    $("voteTabs").removeEventListener("click", onVoteTabClick);
    $("voteTabs").removeEventListener("keydown", onVoteTabKeydown);
    $("voteRefresh").removeEventListener("click", onRefresh);
    $("voteConfigForm").removeEventListener("submit", onConfigSubmit);
  };
}
