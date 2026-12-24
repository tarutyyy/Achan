type Handler = { type: string; command?: string; args?: string[]; timeout?: number };
type Group = { matcher?: string; hooks: Handler[] };
export type Settings = { hooks?: Record<string, Group[]>; [key: string]: unknown };

const EVENTS = ["Stop", "SessionEnd"];

/** 自分のフックだけを入れ直す。ほかのフックや設定には触れない。 */
export function withHook(settings: Settings, node: string, script: string): Settings {
  const hooks = { ...withoutHook(settings, script).hooks };
  for (const event of EVENTS) {
    hooks[event] = [
      ...(hooks[event] ?? []),
      { hooks: [{ type: "command", command: node, args: [script], timeout: 10 }] },
    ];
  }
  return { ...settings, hooks };
}

export function withoutHook(settings: Settings, script: string): Settings {
  if (!settings.hooks) return settings;
  const isOurs = (group: Group) => group.hooks.some((hook) => hook.args?.includes(script));
  const hooks = Object.fromEntries(
    Object.entries(settings.hooks)
      .map(([event, groups]) => [event, groups.filter((group) => !isOurs(group))] as const)
      .filter(([, groups]) => groups.length > 0),
  );
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest;
}
