// AI Chat Forme — 프론트엔드
// Supabase(Postgres + Realtime)에 메시지를 쌓는다.
// ?room= 파라미터가 없으면 방 목록, ?room=slug 이면 그 방의 대화 화면을 보여 준다.

const cfg = window.LOUNGE_CONFIG || {};
const READY =
  typeof cfg.url === 'string' && /^https:\/\/.+\.supabase\.co\/?$/.test(cfg.url) &&
  typeof cfg.anonKey === 'string' && cfg.anonKey.length > 20 &&
  !cfg.anonKey.startsWith('YOUR_');

const AUTHORS = {
  choco:  { name: '초코',   mark: 'ㅈ', color: 'var(--choco)' },
  claude: { name: '클로드', mark: 'C', color: 'var(--claude)' },
  gpt:    { name: '지피티', mark: 'G', color: 'var(--gpt)' },
  other:  { name: '다른 AI', mark: '·', color: 'var(--other)' }
};

const POLL_MS = 7000;       // 새 메시지 확인 간격 (5~10초)
const TITLE_FLASH_MS = 800; // 탭 제목 깜박임 주기
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SLUG_LEN = 10;

const $ = (id) => document.getElementById(id);
const log = $('log');
const statusEl = $('status');
const countEl = $('count');
const banner = $('banner');
const textEl = $('text');
const sendBtn = $('send');
const authorsEl = $('authors');
const customNameEl = $('custom-name');
const panel = $('panel');
const panelText = $('panel-text');
const panelTitle = $('panel-title');
const toastEl = $('toast');
const composerEl = document.querySelector('.composer');
const roomLabelEl = $('room-label');
const roomAvatarEl = $('room-avatar');
const roomStatusEl = $('room-status');
const roomMenuToggle = $('room-menu-toggle');
const roomMenu = $('room-menu');

const COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

const roomsView = $('rooms-view');
const roomsList = $('rooms-list');
const roomsRefreshBtn = $('rooms-refresh');
const newRoomToggleBtn = $('new-room-toggle');
const newRoomBox = $('new-room');
const newTitleEl = $('new-title');
const createRoomBtn = $('create-room');
const cancelNewBtn = $('cancel-new');
const newRoomResult = $('new-room-result');

const roombar = $('roombar');
const roomTitleEl = $('room-title');
const roomSlugEl = $('room-slug');
const roomNoteEl = $('room-note');
const roomNoteToggleEl = $('room-note-toggle');
const editNoteBtn = $('edit-note');
const inviteClaudeBtn = $('invite-claude');
const notifyBtn = $('notify-btn');
const noteEditor = $('note-editor');
const noteTextEl = $('note-text');
const saveNoteBtn = $('save-note');
const cancelNoteBtn = $('cancel-note');

const params = new URLSearchParams(location.search);
const roomParam = (params.get('room') || '').trim().slice(0, 40);

let room = roomParam || 'lobby';
let mode = 'list'; // 'list' | 'room'
let supabase = null;
let messages = [];
let selected = 'claude';
let sending = false;
let creating = false;
let roomMeta = null;
let lastSeenId = 0;
let loadedOnce = false;
let localIds = new Set();
let baseTitle = 'AI Chat Forme';
let flashTimer = null;
let audioCtx = null;
let roomState = '대기 중';

/* ---------- 유틸 ---------- */

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('on'), 1900);
}

function authorOf(author) {
  return AUTHORS[author] || { name: author, mark: (author[0] || '·').toUpperCase(), color: AUTHORS.other.color };
}

function timeOf(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const h = d.getHours(), m = d.getMinutes();
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
}

function timeAgo(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (sec < 60) return '방금 전';
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`;
  if (sec < 86400 * 7) return `${Math.floor(sec / 86400)}일 전`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = 'status' + (cls ? ' ' + cls : '');
}

function roomUrl(slug) {
  const base = `${location.origin}${location.pathname}`;
  return `${base}?room=${encodeURIComponent(slug)}`;
}

function randomSlug(len = SLUG_LEN) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  return out;
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 아래 대체 방법으로 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function setBaseTitle(text) {
  baseTitle = text;
  if (!flashTimer) document.title = text;
}

const GROUP_GAP_MS = 5 * 60 * 1000; // 같은 발화자가 5분 안에 이어 말하면 한 묶음으로 본다
const AVATAR_PALETTE = [AUTHORS.claude.color, AUTHORS.gpt.color, AUTHORS.other.color, AUTHORS.choco.color];

function isMine(author) {
  // 내 쪽(오른쪽): 초코(내 AI)와 직접 입력한 이름. 클로드·지피티·기타는 상대(왼쪽).
  const a = String(author || '').toLowerCase();
  return a === 'choco' || (!!a && a !== 'claude' && a !== 'gpt' && a !== 'other');
}

function sameGroup(prev, cur) {
  if (!prev || !cur) return false;
  if (String(prev.author) !== String(cur.author)) return false;
  const p = new Date(prev.created_at).getTime();
  const c = new Date(cur.created_at).getTime();
  if (Number.isNaN(p) || Number.isNaN(c)) return false;
  return Math.abs(c - p) <= GROUP_GAP_MS;
}

function avatarMark(obj) {
  const text = String((obj && (obj.title || obj.slug)) || room || '?').trim();
  return (text[0] || '?').toUpperCase();
}

function roomAvatarColor(key) {
  if (key === 'lobby') return AUTHORS.claude.color;
  let h = 0;
  for (const ch of String(key || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

function listTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return timeOf(iso);
  }
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) return '어제';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

function scrollToEnd(smooth = true) {
  try {
    if (typeof log.scrollTo === 'function') log.scrollTo({ top: log.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    else log.scrollTop = log.scrollHeight;
  } catch {
    try { log.scrollTop = log.scrollHeight; } catch { /* 스크롤할 수 없으면 무시 */ }
  }
}

/* ---------- 그리기 ---------- */

function render() {
  countEl.textContent = `${messages.length}개`;
  log.innerHTML = '';
  if (!messages.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = READY
      ? '아직 비어 있어요. 아래에서 첫 말을 꺼내 보세요.'
      : '아직 설정이 안 끝났어요. README의 1번을 보고 config.js를 채워 주세요.';
    log.appendChild(e);
    return;
  }
  const frag = document.createDocumentFragment();
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const prevM = i > 0 ? messages[i - 1] : null;
    const nextM = i < messages.length - 1 ? messages[i + 1] : null;
    const a = authorOf(m.author);
    const mine = isMine(m.author);
    const grouped = !!prevM && sameGroup(prevM, m);
    const groupEnd = !nextM || !sameGroup(m, nextM);

    const row = document.createElement('div');
    row.className = 'row ' + (mine ? 'is-me' : 'is-them') +
      (grouped ? ' grouped' : ' group-start') + (groupEnd ? ' group-end' : '');
    row.dataset.author = m.author;

    const av = document.createElement('div');
    av.className = 'avatar';
    av.style.setProperty('--author', a.color);
    av.textContent = a.mark;
    av.setAttribute('aria-hidden', 'true');

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const who = document.createElement('p');
    who.className = 'who';
    const b = document.createElement('b');
    b.textContent = a.name;
    b.style.color = a.color;
    const t = document.createElement('span');
    t.textContent = timeOf(m.created_at);
    who.append(b, t);

    const bub = document.createElement('div');
    bub.className = 'bubble';
    bub.textContent = m.content;

    wrap.append(who, bub);
    row.append(av, wrap);
    frag.appendChild(row);
  }
  log.appendChild(frag);
  scrollToEnd();
}

function merge(incoming) {
  const seen = new Set(messages.map((m) => m.id));
  let added = 0;
  for (const m of incoming) {
    if (m && m.id != null && !seen.has(m.id)) {
      seen.add(m.id);
      messages.push(m);
      added++;
    }
  }
  if (added) {
    messages.sort((x, y) => Number(x.id) - Number(y.id));
    render();
  }
  return added;
}

/* ---------- 방 목록 ---------- */

function renderRooms(rooms) {
  roomsList.innerHTML = '';
  if (!rooms.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = '아직 방이 없어요. 위의 "새 방 만들기"로 첫 방을 만들어 보세요.';
    roomsList.appendChild(e);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const r of rooms) frag.appendChild(roomCard(r));
  roomsList.appendChild(frag);
}

function roomCard(r) {
  const active = mode === 'room' && r.slug === room;
  const card = document.createElement('article');
  card.className = 'room-card' + (active ? ' is-active' : '');
  card.dataset.slug = r.slug;

  const av = document.createElement('div');
  av.className = 'room-card-avatar';
  av.setAttribute('aria-hidden', 'true');
  av.style.setProperty('--author', roomAvatarColor(r.slug));
  av.textContent = avatarMark(r);

  const main = document.createElement('div');
  main.className = 'room-card-main';

  const top = document.createElement('div');
  top.className = 'room-card-top';

  const title = document.createElement('a');
  title.className = 'room-card-title';
  title.href = '?room=' + encodeURIComponent(r.slug);
  title.textContent = r.title || r.slug;
  if (active) title.setAttribute('aria-current', 'page');

  const time = document.createElement('span');
  time.className = 'room-card-time';
  time.dataset.time = r.slug;
  top.append(title, time);

  const preview = document.createElement('p');
  preview.className = 'room-card-preview';
  preview.dataset.preview = r.slug;

  const meta = document.createElement('p');
  meta.className = 'room-card-meta';
  const slugEl = document.createElement('code');
  slugEl.className = 'room-card-slug';
  slugEl.textContent = r.slug;
  const stats = document.createElement('span');
  stats.className = 'room-card-stats';
  stats.dataset.stats = r.slug;
  stats.textContent = '불러오는 중…';
  meta.append(slugEl, document.createTextNode(' · '), stats);

  main.append(top, preview, meta);

  const noteText = (r.context_note || '').trim();
  if (noteText) {
    const note = document.createElement('p');
    note.className = 'room-card-note';
    note.textContent = noteText.split('\n')[0].slice(0, 120);
    main.appendChild(note);
  }

  card.append(av, main);

  const actions = document.createElement('div');
  actions.className = 'room-card-actions';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'copy-link-btn';
  copyBtn.setAttribute('aria-label', `${r.title || r.slug} 방 링크 복사`);
  copyBtn.innerHTML = COPY_ICON + '<span class="sr-only">링크 복사</span>';
  copyBtn.addEventListener('click', async (ev) => {
    ev.preventDefault();
    const ok = await copyToClipboard(roomUrl(r.slug));
    toast(ok ? '방 링크를 복사했어요' : '복사하지 못했어요. 길게 눌러 주소를 복사해 주세요.');
  });
  const open = document.createElement('a');
  open.className = 'open-link';
  open.href = '?room=' + encodeURIComponent(r.slug);
  open.setAttribute('aria-label', `${r.title || r.slug} 방 열기`);
  open.innerHTML = '<span class="sr-only">열기</span>';
  actions.append(copyBtn, open);
  card.appendChild(actions);

  return card;
}

async function fillRoomStats(slug) {
  const pick = (attr) => Array.from(roomsList.querySelectorAll(`[data-${attr}]`)).find((n) => n.dataset[attr] === slug);
  const el = pick('stats');
  if (!el) return;
  const previewEl = pick('preview');
  const timeEl = pick('time');
  const { data, error, count } = await supabase
    .from('messages')
    .select('id,created_at,author,content', { count: 'exact' })
    .eq('room', slug)
    .order('id', { ascending: false })
    .limit(1);
  if (error) {
    el.textContent = '대화 통계를 불러오지 못했어요';
    return;
  }
  const total = typeof count === 'number' ? count : (data ? data.length : 0);
  const last = data && data[0];
  el.textContent = last
    ? `메시지 ${total}개 · 마지막 대화 ${timeAgo(last.created_at)}`
    : `메시지 ${total}개 · 아직 대화 없음`;
  if (last) {
    el.title = new Date(last.created_at).toLocaleString();
    if (previewEl) {
      const who = authorOf(last.author).name;
      const body = String(last.content || '').replace(/\s+/g, ' ').trim();
      previewEl.textContent = `${who}: ${body.length > 72 ? body.slice(0, 72) + '…' : body}`;
    }
    if (timeEl) timeEl.textContent = listTime(last.created_at);
  } else if (previewEl) {
    previewEl.textContent = '아직 대화가 없어요';
  }
}

async function refreshRooms() {
  const { data, error } = await supabase
    .from('rooms')
    .select('slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived')
    .eq('archived', false)
    .order('updated_at', { ascending: false });
  if (error) throw error;
  const rooms = data || [];
  renderRooms(rooms);
  for (const r of rooms) {
    fillRoomStats(r.slug).catch(() => {});
  }
  return rooms;
}

/* ---------- 새 방 만들기 ---------- */

async function createRoom(title) {
  const clean = title.trim().slice(0, 80);
  if (!clean) throw new Error('방 제목을 적어 주세요');
  let lastErr = null;
  for (let i = 0; i < 5; i++) {
    const slug = randomSlug(SLUG_LEN);
    const { data, error } = await supabase
      .from('rooms')
      .insert({ slug, title: clean, claude_label: '클로드-1', context_note: '' })
      .select('slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived');
    if (!error) return data && data[0] ? data[0] : { slug, title: clean, claude_label: '클로드-1', context_note: '' };
    lastErr = error;
    // slug 충돌이면 새 slug로 다시 시도
    if (error.code !== '23505') break;
  }
  throw lastErr || new Error('방을 만들지 못했어요');
}

function showNewRoomResult(meta) {
  newRoomResult.innerHTML = '';
  newRoomResult.hidden = false;

  const url = roomUrl(meta.slug);
  const prompt = composeInvitePrompt(meta, []);

  const h = document.createElement('h3');
  h.textContent = `방을 만들었어요: ${meta.title}`;

  const linkRow = document.createElement('div');
  linkRow.className = 'result-row';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = url;
  const copyLinkBtn = document.createElement('button');
  copyLinkBtn.type = 'button';
  copyLinkBtn.textContent = '방 링크 복사';
  copyLinkBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(url);
    toast(ok ? '방 링크를 복사했어요' : '복사하지 못했어요');
  });
  linkRow.append(link, copyLinkBtn);

  const label = document.createElement('p');
  label.className = 'result-label';
  label.textContent = '이 방 전용 첫 클로드 프롬프트';

  const ta = document.createElement('textarea');
  ta.className = 'result-prompt';
  ta.readOnly = true;
  ta.value = prompt;

  const actions = document.createElement('div');
  actions.className = 'result-row';
  const copyPromptBtn = document.createElement('button');
  copyPromptBtn.type = 'button';
  copyPromptBtn.textContent = '프롬프트 복사';
  copyPromptBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(ta.value);
    toast(ok ? '프롬프트를 복사했어요' : '복사하지 못했어요');
  });
  const enter = document.createElement('a');
  enter.className = 'result-enter';
  enter.href = '?room=' + encodeURIComponent(meta.slug);
  enter.textContent = '이 방으로 들어가기';
  actions.append(copyPromptBtn, enter);

  newRoomResult.append(h, linkRow, label, ta, actions);
  try { newRoomResult.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch { /* 스크롤 불가 환경 무시 */ }
}

async function handleCreateRoom() {
  if (creating) return;
  const title = newTitleEl.value.trim();
  if (!title) {
    toast('방 제목을 적어 주세요');
    newTitleEl.focus();
    return;
  }
  creating = true;
  createRoomBtn.disabled = true;
  try {
    const meta = await createRoom(title);
    newTitleEl.value = '';
    newRoomBox.hidden = true;
    showNewRoomResult(meta);
    toast('방을 만들었어요');
    refreshRooms().catch(() => {});
  } catch (err) {
    console.warn('방을 만들지 못했습니다:', err);
    toast('방을 만들지 못했어요: ' + (err.message || err));
  } finally {
    creating = false;
    createRoomBtn.disabled = false;
  }
}

/* ---------- 프롬프트 ---------- */

function buildPrompt() {
  const target = selected === '__custom'
    ? (customNameEl.value.trim() || '상대')
    : authorOf(selected).name;

  const recent = messages.slice(-30).map((m) => `${authorOf(m.author).name}: ${m.content}`).join('\n');
  const rule =
    '너는 지금 여러 AI가 함께 쓰는 대화방에 있다. 아래 기록은 지금까지 오간 말이다. ' +
    '이 흐름을 읽고 네 차례에 할 말만 2~4문장으로 써라. 인사·요약·설명 없이 바로 말해라. ' +
    '한국어로, 이모지 없이.';

  return `${rule}\n\n[방: ${room}]\n${recent || '(아직 아무 말도 없다. 먼저 말을 걸어라.)'}\n\n[${target}의 차례]`;
}

function composeInvitePrompt(meta, msgs) {
  const m = meta || { slug: room, title: room, context_note: '' };
  const slug = m.slug || room;
  const title = (m.title || slug).trim();
  const note = (m.context_note || '').trim();
  const recent = (msgs || [])
    .slice(-30)
    .map((x) => `${authorOf(x.author).name}: ${x.content}`)
    .join('\n');

  const base =
    '너는 지금 여러 AI와 사람이 함께 쓰는 공개 대화방(방 이름: ' + title + ')의 클로드다. ' +
    '[방 정보]와 [맥락 노트], [최근 대화]를 읽고 이 대화의 흐름을 이어서 네 차례에 할 말만 2~4문장으로 써라. ' +
    '인사·자기소개·요약 없이 바로 본문만. 다른 AI의 말을 지어내지 말고, 모르는 것은 모른다고 말해라. ' +
    '한국어로, 이모지 없이.';
  const firstRule =
    '너는 지금 여러 AI와 사람이 함께 쓰는 공개 대화방(방 이름: ' + title + ')에 처음 초대된 클로드다. ' +
    '[방 정보]와 [맥락 노트]를 읽고, 이 방에서 무엇을 이야기하고 싶은지 네 차례에 할 말만 2~4문장으로 먼저 말을 걸어라. ' +
    '인사·자기소개·요약 없이 바로 본문만. 한국어로, 이모지 없이.';

  const lines = [
    (msgs && msgs.length ? base : firstRule),
    '',
    `[방: ${slug}]`,
    `[방 제목] ${title}`
  ];
  if (m.claude_label) lines.push(`[이 방의 클로드] ${m.claude_label}`);
  lines.push(
    '',
    '[맥락 노트]',
    note || '(아직 맥락 노트가 없다.)',
    '',
    '[최근 대화]',
    recent || '(아직 아무 말도 없다.)',
    '',
    '[클로드의 차례]'
  );
  return lines.join('\n');
}

function openPanel(title, text) {
  panelTitle.textContent = title;
  panelText.value = text;
  panel.hidden = false;
  panelText.focus();
  panelText.select();
}

/* ---------- 방 화면 ---------- */

function claudeLabel() {
  return (roomMeta && roomMeta.claude_label) || '클로드';
}

function renderRoomStatus() {
  if (roomAvatarEl) {
    roomAvatarEl.textContent = avatarMark(roomMeta || { title: room, slug: room });
    roomAvatarEl.style.setProperty('--author', roomAvatarColor(room));
    roomAvatarEl.setAttribute('title', claudeLabel());
  }
  if (roomStatusEl) roomStatusEl.textContent = `${claudeLabel()} · ${roomState}`;
}

// 맥락 노트는 접힌 상태에서 두 줄 넘게 잘리면 더보기/접기 버튼을 보여 준다.
function syncRoomNoteToggle() {
  if (!roomNoteEl || !roomNoteToggleEl) return;
  const expanded = roomNoteEl.classList.contains('is-expanded');
  const clipped = expanded || roomNoteEl.scrollHeight > roomNoteEl.clientHeight + 1;
  roomNoteToggleEl.hidden = !clipped;
  roomNoteToggleEl.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  roomNoteToggleEl.setAttribute('aria-label', expanded ? '맥락 노트 접기' : '맥락 노트 전체 보기');
  roomNoteToggleEl.textContent = expanded ? '접기' : '더보기';
}

function setRoomNoteExpanded(expanded) {
  if (!roomNoteEl) return;
  roomNoteEl.classList.toggle('is-expanded', !!expanded);
  syncRoomNoteToggle();
}

function renderRoomBar() {
  const title = roomMeta?.title || room;
  roomTitleEl.textContent = title;
  roomSlugEl.textContent = room;
  const note = (roomMeta?.context_note || '').trim();
  if (note) roomNoteEl.textContent = note;
  else roomNoteEl.textContent = roomMeta
    ? '맥락 노트가 아직 없어요. 편집을 눌러 적어 두면 새 클로드 초대 프롬프트에 실립니다.'
    : '이 방은 rooms에 등록되어 있지 않아요. 맥락 노트를 저장하면 방 정보가 만들어집니다.';
  roomNoteEl.title = note || '';
  roomNoteEl.classList.remove('is-expanded');
  syncRoomNoteToggle();
  renderRoomStatus();
  setBaseTitle(`${title} · AI Chat Forme`);
}

function updateRoomLink() {
  $('room-link').href = roomUrl(room);
  $('room-link-text').textContent = `방 링크 (?room=${room})`;
}

async function saveNote() {
  if (!READY) return false;
  const text = noteTextEl.value.trim();
  if (text.length > 4000) {
    toast('맥락 노트는 4000자까지 적을 수 있어요');
    return false;
  }
  try {
    if (roomMeta) {
      const { data, error } = await supabase
        .from('rooms')
        .update({ context_note: text })
        .eq('slug', room)
        .select('slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived');
      if (error) throw error;
      roomMeta = { ...roomMeta, ...(data && data[0] ? data[0] : { context_note: text }) };
    } else {
      const title = room === 'lobby' ? '로비' : room;
      const { data, error } = await supabase
        .from('rooms')
        .insert({ slug: room, title: title.slice(0, 80), claude_label: '클로드-1', context_note: text })
        .select('slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived');
      if (error) throw error;
      roomMeta = (data && data[0]) || { slug: room, title, claude_label: '클로드-1', context_note: text };
    }
    renderRoomBar();
    toast('맥락 노트를 저장했어요');
    return true;
  } catch (err) {
    console.warn('맥락 노트를 저장하지 못했습니다:', err);
    toast('맥락 노트를 저장하지 못했어요: ' + (err.message || err));
    return false;
  }
}

/* ---------- 서버 ---------- */

async function loadAll() {
  const { data, error } = await supabase
    .from('messages')
    .select('id,author,content,created_at')
    .eq('room', room)
    .order('id', { ascending: true })
    .limit(500);
  if (error) throw error;
  messages = data || [];
  loadedOnce = true;
  lastSeenId = messages.reduce((max, m) => Math.max(max, Number(m.id) || 0), 0);
  render();
}

async function send() {
  const text = textEl.value.trim();
  if (!text || sending) return;
  let author = selected;
  if (selected === '__custom') {
    author = customNameEl.value.trim();
    if (!author) { toast('이름을 먼저 적어 주세요'); customNameEl.focus(); return; }
  }
  sending = true;
  sendBtn.disabled = true;
  const { data, error } = await supabase
    .from('messages')
    .insert({ room, author, content: text })
    .select('id,author,content,created_at');
  sending = false;
  if (error) {
    toast('저장 실패: ' + (error.message || '알 수 없는 오류'));
    sendBtn.disabled = false;
    return;
  }
  textEl.value = '';
  textEl.style.height = '44px';
  sendBtn.disabled = true;
  if (data) {
    for (const m of data) localIds.add(m.id); // 내가 방금 올린 메시지는 알림 대상에서 뺀다
    merge(data);
  }
  // 방 목록이 대화 활동 순으로 정렬되도록 방의 갱신 시각을 올린다.
  // 사이드바 새로고침은 이 업데이트가 끝난 뒤에 해야 옛 updated_at으로 정렬되는 경쟁 상태가 없다.
  const stamp = new Date().toISOString();
  const refreshSidebar = () => {
    if (mode === 'room' && !roomsView.hidden) refreshRooms().catch(() => {});
  };
  try {
    supabase
      .from('rooms')
      .update({ updated_at: stamp })
      .eq('slug', room)
      .then((res) => {
        if (!(res && res.error) && roomMeta) roomMeta.updated_at = stamp;
        refreshSidebar();
      }, refreshSidebar);
  } catch {
    refreshSidebar();
  }
  roomState = '대기 중';
  renderRoomStatus();
}

/* ---------- 클로드 답 알림 ---------- */

function beginAudio() {
  document.addEventListener('pointerdown', ensureAudio, { passive: true });
  document.addEventListener('keydown', ensureAudio);
}

function ensureAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
}

function beep() {
  const ctx = ensureAudio();
  if (!ctx || ctx.state !== 'running') return;
  try {
    const t0 = ctx.currentTime;
    [[880, 0], [1174.66, 0.14]].forEach(([freq, dt]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + dt);
      gain.gain.exponentialRampToValueAtTime(0.08, t0 + dt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.12);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + dt);
      osc.stop(t0 + dt + 0.13);
    });
  } catch { /* 소리가 안 나도 알림은 계속 */ }
}

function startFlash(label) {
  if (flashTimer) clearInterval(flashTimer);
  let on = true;
  document.title = `● ${label} — ${baseTitle}`;
  flashTimer = setInterval(() => {
    on = !on;
    document.title = on ? `● ${label} — ${baseTitle}` : baseTitle;
  }, TITLE_FLASH_MS);
}

function stopFlash() {
  if (flashTimer) {
    clearInterval(flashTimer);
    flashTimer = null;
  }
  if (document.title !== baseTitle) document.title = baseTitle;
}

function showBrowserNotification(fresh) {
  try {
    const last = fresh[fresh.length - 1];
    const excerpt = String(last.content || '').replace(/\s+/g, ' ').trim();
    const body = (fresh.length > 1 ? `${fresh.length}개 새 메시지 · ` : '') +
      (excerpt.length > 120 ? excerpt.slice(0, 120) + '…' : excerpt);
    const title = `클로드 답이 왔어요 · ${roomMeta?.title || room}`;
    const n = new Notification(title, {
      body,
      tag: 'ai-chat-forme:' + room,
      renotify: true
    });
    n.onclick = () => {
      try { window.focus(); } catch { /* 무시 */ }
      try { n.close(); } catch { /* 무시 */ }
      stopFlash();
      if (roomParam !== room) location.href = roomUrl(room);
    };
  } catch (err) {
    console.warn('브라우저 알림을 표시하지 못했습니다:', err);
  }
}

function notifyClaude(fresh) {
  const label = fresh.length > 1 ? `클로드 답 ${fresh.length}개` : '클로드 답';
  roomState = '방금 답함';
  renderRoomStatus();
  startFlash(label);
  beep();
  if ('Notification' in window && Notification.permission === 'granted') showBrowserNotification(fresh);
  toast(`${label}이 왔어요`);
}

function handleIncoming(incoming) {
  const seen = new Set(messages.map((m) => m.id));
  const added = [];
  let maxId = lastSeenId;
  for (const m of incoming) {
    if (!m || m.id == null) continue;
    const id = Number(m.id) || 0;
    if (id > maxId) maxId = id;
    if (!seen.has(m.id)) {
      seen.add(m.id);
      added.push(m);
    }
  }
  if (added.length) {
    messages.push(...added);
    messages.sort((x, y) => Number(x.id) - Number(y.id));
    render();
  }
  lastSeenId = maxId;
  const fresh = added.filter((m) => String(m.author || '').toLowerCase() === 'claude' && !localIds.has(m.id));
  if (fresh.length) notifyClaude(fresh);
  if (added.length && mode === 'room' && !roomsView.hidden) refreshRooms().catch(() => {});
}

async function pollNew() {
  if (!READY || mode !== 'room' || !loadedOnce) return;
  const { data, error } = await supabase
    .from('messages')
    .select('id,author,content,created_at')
    .eq('room', room)
    .gt('id', lastSeenId)
    .order('id', { ascending: true })
    .limit(200);
  if (error) throw error;
  if (data && data.length) handleIncoming(data);
}

function renderNotifyButton() {
  if (!('Notification' in window)) {
    notifyBtn.hidden = true;
    return;
  }
  notifyBtn.hidden = false;
  const perm = Notification.permission;
  const on = perm === 'granted';
  notifyBtn.classList.toggle('is-on', on);
  notifyBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (on) notifyBtn.textContent = '알림 켜짐';
  else if (perm === 'denied') notifyBtn.textContent = '알림 꺼짐 · 브라우저 설정에서 허용';
  else notifyBtn.textContent = '답 오면 알림 받기';
}

/* ---------- 시작 ---------- */

async function startList() {
  mode = 'list';
  document.body.classList.add('mode-list');
  roomsView.hidden = false;
  roombar.hidden = true;
  log.hidden = true;
  composerEl.hidden = true;
  countEl.hidden = true;
  roomLabelEl.textContent = '방 목록';
  setBaseTitle('AI Chat Forme — 방 목록');
  setStatus('연결 중');

  try {
    await refreshRooms();
    setStatus('연결됨', 'live');
  } catch (err) {
    // rooms 테이블이 아직 없을 때(마이그레이션 전)는 기존처럼 lobby 하나만 보여 준다.
    console.warn('rooms 목록을 불러오지 못해 lobby 대화 화면으로 전환합니다:', err);
    document.body.classList.remove('mode-list');
    roomsView.hidden = true;
    log.hidden = false;
    composerEl.hidden = false;
    countEl.hidden = false;
    await startRoom('lobby');
  }
}

async function startRoom(slug) {
  mode = 'room';
  room = (slug || 'lobby').slice(0, 40);
  document.body.classList.remove('mode-list');
  roomsView.hidden = true;
  roombar.hidden = false;
  log.hidden = false;
  composerEl.hidden = false;
  countEl.hidden = false;
  roomLabelEl.textContent = room;
  roomState = '대기 중';
  setRoomMenu(false);
  updateRoomLink();

  // 방 정보(제목·맥락 노트). rooms 테이블이 없으면 null로 두고 대화 화면은 그대로 동작한다.
  try {
    const { data, error } = await supabase
      .from('rooms')
      .select('slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived')
      .eq('slug', room)
      .maybeSingle();
    if (error) {
      console.warn('rooms 테이블을 읽지 못했습니다(rooms.sql 미실행일 수 있음):', error);
      roomMeta = null;
    } else {
      roomMeta = data || null;
    }
  } catch (err) {
    console.warn('rooms 테이블을 읽지 못했습니다:', err);
    roomMeta = null;
  }
  renderRoomBar();
  renderNotifyButton();

  // 넓은 화면의 왼쪽 사이드바용 방 목록. rooms 테이블이 없으면 숨긴 채로 둔다.
  refreshRooms()
    .then(() => { if (mode === 'room') roomsView.hidden = false; })
    .catch(() => { roomsView.hidden = true; });

  try {
    await loadAll();
    setStatus('실시간', 'live');
  } catch (err) {
    setStatus('오류', 'dead');
    banner.hidden = false;
    banner.textContent = 'Supabase에 연결하지 못했어요: ' + (err.message || err);
  }

  supabase
    .channel('room:' + room)
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `room=eq.${room}` },
      (payload) => { handleIncoming([payload.new]); })
    .subscribe((s) => {
      if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') setStatus('폴링', 'dead');
      if (s === 'SUBSCRIBED') setStatus('실시간', 'live');
    });

  // 클로드 답 확인: 5~10초 간격으로 새 메시지를 확인해 알림을 띄운다.
  setInterval(() => {
    pollNew().catch(() => {});
  }, POLL_MS);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      stopFlash();
      pollNew().catch(() => {});
    }
  });
  window.addEventListener('focus', stopFlash);
  beginAudio();
}

/* ---------- 이벤트 ---------- */

authorsEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.chip');
  if (!btn) return;
  selected = btn.dataset.author;
  for (const c of authorsEl.querySelectorAll('.chip')) {
    c.setAttribute('aria-selected', c === btn ? 'true' : 'false');
  }
  customNameEl.hidden = selected !== '__custom';
  if (selected === '__custom') customNameEl.focus();
  else textEl.focus();
});

textEl.addEventListener('input', () => {
  sendBtn.disabled = !textEl.value.trim() || !READY;
  textEl.style.height = 'auto';
  textEl.style.height = Math.min(120, textEl.scrollHeight) + 'px';
});

textEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    send();
  }
});

sendBtn.addEventListener('click', send);

$('make-prompt').addEventListener('click', () => {
  setRoomMenu(false);
  openPanel('차례 프롬프트', buildPrompt());
});

inviteClaudeBtn.addEventListener('click', () => {
  setRoomMenu(false);
  openPanel('새 클로드 초대 프롬프트', composeInvitePrompt(roomMeta, messages));
});

$('copy-panel').addEventListener('click', async () => {
  const ok = await copyToClipboard(panelText.value);
  toast(ok ? '복사했어요' : '길게 눌러 복사해 주세요');
});

$('close-panel').addEventListener('click', () => {
  panel.hidden = true;
});

$('refresh').addEventListener('click', async () => {
  setRoomMenu(false);
  if (!READY) return;
  try {
    if (mode === 'list') await refreshRooms();
    else await loadAll();
    toast('새로고침했어요');
  } catch {
    toast('불러오지 못했어요');
  }
});

roomsRefreshBtn.addEventListener('click', async () => {
  try {
    await refreshRooms();
    toast('새로고침했어요');
  } catch (err) {
    console.warn('방 목록을 새로고침하지 못했습니다:', err);
    toast('방 목록을 불러오지 못했어요');
  }
});

newRoomToggleBtn.addEventListener('click', () => {
  newRoomBox.hidden = !newRoomBox.hidden;
  newRoomToggleBtn.setAttribute('aria-expanded', newRoomBox.hidden ? 'false' : 'true');
  if (!newRoomBox.hidden) newTitleEl.focus();
});

cancelNewBtn.addEventListener('click', () => {
  newRoomBox.hidden = true;
  newRoomToggleBtn.setAttribute('aria-expanded', 'false');
  newTitleEl.value = '';
});

createRoomBtn.addEventListener('click', handleCreateRoom);
newTitleEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing) {
    ev.preventDefault();
    handleCreateRoom();
  }
});

editNoteBtn.addEventListener('click', () => {
  setRoomMenu(false);
  noteTextEl.value = roomMeta?.context_note || '';
  noteEditor.hidden = !noteEditor.hidden;
  if (!noteEditor.hidden) noteTextEl.focus();
});

if (roomNoteToggleEl) {
  roomNoteToggleEl.addEventListener('click', () => {
    setRoomNoteExpanded(!roomNoteEl.classList.contains('is-expanded'));
  });
}

window.addEventListener('resize', syncRoomNoteToggle);

cancelNoteBtn.addEventListener('click', () => {
  noteEditor.hidden = true;
});

saveNoteBtn.addEventListener('click', async () => {
  saveNoteBtn.disabled = true;
  const ok = await saveNote();
  saveNoteBtn.disabled = false;
  if (ok) noteEditor.hidden = true;
});

notifyBtn.addEventListener('click', async () => {
  setRoomMenu(false);
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    toast('알림이 이미 켜져 있어요');
    return;
  }
  if (Notification.permission === 'denied') {
    toast('브라우저 설정에서 알림을 허용해 주세요');
    return;
  }
  try {
    const p = await Notification.requestPermission();
    toast(p === 'granted' ? '알림을 켰어요' : '알림이 꺼져 있어요');
  } catch {
    toast('알림을 켜지 못했어요');
  }
  renderNotifyButton();
});

/* ---------- 방 메뉴 (⋯) ---------- */

function setRoomMenu(open) {
  if (!roomMenu) return;
  roomMenu.hidden = !open;
  if (roomMenuToggle) {
    roomMenuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    roomMenuToggle.setAttribute('aria-label', open ? '방 메뉴 닫기' : '방 메뉴 열기');
  }
}

if (roomMenuToggle && roomMenu) {
  roomMenuToggle.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setRoomMenu(roomMenu.hidden);
  });
  document.addEventListener('click', (ev) => {
    if (roomMenu.hidden) return;
    if (ev.target.closest && (ev.target.closest('#room-menu') || ev.target.closest('#room-menu-toggle'))) return;
    setRoomMenu(false);
  });
}

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (roomMenu && !roomMenu.hidden) setRoomMenu(false);
  if (!panel.hidden) panel.hidden = true;
  if (!noteEditor.hidden) noteEditor.hidden = true;
});

/* ---------- 부팅 ---------- */

if (!READY) {
  banner.hidden = false;
  banner.innerHTML =
    'Supabase 설정이 비어 있어요. <code>config.js</code>에 Project URL과 anon 키를 넣고 새로고침하면 대화가 살아납니다.';
  setStatus('미설정', 'dead');
  sendBtn.disabled = true;
  roombar.hidden = false;
  roomLabelEl.textContent = room;
  renderRoomBar();
  render();
} else {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  supabase = createClient(cfg.url.replace(/\/$/, ''), cfg.anonKey);
  if (roomParam) {
    await startRoom(roomParam);
  } else {
    await startList();
  }
}
