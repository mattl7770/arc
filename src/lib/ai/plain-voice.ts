/**
 * Plain voice: the filter every piece of model text passes before ARC shows or
 * stores it (round 4, C8 — the owner: "a filter on model replies (em dashes,
 * 'not just X, it's Y', stock openers/closers)").
 *
 * Applied to: chat replies (coach-service.ts, the stream and the settled
 * turn), the pass note and the weekly read (coach-pass.ts), the brief's lines
 * (coach-pass.ts), nudge text (nudge-plan.ts), a draft's why (proposals.ts) and
 * the Top of Home titles and reasons (plan-lines.ts).
 *
 * What it does, and nothing else:
 *
 *   EM DASHES used as a sentence break. Two in one sentence are a parenthesis
 *   and become commas. One becomes a full stop when what follows is a clause
 *   of its own ("— that usually follows…"), a comma before a conjunction
 *   ("— but…"), and a colon otherwise ("Sleep was short — five hours" reads
 *   "Sleep was short: five hours"). A dash with nothing after it goes; one
 *   opening a line is a list bullet. A spaced en dash is treated the same; an
 *   unspaced one is a range (07:00–09:00) and stays, and so does a lone "—",
 *   the app's mark for a missing reading.
 *
 *   "NOT JUST X, IT'S Y". The frame goes and both halves stay: "It's not just
 *   protein, it's timing" reads "It's protein, and it's timing". Neither half
 *   is dropped, because which half mattered is not a call code can make.
 *
 *   STOCK OPENERS AND CLOSERS. "Great question!", "Certainly!" at the start;
 *   "Hope this helps", "Let me know if you have any questions", "Feel free to
 *   ask" at the end. Only those: an offer that says what it would do ("Want
 *   me to log it?") is the Coach's job and stays.
 *
 * Code blocks and inline code are never touched. If a rule would leave nothing
 * (a reply that was only "Certainly!"), the text is kept as it was.
 *
 * PURE: no database, no Expo. db/coach-fidelity.test.mjs drives it.
 */

// --- Em dashes ---------------------------------------------------------------------

/** A dash used as a break: an em dash anywhere, or an en dash with space on a side. */
const BREAK = /\s*—\s*|\s+–\s*|\s*–\s+/g;

/** Words that open a clause of their own: the dash before them is a full stop. */
const CLAUSE_OPENERS = new Set([
  'it',
  "it's",
  'that',
  "that's",
  'this',
  'these',
  'those',
  'they',
  "they're",
  'you',
  "you're",
  "you'll",
  "you've",
  'i',
  "i'm",
  "i'd",
  "i'll",
  'we',
  "we're",
  'he',
  'she',
  'there',
  "there's",
  'here',
  "here's",
  'nothing',
  'everything',
  'everyone',
]);

/** Words that join: the dash before them is a comma. */
const CONJUNCTIONS = new Set([
  'and',
  'but',
  'so',
  'or',
  'yet',
  'which',
  'while',
  'because',
  'though',
  'although',
  'unless',
  'until',
  'since',
]);

const WORDISH = /[\p{L}\p{N})\]"'’”%]/u;
const STARTISH = /[\p{L}\p{N}("'‘“$+-]/u;

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The first word, lowercased, curly apostrophes made straight. */
function firstWord(text: string): string {
  const match = /^[("'‘“]*([\p{L}'’]+)/u.exec(text);
  return match ? match[1]!.toLowerCase().replace(/’/g, "'") : '';
}

/** One sentence (or line fragment) with its dash breaks rewritten. */
function rewriteDashes(sentence: string): string {
  // Only breaks with words on both sides count; a lone "—" in a table cell or
  // as a value is the app's absence mark and stays.
  const breaks: { start: number; end: number }[] = [];
  for (const match of sentence.matchAll(BREAK)) {
    const start = match.index!;
    const end = start + match[0].length;
    const before = sentence.slice(0, start).trimEnd();
    const after = sentence.slice(end);
    const lastChar = before.charAt(before.length - 1);
    if (before.length === 0) continue; // a leading dash is a bullet, handled per line
    if (after.trim().length === 0) {
      if (WORDISH.test(lastChar)) breaks.push({ start, end });
      continue;
    }
    if (WORDISH.test(lastChar) && STARTISH.test(after.charAt(0))) breaks.push({ start, end });
  }
  if (breaks.length === 0) return sentence;

  const piece = (from: number, to: number) => sentence.slice(from, to);
  if (breaks.length >= 2) {
    // A parenthesis: commas, each dash in place. A trailing dash just goes.
    let out = '';
    let at = 0;
    for (const { start, end } of breaks) {
      const after = sentence.slice(end);
      out += piece(at, start).replace(/[,;:]$/, '') + (after.trim().length === 0 ? '' : ', ');
      at = end;
    }
    return out + sentence.slice(at);
  }

  const { start, end } = breaks[0]!;
  const left = piece(0, start).replace(/[,;:]\s*$/, '');
  const right = sentence.slice(end);
  if (right.trim().length === 0) return left;
  const word = firstWord(right);
  if (CONJUNCTIONS.has(word)) return `${left}, ${right}`;
  if (CLAUSE_OPENERS.has(word) && !/[.!?]$/.test(left)) return `${left}. ${capitalize(right)}`;
  return `${left}: ${right}`;
}

// --- "not just X, it's Y" -------------------------------------------------------

const NOT_JUST_CONTRACTED = /\b(is|are|was|were|does|do|did)n['’]t (just|only|merely|simply)\b/gi;
const NOT_JUST =
  /\b([Nn])ot (?:just|only|merely|simply) ([^.!?\n]{1,80}?)(?:(\s*[,;]\s*|\s+[—–]\s*|\s*:\s*)(?:(it['’]s|it is|they['’]re|they are|this is|that['’]s|that is|but also|but)\s+)?|\s+(but also|but)\s+)(?=\S)/g;

function rewriteNotJust(sentence: string): string {
  const normal = sentence.replace(NOT_JUST_CONTRACTED, (_m, verb: string, word: string) => {
    return `${verb} not ${word}`;
  });
  return normal.replace(
    NOT_JUST,
    (
      match: string,
      n: string,
      x: string,
      sep: string | undefined,
      lead: string | undefined,
      bare: string | undefined,
      offset: number
    ) => {
      const join = bare ?? lead;
      // Nothing joins the halves: not the construction (e.g. "not just yet").
      if (sep === undefined && join === undefined) return match;
      const sentenceStart = offset === 0 || /[.!?]\s*$/.test(normal.slice(0, offset));
      const head = n === 'N' || sentenceStart ? capitalize(x) : x;
      if (join === undefined) return `${head}, and `;
      const lower = join.toLowerCase();
      if (lower === 'but also') return `${head} and also `;
      if (lower === 'but') return `${head} and `;
      return `${head}, and ${join} `;
    }
  );
}

// --- Openers and closers -------------------------------------------------------

const OPENERS = [
  /^(?:what an? )?(?:great|good|excellent|fair|interesting) question[^.!?\n]*[.!?]+\s*/i,
  /^(?:certainly|absolutely|of course|sure thing|sure)\s*[!.,]+\s*/i,
  /^(?:i['’]d|i['’]m|i would be|i am) (?:be )?(?:happy|glad) to help[^.!?\n]*[.!?]+\s*/i,
  /^happy to help[^.!?\n]*[.!?]+\s*/i,
];

const CLOSERS = [
  /(?:^|(?<=[.!?\n])\s*)(?:i )?hope (?:this|that) helps[^.!?\n]*[.!?]*\s*$/i,
  /(?:^|(?<=[.!?\n])\s*)let me know if (?:you have any|there['’]s anything|there is anything|anything else|you need anything)[^.!?\n]*[.!?]*\s*$/i,
  /(?:^|(?<=[.!?\n])\s*)feel free to (?:ask|reach out|let me know)[^.!?\n]*[.!?]*\s*$/i,
  /(?:^|(?<=[.!?\n])\s*)(?:i['’]m )?(?:always )?happy to help[^.!?\n]*[.!?]*\s*$/i,
  /(?:^|(?<=[.!?\n])\s*)i['’]m here (?:if|whenever|to help)[^.!?\n]*[.!?]*\s*$/i,
];

function dropOpener(text: string): string {
  const lead = /^\s*/.exec(text)![0];
  let body = text.slice(lead.length);
  for (const opener of OPENERS) {
    const match = opener.exec(body);
    if (match && body.length > match[0].length) {
      body = capitalize(body.slice(match[0].length));
      break;
    }
  }
  return lead + body;
}

function dropClosers(text: string): string {
  let out = text.trimEnd();
  for (let round = 0; round < 3; round++) {
    const before = out;
    for (const closer of CLOSERS) {
      const next = out.replace(closer, '').trimEnd();
      if (next.length > 0) out = next;
    }
    if (out === before) break;
  }
  return out;
}

// --- The whole text --------------------------------------------------------------

/** Split a line into sentences, keeping the spacing between them. */
function sentencesOf(line: string): string[] {
  return line.split(/(?<=[.!?])(?=\s)/);
}

/** One prose line (no code): bullets, then each sentence. */
function rewriteLine(line: string): string {
  const bullet = /^(\s*)[—–]\s+/.exec(line);
  const head = bullet ? `${bullet[1]}- ` : '';
  const rest = bullet ? line.slice(bullet[0].length) : line;
  // Inline code is held out of the rewrite and put back after it.
  const codes: string[] = [];
  const held = rest.replace(/`[^`\n]*`/g, (code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  const rewritten = sentencesOf(held)
    .map((sentence) => rewriteDashes(rewriteNotJust(sentence)))
    .join('');
  return head + rewritten.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]!);
}

export type PlainVoiceOptions = {
  /**
   * The settled text (default): closers are dropped and the ends trimmed. A
   * stream passes false — a closer cannot be known until the reply ends, and a
   * stream's trailing space is the next word's.
   */
  final?: boolean;
};

/** Model text, in ARC's voice. See the module header for exactly what changes. */
export function plainVoice(text: string, options: PlainVoiceOptions = {}): string {
  if (text.length === 0) return text;
  const final = options.final !== false;
  const lines = text.split('\n');
  let fenced = false;
  const out = lines.map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      return line;
    }
    return fenced ? line : rewriteLine(line);
  });
  let result = dropOpener(out.join('\n'));
  if (final) result = dropClosers(result).trim();
  return result.trim().length === 0 ? (final ? text.trim() : text) : result;
}

/** One short line: a nudge, a brief line, a reason. The same rules, one line. */
export function plainLine(text: string): string {
  return plainVoice(text).replace(/\s+/g, ' ').trim();
}

// --- The stream ---------------------------------------------------------------------

/** A sentence still open that may yet be rewritten: hold it until it ends. */
const HOLD = /[—–]|\bnot\b|n['’]t\b/i;

/**
 * Wrap a token sink so the text it receives is already in plain voice.
 *
 * The stream can only rewrite what is settled, so a sentence that MIGHT change
 * (it has a dash or a "not" in it) is held until it ends; everything else passes through as it
 * arrives. The first 60 characters are held too, so an opener can be seen
 * whole before anything is shown. What is emitted is always a prefix of the filtered text so far; on
 * the rare chunk where it would not be, nothing is emitted and the settled
 * turn (which the chat replaces the bubble with) carries the rest.
 */
export function plainVoiceStream(emit: (chunk: string) => void): (chunk: string) => void {
  let raw = '';
  let sent = '';
  return (chunk: string) => {
    raw += chunk;
    let boundary = -1;
    for (let i = raw.length - 1; i >= 0; i--) {
      if ('.!?\n'.includes(raw[i]!)) {
        boundary = i;
        break;
      }
    }
    const tail = raw.slice(boundary + 1);
    // The opening is held whole until there is enough to tell an opener from the reply.
    // A reply shorter than that is shown whole when the turn settles.
    if (raw.trim().length < 60) return;
    const cut = HOLD.test(tail) ? boundary + 1 : raw.length;
    const candidate = plainVoice(raw.slice(0, cut), { final: false });
    if (candidate.length > sent.length && candidate.startsWith(sent)) {
      emit(candidate.slice(sent.length));
      sent = candidate;
    }
  };
}
