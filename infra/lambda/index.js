'use strict';

const crypto = require('crypto');
const { DynamoDBClient, TransactWriteItemsCommand } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
const { GameEngine, WEAPONS } = require('./engine.cjs');
const { replayActionLog, sortActions, ENGINE_VERSION } = require('./replay.js');

const TABLE = process.env.TABLE_NAME;
const ACTION_LOG_VERSION = 2;
const GITHUB_ISSUE_IP_LIMIT = 5;
const GITHUB_ISSUE_RATE_WINDOW_SECONDS = 3600;
// Online retention: DynamoDB TTL needs epoch seconds. Ranking/history
// (CLIENT#) items never carry expiresAt.
const ONLINE_TTL_SECONDS = 30 * 24 * 60 * 60;
function onlineExpiresAt(fromMs = Date.now()) {
  return Math.floor(fromMs / 1000) + ONLINE_TTL_SECONDS;
}
const LEGACY_MATCH = Object.freeze({ legacy: true });
const FORBIDDEN_MATCH = Object.freeze({ forbidden: true });
const ENGINE_MISMATCH = Object.freeze({ engineMismatch: true });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const ssm = new SSMClient({});
const AUTH_SECRET_PARAM = process.env.AUTH_SECRET_PARAM;
const AUTH_TTL_SECONDS = 180 * 24 * 60 * 60;
const AUTH_ISSUER = 'wormage';
const AUTH_AUDIENCE = 'wormage-client';

class AuthError extends Error {}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function logError(err, event, type = 'application-error', level = 'error') {
  console.error(JSON.stringify({
    level,
    type,
    name: err && err.name ? err.name : 'Error',
    message: err && err.message ? err.message : 'Unknown error',
    stack: err && err.stack ? String(err.stack).split('\n').slice(0, 5).join('\n') : undefined,
    requestId: event && event.requestContext && event.requestContext.requestId,
    path: event && (event.rawPath || event.path),
  }));
}

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function createSession(secret, now = Date.now(), playerId = `player-${crypto.randomBytes(12).toString('base64url')}`) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('auth secret must be at least 32 characters');
  const iat = Math.floor(now / 1000);
  const exp = iat + AUTH_TTL_SECONDS;
  const header = base64url({ alg: 'HS256', typ: 'JWT' });
  const payload = base64url({ sub: playerId, iat, exp, iss: AUTH_ISSUER, aud: AUTH_AUDIENCE });
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return { token: `${header}.${payload}.${signature}`, playerId, expiresAt: new Date(exp * 1000).toISOString() };
}

function verifyToken(token, secret, now = Date.now()) {
  try {
    if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 32) throw new AuthError('invalid token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new AuthError('invalid token');
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    if (header.alg !== 'HS256' || header.typ !== 'JWT') throw new AuthError('invalid token');
    if (payload.iss !== AUTH_ISSUER || payload.aud !== AUTH_AUDIENCE || !isPlayerId(payload.sub)) throw new AuthError('invalid token');
    if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(now / 1000) || payload.iat > Math.floor(now / 1000) + 60) throw new AuthError('invalid token');
    const expected = crypto.createHmac('sha256', secret).update(`${headerPart}.${payloadPart}`).digest();
    const received = Buffer.from(signaturePart, 'base64url');
    if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) throw new AuthError('invalid token');
    return { playerId: payload.sub };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('invalid token');
  }
}

function createSsmSecretReader(getName, validate, label) {
  let promise;
  const read = async (signal, client = ssm) => {
    const name = getName();
    if (!name) throw new Error(`${label} parameter is not configured`);
    if (!promise) {
      promise = client.send(new GetParameterCommand({ Name: name, WithDecryption: true }), { abortSignal: signal })
        .then((result) => {
          const value = result.Parameter && result.Parameter.Value;
          if (!validate(value)) throw new Error(`${label} is invalid`);
          return value;
        })
        .catch((error) => {
          promise = undefined;
          throw error;
        });
    }
    return promise;
  };
  read.reset = () => { promise = undefined; };
  return read;
}

const getAuthSecret = createSsmSecretReader(
  () => AUTH_SECRET_PARAM,
  (value) => typeof value === 'string' && value.length >= 32,
  'auth secret',
);
const getGithubToken = createSsmSecretReader(
  () => process.env.GITHUB_TOKEN_PARAM,
  (value) => typeof value === 'string' && value.length > 0,
  'GitHub token',
);

function bearerToken(event) {
  const headers = (event && event.headers) || {};
  const value = headers.authorization || headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match ? match[1] : null;
}

async function requestIdentity(event, getSecret = getAuthSecret) {
  const token = bearerToken(event);
  if (!token) return null;
  return verifyToken(token, await getSecret());
}

function resolvePlayerId(body, authenticatedPlayerId) {
  if (!authenticatedPlayerId) return { playerId: body && body.playerId };
  if (body && body.playerId && body.playerId !== authenticatedPlayerId) {
    return { error: json(403, { message: 'playerId does not match authenticated session' }) };
  }
  return { playerId: authenticatedPlayerId };
}

function parseBody(event) {
  if (!event.body) return {};
  try {
    return JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
  } catch (e) {
    return {};
  }
}

function qs(event) {
  return event.queryStringParameters || {};
}

async function health() {
  // The rules version lets a frontend deploy verify the Lambda is current
  // before it is promoted (scripts/check-deployed-rules.mjs).
  return json(200, { ok: true, service: 'wormage', engineVersion: ENGINE_VERSION, time: new Date().toISOString() });
}

async function postAuthSession(event, getSecret = getAuthSecret) {
  const secret = await getSecret();
  const token = bearerToken(event);
  if (!token) return json(201, createSession(secret));
  try {
    const identity = verifyToken(token, secret);
    return json(200, createSession(secret, Date.now(), identity.playerId));
  } catch (error) {
    if (error instanceof AuthError) return json(401, { message: 'invalid or expired token' });
    throw error;
  }
}

async function getLeaderboard(event, ddbClient = ddb) {
  const q = qs(event);
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.max(1, Math.min(50, Number(q.pageSize) || 8));
  const configKey = q.configKey;
  if (!configKey) return json(400, { message: 'configKey is required' });

  const result = await ddbClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: 'LeaderboardIndex',
    KeyConditionExpression: 'gsi1pk = :pk',
    ExpressionAttributeValues: { ':pk': `CONFIG#${configKey}` },
  }));

  const items = result.Items || [];
  const best = new Map();
  for (const m of items) {
    const cur = best.get(m.playerId);
    if (!cur || m.score > cur.score) best.set(m.playerId, m);
  }
  const sorted = [...best.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.durationSeconds !== b.durationSeconds) return a.durationSeconds - b.durationSeconds;
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });
  const rows = sorted.map((m, i) => ({
    rank: i + 1,
    playerId: m.playerId,
    playerName: m.playerName,
    teamName: m.teamName,
    score: m.score,
    kills: m.kills,
    durationSeconds: m.durationSeconds,
    configKey: m.configKey,
    createdAt: m.createdAt,
  }));
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  return json(200, { items: rows.slice(start, start + pageSize), page, pageSize, total, totalPages });
}

async function getMatches(event, ddbClient = ddb, authenticatedPlayerId) {
  const q = qs(event);
  const playerId = authenticatedPlayerId || q.playerId || '';
  if (!playerId) return json(400, { message: 'playerId is required' });

  if (q.cursor != null || q.limit != null) {
    const limit = Math.max(1, Math.min(50, Math.floor(Number(q.limit) || 8)));
    let exclusiveStartKey;
    if (q.cursor) {
      try {
        exclusiveStartKey = JSON.parse(Buffer.from(String(q.cursor), 'base64').toString('utf8'));
      } catch {
        return json(400, { message: 'invalid cursor' });
      }
      if (!exclusiveStartKey || typeof exclusiveStartKey !== 'object' || Array.isArray(exclusiveStartKey) || Object.keys(exclusiveStartKey).length !== 4 || typeof exclusiveStartKey.pk !== 'string' || typeof exclusiveStartKey.sk !== 'string' || typeof exclusiveStartKey.playerId !== 'string' || typeof exclusiveStartKey.createdAt !== 'string') {
        return json(400, { message: 'invalid cursor' });
      }
    }
    const result = await ddbClient.send(new QueryCommand({
      TableName: TABLE,
      IndexName: 'PlayerIndex',
      KeyConditionExpression: 'playerId = :p',
      ExpressionAttributeValues: { ':p': playerId },
      ScanIndexForward: false,
      Limit: limit,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    const items = (result.Items || []).map(toRecord);
    const nextCursor = result.LastEvaluatedKey ? Buffer.from(JSON.stringify(result.LastEvaluatedKey), 'utf8').toString('base64') : null;
    return json(200, { items, nextCursor, limit });
  }

  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.max(1, Math.min(50, Number(q.pageSize) || 8));

  const result = await ddbClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: 'PlayerIndex',
    KeyConditionExpression: 'playerId = :p',
    ExpressionAttributeValues: { ':p': playerId },
    ScanIndexForward: false,
  }));
  const items = (result.Items || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  const pageItems = items.slice(start, start + pageSize).map((m) => ({
    id: m.id,
    clientMatchId: m.clientMatchId,
    matchId: m.matchId,
    playerId: m.playerId,
    playerName: m.playerName,
    teamName: m.teamName,
    score: m.score,
    durationSeconds: m.durationSeconds,
    endReason: m.endReason,
    configKey: m.configKey,
    actionMode: m.actionMode === true,
    turnSeconds: m.turnSeconds,
    wind: m.wind,
    difficulty: m.difficulty,
    kills: m.kills,
    createdAt: m.createdAt,
  }));
  return json(200, { items: pageItems, page, pageSize, total, totalPages });
}

function keyOf(turnSeconds, wind, difficulty, map, mode, loadout, actionMode) {
  // Mirror of the client's configKey: -action suffix only when true (#513).
  return `${turnSeconds}s-${wind}-${difficulty}-${map || 'island'}-${mode || 'deathmatch'}-${loadout || 'default'}${actionMode === true ? '-action' : ''}`;
}

function toRecord(m) {
  return {
    id: m.id,
    clientMatchId: m.clientMatchId,
    matchId: m.matchId,
    playerId: m.playerId,
    playerName: m.playerName,
    teamName: m.teamName,
    score: m.score,
    durationSeconds: m.durationSeconds,
    endReason: m.endReason,
    configKey: m.configKey,
    turnSeconds: m.turnSeconds,
    wind: m.wind,
    difficulty: m.difficulty,
    kills: m.kills,
    createdAt: m.createdAt,
  };
}

const {
  MAX_ACTION_BYTES,
  ACTION_CAP,
  isStr,
  isNum,
  validateAction,
  validateBody,
  checkActionPhase,
  isTurnExpired,
  expiredTurnUpdate,
  engineVersionPreflight,
} = require('./validation.cjs');

function isPlayerId(v) { return typeof v === 'string' && /^player-[A-Za-z0-9_-]{1,100}$/.test(v); }
function legacyGone() { return json(410, { message: 'legacy online match is no longer supported' }); }
function engineGone() { return json(409, { message: 'engine version mismatch: match uses different rules' }); }
function sameAction(a, b) {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  return aKeys.length === bKeys.length && aKeys.every((key, index) => key === bKeys[index] && a[key] === b[key]);
}
function duplicateResponse(code, match, entry, playerId, action) {
  if (!entry) return null;
  if (entry.playerId !== playerId || !sameAction(entry.action, action)) {
    return json(409, { message: 'clientActionId already used' });
  }
  return json(200, { code, match: toOnlineMatch(match), duplicate: true });
}

async function postMatch(event, ddbClient = ddb, authenticatedPlayerId) {
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { message: 'invalid body' });
  const identity = resolvePlayerId(body, authenticatedPlayerId);
  if (identity.error) return identity.error;
  body.playerId = identity.playerId;
  const err = validateBody(body);
  if (err) return json(400, { message: err });
  if (!body.clientMatchId) return json(400, { message: 'clientMatchId is required' });

  const existing = await ddbClient.send(new GetCommand({
    TableName: TABLE,
    Key: { pk: `CLIENT#${body.clientMatchId}`, sk: 'META' },
  }));
  if (existing.Item) {
    if (existing.Item.playerId !== body.playerId) return json(403, { message: 'match belongs to another player' });
    return json(200, toRecord(existing.Item));
  }

  const now = new Date().toISOString();
  const configKey = keyOf(body.turnSeconds, body.wind, body.difficulty, body.map, body.mode, body.loadout, body.actionMode);
  const record = {
    id: `match-${crypto.randomUUID().slice(0, 8)}`,
    clientMatchId: body.clientMatchId,
    matchId: `M-${Date.now().toString(36).toUpperCase()}`,
    playerId: body.playerId,
    playerName: body.playerName,
    teamName: body.teamName,
    score: Math.max(0, Math.round(Number(body.score) || 0)),
    durationSeconds: Math.max(0, Math.round(Number(body.durationSeconds) || 0)),
    endReason: body.endReason,
    configKey,
    turnSeconds: body.turnSeconds,
    wind: body.wind,
    difficulty: body.difficulty,
    kills: Math.max(0, Math.round(Number(body.kills) || 0)),
    actionMode: body.actionMode === true,
    createdAt: now,
  };
  const item = {
    pk: `CLIENT#${body.clientMatchId}`,
    sk: 'META',
    type: 'match',
    ...record,
    gsi1pk: `CONFIG#${configKey}`,
    gsi1sk: now,
  };
  // PlayerIndex is a GSI keyed by playerId; store playerId as top-level attribute for GSI key.
  item.playerId = body.playerId;

  let created = true;
  try {
    await ddbClient.send(new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: 'attribute_not_exists(pk)',
    }));
  } catch (err) {
    if (err && err.name === 'ConditionalCheckFailedException') {
      created = false;
    } else {
      throw err;
    }
  }

  // Re-read to return the canonical (idempotent) record.
  const after = await ddbClient.send(new GetCommand({
    TableName: TABLE,
    Key: { pk: `CLIENT#${body.clientMatchId}`, sk: 'META' },
  }));
  const stored = after.Item || item;
  return json(created ? 201 : 200, toRecord(stored));
}


async function postDebugLog(event, s3Client = s3) {
  const body = parseBody(event);
  const err = validateDebugLogBody(body);
  if (err) return json(400, { message: err });

  if (process.env.DEBUG_LOGS_ENABLED !== 'true') {
    return json(202, { stored: false, reason: 'disabled' });
  }
  const bucket = process.env.DEBUG_LOG_BUCKET;
  if (!bucket) return json(500, { message: 'debug log bucket is not configured' });

  const maxBytes = Number(process.env.DEBUG_LOG_MAX_PAYLOAD_BYTES || 256000);
  const size = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (size > maxBytes) return json(413, { message: 'payload too large' });

  const env = process.env.DEBUG_LOG_ENV || process.env.NODE_ENV || 'prod';
  const prefix = (process.env.DEBUG_LOG_PREFIX || 'debug-logs').replace(/\/+$/, '');
  const now = new Date();
  const yyyy = now.toISOString().slice(0, 4);
  const mm = now.toISOString().slice(5, 7);
  const dd = now.toISOString().slice(8, 10);
  // Client-supplied segments must not escape the prefix or collide across flushes.
  const flushId = keySegment(body.flushId || now.toISOString());
  const chunk = Number.isInteger(body.chunk) ? body.chunk : 1;
  const key = `${prefix}/${env}/${yyyy}/${mm}/${dd}/${keySegment(body.sessionId)}/${flushId}-${chunk}.json`;

  await s3Client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: JSON.stringify(body),
    ContentType: 'application/json',
  }));

  console.log(JSON.stringify({
    type: 'debug-log',
    sessionId: body.sessionId,
    matchId: body.matchId,
    flushId,
    chunk,
    entries: Array.isArray(body.entries) ? body.entries.length : 0,
    snapshots: Array.isArray(body.snapshots) ? body.snapshots.length : 0,
    s3Key: key,
  }));

  return json(201, { stored: true, sessionId: body.sessionId, s3Key: key });
}

function validateDebugLogBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'invalid body';
  if (!isStr(body.sessionId, 128)) return 'sessionId is required';
  if (!isStr(body.matchId, 128)) return 'matchId is required';
  if (!Array.isArray(body.entries)) return 'entries must be an array';
  if (!Array.isArray(body.snapshots)) return 'snapshots must be an array';
  if (body.entries.length > 100000) return 'too many entries';
  if (body.snapshots.length > 10000) return 'too many snapshots';
  if (body.schemaVersion !== undefined && !isNum(body.schemaVersion, 1, 1000)) return 'invalid schemaVersion';
  if (body.flushId !== undefined && !isStr(body.flushId, 128)) return 'invalid flushId';
  if (body.chunk !== undefined && (!Number.isInteger(body.chunk) || body.chunk < 1)) return 'invalid chunk';
  if (body.totalChunks !== undefined && (!Number.isInteger(body.totalChunks) || body.totalChunks < 1)) return 'invalid totalChunks';
  return null;
}

const SCREENSHOT_MAGIC = {
  'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]),
};

function validateBugReportBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'invalid body';
  if (!isStr(body.reportId, 128)) return 'reportId is required';
  if (!isStr(body.sessionId, 128)) return 'sessionId is required';
  if (!isStr(body.matchId, 128)) return 'matchId is required';
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)) return 'invalid note';
  if (body.url !== undefined && (typeof body.url !== 'string' || body.url.length > 4000)) return 'invalid url';
  if (!body.engine || typeof body.engine !== 'object' || Array.isArray(body.engine)) return 'engine is required';
  if (!body.engine.config || typeof body.engine.config !== 'object' || Array.isArray(body.engine.config)) return 'invalid config';
  if (!isNum(body.engine.seed, 0, 1e15)) return 'invalid seed';
  if (!body.engine.snapshot || typeof body.engine.snapshot !== 'object' || Array.isArray(body.engine.snapshot)) return 'snapshot is required';
  if (!body.debug || typeof body.debug !== 'object' || Array.isArray(body.debug)) return 'debug is required';
  if (!Array.isArray(body.debug.entries) || !Array.isArray(body.debug.snapshots)) return 'invalid debug';
  if (body.debug.entries.length > 5000) return 'too many debug entries';
  if (body.debug.snapshots.length > 200) return 'too many debug snapshots';
  if (body.actionLog !== undefined && !Array.isArray(body.actionLog)) return 'invalid actionLog';
  if (body.actionLog !== undefined && body.actionLog.length > 5000) return 'too many actions';
  if (body.screenshot !== undefined && body.screenshot !== null) {
    const shot = body.screenshot;
    if (typeof shot !== 'object' || Array.isArray(shot)) return 'invalid screenshot';
    if (shot.mime !== 'image/png' && shot.mime !== 'image/jpeg') return 'invalid screenshot mime';
    // 2.6 MB raw = ~3.47M base64 chars.
    if (typeof shot.data !== 'string' || shot.data.length === 0 || shot.data.length > 3500000) return 'invalid screenshot data';
    if (!isNum(shot.width, 1, 20000)) return 'invalid screenshot width';
    if (!isNum(shot.height, 1, 20000)) return 'invalid screenshot height';
  }
  return null;
}

function decodeScreenshot(shot) {
  const raw = shot.data.includes(',') ? shot.data.slice(shot.data.indexOf(',') + 1) : shot.data;
  const bytes = Buffer.from(raw, 'base64');
  const magic = SCREENSHOT_MAGIC[shot.mime];
  if (bytes.length < magic.length || !bytes.subarray(0, magic.length).equals(magic)) return null;
  return bytes;
}

function githubSingleLine(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function githubTextBlock(value, max = 2000) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').slice(0, max);
  // Indentation renders player text literally, neutralizing Markdown and mentions.
  return text.split('\n').map((line) => `    ${line}`).join('\n');
}

function githubPageUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'unavailable';
    const path = /^\/online\/[^/]+(?:\/|$)/.test(url.pathname) ? '/online/[redacted]' : url.pathname;
    return `${url.origin}${path}`.slice(0, 500);
  } catch {
    return 'unavailable';
  }
}

function githubReportMarker(reportId) {
  const digest = crypto.createHash('sha256').update(String(reportId ?? '')).digest('hex');
  return `wormage-report:${digest.slice(0, 24)}`;
}

function githubContext(metadata) {
  const version = githubSingleLine(metadata.appVersion, 80) || 'unknown';
  const screenshotKey = metadata.screenshot && typeof metadata.screenshot.key === 'string'
    ? githubSingleLine(metadata.screenshot.key, 600)
    : 'none';
  return [
    `Report ID: ${githubSingleLine(metadata.reportId, 128) || 'unknown'}`,
    `App version: ${version}`,
    `Mode: ${metadata.mode === 'online' ? 'online' : 'local'}`,
    `Seed: ${Number.isFinite(metadata.engine?.seed) ? metadata.engine.seed : 'unknown'}`,
    `Tick: ${Number.isFinite(metadata.engine?.tick) ? metadata.engine.tick : 'unknown'}`,
    `Phase: ${githubSingleLine(metadata.engine?.phase, 80) || 'unknown'}`,
    `Page: ${githubPageUrl(metadata.url)}`,
    `Report key: ${githubSingleLine(metadata.reportKey, 600) || 'unknown'}`,
    `Screenshot key: ${screenshotKey}`,
  ];
}

function buildGithubIssue(metadata) {
  const version = githubSingleLine(metadata.appVersion, 40) || 'unknown';
  // Titles trigger @mentions, so break them while keeping the text readable.
  const summary = (githubSingleLine(metadata.note, 100) || `${version} report`).replace(/@/g, '@\u200b');
  const marker = githubReportMarker(metadata.reportId);
  const body = [
    '### Player note',
    '',
    metadata.note ? githubTextBlock(metadata.note) : '_No note provided._',
    '',
    '### Context',
    '',
    ...githubContext(metadata).map((line) => `    ${line}`),
    '',
    marker,
  ].join('\n');
  return { title: `fix(game): ${summary}`.slice(0, 150), body, marker };
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'wormage-bug-reports',
  };
}

function githubApiError(action, status) {
  const error = new Error(`GitHub ${action} failed (${status})`);
  error.name = 'GithubApiError';
  error.status = status;
  return error;
}

function githubIssueResult(issue) {
  if (!issue || !Number.isInteger(issue.number) || typeof issue.html_url !== 'string' || !issue.html_url.startsWith('https://github.com/')) {
    throw new Error('invalid GitHub issue response');
  }
  return { number: issue.number, url: issue.html_url };
}

async function searchGithubIssue({ repo, marker, headers, signal, fetchImpl }) {
  const query = new URLSearchParams({ q: `repo:${repo} is:issue in:body "${marker}"`, per_page: '10' });
  const response = await fetchImpl(`https://api.github.com/search/issues?${query}`, { headers, signal });
  if (!response.ok) throw githubApiError('search', response.status);
  const payload = await response.json();
  const items = Array.isArray(payload.items) ? payload.items : [];
  const existing = items.find((item) => item && typeof item.body === 'string' && item.body.includes(marker));
  return existing ? githubIssueResult(existing) : null;
}

async function postGithubIssue({ repo, issue, headers, signal, fetchImpl }) {
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ title: issue.title, body: issue.body, labels: ['bug'] }),
    signal,
  });
  if (!response.ok) throw githubApiError('create', response.status);
  return githubIssueResult(await response.json());
}

function githubRateLimitError() {
  const error = new Error('GitHub issue rate limit exceeded');
  error.name = 'GithubIssueRateLimitError';
  return error;
}

async function claimGithubIssueSlot(sourceIp, { signal, client = ddb, now = Date.now } = {}) {
  if (typeof sourceIp !== 'string' || sourceIp.length === 0 || sourceIp.length > 64) {
    const error = new Error('source IP is required for GitHub issue creation');
    error.name = 'MissingSourceIpError';
    throw error;
  }
  const hash = crypto.createHash('sha256').update(sourceIp).digest('hex');
  const nowSeconds = Math.floor(now() / 1000);
  const bucket = Math.floor(nowSeconds / GITHUB_ISSUE_RATE_WINDOW_SECONDS);
  try {
    await client.send(new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `BUG_REPORT_ISSUE#${hash}`, sk: `RATE#${bucket}` },
      UpdateExpression: 'ADD #count :one SET #expires = :expires',
      ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
      ExpressionAttributeNames: { '#count': 'count', '#expires': 'expiresAt' },
      ExpressionAttributeValues: {
        ':one': 1,
        ':limit': GITHUB_ISSUE_IP_LIMIT,
        ':expires': nowSeconds + GITHUB_ISSUE_RATE_WINDOW_SECONDS * 2,
      },
    }), { abortSignal: signal });
  } catch (error) {
    if (error && error.name === 'ConditionalCheckFailedException') throw githubRateLimitError();
    throw error;
  }
}

async function createGithubIssue(metadata, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const getToken = options.getToken ?? getGithubToken;
  const repo = options.repo ?? process.env.GITHUB_ISSUE_REPO;
  const timeoutMs = options.timeoutMs ?? 3000;
  if (typeof fetchImpl !== 'function') throw new Error('GitHub fetch is not available');
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('invalid GitHub repository');
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    if (options.sourceIp) {
      await claimGithubIssueSlot(options.sourceIp, { signal, client: options.ddbClient ?? ddb, now: options.now ?? Date.now });
    }
    const token = await getToken(signal);
    if (typeof token !== 'string' || token.length === 0) throw new Error('GitHub token is invalid');
    const issue = buildGithubIssue(metadata);
    const headers = githubHeaders(token);
    const context = { repo, headers, signal, fetchImpl };
    const existing = await searchGithubIssue({ ...context, marker: issue.marker });
    return await (existing ?? postGithubIssue({ ...context, issue }));
  } catch (error) {
    if (error && error.status === 401) getGithubToken.reset();
    throw error;
  }
}

async function maybeCreateGithubIssue(metadata, reportKey, reportId, { createIssue, sourceIp }) {
  if (process.env.GITHUB_ISSUES_ENABLED !== 'true') return null;
  if (!sourceIp) {
    console.warn(JSON.stringify({ level: 'warn', type: 'github-issue-failed', reportId, name: 'MissingSourceIpError' }));
    return null;
  }
  try {
    const issue = await createIssue({ ...metadata, reportKey }, { sourceIp });
    if (issue) console.log(JSON.stringify({ type: 'github-issue-created', reportId, issue }));
    return issue;
  } catch (error) {
    console.warn(JSON.stringify({
      level: 'warn',
      type: 'github-issue-failed',
      reportId,
      name: error && error.name ? error.name : 'Error',
      status: error && error.status ? error.status : undefined,
    }));
    return null;
  }
}

/** Store screenshot + metadata; a failed retry keeps an accepted screenshot. */
async function persistBugReport(s3Client, { bucket, base, body, screenshotBytes }) {
  let screenshotKey = null;
  if (screenshotBytes && body.screenshot) {
    const ext = body.screenshot.mime === 'image/png' ? 'png' : 'jpg';
    screenshotKey = `${base}.${ext}`;
    await s3Client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: screenshotKey,
      Body: screenshotBytes,
      ContentType: body.screenshot.mime,
    }));
  }

  const { screenshot: _screenshot, ...context } = body;
  const reportKey = `${base}.json`;
  const metadata = {
    ...context,
    receivedAt: new Date().toISOString(),
    screenshot: screenshotKey
      ? {
          key: screenshotKey,
          mime: body.screenshot.mime,
          width: body.screenshot.width ?? null,
          height: body.screenshot.height ?? null,
          bytes: screenshotBytes.length,
        }
      : null,
  };
  try {
    await s3Client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: reportKey,
      Body: JSON.stringify(metadata),
      ContentType: 'application/json',
    }));
  } catch (err) {
    // A retry reuses the same keys; only remove the screenshot when no report
    // exists yet, so a failed retry cannot orphan an accepted report.
    if (screenshotKey && !(await bugReportExists(s3Client, bucket, reportKey))) {
      try { await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: screenshotKey })); } catch { /* best effort */ }
    }
    throw err;
  }
  return { reportKey, screenshotKey, metadata };
}

async function postBugReport(event, s3Client = s3, authenticatedPlayerId, createIssue = createGithubIssue) {
  const body = parseBody(event);
  if (authenticatedPlayerId && body && body.online && typeof body.online === 'object' && !Array.isArray(body.online)) {
    body.online.playerId = authenticatedPlayerId;
  }
  const err = validateBugReportBody(body);
  if (err) return json(400, { message: err });

  if (process.env.BUG_REPORTS_ENABLED !== 'true') {
    return json(202, { stored: false, reason: 'disabled' });
  }
  const bucket = process.env.DEBUG_LOG_BUCKET;
  if (!bucket) return json(500, { message: 'debug log bucket is not configured' });

  const maxBytes = Number(process.env.BUG_REPORT_MAX_BYTES || 4000000);
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes) {
    return json(413, { message: 'payload too large' });
  }

  let screenshotBytes = null;
  if (body.screenshot) {
    screenshotBytes = decodeScreenshot(body.screenshot);
    if (!screenshotBytes) return json(400, { message: 'invalid screenshot data' });
    if (screenshotBytes.length > 2600000) return json(413, { message: 'screenshot too large' });
    const pixels = body.screenshot.width * body.screenshot.height;
    if (!Number.isFinite(pixels) || pixels > 40_000_000) return json(413, { message: 'screenshot dimensions too large' });
  }

  const env = process.env.DEBUG_LOG_ENV || process.env.NODE_ENV || 'prod';
  const prefix = (process.env.BUG_REPORT_PREFIX || 'bug-reports').replace(/\/+$/, '');
  const now = new Date();
  const yyyy = now.toISOString().slice(0, 4);
  const mm = now.toISOString().slice(5, 7);
  const dd = now.toISOString().slice(8, 10);
  const reportId = keySegment(body.reportId);
  const base = `${prefix}/${env}/${yyyy}/${mm}/${dd}/${reportId}`;

  const { reportKey, screenshotKey, metadata } = await persistBugReport(
    s3Client, { bucket, base, body, screenshotBytes });

  console.log(JSON.stringify({
    type: 'bug-report',
    reportId: body.reportId,
    sessionId: body.sessionId,
    matchId: body.matchId,
    screenshotBytes: screenshotBytes ? screenshotBytes.length : 0,
    reportKey,
  }));

  const sourceIp = event.requestContext && event.requestContext.http && event.requestContext.http.sourceIp;
  const githubIssue = await maybeCreateGithubIssue(metadata, reportKey, body.reportId, { createIssue, sourceIp });

  return json(201, {
    stored: true,
    reportId: body.reportId,
    keys: { report: reportKey, screenshot: screenshotKey },
    ...(githubIssue ? { githubIssue } : {}),
  });
}

/** A retry reuses the same report key; an unreadable report is kept, not cleaned. */
/* List by exact prefix: the documented use for the s3:prefix condition. */
async function bugReportExists(s3Client, bucket, key) {
  try {
    const out = await s3Client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }));
    const contents = (out && out.Contents) || [];
    return contents.some((entry) => entry && entry.Key === key);
  } catch {
    return true;
  }
}

/** Keep untrusted key segments inside one S3 "folder" and free of separators. */
function keySegment(value) {
  return String(value)
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/\.{2,}/g, '.')
    .slice(0, 128);
}

const ONLINE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateOnlineCode() {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) code += ONLINE_CODE_ALPHABET[bytes[i] % ONLINE_CODE_ALPHABET.length];
  return code;
}

function toOnlineMatch(m) {
  const seen = new Set();
  const players = Array.isArray(m.players)
    ? m.players.filter((p) => p && typeof p.playerId === 'string' && !seen.has(p.playerId) && seen.add(p.playerId))
    : [];
  return {
    code: m.code,
    actionLogVersion: m.actionLogVersion,
    status: m.status,
    createdAt: m.createdAt,
    maxPlayers: m.maxPlayers,
    settings: m.settings || {},
    players,
    activeTeam: typeof m.activeTeam === 'number' ? m.activeTeam : 0,
    turn: typeof m.turn === 'number' ? m.turn : 1,
    turnStartedAt: m.turnStartedAt || m.createdAt,
    turnSeconds: typeof m.turnSeconds === 'number' ? m.turnSeconds : (m.settings && m.settings.turnSeconds) || 45,
    winnerTeam: m.winnerTeam != null ? m.winnerTeam : null,
    endReason: m.endReason || null,
    phase: m.phase || 'aim',
    hasFired: !!m.hasFired,
    engineVersion: m.engineVersion || null,
    snapshot: m.snapshot || null,
    snapshotTick: typeof m.snapshotTick === 'number' ? m.snapshotTick : null,
  };
}

async function postOnlineMatch(event, ddbClient = ddb, authenticatedPlayerId) {
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { message: 'invalid body' });
  const identity = resolvePlayerId(body, authenticatedPlayerId);
  if (identity.error) return identity.error;
  body.playerId = identity.playerId;
  if (!isStr(body.playerId)) return json(400, { message: 'playerId is required' });
  if (!isStr(body.playerName)) return json(400, { message: 'playerName is required' });
  // A client built for other rules must not open a room it cannot play.
  const versionError = engineVersionPreflight(body, ENGINE_VERSION);
  if (versionError) return json(versionError.status, { message: versionError.message });
  const teamName = isStr(body.teamName) ? body.teamName : 'Team 1';
  const settings = (body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) ? body.settings : {};
  if (settings.seed === undefined) {
    settings.seed = Math.floor(Math.random() * 1_000_000_000);
  }
  // DynamoDB rejects `undefined` values; keep only defined keys.
  const cleanSettings = {};
  for (const k of ['turnSeconds', 'wind', 'difficulty', 'map', 'mode', 'loadout', 'actionMode', 'wormsPerTeam', 'teamCount', 'teamNames', 'seed']) {
    if (settings[k] !== undefined) cleanSettings[k] = settings[k];
  }
  // Online boundary: Action is local-only (browsers force Duel online), so a
  // stored room must never carry actionMode:true into replay.
  cleanSettings.actionMode = false;

  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateOnlineCode();
    const now = new Date().toISOString();
    const item = {
      pk: `ONLINE#${code}`,
      sk: 'META',
      type: 'online-match',
      code,
      // Identity of this room, distinct from the reusable invite code: action
      // rows are partitioned by it so a reissued code never sees the old log.
      instanceId: crypto.randomUUID(),
      actionLogVersion: ACTION_LOG_VERSION,
      status: 'waiting',
      createdAt: now,
      maxPlayers: 2,
      settings: cleanSettings,
      activeTeam: 0,
      turn: 1,
      turnStartedAt: now,
      turnSeconds: (settings.turnSeconds != null ? settings.turnSeconds : 45),
      winnerTeam: null,
      endReason: null,
      phase: 'aim',
      hasFired: false,
      expiresAt: onlineExpiresAt(),
      engineVersion: ENGINE_VERSION,
      revision: 0,
      ammo: [{ bazooka: 999, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 1 },
             { bazooka: 999, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 1 }],
      players: [{ playerId: body.playerId, playerName: body.playerName, teamName }],
    };
    try {
      await ddbClient.send(new PutCommand({
        TableName: TABLE,
        Item: item,
        ConditionExpression: 'attribute_not_exists(pk)',
      }));
      return json(201, { code, link: `/online/${code}`, match: toOnlineMatch(item) });
    } catch (err) {
      if (err && err.name === 'ConditionalCheckFailedException') continue;
      throw err;
    }
  }
  return json(500, { message: 'could not allocate a unique code' });
}

async function joinOnlineMatch(event, rawCode, ddbClient = ddb, authenticatedPlayerId) {
  const code = String(rawCode || '').toUpperCase().trim();
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { message: 'invalid body' });
  const identity = resolvePlayerId(body, authenticatedPlayerId);
  if (identity.error) return identity.error;
  body.playerId = identity.playerId;
  if (!isStr(body.playerId)) return json(400, { message: 'playerId is required' });
  if (!isStr(body.playerName)) return json(400, { message: 'playerName is required' });
  const got = await ddbClient.send(new GetCommand({
    TableName: TABLE,
    Key: { pk: `ONLINE#${code}`, sk: 'META' },
  }));
  if (!got.Item) return json(404, { message: 'match not found' });
  const match = got.Item;
  if (match.actionLogVersion !== ACTION_LOG_VERSION) return legacyGone();
  if (match.engineVersion !== ENGINE_VERSION) return engineGone();
  // Reject a stale client before it claims a slot it cannot play.
  const versionError = engineVersionPreflight(body, ENGINE_VERSION);
  if (versionError) return json(versionError.status, { message: versionError.message });
  const teamName = isStr(body.teamName) ? body.teamName : `Team ${(Array.isArray(match.players) ? match.players.length : 0) + 1}`;

  if (Array.isArray(match.players) && match.players.some((p) => p && p.playerId === body.playerId)) {
    return json(200, { code: match.code, match: toOnlineMatch(match) });
  }
  if (!Array.isArray(match.players) || match.players.length >= (match.maxPlayers || 2)) {
    return json(409, { message: 'match is full' });
  }

  const newPlayer = { playerId: body.playerId, playerName: body.playerName, teamName };
  const now = new Date().toISOString();
  try {
    await ddbClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `ONLINE#${code}`, sk: 'META' },
      UpdateExpression: 'SET players = list_append(players, :p), #s = :ready, activeTeam = :at, turn = :t, turnStartedAt = :ts, expiresAt = :exp',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':p': [newPlayer], ':ready': 'ready', ':max': match.maxPlayers || 2, ':at': 0, ':t': 1, ':ts': now, ':exp': onlineExpiresAt(), ':engine': match.engineVersion, ':created': match.createdAt },
      // Capacity alone could land on a different room: a code can be reissued
      // after TTL expiry between this read and the write. Pin the inspected
      // instance (and its rules version) in the commit.
      ConditionExpression: 'size(players) < :max AND engineVersion = :engine AND createdAt = :created',
    }));
  } catch (err) {
    if (err && err.name === 'ConditionalCheckFailedException') {
      const after = await ddbClient.send(new GetCommand({
        TableName: TABLE,
        Key: { pk: `ONLINE#${code}`, sk: 'META' },
      }));
      if (!after.Item) return json(404, { message: 'match not found' });
      if (Array.isArray(after.Item.players) && after.Item.players.length >= (after.Item.maxPlayers || 2)) {
        return json(409, { message: 'match is full' });
      }
      return json(409, { message: 'match changed, try again' });
    }
    throw err;
  }

  const after = await ddbClient.send(new GetCommand({
    TableName: TABLE,
    Key: { pk: `ONLINE#${code}`, sk: 'META' },
  }));
  if (!after.Item) return json(404, { message: 'match not found' });
  return json(200, { code: after.Item.code, match: toOnlineMatch(after.Item) });
}

async function getOnlineMatch(event, rawCode, ddbClient = ddb, authenticatedPlayerId) {
  const code = String(rawCode || '').toUpperCase().trim();
  const got = await ddbClient.send(new GetCommand({
    TableName: TABLE,
    Key: { pk: `ONLINE#${code}`, sk: 'META' },
  }));
  if (!got.Item) return json(404, { message: 'match not found' });
  let match = got.Item;
  if (match.actionLogVersion !== ACTION_LOG_VERSION) return legacyGone();
  if (match.engineVersion !== ENGINE_VERSION) return engineGone();
  if (authenticatedPlayerId && !(Array.isArray(match.players) && match.players.some((player) => player && player.playerId === authenticatedPlayerId))) {
    return json(403, { message: 'not a participant' });
  }

  const log = await getActionLog(code, ddbClient, false, match.instanceId);
  const actions = log.actions;

  // A draw has no winnerTeam, so phase is the authoritative terminal marker.
  if (match.status === 'ready' && (match.phase === 'gameover' || (match.snapshot && match.snapshot.phase === 'gameover'))) {
    await ddbClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `ONLINE#${code}`, sk: 'META' },
      UpdateExpression: 'SET #status = :finished, expiresAt = :exp',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':finished': 'finished', ':exp': onlineExpiresAt() },
    }));
    match.status = 'finished';
  }

  // Server-side turn expiry advance.
  if (match.status === 'ready' && match.winnerTeam == null && match.phase !== 'gameover' && isTurnExpired(match, Date.now())) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (match.status !== 'ready' || match.winnerTeam != null || match.phase === 'gameover') break;
      if (!isTurnExpired(match, Date.now())) break;
      const expectedRevision = match.revision || 0;
      const now = new Date().toISOString();
      const advance = expiredTurnUpdate(match, now);
      try {
        await ddbClient.send(new UpdateCommand({
          TableName: TABLE,
          Key: { pk: `ONLINE#${code}`, sk: 'META' },
          UpdateExpression: 'SET activeTeam = :at, turn = :t, turnStartedAt = :ts, #phase = :aim, hasFired = :false, weapon = :weapon, snapshot = :null, snapshotTick = :null, revision = :revision, expiresAt = :exp',
          ExpressionAttributeNames: { '#phase': 'phase' },
          ExpressionAttributeValues: { ':at': advance.activeTeam, ':t': advance.turn, ':ts': now, ':old': match.turnStartedAt, ':expectedRevision': expectedRevision, ':aim': 'aim', ':false': false, ':weapon': 'bazooka', ':null': null, ':revision': expectedRevision + 1, ':exp': onlineExpiresAt() },
          ConditionExpression: 'turnStartedAt = :old AND (attribute_not_exists(revision) OR revision = :expectedRevision)',
        }));
        match = { ...match, ...advance, revision: expectedRevision + 1 };
        break;
      } catch (err) {
        if (!err || err.name !== 'ConditionalCheckFailedException') throw err;
        const after = await ddbClient.send(new GetCommand({
          TableName: TABLE,
          Key: { pk: `ONLINE#${code}`, sk: 'META' },
        }));
        if (!after.Item) break;
        match = after.Item;
      }
    }
  }

  const out = toOnlineMatch(match);
  out.actions = actions;
  return json(200, { code: match.code, match: out });
}


function toActionLogEntry(item) {
  return {
    seq: item.seq,
    tick: item.tick,
    engineTick: item.engineTick,
    turn: item.turn,
    action: item.action,
    playerId: item.playerId,
    clientActionId: item.clientActionId,
    at: item.at,
    ...(item.syncOnly ? { syncOnly: true } : {}),
  };
}

// Action rows live under the room instance, not only the invite code: codes are
// reissued once a room expires and its rows can outlive the metadata TTL, so a
// code-only partition could feed the old room's log to the new one. Rooms
// created before instanceId existed keep the legacy partition until they expire.
function actionLogPk(code, instanceId) {
  return instanceId ? `MATCH#${code}#${instanceId}` : 'MATCH#' + code;
}

async function getActionLog(code, ddbClient = ddb, includeSync = false, instanceId) {
  const actions = [];
  let exclusiveStartKey;
  do {
    const query = {
      TableName: TABLE,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': actionLogPk(code, instanceId), ':prefix': 'ACTION#' },
      ConsistentRead: true,
      ScanIndexForward: true,
    };
    if (exclusiveStartKey) query.ExclusiveStartKey = exclusiveStartKey;
    const result = await ddbClient.send(new QueryCommand(query));
    actions.push(...(result.Items || []).map(toActionLogEntry));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  const sorted = sortActions(actions);
  return { actions: includeSync ? sorted : sorted.filter((entry) => !entry.syncOnly) };
}

async function replayOnlineMatch(code, ddbClient, authenticatedPlayerId) {
  const client = ddbClient || ddb;
  const normalized = String(code).toUpperCase().trim();
  const got = await client.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + normalized, sk: 'META' } }));
  if (!got.Item) return null;
  if (got.Item.actionLogVersion !== ACTION_LOG_VERSION) return LEGACY_MATCH;
  if (authenticatedPlayerId && !(Array.isArray(got.Item.players) && got.Item.players.some((player) => player && player.playerId === authenticatedPlayerId))) {
    return FORBIDDEN_MATCH;
  }
  if (got.Item.engineVersion !== ENGINE_VERSION) return ENGINE_MISMATCH;
  const log = await getActionLog(normalized, client, false, got.Item.instanceId);
  return replayActionLog({ GameEngine, match: got.Item, actions: log.actions });
}

// O engine guarda propositalmente a municao do bazooka como Infinity (ilimitada).
// O DynamoDB nao marshal numeros nao finitos (Infinity / -Infinity / NaN) e o
// SDK lança SerializationException. Este helper retira numeros nao finitos de
// um valor antes de persisti-lo, SEM mutar o original: o engine em memoria, o
// replay e o cliente continuam vendo Infinity, apenas o item gravado fica valido.
// shortcut: cobre objetos/arrays/numeros puros; revisar se o snapshot ganhar
// Date, bigint ou outros tipos nao-JSON.
function dynamoSafe(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(dynamoSafe);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = dynamoSafe(child);
    return out;
  }
  return value;
}

async function submitAction(event, rawCode, ddbClient, authenticatedPlayerId) {
  if (!ddbClient) ddbClient = ddb;
  const code = String(rawCode || '').toUpperCase().trim();
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { message: 'invalid body' });
  const identity = resolvePlayerId(body, authenticatedPlayerId);
  if (identity.error) return identity.error;
  body.playerId = identity.playerId;
  if (!isStr(body.playerId)) return json(400, { message: 'playerId is required' });
  if (!isStr(body.clientActionId)) return json(400, { message: 'clientActionId is required' });
  if (!body.action || typeof body.action !== 'object' || Array.isArray(body.action)) return json(400, { message: 'action is required' });
  const action = body.action;
  if (!isStr(action.type)) return json(400, { message: 'action.type is required' });
  const rawTick = (typeof body.tick === 'number' && Number.isFinite(body.tick)) ? body.tick : (typeof body.engineTick === 'number' && Number.isFinite(body.engineTick)) ? body.engineTick : null;
  const engineTick = rawTick == null ? null : Math.max(0, Math.min(1000000, Math.floor(rawTick)));

  const got = await ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' } }));
  if (!got.Item) return json(404, { message: 'match not found' });
  const match = got.Item;
  if (match.actionLogVersion !== ACTION_LOG_VERSION) return legacyGone();
  if (match.engineVersion !== ENGINE_VERSION) return engineGone();

  const players = Array.isArray(match.players) ? match.players : [];
  const syncId = action.type === 'endTurn' && body.clientActionId.endsWith('-endTurn-sync')
    ? body.clientActionId
    : null;
  // Idempotency: check before readiness, turn and phase validation.
  const log = await getActionLog(code, ddbClient, true, match.instanceId);
  const allActions = log.actions;
  const actions = allActions.filter((entry) => !entry.syncOnly);
  const duplicate = allActions.find((entry) => entry.clientActionId === body.clientActionId);
  const duplicateResult = duplicateResponse(code, match, duplicate, body.playerId, action);
  if (duplicateResult) return duplicateResult;

  if (Buffer.byteLength(JSON.stringify(action), 'utf8') > MAX_ACTION_BYTES) return json(413, { message: 'action too large' });
  const actionError = validateAction(action, WEAPONS);
  if (actionError) return json(400, { message: actionError });

  if (match.status !== 'ready') return json(409, { message: 'match not ready' });
  if (match.winnerTeam != null) return json(409, { message: 'match finished' });
  if (!players.some((p) => p && p.playerId === body.playerId)) return json(403, { message: 'not a participant' });
  if (syncId && (match.phase || 'aim') === 'aim') return json(409, { message: 'shot not found' });

  if (players[match.activeTeam] && players[match.activeTeam].playerId !== body.playerId) return json(409, { message: 'not your turn' });

  const phase = match.phase || 'aim';
  const type = action.type;
  const syncOnly = type === 'endTurn' && phase !== 'aim';
  const gated = checkActionPhase({ phase, type, hasFired: match.hasFired });
  if (gated) return json(gated.status, { message: gated.message });

  if (allActions.length >= ACTION_CAP) return json(409, { message: 'action log full' });

  const now = new Date().toISOString();
  const seq = allActions.reduce((m, a) => Math.max(m, (a && typeof a.seq === 'number') ? a.seq : 0), 0) + 1;
  const currentTick = typeof match.snapshotTick === 'number' ? match.snapshotTick : 0;
  // The client stamps its own engine tick, which keeps running between turns.
  // Never let one action fast-forward more than a turn of simulation: a stale
  // or hostile tick could otherwise end the match by replaying to MAX_TICKS.
  const turnSeconds = typeof match.turnSeconds === 'number' && match.turnSeconds > 0 ? match.turnSeconds : 45;
  const turnTicks = Math.ceil(turnSeconds * 60) + 1;
  const requestedTick = engineTick != null ? engineTick : currentTick;
  let actionTick = Math.max(currentTick, Math.min(requestedTick, currentTick + turnTicks));
  const matchTurn = match.turn || 1;
  const revision = typeof match.revision === 'number' ? match.revision : 0;
  const actorIndex = players.findIndex((p) => p && p.playerId === body.playerId);
  const makeEntry = (tick) => ({ seq, tick, turn: matchTurn, engineTick: tick, action, playerId: body.playerId, clientActionId: body.clientActionId, at: now, ...(syncOnly ? { syncOnly: true } : {}) });
  let entry = makeEntry(actionTick);
  if (!syncOnly) {
    try {
      let before = replayActionLog({ GameEngine, match, actions, stopTick: actionTick });
      if (before.snapshot.turn < matchTurn || before.snapshot.activeTeam !== actorIndex) {
        // A paused/reloaded client may still stamp an old tick. Recover through
        // expired turns, but never apply its input to the opponent's worm.
        const recoveryTick = Math.max(actionTick, (matchTurn - 1) * turnTicks);
        actionTick = Math.min(recoveryTick, currentTick + turnTicks * Math.max(1, matchTurn));
        entry = makeEntry(actionTick);
        before = replayActionLog({ GameEngine, match, actions, stopTick: actionTick });
      }
      if (before.snapshot.turn !== matchTurn || before.snapshot.activeTeam !== actorIndex) {
        return json(409, { message: 'stale action tick' });
      }
    } catch (err) {
      logError(err, event, 'replay-rejected', 'warn');
      return json(409, { message: 'illegal action' });
    }
  }

  // Replay before writing anything: an action the engine cannot apply must
  // leave both the match item and the action log untouched.
  let replay;
  try {
    replay = replayActionLog({
      GameEngine,
      match,
      actions: syncOnly ? actions : [...actions, entry],
      stopTick: syncOnly ? actionTick + 1 : actionTick,
    });
  } catch (err) {
    logError(err, event, 'replay-rejected', 'warn');
    return json(409, { message: 'illegal action' });
  }
  const snap = replay.snapshot;
  const fired = snap.phase === 'projectile' || snap.phase === 'settle';
  // A rejected fire (no ammo, launched worm, …) is otherwise accepted and
  // incorrectly flips the room into a phase the player cannot leave.
  if (type === 'fire' && snap.phase === 'aim' && snap.turn === matchTurn) {
    return json(409, { message: 'fire had no effect' });
  }
  if (type === 'releaseCharge' && snap.phase === 'aim' && snap.turn === matchTurn) {
    return json(409, { message: 'release had no effect' });
  }
  if (syncOnly && snap.phase !== 'aim' && snap.phase !== 'gameover') {
    return json(409, { message: 'shot still in flight' });
  }
  if (syncOnly && snap.turn < matchTurn) {
    return json(409, { message: 'stale sync tick' });
  }
  const updates = {
    turnSeconds: snap.turnSeconds,
    phase: snap.phase,
    weapon: snap.weapon,
    hasFired: fired,
    winnerTeam: snap.winnerTeam,
    endReason: snap.endReason,
    engineVersion: replay.engineVersion,
    snapshot: dynamoSafe(snap),
    snapshotTick: replay.tick,
    revision: revision + 1,
    expiresAt: onlineExpiresAt(),
  };
  // getOnlineMatch advances an expired turn on its own. A replay that stopped
  // at an earlier tick must not drag the match back to the previous team.
  if (snap.turn >= matchTurn) {
    updates.turn = snap.turn;
    updates.activeTeam = snap.activeTeam;
    if (snap.turn > matchTurn) updates.turnStartedAt = now;
  }
  if (snap.phase === 'gameover') updates.status = 'finished';

  // Sync entries are stored for idempotency but filtered out of gameplay replay.
  const transactItems = [];
  const sk = `ACTION#${String(matchTurn).padStart(4, '0')}#${String(seq).padStart(4, '0')}`;
  transactItems.push({
    Put: {
      TableName: TABLE,
      Item: { pk: actionLogPk(code, match.instanceId), sk, ...entry, expiresAt: onlineExpiresAt() },
      ConditionExpression: 'attribute_not_exists(pk)',
    },
  });

  const exprParts = [];
  const names = {};
  const values = {};
  for (const [k, v] of Object.entries(updates)) {
    exprParts.push('#' + k + ' = :' + k);
    names['#' + k] = k;
    values[':' + k] = v;
  }
  values[':expectedRevision'] = revision;
  values[':ready'] = 'ready';
  names['#status'] = 'status';
  // Pin the metadata write to the instance that was inspected: if the room
  // expired and its code was reissued before commit, the action would land in
  // the retired instance's log while its snapshot landed in the new room.
  // Rooms created before instanceId existed keep the old condition.
  const instanceCondition = match.instanceId
    ? ' AND instanceId = :instanceId'
    : ' AND attribute_not_exists(instanceId)';
  if (match.instanceId) values[':instanceId'] = match.instanceId;
  transactItems.push({
    Update: {
      TableName: TABLE,
      Key: { pk: 'ONLINE#' + code, sk: 'META' },
      UpdateExpression: 'SET ' + exprParts.join(', '),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ConditionExpression: '(attribute_not_exists(revision) OR revision = :expectedRevision) AND #status = :ready' + instanceCondition,
    },
  });
  try {
    await ddbClient.send(new TransactWriteItemsCommand({ TransactItems: transactItems }));
  } catch (err) {
    if (err && err.name === 'TransactionCanceledException') {
      const [after, latestLog] = await Promise.all([
        ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' } })),
        getActionLog(code, ddbClient, true, match.instanceId),
      ]);
      const stored = after.Item || match;
      const duplicate = latestLog.actions.find((entry) => entry.clientActionId === body.clientActionId);
      const duplicateResult = duplicateResponse(code, stored, duplicate, body.playerId, action);
      return duplicateResult || json(409, { message: 'concurrent action, retry' });
    }
    throw err;
  }

  const after = await ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' } }));
  const stored = after.Item || Object.assign({}, match, updates);
  return json(200, { code, match: toOnlineMatch(stored) });
}

async function forfeitOnlineMatch(event, rawCode, ddbClient, authenticatedPlayerId) {
  if (!ddbClient) ddbClient = ddb;
  const code = String(rawCode || '').toUpperCase().trim();
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { message: 'invalid body' });
  const identity = resolvePlayerId(body, authenticatedPlayerId);
  if (identity.error) return identity.error;
  body.playerId = identity.playerId;
  if (!isStr(body.playerId)) return json(400, { message: 'playerId is required' });

  const got = await ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' } }));
  if (!got.Item) return json(404, { message: 'match not found' });
  const match = got.Item;
  if (match.actionLogVersion !== ACTION_LOG_VERSION) return legacyGone();
  if (match.engineVersion !== ENGINE_VERSION) return engineGone();
  const players = Array.isArray(match.players) ? match.players : [];
  if (!players.some((p) => p && p.playerId === body.playerId)) return json(403, { message: 'not a participant' });

  // A draw has no winnerTeam; phase is the authoritative terminal marker.
  if (match.winnerTeam != null || match.phase === 'gameover') {
    return json(200, { code: match.code, match: toOnlineMatch(match) });
  }

  const opponentIdx = players.findIndex((p) => p && p.playerId !== body.playerId);
  const winner = opponentIdx >= 0 ? opponentIdx : null;
  const now = new Date().toISOString();
  // Conditional write: a concurrent forfeit may have settled the match after
  // our read. Undecided matches store winnerTeam as an explicit NULL, which
  // DynamoDB treats as present, so the condition must accept absent OR null.
  // The loser of the race re-reads and returns the settled record instead of
  // overwriting the winner the other response already reported as final.
  try {
    await ddbClient.send(new UpdateCommand({
      TableName: TABLE,
      Key: { pk: 'ONLINE#' + code, sk: 'META' },
      UpdateExpression: 'SET #s = :finished, winnerTeam = :w, endReason = :r, finishedAt = :f, expiresAt = :exp',
      ConditionExpression: '(attribute_not_exists(winnerTeam) OR winnerTeam = :nowinner) AND (attribute_not_exists(#p) OR #p <> :over)',
      ExpressionAttributeNames: { '#s': 'status', '#p': 'phase' },
      ExpressionAttributeValues: { ':finished': 'finished', ':w': winner, ':r': 'surrender', ':f': now, ':exp': onlineExpiresAt(), ':nowinner': null, ':over': 'gameover' },
    }));
  } catch (err) {
    if (err && err.name === 'ConditionalCheckFailedException') {
      const settled = await ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' }, ConsistentRead: true }));
      const cur = settled.Item || match;
      // The condition only refuses a settled match; confirm terminal before
      // reporting success so the caller can rely on the response.
      if (cur.winnerTeam == null && cur.phase !== 'gameover') return json(409, { message: 'concurrent action, retry' });
      return json(200, { code: cur.code, match: toOnlineMatch(cur) });
    }
    throw err;
  }

  const after = await ddbClient.send(new GetCommand({ TableName: TABLE, Key: { pk: 'ONLINE#' + code, sk: 'META' } }));
  const stored = after.Item || match;
  return json(200, { code: stored.code, match: toOnlineMatch(stored) });
}

exports.handler = async (event, dependencies = {}) => {
  const method = (event.requestContext && event.requestContext.http && event.requestContext.http.method) || event.httpMethod || 'GET';
  const path = (event.rawPath || event.path || '/').replace(/\/+$/, '') || '/';
  const mode = process.env.AUTH_MODE || 'observe';
  const getSecret = dependencies.getSecret || getAuthSecret;
  try {
    // CORS preflight: API Gateway forwards OPTIONS to this Lambda via the
    // catch-all route, so answer 2xx here instead of falling through to 404
    // (a 404 preflight breaks the browser's CORS check).
    if (method === 'OPTIONS') return { statusCode: 204, headers: {}, body: '' };
    if (method === 'GET' && path === '/health') return await health();
    if (method === 'GET' && path === '/api/leaderboard') return await getLeaderboard(event);
    if (method === 'POST' && path === '/api/auth/session') return await postAuthSession(event, getSecret);

    let identity = null;
    try {
      identity = await requestIdentity(event, getSecret);
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      console.log(JSON.stringify({ type: 'auth-invalid', path, requestId: event.requestContext && event.requestContext.requestId }));
      if (mode === 'enforce') return json(401, { message: 'invalid or expired token' });
    }
    if (mode === 'enforce' && !identity) return json(401, { message: 'authentication required' });
    const playerId = identity && identity.playerId;

    if (method === 'GET' && path === '/api/matches') return await getMatches(event, dependencies.ddb, playerId);
    if (method === 'POST' && path === '/api/matches') return await postMatch(event, dependencies.ddb, playerId);
    if (method === 'GET' && /^\/api\/matches\/online\/[^/]+$/.test(path)) { const c = path.match(/^\/api\/matches\/online\/([^/]+)$/)[1]; return await getOnlineMatch(event, decodeURIComponent(c), dependencies.ddb, playerId); }
    if (method === 'POST' && path === '/api/matches/online') return await postOnlineMatch(event, dependencies.ddb, playerId);
    const onlineJoin = path.match(/^\/api\/matches\/online\/([^/]+)\/join$/);
    if (method === 'POST' && onlineJoin) return await joinOnlineMatch(event, decodeURIComponent(onlineJoin[1]), dependencies.ddb, playerId);
    const onlineAction = path.match(/^\/api\/matches\/online\/([^/]+)\/action$/);
    if (method === 'POST' && onlineAction) return await submitAction(event, decodeURIComponent(onlineAction[1]), dependencies.ddb, playerId);
    const onlineForfeit = path.match(/^\/api\/matches\/online\/([^/]+)\/forfeit$/);
    if (method === 'POST' && onlineForfeit) return await forfeitOnlineMatch(event, decodeURIComponent(onlineForfeit[1]), dependencies.ddb, playerId);
    const onlineReplay = path.match(/^\/api\/matches\/online\/([^/]+)\/replay$/);
    if (method === 'GET' && onlineReplay) {
      const replay = await replayOnlineMatch(decodeURIComponent(onlineReplay[1]), dependencies.ddb, playerId);
      if (replay === LEGACY_MATCH) return legacyGone();
      if (replay === ENGINE_MISMATCH) return engineGone();
      if (replay === FORBIDDEN_MATCH) return json(403, { message: 'not a participant' });
      return replay ? json(200, replay) : json(404, { message: 'match not found' });
    }
    if (method === 'POST' && path === '/api/debug-logs') return await postDebugLog(event);
    if (method === 'POST' && path === '/api/bug-reports') return await postBugReport(event, undefined, playerId);
    return json(404, { message: 'Not found' });
  } catch (err) {
    logError(err, event);
    return json(500, { message: 'Internal error' });
  }
};


exports.LEGACY_MATCH = LEGACY_MATCH;
exports.FORBIDDEN_MATCH = FORBIDDEN_MATCH;
exports.ENGINE_MISMATCH = ENGINE_MISMATCH;
exports.health = health;
exports.getLeaderboard = getLeaderboard;
exports.getMatches = getMatches;
exports.postMatch = postMatch;
exports.postOnlineMatch = postOnlineMatch;
exports.joinOnlineMatch = joinOnlineMatch;
exports.getOnlineMatch = getOnlineMatch;
exports.submitAction = submitAction;
exports.forfeitOnlineMatch = forfeitOnlineMatch;
exports.getActionLog = getActionLog;
exports.replayOnlineMatch = replayOnlineMatch;
exports.replayOnlineTurn = replayOnlineMatch;
exports.replayMatch = exports.replayOnlineMatch;
exports.replayTurn = exports.replayOnlineMatch;
exports.generateOnlineCode = generateOnlineCode;
exports.postDebugLog = postDebugLog;
exports.validateDebugLogBody = validateDebugLogBody;
exports.postBugReport = postBugReport;
exports.validateBugReportBody = validateBugReportBody;
exports.buildGithubIssue = buildGithubIssue;
exports.createGithubIssue = createGithubIssue;
exports.getGithubToken = getGithubToken;
exports.keyOf = keyOf;
exports.validateBody = validateBody;
exports.validateAction = validateAction;
exports.checkActionPhase = checkActionPhase;
exports.logError = logError;
exports.createSession = createSession;
exports.verifyToken = verifyToken;
exports.postAuthSession = postAuthSession;
