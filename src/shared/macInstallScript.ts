/**
 * 生成 macOS 手动安装脚本（.command，双击运行）。
 *
 * 没有 Apple 开发者证书时应用是 ad-hoc 签名，应用内没法安全地替换自己：
 * 换上去的新 .app 仍可能被 Gatekeeper 以「已损坏」拦下。这里把
 * 「退出旧版本 → 替换应用 → 去掉隔离标记 → 重新打开」写成一段脚本，
 * 需要 root 的部分通过系统密码对话框（osascript with administrator privileges）
 * 完成，用户只需要双击并在弹窗里输入一次开机密码。
 */

export interface MacInstallScriptOptions {
  /** 解包好的新 .app。 */
  sourceApp: string
  /** 要替换的当前 .app。 */
  targetApp: string
}

/** 用单引号包住路径，路径里有单引号时按 POSIX 方式转义。 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * 脚本里刻意不使用 `${...}`：整段是 TS 模板字符串，避免和插值语法混淆。
 */
export function buildMacInstallScript(options: MacInstallScriptOptions): string {
  return `#!/bin/bash
# Every Buddy 更新安装脚本
# 用法：双击运行，在弹出的系统对话框里输入一次开机密码即可完成安装。

set -u

SOURCE_APP=${shellQuote(options.sourceApp)}
TARGET_APP=${shellQuote(options.targetApp)}
STAGED_DIR="$(cd "$(dirname "$0")" && pwd)"

say() { printf '%s\\n' "$*"; }
blank() { printf '\\n'; }

finish() {
  blank
  say "按回车键关闭这个窗口。"
  read -r _ || true
  exit "$1"
}

fail() {
  blank
  say "安装没有完成：$*"
  finish 1
}

blank
say "Every Buddy 更新安装"
say "------------------------------------------------------------"
say "新版本：$SOURCE_APP"
say "安装位置：$TARGET_APP"
blank

if [ ! -d "$SOURCE_APP" ]; then
  fail "找不到解包出来的新版本应用（可能已被清理）。请回到 Every Buddy 重新下载更新。"
fi

if [ ! -d "$TARGET_APP" ]; then
  TARGET_APP="/Applications/Every Buddy.app"
fi
if [ ! -d "$TARGET_APP" ]; then
  fail "找不到要替换的 Every Buddy.app。请把它放到「应用程序」文件夹后再运行本脚本。"
fi
case "$TARGET_APP" in
  *AppTranslocation*)
    fail "Every Buddy 正从临时位置运行。请先把它拖进「应用程序」文件夹，再重新下载更新。"
    ;;
esac

if ! /usr/bin/codesign --verify --deep --strict "$SOURCE_APP" >/dev/null 2>&1; then
  say "提示：新版本没有通过签名校验。没有 Apple 开发者证书时这是正常现象。"
  blank
fi

say "正在退出 Every Buddy…"
/usr/bin/osascript -e 'tell application "Every Buddy" to quit' >/dev/null 2>&1 || true
tries=0
while /usr/bin/pgrep -f "$TARGET_APP/Contents/MacOS/" >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -ge 50 ]; then
    break
  fi
  sleep 0.2
done
/usr/bin/pgrep -f "$TARGET_APP/Contents/MacOS/" >/dev/null 2>&1 && /usr/bin/pkill -f "$TARGET_APP/Contents/MacOS/" >/dev/null 2>&1
sleep 0.3

OWNER="$(/usr/bin/id -u):$(/usr/bin/id -g)"
HELPER="$(/usr/bin/mktemp /tmp/every-buddy-install.XXXXXX)"
/bin/cat > "$HELPER" <<'HELPER_BODY'
#!/bin/bash
set -euo pipefail
target="$1"
source="$2"
owner="$3"
backup="$target.previous"
/bin/rm -rf "$backup"
if [ -e "$target" ]; then
  /bin/mv "$target" "$backup"
fi
if ! /usr/bin/ditto "$source" "$target"; then
  /bin/rm -rf "$target" || true
  if [ -e "$backup" ]; then
    /bin/mv "$backup" "$target"
  fi
  exit 1
fi
/usr/bin/xattr -dr com.apple.quarantine "$target" >/dev/null 2>&1 || true
/usr/sbin/chown -R "$owner" "$target" || true
/bin/rm -rf "$backup"
HELPER_BODY
chmod 700 "$HELPER"

blank
say "接下来会弹出系统密码对话框，请输入一次开机密码。"
blank
if ! /usr/bin/osascript - "$HELPER" "$TARGET_APP" "$SOURCE_APP" "$OWNER" <<'APPLESCRIPT'
on run argv
  set helperPath to item 1 of argv
  set targetPath to item 2 of argv
  set sourcePath to item 3 of argv
  set ownerName to item 4 of argv
  do shell script "/bin/bash " & quoted form of helperPath & " " & quoted form of targetPath & " " & quoted form of sourcePath & " " & quoted form of ownerName with administrator privileges
end run
APPLESCRIPT
then
  /bin/rm -f "$HELPER"
  fail "替换应用时出错，或者密码对话框被取消了。可以再运行一次本脚本。"
fi
/bin/rm -f "$HELPER"

blank
say "已安装到 $TARGET_APP"
/usr/bin/open "$TARGET_APP" >/dev/null 2>&1 || say "应用已安装，但自动打开失败，请到「应用程序」里手动打开。"

if [ "$(dirname "$SOURCE_APP")" = "$STAGED_DIR" ]; then
  /bin/rm -rf "$STAGED_DIR" >/dev/null 2>&1 || true
fi

say "完成。"
finish 0
`
}
