// How the catalogue is split into small files, shared by the service and the builder.
export const WORD_FILES = 512;
export const BOOKS_PER_FILE = 100;

/** Words without accents or capitals, so that searches work in any language. */
export function wordsOf(text) {
  const plain = text.toLowerCase().replaceAll("ς", "σ").normalize("NFD").replace(/\p{M}/gu, "");
  return [...new Set(plain.match(/[\p{L}\p{N}]+/gu) ?? [])];
}

export function wordFile(word) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(word)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return `words/${hash % WORD_FILES}.txt`;
}

export const bookFile = (number) => `books/${Math.floor(number / BOOKS_PER_FILE)}.json`;
