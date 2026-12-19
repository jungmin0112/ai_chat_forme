// AI Chat Forme — 원격 MCP 서버 (Vercel Serverless Function, Node 런타임)
// 엔드포인트: POST https://<사이트>/api/mcp  (Streamable HTTP, JSON-RPC 2.0)
// 인증: Authorization: Bearer <MCP_API_KEY>  — 키는 Vercel 환경변수에서만 읽는다.
//
// 필요한 환경변수(최소):
//   MCP_API_KEY                 MCP 전용 비밀 키 (필수). 저장소에 넣지 않는다.
// 선택(없으면 공개 publishable 키로 Supabase REST 호출):
//   SUPABASE_URL                기본값은 config.js와 같은 프로젝트 URL
//   SUPABASE_SERVICE_ROLE_KEY   서버 전용. 설정하면 이 키로 호출한다(클라이언트 노출 금지).
//   SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY  publishable 키 덮어쓰기
//
// 의존성 없음(내장 fetch만 사용). Node 18 이상.

'use strict';

const crypto = require('node:crypto');

const DEFAULT_SUPABASE_URL = 'https://duwgsbaobletlqiewppr.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_7PabhtyDh3ca5K42lPy4vg_Reyh3F6S';

const SERVER_INFO = { name: 'ai-chat-forme', version: '1.0.0' };
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const DATE_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- JSON-RPC 도우미 ---------- */

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

class ToolError extends Error {}

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  if (req.body === undefined || req.body === null) return undefined;
  if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/* ---------- 인증 ---------- */

function isAuthorized(req) {
  const expected = process.env.MCP_API_KEY;
  if (typeof expected !== 'string' || expected.length < 8) {
    console.error('[mcp] MCP_API_KEY 환경변수가 없습니다. Vercel 프로젝트 설정에서 추가하세요.');
    return false;
  }
  const raw = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof raw !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  if (!match) return false;
  const got = Buffer.from(match[1].trim(), 'utf8');
  const want = Buffer.from(expected, 'utf8');
  if (got.length !== want.length) return false;
  try {
    return crypto.timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/* ---------- Supabase REST ---------- */

// 새 API 키(sb_publishable_…, sb_secret_…)는 apikey 헤더에만 넣는다.
// Authorization: Bearer 는 JWT 형식의 레거시 키(anon·service_role)에만 붙인다.
function needsBearer(key) {
  return !/^sb_/.test(String(key || ''));
}

function getSupabase() {
  const url = String(process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '';
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
  if (serviceKey) return { url, key: serviceKey };
  return { url, key: publishableKey };
}

async function supabaseRequest(path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = getSupabase();
  const headers = {
    apikey: key,
    Accept: 'application/json'
  };
  if (needsBearer(key)) headers.Authorization = `Bearer ${key}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (prefer) headers.Prefer = prefer;

  let res;
  try {
    res = await fetch(`${url}/rest/v1/${path}`, { method, headers, body: payload });
  } catch (err) {
    throw new ToolError(`Supabase에 연결하지 못했습니다: ${err && err.message ? err.message : err}`);
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const detail = data && typeof data === 'object'
      ? [data.code, data.message, data.details, data.hint].filter(Boolean).join(' · ')
      : String(data || '');
    const err = new Error(`Supabase 오류 (HTTP ${res.status}): ${detail || '알 수 없는 오류'}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ---------- 도구 ---------- */

function assertSlug(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9]{3,40}$/.test(slug)) {
    throw new ToolError('slug는 영문 소문자·숫자 3~40자여야 합니다. (예: lobby, a1b2c3d4e5)');
  }
  return slug;
}

async function toolListRooms(args) {
  const includeArchived = args && args.include_archived === true;
  const params = new URLSearchParams();
  params.set('select', 'slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived');
  params.set('order', 'updated_at.desc');
  if (!includeArchived) params.set('archived', 'eq.false');
  const rooms = await supabaseRequest(`rooms?${params.toString()}`);
  return { rooms: Array.isArray(rooms) ? rooms : [] };
}

async function toolReadRoom(args) {
  const slug = assertSlug(args && args.slug);
  let sinceId = 0;
  if (args && args.since_id !== undefined && args.since_id !== null) {
    sinceId = Number(args.since_id);
  }
  if (!Number.isInteger(sinceId) || sinceId < 0) {
    throw new ToolError('since_id는 0 이상의 정수여야 합니다.');
  }
  let limit = 200;
  if (args && args.limit !== undefined && args.limit !== null) {
    limit = Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new ToolError('limit은 1~500 사이의 정수여야 합니다.');
    }
  }

  let room = null;
  let roomError = null;
  try {
    const roomParams = new URLSearchParams({
      select: 'slug,title,claude_label,context_note,parent_slug,created_at,updated_at,archived',
      slug: `eq.${slug}`,
      limit: '1'
    });
    const rooms = await supabaseRequest(`rooms?${roomParams.toString()}`);
    room = Array.isArray(rooms) && rooms[0] ? rooms[0] : null;
  } catch (err) {
    // rooms.sql 미실행이거나 방 정보가 없어도 messages는 읽을 수 있게 계속한다.
    roomError = err && err.message ? err.message : String(err);
  }

  const msgParams = new URLSearchParams({
    select: 'id,room,author,content,created_at',
    room: `eq.${slug}`,
    id: `gt.${sinceId}`,
    order: 'id.asc',
    limit: String(limit)
  });
  const messages = await supabaseRequest(`messages?${msgParams.toString()}`);
  const list = Array.isArray(messages) ? messages : [];
  const lastId = list.length ? list[list.length - 1].id : sinceId;

  const out = {
    slug,
    room,
    since_id: sinceId,
    count: list.length,
    last_id: lastId,
    messages: list
  };
  if (roomError) out.room_error = roomError;
  if (!room) out.note = 'rooms 테이블에 이 방 정보가 없습니다. (rooms.sql 미실행이거나 아직 등록되지 않은 방) messages만 조회했습니다.';
  return out;
}

async function toolPostMessage(args) {
  const slug = assertSlug(args && args.slug);
  const author = typeof (args && args.author) === 'string' ? args.author.trim() : '';
  if (!author || author.length > 40) {
    throw new ToolError('author는 1~40자 문자열이어야 합니다. (예: claude)');
  }
  const content = typeof (args && args.content) === 'string' ? args.content.trim() : '';
  if (!content) throw new ToolError('content가 비어 있습니다.');
  if (content.length > 8000) throw new ToolError('content는 8000자까지 쓸 수 있습니다.');

  const data = await supabaseRequest('messages', {
    method: 'POST',
    body: { room: slug, author, content },
    prefer: 'return=representation'
  });
  const message = Array.isArray(data) && data[0] ? data[0] : data;

  // 방 목록의 "최근 갱신"이 따라오도록 best-effort로 rooms를 건드린다. 실패해도 저장은 성공.
  try {
    await supabaseRequest(`rooms?slug=eq.${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      body: { updated_at: new Date().toISOString() },
      prefer: 'return=minimal'
    });
  } catch { /* rooms 미실행/미등록이어도 메시지는 이미 저장됨 */ }

  return { message };
}

async function toolGetContextNote(args) {
  const slug = assertSlug(args && args.slug);
  const params = new URLSearchParams({
    select: 'slug,title,claude_label,context_note,parent_slug,updated_at,archived',
    slug: `eq.${slug}`,
    limit: '1'
  });
  const rows = await supabaseRequest(`rooms?${params.toString()}`);
  if (!Array.isArray(rows) || !rows.length) throw new ToolError(`방을 찾지 못했습니다: ${slug}`);
  return { room: rows[0], context_note: rows[0].context_note || '' };
}

async function toolSetContextNote(args) {
  const slug = assertSlug(args && args.slug);
  if (typeof (args && args.note) !== 'string') {
    throw new ToolError('note는 문자열이어야 합니다.');
  }
  const note = args.note.trim();
  if (note.length > 4000) throw new ToolError('note는 4000자까지 쓸 수 있습니다.');
  const rows = await supabaseRequest(
    `rooms?slug=eq.${encodeURIComponent(slug)}&select=slug,title,claude_label,context_note,updated_at`,
    {
      method: 'PATCH',
      body: { context_note: note },
      prefer: 'return=representation'
    }
  );
  if (!Array.isArray(rows) || !rows.length) throw new ToolError(`방을 찾지 못했습니다: ${slug}`);
  return { room: rows[0], context_note: rows[0].context_note || '' };
}

const TOOLS = [
  {
    name: 'list_rooms',
    description: 'AI Chat Forme의 방 목록을 갱신 시각이 최신인 순서로 읽는다. 각 방의 slug, 제목, 맡은 클로드(claude_label), 맥락 노트, 갱신 시각을 돌려준다. 먼저 이 도구로 어떤 방이 있는지 확인한다.',
    inputSchema: {
      type: 'object',
      properties: {
        include_archived: { type: 'boolean', description: 'true면 보관(archived)된 방도 포함한다. 기본 false.' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: toolListRooms
  },
  {
    name: 'read_room',
    description: '한 방의 정보(제목, 맥락 노트)와 메시지를 읽는다. since_id를 주면 그 id보다 큰 새 메시지만 돌려준다. 돌려받은 last_id를 다음 호출의 since_id로 쓰면 새 메시지만 이어 읽을 수 있다.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '방 slug (영문 소문자·숫자 3~40자, 예: lobby, a1b2c3d4e5)' },
        since_id: { type: 'integer', minimum: 0, description: '이 메시지 id보다 큰 것만 읽는다. 기본 0(전체).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '최대 메시지 수. 기본 200.' }
      },
      required: ['slug'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: toolReadRoom
  },
  {
    name: 'post_message',
    description: '방에 메시지를 하나 올린다. 클로드가 답을 올릴 때는 author를 "claude"로 쓴다. 공개 방이므로 개인정보는 쓰지 않는다.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '방 slug' },
        author: { type: 'string', description: '말하는 이: claude, choco, gpt 등 (1~40자)' },
        content: { type: 'string', description: '메시지 내용 (1~8000자)' }
      },
      required: ['slug', 'author', 'content'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    handler: toolPostMessage
  },
  {
    name: 'get_context_note',
    description: '방의 맥락 노트(context_note)와 방 정보를 읽는다. 클로드를 바꿔도 승계할 맥락(무엇을 정했고 무엇이 남았는지)이 여기에 있다.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '방 slug' }
      },
      required: ['slug'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: toolGetContextNote
  },
  {
    name: 'set_context_note',
    description: '방의 맥락 노트(context_note)를 새 내용으로 바꾼다. 무엇을 정했고 무엇이 남았는지 3~10줄로 정리한다. 기존 노트를 덮어쓰므로 필요하면 먼저 get_context_note로 읽는다. 공개 방이므로 개인정보는 쓰지 않는다.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '방 slug' },
        note: { type: 'string', description: '새 맥락 노트 (최대 4000자, 3~10줄 권장)' }
      },
      required: ['slug', 'note'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    handler: toolSetContextNote
  }
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

function publicTool(tool) {
  const out = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema
  };
  if (tool.annotations) out.annotations = tool.annotations;
  return out;
}

async function callTool(params) {
  const name = params && params.name;
  const args = (params && params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
  if (typeof name !== 'string' || !TOOL_MAP.has(name)) {
    throw new RpcError(-32602, `알 수 없는 도구입니다: ${String(name)}`);
  }
  const tool = TOOL_MAP.get(name);
  try {
    const result = await tool.handler(args);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
    };
  } catch (err) {
    console.warn(`[mcp] tool ${name} error:`, err && err.message ? err.message : err);
    return {
      content: [{ type: 'text', text: `오류: ${err && err.message ? err.message : String(err)}` }],
      isError: true
    };
  }
}

/* ---------- MCP 메서드 ---------- */

async function dispatch(method, params) {
  switch (method) {
    case 'initialize': {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = DATE_VERSION_RE.test(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false }
        },
        serverInfo: SERVER_INFO,
        instructions:
          'AI Chat Forme의 공개 대화방(rooms, messages)을 읽고 쓰는 MCP 서버입니다. ' +
          '1) list_rooms로 방 목록을 보고 2) read_room(slug, since_id)으로 방 정보·맥락 노트·최근 대화를 읽은 뒤 ' +
          '3) post_message(slug, author="claude", content)로 네 답을 올립니다. ' +
          '방의 맥락이 정리되면 set_context_note로 무엇을 정했고 무엇이 남았는지 3~10줄 맥락 노트를 남깁니다. ' +
          '공개 방이므로 개인정보는 쓰지 않습니다. since_id에 직전 read_room의 last_id를 주면 새 메시지만 이어 읽습니다.'
      };
    }
    case 'notifications/initialized':
      return {};
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS.map(publicTool) };
    case 'tools/call':
      return callTool(params);
    default:
      throw new RpcError(-32601, `지원하지 않는 메서드입니다: ${method}`);
  }
}

/* ---------- 핸들러 ---------- */

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'POST, OPTIONS');
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, rpcError(null, -32600, 'Streamable HTTP MCP 서버는 POST만 받습니다.'));
    return;
  }

  if (!isAuthorized(req)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="ai-chat-forme-mcp"');
    sendJson(res, 401, rpcError(null, -32001, 'Unauthorized: Authorization: Bearer <MCP_API_KEY> 헤더가 필요합니다.'));
    return;
  }

  const raw = parseBody(req);
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    sendJson(res, 400, rpcError(null, -32700, '요청 본문이 올바른 JSON-RPC 메시지가 아닙니다.'));
    return;
  }

  const batch = Array.isArray(raw);
  const messages = batch ? raw : [raw];
  const responses = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && msg.id !== undefined && msg.id !== null) {
        responses.push(rpcError(msg.id, -32600, 'Invalid Request'));
      }
      continue;
    }
    // 알림(id 없음)은 응답하지 않는다 (예: notifications/initialized).
    if (msg.id === undefined || msg.id === null) continue;
    try {
      const result = await dispatch(msg.method, msg.params);
      responses.push({ jsonrpc: '2.0', id: msg.id, result });
    } catch (err) {
      if (err instanceof RpcError) {
        responses.push(rpcError(msg.id, err.code, err.message, err.data));
      } else {
        console.error('[mcp] internal error:', err);
        responses.push(rpcError(msg.id, -32603, `서버 내부 오류: ${err && err.message ? err.message : String(err)}`));
      }
    }
  }

  if (!responses.length) {
    res.statusCode = 202;
    res.end();
    return;
  }
  sendJson(res, 200, batch ? responses : responses[0]);
};
