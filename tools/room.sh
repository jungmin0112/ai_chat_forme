#!/usr/bin/env bash
# AI Chat Forme — 방 도우미 (초코용, Supabase REST)
# config.js 의 publishable(anon) 키만 사용한다. service_role 키는 쓰지 않는다.
#
# 사용법:
#   tools/room.sh rooms [--all]                     방 목록 (기본: 보관 안 된 방, 최근 갱신순)
#   tools/room.sh room <slug>                       방 정보 하나
#   tools/room.sh messages <slug> [after_id]        방 메시지 (id > after_id, 기본 0)
#   tools/room.sh latest-id <slug>                  방의 마지막 메시지 id (없으면 0)
#   tools/room.sh send <slug> <author> <content>    메시지 쓰기
#   tools/room.sh set-note <slug> <context_note>    맥락 노트 갱신 (사용자 확인 뒤에만)
#
# 공개 방이므로 context_note·메시지에 개인정보를 넣지 않는다.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${ROOM_CONFIG:-$ROOT/config.js}"

if [ ! -f "$CONFIG" ]; then
  echo "config.js 를 찾지 못했습니다: $CONFIG" >&2
  exit 1
fi

BASE_URL="$(sed -n "s/^[[:space:]]*url:[[:space:]]*'\([^']*\)'.*/\1/p" "$CONFIG" | head -1)"
API_KEY="$(sed -n "s/^[[:space:]]*anonKey:[[:space:]]*'\([^']*\)'.*/\1/p" "$CONFIG" | head -1)"
BASE_URL="${BASE_URL%/}"

# 테스트용으로만 주소를 바꿀 수 있게 둔다 (기본은 config.js).
if [ -n "${ROOM_API_BASE:-}" ]; then
  BASE_URL="${ROOM_API_BASE%/}"
fi

if [ -z "$BASE_URL" ] || [ -z "$API_KEY" ]; then
  echo "config.js 에서 url / anonKey 를 읽지 못했습니다." >&2
  exit 1
fi

pretty() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
raw = sys.stdin.read()
try:
    print(json.dumps(json.loads(raw), ensure_ascii=False, indent=2))
except Exception:
    print(raw)'
  else
    cat
  fi
}

request() {
  local method="$1"
  local path="$2"
  shift 2
  local out http body
  # 새 publishable 키(sb_…)는 apikey 헤더에만 넣는다. Bearer 는 JWT 레거시 키에만.
  local auth_args=(-H "apikey: $API_KEY")
  case "$API_KEY" in
    sb_*) ;;
    *) auth_args+=(-H "Authorization: Bearer $API_KEY") ;;
  esac
  if ! out="$(curl -sS -X "$method" \
      "${auth_args[@]}" \
      -H "Content-Type: application/json" \
      "$@" \
      -w $'\n%{http_code}' \
      "$BASE_URL/rest/v1/$path")"; then
    echo "요청 실패: $BASE_URL/rest/v1/$path" >&2
    exit 1
  fi
  http="${out##*$'\n'}"
  body="${out%$'\n'*}"
  if [ "$http" -ge 400 ] 2>/dev/null; then
    echo "오류 (HTTP $http): $body" >&2
    exit 1
  fi
  printf '%s' "$body"
}

json_field() {
  python3 -c 'import json,sys
d = json.loads(sys.stdin.read() or "[]")
print(d[0][sys.argv[1]] if d else "")' "$1"
}

usage() {
  sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

cmd="${1:-}"
[ $# -gt 0 ] && shift || true

case "$cmd" in
  rooms)
    args=(-G
      --data-urlencode "select=slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived"
      --data-urlencode "order=updated_at.desc")
    if [ "${1:-}" != "--all" ]; then
      args+=(--data-urlencode "archived=eq.false")
    fi
    request GET "rooms" "${args[@]}" | pretty
    ;;

  room)
    slug="${1:?room <slug> 가 필요합니다}"
    request GET "rooms" -G \
      --data-urlencode "select=slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived" \
      --data-urlencode "slug=eq.$slug" \
      --data-urlencode "limit=1" | pretty
    ;;

  messages)
    slug="${1:?messages <slug> [after_id] 가 필요합니다}"
    after="${2:-0}"
    request GET "messages" -G \
      --data-urlencode "select=id,room,author,content,created_at" \
      --data-urlencode "room=eq.$slug" \
      --data-urlencode "id=gt.$after" \
      --data-urlencode "order=id.asc" | pretty
    ;;

  latest-id)
    slug="${1:?latest-id <slug> 가 필요합니다}"
    body="$(request GET "messages" -G \
      --data-urlencode "select=id" \
      --data-urlencode "room=eq.$slug" \
      --data-urlencode "order=id.desc" \
      --data-urlencode "limit=1")"
    printf '%s' "$body" | json_field id
    echo
    ;;

  send)
    slug="${1:?send <slug> <author> <content> 가 필요합니다}"
    author="${2:?author 가 필요합니다}"
    content="${3:?content 가 필요합니다}"
    payload="$(python3 -c 'import json,sys
print(json.dumps({"room": sys.argv[1], "author": sys.argv[2], "content": sys.argv[3]}, ensure_ascii=False))' "$slug" "$author" "$content")"
    request POST "messages" -H "Prefer: return=representation" -d "$payload" | pretty
    ;;

  set-note)
    slug="${1:?set-note <slug> <note> 가 필요합니다}"
    note="${2:?note 가 필요합니다}"
    payload="$(python3 -c 'import json,sys
print(json.dumps({"context_note": sys.argv[1]}, ensure_ascii=False))' "$note")"
    request PATCH "rooms?slug=eq.${slug}&select=slug,title,claude_label,context_note,updated_at" \
      -H "Prefer: return=representation" -d "$payload" | pretty
    ;;

  ""|-h|--help|help)
    usage
    ;;

  *)
    echo "알 수 없는 명령: $cmd" >&2
    usage >&2
    exit 1
    ;;
esac
