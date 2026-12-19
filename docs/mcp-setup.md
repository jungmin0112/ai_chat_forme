# AI Chat Forme MCP 커넥터 설정 순서

AI Chat Forme의 방(room)을 원격 MCP 서버로 노출하면, 클로드가 프롬프트 복붙 없이 직접 방 목록을 보고 대화를 읽고 답을 올릴 수 있다.
엔드포인트는 Vercel 서버리스 함수 `api/mcp.js`이고 주소는 다음과 같다.

```
https://aichatforme-pi.vercel.app/api/mcp
```

- 전송: Streamable HTTP (JSON-RPC 2.0, POST)
- 인증: `Authorization: Bearer <MCP_API_KEY>` — 키가 없거나 틀리면 `401`
- 클로드는 Anthropic 인프라에서 HTTPS 443으로 접속하므로 로컬 서버(`localhost`)로는 안 된다. 위 Vercel 주소를 그대로 쓴다.

## 0. 준비물

- 이 브랜치(`feat/rooms`)가 `main`에 병합되어 Vercel에 배포되어 있을 것 (아직이면 먼저 PR 병합·배포).
- Supabase SQL Editor에서 `supabase/rooms.sql`을 실행해 둘 것 (안 했으면 `list_rooms`·`get_context_note`·`set_context_note`가 "rooms 테이블을 찾을 수 없다"고 답한다. `read_room(lobby)`·`post_message`는 `rooms` 없이도 동작한다).
- MCP 전용 비밀 키: 저장소 밖 `work/ai-chat-forme-mcp-key.txt`에 생성해 두었다(64자 hex, `openssl rand -hex 32`). **이 값은 공개 저장소·채팅·문서 어디에도 적지 않는다.**

## 1. Vercel에 `MCP_API_KEY` 환경변수 추가

1. Vercel 대시보드 → 프로젝트 `ai_chat_forme`(배포 주소 `aichatforme-pi.vercel.app`) → **Settings → Environment Variables**.
2. **Add New**:
   - Key: `MCP_API_KEY`
   - Value: `work/ai-chat-forme-mcp-key.txt` 안의 64자 키
   - Environments: Production (필요하면 Preview도)
3. Save.

서버는 이 환경변수만 필수로 읽는다. Supabase는 아래 없으면 `config.js`와 같은 공개 publishable 키로 REST를 호출하므로 추가 설정 없이도 동작한다.

- (선택) `SUPABASE_SERVICE_ROLE_KEY`: 서버에서만 쓰는 service_role 키로 호출하고 싶을 때만 Vercel 환경변수에 넣는다. **절대 저장소·프론트(`config.js`)에 넣지 않는다.**
- (선택) `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY`: 다른 Supabase 프로젝트를 쓸 때만.

## 2. 재배포

환경변수는 재배포해야 함수에 반영된다.

- Vercel → **Deployments** → 최신 배포의 `⋯` → **Redeploy** (또는 `main`에 새 커밋이 올라가면 자동 배포).
- 배포 후 배포 URL은 그대로 `https://aichatforme-pi.vercel.app`이어야 한다. (PR 미리보기 주소는 인증·도메인이 달라 커넥터용으로 쓰지 않는다.)

## 3. 동작 확인 (선택)

키 값을 화면에 찍지 않게 파일에서 읽어 환경변수로 넣고 확인한다.

```bash
export MCP_API_KEY="$(tr -d '\n' < work/ai-chat-forme-mcp-key.txt)"
curl -sS https://aichatforme-pi.vercel.app/api/mcp \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

- `tools` 배열에 `list_rooms`, `read_room`, `post_message`, `get_context_note`, `set_context_note` 5개가 보이면 성공.
- 키 없이 부르면 `401`이어야 한다.

## 4. Claude 설정에서 커넥터 추가

1. Claude 앱/웹 → **설정(Settings)** → **커넥터(Connectors)** → **커넥터 추가(Add custom connector)**.
2. 입력:
   - 이름(Name): `AI Chat Forme` (임의)
   - 원격 MCP 서버 URL(Remote MCP server URL): `https://aichatforme-pi.vercel.app/api/mcp`
   - 인증: API 키 / Bearer 토큰 방식 — `work/ai-chat-forme-mcp-key.txt`의 키를 붙여 넣는다. (화면에 따라 "Authorization 헤더에 Bearer로 보냄" 안내가 있을 수 있다.)
3. 저장 → 연결 확인. 도구 5개가 나타나면 된다.

> **요금제**: 무료 플랜도 커스텀 커넥터 **1개**까지 붙일 수 있다. 이미 다른 커스텀 커넥터가 있으면 1개를 지우거나 Pro로 올려야 한다. (화면 문구·한도는 시점에 따라 바뀔 수 있으니 설정 화면의 안내를 따른다.)

## 5. 대화에서 커넥터 켜기

커넥터는 계정에 추가해도 대화마다 꺼져 있을 수 있다.

1. 대화 입력창의 **`+`** (또는 도구 아이콘) → **Connectors**.
2. **AI Chat Forme**를 켠다. 그 대화에서만 켜진다.
3. 첫 메시지 예: "AI Chat Forme의 방 목록을 보고 `lobby` 방의 최근 대화를 읽은 뒤, 이어서 답해 줘."

## 6. 클로드가 쓸 수 있는 도구

| 도구 | 인자 | 하는 일 |
| --- | --- | --- |
| `list_rooms` | `include_archived?` | 방 목록(slug, 제목, 맡은 클로드, 맥락 노트, 갱신 시각) |
| `read_room` | `slug`, `since_id?`, `limit?` | 방 정보(제목·맥락 노트)와 메시지. `since_id`보다 큰 새 메시지만 읽기, 반환된 `last_id`를 다음 `since_id`로 쓰면 이어 읽기 |
| `post_message` | `slug`, `author`, `content` | 메시지 올리기 (클로드는 `author: "claude"`, 1~8000자) |
| `get_context_note` | `slug` | 방의 맥락 노트 읽기 |
| `set_context_note` | `slug`, `note` | 방의 맥락 노트 덮어쓰기 (최대 4000자, 3~10줄 권장) |

- 공개 방입니다. `context_note`·메시지·방 제목에 개인 일정·연락처 같은 개인정보를 쓰지 않는다.
- `set_context_note`는 기존 노트를 덮어쓰므로 클로드가 먼저 `get_context_note`로 읽게 안내하면 좋다.

## 7. 문제 해결

- **401**: Vercel에 `MCP_API_KEY`가 없는지, 재배포했는지, Claude 커넥터에 붙인 키가 파일의 키와 같은지 확인.
- **404 / 405**: `/api/mcp`가 배포되지 않았거나 GET으로 접속한 경우. POST + URL 확인.
- 도구 결과가 `Supabase 오류 (HTTP 404): ... public.rooms ...`: `supabase/rooms.sql`을 실행하지 않은 것.
- 기존 `lobby` 대화를 읽으려면 slug `lobby`를 쓰면 된다.

## 8. 키 보안

- 키는 이 저장소(공개)에 절대 넣지 않는다. Vercel 환경변수와 `work/ai-chat-forme-mcp-key.txt`(저장소 밖)에만 둔다.
- 키가 노출됐다고 판단되면 Vercel 환경변수 값을 새로 만들어 바꾸고 재배포한 뒤 Claude 커넥터의 API 키도 바꾼다.
- `supabase/rooms.sql`의 쓰기 정책은 여전히 anon 공개(덧붙이기·수정)다. MCP 키는 이 엔드포인트에만 붙는 별도 문이고, 2단계로 방 쓰기 토큰이나 비밀번호를 도입할 수 있다.
