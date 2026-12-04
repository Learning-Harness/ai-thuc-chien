// Tab bình chọn dự án trên /lich. Quyền ghi và giới hạn phiếu do backend kiểm tra.
import { watchCollection, getVotingState, getVotingLeaderboard, castProjectVote, clearProjectVote, submitCourseSurvey } from "../lib/firebase.js";
import { groupClass, groupMembers, topicLabel } from "../lib/groups.js";
import { CLASSES } from "./course.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

export function startStudentVoting(me) {
  if (!me?.email) return () => {};
  let groups = [], topics = [], state = null, busy = false, ended = false;
  let leaderboardData = null, leaderboardLoading = false;
  let groupError = "", topicError = "", refreshToken = 0;
  const stopGroups = watchCollection("groups", rows => { groups = rows; groupError = ""; render(); }, error => { groupError = error; render(); });
  const stopTopics = watchCollection("topics", rows => { topics = rows; topicError = ""; render(); }, error => { topicError = error; render(); });

  const topicOf = id => topics.find(topic => topic.id === id);
  const selectedGroup = () => groups.find(group => group.id === state?.votedGroupId);
  const publishLeaderboardAvailability = enabled => window.dispatchEvent(new CustomEvent("student-leaderboard-availability", { detail: { enabled } }));
  const renderLeaderboard = () => {
    const projects = [...(leaderboardData?.projects || [])]
      .sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0) || String(a.name || "").localeCompare(String(b.name || ""), "vi", { numeric: true }))
      .slice(0, 10);
    const round = leaderboardData?.round === "final" ? "final" : "preliminary";
    $("leaderboardRoundLabel").textContent = round === "final" ? "XẾP HẠNG · CHUNG KẾT" : "XẾP HẠNG · SƠ LOẠI";
    $("leaderboardDescription").textContent = round === "final"
      ? "Thứ hạng các nhóm vào chung kết theo tổng số phiếu đã nhận."
      : "Thứ hạng dự án theo tổng số phiếu đã nhận trong vòng sơ loại.";
    $("leaderboardState").textContent = leaderboardLoading && !leaderboardData
      ? "Đang tải bảng xếp hạng…"
      : `${round === "final" ? "Chung kết" : "Sơ loại"} · ${Number(leaderboardData?.totalVotes || 0).toLocaleString("vi-VN")} lượt bình chọn`;
    $("leaderboardRefresh").disabled = leaderboardLoading;
    $("leaderboardTableWrap").hidden = projects.length === 0;
    $("leaderboardEmpty").hidden = projects.length > 0 || leaderboardLoading;
    $("leaderboardRows").replaceChildren(...projects.map((project, index) => {
      const row = el("tr", index < 3 ? `leaderboard-row rank-${index + 1}` : "leaderboard-row");
      const rank = el("td", "leaderboard-rank", String(index + 1));
      const titleCell = el("td", "leaderboard-project-cell");
      titleCell.append(el("strong", "", project.name || "Nhóm chưa đặt tên"));
      const topic = topicOf(project.topicId);
      if (topic?.name) titleCell.append(el("small", "leaderboard-topic", topic.name));
      const classId = project.classId || groupClass(project);
      row.append(
        rank,
        titleCell,
        el("td", "", CLASSES[classId]?.short || classId || "—"),
        el("td", "", Number(project.memberCount || 0).toLocaleString("vi-VN")),
        el("td", "leaderboard-votes", Number(project.votes || 0).toLocaleString("vi-VN")),
      );
      return row;
    }));
  };
  const refreshLeaderboard = async () => {
    if (leaderboardLoading || state?.config?.leaderboardEnabled !== true) return;
    leaderboardLoading = true;
    $("leaderboardErr").textContent = "";
    renderLeaderboard();
    try {
      leaderboardData = await getVotingLeaderboard();
      if (ended) return;
      renderLeaderboard();
    } catch (error) {
      if (ended) return;
      console.error("Could not load voting leaderboard", error);
      $("leaderboardErr").textContent = error?.code === "failed-precondition"
        ? "Bảng xếp hạng hiện đã được tắt."
        : "Chưa tải được bảng xếp hạng. Vui lòng thử lại.";
    } finally {
      leaderboardLoading = false;
      if (!ended) renderLeaderboard();
    }
  };
  const roundName = () => state?.round === "final" ? "chung kết" : "sơ loại";
  const updateRoundHeader = () => {
    const final = state?.round === "final";
    $("voteRoundLabel").textContent = final ? "VÒNG CHUNG KẾT" : "VÒNG SƠ LOẠI";
    $("voteTitle").textContent = final ? "Bình chọn nhóm xuất sắc nhất" : "Bình chọn dự án bạn ấn tượng nhất";
    $("voteRoundDescription").textContent = final
      ? "Chọn một nhóm vào chung kết từ tất cả các lớp. Đây là phiếu riêng, không thay đổi lựa chọn ở vòng sơ loại."
      : "Hãy xem các đề tài và thành viên, rồi chọn dự án xứng đáng nhận giải.";
  };
  const statusText = () => {
    if (!state) return "Đang tải trạng thái bình chọn…";
    if (state.surveyRequired) return "Bạn có thể đổi lựa chọn; gửi khảo sát để hoàn tất";
    if (!state.open) {
      if (state.roundStatus === "upcoming") {
        const start = new Date(state.round === "final" ? state.config.final.startAt : state.config.startAt);
        return `${state.round === "final" ? "Chung kết" : "Bình chọn sơ loại"} mở lúc ${new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(start)}`;
      }
      return state.roundStatus === "ended" ? `Vòng ${roundName()} đã kết thúc` : `Vòng ${roundName()} hiện đang tắt`;
    }
    return state.votedGroupId ? `Đã bình chọn vòng ${roundName()} · ${selectedGroup()?.name || "Đã ghi nhận"}` : `Vòng ${roundName()} đang mở`;
  };
  const render = () => {
    if (ended) return;
    const stateEl = $("voteState"), list = $("voteProjects"), feedback = $("voteFeedback");
    if (!stateEl || !list || !feedback) return;
    stateEl.textContent = statusText();
    updateRoundHeader();
    stateEl.classList.toggle("is-open", !!state?.open);
    stateEl.classList.toggle("is-closed", !!state && !state.open);
    $("courseSurvey").hidden = !state?.surveyRequired;
    $("courseSurveyDone").hidden = !state?.surveyCompleted;
    $("courseSurveySubmit").disabled = busy;
    $("voteOwnNote").hidden = !state?.myGroupId;
    $("voteClear").hidden = !state?.votedGroupId;
    $("voteClear").disabled = busy || !state?.open || !!state?.surveyRequired;
    $("voteClearHint").hidden = !state?.votedGroupId || !!state?.open;

    const failure = groupError || topicError;
    if (failure) {
      $("voteFilterRow").hidden = true;
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", "Chưa tải được danh sách dự án. Vui lòng tải lại trang."));
      return;
    }
    if (!state) {
      $("voteFilterRow").hidden = true;
      list.setAttribute("aria-busy", "true");
      return;
    }
    if (state.round !== "final" && !CLASSES[state.classId]) {
      $("voteFilterRow").hidden = true;
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", "Bạn chưa được xếp lớp nên chưa thể bình chọn dự án."));
      return;
    }

    const ownGroups = new Set(state.myGroupIds || [state.myGroupId].filter(Boolean));
    const finalGroupIds = new Set(state.round === "final" ? state.finalGroupIds || [] : []);
    const projects = groups.filter(group => (state.round === "final" || groupClass(group) === state.classId) && !ownGroups.has(group.id)
      && (state.round !== "final" || finalGroupIds.has(group.id)))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "vi", { numeric: true }));
    $("voteFilterRow").hidden = false;
    $("voteFilterLabel").textContent = state.round === "final" ? "Các lớp vào chung kết" : "Chỉ hiển thị dự án lớp";
    $("voteClassName").textContent = state.round === "final"
      ? [...new Set(projects.map(group => CLASSES[groupClass(group)]?.short).filter(Boolean))].join(" · ") || "Chưa có nhóm phù hợp"
      : CLASSES[state.classId].short;
    $("voteProjectCount").textContent = `${projects.length} dự án`;
    if (!projects.length) {
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", state.round === "final"
        ? "Chưa có nhóm chung kết phù hợp để bình chọn."
        : `Lớp ${CLASSES[state.classId].short} chưa có dự án phù hợp để bình chọn.`));
      return;
    }

    list.setAttribute("aria-busy", "false");
    list.replaceChildren(...projects.map(group => {
      const chosen = group.id === state.votedGroupId;
      const card = el("article", `vote-card${chosen ? " is-selected" : ""}`);
      const top = el("div", "vote-card-top");
      const meta = el("span", "vote-project-label", "DỰ ÁN");
      const labels = el("div", "vote-card-labels");
      labels.append(meta, el("span", "vote-class-label", CLASSES[groupClass(group)]?.short || ""));
      if (chosen) top.append(labels, el("span", "vote-picked", "Đã chọn"));
      else top.append(labels);
      const title = el("h2", "vote-project-name", group.name || "Nhóm chưa đặt tên");
      const topic = topicOf(group.topicId);
      const topicLine = el("p", topic ? "vote-topic" : "vote-topic is-empty", topic ? topicLabel(topic) : "Chưa cập nhật đề tài");
      const membersHeading = el("h3", "vote-members-title", `Thành viên · ${groupMembers(group).length}`);
      const members = el("ul", "vote-members");
      groupMembers(group).forEach(member => members.append(el("li", "", member.name || "Thành viên")));
      const pick = el("button", chosen ? "btn btn-ghost vote-action is-picked" : "btn btn-primary vote-action",
        chosen ? "Đã bình chọn" : state.votedGroupId ? "Đổi lựa chọn" : state.round === "final" ? "Bình chọn nhóm này" : "Bình chọn dự án này");
      pick.type = "button";
      pick.disabled = busy || !state.open || chosen;
      pick.setAttribute("aria-label", chosen ? `Đã bình chọn cho ${group.name}` : `${state.votedGroupId ? "Đổi bình chọn sang" : "Bình chọn"} ${group.name}`);
      pick.addEventListener("click", () => submitVote(group.id, group.name));
      card.append(top, title, topicLine, membersHeading, members, pick);
      return card;
    }));
  };

  async function refreshState() {
    const token = ++refreshToken;
    try {
      const next = await getVotingState();
      if (ended || token !== refreshToken) return;
      state = next;
      const leaderboardEnabled = next.config?.leaderboardEnabled === true;
      publishLeaderboardAvailability(leaderboardEnabled);
      if (!leaderboardEnabled) leaderboardData = null;
      render();
      if (leaderboardEnabled && location.hash === "#xep-hang") void refreshLeaderboard();
    } catch (error) {
      if (ended || token !== refreshToken) return;
      console.error("Could not load voting state", error);
      $("voteState").textContent = "Chưa tải được trạng thái bình chọn";
      $("voteProjects").setAttribute("aria-busy", "false");
      $("voteProjects").replaceChildren(el("p", "vote-empty", "Có lỗi khi tải bình chọn. Vui lòng thử lại sau."));
    }
  }

  async function submitVote(groupId, groupName) {
    const target = groups.find(group => group.id === groupId);
    const finalRound = state?.round === "final";
    const ownGroups = new Set(state?.myGroupIds || [state?.myGroupId].filter(Boolean));
    if (busy || !state?.open || !target || (!finalRound && (!state?.classId || groupClass(target) !== state.classId)) || ownGroups.has(groupId)) return;
    busy = true;
    $("voteFeedback").textContent = "Đang lưu bình chọn…";
    render();
    try {
      await castProjectVote(groupId, state.round);
      $("voteFeedback").textContent = `Đã ghi nhận phiếu vòng ${roundName()} cho ${groupName}. Hoàn tất khảo sát ngắn bên dưới.`;
      await refreshState();
      if (state?.surveyRequired) {
        $("courseSurvey").scrollIntoView({ behavior: "smooth", block: "start" });
        $("courseSurveyTitle").focus({ preventScroll: true });
      }
    } catch (error) {
      console.error("Could not submit project vote", error);
      $("voteFeedback").textContent = error?.code === "failed-precondition"
        ? "Phiên bình chọn đã thay đổi hoặc lựa chọn không còn hợp lệ. Trạng thái mới nhất đã được tải lại."
        : error?.code === "permission-denied"
          ? "Bạn không có quyền gửi bình chọn. Trạng thái mới nhất đã được tải lại."
          : "Chưa gửi được bình chọn. Vui lòng thử lại.";
      await refreshState();
    } finally {
      busy = false;
      render();
    }
  }

  async function removeVote() {
    if (busy || state?.surveyRequired || !state?.open || !state?.votedGroupId) return;
    busy = true;
    $("voteFeedback").textContent = "Đang bỏ bình chọn…";
    render();
    try {
      await clearProjectVote(state.round);
      $("voteFeedback").textContent = `Đã bỏ phiếu vòng ${roundName()}. Bạn có thể chọn lại một nhóm phù hợp.`;
      await refreshState();
    } catch (error) {
      console.error("Could not clear project vote", error);
      $("voteFeedback").textContent = error?.code === "failed-precondition"
        ? "Không thể bỏ bình chọn vì phiên bình chọn đã đóng. Trạng thái mới nhất đã được tải lại."
        : "Chưa bỏ được bình chọn. Vui lòng thử lại.";
      await refreshState();
    } finally {
      busy = false;
      render();
    }
  }

  async function submitSurvey(event) {
    event.preventDefault();
    if (busy || !state?.surveyRequired) return;
    const form = $("courseSurveyForm"), errorEl = $("courseSurveyErr");
    errorEl.textContent = "";
    const names = ["content", "teaching", "practice", "overall"];
    const missing = names.filter(name => !form.querySelector(`[name="${name}"]:checked`));
    form.querySelectorAll(".course-survey-question").forEach(fieldset => fieldset.classList.remove("is-missing"));
    if (missing.length) {
      missing.forEach(name => form.querySelector(`[name="${name}"]`)?.closest(".course-survey-question")?.classList.add("is-missing"));
      errorEl.textContent = "Hãy chọn mức đánh giá cho cả 4 câu hỏi để gửi khảo sát.";
      form.querySelector(`[name="${missing[0]}"]`)?.focus();
      return;
    }
    const ratings = Object.fromEntries(names.map(name => [name, Number(form.querySelector(`[name="${name}"]:checked`).value)]));
    const mostUseful = form.elements.namedItem("mostUseful").value.trim();
    const improvement = form.elements.namedItem("improvement").value.trim();
    const comment = $("courseSurveyComment").value.trim();
    if (comment.length > 1200) {
      errorEl.textContent = "Góp ý tối đa 1.200 ký tự.";
      $("courseSurveyComment").focus();
      return;
    }

    busy = true;
    $("courseSurveySubmit").disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      await submitCourseSurvey({ ratings, mostUseful, improvement, comment });
      state = { ...state, surveyCompleted: true, surveyRequired: false };
      $("voteFeedback").textContent = "Cảm ơn bạn đã góp ý cho Learn Harness.";
      render();
      await refreshState();
    } catch (error) {
      console.error("Could not submit course survey", error);
      errorEl.textContent = error?.code === "invalid-argument"
        ? error.message || "Câu trả lời chưa hợp lệ. Vui lòng kiểm tra lại."
        : error?.code === "permission-denied"
          ? "Không thể xác nhận khảo sát cho tài khoản này. Vui lòng tải lại trang."
          : "Chưa gửi được khảo sát. Câu trả lời của bạn vẫn được giữ lại, hãy thử lại.";
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
      render();
    }
  }

  const poll = setInterval(() => { if (!document.hidden) refreshState(); }, 30000);
  const onLeaderboardTabClick = () => { void refreshLeaderboard(); };
  const onLeaderboardHashChange = () => { if (location.hash === "#xep-hang") void refreshLeaderboard(); };
  $("voteClear").addEventListener("click", removeVote);
  $("courseSurveyForm").addEventListener("submit", submitSurvey);
  $("courseSurveyForm").querySelectorAll('input[type="radio"]').forEach(input => input.addEventListener("change", () => input.closest(".course-survey-question")?.classList.remove("is-missing")));
  $("courseSurveyForm").querySelectorAll('[name="mostUseful"], [name="improvement"]').forEach(input => input.addEventListener("input", () => input.closest(".course-survey-comment")?.classList.remove("is-missing")));
  $("tabBtnXepHang").addEventListener("click", onLeaderboardTabClick);
  $("leaderboardRefresh").addEventListener("click", onLeaderboardTabClick);
  window.addEventListener("hashchange", onLeaderboardHashChange);
  refreshState();
  render();
  return () => {
    ended = true;
    clearInterval(poll);
    stopGroups();
    stopTopics();
    $("voteClear").removeEventListener("click", removeVote);
    $("courseSurveyForm").removeEventListener("submit", submitSurvey);
    $("tabBtnXepHang").removeEventListener("click", onLeaderboardTabClick);
    $("leaderboardRefresh").removeEventListener("click", onLeaderboardTabClick);
    window.removeEventListener("hashchange", onLeaderboardHashChange);
  };
}
