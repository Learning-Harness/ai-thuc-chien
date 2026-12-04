import {
  demoSignInAvailable,
  getVotingState,
  onUserChange,
  signInWithDemoRole,
  signInWithGoogle,
  submitCourseSurvey,
} from "./lib/firebase.js";

const $ = id => document.getElementById(id);
let currentUser = null;
let busy = false;

const setVisible = (id, visible) => { $(id).hidden = !visible; };

function showError(id, message = "") {
  $(id).textContent = message;
}

function showSurveyState(state) {
  setVisible("surveyLoading", false);
  setVisible("surveyLogin", false);
  setVisible("surveyContent", true);
  for (const id of ["surveyFormPanel", "surveyDone", "surveyNeedsVote", "surveyDenied"]) setVisible(id, false);

  if (state.surveyCompleted) {
    setVisible("surveyDone", true);
  } else if (state.surveyRequired) {
    setVisible("surveyFormPanel", true);
    $("surveyAccount").textContent = `Đang đăng nhập: ${currentUser?.email || "tài khoản sinh viên"}`;
    $("courseSurveyTitle").focus({ preventScroll: true });
  } else {
    setVisible("surveyNeedsVote", true);
  }
}

async function loadSurveyState() {
  setVisible("surveyLoading", true);
  setVisible("surveyLogin", false);
  setVisible("surveyContent", false);
  try {
    const state = await getVotingState();
    showSurveyState(state);
  } catch (error) {
    console.error("Could not load course survey access", error);
    setVisible("surveyLoading", false);
    setVisible("surveyLogin", false);
    setVisible("surveyContent", true);
    for (const id of ["surveyFormPanel", "surveyDone", "surveyNeedsVote"]) setVisible(id, false);
    setVisible("surveyDenied", true);
    showError("surveyError", error?.code === "permission-denied"
      ? "Tài khoản này chưa được phép tham gia bình chọn. Hãy đăng nhập bằng tài khoản sinh viên đã dùng để bình chọn."
      : "Chưa tải được trạng thái khảo sát. Vui lòng thử tải lại trang.");
  }
}

onUserChange(user => {
  currentUser = user;
  showError("surveyLoginErr");
  showError("surveyError");
  if (!user) {
    setVisible("surveyLoading", false);
    setVisible("surveyContent", false);
    setVisible("surveyLogin", true);
    setVisible("surveyDemoLogin", demoSignInAvailable);
    return;
  }
  void loadSurveyState();
});

$("surveySignIn").addEventListener("click", async () => {
  showError("surveyLoginErr");
  try { await signInWithGoogle(); }
  catch (error) {
    console.error("Could not sign in for course survey", error);
    showError("surveyLoginErr", error?.code === "auth/popup-closed-by-user"
      ? "Cửa sổ đăng nhập đã đóng trước khi hoàn tất."
      : "Không đăng nhập được. Vui lòng thử lại.");
  }
});

$("surveyDemoStudent").addEventListener("click", async () => {
  showError("surveyLoginErr");
  try { await signInWithDemoRole("student"); }
  catch (error) {
    console.error("Could not sign in with demo student", error);
    showError("surveyLoginErr", "Không đăng nhập được tài khoản demo. Vui lòng thử lại.");
  }
});

$("surveySwitchAccount").addEventListener("click", async () => {
  try { await signInWithGoogle(); }
  catch (error) {
    console.error("Could not switch survey account", error);
    showError("surveyError", "Không đổi được tài khoản. Vui lòng thử lại.");
  }
});

$("courseSurveyForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  showError("courseSurveyErr");
  const form = event.currentTarget;
  const names = ["content", "teaching", "practice", "overall"];
  const missing = names.map(name => form.querySelector(`[name="${name}"]`))
    .map(input => input.closest(".course-survey-question"))
    .find(question => !question.querySelector("input:checked"));
  document.querySelectorAll(".course-survey-question").forEach(question => question.classList.remove("is-missing"));
  if (missing) {
    missing.classList.add("is-missing");
    missing.querySelector("input")?.focus();
    showError("courseSurveyErr", "Vui lòng chấm đủ 4 tiêu chí trước khi gửi.");
    return;
  }

  const ratings = Object.fromEntries(names.map(name => [name, Number(form.querySelector(`[name="${name}"]:checked`).value)]));
  const payload = {
    ratings,
    mostUseful: form.elements.mostUseful.value.trim(),
    improvement: form.elements.improvement.value.trim(),
    comment: form.elements.comment.value.trim(),
  };
  busy = true;
  const button = $("courseSurveySubmit");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await submitCourseSurvey(payload);
    setVisible("surveyFormPanel", false);
    setVisible("surveyDone", true);
    $("surveyDone").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (error) {
    console.error("Could not submit course survey", error);
    showError("courseSurveyErr", error?.code === "permission-denied"
      ? "Phiếu chưa được chấp nhận. Hãy xác nhận bạn đã bình chọn bằng tài khoản này rồi thử lại."
      : error?.code === "invalid-argument"
        ? "Vui lòng kiểm tra lại các câu trả lời và thử lại."
        : "Chưa gửi được khảo sát. Câu trả lời vẫn còn trên trang; vui lòng thử lại.");
  } finally {
    busy = false;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
});
