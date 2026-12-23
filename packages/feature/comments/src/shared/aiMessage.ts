/**
 * Code comments as one message to a model — the "send to AI" buttons and
 * `cockpit comment send` write the same thing. Pure: no i18n, no IO.
 */

/** Virtual filePath of comments made on AI message bubbles. */
export const CHAT_COMMENT_FILE = '__chat__';

export interface CodeReference {
  filePath: string;
  startLine: number;
  endLine: number;
  codeContent: string;
  note?: string; // Optional comment text
}

export interface AIMessageWords {
  /** The line above the file references. */
  intro: string;
  /** A comment's own text, under the code it was made on. */
  note: (content: string) => string;
}

export const ENGLISH_WORDS: AIMessageWords = {
  intro: 'Here are my annotated comments and references:',
  note: (content) => `Note: ${content}`,
};

/**
 * @param references Comments plus, in the UI, the current selection
 * @param question Appended verbatim; may be empty, then the references go out as-is
 */
export function formatAIMessage(references: ReadonlyArray<CodeReference>, question: string, words: AIMessageWords): string {
  const chatRefs = references.filter(r => r.filePath === CHAT_COMMENT_FILE);
  const fileRefs = references.filter(r => r.filePath !== CHAT_COMMENT_FILE);
  const parts: string[] = [];

  if (fileRefs.length > 0) {
    parts.push(words.intro, '');
    fileRefs.forEach((ref, index) => {
      // Snapshot-anchored references (e.g. HTML preview selections) carry
      // no line range — omit the meaningless ":0-0".
      const loc = ref.startLine > 0 || ref.endLine > 0 ? `:${ref.startLine}-${ref.endLine}` : '';
      parts.push(`[${index + 1}] ${ref.filePath}${loc}`, '```', ref.codeContent, '```');
      if (ref.note) parts.push(words.note(ref.note));
      parts.push('');
    });
  }

  // Chat comments: quote + comment
  for (const ref of chatRefs) {
    parts.push(ref.codeContent.split('\n').map(l => `> ${l}`).join('\n'));
    if (ref.note) parts.push(ref.note);
    parts.push('');
  }

  if (question.trim()) {
    // Drop the trailing blank separator so the question sits right below the
    // last reference (no empty line between quote/code and user input).
    // Blank lines *between* multiple references are kept intact.
    while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
    parts.push(question.trim());
  }

  return parts.join('\n').trim();
}
