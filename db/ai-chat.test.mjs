/**
 * Headless test of the AI chat data layer — ai_conversations + ai_messages
 * (0008_ai_chat.sql, + turn_outcome in 0028_ai_message_turn_outcome.sql) and
 * their repository (ai-chat.ts) — against real SQLite via node:sqlite. Mirrors
 * db/nutrition.test.mjs; op-sqlite is never loaded. Run: npm run db:test.
 *
 * Sections 9-12 cover the turn-outcome audit trail: the 0028 back-fill over
 * rows written before it existed, the outcome vocabulary round-tripping, the
 * stop-reason mapping, and the retry path — which must APPEND beside the
 * fragment it replaces, never delete it, so a reload shows what the record
 * holds.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../src/lib/db/migrate.ts';
import { MIGRATIONS } from '../src/lib/db/migrations.generated.ts';
import {
  appendMessage,
  createConversation,
  getOrCreateActiveConversation,
  keepUnsentTail,
  landedWriteCalls,
  latestConversation,
  listMessages,
  listThread,
  markSupersededTurns,
  outcomeForStopReason,
  parseToolCalls,
  setConversationTitle,
} from '../src/lib/db/repositories/ai-chat.ts';

let pass = 0;
let fail = 0;
const ok = (n) => {
  pass++;
  console.log(`  ok   ${n}`);
};
const bad = (n, e) => {
  fail++;
  console.log(`  FAIL ${n}${e ? ' — ' + e : ''}`);
};
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

function makeDb(raw) {
  return {
    run: (sql, params = []) => {
      raw.prepare(sql).run(...params);
    },
    all: (sql, params = []) => raw.prepare(sql).all(...params),
    get: (sql, params = []) => raw.prepare(sql).get(...params),
    transaction: (fn) => {
      raw.exec('BEGIN');
      try {
        fn();
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/**
 * A migrated in-memory database. `upTo` stops the runner at a version so a
 * later migration can be tested as an UPGRADE over rows that already exist —
 * `migrateAll()` then finishes the job.
 */
function freshDb(upTo = Infinity) {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const db = makeDb(raw);
  const executor = {
    exec: (sql) => raw.exec(sql),
    getUserVersion: () => raw.prepare('PRAGMA user_version').get().user_version,
    setUserVersion: (n) => raw.exec(`PRAGMA user_version = ${n}`),
    transaction: db.transaction,
  };
  const migrateAll = () => migrate(executor, MIGRATIONS);
  migrate(
    executor,
    MIGRATIONS.filter((m) => m.version <= upTo)
  );
  return { raw, db, migrateAll };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

console.log('0. migrations: 0008 (ai chat) applies; both tables exist');
{
  const { raw } = freshDb();
  const version = raw.prepare('PRAGMA user_version').get().user_version;
  version >= 5 ? ok(`user_version is ${version} (>= 5)`) : bad('user_version', version);
  const tables = raw
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ai_conversations','ai_messages') ORDER BY name`
    )
    .all()
    .map((r) => r.name);
  JSON.stringify(tables) === JSON.stringify(['ai_conversations', 'ai_messages'])
    ? ok('ai_conversations + ai_messages exist')
    : bad('tables', JSON.stringify(tables));
}

console.log('1. ai_messages is append-only by design: no updated_at column');
{
  const { raw } = freshDb();
  const columns = raw
    .prepare(`SELECT name FROM pragma_table_info('ai_messages')`)
    .all()
    .map((r) => r.name);
  columns.includes('created_at') && !columns.includes('updated_at')
    ? ok('created_at only, like protocol_versions')
    : bad('columns', JSON.stringify(columns));
}

console.log('2. getOrCreateActiveConversation creates once, then resumes');
{
  const { db } = freshDb();
  const first = getOrCreateActiveConversation(db);
  UUID_RE.test(first.id) ? ok('created id is a v4 UUID') : bad('id shape', first.id);
  const second = getOrCreateActiveConversation(db);
  second.id === first.id ? ok('second call resumes the same thread') : bad('resume', second.id);
}

console.log('3. appendMessage persists role/content/tool_calls and returns its id');
{
  const { db, raw } = freshDb();
  const convo = createConversation(db);
  const calls = [
    { id: 'toolu_1', name: 'get_metric_series', input: { metric: 'hrv' }, result: '{"x":1}' },
  ];
  const userId = appendMessage(db, convo, 'user', 'How is my HRV?');
  const assistantId = appendMessage(db, convo, 'assistant', 'Down 12%.', calls);

  const userRow = raw.prepare('SELECT * FROM ai_messages WHERE id = ?').get(userId);
  userRow &&
  userRow.role === 'user' &&
  userRow.content === 'How is my HRV?' &&
  userRow.tool_calls === null &&
  userRow.created_at
    ? ok('plain user turn stored, tool_calls NULL')
    : bad('user row', JSON.stringify(userRow));

  const assistantRow = raw.prepare('SELECT * FROM ai_messages WHERE id = ?').get(assistantId);
  assistantRow && JSON.stringify(JSON.parse(assistantRow.tool_calls)) === JSON.stringify(calls)
    ? ok('assistant turn stores its tool-call record as JSON')
    : bad('assistant row', JSON.stringify(assistantRow));

  const empty = appendMessage(db, convo, 'assistant', 'plain', []);
  raw.prepare('SELECT tool_calls FROM ai_messages WHERE id = ?').get(empty).tool_calls === null
    ? ok('an empty tool-call array stores as NULL, not "[]"')
    : bad('empty array storage');
}

console.log('4. appendMessage touches the conversation, so "latest" tracks activity');
{
  const { db, raw } = freshDb();
  // Seed two backdated threads via INSERT — the updated_at trigger only fires
  // on UPDATE, so explicit values stick (an UPDATE-based backdate would be
  // restamped to "now" and make the assertion a same-millisecond coin flip).
  raw
    .prepare(
      `INSERT INTO ai_conversations (id, created_at, updated_at)
       VALUES ('older', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z'),
              ('newer', '2000-01-02T00:00:00.000Z', '2000-01-02T00:00:00.000Z')`
    )
    .run();
  latestConversation(db).id === 'newer' ? ok('seeded: newer is latest') : bad('seed order');
  appendMessage(db, 'older', 'user', 'hello again');
  latestConversation(db).id === 'older'
    ? ok('appending resurfaces the thread (updated_at trigger restamps)')
    : bad('latest ordering');
}

console.log('5. listMessages returns the thread oldest-first, insertion-stable');
{
  const { db } = freshDb();
  const convo = createConversation(db);
  appendMessage(db, convo, 'user', 'one');
  appendMessage(db, convo, 'assistant', 'two');
  appendMessage(db, convo, 'user', 'three');
  const other = createConversation(db);
  appendMessage(db, other, 'user', 'other thread');

  const contents = listMessages(db, convo).map((m) => m.content);
  JSON.stringify(contents) === JSON.stringify(['one', 'two', 'three'])
    ? ok('ordered oldest-first even within the same millisecond')
    : bad('order', JSON.stringify(contents));
}

console.log('6. deleting a conversation cascades to its messages');
{
  const { db, raw } = freshDb();
  const convo = createConversation(db);
  appendMessage(db, convo, 'user', 'soon gone');
  raw.prepare('DELETE FROM ai_conversations WHERE id = ?').run(convo);
  raw.prepare('SELECT count(*) c FROM ai_messages').get().c === 0
    ? ok('messages deleted with their conversation (FK CASCADE)')
    : bad('cascade');
}

console.log('7. CHECK constraints reject bad data at the DB layer');
{
  const { db, raw } = freshDb();
  const convo = createConversation(db);
  throws(() =>
    raw
      .prepare(
        `INSERT INTO ai_messages (id, conversation_id, role, content) VALUES ('x', ?, 'coach', 'hi')`
      )
      .run(convo)
  )
    ? ok('unknown role rejected by the enum CHECK')
    : bad('unknown role accepted');
  throws(() =>
    raw
      .prepare(
        `INSERT INTO ai_messages (id, conversation_id, role, content, tool_calls) VALUES ('y', ?, 'assistant', 'hi', 'not json')`
      )
      .run(convo)
  )
    ? ok('non-JSON tool_calls rejected by json_valid')
    : bad('bad json accepted');
  throws(() =>
    raw
      .prepare(`INSERT INTO ai_messages (id, conversation_id, role) VALUES ('z', ?, 'user')`)
      .run(convo)
  )
    ? ok('a message with no content rejected (content NOT NULL)')
    : bad('contentless message accepted');
  throws(() => appendMessage(db, 'no-such-conversation', 'user', 'orphan'))
    ? ok('orphan message rejected (FK enforced)')
    : bad('orphan accepted');
}

console.log('8. setConversationTitle + parseToolCalls round-trip');
{
  const { db } = freshDb();
  const convo = createConversation(db);
  setConversationTitle(db, convo, 'HRV deep-dive');
  latestConversation(db).title === 'HRV deep-dive' ? ok('title set') : bad('title');

  const calls = [
    { id: 't1', name: 'set_reminder', input: { title: 'Mg' }, result: '{}', declined: true },
  ];
  JSON.stringify(parseToolCalls(JSON.stringify(calls))) === JSON.stringify(calls)
    ? ok('parseToolCalls round-trips')
    : bad('round-trip');
  parseToolCalls(null).length === 0 && parseToolCalls('{"not":"array"}').length === 0
    ? ok('NULL and non-array parse to empty, never throw')
    : bad('lenient parse');
}

console.log('9. 0028: turn_outcome back-fills every pre-existing row as complete');
{
  // Build the database as it stood BEFORE 0028, write turns into it, then
  // upgrade — the real shape of an existing install taking this migration.
  const { raw, db, migrateAll } = freshDb(27);
  raw.prepare('PRAGMA user_version').get().user_version === 27
    ? ok('staged at user_version 27 (pre-0028)')
    : bad('stage version', raw.prepare('PRAGMA user_version').get().user_version);
  !raw
    .prepare(`SELECT name FROM pragma_table_info('ai_messages')`)
    .all()
    .map((r) => r.name)
    .includes('turn_outcome')
    ? ok('turn_outcome absent before 0028')
    : bad('column present too early');

  // Seeded with raw SQL: the repository writes turn_outcome now, and the whole
  // point is rows written by the OLD code path, which did not know the column.
  const convo = createConversation(db);
  const oldUser = 'legacy-user';
  const oldReply = 'legacy-reply';
  raw
    .prepare(
      `INSERT INTO ai_messages (id, conversation_id, role, content)
       VALUES (?, ?, 'user', 'legacy question'), (?, ?, 'assistant', 'legacy answer')`
    )
    .run(oldUser, convo, oldReply, convo);

  migrateAll();
  const version = raw.prepare('PRAGMA user_version').get().user_version;
  version >= 28 ? ok(`upgraded to user_version ${version} (>= 28)`) : bad('upgrade', version);

  const outcomes = raw
    .prepare('SELECT id, turn_outcome FROM ai_messages WHERE id IN (?, ?)')
    .all(oldUser, oldReply)
    .map((r) => r.turn_outcome);
  outcomes.length === 2 && outcomes.every((o) => o === 'complete')
    ? ok('pre-existing rows read as complete, never NULL or unknown')
    : bad('back-fill', JSON.stringify(outcomes));

  const column = raw
    .prepare(`SELECT * FROM pragma_table_info('ai_messages') WHERE name = 'turn_outcome'`)
    .get();
  column && column.notnull === 1 && column.dflt_value === `'complete'`
    ? ok("column is NOT NULL DEFAULT 'complete'")
    : bad('column shape', JSON.stringify(column));
}

console.log('10. every turn_outcome round-trips; the CHECK rejects anything else');
{
  const { db, raw } = freshDb();
  const convo = createConversation(db);
  const vocabulary = ['complete', 'truncated', 'tool_limit', 'refused', 'failed'];
  const ids = vocabulary.map((outcome) =>
    appendMessage(db, convo, 'assistant', `ended ${outcome}`, null, outcome)
  );
  const stored = listMessages(db, convo).map((m) => m.turn_outcome);
  JSON.stringify(stored) === JSON.stringify(vocabulary)
    ? ok('all five outcomes survive a write/read cycle')
    : bad('round-trip', JSON.stringify(stored));
  ids.every((id) => typeof id === 'string' && id.length > 0)
    ? ok('appendMessage still returns the new id')
    : bad('ids');

  appendMessage(db, convo, 'user', 'plain ask') &&
  raw.prepare(`SELECT turn_outcome o FROM ai_messages WHERE content = 'plain ask'`).get().o ===
    'complete'
    ? ok('a user turn defaults to complete without the caller saying so')
    : bad('default arg');

  throws(() => appendMessage(db, convo, 'assistant', 'bogus', null, 'partial'))
    ? ok('an outcome outside the vocabulary is rejected by the CHECK')
    : bad('bad outcome accepted');
  throws(() =>
    raw
      .prepare(
        `INSERT INTO ai_messages (id, conversation_id, role, content, turn_outcome) VALUES ('n', ?, 'assistant', 'x', NULL)`
      )
      .run(convo)
  )
    ? ok('NULL turn_outcome rejected (NOT NULL)')
    : bad('null outcome accepted');
}

console.log('11. outcomeForStopReason maps every wire stop reason');
{
  const expected = {
    end_turn: 'complete',
    max_tokens: 'truncated',
    tool_use_limit: 'tool_limit',
    refusal: 'refused',
  };
  const actual = Object.fromEntries(
    Object.keys(expected).map((reason) => [reason, outcomeForStopReason(reason)])
  );
  JSON.stringify(actual) === JSON.stringify(expected)
    ? ok('end_turn/max_tokens/tool_use_limit/refusal map as specified')
    : bad('mapping', JSON.stringify(actual));
  outcomeForStopReason('max_tokens') !== 'complete'
    ? ok('a cut-off turn can never be recorded as complete')
    : bad('max_tokens read as complete');
}

console.log('12. retry appends beside the fragment; the record matches the display');
{
  const { db, raw } = freshDb();
  const convo = createConversation(db);
  // The case that matters: the user approved a write, the tool ran, THEN the
  // model was cut off at max_tokens mid-sentence.
  const landedWrite = {
    id: 'toolu_w1',
    name: 'log_metric',
    input: { metric: 'weight', value: 178 },
    result: '{"ok":true}',
  };
  appendMessage(db, convo, 'user', 'log my weight at 178 and explain the trend');
  const fragmentId = appendMessage(
    db,
    convo,
    'assistant',
    'Logged. Your 7-day trend is',
    [landedWrite],
    'truncated'
  );
  // Retry: a NEW turn is appended. Nothing is deleted — there is no DELETE in
  // the repository at all, and the fragment must survive a reload.
  const retryId = appendMessage(db, convo, 'assistant', 'Logged. Trend is down 0.4 kg.', null);

  raw.prepare('SELECT count(*) c FROM ai_messages').get().c === 3
    ? ok('retry left all three rows in place (no delete)')
    : bad('row count', raw.prepare('SELECT count(*) c FROM ai_messages').get().c);
  raw.prepare('SELECT turn_outcome o FROM ai_messages WHERE id = ?').get(fragmentId).o ===
  'truncated'
    ? ok('the fragment is still on record, still marked truncated')
    : bad('fragment outcome');

  const thread = listThread(db, convo);
  JSON.stringify(thread.map((m) => m.superseded)) === JSON.stringify([false, true, false])
    ? ok('reload marks the fragment superseded, the retry live')
    : bad('superseded marks', JSON.stringify(thread.map((m) => m.superseded)));
  thread[1].id === fragmentId && thread[2].id === retryId
    ? ok('order preserved: fragment before its replacement')
    : bad('thread order');

  // What the screen derives live is the same rule over the same rows, so a
  // reloaded thread and an in-session one cannot disagree.
  const live = markSupersededTurns([
    { role: 'user' },
    { role: 'assistant' },
    { role: 'assistant' },
  ]);
  JSON.stringify(live.map((m) => m.superseded)) === JSON.stringify(thread.map((m) => m.superseded))
    ? ok('the live view-model derivation agrees with the stored thread')
    : bad('live vs stored', JSON.stringify(live.map((m) => m.superseded)));

  // The truncated turn must still be able to say the write landed.
  const isWrite = (name) => name.startsWith('log_') || name.startsWith('set_');
  const calls = parseToolCalls(
    raw.prepare('SELECT tool_calls FROM ai_messages WHERE id = ?').get(fragmentId).tool_calls
  );
  const landed = landedWriteCalls(calls, isWrite);
  landed.length === 1 && landed[0].name === 'log_metric'
    ? ok('the committed write survives on the truncated turn, readable after reload')
    : bad('landed writes', JSON.stringify(landed));
  landedWriteCalls(
    [
      { id: 'a', name: 'log_meal', input: {}, result: 'declined', declined: true },
      { id: 'b', name: 'log_workout', input: {}, result: 'boom', isError: true },
      { id: 'c', name: 'get_metric_series', input: {}, result: '{}' },
    ],
    isWrite
  ).length === 0
    ? ok('declined, errored and read-only calls are not reported as landed')
    : bad('landed filter too loose');
}

console.log('13. a finished reply is never "superseded" by a note that follows it (0064)');
{
  // The coach pass appends its note on its own, and since 0064 a tapped nudge
  // and a nudge-plan record do too. Each is an assistant row after an assistant
  // row, and the positional rule stamped the reply above it "Superseded" —
  // which only a retry of an UNFINISHED turn can make true.
  const { db } = freshDb();
  const convo = createConversation(db);
  appendMessage(db, convo, 'user', 'How was my week?');
  appendMessage(db, convo, 'assistant', 'Four sessions, protein short twice.');
  appendMessage(db, convo, 'assistant', 'Walk after lunch.'); // a tapped nudge
  appendMessage(db, convo, 'assistant', 'Planned notifications\ntomorrow, 07:30 · Leg day.');
  const marks = listThread(db, convo).map((m) => m.superseded);
  JSON.stringify(marks) === JSON.stringify([false, false, false, false])
    ? ok('complete replies stay unmarked, whatever follows them')
    : bad('complete reply superseded', JSON.stringify(marks));

  const live = markSupersededTurns([
    { role: 'user', outcome: 'complete' },
    { role: 'assistant', outcome: 'complete' },
    { role: 'assistant', outcome: 'complete' },
  ]);
  JSON.stringify(live.map((m) => m.superseded)) === JSON.stringify([false, false, false])
    ? ok('…and the live view-model reads its `outcome` the same way')
    : bad('live complete superseded', JSON.stringify(live));
  const retried = markSupersededTurns([
    { role: 'user', outcome: 'complete' },
    { role: 'assistant', outcome: 'failed' },
    { role: 'assistant', outcome: 'complete' },
  ]);
  JSON.stringify(retried.map((m) => m.superseded)) === JSON.stringify([false, true, false])
    ? ok('an unfinished turn followed by its retry is still superseded')
    : bad('retry mark lost', JSON.stringify(retried));
}

console.log('14. a re-read of the thread keeps a failed turn that never reached it (0064 review)');
{
  // He asked something offline; the turn failed before producing anything, so
  // it has no row — only a bubble with Retry. Then he tapped a nudge, which
  // wrote the nudge's line to the thread and made the tab re-read it.
  const question = { id: 'q', role: 'user', content: 'Why is my HRV down?', persisted: true };
  const failed = { id: 'f', role: 'assistant', content: '', outcome: 'failed', persisted: false };
  const nudge = { id: 'n', role: 'assistant', content: 'Walk after lunch.', persisted: true };
  const reread = keepUnsentTail([question, nudge], [question, failed]);
  reread.map((m) => m.id).join(',') === 'q,n,f'
    ? ok('the failed bubble survives the re-read, after the new line — Retry is still last')
    : bad('failed turn dropped', JSON.stringify(reread.map((m) => m.id)));
  // What `retry` does with it: walk back over every trailing assistant turn to
  // the question — past the nudge's line — and answer THAT.
  let at = reread.length - 1;
  while (at >= 0 && reread[at].role === 'assistant') at--;
  reread[at]?.id === 'q' && reread[reread.length - 1].outcome === 'failed'
    ? ok('…so retry still finds the unanswered question behind the nudge’s line')
    : bad('retry cannot reach the question');
  keepUnsentTail([question, nudge], [question, { ...nudge, persisted: true }]).length === 2 &&
  keepUnsentTail([question], [question, { ...failed, persisted: undefined }]).length === 1
    ? ok('a persisted turn, or a still-streaming one, is never carried twice')
    : bad('carried a persisted or streaming turn');
}

console.log('15. photos in the thread (0070, round 4 C6): stored with the turn, replayed while recent');
{
  const { listMessageImages } = await import('../src/lib/db/repositories/ai-chat.ts');
  const { buildWireHistory } = await import('../src/lib/ai/history-window.ts');
  const P = await import('../src/lib/ai/chat-photos.ts');
  const { db, raw } = freshDb();
  const conv = createConversation(db);
  const a = { base64Jpeg: 'AAAA', width: 576, height: 1024 };
  const b = { base64Jpeg: 'BBBB', width: null, height: null };
  const id = appendMessage(db, conv, 'user', 'what is this?', null, 'complete', [a, b]);
  const plain = appendMessage(db, conv, 'user', 'no photo');
  const images = listMessageImages(db, [id, plain]);
  JSON.stringify(images.get(id)) === JSON.stringify([a, b]) && !images.has(plain)
    ? ok('photos land with their message, in order; a message without one has none')
    : bad('images', JSON.stringify([...images]));
  // An empty image never lands, and the turn with it does not either.
  throws(() => appendMessage(db, conv, 'user', 'x', null, 'complete', [{ base64Jpeg: '', width: null, height: null }]))
    ? ok('an empty photo is refused, and its turn rolls back with it')
    : bad('empty photo accepted');
  listMessages(db, conv).length === 2
    ? ok('…no half-written turn left behind')
    : bad('rollback', String(listMessages(db, conv).length));
  raw.exec('DELETE FROM ai_conversations');
  raw.prepare('SELECT count(*) c FROM ai_message_images').get().c === 0
    ? ok('a photo goes when its turn goes (cascade)')
    : bad('orphan photo');

  // The wire: recent photo turns carry image blocks ahead of the text; older
  // ones a one-line stand-in; a photo with no words is still a turn.
  const now = new Date();
  const t = now.getTime();
  const msg = (role, content, images) => ({ id: `${role}${t}${content}`, role, content, createdAt: t, ...(images ? { images } : {}) });
  const wire = buildWireHistory(
    [
      msg('user', 'old photo', [a]),
      msg('assistant', 'A salad.'),
      msg('user', 'thanks'),
      msg('assistant', 'Sure.'),
      msg('user', '', [b]),
    ],
    null,
    now
  );
  const last = wire[wire.length - 1];
  Array.isArray(last.content) &&
  last.content[0].type === 'image' &&
  last.content[0].source.data === 'BBBB' &&
  last.content.every((block) => block.type !== 'text' || block.text.trim().length > 0)
    ? ok('the latest photo rides the wire as an image block; no empty text block')
    : bad('latest photo', JSON.stringify(last));
  typeof wire[0].content === 'string' &&
  wire[0].content.includes('old photo') &&
  wire[0].content.includes('no longer attached')
    ? ok('an older photo turn carries a stand-in, not the image')
    : bad('older photo', JSON.stringify(wire[0]));
  P.turnHasPhoto([msg('user', 'x', [a])]) && !P.turnHasPhoto([msg('user', 'x')])
    ? ok('turnHasPhoto reads the turn being answered')
    : bad('turnHasPhoto');

  // The service: a photo turn never saves at once, and the note is uncached.
  const svc = readFileSync(new URL('../src/lib/ai/coach-service.ts', import.meta.url), 'utf8');
  svc.includes("latest?.role === 'user' && !photo && getSaveLogsAtOnce(db)") &&
  svc.includes('photo ? PHOTO_TURN_NOTE : null') &&
  !P.PHOTO_TURN_NOTE.includes('—')
    ? ok('a photo turn goes to the card, never saved at once; its note rides the uncached block')
    : bad('service wiring');
}

console.log('16. voice (round 4 C7): on-device only, and absent here');
{
  const V = await import('../src/lib/voice/dictation.ts');
  V.dictationOptions('en-NZ').requiresOnDeviceRecognition === true &&
  V.dictationOptions('en-NZ').lang === 'en-NZ'
    ? ok('every start asks for on-device recognition, in the device locale')
    : bad('options', JSON.stringify(V.dictationOptions('en-NZ')));
  V.mergeDictation('', 'hello') === 'hello' &&
  V.mergeDictation('had eggs', 'and toast') === 'had eggs and toast' &&
  V.mergeDictation('had eggs ', 'and toast') === 'had eggs and toast' &&
  V.mergeDictation('kept', '  ') === 'kept'
    ? ok('speech joins what was already typed, one space between')
    : bad('merge');
  const r = await V.startDictation({ onText() {}, onEnd() {}, onError() {} });
  !V.isDictationInstalled() && r.ok === false && r.reason === 'unavailable'
    ? ok('without the native module the seam reports unavailable and starts nothing')
    : bad('absent module', JSON.stringify(r));
  const seam = readFileSync(new URL('../src/lib/voice/dictation.ts', import.meta.url), 'utf8');
  const code = seam.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  code.includes("require('expo-speech-recognition')") &&
  !/^import .*expo-speech-recognition/m.test(code) &&
  code.indexOf('supportsOnDeviceRecognition()') < code.indexOf('speech.start(') &&
  !code.includes('requestPermissionsAsync()') &&
  !code.includes('requestSpeechRecognizerPermissionsAsync')
    ? ok('lazy require; the on-device check comes before start; only the microphone is asked for')
    : bad('seam source');
  V.dictationErrorLine('aborted') === null && V.dictationErrorLine('not-allowed').includes('Settings')
    ? ok('error lines: an abort is silent, a refusal names where to fix it')
    : bad('error lines');
  const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const entry = app.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-speech-recognition');
  const noFalseMic = app.expo.plugins
    .filter((p) => Array.isArray(p) && (p[0] === 'expo-camera' || p[0] === 'expo-image-picker'))
    .every((p) => typeof p[1].microphonePermission === 'string' && typeof p[1].cameraPermission === 'string');
  entry &&
  /no audio leaves/.test(entry[1].microphonePermission) &&
  /no audio leaves/.test(entry[1].speechRecognitionPermission) &&
  noFalseMic
    ? ok('app.json: the plugin with plain usage strings, and no other plugin deletes the mic or camera key')
    : bad('app.json');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  /^~57\./.test(pkg.dependencies['expo-speech-recognition'] ?? '')
    ? ok('package.json pins the SDK 57 line of expo-speech-recognition')
    : bad('package pin');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
