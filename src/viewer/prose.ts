import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import type { PhrasingContent, RootContent } from "mdast";
import type { BlockDTO, InlineDTO } from "./dto.js";

// Authored Markdown is converted to a small block tree that the browser
// renders with textContent. No HTML from a definition reaches the page.

const markdown = unified().use(remarkParse).use(remarkGfm);

const SAFE_LINK = /^(https?:|mailto:)/i;

function inline(nodes: PhrasingContent[]): InlineDTO[] {
  const out: InlineDTO[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out.push({ t: "text", v: node.value });
        break;
      case "inlineCode":
        out.push({ t: "code", v: node.value });
        break;
      case "strong":
      case "emphasis":
      case "delete":
        out.push({
          t: node.type === "strong" ? "strong" : node.type === "emphasis" ? "em" : "del",
          c: inline(node.children),
        });
        break;
      case "link":
        out.push({
          t: "link",
          href: SAFE_LINK.test(node.url) ? node.url : null,
          c: inline(node.children),
        });
        break;
      case "break":
        out.push({ t: "br" });
        break;
      case "image":
        out.push({ t: "text", v: node.alt ? "[" + node.alt + "]" : "" });
        break;
      case "html":
        out.push({ t: "code", v: node.value });
        break;
      default:
        out.push({ t: "text", v: toString(node) });
    }
  }
  return out;
}

function block(node: RootContent): BlockDTO | null {
  switch (node.type) {
    case "paragraph":
      return { t: "p", c: inline(node.children) };
    case "heading":
      return { t: "h", depth: node.depth, c: inline(node.children) };
    case "code":
      return { t: "pre", lang: node.lang ?? null, v: node.value };
    case "blockquote":
      return { t: "quote", c: blocks(node.children) };
    case "list":
      return {
        t: "list",
        ordered: Boolean(node.ordered),
        start: node.start ?? null,
        items: node.children.map((item) => ({
          checked: typeof item.checked === "boolean" ? item.checked : null,
          c: blocks(item.children),
        })),
      };
    case "table":
      return {
        t: "table",
        rows: node.children.map((row) =>
          row.children.map((cell) => inline(cell.children)),
        ),
      };
    case "thematicBreak":
      return { t: "hr" };
    case "html":
      return { t: "pre", lang: "html", v: node.value };
    case "definition":
    case "footnoteDefinition":
      return null;
    default:
      return { t: "p", c: [{ t: "text", v: toString(node) }] };
  }
}

function blocks(nodes: RootContent[]): BlockDTO[] {
  return nodes.map(block).filter((b): b is BlockDTO => b !== null);
}

export function prose(source: string): BlockDTO[] {
  return blocks(markdown.parse(source).children);
}

/** First paragraph as plain text, for list summaries. */
export function summary(source: string, max = 240): string {
  const first = markdown
    .parse(source)
    .children.find((n) => n.type === "paragraph");
  const text = first ? toString(first).replace(/\s+/g, " ").trim() : "";
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/** The opening sentence of a step's instructions, for a one-line preview. */
export function lead(source: string, max = 150): string {
  const text = summary(source, 600);
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.length > max
    ? sentence.slice(0, max - 1).trimEnd() + "…"
    : sentence;
}
