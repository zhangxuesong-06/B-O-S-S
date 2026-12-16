#!/bin/sh
# 构建 POSIX PTY 辅助进程（Linux/macOS）。
# 用法：sh native/posix/pty/build.sh   （在仓库根或任意目录执行均可）
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$here/build"
# macOS 的 forkpty 在 libSystem，Linux 在 libutil。
if [ "$(uname -s)" = "Darwin" ]; then
  cc -O2 -Wall -Wextra -o "$here/build/boss-pty" "$here/pty.c"
else
  cc -O2 -Wall -Wextra -o "$here/build/boss-pty" "$here/pty.c" -lutil
fi
echo "built $here/build/boss-pty"
