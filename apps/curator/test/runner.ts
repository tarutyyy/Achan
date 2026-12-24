import type { Request, Runner } from "../src/claude.ts";
import { CuratorError } from "../src/hub.ts";

/** 決めた順に答える、偽物の推論。渡された内容はcallsに残る。 */
export function fakeRunner(...answers: unknown[]) {
  const calls: Request<unknown>[] = [];
  const runner: Runner = async (request) => {
    calls.push(request as Request<unknown>);
    const answer = answers.shift();
    if (answer === undefined) throw new Error("余分な推論");
    if (answer instanceof Error) throw answer;
    const parsed = request.schema.safeParse(answer);
    if (!parsed.success) throw new CuratorError("BAD_ANSWER", parsed.error.message);
    return parsed.data;
  };
  return { runner, calls };
}
