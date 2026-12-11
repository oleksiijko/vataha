import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./Markdown";

test("plain prose uses one text element without changing its words", () => {
  const html = renderToStaticMarkup(<Markdown text="Module 999 is tidy now." />);
  expect(html).toBe('<p class="text-body break-words">Module 999 is tidy now.</p>');
});

test("Markdown constructs and GFM links still go through the parser", () => {
  for (const [text, expected] of [
    ["**strong**", "<strong>strong</strong>"],
    ["1. item", "<ol"],
    ["1) item", "<ol"],
    ["---", "<hr"],
    ["www.example.com", 'href="http://www.example.com"'],
    ["me@example.com", 'href="mailto:me@example.com"'],
    ["<script>no()</script>", "&lt;script&gt;"],
    ["line one\n\nline two", "<p>line one</p>"],
  ]) {
    expect(renderToStaticMarkup(<Markdown text={text ?? ""} />)).toContain(expected ?? "");
  }
});

test("streaming prose retains the child targeted by the caret", () => {
  expect(renderToStaticMarkup(<Markdown text="Still writing" className="streaming" />)).toContain(
    "<p>Still writing</p>",
  );
});
