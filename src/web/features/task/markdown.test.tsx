import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/ui/tooltip";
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

test("remote images require a click and unsafe protocols do not render", () => {
  const remote = renderToStaticMarkup(
    <Markdown text="![Example](https://example.com/pixel.png)" />,
  );
  expect(remote).toContain("Load remote image");
  expect(remote).not.toContain("<img");
  expect(renderToStaticMarkup(<Markdown text="![Unsafe](javascript:alert)" />)).not.toContain(
    'src="javascript:',
  );
  expect(renderToStaticMarkup(<Markdown text="[Unsafe](javascript:alert)" />)).not.toContain(
    'href="javascript:',
  );
});

test("file counts follow rendered Markdown, including references and encoded spaces", () => {
  const html = renderToStaticMarkup(
    <Markdown
      text={
        "[notes](<review%20notes.md>)\n\n![preview][image]\n\n[image]: preview.png\n\n`[example](fake.txt)`"
      }
    />,
  );
  expect(html).toContain("2 files");
  expect(html).toContain("review notes.md");
  expect(
    renderToStaticMarkup(
      <TooltipProvider>
        <Markdown text={"```md\n[file](fake.txt)\n```"} />
      </TooltipProvider>,
    ),
  ).not.toContain("1 file");
});

test("percent-encoded schemes are filtered after local URL decoding", () => {
  const html = renderToStaticMarkup(<Markdown text="[unsafe](javascript%3Aalert%281%29)" />);
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain("1 file");
});
