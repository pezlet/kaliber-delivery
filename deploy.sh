#!/usr/bin/env bash
# 部署到正式环境（在 Google Cloud Shell 里运行）。流程见 docs/DEVELOPMENT.md 第 5 节。
#   ./deploy.sh                      → 部署全部（规则、索引、函数、页面）
#   ./deploy.sh --only functions     → 只部署某一部分（参数原样传给 firebase deploy）
# 部署前会检查：目标项目、当前分支是 main、工作区没有未提交的修改、自动测试通过。
set -euo pipefail
cd "$(dirname "$0")"
PROJECT="${PROJECT:-kaliber-delivery}"
LOG="$HOME/deploy-logs/$(date +%F-%H%M%S).log"; mkdir -p "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1

echo "== 目标项目：$PROJECT"
BR="$(git rev-parse --abbrev-ref HEAD)"; SHA="$(git rev-parse --short HEAD)"
echo "== 分支：$BR  提交：$SHA"
if [ "$BR" != "main" ] && [ "${ALLOW_BRANCH:-}" != "1" ]; then echo "只能从 main 部署（紧急情况：ALLOW_BRANCH=1 ./deploy.sh）"; exit 1; fi
if [ -n "$(git status --porcelain)" ]; then echo "工作区有未提交的修改，先提交或撤销"; git status --short; exit 1; fi

command -v firebase >/dev/null || { echo "没有 firebase 命令：npm i -g firebase-tools"; exit 1; }
echo "== firebase $(firebase --version)  node $(node --version)"
( cd functions && if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi )
if [ -f package.json ] && [ "${SKIP_TEST:-}" != "1" ]; then
  [ -d node_modules ] || npm ci --no-audit --no-fund
  npm test
fi

ARGS=("$@"); [ ${#ARGS[@]} -eq 0 ] && ARGS=(--only firestore:rules,firestore:indexes,functions,hosting)
firebase deploy --project "$PROJECT" --non-interactive "${ARGS[@]}" -m "$SHA"
echo
echo "部署完成：https://$PROJECT.web.app （提交 $SHA，日志 $LOG）"
