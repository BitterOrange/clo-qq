#!/usr/bin/env bash
# Installer and verifier for the server release (own runtime, system Node, Debian 12). Run it as the normal user the
# bot will run as, never as root:
#   bash clo-server-install.sh [--version vX.Y.Z[-rcN] | --latest] [--dir <parent>] [--repo <owner/name>]
#   bash clo-server-install.sh --file <tarball> [--sha256-file <file>] [--dir <parent>]
#   ... --verify-only        stop after the checks; nothing is unpacked into --dir and npm is not run
#   ... --print-top          (for bin/clo upgrade) after the checks, print one line TOP=<top-level directory name>
#   ... --no-next-steps      (for bin/clo upgrade) do not print the first-install steps at the end
# A copy of this script is shipped inside every release as bin/clo-server-install.sh; bin/clo upgrade runs that copy,
# so an upgrade is checked by the same code as a first install.
# Without --file it downloads clo-server.tar.gz and clo-server.tar.gz.sha256 from a GitHub release. Which one:
#   --version <tag>   that release (vX.Y.Z, or the pre-release vX.Y.Z-rcN);
#   --latest          the latest final release (GitHub's latest is never a pre-release);
#   neither           the release this copy of the script was published with (the release tool writes the version
#                     in below), so installer and tarball match; a copy with no version written in (the one in the
#                     repository) takes the latest final release.
# With --file it makes no request before npm: the tarball is already on disk, and its checksum file is
# <tarball>.sha256 unless --sha256-file names another.
#
# What it checks, in this order, before anything lands in --dir:
#   1. Node (CLO_NODE, or node on PATH, as bin/clo finds it) is within >=24.22.1 <25, and npm is there.
#   2. The tarball's sha256 equals the one in the .sha256 file, and that file names the tarball (with an explicit
#      --sha256-file the name is not compared).
#   3. The tarball lists one top-level directory named clo-server-*, only plain files and directories, and no
#      absolute path, no .. and no unusual character.
#   4. Unpacked in a temporary folder: MANIFEST.sha256 names every file, every sha256 in it matches, and there is no
#      directory but the ones those files sit in.
# The .sha256 file comes from the same release as the tarball. A match shows the download is intact; it does not show
# who built it. Trust in the release is trust in the GitHub repository it was downloaded from.
#
# Then it moves the directory into --dir (default: the current directory), runs npm ci --omit=dev --ignore-scripts in
# it, and prints the steps left to the user. It does not start the bot and does not install the service.
#
# It never runs as root and never asks for root rights, changes no system setting, does not install Node, and never
# reads, prints or writes a key: .env is the user's to create. It refuses to overwrite an existing directory. Proxy
# variables are dropped as in bin/clo, so curl and npm connect directly; a tarball fetched some other way goes through
# --file.
#
# Exit codes:
#   0  done (or, with --verify-only, every check passed)
#   1  refused before anything was unpacked: root, Node or npm missing or out of range, a tool missing, a bad --dir,
#      or the target directory exists
#   2  wrong usage (also: run by sh instead of bash)
#   3  a download failed
#   4  a check failed (checksum, listing or manifest); nothing was left in --dir
#   5  npm ci failed; the directory is in place and verified, and npm ci can be run again inside it
# The messages are Chinese (UTF-8), as the other tools'.
# Run by sh (dash on Debian) instead of bash, the next line says so and stops; it is the only line sh has to read.
if [ -z "${BASH_VERSION:-}" ]; then echo '请用 bash 运行：bash clo-server-install.sh' >&2; exit 2; fi
set -euo pipefail
umask 077

# Filled in by the release tool (src/tools/release-server.mjs --assets). Empty in the repository: then a download
# needs --repo, and --file needs nothing.
CLO_REPO_DEFAULT=''
# Filled in by the release tool when it builds a named release (--version with --assets): the release this copy of the
# script belongs to, and the one it downloads when neither --version nor --latest is given. Empty in the repository.
CLO_VERSION_DEFAULT=''
ASSET='clo-server.tar.gz'
# vMAJOR.MINOR.PATCH, or the same with -rcN for a pre-release; nothing else. The release tool's VERSION_RE.
VERSION_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$'
REPO_RE='^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+$'
# Member names a release can hold, and the paths bin/clo and clo install accept (README: letters, digits, . _ / @ + -).
NAME_RE='^[A-Za-z0-9._@+/-]+$'
TOP_RE='^clo-server-[0-9A-Za-z][0-9A-Za-z._-]*$'

say() { printf '%s\n' "$*"; }
die() {
  local code="$1"
  shift
  printf '%s\n' "$*" >&2
  exit "$code"
}

usage() {
  cat <<'USAGE'
用法：
  bash clo-server-install.sh [--version <标签> | --latest] [--dir <上级目录>] [--repo <owner/name>]
      下载一个发布，核对后解开到 <上级目录>（默认是当前目录）。下载哪一版：
        --version <标签>  指定的那一版，标签写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）；
        --latest          最新的正式发布（预发布不算“最新”）；
        都不写            这份脚本所属的那一版（从发布页下载的脚本里写着版本）；脚本里没写版本时是最新的正式发布。
  bash clo-server-install.sh --file <压缩包> [--sha256-file <文件>] [--dir <上级目录>]
      不下载，核对并安装已经在本机的压缩包。校验文件默认是 <压缩包>.sha256。
  加 --verify-only：只核对，不解开到 <上级目录>，不运行 npm。
  --print-top 和 --no-next-steps 是给 bin/clo upgrade 用的（打印顶层目录名；不打印首次安装的步骤）。
要先自己装好 Node 24（>=24.22.1 <25）。用普通用户运行，不要用 root。
USAGE
}

version=''
file=''
sha_file=''
dir='.'
repo="$CLO_REPO_DEFAULT"
verify_only=0
latest=0
print_top=0
next_steps=1
while [ $# -gt 0 ]; do
  case "$1" in
    --version | --file | --sha256-file | --dir | --repo)
      if [ $# -lt 2 ] || [ -z "$2" ]; then die 2 "$1 后面要有一个值。"; fi
      case "$1" in
        --version) version="$2" ;;
        --file) file="$2" ;;
        --sha256-file) sha_file="$2" ;;
        --dir) dir="$2" ;;
        --repo) repo="$2" ;;
      esac
      shift 2
      ;;
    --verify-only)
      verify_only=1
      shift
      ;;
    --latest)
      latest=1
      shift
      ;;
    --print-top)
      print_top=1
      shift
      ;;
    --no-next-steps)
      next_steps=0
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      die 2 '有不认识的参数。'
      ;;
  esac
done

if [ -n "$version" ] && ! [[ "$version" =~ $VERSION_RE ]]; then die 2 '--version 要写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）这样，别的都不接受。'; fi
if [ -n "$file" ] && [ -n "$version" ]; then die 2 '--file 和 --version 不能一起用：--file 不下载。'; fi
if [ "$latest" -eq 1 ] && [ -n "$version" ]; then die 2 '--latest 和 --version 不能一起用。'; fi
if [ "$latest" -eq 1 ] && [ -n "$file" ]; then die 2 '--file 和 --latest 不能一起用：--file 不下载。'; fi
if [ -n "$sha_file" ] && [ -z "$file" ]; then die 2 '--sha256-file 只和 --file 一起用。'; fi
if [ -z "$file" ]; then
  if [ -z "$repo" ]; then die 2 '这份脚本里没有写仓库（它不是从发布页下载的）。用 --repo <owner/name> 指明，或者用 --file 安装已经下载的压缩包。'; fi
  if ! [[ "$repo" =~ $REPO_RE ]]; then die 2 '--repo 要写成 owner/name。'; fi
  # Neither --version nor --latest: the release this copy of the script was published with, when one is written in.
  own_version=0
  if [ -z "$version" ] && [ "$latest" -eq 0 ] && [ -n "$CLO_VERSION_DEFAULT" ]; then
    if ! [[ "$CLO_VERSION_DEFAULT" =~ $VERSION_RE ]]; then die 2 '这份脚本里写的版本不对（它被改过）。用 --version <标签> 或 --latest 指明要装哪一版。'; fi
    version="$CLO_VERSION_DEFAULT"
    own_version=1
  fi
fi

# The server version runs as a normal user; files unpacked by root would be unreadable to that user.
if [ "$(id -u)" -eq 0 ]; then die 1 '不要用 root 运行。服务器版用一个普通用户运行：先建一个普通用户，用它登录后再运行这个脚本。'; fi

# No proxy and no Node options, as bin/clo and scripts/_env.sh.
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NODE_USE_ENV_PROXY NODE_OPTIONS

need() { command -v "$1" >/dev/null 2>&1 || die 1 "找不到 $1。请先装好它（这个脚本不安装任何系统软件）。"; }
need tar
need sha256sum
need find
need sed
need mktemp
need chmod
if [ -z "$file" ]; then need curl; fi

# Node and npm, before any download. The same rule as bin/clo and nodeInEngines in src/cli/layout.mjs.
npm=''
node_dir=''
if [ "$verify_only" -eq 0 ]; then
  node="${CLO_NODE:-$(command -v node 2>/dev/null || true)}"
  if [ -z "$node" ] || [ ! -x "$node" ] || [ -d "$node" ]; then
    die 1 '找不到 Node。服务器版用系统的 Node，请先自己装好 Node 24（>=24.22.1 <25），或用 CLO_NODE 指明路径。这个脚本不安装 Node；Debian 12 自带的 nodejs 包太旧，一种不需要 root 的装法见仓库 README 的“从 GitHub Release 安装”第 1 步。'
  fi
  node_version="$("$node" -e 'process.stdout.write(process.versions.node)' 2>/dev/null)" || die 1 '读不出 Node 的版本。请先自己装好 Node 24（>=24.22.1 <25）。'
  node_ok=0
  if [[ "$node_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    major=$((10#${BASH_REMATCH[1]}))
    minor=$((10#${BASH_REMATCH[2]}))
    patch=$((10#${BASH_REMATCH[3]}))
    if [ "$major" -eq 24 ] && { [ "$minor" -gt 22 ] || { [ "$minor" -eq 22 ] && [ "$patch" -ge 1 ]; }; }; then node_ok=1; fi
  fi
  shown="${node_version//[^0-9A-Za-z.+-]/}"
  if [ "$node_ok" -ne 1 ]; then die 1 "需要 Node 24（>=24.22.1 <25），现在是 ${shown:0:40}。请先自己装好 Node 24。这个脚本不安装 Node；Debian 12 自带的 nodejs 包太旧，一种不需要 root 的装法见仓库 README 的“从 GitHub Release 安装”第 1 步。"; fi
  # An absolute path from here on: npm runs after a cd into the release directory, where a relative CLO_NODE (which
  # bin/clo accepts) would point somewhere else.
  case "$node" in
    /*) ;;
    */*) node="$(CDPATH='' cd -P -- "${node%/*}" && pwd -P)/${node##*/}" || die 1 '找不到 Node。CLO_NODE 指的目录进不去。' ;;
    *) node="$PWD/$node" ;;
  esac
  # npm next to that Node first, so npm runs on the Node that was just checked.
  node_dir="${node%/*}"
  if [ -z "$node_dir" ]; then node_dir=/; fi
  if [ -x "$node_dir/npm" ] && [ ! -d "$node_dir/npm" ]; then npm="$node_dir/npm"; else npm="$(command -v npm 2>/dev/null || true)"; fi
  if [ -z "$npm" ]; then die 1 '找不到 npm。它通常和 Node 一起装；请先装好。'; fi
fi

# Where the release goes. With --verify-only nothing goes there, and the work folder is under the temp directory.
parent=''
if [ "$verify_only" -eq 0 ]; then
  [ -d "$dir" ] || die 1 '--dir 指的目录不存在。先建好它。'
  parent="$(CDPATH='' cd -P -- "$dir" && pwd -P)" || die 1 '进不了 --dir 指的目录。'
  [ -w "$parent" ] || die 1 '--dir 指的目录不能写。'
  if ! [[ "$parent/" =~ $NAME_RE ]]; then die 1 '目录路径只能用字母、数字和 . _ / @ + -，不能有空格、%、$、\。换一个目录。'; fi
  if [ -n "$version" ] && { [ -e "$parent/clo-server-$version" ] || [ -L "$parent/clo-server-$version" ]; }; then
    die 1 "$parent/clo-server-$version 已经存在，不覆盖。升级用旧目录里的 bin/clo upgrade（见 README）。"
  fi
  work_base="$parent"
else
  work_base="${TMPDIR:-/tmp}"
fi

work=''
sha_explicit=0
# A tarball can hold a directory its owner cannot write; make the work folder deletable first. Neither command may
# change the exit code of the script.
cleanup() {
  if [ -n "$work" ] && [ -d "$work" ]; then
    chmod -R u+rwX -- "$work" 2>/dev/null || true
    rm -rf -- "$work" || true
  fi
}
trap cleanup EXIT
work="$(mktemp -d "$work_base/.clo-install.XXXXXX")" || die 1 '建不了临时目录。'

# 1. The tarball and its checksum file.
if [ -z "$file" ]; then
  if [ -n "$version" ]; then base="https://github.com/$repo/releases/download/$version"; else base="https://github.com/$repo/releases/latest/download"; fi
  tarball="$work/$ASSET"
  sha_file="$work/$ASSET.sha256"
  if [ "$own_version" -eq 1 ]; then
    say "这份安装脚本属于 $version，装的就是这一版。要装别的版本用 --version <标签>，要装最新的正式发布用 --latest。"
  elif [ -z "$version" ]; then
    say '装最新的正式发布（预发布不算“最新”；还没有正式发布时下载会失败，那时用 --version <标签> 指明预发布）。'
  fi
  say "下载 $base/$ASSET"
  # -q first: no curlrc, so no proxy or other setting comes from the user's files. https only, redirects included.
  fetch() {
    curl -q --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --output "$2" "$base/$1" \
      || die 3 "下载 $1 失败。检查网络和版本号（不带版本号的地址只给出最新的正式发布，预发布要用 --version 指明）；也可以自己下载压缩包和 .sha256，再用 --file 安装。"
  }
  fetch "$ASSET" "$tarball"
  fetch "$ASSET.sha256" "$sha_file"
else
  [ -f "$file" ] || die 1 '--file 指的压缩包不存在。'
  tarball="$file"
  if [ -z "$sha_file" ]; then sha_file="$file.sha256"; else sha_explicit=1; fi
  [ -f "$sha_file" ] || die 4 '找不到校验文件（默认是 <压缩包>.sha256，或用 --sha256-file 指明）。没有它不安装。'
fi

# 2. sha256 of the tarball against the checksum file: one line, "<64 hex>  <name>". The name must be the tarball's:
# the asset name for a download, the file's own name with --file. Only a checksum file named with --sha256-file may
# carry another name (a tarball that was renamed after the download).
if [ -z "$file" ]; then want_name="$ASSET"; elif [ "$sha_explicit" -eq 1 ]; then want_name=''; else want_name="${file##*/}"; fi
want=''
named=''
lines=0
while IFS= read -r line || [ -n "$line" ]; do
  lines=$((lines + 1))
  if [ "$lines" -eq 1 ] && [[ "$line" =~ ^([0-9a-f]{64})\ \ ([A-Za-z0-9._-]+)$ ]]; then
    want="${BASH_REMATCH[1]}"
    named="${BASH_REMATCH[2]}"
  fi
done < "$sha_file"
if [ "$lines" -ne 1 ] || [ -z "$want" ]; then die 4 '校验文件的格式不对（应该是一行：sha256、两个空格、文件名）。没有安装。'; fi
if [ -n "$want_name" ] && [ "$named" != "$want_name" ]; then die 4 "校验文件里写的文件名不是 $want_name，没有安装。两个文件可能不是一对；确实是一对的话，用 --sha256-file 指明校验文件。"; fi
got="$(sha256sum < "$tarball")"
got="${got%% *}"
if [ "$got" != "$want" ]; then die 4 "压缩包的 sha256 和校验文件不一致，没有安装。下载可能不完整，或者两个文件不是同一个发布的；重新下载再试。"; fi
say 'sha256 一致（校验文件和压缩包来自同一个发布：这只说明下载完整，不说明是谁构建的）。'

# 3. The listing, before anything is unpacked. -P shows the member names as they are stored.
bad_listing() { die 4 "压缩包的内容不对（$1），没有解开。"; }
types="$(tar -tvzPf "$tarball" 2>/dev/null | cut -c1 | LC_ALL=C sort -u | tr -d '\n')" || bad_listing '读不出文件列表'
case "$types" in - | -d | d) ;; *) bad_listing '里面有普通文件和目录以外的东西' ;; esac
names="$(tar -tzPf "$tarball" 2>/dev/null)" || bad_listing '读不出文件列表'
top=''
while IFS= read -r line; do
  if ! [[ "$line" =~ $NAME_RE ]]; then bad_listing '文件名里有不该有的字符'; fi
  case "/$line/" in //* | */../* | */./* | *//?*) bad_listing '有绝对路径、.. 或多余的斜杠' ;; esac
  first="${line%%/*}"
  if [ -z "$top" ]; then top="$first"; elif [ "$first" != "$top" ]; then bad_listing '顶层不止一个目录'; fi
done <<< "$names"
if ! [[ "$top" =~ $TOP_RE ]]; then bad_listing '顶层目录不叫 clo-server-*'; fi
if [ -n "$version" ] && [ "$top" != "clo-server-$version" ]; then bad_listing "顶层目录不是 clo-server-$version"; fi

if [ "$verify_only" -eq 0 ]; then
  target="$parent/$top"
  if [ -e "$target" ] || [ -L "$target" ]; then die 1 "$target 已经存在，不覆盖。升级用旧目录里的 bin/clo upgrade（见 README）。"; fi
fi

# 4. Unpack in the work folder and check every file against the manifest.
mkdir "$work/x"
tar -xzf "$tarball" -C "$work/x" --no-same-owner --no-same-permissions 2>/dev/null || die 4 '解压失败，没有安装。'
# Whatever modes the tarball stored, the owner can read and write every file and enter every directory.
chmod -R u+rwX -- "$work/x" || die 4 '解压失败，没有安装。'
root="$work/x/$top"
bad_manifest() { die 4 "解开后的文件和 MANIFEST.sha256 不一致（$1），没有安装。"; }
[ -d "$root" ] && [ ! -L "$root" ] || bad_manifest '顶层不是目录'
[ -f "$root/MANIFEST.sha256" ] && [ -f "$root/clo-server.json" ] && [ -f "$root/bin/clo" ] || bad_manifest '缺 MANIFEST.sha256、clo-server.json 或 bin/clo'
listed='MANIFEST.sha256'
listed_dirs=''
while IFS= read -r line || [ -n "$line" ]; do
  if ! [[ "$line" =~ ^[0-9a-f]{64}\ \ ([A-Za-z0-9._@+/-]+)$ ]]; then bad_manifest '清单的格式不对'; fi
  member="${BASH_REMATCH[1]}"
  case "/$member/" in //* | */../* | */./* | *//*) bad_manifest '清单里有不该有的路径' ;; esac
  listed="$listed"$'\n'"$member"
  while [ "$member" != "${member%/*}" ]; do
    member="${member%/*}"
    listed_dirs="$listed_dirs$member"$'\n'
  done
done < "$root/MANIFEST.sha256"
found="$(cd "$root" && find . ! -type d | sed 's|^\./||')"
if [ "$(printf '%s\n' "$listed" | LC_ALL=C sort)" != "$(printf '%s\n' "$found" | LC_ALL=C sort)" ]; then bad_manifest '文件和清单列的不一样多'; fi
# Directories too: only the ones the listed files sit in, so no empty or unexpected directory comes along.
found_dirs="$(cd "$root" && find . -mindepth 1 -type d | sed 's|^\./||')"
if [ "$(printf '%s' "$listed_dirs" | LC_ALL=C sort -u)" != "$(printf '%s\n' "$found_dirs" | LC_ALL=C sort)" ]; then bad_manifest '有清单里的文件用不到的目录'; fi
(cd "$root" && sha256sum -c --quiet MANIFEST.sha256 >/dev/null 2>&1) || bad_manifest '有文件的 sha256 不对'
say 'MANIFEST.sha256 核对通过：每个文件都在清单里，sha256 都一致。'
# For bin/clo upgrade: the name every check above accepted. Only after all of them.
if [ "$print_top" -eq 1 ]; then say "TOP=$top"; fi

if [ "$verify_only" -eq 1 ]; then
  say '只核对，没有安装。'
  exit 0
fi

# 5. Into place: a rename inside one directory, onto a name that did not exist a moment ago.
if [ -e "$target" ] || [ -L "$target" ]; then die 1 "$target 已经存在，不覆盖。"; fi
mv -T -- "$root" "$target"
say "已解开：$target"

# 6. The SDK and ws, from the lockfile, with no install script.
say '运行 npm ci --omit=dev --ignore-scripts（只装 QQ SDK 和它依赖的 ws）'
if ! (cd "$target" && PATH="$node_dir:$PATH" "$npm" ci --omit=dev --ignore-scripts); then
  die 5 "npm ci 失败。目录已经解开并核对过：$target。查清原因后在这个目录里重新运行 npm ci --omit=dev --ignore-scripts。"
fi

if [ "$next_steps" -eq 0 ]; then
  say "已装好：$target"
  exit 0
fi

cat <<NEXT

已装好：$target
这一步只做了下载、核对、解包和 npm ci。机器人没有启动，服务也没有装。
服务器版只在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本），真实群没有跑过。
其余只做过离线测试和容器里的安装检查，这不是真实 QQ 验收。

接下来由你自己做（用这个普通用户，在这个目录里；完整说明见目录里的 README.md）：
  cd $target
  1. cp -n .env.example .env && chmod 600 .env
     用编辑器填密钥。不要把密钥贴到聊天或命令行里；这个脚本不读也不写 .env。
  2. cp -n config.example.json config.json && chmod 600 config.json
     再按 README 改（模板已经写好 "runtime": "own"，模式是 dry-run）。
  3. bin/clo apply
  4. bin/clo doctor
  5. bin/clo install            装成 systemd 用户服务（加 --start 同时启动）
  6. sudo loginctl enable-linger <用户>
     你自己运行一次；这个脚本不运行 sudo。不开的话，退出登录后服务会停。
从开发机搬过来（已经有账本和确认）时，不做第 2 步，改用 bin/clo move import <包目录>，
见 README 的“从开发机搬到服务器”。
NEXT
