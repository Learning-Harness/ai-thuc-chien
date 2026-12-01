#!/usr/bin/env bash
# Tự deploy backend trên anuni-server: kéo nhánh main (repo public, không cần khoá), chỉ deploy khi thư mục server/
# đổi và commit đó đã qua job "ci" trên GitHub Actions. Chạy mỗi 2 phút bởi ai-thuc-chien-deploy.timer.
# - Không đụng data/ và backups/; sao lưu DB trước mỗi lần deploy (giữ 10 bản pre-deploy-*.db).
# - Đang có phiên điểm danh chạy (QR còn xoay) thì hoãn sang lượt sau.
# - Server không lên đúng bản trong 30 giây thì quay về code cũ và bỏ qua bản lỗi đó.
# DRY_RUN=1 chỉ in ra việc sẽ làm.
set -euo pipefail

main() {
  local REPO=https://github.com/Learning-Harness/ai-thuc-chien.git
  local GH_API=https://api.github.com/repos/Learning-Harness/ai-thuc-chien
  local APP=$HOME/apps/ai-thuc-chien-backend
  local SRC=$HOME/apps/ai-thuc-chien-src.git
  local STATE=$HOME/.local/state/ai-thuc-chien-deploy
  local SERVICE=ai-thuc-chien-backend
  local HEALTH=http://127.0.0.1:8787/api/health
  export PATH=$HOME/.local/node/bin:$PATH
  mkdir -p "$STATE"
  exec 9>"$STATE/lock"
  flock -n 9 || { echo "Lượt trước chưa xong"; return 0; }

  [ -d "$SRC" ] || git clone --quiet --bare "$REPO" "$SRC"
  git -C "$SRC" fetch --quiet --prune origin "+refs/heads/main:refs/heads/main"
  local sha tree current
  sha=$(git -C "$SRC" rev-parse main)
  tree=$(git -C "$SRC" rev-parse "main:server")
  current=$(cat "$APP/REVISION" 2>/dev/null || true)
  [ "$tree" = "$current" ] && return 0
  [ "$tree" = "$(cat "$STATE/failed" 2>/dev/null || true)" ] && return 0

  # Chỉ deploy commit có job "ci" thành công (API công khai, chỉ gọi khi server/ đổi)
  local ci
  ci=$(curl -fsS --max-time 15 -H "Accept: application/vnd.github+json" "$GH_API/commits/$sha/check-runs?check_name=ci" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s).check_runs||[];const c=r[0];console.log(!c?"none":c.status!=="completed"?"pending":c.conclusion)})') || ci=error
  case "$ci" in
    success) ;;
    pending|none|error) echo "Commit ${sha:0:7}: CI chưa xong ($ci), chờ lượt sau"; return 0 ;;
    *) echo "Commit ${sha:0:7}: CI $ci, không deploy"; echo "$tree" > "$STATE/failed"; return 0 ;;
  esac

  # Đang điểm danh (mã QR còn được xoay trong 2 phút gần đây) thì hoãn
  local live
  live=$(node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const now = Date.now();
    const n = db.prepare("SELECT data FROM docs WHERE col = ?").all("attendanceCurrent")
      .map(r => JSON.parse(r.data)).filter(c => c.active === true && (c.tokenExpiresAt?.__ts || 0) > now - 120000).length;
    console.log(n);' "$APP/data/data.db")
  if [ "$live" != "0" ]; then echo "Đang có $live phiên điểm danh, hoãn deploy ${sha:0:7}"; return 0; fi

  echo "Deploy ${sha:0:7} (server/ ${tree:0:12}, đang chạy ${current:0:12})"
  if [ "${DRY_RUN:-}" = 1 ]; then echo "DRY_RUN: dừng ở đây"; return 0; fi

  # Sao lưu DB và code hiện tại
  node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite");
    new DatabaseSync(process.argv[1], { readOnly: true }).exec(`VACUUM INTO ${JSON.stringify(process.argv[2]).replace(/"/g, "\x27")}`);' \
    "$APP/data/data.db" "$APP/backups/pre-deploy-$(date +%Y%m%d%H%M%S)-${sha:0:7}.db"
  ls -1t "$APP"/backups/pre-deploy-*.db 2>/dev/null | tail -n +11 | xargs -r rm -f
  tar -czf "$STATE/prev.tgz" -C "$APP" --exclude=./data --exclude=./backups --exclude=./node_modules .

  git -C "$SRC" archive "$sha:server" | tar -x -C "$APP"
  (cd "$APP" && npm ci --omit=dev --silent)
  echo "$tree" > "$APP/REVISION"
  systemctl --user restart "$SERVICE"

  local i
  for i in $(seq 1 30); do
    if curl -fsS --max-time 3 "$HEALTH" 2>/dev/null | grep -q "\"revision\":\"$tree\""; then
      echo "Đã deploy ${sha:0:7}"; rm -f "$STATE/failed"; return 0
    fi
    sleep 1
  done

  echo "Server không lên bản ${sha:0:7}, quay về bản cũ"
  echo "$tree" > "$STATE/failed"
  tar -xzf "$STATE/prev.tgz" -C "$APP"
  if [ -n "$current" ]; then echo "$current" > "$APP/REVISION"; else rm -f "$APP/REVISION"; fi
  (cd "$APP" && npm ci --omit=dev --silent)
  systemctl --user restart "$SERVICE"
  return 1
}

main "$@"
