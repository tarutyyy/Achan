import type { Context } from "hono";
import { z } from "zod";
import { HubError } from "../errors.ts";

export function parseInput<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HubError("INVALID_INPUT", z.prettifyError(result.error));
  return result.data;
}

export async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const body: unknown = await c.req.json().catch(() => {
    throw new HubError("INVALID_INPUT", "JSONとして読めません");
  });
  return parseInput(schema, body);
}

/** URLの値は文字なので、数で受け取る項目だけ直してから確かめる。 */
export function readQuery<T extends z.ZodType>(c: Context, schema: T): z.output<T> {
  const { limit, ...query } = c.req.query();
  return parseInput(schema, limit === undefined ? query : { ...query, limit: Number(limit) });
}

export const readForm = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> =>
  parseInput(schema, await c.req.parseBody());
