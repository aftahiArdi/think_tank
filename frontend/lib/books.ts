// Word-count milestones. Counts are the commonly cited approximate totals for
// each book's full text (they vary a little by edition), shown with "≈".
export interface Book {
  title: string;
  author: string;
  words: number;
}

export const BOOKS: Book[] = [
  { title: "The Old Man and the Sea", author: "Hemingway", words: 26_601 },
  { title: "Of Mice and Men", author: "Steinbeck", words: 29_160 },
  { title: "Animal Farm", author: "Orwell", words: 29_966 },
  { title: "Fahrenheit 451", author: "Bradbury", words: 46_118 },
  { title: "The Great Gatsby", author: "Fitzgerald", words: 47_094 },
  { title: "Lord of the Flies", author: "Golding", words: 59_900 },
  { title: "Harry Potter and the Philosopher's Stone", author: "Rowling", words: 76_944 },
  { title: "Nineteen Eighty-Four", author: "Orwell", words: 88_942 },
  { title: "The Hobbit", author: "Tolkien", words: 95_356 },
  { title: "To Kill a Mockingbird", author: "Lee", words: 100_388 },
  { title: "Pride and Prejudice", author: "Austen", words: 122_189 },
  { title: "Dune", author: "Herbert", words: 188_000 },
  { title: "Moby-Dick", author: "Melville", words: 206_052 },
  { title: "The Lord of the Rings", author: "Tolkien", words: 481_103 },
  { title: "War and Peace", author: "Tolstoy", words: 587_287 },
];

export function bookProgress(words: number) {
  const passed = BOOKS.filter((b) => b.words <= words);
  const next = BOOKS.find((b) => b.words > words) ?? null;
  const prevWords = passed.length ? passed[passed.length - 1].words : 0;
  return {
    passed,
    next,
    /** 0–1 progress from the last milestone to the next */
    fraction: next ? (words - prevWords) / (next.words - prevWords) : 1,
    /** 0–1 share of the next book's full length */
    ofNext: next ? words / next.words : 1,
    remaining: next ? next.words - words : 0,
  };
}

/** "≈ 2.6 pages" style equivalence for smaller numbers (≈ 250 words a page). */
export function pages(words: number): number {
  return Math.max(1, Math.round(words / 250));
}
