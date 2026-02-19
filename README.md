# Yoruba Dictionary Data

A curated, machine-readable Yoruba-English lexicon with proper **tone marks** and **diacritics**, extracted and cleaned from [Wiktionary](https://en.wiktionary.org/) via [kaikki.org](https://kaikki.org/dictionary/Yoruba/).

## What's Included

| File | Description |
|------|-------------|
| `data/words.json` | **937 curated entries** — tokenized, normalized, with English glosses and part-of-speech tags |
| `scripts/ingest-kaikki.js` | The pipeline script that downloads, filters, tokenizes, and deduplicates the raw kaikki.org data |

### Entry Schema (`WordEntry`)

```jsonc
{
  "id": "1",
  "word": "Àgbọ̀n",            // Display form (NFC, capitalized)
  "normalized": "agbon",       // Tone-stripped, lowercase
  "tokens": ["À", "gbọ̀", "n"], // Digraph-aware tokenization (Gb, Kp treated as single tokens)
  "difficulty": "easy",        // easy (2-3 tokens), medium (4), hard (5-6)
  "meanings": {
    "en": "coconut"            // Concise English gloss
  },
  "partOfSpeech": "n"          // Optional: n, v, adj, adv, pron, num, excl
}
```

## Filter Pipeline

The ingest script applies these filters sequentially to the raw kaikki.org JSONL (6,269 entries):

1. **Proper nouns** removed (names)
2. **Multi-word entries** removed (spaces, hyphens)
3. **Ajami script** removed (Arabic-script Yoruba)
4. **No usable gloss** removed (includes entries where all glosses are cross-references)
5. **No Latin characters** removed
6. **No Yoruba characters** removed — requires at least one tone mark (acute/grave) or special character (ẹ/ọ/ṣ)
7. **Non-Yoruba diacritics** removed — tilde (ẽ), macron, etc. via NFD decomposition check
8. **Token length** filtered — only 2–6 token words kept
9. **Deduplication** — by normalized form and exact spelling

### Gloss Quality

- `firstGloss()` skips cross-reference senses ("alternative form of…", "archaic spelling of…", etc.) and picks real English definitions
- 15 cross-reference patterns are detected and filtered
- Long glosses have been AI-summarized for conciseness

## Usage

### Use the pre-built data

```bash
# Just grab the JSON
curl -O https://raw.githubusercontent.com/temitope/yoruba-dictionary-data/main/data/words.json
```

### Re-run the pipeline

```bash
# Clone
git clone https://github.com/temitope/yoruba-dictionary-data.git
cd yoruba-dictionary-data

# Run (downloads kaikki.org JSONL on first run, caches locally)
node scripts/ingest-kaikki.js

# Dry run (preview only)
node scripts/ingest-kaikki.js --dry-run

# Use a local JSONL file
node scripts/ingest-kaikki.js --local ./my-file.jsonl
```

**Requirements:** Node.js 18+

## Yoruba Alphabet Notes

The Yoruba writing system uses:

- **25 letters:** A B D E Ẹ F G Gb H I J K L M N O Ọ P R S Ṣ T U W Y
- **Digraphs:** Gb and Kp are single phonemes (tokenized as one unit)
- **Tone marks:** Acute (á = high), Grave (à = low), unmarked = mid
- **Underdot vowels:** Ẹ/ẹ (open-mid front), Ọ/ọ (open-mid back)
- **Underdot consonant:** Ṣ/ṣ (voiceless postalveolar fricative)

## Data Source & License

- **Source data:** [kaikki.org Yoruba dictionary](https://kaikki.org/dictionary/Yoruba/) — machine-readable extract of [English Wiktionary](https://en.wiktionary.org/)
- **Source license:** [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) (Wiktionary content)
- **This repo:** [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)

## Contributing

Found a word with incorrect tone marks? A gloss that could be better? Open an issue or PR. Contributions from Yoruba speakers are especially welcome.

## Related

- [Ayò Ọ̀rọ̀](https://ayo-oro.com) — The Yoruba Wordle game that uses this data
- [kaikki.org](https://kaikki.org/) — Machine-readable Wiktionary extracts for hundreds of languages
