import { and, eq } from "drizzle-orm";
import { book } from "../schema/index.ts";
import { isUuid } from "./cursor.ts";
import type { ScopeContext } from "./scope.ts";

type Genre = (typeof book.genre.enumValues)[number];

export interface Book {
  id: string;
  title: string;
  genre: Genre;
  createdAt: Date;
  updatedAt: Date;
}

export interface BooksRepo {
  /** One of the user's books, or null when it doesn't exist or belongs to someone else. */
  get(id: string): Promise<Book | null>;
}

export function booksRepo({ tx, userId, codec }: ScopeContext): BooksRepo {
  return {
    async get(id) {
      if (!isUuid(id)) return null;
      const [row] = await tx
        .select({
          id: book.id,
          titleEnc: book.titleEnc,
          genre: book.genre,
          createdAt: book.createdAt,
          updatedAt: book.updatedAt,
        })
        .from(book)
        .where(and(eq(book.userId, userId), eq(book.id, id)));
      if (!row) return null;
      const { titleEnc, ...rest } = row;
      const c = await codec();
      return { ...rest, title: c.open("book", "title_enc", row.id, titleEnc) };
    },
  };
}
