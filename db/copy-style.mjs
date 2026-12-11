/**
 * The copy check (round 4, C8 — the owner: "an automatic check that fails the
 * gate on banned patterns in app text").
 *
 * Scans every string the screens can print — string literals, template text
 * and JSX text in app/ and src/components/ — for the three tells of
 * machine-written copy:
 *
 *   em-dash      an em dash used as a sentence break. A lone "—" (the app's
 *                mark for a missing reading) is not one; an en dash in a range
 *                (07:00–09:00) is not one either and is not looked at.
 *   not-just     "not just X, it's Y" and "not only X but Y".
 *   stock        stock openers and closers: "Great question", "Certainly!",
 *                "Hope this helps", "Let me know if you have any questions",
 *                "Feel free to ask", "Happy to help".
 *
 * Comments are never scanned (the parser drops them), nor are module
 * specifiers. src/lib is left out: most of its strings are prompts, SQL and
 * identifiers, and the copy it hands the screens cannot be told from those by
 * a parser. The model's own text is filtered at runtime (src/lib/ai/plain-voice.ts).
 *
 * What was already there on 2026-12-11 is listed in db/copy-style-allowlist.json
 * so the gate passes now and fails on anything new; the wording walk empties it.
 *
 *   node db/copy-style.mjs                    list every offender
 *   node db/copy-style.mjs --write-allowlist  rewrite the allow-list from them
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SCANNED_DIRS = ['app', 'src/components'];
export const ALLOWLIST_PATH = join(ROOT, 'db', 'copy-style-allowlist.json');

export const PATTERNS = {
  'em-dash': (text) => text.includes('—') && text.replace(/[\s—]/g, '').length > 0,
  'not-just': (text) =>
    /\b(?:not|n['’]t) (?:just|only|merely|simply)\b[^.!?]{0,80}?(?:[,;:—–]\s*(?:it['’]s|it is|they['’]re|this is|that['’]s|but)\b|\sbut\b)/i.test(
      text
    ),
  stock: (text) =>
    /\b(?:great question|good question|certainly!|absolutely!|i hope this helps|hope this helps|let me know if you have any questions|feel free to (?:ask|reach out)|happy to help|i['’]d be happy to)/i.test(
      text
    ),
};

function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Every printable string in one source file, with its line. */
export function stringsOf(source, fileName = 'x.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const add = (node, text) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    found.push({ line, text });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require'
    )
      return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      // The template's own words, with a stand-in where each value goes.
      add(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('x'));
    } else if (ts.isJsxText(node)) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      if (text.length > 0) add(node, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** Every offender in the scanned directories. */
export function scanCopy(root = ROOT) {
  const offenders = [];
  for (const dir of SCANNED_DIRS) {
    for (const file of filesUnder(join(root, dir))) {
      const rel = relative(root, file).split('\\').join('/');
      for (const { line, text } of stringsOf(readFileSync(file, 'utf8'), file)) {
        for (const [pattern, test] of Object.entries(PATTERNS)) {
          if (test(text)) offenders.push({ file: rel, line, pattern, text });
        }
      }
    }
  }
  return offenders;
}

/** The allow-list key: no line number, so an edit above a string does not churn it. */
export const keyOf = ({ file, pattern, text }) => `${file}|${pattern}|${text}`;

export function readAllowlist() {
  try {
    const parsed = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
    return new Set((parsed.entries ?? []).map(keyOf));
  } catch {
    return new Set();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const offenders = scanCopy();
  if (process.argv.includes('--write-allowlist')) {
    const seen = new Set();
    const entries = offenders
      .filter((o) => !seen.has(keyOf(o)) && seen.add(keyOf(o)))
      .map(({ file, pattern, text }) => ({ file, pattern, text }));
    writeFileSync(
      ALLOWLIST_PATH,
      JSON.stringify(
        {
          note: 'Copy that broke the round-4 copy rules on 2026-12-11 (db/copy-style.mjs). The wording walk empties this list; nothing is ever added to it.',
          entries,
        },
        null,
        2
      ) + '\n'
    );
    console.log(`wrote ${entries.length} entries`);
  } else {
    for (const o of offenders) console.log(`${o.file}:${o.line} [${o.pattern}] ${o.text}`);
    console.log(`${offenders.length} offenders`);
  }
}
