/**
 * Builds src/lib/bible/providers/bsbWordsOfJesus.json from the BSB's own USFM files
 * (https://bereanbible.com/bsb_usfm.zip), which mark the words of Jesus exactly
 * (\wj … \wj*). AO Lab serves the same text but drops most of those marks; the AO Lab
 * provider puts them back from this file.
 *
 *   npx tsx scripts/build-bsb-words-of-jesus.ts <folder of .usfm files>
 *
 * Output: book → chapter → verse → [length, start, end, start, end, …].
 * Positions count the characters of the verse that are not spaces, so they hold whatever
 * spacing or footnote markers sit in the text. `length` is the whole verse, so a verse
 * whose text has since changed can be told apart. A verse that is all his is just [length].
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT = join(__dirname, '../src/lib/bible/providers/bsbWordsOfJesus.json');

// Lines that are not verse text: file headers, titles, headings and reference lines.
const NOT_VERSE_TEXT = /^\\(?:id|usfm|h|toc\d|mt\d?|ms\d?|mr|s\d?|r|d|qa)\b/;

type Marks = Record<string, Record<string, Record<string, number[]>>>;

function marksForBook(usfm: string): Marks[string] {
  const chapters: Marks[string] = {};
  let chapter = '';
  let verse = '';
  // Per verse: its length so far and the marked ranges.
  let length = 0;
  let ranges: number[] = [];

  const closeVerse = () => {
    if (chapter && verse && ranges.length > 0) {
      const whole = ranges.length === 2 && ranges[0] === 0 && ranges[1] === length;
      (chapters[chapter] ??= {})[verse] = whole ? [length] : [length, ...ranges];
    }
    length = 0;
    ranges = [];
  };

  for (const line of usfm.split('\n')) {
    const chapterStart = line.match(/^\\c\s+(\d+)/);
    if (chapterStart) {
      closeVerse();
      chapter = chapterStart[1];
      verse = '';
      continue;
    }
    if (NOT_VERSE_TEXT.test(line)) continue;

    let speaking = false;
    // Footnotes and cross-references are not part of the verse.
    const text = line.replace(/\\(f|fe|x)\s.*?\\\1\*/g, '');
    for (const token of text.split(/(\\\+?[a-z]+\d*\*?(?:\s+\d+[-\d]*)?)/)) {
      const marker = token.match(/^\\\+?([a-z]+\d*\*?)(?:\s+(\d+))?/);
      if (!marker) {
        const count = token.replace(/\s/g, '').length;
        if (speaking && count > 0) {
          if (ranges[ranges.length - 1] === length) ranges[ranges.length - 1] = length + count;
          else ranges.push(length, length + count);
        }
        length += count;
      } else if (marker[1] === 'v') {
        closeVerse();
        verse = marker[2];
      } else if (marker[1] === 'wj') {
        speaking = true;
      } else if (marker[1] === 'wj*') {
        speaking = false;
      }
    }
  }

  closeVerse();
  return chapters;
}

const folder = process.argv[2];
if (!folder) {
  console.error('Usage: npx tsx scripts/build-bsb-words-of-jesus.ts <folder of .usfm files>');
  process.exit(1);
}

const marks: Marks = {};
for (const file of readdirSync(folder).filter((name) => name.endsWith('.usfm')).sort()) {
  const chapters = marksForBook(readFileSync(join(folder, file), 'utf8'));
  if (Object.keys(chapters).length > 0) marks[file.replace('.usfm', '')] = chapters;
}

writeFileSync(OUTPUT, `${JSON.stringify(marks)}\n`);
const verses = Object.values(marks).flatMap((book) => Object.values(book).flatMap((ch) => Object.keys(ch)));
console.log(`Wrote ${verses.length} verses in ${Object.keys(marks).length} books to ${OUTPUT}`);
