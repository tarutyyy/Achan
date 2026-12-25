import type { Child } from "hono/jsx";
import { CSRF_FIELD } from "../middleware/csrf.ts";

export const Form = (props: { action: string; csrf: string; class?: string; children?: Child }) => (
  <form method="post" action={`/api/admin${props.action}`} class={props.class ?? "actions"}>
    <input type="hidden" name={CSRF_FIELD} value={props.csrf} />
    {props.children}
  </form>
);
