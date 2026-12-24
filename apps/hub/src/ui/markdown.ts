import MarkdownIt from "markdown-it";

/**
 * 本文はAIや外部の文章なので、HTMLはただの文字として表示する。
 * javascript: などの危険なリンクは、markdown-itが既定で取り除く。
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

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
