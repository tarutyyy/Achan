export type Board = {
  slug: string;
  title: string;
  description: string;
  active_count: number;
};

export async function listBoards(db: D1Database): Promise<Board[]> {
  const { results } = await db
    .prepare(
      `SELECT slug, title, description,
         (SELECT count(*) FROM threads
          WHERE board_slug = boards.slug AND status IN ('open', 'in_progress')) AS active_count
       FROM boards ORDER BY sort_order`,
    )
    .all<Board>();
  return results;
}
