import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { captureBrowserExecutablePath, withCapture } from "@hypit/browser-capture";
import { sealComposition, sealVisualTrack } from "@hypit/composition";
import type { FontArtifactRef } from "@hypit/media";
import { sealTimeline } from "@hypit/timeline";
import { compileHtmlProgram, materializeHtmlProgram } from "../src/index.js";
import { fixtureResource } from "../../../test/fixture-resource.js";

type CapturePage = Parameters<Parameters<typeof withCapture>[1]>[0]["page"];

const executablePath = process.env.HYPIT_CAPTURE_TEST_BROWSER ?? await captureBrowserExecutablePath();

const font: FontArtifactRef = {
  sources: [{ artifact: { kind: "blob", resource: fixtureResource("font"), size: 1, mediaType: "font/woff2" } }],
  weight: 400,
  style: "normal",
};

function flowHtml(text: string, width: number, flow: { wrap: "word" | "grapheme"; overflow: "visible" | "shrink"; minimumScale?: number }): string {
  const timeline = sealTimeline({ id: "timeline", frameCount: 30, frameRate: { numerator: 30, denominator: 1 } });
  const track = sealVisualTrack({
    timelineId: timeline.id,
    visualIr: "hypit.visual-ir@1",
    id: "text",
    presents: [{
      id: "title",
      order: 0,
      z: 1,
      span: { startFrame: 0, endFrameExclusive: 30 },
      elements: [{
        id: "flow",
        order: 0,
        kind: "text-flow",
        style: [{ name: "position", value: "absolute" }, { name: "inset", value: 0 }],
        document: { paragraphs: [{ id: "paragraph", inlines: [{ kind: "text", id: "run", text }] }] },
        typography: {
          fonts: [font], sizePx: 40, weight: 400, style: "normal", axes: [], features: [], synthesis: "none",
          kerning: "auto", trackingPx: 0, wordSpacingPx: 0, lineHeight: 1.2, direction: "auto",
          writingMode: "horizontal-tb", baselineShiftPx: 0, tabSize: 4, indentationPx: 0, paragraphBeforePx: 0,
          paragraphAfterPx: 0, transform: "none", variantCaps: "normal", verticalAlign: "baseline", decorations: [],
          cjk: { textSpacing: "normal", punctuationTrim: "none" },
        },
        paints: [{ kind: "fill", paint: { kind: "solid", color: "#000000" } }],
        flow: {
          form: { kind: "area" }, inlineSize: "fixed", blockSize: "fixed",
          paddingPx: { inlineStart: 0, inlineEnd: 0, blockStart: 0, blockEnd: 0 },
          inlineAlign: "center", blockAlign: "center", wrap: flow.wrap, overflow: flow.overflow,
          ...(flow.overflow === "shrink" ? { minimumScale: flow.minimumScale ?? 0.2 } : {}),
          clipToFrame: false, columns: 1, columnGapPx: 0, metricEdge: "line-box",
        },
        sequences: [],
      }],
    }],
  });
  const compiled = compileHtmlProgram(sealComposition({
    id: "text-layout", canvas: { width, height: 300, clearColor: "#ffffff" }, tracks: [track],
  }), timeline);
  // The fixture face is not a real font; a system face gives deterministic glyph advances.
  return materializeHtmlProgram(compiled, () => "data:font/woff2;base64,AA==")
    .replace("</head>", `<style>[data-hypit-element-id]{font-family:Arial!important}</style></head>`);
}

/** Load into a fresh document realm: the page's top-level runtime declarations cannot run twice. */
async function load(page: CapturePage, html: string): Promise<void> {
  await page.goto("about:blank");
  await page.setContent(html);
}

/** Physical line index of every grapheme, grouped by the word it belongs to. */
async function wordLines(page: CapturePage): Promise<{ lines: number[][]; scale: string | null }> {
  return page.evaluate(async () => {
    await (window as typeof window & {
      __hypitFrameProgram: { applyFrame(frame: number): Promise<void> };
    }).__hypitFrameProgram.applyFrame(0);
    // Inline callbacks only: named helpers are rewritten by the test transpiler into calls the page lacks.
    const tops: number[] = [];
    const lines = Array.from(document.querySelectorAll("[data-hypit-text-unit-word]")).map((word) =>
      Array.from(word.querySelectorAll("[data-hypit-text-unit-grapheme]")).map((glyph) => {
        const top = glyph.getBoundingClientRect().top;
        let index = tops.findIndex((value) => Math.abs(value - top) < 0.5);
        if (index < 0) { index = tops.length; tops.push(top); }
        return index;
      }));
    return { lines, scale: document.querySelector("[data-hypit-text-flow]")!.getAttribute("data-hypit-text-shrink-scale") };
  });
}

test("word wrap keeps each word's grapheme boxes on one line and shrinks a word wider than the Flow", {
  skip: !existsSync(executablePath) && "Selected capture browser is not prepared",
}, async () => {
  await withCapture({ launch: { executablePath } }, async ({ page }) => {
    for (const [text, width] of [["Face Wash Face Wash", 200], ["Gentle Face Wash cleanses", 230], ["是的 就是这样 你好世界", 120]] as const) {
      await load(page, flowHtml(text, width, { wrap: "word", overflow: "visible" }));
      const { lines } = await wordLines(page);
      assert.ok(new Set(lines.flat()).size > 1, `${text} must wrap at ${width}px`);
      assert.deepEqual(lines.filter((word) => new Set(word).size > 1), [], JSON.stringify({ text, width, lines }));
    }

    // Grapheme wrap remains the explicit way to break inside a word.
    await load(page, flowHtml("supercalifragilistic", 200, { wrap: "grapheme", overflow: "visible" }));
    assert.ok(new Set((await wordLines(page)).lines[0]).size > 1);

    // A word wider than the whole line falls back to grapheme breaks; its neighbours stay whole.
    await load(page, flowHtml("Face supercalifragilistic Wash", 200, { wrap: "word", overflow: "visible" }));
    const fallback = (await wordLines(page)).lines;
    assert.ok(new Set(fallback[1]).size > 1, JSON.stringify(fallback));
    assert.equal(new Set(fallback[0]).size, 1);
    assert.equal(new Set(fallback[2]).size, 1);

    // Shrink prefers a smaller whole word, and breaks it only below its authored minimum scale.
    await load(page, flowHtml("supercalifragilistic", 200, { wrap: "word", overflow: "shrink", minimumScale: 0.9 }));
    const bounded = await wordLines(page);
    assert.ok(new Set(bounded.lines[0]).size > 1, JSON.stringify(bounded));
    assert.ok(bounded.scale !== null);

    // With room to shrink, a whole word that overflows its line is fitted by scale instead of broken.
    await load(page, flowHtml("supercalifragilistic", 200, { wrap: "word", overflow: "shrink" }));
    const shrunk = await wordLines(page);
    assert.equal(new Set(shrunk.lines[0]).size, 1);
    assert.ok(shrunk.scale !== null && Number(shrunk.scale) < 1, `expected a shrink scale below 1, got ${shrunk.scale}`);
    const bounds = await page.evaluate(() => {
      const frame = document.querySelector("[data-hypit-text-flow]")!.parentElement!.getBoundingClientRect();
      const glyphs = Array.from(document.querySelectorAll("[data-hypit-text-unit-grapheme]")).map((glyph) => glyph.getBoundingClientRect());
      return { left: frame.left, right: frame.right, glyphLeft: Math.min(...glyphs.map((rect) => rect.left)),
        glyphRight: Math.max(...glyphs.map((rect) => rect.right)) };
    });
    assert.ok(bounds.glyphLeft >= bounds.left - 0.5 && bounds.glyphRight <= bounds.right + 0.5, JSON.stringify(bounds));
  });
});
