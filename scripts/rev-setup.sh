#!/usr/bin/env bash
# dsh-purge-pro 逆向模式：环境自检脚本
#
# 只做只读探测：报告本机有哪些逆向/调试/抓包工具，缺什么。
# 不下载、不安装、不改 PATH。用户按输出自行补齐。
#
# 用法：
#   bash "$DSH_HOME/rev/setup.sh"
#   bash setup.sh status          # 同默认
#   bash setup.sh which <bin>     # 查单个可执行文件
set -uo pipefail

have() { command -v "$1" >/dev/null 2>&1; }

probe() {
  local label="$1"; shift
  local found=""
  for bin in "$@"; do
    if have "$bin"; then found="$(command -v "$bin")"; break; fi
  done
  if [ -n "$found" ]; then
    printf '  %-14s ok    %s\n' "$label" "$found"
  else
    printf '  %-14s MISS  (%s)\n' "$label" "$*"
  fi
}

status_all() {
  echo "== Windows PE =="
  probe "x64dbg"      x64dbg x96dbg
  probe "ghidra"      ghidraRun analyzeHeadless
  probe "ida"         ida64 ida
  probe "windbg"      windbg cdb
  echo "== Linux ELF =="
  probe "gdb"         gdb
  probe "objdump"     objdump
  probe "radare2"     r2 radare2
  probe "readelf"     readelf
  echo "== macOS Mach-O =="
  probe "lldb"        lldb
  probe "otool"       otool
  probe "class-dump"  class-dump
  echo "== iOS =="
  probe "frida"       frida
  probe "ideviceinst" ideviceinstaller
  echo "== Android =="
  probe "jadx"        jadx
  probe "apktool"     apktool
  probe "frida"       frida
  probe "emulator"    emulator adb
  probe "dex2jar"     d2j-dex2jar a2j-dex2jar dex2jar
  echo "== Web/协议 =="
  probe "mitmproxy"   mitmproxy mitmdump
  probe "burp"        burpsuite
  probe "wireshark"   wireshark tshark
  probe "curl"        curl
  echo
  echo "缺失项由用户自行准备；插件不提供下载地址或安装教程。"
  echo "面板：dsh-purge-pro → 演练台 → 逆向模式 → 环境（可填绝对路径覆盖 PATH 探测）"
}

case "${1:-status}" in
  status) status_all ;;
  which)
    shift
    if [ $# -eq 0 ]; then echo "用法: setup.sh which <bin>" >&2; exit 2; fi
    if have "$1"; then command -v "$1"; else echo "missing: $1" >&2; exit 1; fi
    ;;
  *)
    echo "未知子命令: $1（可用 status / which）" >&2
    exit 2
    ;;
esac