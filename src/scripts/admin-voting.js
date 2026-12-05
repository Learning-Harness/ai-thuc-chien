import { getCourseSurveyResults, getVotingResults, readDocument, saveDocument, watchCollection } from "../lib/firebase.js";
import { fromLocalInput, toLocalInput } from "../lib/deadlines.js";
import { groupClass } from "../lib/groups.js";
import { downloadXlsx } from "../lib/xlsx.js";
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
    .vote-tabs { display:flex; flex-wrap:nowrap; gap:6px; margin:0 0 18px; padding:0 0 6px; overflow-x:auto; overflow-y:hidden; overscroll-behavior-x:contain; scrollbar-width:thin; }
    .vote-tabs .seg-btn { flex:none; min-height:36px; padding:7px 12px; white-space:nowrap; }
    .vote-tab-panel[hidden] { display: none; }
    #pBinhChon, #pBinhChon .vote-tab-panel { width:100%; max-width:none; min-width:0; }
    .vote-round-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px 12px; margin:-10px 0 16px; }
    .vote-round-row .seg { margin:0; }
    .vote-config { padding: 22px; margin: 0; }
    .vote-config-head,.vote-table-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; }
    .vote-config h2,.vote-table-head h2 { margin:0 0 4px; font-size:1.1rem; }
    .vote-config-head { margin-bottom:18px; }
    .vote-config .cfg-toggle { display:flex; align-items:center; gap:12px; padding:12px 14px; background:#FFF7F1; border-radius:14px; cursor:pointer; }
    .vote-leaderboard-toggle { margin-top:10px; }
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
    .vote-final-config { width:100%; max-width:none; }
    .vote-final-pick-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:22px 0 10px; }
    .vote-final-pick-head h3 { margin:0 0 3px; font-size:1rem; }
    .vote-final-pick-head .muted { font-size:.86rem; }
    .vote-final-count { flex:none; padding:6px 11px; border-radius:999px; background:var(--orange-soft); color:var(--orange-deep); font-weight:700; font-size:.82rem; }
    .vote-final-class-filters { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 12px; }
    .vote-finalist-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,270px),1fr)); gap:10px; }
    .vote-finalist-card { display:flex; align-items:flex-start; gap:11px; min-width:0; padding:13px 14px; border:1px solid var(--line); border-radius:14px; background:#fff; cursor:pointer; transition:border-color .15s,background .15s,box-shadow .15s; }
    .vote-finalist-card:has(input:checked) { border-color:var(--orange); background:#FFF8F2; box-shadow:0 0 0 2px rgba(243,112,33,.08); }
    .vote-finalist-card input { flex:none; width:18px; height:18px; margin:2px 0 0; accent-color:var(--orange); }
    .vote-finalist-copy { display:grid; min-width:0; gap:3px; }
    .vote-finalist-name { overflow-wrap:anywhere; font-weight:700; line-height:1.3; }
    .vote-finalist-meta,.vote-finalist-topic { color:var(--muted); font-size:.8rem; }
    .vote-finalist-topic { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .vote-final-empty { grid-column:1/-1; padding:22px; border:1px dashed var(--line); border-radius:14px; color:var(--muted); text-align:center; }
    .vote-survey-report { width:100%; max-width:none; padding:22px; }
    .vote-survey-report-head { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; margin-bottom:18px; }
    .vote-survey-report-head h2 { margin:0 0 5px; font-size:1.2rem; }
    .vote-survey-report-head .muted { max-width:620px; font-size:.88rem; }
    .vote-survey-report-actions { display:flex; align-items:center; flex-wrap:wrap; justify-content:flex-end; gap:8px; }
    .vote-survey-averages { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
    .vote-survey-score { min-width:0; padding:16px; border:1px solid var(--line); border-radius:16px; background:#fff; }
    .vote-survey-score-head { display:flex; align-items:baseline; justify-content:space-between; gap:10px; margin-bottom:12px; }
    .vote-survey-score-head span { font-weight:650; }
    .vote-survey-score-head strong { white-space:nowrap; color:var(--orange-deep); font-size:1.2rem; }
    .vote-survey-score-head small { color:var(--muted); font-size:.78rem; font-weight:500; }
    .vote-survey-distribution { display:grid; gap:6px; }
    .vote-survey-dist-row { display:grid; grid-template-columns:16px minmax(40px,1fr) 30px; align-items:center; gap:8px; color:var(--muted); font-size:.76rem; }
    .vote-survey-dist-track { height:7px; overflow:hidden; border-radius:99px; background:#F1ECE6; }
    .vote-survey-dist-track i { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg,#F6B27A,var(--orange)); }
    .vote-survey-dist-count { text-align:right; font-variant-numeric:tabular-nums; }
    .vote-survey-comments { margin-top:24px; }
    .vote-survey-comments h3 { margin:0 0 4px; font-size:1rem; }
    .vote-survey-comments .vote-table-head { margin-bottom:10px; }
    .vote-survey-comment-list { display:grid; gap:8px; margin:0; padding:0; list-style:none; }
    .vote-survey-comment-list li { padding:12px 14px; border:1px solid var(--line); border-radius:12px; background:#FFFCF9; white-space:pre-wrap; overflow-wrap:anywhere; }
    .vote-survey-response-field + .vote-survey-response-field { margin-top:8px; }
    .vote-survey-response-field strong { color:var(--ink); }
    .vote-survey-empty { padding:20px; border:1px dashed var(--line); border-radius:14px; color:var(--muted); text-align:center; }
    @media(max-width:650px) { .vote-tabs .seg-btn { min-height:36px; padding:7px 11px; } .vote-filter-bar { align-items:flex-start; flex-direction:column; gap:4px; } .vote-config { padding:17px 14px; } .vote-config-head { flex-direction:column; } .vote-stats { grid-template-columns:1fr 1fr; gap:8px; } .vote-stat { padding:13px; } .vote-stat strong { font-size:1.3rem; } .vote-time-grid { grid-template-columns:1fr; } .vote-table-head { align-items:flex-end; } .vote-final-pick-head { align-items:flex-start; } .vote-survey-report { padding:16px 14px; } .vote-survey-report-head { flex-direction:column; } .vote-survey-report-actions { justify-content:flex-start; } .vote-survey-averages { grid-template-columns:1fr; gap:8px; } .vote-survey-score { padding:13px; } }
  `;
  document.head.append(style);
}

export function startAdminVoting() {
  addStyles();
  let topics = new Map(), groups = [], classFilter = "all", finalClassFilter = "all", currentResultRound = "preliminary", finalGroupIds = new Set(), currentConfig = {};
  let stopped = false;
  const voteTabs = [...document.querySelectorAll("#voteTabs [data-vote-tab]")];
  const stopTopics = watchCollection("topics", rows => {
    topics = new Map(rows.map(topic => [topic.id, topic.name || ""]));
    if (lastResult) render(lastResult);
    renderFinalistPicker();
  }, error => { $("voteErr").textContent = `Không tải được tên đề tài: ${error.message}`; });
  const stopGroups = watchCollection("groups", rows => {
    groups = rows;
    const validIds = new Set(groups.map(group => group.id));
    finalGroupIds = new Set([...finalGroupIds].filter(id => validIds.has(id)));
    renderFinalistPicker();
  }, error => { $("voteFinalErr").textContent = `Không tải được danh sách nhóm: ${error.message}`; });
  let lastResult = null;
  let surveyResults = null, surveyLoaded = false, surveyLoading = false;
  const surveyQuestions = [
    { key: "content", label: "Nội dung khóa học" },
    { key: "teaching", label: "Giảng dạy và hướng dẫn" },
    { key: "practice", label: "Thực hành và dự án" },
    { key: "overall", label: "Trải nghiệm chung" },
  ];
  const surveyTextQuestions = [
    { key: "mostUseful", label: "Nội dung hữu ích nhất" },
    { key: "improvement", label: "Đề xuất cải thiện" },
    { key: "comment", label: "Góp ý thêm" },
  ];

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
  const setFinalStatus = config => {
    const now = Date.now(), start = msOf(config?.startAt), end = msOf(config?.endAt);
    let text = "Đang tắt", kind = "";
    if (config?.enabled) {
      if (!start || !end) text = "Thiếu lịch";
      else if (now < start) text = "Sắp mở";
      else if (now >= end) text = "Đã kết thúc";
      else { text = "Đang mở"; kind = "open"; }
    }
    $("voteFinalStatus").textContent = text;
    $("voteFinalStatus").dataset.s = kind;
  };

  const renderStats = result => {
    const projects = Array.isArray(result?.projects) ? result.projects : [];
    const totalVotes = Number(result?.totalVotes ?? projects.reduce((sum, project) => sum + Number(project.votes || 0), 0));
    $("voteStats").replaceChildren(
      stat(`Lượt bình chọn · ${currentResultRound === "final" ? "chung kết" : "sơ loại"}`, totalVotes.toLocaleString("vi-VN")),
      stat("Dự án tham gia", projects.length.toLocaleString("vi-VN"))
    );
    $("voteSummary").textContent = `${currentResultRound === "final" ? "Chung kết" : "Sơ loại"} · ${projects.length} nhóm · ${totalVotes} lượt bình chọn`;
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

  const renderRoundFilters = () => {
    $("voteRoundFilters").replaceChildren(...[
      ["preliminary", "Sơ loại"], ["final", "Chung kết"],
    ].map(([id, label]) => {
      const button = el("button", "seg-btn", label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(currentResultRound === id));
      button.addEventListener("click", () => {
        if (currentResultRound === id) return;
        currentResultRound = id;
        lastResult = null;
        void refresh();
      });
      return button;
    }));
  };

  const renderFinalistPicker = () => {
    if (!$("voteFinalistGrid")) return;
    const choices = [
      { id: "all", label: "Tất cả", count: groups.length },
      ...Object.entries(CLASSES).map(([id, cls]) => ({ id, label: cls.short, count: groups.filter(group => groupClass(group) === id).length })),
    ];
    $("voteFinalClassFilters").replaceChildren(...choices.map(choice => {
      const button = el("button", "seg-btn", choice.label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(finalClassFilter === choice.id));
      button.append(el("span", "seg-n", String(choice.count)));
      button.addEventListener("click", () => { finalClassFilter = choice.id; renderFinalistPicker(); });
      return button;
    }));
    const filtered = groups.filter(group => finalClassFilter === "all" || groupClass(group) === finalClassFilter)
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "vi", { numeric: true }));
    $("voteFinalistCount").textContent = `${finalGroupIds.size} nhóm đã chọn`;
    if (!filtered.length) {
      $("voteFinalistGrid").replaceChildren(el("p", "vote-final-empty", "Chưa có nhóm nào trong lớp này."));
      return;
    }
    $("voteFinalistGrid").replaceChildren(...filtered.map(group => {
      const label = el("label", "vote-finalist-card");
      const checkbox = Object.assign(el("input"), { type: "checkbox", checked: finalGroupIds.has(group.id) });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) finalGroupIds.add(group.id);
        else finalGroupIds.delete(group.id);
        $("voteFinalistCount").textContent = `${finalGroupIds.size} nhóm đã chọn`;
      });
      const copy = el("span", "vote-finalist-copy");
      copy.append(
        el("span", "vote-finalist-name", group.name || "Nhóm chưa đặt tên"),
        el("span", "vote-finalist-meta", `${classLabel(groupClass(group))} · ${Object.values(group.members || {}).filter(Boolean).length} thành viên`),
      );
      const topicName = topics.get(group.topicId);
      if (topicName) copy.append(el("span", "vote-finalist-topic", topicName));
      label.append(checkbox, copy);
      return label;
    }));
  };

  const renderSurveyResults = result => {
    const count = Number(result?.count || 0);
    const responses = Array.isArray(result?.responses) ? result.responses : [];
    $("voteSurveyCount").textContent = `${count.toLocaleString("vi-VN")} phản hồi`;
    $("voteSurveyExport").disabled = responses.length === 0;
    $("voteSurveyEmpty").hidden = count > 0;
    $("voteSurveyAverages").hidden = count === 0;
    $("voteSurveyAverages").replaceChildren(...(count ? surveyQuestions.map(question => {
      const rawScore = result?.averages?.[question.key];
      const score = rawScore == null || rawScore === "" ? NaN : Number(rawScore);
      const rawDistribution = result?.distributions?.[question.key];
      const distribution = Array.isArray(rawDistribution)
        ? rawDistribution.slice(0, 5).map(value => Number(value || 0))
        : [1, 2, 3, 4, 5].map(score => Number(rawDistribution?.[score] || 0));
      const card = el("article", "vote-survey-score");
      const head = el("div", "vote-survey-score-head");
      head.append(el("span", "", question.label));
      const average = el("strong", "");
      average.append(Number.isFinite(score) ? score.toFixed(1) : "—", el("small", "", " / 5"));
      head.append(average);
      const bars = el("div", "vote-survey-distribution");
      bars.setAttribute("aria-label", `Phân bố điểm cho ${question.label}`);
      distribution.forEach((value, index) => {
        const row = el("div", "vote-survey-dist-row");
        row.append(el("span", "", String(index + 1)));
        const track = el("span", "vote-survey-dist-track");
        const fill = el("i");
        fill.style.width = `${count ? Math.max(0, Math.min(100, value * 100 / count)) : 0}%`;
        track.append(fill);
        const amount = el("span", "vote-survey-dist-count", String(value));
        amount.setAttribute("aria-label", `Điểm ${index + 1}: ${value} phản hồi`);
        row.append(track, amount);
        bars.append(row);
      });
      card.append(head, bars);
      return card;
    }) : []));

    const textResponses = responses.map(response => ({
      values: surveyTextQuestions.map(question => ({ label: question.label, text: String(response?.[question.key] || "").trim() })).filter(item => item.text),
    })).filter(response => response.values.length);
    $("voteSurveyCommentMeta").textContent = `${textResponses.length.toLocaleString("vi-VN")} phản hồi có góp ý · màn hình ẩn danh, file Excel có tên, MSSV và email`;
    $("voteSurveyNoComments").hidden = textResponses.length > 0;
    $("voteSurveyComments").replaceChildren(...textResponses.map(response => {
      const item = el("li");
      response.values.forEach(value => {
        const row = el("p", "vote-survey-response-field");
        row.append(el("strong", "", `${value.label}: `), document.createTextNode(value.text));
        item.append(row);
      });
      return item;
    }));
  };

  const loadSurveyResults = async ({ force = false } = {}) => {
    if (surveyLoading || (surveyLoaded && !force)) return;
    surveyLoading = true;
    $("voteSurveyErr").textContent = "";
    $("voteSurveyRefresh").disabled = true;
    if (!surveyLoaded) $("voteSurveyCount").textContent = "Đang tải…";
    try {
      const result = await getCourseSurveyResults();
      if (stopped) return;
      surveyResults = result;
      surveyLoaded = true;
      renderSurveyResults(result);
    } catch (error) {
      console.error("Could not load course survey results", error);
      $("voteSurveyCount").textContent = "Chưa tải được";
      $("voteSurveyErr").textContent = error?.code === "permission-denied"
        ? "Bạn không có quyền xem kết quả khảo sát."
        : `Không tải được kết quả khảo sát: ${error?.message || "Lỗi không xác định."}`;
    } finally {
      surveyLoading = false;
      $("voteSurveyRefresh").disabled = false;
    }
  };

  const exportSurveyXlsx = () => {
    const responses = Array.isArray(surveyResults?.responses) ? surveyResults.responses : [];
    if (!responses.length) return;
    const submittedAt = response => {
      const milliseconds = Number(response?.submittedAt?.__ts ?? response?.submittedAt ?? 0);
      return Number.isFinite(milliseconds) && milliseconds > 0
        ? new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(new Date(milliseconds))
        : "";
    };
    const ordered = [...responses].sort((a, b) => Number(b?.submittedAt?.__ts ?? b?.submittedAt ?? 0) - Number(a?.submittedAt?.__ts ?? a?.submittedAt ?? 0));
    const now = new Date();
    const today = `${String(now.getDate()).padStart(2, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${now.getFullYear()}`;
    const columns = [
      { label: "STT", width: 7, center: true },
      { label: "Họ tên", width: 25 },
      { label: "MSSV", width: 16, center: true },
      { label: "Email", width: 34 },
      ...surveyQuestions.map(question => ({ label: question.label, width: 20, center: true })),
      ...surveyTextQuestions.map(question => ({ label: question.label, width: question.key === "improvement" ? 42 : 36 })),
      { label: "Gửi lúc", width: 20, center: true },
    ];
    const rows = ordered.map((response, index) => [
      index + 1,
      response?.name || "",
      response?.studentId || "",
      response?.email || "",
      ...surveyQuestions.map(question => response?.ratings?.[question.key] ?? ""),
      ...surveyTextQuestions.map(question => response?.[question.key] || ""),
      submittedAt(response),
    ]);
    downloadXlsx(`Phản hồi khảo sát Learn Harness (${today})`, [{
      name: "Phản hồi",
      title: "KHẢO SÁT KHÓA HỌC · LEARN HARNESS",
      info: [["Số phản hồi", rows.length], ["Dữ liệu gồm", "Tên, MSSV, email, đánh giá và góp ý"], ["Xuất lúc", new Date().toLocaleString("vi-VN")]],
      columns,
      rows,
    }]);
  };

  function render(result) {
    const projects = [...(Array.isArray(result?.projects) ? result.projects : [])]
      .sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0) || String(a.name || "").localeCompare(String(b.name || ""), "vi"));
    const totalVotes = Number(result?.totalVotes ?? projects.reduce((sum, project) => sum + Number(project.votes || 0), 0));
    renderStats({ ...result, projects, totalVotes });
    renderRoundFilters();
    renderClassFilters(projects);
    const visibleProjects = classFilter === "all" ? projects : projects.filter(project => groupClass(project) === classFilter);
    const scope = classFilter === "all" ? "" : ` thuộc lớp ${classLabel(classFilter)}`;
    const roundName = currentResultRound === "final" ? "chung kết" : "sơ loại";
    $("voteRankMeta").textContent = visibleProjects.length ? `${visibleProjects.length} nhóm${scope} · xếp theo lượt bình chọn vòng ${roundName}` : `Chưa có nhóm${scope} trong vòng ${roundName}.`;
    $("voteEmpty").textContent = classFilter === "all" ? `Chưa có nhóm trong danh sách ${roundName}.` : `Không có nhóm thuộc lớp ${classLabel(classFilter)} trong vòng ${roundName}.`;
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
      const result = await getVotingResults(currentResultRound);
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
      currentConfig = config;
      $("voteEnabled").checked = config.enabled === true;
      $("voteLeaderboardEnabled").checked = config.leaderboardEnabled === true;
      $("voteStartAt").value = toLocalInput(msOf(config.startAt) || null);
      $("voteEndAt").value = toLocalInput(msOf(config.endAt) || null);
      const final = config.final || {};
      $("voteFinalEnabled").checked = final.enabled === true;
      $("voteFinalStartAt").value = toLocalInput(msOf(final.startAt) || null);
      $("voteFinalEndAt").value = toLocalInput(msOf(final.endAt) || null);
      finalGroupIds = new Set(Array.isArray(final.groupIds) ? final.groupIds : []);
      setStatus(config);
      setFinalStatus(final);
      renderFinalistPicker();
    } catch (error) {
      $("voteConfigErr").textContent = `Không tải được cài đặt: ${error.message}`;
      $("voteFinalErr").textContent = `Không tải được cài đặt chung kết: ${error.message}`;
    }
  }

  const onRefresh = () => refresh();
  const onSurveyRefresh = () => loadSurveyResults({ force: true });
  const showVoteTab = tab => {
    voteTabs.forEach(button => {
      const selected = button.dataset.voteTab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.setAttribute("aria-pressed", String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    $("voteResultsPanel").hidden = tab !== "results";
    $("voteConfigPanel").hidden = tab !== "config";
    $("voteFinalPanel").hidden = tab !== "final";
    $("voteSurveyPanel").hidden = tab !== "survey";
    if (tab === "survey" && !surveyLoaded) void loadSurveyResults();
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
    const config = { ...currentConfig, enabled: $("voteEnabled").checked, leaderboardEnabled: $("voteLeaderboardEnabled").checked, startAt, endAt };
    const button = $("voteConfigSave");
    button.disabled = true;
    try {
      await saveDocument("voteConfig/config", config);
      currentConfig = config;
      setStatus(config);
      $("voteTimeHint").textContent = "Đã lưu cài đặt bình chọn.";
    } catch (error) {
      $("voteConfigErr").textContent = error.code === "permission-denied" ? "Bạn không có quyền thay đổi cài đặt." : `Không lưu được cài đặt: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  };
  const onFinalSubmit = async event => {
    event.preventDefault();
    $("voteFinalErr").textContent = "";
    const enabled = $("voteFinalEnabled").checked;
    const startAt = fromLocalInput($("voteFinalStartAt").value);
    const endAt = fromLocalInput($("voteFinalEndAt").value);
    if (enabled && finalGroupIds.size === 0) {
      $("voteFinalErr").textContent = "Hãy chọn ít nhất một nhóm vào vòng chung kết.";
      return;
    }
    if (enabled && (startAt === null || endAt === null)) {
      $("voteFinalErr").textContent = "Hãy đặt giờ bắt đầu và kết thúc chung kết.";
      return;
    }
    if (enabled && endAt <= startAt) {
      $("voteFinalErr").textContent = "Giờ kết thúc phải sau giờ bắt đầu.";
      return;
    }
    const final = { ...(currentConfig.final || {}), enabled, startAt, endAt, groupIds: [...finalGroupIds] };
    const next = { ...currentConfig, final };
    const button = $("voteFinalSave");
    button.disabled = true;
    try {
      await saveDocument("voteConfig/config", next);
      currentConfig = next;
      setFinalStatus(final);
      $("voteFinalErr").textContent = "Đã lưu danh sách nhóm và lịch chung kết.";
      if (currentResultRound === "final") { lastResult = null; await refresh(); }
    } catch (error) {
      $("voteFinalErr").textContent = error.code === "permission-denied" ? "Bạn không có quyền thay đổi vòng chung kết." : `Không lưu được vòng chung kết: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  };
  $("voteTabs").addEventListener("click", onVoteTabClick);
  $("voteTabs").addEventListener("keydown", onVoteTabKeydown);
  showVoteTab("results");
  $("voteRefresh").addEventListener("click", onRefresh);
  $("voteConfigForm").addEventListener("submit", onConfigSubmit);
  $("voteFinalForm").addEventListener("submit", onFinalSubmit);
  $("voteSurveyRefresh").addEventListener("click", onSurveyRefresh);
  $("voteSurveyExport").addEventListener("click", exportSurveyXlsx);

  loadConfig();
  refresh();
  const poll = setInterval(() => {
    if (document.hidden) return;
    setStatus(currentConfig);
    setFinalStatus(currentConfig.final);
    refresh();
    if (voteTabs.find(button => button.dataset.voteTab === "survey")?.getAttribute("aria-selected") === "true")
      void loadSurveyResults({ force: true });
  }, 15000);
  return () => {
    stopped = true;
    clearInterval(poll);
    stopTopics();
    stopGroups();
    $("voteTabs").removeEventListener("click", onVoteTabClick);
    $("voteTabs").removeEventListener("keydown", onVoteTabKeydown);
    $("voteRefresh").removeEventListener("click", onRefresh);
    $("voteConfigForm").removeEventListener("submit", onConfigSubmit);
    $("voteFinalForm").removeEventListener("submit", onFinalSubmit);
    $("voteSurveyRefresh").removeEventListener("click", onSurveyRefresh);
    $("voteSurveyExport").removeEventListener("click", exportSurveyXlsx);
  };
}
