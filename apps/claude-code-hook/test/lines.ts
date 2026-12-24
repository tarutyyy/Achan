// 本物の会話は使わず、同じ形の行を作る
let serial = 0;
const base = () => ({ uuid: `uuid-${++serial}`, sessionId: "s1", timestamp: "2026-12-24T00:00:00Z", isSidechain: false });

export const line = (value: object) => `${JSON.stringify(value)}\n`;
export const user = (content: unknown, extra: object = {}) =>
  line({ ...base(), type: "user", message: { role: "user", content }, ...extra });
export const assistant = (content: unknown, extra: object = {}) =>
  line({ ...base(), type: "assistant", message: { role: "assistant", content }, ...extra });
export const queued = (prompt: string, extra: object = {}) =>
  line({
    ...base(),
    type: "attachment",
    attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt, ...extra },
  });
