#!/usr/bin/env bash
# 备份本机 Homebrew PostgreSQL 的 construction_watch 库（pg_dump 自定义格式）。
# 用法：bash scripts/backup-db.sh [--out-dir DIR]
#   默认输出到 <项目根>/var/backups/construction_watch-YYYYMMDD-HHMMSS.dump（权限 0600），
#   并仅清理同目录下超过 7 天的 construction_watch-YYYYMMDD-HHMMSS.dump。只读数据库，不改库内数据。
#   数据库连接优先使用环境变量 PGDATABASE/PGHOST/PGPORT/PGUSER/PGPASSFILE 或 DATABASE_URL，
#   缺省连接本机无密码库 construction_watch；不会把连接串或密码传给命令行参数，也不会打印凭据。
set -euo pipefail
umask 077

PG_DUMP=/opt/homebrew/opt/postgresql@16/bin/pg_dump
RETENTION_DAYS=7
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$ROOT/var/backups"

while [ $# -gt 0 ]; do
  case "$1" in
    --out-dir) [ $# -ge 2 ] || { echo "--out-dir 需要目录参数" >&2; exit 2; }; OUT_DIR="$2"; shift 2 ;;
    --out-dir=*) OUT_DIR="${1#--out-dir=}"; shift ;;
    -h|--help) sed -n '2,8p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数：$1（仅支持 --out-dir DIR）" >&2; exit 2 ;;
  esac
done

[ -n "$OUT_DIR" ] || { echo "--out-dir 不能为空" >&2; exit 2; }
case "$OUT_DIR" in
  /*) ;;
  *) OUT_DIR="$PWD/$OUT_DIR" ;;
esac
if [ "$OUT_DIR" != "/" ]; then
  OUT_DIR="${OUT_DIR%/}"
fi

# 拒绝目标目录或非系统祖先路径中的符号链接，防止写入/清理逃逸。
check_no_symlink() {
  local p="$1"
  while [ -n "$p" ] && [ "$p" != "/" ] && [ "$p" != "." ]; do
    if [ -L "$p" ]; then
      case "$p" in
        /tmp|/var|/etc) ;;
        *) echo "安全拦截：输出路径包含符号链接 $p" >&2; exit 1 ;;
      esac
    fi
    local next="${p%/*}"
    [ "$next" != "$p" ] || break
    p="$next"
  done
}
check_no_symlink "$OUT_DIR"

if [ -e "$OUT_DIR" ] && [ ! -d "$OUT_DIR" ]; then
  echo "输出路径已存在且不是目录：$OUT_DIR" >&2
  exit 1
fi

[ -x "$PG_DUMP" ] || { echo "找不到 $PG_DUMP，请先 brew install postgresql@16" >&2; exit 1; }

# 仅在新建目录时设置 700 权限，绝不修改已有目录（如 /tmp 或已有共享备份目录）的权限。
if [ ! -d "$OUT_DIR" ]; then
  mkdir -p -- "$OUT_DIR"
  chmod 700 "$OUT_DIR"
fi

LOCK_DIR="$OUT_DIR/.backup.lock"
[ ! -L "$LOCK_DIR" ] || { echo "安全拦截：锁路径为符号链接 $LOCK_DIR" >&2; exit 1; }

LOCK_ACQUIRED=0
PARTIAL=""
cleanup() {
  if [ -n "$PARTIAL" ] && [ -f "$PARTIAL" ] && [ ! -L "$PARTIAL" ]; then
    rm -f -- "$PARTIAL"
  fi
  if [ "$LOCK_ACQUIRED" -eq 1 ]; then
    rmdir -- "$LOCK_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if ! mkdir -- "$LOCK_DIR" 2>/dev/null; then
  echo "已有备份进程正在运行或存在未清理锁目录：$LOCK_DIR" >&2
  exit 1
fi
LOCK_ACQUIRED=1

PARTIAL="$(mktemp "$OUT_DIR/.construction_watch.partial.XXXXXX")"
chmod 600 "$PARTIAL"

# 在进程参数中绝不暴露 DATABASE_URL 或密码，改为通过 Node URL 标准解析并走 libpq 环境变量（NUL 分隔传递，不用 eval）。
apply_database_env() {
  if [ -z "${DATABASE_URL:-}" ]; then
    export PGDATABASE="${PGDATABASE:-construction_watch}"
    return 0
  fi

  local node_bin=""
  if [ -x /opt/homebrew/bin/node ]; then
    node_bin=/opt/homebrew/bin/node
  elif command -v node >/dev/null 2>&1; then
    node_bin="$(command -v node)"
  else
    echo "找不到 node，无法安全解析 DATABASE_URL" >&2
    exit 1
  fi

  local ok=0 k="" v=""
  while IFS= read -r -d '' k && IFS= read -r -d '' v; do
    if [ "$k" = "__CW_PARSE_OK__" ]; then
      ok=1
      break
    fi
    case "$k" in
      PGHOST|PGPORT|PGDATABASE|PGUSER|PGPASSWORD|PGSSLMODE)
        export "$k=$v"
        ;;
      *)
        echo "内部解析错误：未知变量名" >&2
        exit 1
        ;;
    esac
  done < <("$node_bin" -e '
    const raw = process.env.DATABASE_URL ?? "";
    const fail = (msg) => { process.stderr.write(msg + "\n"); process.exit(1); };
    if (!raw) fail("DATABASE_URL 不能为空");
    if (raw.includes("\0")) fail("DATABASE_URL 包含非法空字符");
    const out = {};
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
      if (!/^[A-Za-z0-9_.-]+$/.test(raw)) fail("DATABASE_URL 格式无效（须为 postgres:// 或 postgresql:// URI）");
      out.PGDATABASE = raw;
    } else {
      let u;
      try { u = new URL(raw); } catch { fail("DATABASE_URL 不是有效的 URI"); }
      if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
        fail("DATABASE_URL 协议无效（仅支持 postgres:// 或 postgresql://）");
      }
      if (u.hash) fail("DATABASE_URL 不允许包含 fragment");
      let host = u.hostname ? decodeURIComponent(u.hostname) : "";
      if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
      if (host.includes(",")) fail("不支持多主机 DATABASE_URL");
      if (host) out.PGHOST = host;
      if (u.port) {
        if (!/^[1-9][0-9]*$/.test(u.port)) fail("DATABASE_URL 端口无效");
        out.PGPORT = u.port;
      }
      if (u.username) out.PGUSER = decodeURIComponent(u.username);
      if (u.password) out.PGPASSWORD = decodeURIComponent(u.password);
      const rawPath = u.pathname.startsWith("/") ? u.pathname.slice(1) : u.pathname;
      if (rawPath) {
        const db = decodeURIComponent(rawPath);
        if (db.includes("/") || db.includes("\0")) fail("DATABASE_URL 库名无效");
        out.PGDATABASE = db;
      }
      const allowed = {
        host: "PGHOST",
        port: "PGPORT",
        user: "PGUSER",
        password: "PGPASSWORD",
        dbname: "PGDATABASE",
        sslmode: "PGSSLMODE",
      };
      for (const [key, val] of u.searchParams.entries()) {
        if (!(key in allowed)) fail("DATABASE_URL 包含不支持的查询参数：" + key);
        if (val.includes("\0")) fail("DATABASE_URL 查询参数包含非法字符");
        if (key === "host" && val.includes(",")) fail("不支持多主机 DATABASE_URL");
        if (key === "port" && (!/^[1-9][0-9]*$/.test(val) || Number(val) > 65535)) {
          fail("DATABASE_URL 端口参数无效");
        }
        if (val !== "") out[allowed[key]] = val;
      }
    }
    if (!out.PGDATABASE) out.PGDATABASE = process.env.PGDATABASE || "construction_watch";
    for (const [key, val] of Object.entries(out)) {
      if (val.includes("\0")) fail("解析结果包含非法空字符");
      process.stdout.write(key + "\0" + val + "\0");
    }
    process.stdout.write("__CW_PARSE_OK__\x001\x00");
  ')

  [ "$ok" -eq 1 ] || exit 1
  export PGDATABASE="${PGDATABASE:-construction_watch}"
  unset DATABASE_URL
}
apply_database_env

"$PG_DUMP" -Fc --no-owner --file "$PARTIAL"
[ -s "$PARTIAL" ] || { echo "备份文件为空，已丢弃" >&2; exit 1; }
chmod 600 "$PARTIAL"

STAMP="$(date +%Y%m%d-%H%M%S)"
FINAL="$OUT_DIR/construction_watch-$STAMP.dump"
if [ -L "$FINAL" ] || [ -e "$FINAL" ]; then
  echo "目标备份文件已存在或为符号链接，已拒绝覆盖：$FINAL" >&2
  exit 1
fi
mv -- "$PARTIAL" "$FINAL"
PARTIAL=""

# 仅清理本脚本生成且超过 7 天的标准时间戳备份，保留人工备份（如 construction_watch-manual.dump）。
while IFS= read -r -d '' f; do
  [ -L "$f" ] && continue
  base="${f##*/}"
  if [[ "$base" =~ ^construction_watch-[0-9]{8}-[0-9]{6}\.dump$ ]]; then
    rm -f -- "$f"
  fi
done < <(find "$OUT_DIR" -maxdepth 1 -type f -mtime +"$RETENTION_DAYS" -print0)

echo "备份完成：${FINAL}（$(wc -c < "$FINAL" | tr -d ' ') 字节）"
