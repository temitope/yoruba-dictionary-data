#!/usr/bin/env node
/**
 * ingest-kaikki.js
 *
 * Downloads the machine-readable Yoruba dictionary from kaikki.org
 * (extracted from English Wiktionary), filters and tokenizes each entry,
 * then smart-appends new words into src/data/words.json.
 *
 * Usage:
 *   node scripts/ingest-kaikki.js
 *   node scripts/ingest-kaikki.js --dry-run        # print stats, don't write
 *   node scripts/ingest-kaikki.js --local ./my.jsonl  # use a local JSONL file
 *
 * Source: https://kaikki.org/dictionary/Yoruba/
 * License of source data: CC BY-SA (Wiktionary-derived)
 */

import fs from 'fs';
import https from 'https';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Config ──────────────────────────────────────────────────────────────────

const KAIKKI_URL =
  'https://kaikki.org/dictionary/Yoruba/kaikki.org-dictionary-Yoruba.jsonl';
const WORDS_PATH = path.resolve(__dirname, '../data/words.json');
const LOCAL_CACHE_PATH = path.resolve(__dirname, '../kaikki-yoruba.jsonl');

const MIN_TOKENS = 2;
const MAX_TOKENS = 6;

const DRY_RUN = process.argv.includes('--dry-run');
const LOCAL_FLAG_IDX = process.argv.indexOf('--local');
const LOCAL_FILE = LOCAL_FLAG_IDX !== -1 ? process.argv[LOCAL_FLAG_IDX + 1] : null;

/**
 * Require at least one Yoruba-specific character:
 * tone marks (acute/grave combining OR precomposed) OR underdot vowels (ẹ, ọ) OR ṣ.
 * This rejects words that are either un-toned in Wiktionary or not really Yoruba.
 *
 * IMPORTANT: Only U+0300 (grave) and U+0301 (acute) are valid combining marks.
 * Tilde (U+0303), macron (U+0304), etc. are NOT Yoruba.
 */
const YORUBA_CHAR_RE = /[\u0300\u0301\u1EB8\u1EB9\u1ECC\u1ECD\u1E62\u1E63\u00E0\u00E1\u00E8\u00E9\u00EC\u00ED\u00F2\u00F3\u00F9\u00FA]/;

/**
 * After NFD decomposition, only these characters are valid in Yoruba words:
 * - Basic Latin A-Z a-z
 * - Combining grave U+0300 and combining acute U+0301
 * - Combining dot below U+0323
 * - Hyphen U+002D (but multi-word entries are already filtered)
 */
const NON_YORUBA_CHAR_RE = /[^\u0041-\u005A\u0061-\u007A\u0300\u0301\u0323\u002D]/;

/**
 * Glosses that are cross-references to other Yoruba words rather than
 * standalone English definitions. These are useless for a game context.
 */
const CROSS_REF_GLOSS_PATTERNS = [
  /^archaic\b.*\bof\b/i,
  /^alternative\s+(form|spelling|writing)\s+of\b/i,
  /^(ekiti|ijesha|ijebu|oyo|ondo|egba)\s+(form|dialect)\s+of\b/i,
  /^obsolete\s+(form|spelling)\s+of\b/i,
  /^dated\s+(form|spelling)\s+of\b/i,
  /^rare\s+(form|spelling)\s+of\b/i,
  /^abbreviation\s+of\b/i,
  /^contraction\s+of\b/i,
  /^short\s+form\s+of\b/i,
  /^variant\s+(form|spelling)\s+of\b/i,
  /^dialectal\b.*\bof\b/i,
  /^plural\s+of\b/i,
  /^feminine\s+of\b/i,
  /^synonym\s+of\b/i,
  /^misspelling\s+of\b/i,
];

// ─── Tokenizer (mirrors src/gameLogic.ts — keep in sync) ─────────────────────

function isCombiningMark(char) {
  const code = char.codePointAt(0);
  return code !== undefined && code >= 0x0300 && code <= 0x036f;
}

function tokenize(word) {
  const nfc = word.normalize('NFC');
  const tokens = [];
  let i = 0;

  while (i < nfc.length) {
    // Digraphs: Gb / Kp (any case)
    if (i + 1 < nfc.length) {
      const pair = nfc[i] + nfc[i + 1];
      if (/^(gb|kp)$/i.test(pair)) {
        tokens.push(pair);
        i += 2;
        continue;
      }
    }

    // Base character + any trailing combining marks
    let token = nfc[i];
    i++;
    while (i < nfc.length && isCombiningMark(nfc[i])) {
      token += nfc[i];
      i++;
    }
    tokens.push(token);
  }

  return tokens;
}

/**
 * Strip tone diacritics (grave U+0300, acute U+0301) while keeping
 * underdot letters (ẹ, ọ, ṣ). Matches stripTone() in gameLogic.ts.
 */
function stripTone(token) {
  return token
    .normalize('NFD')
    .replace(/[\u0300\u0301]/g, '')
    .normalize('NFC')
    .toLowerCase();
}

/** Build the normalized (tone-stripped, lowercase) form of a word. */
function normalize(word) {
  return tokenize(word).map(stripTone).join('');
}

// ─── POS mapping ─────────────────────────────────────────────────────────────

const POS_MAP = {
  noun: 'n',
  verb: 'v',
  adj: 'adj',
  adv: 'adv',
  pron: 'pron',
  num: 'num',
  intj: 'excl',
  // everything else maps to undefined (omit from entry)
};

// ─── Difficulty heuristic (refine manually post-ingest) ──────────────────────

function guessDifficulty(tokens) {
  const len = tokens.length;
  if (len <= 3) return 'easy';
  if (len === 4) return 'medium';
  return 'hard';
}

// ─── Capitalise first character of a string ──────────────────────────────────

function capitalizeFirst(str) {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}

// ─── Filter logic ─────────────────────────────────────────────────────────────

/**
 * Returns null (skip) or a reason string when the entry should be rejected.
 */
function rejectReason(entry) {
  const word = entry.word ?? '';

  // Skip proper nouns — kaikki calls them "name"
  if (entry.pos === 'name') return 'proper-noun';

  // Skip multi-word / hyphenated entries
  if (/[\s\-–—]/.test(word)) return 'multi-word';

  // Skip Arabic-script Yoruba (Ajami)
  if (/[\u0600-\u06FF]/.test(word)) return 'ajami-script';

  // Skip entries with no usable English gloss
  const gloss = firstGloss(entry);
  if (!gloss) return 'no-gloss';

  // Must contain at least one Yoruba Latin character
  if (!/[a-zA-ZẹọṣẸỌṢ]/.test(word)) return 'no-latin-chars';

  // Must have at least one tone mark or Yoruba special character (ẹ, ọ, ṣ).
  // Words with only mid-tone are uninteresting for a tone-teaching game and
  // often indicate non-Yoruba words that slipped through Wiktionary.
  if (!YORUBA_CHAR_RE.test(word)) return 'no-yoruba-chars';

  // Reject words containing non-Yoruba diacritics (tilde, macron, etc.)
  if (NON_YORUBA_CHAR_RE.test(word.normalize('NFD'))) return 'non-yoruba-diacritics';

  // Entries where every gloss is a cross-reference will already have
  // gloss === null (firstGloss skips cross-refs) and be caught by no-gloss.

  return null;
}

function firstGloss(entry) {
  for (const sense of entry.senses ?? []) {
    const g = (sense.glosses ?? [])[0];
    if (!g || !g.trim().length) continue;
    const trimmed = g.trim();
    // Skip cross-reference glosses; prefer a real definition if available
    if (CROSS_REF_GLOSS_PATTERNS.some(p => p.test(trimmed))) continue;
    return trimmed;
  }
  return null;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // ── Load existing words.json ──
  console.log(`\n📖  Loading existing corpus from ${WORDS_PATH}`);
  const existing = JSON.parse(fs.readFileSync(WORDS_PATH, 'utf8'));
  const existingByNorm = new Map(existing.map(e => [e.normalized, e]));
  const existingByWord = new Set(existing.map(e => e.word.toLowerCase()));
  let nextId = existing.reduce((max, e) => Math.max(max, parseInt(e.id, 10)), 0) + 1;

  console.log(`   Found ${existing.length} entries (next ID: ${nextId})\n`);

  // ── Get the JSONL stream ──
  let lineStream;
  if (LOCAL_FILE) {
    console.log(`📂  Using local file: ${LOCAL_FILE}`);
    lineStream = readline.createInterface({ input: fs.createReadStream(LOCAL_FILE) });
  } else if (fs.existsSync(LOCAL_CACHE_PATH)) {
    console.log(`📂  Using cached file: ${LOCAL_CACHE_PATH}  (delete to re-download)`);
    lineStream = readline.createInterface({ input: fs.createReadStream(LOCAL_CACHE_PATH) });
  } else {
    console.log(`🌍  Downloading from kaikki.org… (will cache to ${LOCAL_CACHE_PATH})`);
    await downloadAndCache(KAIKKI_URL, LOCAL_CACHE_PATH);
    lineStream = readline.createInterface({ input: fs.createReadStream(LOCAL_CACHE_PATH) });
  }

  // ── Process each line ──
  const stats = {
    total: 0,
    skippedFilter: {},   // reason → count
    skippedTokenLength: 0,
    skippedDuplicate: 0,
    added: 0,
  };

  const newEntries = [];

  for await (const line of lineStream) {
    if (!line.trim()) continue;
    stats.total++;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    // ── Filter ──
    const reason = rejectReason(entry);
    if (reason) {
      stats.skippedFilter[reason] = (stats.skippedFilter[reason] ?? 0) + 1;
      continue;
    }

    const rawWord = entry.word.trim();

    // ── Tokenize ──
    const tokens = tokenize(rawWord);
    if (tokens.length < MIN_TOKENS || tokens.length > MAX_TOKENS) {
      stats.skippedTokenLength++;
      continue;
    }

    // ── Capitalize first character (consistent with existing corpus) ──
    const displayWord = capitalizeFirst(rawWord);
    // Re-tokenize display form so case is right
    const displayTokens = tokenize(displayWord);

    // ── Build normalized form ──
    const normalizedWord = displayTokens.map(stripTone).join('');

    // ── Deduplication — check both normalized form and exact display ──
    if (existingByNorm.has(normalizedWord)) {
      stats.skippedDuplicate++;
      continue;
    }
    if (existingByWord.has(displayWord.toLowerCase())) {
      stats.skippedDuplicate++;
      continue;
    }

    // ── Map POS ──
    const partOfSpeech = POS_MAP[entry.pos ?? ''];

    // ── Build the WordEntry ──
    const wordEntry = {
      id: String(nextId++),
      word: displayWord,
      normalized: normalizedWord,
      tokens: displayTokens,
      difficulty: guessDifficulty(displayTokens),
      meanings: {
        en: firstGloss(entry),
      },
    };
    if (partOfSpeech) wordEntry.partOfSpeech = partOfSpeech;

    newEntries.push(wordEntry);

    // Register in dedup sets so we don't add the same word twice
    // if it appears multiple times in the source JSONL
    existingByNorm.set(normalizedWord, wordEntry);
    existingByWord.add(displayWord.toLowerCase());

    stats.added++;
  }

  // ── Report ──
  console.log('\n═══════════════════════════════════════');
  console.log('  INGEST RESULTS');
  console.log('═══════════════════════════════════════');
  console.log(`  Entries in source JSONL      : ${stats.total.toLocaleString()}`);
  console.log(`  Skipped — filter reasons:`);
  for (const [reason, count] of Object.entries(stats.skippedFilter).sort((a,b) => b[1]-a[1])) {
    console.log(`    ${reason.padEnd(22)}: ${count.toLocaleString()}`);
  }
  console.log(`  Skipped — token length       : ${stats.skippedTokenLength.toLocaleString()}`);
  console.log(`  Skipped — duplicate          : ${stats.skippedDuplicate.toLocaleString()}`);
  console.log(`  ──────────────────────────────`);
  console.log(`  ✨ New entries to add         : ${stats.added.toLocaleString()}`);
  console.log(`  📚 Corpus after merge         : ${(existing.length + stats.added).toLocaleString()}`);
  console.log('═══════════════════════════════════════\n');

  // ── Breakdown by difficulty ──
  const byDiff = { easy: 0, medium: 0, hard: 0 };
  for (const e of newEntries) byDiff[e.difficulty]++;
  console.log('  New entries by difficulty:');
  console.log(`    easy   : ${byDiff.easy}`);
  console.log(`    medium : ${byDiff.medium}`);
  console.log(`    hard   : ${byDiff.hard}`);

  // ── Breakdown by token length ──
  const byLen = {};
  for (const e of newEntries) {
    const l = e.tokens.length;
    byLen[l] = (byLen[l] ?? 0) + 1;
  }
  console.log('\n  New entries by token length:');
  for (const len of Object.keys(byLen).sort((a,b)=>a-b)) {
    console.log(`    ${len} tokens : ${byLen[len]}`);
  }

  // ── Sample ──
  if (newEntries.length > 0) {
    console.log('\n  Sample of new entries (first 15):');
    for (const e of newEntries.slice(0, 15)) {
      const pos = e.partOfSpeech ? ` [${e.partOfSpeech}]` : '';
      console.log(`    ${e.word.padEnd(20)} ${e.tokens.length} tokens${pos} → "${e.meanings.en}"`);
    }
  }

  // ── Write ──
  if (DRY_RUN) {
    console.log('\n⚠️   DRY RUN — words.json was NOT modified.\n');
  } else if (newEntries.length === 0) {
    console.log('\nℹ️   Nothing new to add — words.json unchanged.\n');
  } else {
    const merged = [...existing, ...newEntries];
    fs.writeFileSync(WORDS_PATH, JSON.stringify(merged, null, 4), 'utf8');
    console.log(`\n✅  Wrote ${merged.length} entries to ${WORDS_PATH}\n`);
  }
}

// ─── HTTP streaming helpers ───────────────────────────────────────────────────

function downloadAndCache(url, dest) {
  return new Promise((resolve, reject) => {
    const doGet = (u) => {
      https.get(u, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          return doGet(res.headers.location);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} from ${u}`));
        }
        const total = parseInt(res.headers['content-length'] ?? '0', 10);
        let received = 0;
        let lastPct = -1;

        const out = fs.createWriteStream(dest);
        res.on('data', chunk => {
          received += chunk.length;
          if (total > 0) {
            const pct = Math.floor((received / total) * 100);
            if (pct !== lastPct && pct % 10 === 0) {
              process.stdout.write(`\r   Downloading… ${pct}%  (${(received/1024/1024).toFixed(1)} MB)`);
              lastPct = pct;
            }
          }
          out.write(chunk);
        });
        res.on('end', () => {
          out.end();
          process.stdout.write('\n');
          resolve();
        });
        res.on('error', reject);
      }).on('error', reject);
    };
    doGet(url);
  });
}

function downloadAsLineStream(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        // Follow one redirect
        return downloadAsLineStream(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} from ${url}`));
      }
      const total = parseInt(res.headers['content-length'] ?? '0', 10);
      let received = 0;
      let lastPct = -1;

      res.on('data', chunk => {
        received += chunk.length;
        if (total > 0) {
          const pct = Math.floor((received / total) * 100);
          if (pct !== lastPct && pct % 10 === 0) {
            process.stdout.write(`\r   Downloading… ${pct}%  (${(received/1024/1024).toFixed(1)} MB)`);
            lastPct = pct;
          }
        }
      });
      res.on('end', () => process.stdout.write('\n'));

      resolve(readline.createInterface({ input: res, crlfDelay: Infinity }));
    }).on('error', reject);
  });
}

// ─── Run ──────────────────────────────────────────────────────────────────────

main().catch(err => { console.error(err); process.exit(1); });
