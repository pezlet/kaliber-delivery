#!/usr/bin/env bash
# 在 Google Cloud Shell（以 halaltokyo01@gmail.com 登录）里运行：bash deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
command -v firebase >/dev/null || npm i -g firebase-tools
npm --prefix functions install --omit=dev --no-audit --no-fund
firebase use kaliber-delivery
firebase deploy --only firestore:rules,firestore:indexes,functions,hosting "$@"
echo
echo "部署完成：https://kaliber-delivery.web.app"
