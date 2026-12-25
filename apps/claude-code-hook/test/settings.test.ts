import { describe, expect, it } from "vitest";
import { type Settings, withHook, withoutHook } from "../scripts/settings.ts";

const other: Settings = {
  model: "opus",
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
  },
};

describe("Claude Codeの設定への追加", () => {
  it("ほかの設定を残して追加し、外すと元に戻る", () => {
    const added = withHook(other, "/usr/bin/node", "/x/hook.mjs");
    expect(added.model).toBe("opus");
    expect(added.hooks!.Stop).toHaveLength(2);
    expect(added.hooks!.SessionEnd).toHaveLength(1);
    expect(withoutHook(added, "/x/hook.mjs")).toEqual(other);
    expect(withoutHook(withHook({}, "node", "/x/hook.mjs"), "/x/hook.mjs")).toEqual({});
  });

  it("Wikiの案内は、選んだときだけ会話の開始時に加え、やめれば消える", () => {
    expect(withHook(other, "node", "/x/hook.mjs").hooks).not.toHaveProperty("SessionStart");
    const added = withHook(other, "node", "/x/hook.mjs", true);
    expect(added.hooks!.SessionStart).toMatchObject([{ matcher: "startup|clear|compact" }]);
    expect(withHook(added, "node", "/x/hook.mjs").hooks).not.toHaveProperty("SessionStart");
    expect(withoutHook(added, "/x/hook.mjs")).toEqual(other);
  });

  it("何度入れても増えない", () => {
    const once = withHook(other, "node", "/x/hook.mjs");
    expect(withHook(once, "node", "/x/hook.mjs")).toEqual(once);
  });
});
