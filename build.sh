#!/bin/sh
set -eu
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" src/wasm_exec.js
GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o public/installer.wasm ./wasm
