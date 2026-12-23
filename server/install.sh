#!/usr/bin/env bash
# Installer and verifier for the server release (own runtime, system Node, Debian 12). Run it as the normal user the
# bot will run as, never as root. Two forms.
#
# First install (server layout 2, docs/server-layout.md section 3a): the program goes under ~/.local/share/clo-qq, and the
# configuration and the state get their own directories, outside every release.
#   bash clo-server-install.sh [--version vX.Y.Z[-rcN] | --latest] [--repo <owner/name>]
#   bash clo-server-install.sh --file <tarball> [--sha256-file <file>]
# Unpack only (what bin/clo upgrade calls): one verified release directory in --dir, and nothing else.
#   bash clo-server-install.sh --unpack-only --dir <parent> [--version ... | --latest | --file ...]
# In either form:
#   ... --verify-only        stop after the checks; nothing is unpacked or created and npm is not run
#   ... --print-top          (for bin/clo upgrade) after the checks, print one line TOP=<top-level directory name>
#   ... --no-next-steps      (for bin/clo upgrade) do not print the first-install steps at the end
# --dir without --unpack-only is wrong usage: the old form, which unpacked a release as a directory that also held
# its own .env and state, is no longer produced.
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
# What it checks, in this order, before a release directory is put in place:
#   1. Node (CLO_NODE, or node on PATH, as bin/clo finds it) is within >=24.22.1 <25, and npm is there.
#   2. The tarball's sha256 equals the one in the .sha256 file, and that file names the tarball (with an explicit
#      --sha256-file the name is not compared).
#   3. The tarball lists one top-level directory named clo-server-*, only plain files and directories, and no
#      absolute path, no .. and no unusual character.
#   4. Unpacked in a work folder: MANIFEST.sha256 names every file, every sha256 in it matches, and there is no
#      directory but the ones those files sit in.
# The .sha256 file comes from the same release as the tarball. A match shows the download is intact; it does not show
# who built it. Trust in the release is trust in the GitHub repository it was downloaded from.
#
# What the first install creates, under the home directory of the user who runs it (the locations are fixed:
# XDG_DATA_HOME, XDG_CONFIG_HOME and XDG_STATE_HOME are not followed, and one that points elsewhere is refused):
#   ~/.local/share/clo-qq/releases/clo-server-<version>/   the tarball's content, then npm ci --omit=dev --ignore-scripts,
#                                                          then NODE_MODULES.sha256, the list of what npm ci left
#   ~/.config/clo-qq/  and  ~/.local/state/clo-qq/         empty, owner only; the user's files and the bot's state
#   ~/.local/share/clo-qq/clo-base.json                    the marker by which the program knows this layout
#   ~/.local/share/clo-qq/current -> releases/clo-server-<version>    written last of the three, by a rename
#   ~/.local/bin/clo -> ~/.local/share/clo-qq/current/bin/clo         the last step; an own older link is replaced
# in that order. The install is all of it or nothing: when a step fails, whichever it is (a check, npm ci, the marker,
# current, the clo link), the script removes what this run created and exits non-zero. That is the release directory,
# current, the marker, and every directory this run made, ancestors such as ~/.local and ~/.local/share included, as
# far as they are empty (rmdir, never more: a file the owner put into one of them in the meantime keeps that directory).
# A directory of the layout that was there before is made owner only (chmod go-rwx) and gets its old mode back. Nothing
# that was there before the run is removed, and ~/.local/bin/clo is never removed: making it is the last step that can
# fail, and a failed rename leaves an older link as it was. Something else at ~/.local/bin/clo (a file, a directory, a
# link that does not point into this install) is refused before anything is downloaded or created.
# Not covered: a run that is killed (SIGKILL, power loss) can leave a release directory and no current; the next run
# refuses that directory by name and deletes nothing.
# One install per user: when current exists the script refuses, and upgrading is bin/clo upgrade.
# It prints the steps left to the user. It does not start the bot and does not install the service.
#
# It never runs as root and never asks for root rights, changes no system setting and no shell profile, does not
# install Node, and never reads, prints or writes a key: .env is the user's to create. It refuses to overwrite an
# existing directory. Proxy variables are dropped as in bin/clo, so curl and npm connect directly; a tarball fetched
# some other way goes through --file.
# Layout 2 was installed on a real server once (2026-12-17, v1.0.0-rc3, one sample, test group only); beyond that
# this script has offline tests and a container check of the install.
#
# Exit codes:
#   0  done (or, with --verify-only, every check passed)
#   1  refused before anything was unpacked: root, Node or npm missing or out of range, a tool missing, no HOME, an
#      XDG_*_HOME set elsewhere, already installed, a bad --dir, the target directory exists; on a first install
#      also: one of the layout's directories is not a directory or not this user's, a marker this script did not
#      write, and ~/.local/bin is not a directory or cannot be written, or ~/.local/bin/clo is something else (these
#      before any download). Also, on a first install, a directory, the marker, the current link or the clo link
#      could not be made, after npm ci or before it: everything this run created is removed
#   2  wrong usage (also: run by sh instead of bash)
#   3  a download failed; nothing this run created is left
#   4  a check failed (checksum, listing or manifest); nothing this run created is left, the directories it made on
#      the way included
#   5  npm ci failed, or the list of node_modules (NODE_MODULES.sha256, written after npm ci in either form) could
#      not be written. First install: everything this run created is removed. --unpack-only: the release directory is
#      left in place, verified (bin/clo upgrade relies on that)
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
# The marker of server layout 2 in the program base: BASE_MARKER and BASE_MARKER_TEXT of src/clo-plugin/lib/core/config.js.
BASE_MARKER='clo-base.json'
# The list of node_modules written after npm ci (MODULES_LISTING and MODULES_LINE in src/cli/doctor.mjs).
MODULES_LISTING='NODE_MODULES.sha256'
MODULES_LINE_RE='^([0-9a-f]{64}|link:[A-Za-z0-9._@+/-]+)  node_modules/[A-Za-z0-9._@+/-]+$'
BASE_MARKER_TEXT='{"layout":"xdg","v":1}'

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
  bash clo-server-install.sh [--version <标签> | --latest] [--repo <owner/name>]
      第一次安装：下载一个发布，核对后装到 ~/.local/share/clo-qq（程序）；配置放 ~/.config/clo-qq，
      状态放 ~/.local/state/clo-qq，位置是固定的。一个用户只装一份；已经装过的，升级用 clo upgrade。
      下载哪一版：
        --version <标签>  指定的那一版，标签写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）；
        --latest          最新的正式发布（预发布不算“最新”）；
        都不写            这份脚本所属的那一版（从发布页下载的脚本里写着版本）；脚本里没写版本时是最新的正式发布。
  bash clo-server-install.sh --file <压缩包> [--sha256-file <文件>]
      第一次安装，但不下载：核对并安装已经在本机的压缩包。校验文件默认是 <压缩包>.sha256。
  bash clo-server-install.sh --unpack-only --dir <上级目录> [--version <标签> | --latest | --file <压缩包>]
      只把一个发布核对后解开到 <上级目录> 并运行 npm ci，别的什么都不建（clo upgrade 用的就是这个）。
  加 --verify-only：只核对，什么都不解开、不建，不运行 npm。
  --print-top 和 --no-next-steps 是给 clo upgrade 用的（打印顶层目录名；不打印首次安装的步骤）。
  --dir 只和 --unpack-only 一起用：以前“解开到 --dir、配置和状态也放在那个目录里”的装法不再提供。
要先自己装好 Node 24（>=24.22.1 <25）。用普通用户运行，不要用 root。
USAGE
}

version=''
file=''
sha_file=''
dir=''
unpack_only=0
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
    --unpack-only)
      unpack_only=1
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
if [ -n "$dir" ] && [ "$unpack_only" -eq 0 ]; then
  usage >&2
  die 2 '--dir 只和 --unpack-only 一起用。第一次安装不带 --dir：程序固定装在 ~/.local/share/clo-qq。'
fi
if [ "$unpack_only" -eq 1 ] && [ -z "$dir" ]; then die 2 '--unpack-only 要和 --dir <上级目录> 一起用。'; fi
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
if [ "$verify_only" -eq 0 ] && [ "$unpack_only" -eq 0 ]; then
  need ln
  need readlink
  need rmdir
fi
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

# A directory under the home directory, with whichever of its ancestors are missing. Every directory this makes is
# recorded, deepest first, so the undo can remove exactly those (rmdir: only when empty). The paths match NAME_RE, so
# the list is split on spaces.
make_dir() {
  local d="$1" todo=''
  while [ "$d" != "$home" ] && [ ! -d "$d" ]; do
    todo="$d $todo"
    d="${d%/*}"
  done
  for d in $todo; do
    mkdir -- "$d" || return 1
    made_dirs="$d $made_dirs"
  done
}
# One of the four directories of the layout. Made by this run it is owner only by the umask. One that was there before
# (checked further up: a real directory of this user) loses whatever access group and others had; the owner's own
# bits are left as they are, and the mode it had is kept for the undo.
layout_dir() {
  local d="$1" was
  if [ ! -d "$d" ]; then
    make_dir "$d" || die 1 "建不了 $d。"
    return 0
  fi
  if [ -z "$(find "$d" -maxdepth 0 -perm /077 2>/dev/null)" ]; then return 0; fi
  was="$(find "$d" -maxdepth 0 -printf '%m' 2>/dev/null)" || die 1 "读不出 $d 的权限。"
  chmod go-rwx -- "$d" || die 1 "改不了 $d 的权限（它要只有你自己能访问）。"
  old_modes="$was:$d $old_modes"
  say "已把 $d 改成只有你自己能访问（去掉了同组和其他用户的权限，原来是 $was）。"
}
# What is at ~/.local/bin/clo: nothing or a dangling name of ours (made), a link into this base (replaced), or
# anything else (foreign), which is the user's and is never touched.
bin_link_state() {
  local was d b brest base_real rest=''
  bin_state=made
  if [ -L "$bin_link" ]; then
    # Where the link points: the directory of its target, resolved (through current, so it ends inside releases/). A
    # link left by an earlier install can point to a current that is gone: then the part of the path that exists is
    # resolved and the rest is taken as written, unless the rest has a .. in it.
    was="$(readlink -- "$bin_link" 2>/dev/null || true)"
    case "$was" in /*) ;; *) was="$bin_dir/$was" ;; esac
    d="${was%/*}"
    while [ -n "$d" ] && [ ! -d "$d" ]; do
      rest="/${d##*/}$rest"
      d="${d%/*}"
    done
    d="$(CDPATH='' cd -P -- "${d:-/}" 2>/dev/null && pwd -P)" || d=''
    # The base as a real path too, resolved the same way (the part that exists, then the rest as written): ~/.local or
    # ~/.local/share may be a link, and d is resolved.
    base_real="$base"
    b="$base"
    brest=''
    while [ -n "$b" ] && [ ! -d "$b" ]; do
      brest="/${b##*/}$brest"
      b="${b%/*}"
    done
    b="$(CDPATH='' cd -P -- "${b:-/}" 2>/dev/null && pwd -P)" && base_real="$b$brest"
    bin_state=foreign
    case "$rest/" in
      */../*) ;;
      *) case "$d$rest/" in "$base"/*|"$base_real"/*) bin_state=replaced ;; esac ;;
    esac
  elif [ -e "$bin_link" ]; then
    bin_state=foreign
  fi
}

work=''
sha_explicit=0
# On every exit. It removes the work folder, and on a first install that did not finish it undoes what this run made:
# current, the marker and the release directory are moved into the work folder (so the one rm below stays the only
# one, and it only ever deletes a folder this run made with mktemp), then the directories this run made are removed
# as far as they are empty, deepest first, and a directory whose mode was changed gets its mode back. A current this
# run did not make is never moved, and then the marker stays too: another install owns them. ~/.local/bin/clo is not
# touched: making it is the last step that can fail. Nothing here may change the exit code of the script.
cleanup() {
  local undone=0 d m
  if [ "$first" -eq 1 ] && [ "$installed" -eq 0 ] && [ -n "$work" ] && [ -d "$work" ]; then
    if [ "$made_current" -eq 1 ] && [ -L "$base/current" ]; then mv -T -- "$base/current" "$work/undo-current" 2>/dev/null || true; fi
    if [ "$made_marker" -eq 1 ] && [ -f "$base/$BASE_MARKER" ] && [ ! -L "$base/current" ] && [ ! -e "$base/current" ]; then mv -T -- "$base/$BASE_MARKER" "$work/undo-marker" 2>/dev/null || true; fi
    if [ "$placed" -eq 1 ]; then
      mv -T -- "$target" "$work/undo-release" 2>/dev/null || true
      undone=1
    fi
  fi
  # A tarball can hold a directory its owner cannot write; make the work folder deletable first.
  if [ -n "$work" ] && [ -d "$work" ]; then
    chmod -R u+rwX -- "$work" 2>/dev/null || true
    rm -rf -- "$work" || true
  fi
  if [ "$first" -eq 1 ] && [ "$installed" -eq 0 ]; then
    for d in $made_dirs; do rmdir -- "$d" 2>/dev/null || true; done
    for m in $old_modes; do chmod "${m%%:*}" -- "${m#*:}" 2>/dev/null || true; done
  fi
  if [ "$undone" -eq 1 ]; then
    if [ -e "$target" ] || [ -L "$target" ]; then
      printf '%s\n' "没能撤干净：$target 还在。确认里面没有你放的东西后，自己删掉这一个目录，再运行这个脚本。" >&2
    else
      printf '%s\n' '这次安装建的东西已经撤掉（发布目录、current、clo-base.json 和这次新建的空目录）；原来就有的没有动，改过权限的目录也改回去了。查清原因后重新运行这个脚本。' >&2
    fi
  fi
}

# Where the release goes. With --verify-only nothing goes anywhere, and the work folder is under the temp directory.
# first: this run is a first install (neither --verify-only nor --unpack-only).
first=0
parent=''
base=''
home=''
config_dir=''
state_dir=''
target=''
placed=0
made_dirs=''
old_modes=''
made_marker=0
made_current=0
installed=0
bin_dir=''
bin_link=''
bin_target=''
bin_state=made
exists_hint='已经存在，不覆盖。'
if [ "$verify_only" -eq 1 ]; then
  work_base="${TMPDIR:-/tmp}"
elif [ "$unpack_only" -eq 1 ]; then
  [ -d "$dir" ] || die 1 '--dir 指的目录不存在。先建好它。'
  parent="$(CDPATH='' cd -P -- "$dir" && pwd -P)" || die 1 '进不了 --dir 指的目录。'
  [ -w "$parent" ] || die 1 '--dir 指的目录不能写。'
  if ! [[ "$parent/" =~ $NAME_RE ]]; then die 1 '目录路径只能用字母、数字和 . _ / @ + -，不能有空格、%、$、\。换一个目录。'; fi
else
  first=1
  # The three locations are the defaults under HOME, always (docs/server-layout.md section 2). The program finds
  # its configuration and state the same way, so a HOME that is missing leaves nowhere to install to.
  case "${HOME:-}" in
    /*) ;;
    *) die 1 '没有 HOME（或者它不是绝对路径），不知道装到哪里。用要运行可洛的那个普通用户登录后再运行这个脚本。' ;;
  esac
  [ -d "$HOME" ] || die 1 'HOME 指的目录不存在，不知道装到哪里。用要运行可洛的那个普通用户登录后再运行这个脚本。'
  home="$(CDPATH='' cd -P -- "$HOME" && pwd -P)" || die 1 '进不了 HOME 指的目录。'
  [ -w "$home" ] || die 1 'HOME 指的目录不能写。'
  if ! [[ "$home/" =~ $NAME_RE ]]; then die 1 '主目录的路径只能用字母、数字和 . _ / @ + -，不能有空格、%、$、\。换一个用户。'; fi
  # An XDG_*_HOME that points somewhere else is not followed by anything here, and the user should know that before
  # files are written: the same refusal as clo install (xdgHomesElsewhere in src/clo-plugin/lib/core/config.js).
  # Compared as directories, not as text (the program compares with path.resolve): a value that exists is where cd -P
  # says it is; one that does not exist is its text without doubled slashes, /. segments and trailing slashes.
  elsewhere=''
  real_dir() {
    local p="$1"
    if [ -d "$p" ] && (CDPATH='' cd -P -- "$p" 2>/dev/null && pwd -P); then return 0; fi
    while [[ "$p" == *//* ]]; do p="${p//\/\//\/}"; done
    while [[ "$p" == */./* ]]; do p="${p//\/.\//\/}"; done
    while [ "$p" != / ] && { [ "${p%/}" != "$p" ] || [ "${p%/.}" != "$p" ]; }; do
      p="${p%/.}"
      p="${p%/}"
    done
    printf '%s\n' "${p:-/}"
  }
  same_dir() {
    local a
    a="$(real_dir "$1")"
    [ "$a" = "$(real_dir "$home/$2")" ] || [ "$a" = "$(real_dir "$HOME/$2")" ]
  }
  if [ -n "${XDG_DATA_HOME:-}" ] && ! same_dir "$XDG_DATA_HOME" .local/share; then elsewhere="$elsewhere XDG_DATA_HOME"; fi
  if [ -n "${XDG_CONFIG_HOME:-}" ] && ! same_dir "$XDG_CONFIG_HOME" .config; then elsewhere="$elsewhere XDG_CONFIG_HOME"; fi
  if [ -n "${XDG_STATE_HOME:-}" ] && ! same_dir "$XDG_STATE_HOME" .local/state; then elsewhere="$elsewhere XDG_STATE_HOME"; fi
  if [ -n "$elsewhere" ]; then
    die 1 "这个 shell 设了${elsewhere}，指向默认位置以外的目录。可洛的程序、配置和状态固定在 ~/.local/share/clo-qq、~/.config/clo-qq、~/.local/state/clo-qq，不跟这些变量走。先 unset${elsewhere} 再运行。"
  fi
  base="$home/.local/share/clo-qq"
  config_dir="$home/.config/clo-qq"
  state_dir="$home/.local/state/clo-qq"
  parent="$base/releases"
  # One install per user. current is what an install is; without it a base holds at most a release left by a run
  # that failed, which is refused by name further down.
  if [ -e "$base/current" ] || [ -L "$base/current" ]; then
    die 1 "这个用户已经装过了（$base/current 已经存在），不再装一份。升级用 clo upgrade（见 README）；~/.local/bin 不在 PATH 里时用 $base/current/bin/clo upgrade。"
  fi
  for d in "$base" "$parent" "$config_dir" "$state_dir"; do
    if { [ -e "$d" ] || [ -L "$d" ]; } && { [ ! -d "$d" ] || [ -L "$d" ]; }; then die 1 "$d 已经存在，但不是目录，不动它。先把它挪开。"; fi
    # These four are made owner only; that takes a directory of this user.
    if [ -d "$d" ] && [ ! -O "$d" ]; then die 1 "$d 已经存在，但不是这个用户的目录，不动它，也不安装。"; fi
  done
  # A marker that is already there must be this layout's own (a run that failed after writing it); anything else is
  # not overwritten.
  if [ -e "$base/$BASE_MARKER" ] || [ -L "$base/$BASE_MARKER" ]; then
    marker_now=''
    if [ -f "$base/$BASE_MARKER" ] && [ ! -L "$base/$BASE_MARKER" ]; then marker_now="$(cat -- "$base/$BASE_MARKER" 2>/dev/null || true)"; fi
    if [ "$marker_now" != "$BASE_MARKER_TEXT" ]; then die 1 "$base/$BASE_MARKER 已经存在，内容不是这个脚本写的，不覆盖。先把它挪开。"; fi
  fi
  # ~/.local/bin/clo is part of the install: without it the install fails. So what is known to stand in its way
  # is refused here, before anything is downloaded or created. A ~/.local/bin that is a link to a directory is fine.
  bin_dir="$home/.local/bin"
  bin_link="$bin_dir/clo"
  bin_target="$base/current/bin/clo"
  if { [ -e "$bin_dir" ] || [ -L "$bin_dir" ]; } && [ ! -d "$bin_dir" ]; then die 1 "$bin_dir 已经存在，但不是目录，不动它。先把它挪开。"; fi
  bin_link_state
  if [ "$bin_state" = foreign ]; then
    die 1 "$bin_link 已经存在，不是指向这份安装（$base）的链接，不动它，也不安装。安装要在这个名字上建 clo 的链接：先把它挪开或改名，再运行这个脚本。"
  fi
  if [ -d "$bin_dir" ] && [ ! -w "$bin_dir" ]; then die 1 "$bin_dir 不能写，建不了 clo 的链接，不安装。"; fi
  # Only a run that was killed leaves this (a run that fails removes what it made).
  exists_hint='已经存在，不覆盖：它是上一次没有装完留下的（没有 current），这个脚本不删它。确认里面没有你放的东西后，自己删掉这一个目录，再运行这个脚本。'
fi
if [ -n "$parent" ] && [ -n "$version" ] && { [ -e "$parent/clo-server-$version" ] || [ -L "$parent/clo-server-$version" ]; }; then
  die 1 "$parent/clo-server-$version $exists_hint"
fi
# From here on the script creates things; whatever a first install made is undone when it does not finish.
trap cleanup EXIT
if [ "$first" -eq 1 ]; then
  # The base and releases/ now, because the work folder must be on the file system of the release directory (the last
  # step is a rename).
  layout_dir "$base"
  layout_dir "$parent"
  [ -w "$parent" ] || die 1 "$parent 不能写。"
fi
if [ -n "$parent" ]; then work_base="$parent"; fi
work="$(mktemp -d "$work_base/.clo-install.XXXXXX")" || die 1 '建不了临时目录。'

# 1. The tarball and its checksum file.
if [ -z "$file" ]; then
  if [ -n "$version" ]; then url_base="https://github.com/$repo/releases/download/$version"; else url_base="https://github.com/$repo/releases/latest/download"; fi
  tarball="$work/$ASSET"
  sha_file="$work/$ASSET.sha256"
  if [ "$own_version" -eq 1 ]; then
    say "这份安装脚本属于 $version，装的就是这一版。要装别的版本用 --version <标签>，要装最新的正式发布用 --latest。"
  elif [ -z "$version" ]; then
    say '装最新的正式发布（预发布不算“最新”；还没有正式发布时下载会失败，那时用 --version <标签> 指明预发布）。'
  fi
  say "下载 $url_base/$ASSET"
  # -q first: no curlrc, so no proxy or other setting comes from the user's files. https only, redirects included.
  fetch() {
    curl -q --fail --location --proto '=https' --proto-redir '=https' --silent --show-error --output "$2" "$url_base/$1" \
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
  head="${line%%/*}"
  if [ -z "$top" ]; then top="$head"; elif [ "$head" != "$top" ]; then bad_listing '顶层不止一个目录'; fi
done <<< "$names"
if ! [[ "$top" =~ $TOP_RE ]]; then bad_listing '顶层目录不叫 clo-server-*'; fi
if [ -n "$version" ] && [ "$top" != "clo-server-$version" ]; then bad_listing "顶层目录不是 clo-server-$version"; fi

if [ "$verify_only" -eq 0 ]; then
  target="$parent/$top"
  if [ -e "$target" ] || [ -L "$target" ]; then die 1 "$target $exists_hint"; fi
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

# 5. Into place. A first install makes the configuration and the state directory first (owner only, by the umask),
# so nothing of this layout is missing once the release directory is there. Then a rename inside one directory, onto a
# name that did not exist a moment ago.
if [ "$first" -eq 1 ]; then
  layout_dir "$config_dir"
  layout_dir "$state_dir"
fi
if [ -e "$target" ] || [ -L "$target" ]; then die 1 "$target $exists_hint"; fi
mv -T -- "$root" "$target"
placed=1
say "已解开：$target"

# 6. The SDK and ws, from the lockfile, with no install script.
say '运行 npm ci --omit=dev --ignore-scripts（只装 QQ SDK 和它依赖的 ws）'
if ! (cd "$target" && PATH="$node_dir:$PATH" "$npm" ci --omit=dev --ignore-scripts); then
  if [ "$first" -eq 1 ]; then
    die 5 "npm ci 失败，安装没有完成。原因看上面 npm 的输出。"
  fi
  die 5 "npm ci 失败。目录已经解开并核对过：$target。查清原因后在这个目录里重新运行 npm ci --omit=dev --ignore-scripts。"
fi

# 6b. What npm ci left, listed: one line per file ("<sha256>  <path>") and per link ("link:<target>  <path>"), whole
# lines in byte order. The program checks node_modules against it before it starts and before a switch to this
# release (MODULES_LISTING in src/cli/doctor.mjs). It records what was installed here, not who built it.
modules_failed() {
  if [ "$first" -eq 1 ]; then die 5 "npm ci 做完了，但 node_modules 的清单没有写成（$1），安装没有完成。"; fi
  die 5 "npm ci 做完了，但 node_modules 的清单没有写成（$1）。目录：$target。查清原因后，自己删掉这一个目录，再重新运行。"
}
if [ ! -d "$target/node_modules" ] || [ -L "$target/node_modules" ]; then modules_failed 'node_modules 不是目录'; fi
odd="$(cd "$target" && find node_modules ! -type f ! -type d ! -type l -print -quit)" || modules_failed '读不了 node_modules'
if [ -n "$odd" ]; then modules_failed '里面有不是文件、目录或链接的东西'; fi
(cd "$target" && { find node_modules -type f -exec sha256sum -- {} + && find node_modules -type l -printf 'link:%l  %p\n'; } | LC_ALL=C sort > "$work/$MODULES_LISTING") || modules_failed '算不出校验值'
if [ ! -s "$work/$MODULES_LISTING" ]; then modules_failed '清单是空的'; fi
while IFS= read -r line; do
  [[ "$line" =~ $MODULES_LINE_RE ]] || modules_failed '有名字带特殊字符的文件'
done < "$work/$MODULES_LISTING"
mv -T -- "$work/$MODULES_LISTING" "$target/$MODULES_LISTING" || modules_failed '写不进发布目录'
say "node_modules 的清单已写好：$MODULES_LISTING"

if [ "$first" -eq 0 ]; then
  say "已装好：$target"
  if [ "$next_steps" -eq 1 ]; then say '只解开了这一个目录（--unpack-only）：没有建 current、配置目录和状态目录，也没有建 clo 的链接。'; fi
  exit 0
fi

# 7. The marker, then current. The program reads the marker to know this layout and refuses to run while current is
# missing, so current is the last of the two and is put in place by a rename: it is either absent or complete.
if [ ! -e "$base/$BASE_MARKER" ]; then made_marker=1; fi
if ! printf '%s\n' "$BASE_MARKER_TEXT" > "$base/$BASE_MARKER"; then die 1 "写不了 $base/$BASE_MARKER，安装没有完成。"; fi
if [ -e "$base/current" ] || [ -L "$base/current" ]; then die 1 "$base/current 在安装过程中出现了（另一次安装？），不覆盖，安装没有完成。"; fi
if ! ln -s -- "releases/$top" "$work/current" || ! mv -T -- "$work/current" "$base/current"; then
  die 1 "建不了 $base/current，安装没有完成。"
fi
made_current=1

# 8. ~/.local/bin/clo: made when the name is free, replaced (by a rename) when it is a link into this base. It is part
# of the install: when it cannot be made the install fails and is undone. No shell profile is edited. This is the last
# step that can fail, so the undo never has a clo link to take back.
bin_link_state
if [ "$bin_state" = foreign ]; then die 1 "$bin_link 在安装过程中出现了，不覆盖，安装没有完成。"; fi
make_dir "$bin_dir" 2>/dev/null || die 1 "建不了 $bin_dir，安装没有完成。"
if ! ln -s -- "$bin_target" "$work/clo" || ! mv -T -- "$work/clo" "$bin_link"; then die 1 "建不了 $bin_link，安装没有完成。"; fi
installed=1
if [ "$bin_state" = replaced ]; then bin_line="已换掉指向这里的旧链接：$bin_link -> $bin_target"; else bin_line="已建链接：$bin_link -> $bin_target"; fi
how_line='下面写的 clo 就是 ~/.local/bin/clo；~/.local/bin 不在 PATH 里时（command -v clo 没有输出），'

if [ "$next_steps" -eq 0 ]; then
  say "已装好：$target"
  say "$bin_line"
  exit 0
fi

cat <<NEXT

已装好：$target
  程序：$base（current 指向正在用的版本；发布目录里只有程序，不要往里放东西）
  配置：$config_dir（.env、config.json 放这里）
  状态：$state_dir（账本、日志等，程序自己写）
$bin_line
这一步只做了下载、核对、解包、npm ci 和上面这些目录、链接。机器人没有启动，服务也没有装。
现在这种布局在真实服务器上装过一次（2026-12-17，v1.0.0-rc3，一次样本，只在测试群里），
clo upgrade 在真实服务器上跑过两次（2026-12-17，各一次样本）；--rollback 和 clo uninstall 还没有在真实服务器上跑过。
更早的一次真实运行（2026-12-15，一次样本，只在测试群里）用的是旧布局（程序、配置和状态在同一个目录里），不算这种布局的验证。
真实群的验收没有做完。这不是真实 QQ 验收。

接下来由你自己做（用这个普通用户；完整说明见 $base/current/README.md）。
$how_line
把 clo 换成 ~/.local/share/clo-qq/current/bin/clo。这个脚本不改任何 shell 配置。
  1. cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env
     用编辑器填密钥。不要把密钥贴到聊天或命令行里；这个脚本不读也不写 .env。
  2. cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json && chmod 600 ~/.config/clo-qq/config.json
     再按 README 改（模板已经写好 "runtime": "own"，模式是 dry-run）。
  3. clo apply
  4. clo doctor
  5. clo install            装成 systemd 用户服务（加 --start 同时启动）
  6. sudo loginctl enable-linger <用户>
     你自己运行一次；这个脚本不运行 sudo。不开的话，退出登录后服务会停。
从开发机，或者从旧布局的目录（clo-server-<版本>/，配置和状态在里面）搬过来（已经有账本和确认）时，
不做第 2 步，改用 clo move import <包目录>，见 README 的“从开发机搬到服务器”。
以后升级用 clo upgrade，不再运行这个脚本。
NEXT
