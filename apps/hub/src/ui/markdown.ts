import { memorySlug } from "@agent-chan/shared";
import MarkdownIt from "markdown-it";

/**
 * 本文はAIや外部の文章なので、HTMLはただの文字として表示する。
 * javascript: などの危険なリンクは、markdown-itが既定で取り除く。
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

// [[slug]] を記事へのリンクにする。slugの形に合わなければ、文字のまま残す
markdown.inline.ruler.before("link", "wiki_link", (state, silent) => {
  const slug = /^\[\[([^\[\]\n]+)\]\]/.exec(state.src.slice(state.pos, state.posMax))?.[1];
  if (!slug || !memorySlug.safeParse(slug).success) return false;
  if (!silent) {
    state.push("link_open", "a", 1).attrSet("href", `/wiki/${slug}`);
    state.push("text", "", 0).content = slug;
    state.push("link_close", "a", -1);
  }
  state.pos += slug.length + 4;
  return true;
});

const { rules } = markdown.renderer;
rules.link_open = (tokens, index, options, _env, self) => {
  tokens[index]!.attrSet("rel", "noopener noreferrer nofollow");
  return self.renderToken(tokens, index, options);
};
// 画像を読み込むと、見たことが外部に伝わる。リンクとして表示する
rules.image = (tokens, index) => {
  const token = tokens[index]!;
  const { escapeHtml } = markdown.utils;
  const url = escapeHtml(String(token.attrGet("src") ?? ""));
  return `<a href="${url}" rel="noopener noreferrer nofollow">[画像: ${escapeHtml(token.content || "名前なし")}]</a>`;
};

export const renderMarkdown = (source: string): string => markdown.render(source);
