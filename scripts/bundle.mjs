#!/usr/bin/env node
/**
 * Zero-dependency Node.js ESM bundler for the FIA 2026-2027 Formula 1 Simulator.
 *
 * Bundles index.html, local stylesheets (styles.css), and the ES module graph
 * rooted at src/main.js (DFS post-order: dependencies before dependents) into a
 * single self-contained offline HTML file with no type="module" CORS issues.
 *
 * Usage:
 *   node scripts/bundle.mjs [outputPath]
 * Default output:
 *   /home/antigravity/f1-2026/dist/f1_2026_27_gp.html
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_OUTPUT_PATH = path.join(DEFAULT_ROOT_DIR, 'dist', 'f1_2026_27_gp.html');

const IDENT_START_RE = /[\p{ID_Start}_$]/u;
const IDENT_PART_RE = /[\p{ID_Continue}_$\u200C\u200D]/u;
const VALID_IDENT_RE = /^[\p{ID_Start}_$][\p{ID_Continue}_$\u200C\u200D]*$/u;
const HEX_RE = /[0-9a-fA-F_]/;
const BIN_RE = /[01_]/;
const OCT_RE = /[0-7_]/;
const DEC_RE = /[0-9_]/;
const ALPHA_RE = /[a-zA-Z]/;

const MULTI_CHAR_PUNCT = [
  '>>>=',
  '===', '!==', '>>>', '<<=', '>>=', '**=', '&&=', '||=', '??=', '...',
  '<=', '>=', '==', '!=', '<<', '>>', '**', '&&', '||', '??', '?.',
  '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '=>',
];

const REGEX_AFTER_KEYWORDS = new Set([
  'return', 'throw', 'case', 'default', 'delete', 'void', 'typeof',
  'yield', 'await', 'in', 'instanceof', 'of', 'new', 'else', 'do', 'export',
]);

const REGEX_AFTER_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '?', '=>', '~', '!',
  '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=',
  '&=', '|=', '^=', '&&=', '||=', '??=',
  '+', '-', '*', '/', '%', '**',
  '<', '>', '<=', '>=', '==', '!=', '===', '!==',
  '<<', '>>', '>>>', '&', '|', '^', '&&', '||', '??', '...',
]);

const COND_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const EXPR_CONT_KEYWORDS = new Set(['in', 'instanceof']);
const EXPR_CONT_PUNCT = new Set([
  '&&', '||', '??', '+', '-', '*', '/', '%', '**',
  '===', '!==', '==', '!=', '<', '>', '<=', '>=',
  '<<', '>>', '>>>', '&', '|', '^', '?', ':', '.', '?.',
  ',', ';', '=', '(', '[',
  '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=',
  '&=', '|=', '^=', '&&=', '||=', '??=',
]);
const TRAILING_CONT_PUNCT = new Set([
  '&&', '||', '??', '+', '-', '*', '/', '%', '**',
  '===', '!==', '==', '!=', '<', '>', '<=', '>=',
  '<<', '>>', '>>>', '&', '|', '^', '?', ':', '.', '?.',
  ',', '=', '(', '[', '{', '!', '~',
  '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=',
  '&=', '|=', '^=', '&&=', '||=', '??=',
]);
const TRAILING_CONT_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof',
  'yield', 'await', 'in', 'instanceof', 'of', 'new', 'else', 'do',
]);

function isWhitespace(ch) {
  return (
    ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' ||
    ch === '\u00A0' || ch === '\uFEFF' || ch === '\n' || ch === '\r' ||
    ch === '\u2028' || ch === '\u2029'
  );
}

function isLineTerminator(ch) {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function readQuotedString(src, start, quote, fileLabel) {
  let i = start + 1;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 < len && src[i + 1] === '\r' && src[i + 2] === '\n') {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    if (ch === '\n' || ch === '\r') {
      throw new Error(`Unterminated string literal in ${fileLabel} at offset ${start}`);
    }
    i++;
  }
  throw new Error(`Unterminated string literal in ${fileLabel} at offset ${start}`);
}

function decodeStringLiteral(raw) {
  const inner = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= inner.length) break;
    const esc = inner[i];
    if (esc === '\n' || esc === '\u2028' || esc === '\u2029') continue;
    if (esc === '\r') {
      if (inner[i + 1] === '\n') i++;
      continue;
    }
    switch (esc) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': {
        const hex = inner.slice(i + 1, i + 3);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        break;
      }
      case 'u': {
        if (inner[i + 1] === '{') {
          const close = inner.indexOf('}', i + 2);
          out += String.fromCodePoint(parseInt(inner.slice(i + 2, close), 16));
          i = close;
        } else {
          const hex = inner.slice(i + 1, i + 5);
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        }
        break;
      }
      default:
        out += esc;
    }
  }
  return out;
}

function readTemplateChunk(src, start, isHead, fileLabel) {
  let i = start;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 < len && src[i + 1] === '\r' && src[i + 2] === '\n') {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }
    if (ch === '`') {
      return {
        type: isHead ? 'template_full' : 'template_tail',
        end: i + 1,
      };
    }
    if (ch === '$' && src[i + 1] === '{') {
      return {
        type: isHead ? 'template_head' : 'template_middle',
        end: i + 2,
      };
    }
    i++;
  }
  throw new Error(`Unterminated template literal in ${fileLabel} at offset ${start}`);
}

function readRegex(src, start, fileLabel) {
  let i = start + 1;
  const len = src.length;
  let inClass = false;
  while (i < len) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 >= len || isLineTerminator(src[i + 1])) {
        throw new Error(`Unterminated regex escape in ${fileLabel} at offset ${start}`);
      }
      i += 2;
      continue;
    }
    if (isLineTerminator(ch)) {
      throw new Error(`Unterminated regex literal in ${fileLabel} at offset ${start}`);
    }
    if (ch === '[') {
      inClass = true;
      i++;
      continue;
    }
    if (ch === ']') {
      inClass = false;
      i++;
      continue;
    }
    if (ch === '/' && !inClass) {
      i++;
      while (i < len && ALPHA_RE.test(src[i])) i++;
      return i;
    }
    i++;
  }
  throw new Error(`Unterminated regex literal in ${fileLabel} at offset ${start}`);
}

function readNumber(src, start) {
  const len = src.length;
  let i = start;
  if (src[i] === '0' && i + 1 < len) {
    const next = src[i + 1];
    if (next === 'x' || next === 'X') {
      i += 2;
      while (i < len && HEX_RE.test(src[i])) i++;
      if (src[i] === 'n') i++;
      return i;
    }
    if (next === 'b' || next === 'B') {
      i += 2;
      while (i < len && BIN_RE.test(src[i])) i++;
      if (src[i] === 'n') i++;
      return i;
    }
    if (next === 'o' || next === 'O') {
      i += 2;
      while (i < len && OCT_RE.test(src[i])) i++;
      if (src[i] === 'n') i++;
      return i;
    }
  }
  if (src[i] !== '.') {
    while (i < len && DEC_RE.test(src[i])) i++;
  }
  if (src[i] === '.') {
    i++;
    while (i < len && DEC_RE.test(src[i])) i++;
  }
  if (src[i] === 'e' || src[i] === 'E') {
    let j = i + 1;
    if (src[j] === '+' || src[j] === '-') j++;
    if (j < len && isDigit(src[j])) {
      i = j;
      while (i < len && DEC_RE.test(src[i])) i++;
    }
  }
  if (src[i] === 'n') i++;
  return i;
}

/**
 * Context-aware JS lexer that accurately distinguishes comments, strings,
 * nested template literals, and regex literals vs division operators.
 */
function tokenize(src, fileLabel, { includeComments = false } = {}) {
  const tokens = [];
  const len = src.length;
  let i = 0;
  let hasNewlineBefore = false;
  let regexAllowed = true;
  let prevSig = null;
  let prevPrevSig = null;
  const braceStack = []; // 'brace' | 'template'
  const parenStack = []; // boolean (true if opened after if/while/for/with)

  const pushToken = (type, start, end) => {
    const tok = {
      type,
      value: src.slice(start, end),
      start,
      end,
      hasNewlineBefore,
    };
    tokens.push(tok);
    hasNewlineBefore = false;
    if (type !== 'comment') {
      prevPrevSig = prevSig;
      prevSig = tok;
    }
    return tok;
  };

  while (i < len) {
    const ch = src[i];

    // Whitespace
    if (isWhitespace(ch)) {
      if (isLineTerminator(ch)) hasNewlineBefore = true;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === '/' && src[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < len && !isLineTerminator(src[i])) i++;
      if (includeComments) pushToken('comment', start, i);
      continue;
    }

    // Multi-line comment
    if (ch === '/' && src[i + 1] === '*') {
      const start = i;
      i += 2;
      let closed = false;
      while (i < len) {
        if (isLineTerminator(src[i])) hasNewlineBefore = true;
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new Error(`Unterminated block comment in ${fileLabel} at offset ${start}`);
      }
      if (includeComments) pushToken('comment', start, i);
      continue;
    }

    // String literal
    if (ch === "'" || ch === '"') {
      const end = readQuotedString(src, i, ch, fileLabel);
      pushToken('string', i, end);
      regexAllowed = false;
      i = end;
      continue;
    }

    // Template literal start
    if (ch === '`') {
      const { type, end } = readTemplateChunk(src, i + 1, true, fileLabel);
      pushToken(type, i, end);
      if (type === 'template_head') {
        braceStack.push('template');
        regexAllowed = true;
      } else {
        regexAllowed = false;
      }
      i = end;
      continue;
    }

    // Closing brace (may resume a template literal)
    if (ch === '}') {
      const top = braceStack.pop();
      if (top === 'template') {
        const { type, end } = readTemplateChunk(src, i + 1, false, fileLabel);
        pushToken(type, i, end);
        if (type === 'template_middle') {
          braceStack.push('template');
          regexAllowed = true;
        } else {
          regexAllowed = false;
        }
        i = end;
        continue;
      }
      pushToken('punct', i, i + 1);
      regexAllowed = true;
      i++;
      continue;
    }

    // Regex literal vs division operator
    if (ch === '/' && regexAllowed) {
      const end = readRegex(src, i, fileLabel);
      pushToken('regex', i, end);
      regexAllowed = false;
      i = end;
      continue;
    }

    // Number literal
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(src[i + 1]))) {
      const end = readNumber(src, i);
      pushToken('number', i, end);
      regexAllowed = false;
      i = end;
      continue;
    }

    // Private identifier (#name)
    if (ch === '#' && i + 1 < len && IDENT_START_RE.test(src[i + 1])) {
      const start = i;
      i += 2;
      while (i < len && IDENT_PART_RE.test(src[i])) i++;
      pushToken('private', start, i);
      regexAllowed = false;
      continue;
    }

    // Identifier or keyword
    if (IDENT_START_RE.test(ch)) {
      const start = i;
      const beforePrev = prevSig;
      i++;
      while (i < len && IDENT_PART_RE.test(src[i])) i++;
      const tok = pushToken('ident', start, i);
      const isPropAccess = beforePrev && (beforePrev.value === '.' || beforePrev.value === '?.');
      regexAllowed = !isPropAccess && REGEX_AFTER_KEYWORDS.has(tok.value);
      continue;
    }

    // Punctuator (longest match)
    let matched = null;
    for (const op of MULTI_CHAR_PUNCT) {
      if (src.startsWith(op, i)) {
        // Disambiguate ternary `a ? .5 : 1` from optional chaining `?.`
        if (op === '?.' && i + 2 < len && isDigit(src[i + 2])) {
          continue;
        }
        matched = op;
        break;
      }
    }
    const punct = matched ?? ch;
    const end = i + punct.length;
    if (punct === '{') {
      braceStack.push('brace');
    } else if (punct === '(') {
      const isCond = Boolean(
        prevSig &&
        prevSig.type === 'ident' &&
        COND_KEYWORDS.has(prevSig.value) &&
        !(prevPrevSig && (prevPrevSig.value === '.' || prevPrevSig.value === '?.'))
      );
      parenStack.push(isCond);
    } else if (punct === ')') {
      const wasCond = parenStack.pop();
      pushToken('punct', i, end);
      regexAllowed = Boolean(wasCond);
      i = end;
      continue;
    }

    pushToken('punct', i, end);
    if (REGEX_AFTER_PUNCT.has(punct)) {
      regexAllowed = true;
    } else if (punct === '.' || punct === '?.' || punct === ']' || punct === '++' || punct === '--') {
      regexAllowed = false;
    } else {
      regexAllowed = false;
    }
    i = end;
  }

  return tokens;
}

function propKey(name) {
  return VALID_IDENT_RE.test(name) ? name : JSON.stringify(name);
}

function memberAccess(objName, propName) {
  return VALID_IDENT_RE.test(propName)
    ? `${objName}.${propName}`
    : `${objName}[${JSON.stringify(propName)}]`;
}

function readExportOrImportName(tok) {
  if (tok.type === 'ident') return tok.value;
  if (tok.type === 'string') return decodeStringLiteral(tok.value);
  throw new Error(`Expected identifier or string name, got "${tok.value}"`);
}

function skipBalanced(tokens, startIdx) {
  const open = tokens[startIdx].value;
  const isTemplate = tokens[startIdx].type === 'template_head';
  let depth = 1;
  let i = startIdx + 1;
  if (isTemplate) {
    while (i < tokens.length && depth > 0) {
      const t = tokens[i];
      if (t.type === 'template_head') depth++;
      else if (t.type === 'template_tail') depth--;
      i++;
    }
    return i;
  }
  const close = open === '(' ? ')' : open === '[' ? ']' : '}';
  while (i < tokens.length && depth > 0) {
    const t = tokens[i];
    if (t.value === open) depth++;
    else if (t.value === close) depth--;
    i++;
  }
  if (depth !== 0) {
    throw new Error(`Unbalanced "${open}" at token offset ${tokens[startIdx].start}`);
  }
  return i;
}

function skipOptionalImportAttributes(tokens, idx) {
  const tok = tokens[idx];
  if (tok && tok.type === 'ident' && (tok.value === 'with' || tok.value === 'assert')) {
    if (tokens[idx + 1]?.value === '{') {
      return skipBalanced(tokens, idx + 1);
    }
  }
  return idx;
}

function skipExprUntil(tokens, startIdx, stopValues) {
  let i = startIdx;
  let depth = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (depth === 0 && stopValues.has(t.value)) return i;
    if (t.value === '(' || t.value === '[' || t.value === '{' || t.type === 'template_head') {
      depth++;
    } else if (t.value === ')' || t.value === ']' || t.value === '}' || t.type === 'template_tail') {
      if (depth === 0) return i;
      depth--;
    }
    i++;
  }
  return i;
}

function skipInitializer(tokens, startIdx) {
  let i = startIdx;
  let depth = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (depth === 0) {
      if (t.value === ',' || t.value === ';') return i;
      if (i > startIdx && t.hasNewlineBefore) {
        const prev = tokens[i - 1];
        const prevContinues =
          TRAILING_CONT_PUNCT.has(prev.value) ||
          (prev.type === 'ident' && TRAILING_CONT_KEYWORDS.has(prev.value));
        const nextContinues =
          EXPR_CONT_PUNCT.has(t.value) ||
          (t.type === 'ident' && EXPR_CONT_KEYWORDS.has(t.value));
        if (!prevContinues && !nextContinues) {
          return i;
        }
      }
    }
    if (t.value === '(' || t.value === '[' || t.value === '{' || t.type === 'template_head') {
      depth++;
    } else if (t.value === ')' || t.value === ']' || t.value === '}' || t.type === 'template_tail') {
      if (depth === 0) return i;
      depth--;
    }
    i++;
  }
  return i;
}

function parseBindingPattern(tokens, startIdx, names, fileLabel) {
  const tok = tokens[startIdx];
  if (!tok) {
    throw new Error(`Unexpected end of input while parsing binding pattern in ${fileLabel}`);
  }

  if (tok.type === 'ident') {
    names.push(tok.value);
    return startIdx + 1;
  }

  if (tok.value === '{') {
    let i = startIdx + 1;
    while (i < tokens.length && tokens[i].value !== '}') {
      if (tokens[i].value === ',') {
        i++;
        continue;
      }
      if (tokens[i].value === '...') {
        i = parseBindingPattern(tokens, i + 1, names, fileLabel);
      } else {
        const keyTok = tokens[i];
        if (keyTok.value === '[') {
          i = skipBalanced(tokens, i);
          if (tokens[i]?.value !== ':') {
            throw new Error(`Expected ":" after computed key in ${fileLabel}`);
          }
          i = parseBindingPattern(tokens, i + 1, names, fileLabel);
        } else if (tokens[i + 1]?.value === ':') {
          i = parseBindingPattern(tokens, i + 2, names, fileLabel);
        } else if (keyTok.type === 'ident') {
          names.push(keyTok.value);
          i++;
        } else {
          throw new Error(`Unexpected token "${keyTok.value}" in object destructuring in ${fileLabel}`);
        }
      }
      if (tokens[i]?.value === '=') {
        i = skipExprUntil(tokens, i + 1, new Set([',', '}']));
      }
      if (tokens[i]?.value === ',') i++;
    }
    if (tokens[i]?.value !== '}') {
      throw new Error(`Unterminated object destructuring in ${fileLabel}`);
    }
    return i + 1;
  }

  if (tok.value === '[') {
    let i = startIdx + 1;
    while (i < tokens.length && tokens[i].value !== ']') {
      if (tokens[i].value === ',') {
        i++;
        continue;
      }
      if (tokens[i].value === '...') {
        i = parseBindingPattern(tokens, i + 1, names, fileLabel);
      } else {
        i = parseBindingPattern(tokens, i, names, fileLabel);
      }
      if (tokens[i]?.value === '=') {
        i = skipExprUntil(tokens, i + 1, new Set([',', ']']));
      }
      if (tokens[i]?.value === ',') i++;
    }
    if (tokens[i]?.value !== ']') {
      throw new Error(`Unterminated array destructuring in ${fileLabel}`);
    }
    return i + 1;
  }

  throw new Error(`Unexpected token "${tok.value}" in binding pattern in ${fileLabel}`);
}

function parseVarDeclNames(tokens, startIdx, fileLabel) {
  const names = [];
  let i = startIdx;
  while (i < tokens.length) {
    i = parseBindingPattern(tokens, i, names, fileLabel);
    if (tokens[i]?.value === '=') {
      i = skipInitializer(tokens, i + 1);
    }
    if (tokens[i]?.value === ',') {
      i++;
      continue;
    }
    break;
  }
  return { names, nextIdx: i };
}

function parseNamedSpecifiers(tokens, braceIdx, fileLabel) {
  const specs = [];
  let i = braceIdx + 1;
  while (i < tokens.length && tokens[i].value !== '}') {
    const first = readExportOrImportName(tokens[i]);
    i++;
    let second = first;
    if (tokens[i]?.type === 'ident' && tokens[i].value === 'as') {
      i++;
      second = readExportOrImportName(tokens[i]);
      i++;
    }
    specs.push({ imported: first, local: second });
    if (tokens[i]?.value === ',') {
      i++;
    } else if (tokens[i]?.value !== '}') {
      throw new Error(`Expected "," or "}" in specifier list in ${fileLabel}, got "${tokens[i]?.value}"`);
    }
  }
  if (tokens[i]?.value !== '}') {
    throw new Error(`Unterminated specifier list in ${fileLabel}`);
  }
  return { specs, nextIdx: i + 1 };
}

function parseImportStatement(tokens, startIdx, fileLabel) {
  let i = startIdx + 1;
  let defaultLocal = null;
  let namespaceLocal = null;
  let named = [];
  let isSideEffect = false;

  if (!tokens[i]) {
    throw new Error(`Incomplete import statement in ${fileLabel}`);
  }

  if (tokens[i].type === 'string') {
    isSideEffect = true;
  } else {
    if (tokens[i].type === 'ident' && tokens[i].value !== 'from') {
      defaultLocal = tokens[i].value;
      i++;
      if (tokens[i]?.value === ',') i++;
    }
    if (tokens[i]?.value === '*') {
      i++;
      if (tokens[i]?.type !== 'ident' || tokens[i].value !== 'as') {
        throw new Error(`Expected "as" in namespace import in ${fileLabel}`);
      }
      i++;
      if (tokens[i]?.type !== 'ident') {
        throw new Error(`Expected identifier after "* as" in ${fileLabel}`);
      }
      namespaceLocal = tokens[i].value;
      i++;
    } else if (tokens[i]?.value === '{') {
      const parsed = parseNamedSpecifiers(tokens, i, fileLabel);
      named = parsed.specs;
      i = parsed.nextIdx;
    }
    if (tokens[i]?.type !== 'ident' || tokens[i].value !== 'from') {
      throw new Error(`Expected "from" in import statement in ${fileLabel}, got "${tokens[i]?.value}"`);
    }
    i++;
  }

  if (tokens[i]?.type !== 'string') {
    throw new Error(`Expected module specifier string in import statement in ${fileLabel}`);
  }
  const specifier = decodeStringLiteral(tokens[i].value);
  i++;

  i = skipOptionalImportAttributes(tokens, i);
  const lastContentTok = tokens[i - 1];
  let end = lastContentTok.end;
  if (tokens[i]?.value === ';') {
    end = tokens[i].end;
    i++;
  }

  return {
    specifier,
    defaultLocal,
    namespaceLocal,
    named,
    isSideEffect,
    start: tokens[startIdx].start,
    end,
    nextIdx: i,
  };
}

function isAsyncFunctionAt(tokens, idx) {
  return (
    tokens[idx]?.type === 'ident' &&
    tokens[idx].value === 'async' &&
    tokens[idx + 1]?.type === 'ident' &&
    tokens[idx + 1].value === 'function' &&
    !tokens[idx + 1].hasNewlineBefore
  );
}

/**
 * First pass over a module: find static import/export declarations and mutable top-level bindings.
 */
function analyzeModule(source, fileLabel) {
  const tokens = tokenize(source, fileLabel);
  const imports = [];
  const exports = []; // union of local, default, reexport, star
  const mutableLocals = new Set();

  let depth = 0;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (depth === 0) {
      // Track top-level let/var declarations for live-getter accuracy
      if (tok.type === 'ident' && (tok.value === 'let' || tok.value === 'var')) {
        const { names, nextIdx } = parseVarDeclNames(tokens, i + 1, fileLabel);
        for (const n of names) mutableLocals.add(n);
        i = nextIdx;
        continue;
      }

      // Static import declaration (ignore import.meta and dynamic import(...))
      if (tok.type === 'ident' && tok.value === 'import') {
        const next = tokens[i + 1];
        if (next && next.value !== '.' && next.value !== '(') {
          const imp = parseImportStatement(tokens, i, fileLabel);
          imports.push(imp);
          i = imp.nextIdx;
          continue;
        }
      }

      // Static export declaration
      if (tok.type === 'ident' && tok.value === 'export') {
        const next = tokens[i + 1];
        if (!next) throw new Error(`Incomplete export statement in ${fileLabel}`);

        // export default ...
        if (next.type === 'ident' && next.value === 'default') {
          const target = tokens[i + 2];
          if (!target) throw new Error(`Incomplete export default in ${fileLabel}`);

          if (target.value === 'function' || isAsyncFunctionAt(tokens, i + 2)) {
            let fnIdx = target.value === 'function' ? i + 2 : i + 3;
            let nameIdx = fnIdx + 1;
            if (tokens[nameIdx]?.value === '*') nameIdx++;
            if (tokens[nameIdx]?.type === 'ident') {
              exports.push({
                kind: 'default_named',
                exported: 'default',
                local: tokens[nameIdx].value,
                removeStart: tok.start,
                removeEnd: target.start,
              });
            } else {
              exports.push({
                kind: 'default_expr',
                exported: 'default',
                replaceStart: tok.start,
                replaceEnd: next.end,
              });
            }
            i = i + 2;
            continue;
          }

          if (target.type === 'ident' && target.value === 'class') {
            const nameTok = tokens[i + 3];
            if (nameTok?.type === 'ident' && nameTok.value !== 'extends') {
              exports.push({
                kind: 'default_named',
                exported: 'default',
                local: nameTok.value,
                removeStart: tok.start,
                removeEnd: target.start,
              });
            } else {
              exports.push({
                kind: 'default_expr',
                exported: 'default',
                replaceStart: tok.start,
                replaceEnd: next.end,
              });
            }
            i = i + 2;
            continue;
          }

          exports.push({
            kind: 'default_expr',
            exported: 'default',
            replaceStart: tok.start,
            replaceEnd: next.end,
          });
          i = i + 2;
          continue;
        }

        // export * [as ns] from '...'
        if (next.value === '*') {
          let j = i + 2;
          let nsName = null;
          if (tokens[j]?.type === 'ident' && tokens[j].value === 'as') {
            j++;
            nsName = readExportOrImportName(tokens[j]);
            j++;
          }
          if (tokens[j]?.type !== 'ident' || tokens[j].value !== 'from') {
            throw new Error(`Expected "from" in export * statement in ${fileLabel}`);
          }
          j++;
          if (tokens[j]?.type !== 'string') {
            throw new Error(`Expected module specifier in export * statement in ${fileLabel}`);
          }
          const specifier = decodeStringLiteral(tokens[j].value);
          j++;
          j = skipOptionalImportAttributes(tokens, j);
          let end = tokens[j - 1].end;
          if (tokens[j]?.value === ';') {
            end = tokens[j].end;
            j++;
          }
          exports.push({
            kind: nsName ? 'reexport_ns' : 'reexport_star',
            specifier,
            exported: nsName,
            removeStart: tok.start,
            removeEnd: end,
          });
          i = j;
          continue;
        }

        // export { ... } [from '...']
        if (next.value === '{') {
          const parsed = parseNamedSpecifiers(tokens, i + 1, fileLabel);
          let j = parsed.nextIdx;
          if (tokens[j]?.type === 'ident' && tokens[j].value === 'from') {
            j++;
            if (tokens[j]?.type !== 'string') {
              throw new Error(`Expected module specifier in re-export in ${fileLabel}`);
            }
            const specifier = decodeStringLiteral(tokens[j].value);
            j++;
            j = skipOptionalImportAttributes(tokens, j);
            let end = tokens[j - 1].end;
            if (tokens[j]?.value === ';') {
              end = tokens[j].end;
              j++;
            }
            exports.push({
              kind: 'reexport_named',
              specifier,
              specs: parsed.specs,
              removeStart: tok.start,
              removeEnd: end,
            });
          } else {
            let end = tokens[j - 1].end;
            if (tokens[j]?.value === ';') {
              end = tokens[j].end;
              j++;
            }
            exports.push({
              kind: 'local_list',
              specs: parsed.specs,
              removeStart: tok.start,
              removeEnd: end,
            });
          }
          i = j;
          continue;
        }

        // export const|let|var ...
        if (next.type === 'ident' && (next.value === 'const' || next.value === 'let' || next.value === 'var')) {
          const isMutable = next.value !== 'const';
          const { names, nextIdx } = parseVarDeclNames(tokens, i + 2, fileLabel);
          if (isMutable) {
            for (const n of names) mutableLocals.add(n);
          }
          exports.push({
            kind: 'decl_vars',
            names,
            removeStart: tok.start,
            removeEnd: next.start,
          });
          i = nextIdx;
          continue;
        }

        // export [async] function [*] name ...
        if (next.value === 'function' || isAsyncFunctionAt(tokens, i + 1)) {
          let fnIdx = next.value === 'function' ? i + 1 : i + 2;
          let nameIdx = fnIdx + 1;
          if (tokens[nameIdx]?.value === '*') nameIdx++;
          if (tokens[nameIdx]?.type !== 'ident') {
            throw new Error(`Expected function name in export declaration in ${fileLabel}`);
          }
          exports.push({
            kind: 'decl_fn_or_class',
            name: tokens[nameIdx].value,
            removeStart: tok.start,
            removeEnd: next.start,
          });
          i = i + 1;
          continue;
        }

        // export class name ...
        if (next.type === 'ident' && next.value === 'class') {
          const nameTok = tokens[i + 2];
          if (nameTok?.type !== 'ident') {
            throw new Error(`Expected class name in export declaration in ${fileLabel}`);
          }
          exports.push({
            kind: 'decl_fn_or_class',
            name: nameTok.value,
            removeStart: tok.start,
            removeEnd: next.start,
          });
          i = i + 1;
          continue;
        }

        throw new Error(`Unsupported export form near "${next.value}" in ${fileLabel}`);
      }
    }

    if (tok.value === '{' || tok.value === '(' || tok.value === '[' || tok.type === 'template_head') {
      depth++;
    } else if (tok.value === '}' || tok.value === ')' || tok.value === ']' || tok.type === 'template_tail') {
      if (depth > 0) depth--;
    }
    i++;
  }

  return { imports, exports, mutableLocals };
}

function resolveModulePath(specifier, fromFile, rootDir) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../') && !specifier.startsWith('/')) {
    throw new Error(`Bare/external import "${specifier}" in ${path.relative(rootDir, fromFile)} is not allowed in zero-dependency bundle`);
  }
  const base = specifier.startsWith('/')
    ? path.resolve(rootDir, specifier.slice(1))
    : path.resolve(path.dirname(fromFile), specifier);

  const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c;
    }
  }
  throw new Error(`Cannot resolve import "${specifier}" from ${path.relative(rootDir, fromFile)}`);
}

function pickUniquePrefix(allSources, basePrefix) {
  let prefix = basePrefix;
  let attempt = 0;
  while (allSources.some((s) => s.includes(prefix))) {
    attempt++;
    prefix = `${basePrefix}${attempt}_`;
  }
  return prefix;
}

function safeModuleLabel(filePath, rootDir) {
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  return rel.replace(/\.js$/i, '').replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
}

function transformModule(moduleInfo, rootDir, depMap, modVar, defaultVar, omitDefaultFn) {
  const { filePath, source, analysis } = moduleInfo;
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  const edits = [];
  const hoistedImports = [];
  const starSpreads = [];
  const exportEntries = [];
  const seenExportNames = new Set();
  let defaultVarUsed = false;
  let usesOmitDefault = false;

  const addExportEntry = (exported, entryText) => {
    if (seenExportNames.has(exported)) {
      throw new Error(`Duplicate export "${exported}" in ${rel}`);
    }
    seenExportNames.add(exported);
    exportEntries.push(entryText);
  };

  // Transform static imports into hoisted destructuring/namespace bindings from dependency module objects
  for (const imp of analysis.imports) {
    edits.push({ start: imp.start, end: imp.end, text: '' });
    if (imp.isSideEffect) continue;

    const targetFile = resolveModulePath(imp.specifier, filePath, rootDir);
    const targetVar = depMap.get(targetFile);
    if (!targetVar) {
      throw new Error(`Internal error: missing module binding for ${targetFile}`);
    }

    const destructParts = [];
    if (imp.defaultLocal) {
      destructParts.push(`default: ${imp.defaultLocal}`);
    }
    for (const s of imp.named) {
      if (s.imported === s.local && VALID_IDENT_RE.test(s.imported)) {
        destructParts.push(s.local);
      } else {
        destructParts.push(`${propKey(s.imported)}: ${s.local}`);
      }
    }
    if (destructParts.length > 0) {
      hoistedImports.push(`const { ${destructParts.join(', ')} } = ${targetVar};`);
    }
    if (imp.namespaceLocal) {
      hoistedImports.push(`const ${imp.namespaceLocal} = ${targetVar};`);
    }
  }

  // Transform static exports into closure-local declarations + returned export object entries
  for (const exp of analysis.exports) {
    switch (exp.kind) {
      case 'decl_vars':
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        for (const name of exp.names) {
          if (analysis.mutableLocals.has(name)) {
            addExportEntry(name, `get ${propKey(name)}() { return ${name}; }`);
          } else {
            addExportEntry(name, name);
          }
        }
        break;

      case 'decl_fn_or_class':
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        addExportEntry(exp.name, exp.name);
        break;

      case 'local_list':
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        for (const s of exp.specs) {
          const localName = s.imported;
          const exportedName = s.local;
          if (analysis.mutableLocals.has(localName)) {
            addExportEntry(exportedName, `get ${propKey(exportedName)}() { return ${localName}; }`);
          } else if (exportedName === localName && VALID_IDENT_RE.test(localName)) {
            addExportEntry(exportedName, localName);
          } else {
            addExportEntry(exportedName, `${propKey(exportedName)}: ${localName}`);
          }
        }
        break;

      case 'default_named':
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        addExportEntry('default', `default: ${exp.local}`);
        break;

      case 'default_expr':
        defaultVarUsed = true;
        edits.push({
          start: exp.replaceStart,
          end: exp.replaceEnd,
          text: `const ${defaultVar} =`,
        });
        addExportEntry('default', `default: ${defaultVar}`);
        break;

      case 'reexport_named': {
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        const targetFile = resolveModulePath(exp.specifier, filePath, rootDir);
        const targetVar = depMap.get(targetFile);
        for (const s of exp.specs) {
          addExportEntry(s.local, `${propKey(s.local)}: ${memberAccess(targetVar, s.imported)}`);
        }
        break;
      }

      case 'reexport_ns': {
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        const targetFile = resolveModulePath(exp.specifier, filePath, rootDir);
        const targetVar = depMap.get(targetFile);
        addExportEntry(exp.exported, `${propKey(exp.exported)}: ${targetVar}`);
        break;
      }

      case 'reexport_star': {
        edits.push({ start: exp.removeStart, end: exp.removeEnd, text: '' });
        const targetFile = resolveModulePath(exp.specifier, filePath, rootDir);
        const targetVar = depMap.get(targetFile);
        usesOmitDefault = true;
        starSpreads.push(`...${omitDefaultFn}(${targetVar})`);
        break;
      }

      default:
        throw new Error(`Unknown export kind "${exp.kind}" in ${rel}`);
    }
  }

  // Apply non-overlapping source edits from end to start
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let body = source;
  for (const edit of edits) {
    body = body.slice(0, edit.start) + edit.text + body.slice(edit.end);
  }
  body = body.replace(/^\s*\n/, '').trimEnd();

  const lines = [];
  lines.push(`// --- ${rel} ---`);
  const hasExports = starSpreads.length > 0 || exportEntries.length > 0;
  lines.push(hasExports ? `const ${modVar} = (() => {` : '(() => {');

  if (hoistedImports.length > 0) {
    for (const h of hoistedImports) lines.push(h);
    lines.push('');
  }
  if (body.length > 0) {
    lines.push(body);
  }
  if (hasExports) {
    // Per ESM spec, local exports override `export *` spreads
    const allProps = [...starSpreads, ...exportEntries];
    lines.push(`return { ${allProps.join(', ')} };`);
  }
  lines.push('})();');

  return {
    code: lines.join('\n'),
    usesOmitDefault,
    defaultVarUsed,
    exportCount: seenExportNames.size,
  };
}

/**
 * Escapes sequences that can terminate or corrupt an inline HTML <script> block
 * without altering JavaScript string, template, regex, or comment semantics.
 */
function escapeInlineScript(jsCode) {
  const tokens = tokenize(jsCode, '<bundle>', { includeComments: true });
  const edits = [];
  for (const tok of tokens) {
    if (
      tok.type === 'string' ||
      tok.type === 'template_full' ||
      tok.type === 'template_head' ||
      tok.type === 'template_middle' ||
      tok.type === 'template_tail' ||
      tok.type === 'regex'
    ) {
      const escaped = tok.value
        .replace(/<\/(script)/gi, '<\\/$1')
        .replace(/<!--/g, '<\\!--');
      if (escaped !== tok.value) {
        edits.push({ start: tok.start, end: tok.end, text: escaped });
      }
    } else if (tok.type === 'comment') {
      const escaped = tok.value
        .replace(/<\/(script)/gi, '<\\/$1')
        .replace(/<!--/g, '< !--')
        .replace(/-->/g, '-- >');
      if (escaped !== tok.value) {
        edits.push({ start: tok.start, end: tok.end, text: escaped });
      }
    }
  }
  let out = jsCode;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  // Safety guard against rare cross-token `a</script/i` forms
  out = out.replace(/<(\/script)(?=[\s/>]|$)/gi, '< $1');
  return out;
}

function escapeInlineStyle(cssCode) {
  return cssCode.replace(/<\/(style)/gi, '<\\/$1');
}

function getHtmlAttr(attrStr, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = attrStr.match(re);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function isLocalUrl(url) {
  return Boolean(url) && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
}

function stripUrlQuery(url) {
  return url.split(/[?#]/, 1)[0];
}

function inlineStylesheets(html, rootDir) {
  let cssBytes = 0;
  let inlinedCount = 0;
  const tokenRe = /<!--[\s\S]*?-->|<link\b([^>]*?)\/?>/gi;

  const updated = html.replace(tokenRe, (match, attrs) => {
    if (match.startsWith('<!--')) return match;
    const rel = (getHtmlAttr(attrs, 'rel') || '').toLowerCase().split(/\s+/);
    if (!rel.includes('stylesheet')) return match;
    const href = getHtmlAttr(attrs, 'href');
    if (!isLocalUrl(href)) return match;

    const cleanHref = stripUrlQuery(href);
    const cssPath = cleanHref.startsWith('/')
      ? path.resolve(rootDir, cleanHref.slice(1))
      : path.resolve(rootDir, cleanHref);

    if (!fs.existsSync(cssPath)) {
      throw new Error(`Stylesheet not found: ${cssPath} (referenced by href="${href}")`);
    }
    const cssContent = fs.readFileSync(cssPath, 'utf8');
    const safeCss = escapeInlineStyle(cssContent);
    cssBytes += Buffer.byteLength(safeCss, 'utf8');
    inlinedCount++;
    return `<style>\n${safeCss}\n</style>`;
  });

  return { html: updated, cssBytes, inlinedCount };
}

function findEntryScriptTag(html) {
  const tokenRe = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[0].startsWith('<!--')) continue;
    const attrs = m[1];
    const type = (getHtmlAttr(attrs, 'type') || '').toLowerCase();
    const src = getHtmlAttr(attrs, 'src');
    if (type === 'module' && isLocalUrl(src)) {
      return {
        fullMatch: m[0],
        index: m.index,
        end: m.index + m[0].length,
        src,
      };
    }
  }
  return null;
}

export function bundle({
  rootDir = DEFAULT_ROOT_DIR,
  outputPath = DEFAULT_OUTPUT_PATH,
  entry = null,
} = {}) {
  const indexPath = path.join(rootDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Missing index.html at ${indexPath}`);
  }

  let html = fs.readFileSync(indexPath, 'utf8');

  // Inline local stylesheets (styles.css)
  const cssResult = inlineStylesheets(html, rootDir);
  html = cssResult.html;

  // Locate module entry script tag in index.html
  const entryTag = findEntryScriptTag(html);
  const entryRel = entry ?? (entryTag ? stripUrlQuery(entryTag.src) : 'src/main.js');
  const entryPath = entryRel.startsWith('/')
    ? path.resolve(rootDir, entryRel.slice(1))
    : path.resolve(rootDir, entryRel);

  if (!fs.existsSync(entryPath)) {
    throw new Error(`Entry module not found: ${entryPath}`);
  }

  // Recursive DFS post-order dependency resolution
  const cache = new Map();
  const visited = new Set();
  const visiting = new Set();
  const stack = [];
  const order = [];

  const loadModule = (filePath) => {
    if (cache.has(filePath)) return cache.get(filePath);
    const source = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const analysis = analyzeModule(source, rel);
    const info = { filePath, source, analysis };
    cache.set(filePath, info);
    return info;
  };

  const visit = (filePath) => {
    if (visited.has(filePath)) return;
    if (visiting.has(filePath)) {
      const idx = stack.indexOf(filePath);
      const cycle = [...stack.slice(idx), filePath]
        .map((p) => path.relative(rootDir, p).replace(/\\/g, '/'))
        .join(' -> ');
      throw new Error(`Circular dependency detected: ${cycle}`);
    }
    visiting.add(filePath);
    stack.push(filePath);

    const info = loadModule(filePath);
    const depSpecs = [];
    for (const imp of info.analysis.imports) depSpecs.push(imp.specifier);
    for (const exp of info.analysis.exports) {
      if (exp.specifier) depSpecs.push(exp.specifier);
    }
    for (const spec of depSpecs) {
      const depPath = resolveModulePath(spec, filePath, rootDir);
      visit(depPath);
    }

    stack.pop();
    visiting.delete(filePath);
    visited.add(filePath);
    order.push(info);
  };

  visit(entryPath);

  // Assign collision-free internal identifiers
  const allSources = order.map((m) => m.source);
  const modPrefix = pickUniquePrefix(allSources, '__mod_');
  const defaultPrefix = pickUniquePrefix(allSources, '__default_');
  const omitDefaultFn = pickUniquePrefix(allSources, '__omitDefault_');

  const depMap = new Map();
  order.forEach((info, idx) => {
    const label = safeModuleLabel(info.filePath, rootDir);
    depMap.set(info.filePath, `${modPrefix}${idx}_${label}`);
  });

  // Transform all modules in topological order
  let needsOmitDefault = false;
  const chunks = order.map((info, idx) => {
    const modVar = depMap.get(info.filePath);
    const transformed = transformModule(
      info,
      rootDir,
      depMap,
      modVar,
      `${defaultPrefix}${idx}`,
      omitDefaultFn
    );
    if (transformed.usesOmitDefault) needsOmitDefault = true;
    return transformed.code;
  });

  const helperBlock = needsOmitDefault
    ? [
        `const ${omitDefaultFn} = (m) => {`,
        '  const out = {};',
        "  for (const k of Object.keys(m)) if (k !== 'default') out[k] = m[k];",
        '  return out;',
        '};',
        '',
      ].join('\n')
    : '';

  const rawBundleJs = [
    '(function () {',
    "'use strict';",
    '',
    helperBlock + chunks.join('\n\n'),
    '',
    '})();',
  ].join('\n');

  const safeJs = escapeInlineScript(rawBundleJs);
  const scriptBlock = `<script>\n${safeJs}\n</script>`;

  // Inject script using function replacer to avoid $-pattern corruption
  if (entryTag) {
    html = html.slice(0, entryTag.index) + scriptBlock + html.slice(entryTag.end);
  } else if (/<\/body\s*>/i.test(html)) {
    html = html.replace(/<\/body\s*>/i, () => `${scriptBlock}\n</body>`);
  } else {
    html = `${html}\n${scriptBlock}\n`;
  }

  const resolvedOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, html, 'utf8');

  const modules = order.map((m) => path.relative(rootDir, m.filePath).replace(/\\/g, '/'));
  const jsBytes = Buffer.byteLength(safeJs, 'utf8');
  const htmlBytes = Buffer.byteLength(html, 'utf8');

  return {
    outputPath: resolvedOut,
    modules,
    moduleCount: modules.length,
    cssInlinedCount: cssResult.inlinedCount,
    cssBytes: cssResult.cssBytes,
    jsBytes,
    htmlBytes,
  };
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const outArg = process.argv[2]
      ? path.resolve(process.cwd(), process.argv[2])
      : DEFAULT_OUTPUT_PATH;
    const result = bundle({ rootDir: DEFAULT_ROOT_DIR, outputPath: outArg });
    console.log(
      `Bundled ${result.moduleCount} module(s) + ${result.cssInlinedCount} stylesheet(s) -> ${result.outputPath}`
    );
    console.log(`  Order: ${result.modules.join(' -> ')}`);
    console.log(
      `  Sizes: CSS ${formatKB(result.cssBytes)} | JS ${formatKB(result.jsBytes)} | HTML ${formatKB(result.htmlBytes)}`
    );
  } catch (err) {
    console.error(`Bundle failed: ${err.message}`);
    process.exit(1);
  }
}
