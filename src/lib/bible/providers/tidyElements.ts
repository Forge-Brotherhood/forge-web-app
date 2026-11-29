/**
 * Shared clean-up for provider output, so every provider meets the canonical content
 * contract in `@/core/models/bibleModels` (spacing, line breaks, paragraph breaks).
 */

import type { BibleContentElement, BibleInline } from '@/core/models/bibleModels';

const hasText = (item: BibleInline): item is Extract<BibleInline, { text: string }> =>
  item.type === 'text' || item.type === 'formatted_text';

function tidyInline(inline: BibleInline[]): BibleInline[] {
  const out: BibleInline[] = [];
  // True at the start and right after a line break, where leading spaces mean nothing.
  let lineStart = true;
  let lastText: Extract<BibleInline, { text: string }> | undefined;

  for (const item of inline) {
    if (item.type === 'inline_line_break') {
      // No break before the first text, and never two in a row.
      if (!lastText || lineStart) continue;
      // The break stands in for a space, so plain concatenation still reads correctly.
      if (!lastText.text.endsWith(' ')) lastText.text += ' ';
      out.push(item);
      lineStart = true;
      continue;
    }

    if (!hasText(item)) {
      out.push(item);
      continue;
    }

    let text = item.text.replace(/\s+/g, ' ');
    if (lineStart || lastText?.text.endsWith(' ')) text = text.trimStart();
    if (!text) continue;

    const copy = { ...item, text };
    out.push(copy);
    lastText = copy;
    lineStart = false;
  }

  // Nothing may trail the last text except footnote markers.
  while (out.length > 0 && out[out.length - 1].type === 'inline_line_break') out.pop();
  if (lastText) lastText.text = lastText.text.trimEnd();

  return out.filter((item) => !hasText(item) || item.text.length > 0);
}

export function tidyElements(elements: BibleContentElement[]): BibleContentElement[] {
  const out: BibleContentElement[] = [];

  for (const el of elements) {
    if (el.type === 'line_break') {
      // A break only separates content: none at the start, after a heading, or doubled.
      const last = out[out.length - 1];
      if (last && last.type !== 'line_break' && last.type !== 'heading') out.push(el);
      continue;
    }

    const inline = tidyInline(el.inline);
    if (!inline.some((item) => item.type !== 'inline_line_break')) continue;

    // A heading brings its own space above.
    if (el.type === 'heading' && out[out.length - 1]?.type === 'line_break') out.pop();
    out.push({ ...el, inline });
  }

  while (out.length > 0 && out[out.length - 1].type === 'line_break') out.pop();
  return out;
}
