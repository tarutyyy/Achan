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
