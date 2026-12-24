import { diffLines } from "diff";

export type DiffLine = { kind: "add" | "del" | "same" | "skip"; text: string };

const CONTEXT = 3;
const MAX_CHANGES = 3_000;

const toLines = (value: string) => value.replace(/\n$/, "").split("\n");

/** 変わった行と、その前後だけを返す。違いが大きすぎれば、全体の入れ替えとして見せる。 */
export function diff(before: string, after: string): DiffLine[] {
  const changes = diffLines(before, after, { maxEditLength: MAX_CHANGES }) ?? [
    { removed: true, added: false, value: before },
    { removed: false, added: true, value: after },
  ];
  return changes.flatMap((change, index): DiffLine[] => {
    if (change.value === "") return [];
    const lines = toLines(change.value);
    const as = (kind: DiffLine["kind"]) => (text: string) => ({ kind, text });
    if (change.added) return lines.map(as("add"));
    if (change.removed) return lines.map(as("del"));

    const head = index === 0 ? 0 : CONTEXT;
    const tail = index === changes.length - 1 ? 0 : CONTEXT;
    const hidden = lines.length - head - tail;
    if (hidden <= 1) return lines.map(as("same"));
    return [
      ...lines.slice(0, head).map(as("same")),
      { kind: "skip", text: `変更のない${hidden}行` },
      ...lines.slice(lines.length - tail).map(as("same")),
    ];
  });
}
