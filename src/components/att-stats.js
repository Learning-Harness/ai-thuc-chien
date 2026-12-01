// Thống kê điểm danh (trang admin): thanh trạng thái xếp chồng, ô số liệu, biểu đồ cột tỉ lệ theo buổi.
// Màu trạng thái giữ khớp lịch của sinh viên; "chưa điểm danh" là xám có sọc (trạng thái trung tính, không chỉ dựa vào màu).
// Mọi màu luôn đi kèm nhãn chữ + số; mỗi đoạn / cột có tooltip khi rê chuột hoặc focus bằng bàn phím.

export const STATUSES = [
  { key: "present", label: "Có mặt" },
  { key: "excused", label: "Ngoại lệ" },
  { key: "rejected", label: "Bị từ chối" },
  { key: "missing", label: "Chưa điểm danh" },
];
// Màu hai lớp (đã kiểm tra tương phản và mù màu với validate_palette.js của skill dataviz)
export const CLASS_COLORS = { modern: "#E8722A", harness: "#2F6FD1" };

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
export const pct = (value, total) => (total ? Math.round((value * 100) / total) : 0);
export const attended = counts => (counts.present || 0) + (counts.excused || 0);

// Thanh xếp chồng: mỗi trạng thái một đoạn (rộng theo tỉ lệ), chú thích bên dưới ghi nhãn + số + %
// statuses: danh sách { key, label } (mặc định trạng thái điểm danh một buổi); unit: đơn vị trong tooltip
export function statusBar(counts, total, statuses = STATUSES, unit = "") {
  const box = el("div", "stb");
  const bar = el("div", "stb-bar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", statuses.map(s => `${s.label} ${counts[s.key] || 0}`).join(", "));
  const legend = el("ul", "stb-legend");
  statuses.forEach(s => {
    const n = counts[s.key] || 0;
    if (n) {
      const seg = el("span", `stb-seg stb-${s.key}`);
      seg.style.flexGrow = String(n);
      seg.tabIndex = 0;
      seg.dataset.tip = `${s.label}: ${n}${unit} (${pct(n, total)}%)`;
      bar.append(seg);
    }
    const li = el("li", n ? "" : "is-zero");
    li.append(el("i", `stb-sw stb-${s.key}`), el("span", null, s.label), el("b", null, String(n)));
    legend.append(li);
  });
  if (!total) bar.append(el("span", "stb-empty", "Chưa có dữ liệu"));
  box.append(bar, legend);
  return box;
}

// Ô số liệu: số lớn + nhãn + dòng phụ
export function statTile(value, label, sub) {
  const tile = el("div", "stt");
  tile.append(el("span", "stt-label", label), el("b", "stt-value", value));
  if (sub) tile.append(el("span", "stt-sub", sub));
  return tile;
}

// Biểu đồ cột nhóm: mỗi buổi một nhóm, mỗi lớp một cột cao theo tỉ lệ có mặt (0–100%).
// groups: [{ label, bars: [{ classId, name, value (0–100) | null, tip }] }]; value null = chưa mở điểm danh.
export function rateChart(groups, classes) {
  const wrap = el("div", "rch");
  const legend = el("ul", "rch-legend");
  classes.forEach(([id, name]) => {
    const li = el("li");
    const sw = el("i", "rch-sw");
    sw.style.background = CLASS_COLORS[id] || "#6A6274";
    li.append(sw, el("span", null, name));
    legend.append(li);
  });
  const plot = el("div", "rch-plot");
  const axis = el("div", "rch-axis");
  [100, 75, 50, 25, 0].forEach(v => axis.append(el("span", null, `${v}%`)));
  const cols = el("div", "rch-cols");
  // Đường lưới mảnh tại 25 / 50 / 75 / 100%
  const grid = el("div", "rch-grid");
  grid.setAttribute("aria-hidden", "true");
  [25, 50, 75, 100].forEach(v => { const line = el("i"); line.style.bottom = `${v}%`; grid.append(line); });
  cols.append(grid);
  groups.forEach((g, gi) => {
    const col = el("div", "rch-group");
    const bars = el("div", "rch-bars");
    g.bars.forEach(b => {
      const slot = el("div", "rch-slot");
      if (b.value === null) {
        slot.append(el("span", "rch-none", "chưa mở"));
      } else {
        const bar = el("span", "rch-bar");
        bar.style.height = `${Math.max(b.value, 1.5)}%`;
        bar.style.background = CLASS_COLORS[b.classId] || "#6A6274";
        bar.tabIndex = 0;
        bar.dataset.tip = b.tip;
        // Tooltip mở về phía có chỗ: nửa trái mở sang phải, nửa phải mở sang trái (khỏi tràn mép khung)
        bar.classList.add(gi < groups.length / 2 ? "tip-start" : "tip-end");
        bar.setAttribute("aria-label", b.tip);
        slot.append(bar);
      }
      bars.append(slot);
    });
    col.append(bars, el("span", "rch-x", g.label));
    cols.append(col);
  });
  plot.append(axis, cols);
  wrap.append(legend, plot);
  return wrap;
}
