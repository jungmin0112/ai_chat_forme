# 폰이 닫혀 있을 때 오는 푸시 알림 계획 (미구현, 이번 라운드 범위 밖)

이번 라운드에는 **화면이 열려 있을 때만** 클로드 답을 알린다(`app.js`: 7초 폴링 → 탭 제목 깜박임 + 짧은 알림음 + 브라우저 Notification). 폰에서 탭이 닫히거나 브라우저가 종료되면 이 방식은 아무것도 할 수 없다. 아래는 그 뒤에 필요한 실제 푸시(Web Push) 구성을 정리한 것이다.

## 1. 왜 화면이 열려 있을 때만 되나

| 방식 | 동작 조건 | 필요한 것 |
| --- | --- | --- |
| 이번 구현(폴링 + Notification API) | 페이지가 열려 있을 때 | 없음 (정적 파일만) |
| Web Push (VAPID + Service Worker) | 브라우저가 살아 있으면 (탭은 닫혀도 됨) | 서버가 구독자에게 푸시를 보내야 함 → Vercel 서버리스 + Supabase Edge Function |
| 텔레그램 봇 | 폰의 텔레그램 앱이 켜져 있으면 | 봇 토큰 + chat_id, 서버가 클로드 메시지 insert를 감지 |

정적 Vercel 사이트에는 페이지가 없으면 알림을 띄울 주체가 없다. 폴링 타이머는 탭이 닫히면 멈춘다. 그래서 서버 쪽에서 "클로드가 메시지를 올렸다"는 사건을 받아 기기로 보내 주어야 한다.

## 2. 구성 요소

### 2-1. VAPID 키

- `npx web-push generate-vapid-keys` 등으로 키 쌍을 만든다.
- 공개키(applicationServerKey)는 프론트 `config.js`에 넣어도 된다.
- **개인키는 절대 저장소에 넣지 않는다.** Supabase Edge Function 시크릿(`VAPID_PRIVATE_KEY`)에만 둔다.

### 2-2. Service Worker `sw.js` (사이트 루트)

- 사이트 루트에 `/sw.js`로 둬야 최상위 범위(`/`)를 잡는다. Vercel 정적 사이트면 루트 파일로 자동 배포된다.
- `push` 이벤트에서 `payload.json()`을 읽어 `self.registration.showNotification(title, { body, tag: 'ai-chat-forme:' + room, data: { room } })`.
- `notificationclick` 이벤트에서 `clients.matchAll` → 열려 있는 탭이 있으면 focus + `postMessage`, 없으면 `clients.openWindow('/?room=' + room)`.
- 아이콘·배지는 `manifest.webmanifest`와 함께 둔다.

### 2-3. 구독 저장 테이블 `supabase/push_subscriptions.sql` (초안)

```sql
create table if not exists public.push_subscriptions (
  id           uuid        primary key default gen_random_uuid(),
  endpoint     text        not null unique,
  p256dh       text        not null,
  auth         text        not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
-- insert/update 는 공개 브라우저에서 등록하므로 anon 허용, select/delete 는 Edge Function(service_role)만.
grant usage on schema public to anon, authenticated;
grant insert, update on public.push_subscriptions to anon, authenticated;
```

- 구독 등록은 `POST /rest/v1/push_subscriptions` (upsert `on_conflict=endpoint`), 해지는 Edge Function에 맡기거나 `delete` 권한을 열지 않고 "만료된 구독은 Edge Function이 404/410 응답 시 정리"하는 쪽이 안전하다.

### 2-4. 프론트 등록 흐름

1. 방 화면의 '답 오면 알림 받기' 버튼(이미 있음)을 누르면 `Notification.requestPermission()` → `granted`일 때 `navigator.serviceWorker.register('/sw.js')` → `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC_KEY })`.
2. 받은 구독 JSON(`endpoint`, `keys.p256dh`, `keys.auth`)을 Supabase REST로 저장한다.
3. iOS Safari는 홈 화면에 추가한 PWA(standalone)에서만 Web Push가 된다(iOS 16.4+). 일반 Safari 탭에서는 안 된다.

### 2-5. 클로드 메시지 insert 감지 → 푸시 발송

Supabase REST/RPC로만 동작하는 환경에서는 Database Webhook이 가장 단순하다.

1. Supabase Dashboard → Database → Webhooks → 새 웹훅.
2. 테이블 `public.messages`, 이벤트 `INSERT`, 조건은 함수에서 `author === 'claude'`일 때만 보낸다(웹훅 필터로 `author=eq.claude`도 가능).
3. 대상: Supabase Edge Function `push-room` (`supabase/functions/push-room/index.ts`).

Edge Function 동작:

- 웹훅 payload(record.id, record.room, record.author, record.content)를 받는다. 웹훅 secret 헤더를 검증한다.
- `record.author`가 `claude`가 아니면 200으로 무시한다.
- `push_subscriptions`를 service_role 키로 읽어 각 구독에 `web-push`(Deno의 `npm:web-push`)로 발송한다.
- 알림 본문: 제목 `클로드 답이 왔어요 · {방 제목}`, 본문은 메시지 앞 120자, `data: { room: record.room }`.
- 404/410 응답이 온 구독은 지운다.
- 필요한 시크릿: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`(mailto: 또는 https:), `WEBHOOK_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`(Edge Function 환경에 자동 제공).
- 비용: Supabase 무료 플랜의 Edge Function 호출 한도 안에서 대화 빈도(하루 수십 건)면 충분하다.

### 2-6. 더 간단한 대안: 텔레그램 봇

- VAPID·Service Worker·iOS PWA 제약 없이 폰 알림을 받을 수 있다.
- 사용자와 봇이 대화를 시작해 chat_id를 받아 두고, 같은 Edge Function(웹훅)에서 `https://api.telegram.org/bot<TOKEN>/sendMessage`만 호출하면 된다. 봇 토큰은 Edge Function 시크릿에만 둔다.
- 단점: 텔레그램 앱 설치가 필요하고, 답장은 여전히 사이트에서 한다.

## 3. 순서 체크리스트 (나중에 할 일)

1. VAPID 키 생성 → Vercel `config.js`에 공개키 추가, Edge Function 시크릿에 개인키 저장.
2. `sw.js`, `manifest.webmanifest` 추가 → 배포.
3. `supabase/push_subscriptions.sql` 실행.
4. 프론트 '알림 받기' 버튼을 `pushManager.subscribe` 등록으로 확장.
5. `supabase/functions/push-room/index.ts` 작성·배포(`supabase functions deploy push-room --no-verify-jwt` 등).
6. Supabase Database Webhook을 `messages` INSERT에 연결.
7. Android Chrome / iOS 홈 화면 PWA에서 실제 수신 확인. 실패 시 410 구독 정리 로그 확인.

## 4. 보안 주의

- VAPID 개인키·웹훅 시크릿·service_role 키는 저장소에 넣지 않는다. `config.js`에는 publishable 키와 VAPID **공개**키만.
- `push_subscriptions`의 endpoint는 기기 고유 비밀에 가깝다. select는 anon에게 열지 않는다.
- 공개 방이므로 푸시 본문에도 개인정보가 실리지 않도록 방 제목·메시지에 개인정보를 쓰지 않는 원칙을 유지한다.
