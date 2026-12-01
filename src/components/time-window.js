// Hai ô giờ Việt Nam "Bắt đầu" / "Kết thúc" cho một khung thời gian { start, end } (ms; trống = không giới hạn phía đó),
// dùng trong các dialog cấu hình của admin (tạo nhóm, đổi lớp). Dòng dưới tóm tắt trạng thái theo giá trị đang nhập.
import { toLocalInput, fromLocalInput, windowSummary } from "../lib/deadlines.js";

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

// name: tiền tố name của hai ô (vd. "group" → group-start, group-end); toggle: công tắc "cho phép" đi kèm (tắt thì dòng tóm tắt
// báo đang khoá). Trả { node, set(window), read() → { start, end } | { error } }
export function timeWindowFields(name, toggle = null) {
  const node = el("div", "tw");
  const field = (key, label) => {
    const box = el("label", "tw-field");
    const input = Object.assign(el("input"), { type: "datetime-local", name: `${name}-${key}` });
    const clear = el("button", "tw-clear", "Xoá");
    clear.type = "button";
    clear.setAttribute("aria-label", `Xoá giờ ${label.toLowerCase()}`);
    clear.addEventListener("click", () => { input.value = ""; sync(); });
    const row = el("span", "tw-input");
    row.append(input, clear);
    box.append(el("span", "tw-label", label), row);
    input.addEventListener("input", () => sync());
    return { box, input, clear };
  };
  const start = field("start", "Bắt đầu"), end = field("end", "Kết thúc");
  const status = el("p", "tw-status");
  const grid = el("div", "tw-grid");
  grid.append(start.box, end.box);
  node.append(grid, status);
  const read = () => {
    const s = fromLocalInput(start.input.value), e = fromLocalInput(end.input.value);
    if (s !== null && e !== null && e <= s) return { error: "Giờ kết thúc phải sau giờ bắt đầu." };
    return { start: s, end: e };
  };
  function sync() {
    start.clear.hidden = !start.input.value;
    end.clear.hidden = !end.input.value;
    const w = read();
    status.classList.toggle("is-err", !!w.error);
    const now = toggle && !toggle.checked ? "đang khoá (công tắc đang tắt)" : windowSummary(w);
    status.textContent = w.error || `Sinh viên: ${now}. Để trống là không giới hạn phía đó; giờ Việt Nam.`;
  }
  toggle?.addEventListener("change", sync);
  const set = w => { start.input.value = toLocalInput(w.start); end.input.value = toLocalInput(w.end); sync(); };
  return { node, set, read };
}
