#!/usr/bin/env bash
# Shared install step for the verify and deploy buildspecs: Node 24 (matching the Lambda
# runtime, nodejs24.x) and agentcore/'s npm packages, which include the esbuild that
# `sam build` bundles the functions with.
set -euo pipefail

# CodeBuild images manage Node with `n`. Install 24 unless it's already active.
if [[ "$(node -v)" != v24.* ]]; then
  command -v n >/dev/null || npm install -g n
  n 24
  hash -r
fi
echo "node $(node -v), npm $(npm -v)"

cd "$CODEBUILD_SRC_DIR/agentcore"
npm ci --no-audit --no-fund
