// Tab bình chọn dự án trên /lich. Quyền ghi và giới hạn phiếu do backend kiểm tra.
import { watchCollection, getVotingState, castProjectVote } from "../lib/firebase.js";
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
  let groups = [], topics = [], state = null, busy = false, ended = false, classFilter = "all";
  let groupError = "", topicError = "", refreshToken = 0;
  const stopGroups = watchCollection("groups", rows => { groups = rows; groupError = ""; render(); }, error => { groupError = error; render(); });
  const stopTopics = watchCollection("topics", rows => { topics = rows; topicError = ""; render(); }, error => { topicError = error; render(); });

  const topicOf = id => topics.find(topic => topic.id === id);
  const selectedGroup = () => groups.find(group => group.id === state?.votedGroupId);
  const renderClassFilters = projects => {
    const choices = [
      { id: "all", label: "Tất cả" },
      ...Object.entries(CLASSES).map(([id, cls]) => ({ id, label: cls.short })),
    ];
    $("voteClassFilters").replaceChildren(...choices.map(choice => {
      const count = choice.id === "all" ? projects.length : projects.filter(group => groupClass(group) === choice.id).length;
      const button = el("button", "vote-filter", choice.label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(classFilter === choice.id));
      button.append(el("span", "vote-filter-count", String(count)));
      button.addEventListener("click", () => { classFilter = choice.id; render(); });
      return button;
    }));
  };
  const statusText = () => {
    if (!state) return "Đang tải trạng thái bình chọn…";
    if (!state.open) return "Bình chọn hiện đang đóng";
    return state.votedGroupId ? `Bạn đã bình chọn · ${selectedGroup()?.name || "Đã ghi nhận"}` : "Bình chọn đang mở";
  };
  const render = () => {
    if (ended) return;
    const stateEl = $("voteState"), list = $("voteProjects"), feedback = $("voteFeedback");
    if (!stateEl || !list || !feedback) return;
    stateEl.textContent = statusText();
    stateEl.classList.toggle("is-open", !!state?.open);
    stateEl.classList.toggle("is-closed", !!state && !state.open);
    $("voteOwnNote").hidden = !state?.myGroupId;

    const failure = groupError || topicError;
    if (failure) {
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", "Chưa tải được danh sách dự án. Vui lòng tải lại trang."));
      return;
    }
    if (!state) {
      list.setAttribute("aria-busy", "true");
      return;
    }

    const ownGroups = new Set(state.myGroupIds || [state.myGroupId].filter(Boolean));
    const projects = groups.filter(group => !ownGroups.has(group.id))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "vi", { numeric: true }));
    $("voteFilterRow").hidden = projects.length === 0;
    renderClassFilters(projects);
    const visibleProjects = classFilter === "all" ? projects : projects.filter(group => groupClass(group) === classFilter);
    if (!projects.length) {
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", "Chưa có dự án phù hợp để bình chọn."));
      return;
    }
    if (!visibleProjects.length) {
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(el("p", "vote-empty", `Lớp ${CLASSES[classFilter]?.short || "này"} hiện chưa có dự án để bình chọn.`));
      return;
    }

    list.setAttribute("aria-busy", "false");
    list.replaceChildren(...visibleProjects.map(group => {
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
        chosen ? "Đã bình chọn" : state.votedGroupId ? "Đổi bình chọn" : "Bình chọn dự án này");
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
      render();
    } catch (error) {
      if (ended || token !== refreshToken) return;
      console.error("Could not load voting state", error);
      $("voteState").textContent = "Chưa tải được trạng thái bình chọn";
      $("voteProjects").setAttribute("aria-busy", "false");
      $("voteProjects").replaceChildren(el("p", "vote-empty", "Có lỗi khi tải bình chọn. Vui lòng thử lại sau."));
    }
  }

  async function submitVote(groupId, groupName) {
    if (busy || !state?.open || groupId === state.myGroupId) return;
    busy = true;
    $("voteFeedback").textContent = "Đang lưu bình chọn…";
    render();
    try {
      await castProjectVote(groupId);
      $("voteFeedback").textContent = `Đã ghi nhận bình chọn cho ${groupName}.`;
      await refreshState();
    } catch (error) {
      console.error("Could not submit project vote", error);
      $("voteFeedback").textContent = error?.code === "permission-denied"
        ? "Bình chọn đã đóng hoặc không thể ghi nhận lựa chọn này. Trạng thái mới nhất đã được tải lại."
        : "Chưa gửi được bình chọn. Vui lòng thử lại.";
      await refreshState();
    } finally {
      busy = false;
      render();
    }
  }

  const poll = setInterval(() => { if (!document.hidden) refreshState(); }, 30000);
  refreshState();
  render();
  return () => {
    ended = true;
    clearInterval(poll);
    stopGroups();
    stopTopics();
  };
}
