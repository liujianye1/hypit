import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compileTransformPlan } from "../src/execute.js";

const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0
  && spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;

/** Six seconds on a 30 fps frame domain: 180 frames. */
const media = { frameDomain: { frameRate: { numerator: 30, denominator: 1 }, frameCount: 180 } } as never;
const trim = (startSec: number, endSec?: number) => ({ kind: "trim", startSec, ...(endSec === undefined ? {} : { endSec }) }) as never;
const retime = (rate: number) => ({ kind: "retime", rate }) as never;

test("a trim keeps the frames whose time is in [start, end), wherever it starts", () => {
  // 5.07 s to the end: the frames at 5.1 s … 5.9667 s, 27 of them (the rounded length, 27.9, planned 28).
  assert.equal(compileTransformPlan(media, [trim(5.07, 6)]).frameCount, 27);
  assert.equal(compileTransformPlan(media, [trim(5.07)]).frameCount, 27);
  for (const [start, end, frames] of [[0, 0.97, 30], [4.1, 5.07, 30], [1.5, 2.46, 29], [5, 6, 30], [5.07, 5.97, 27]] as const) {
    assert.equal(compileTransformPlan(media, [trim(start, end)]).frameCount, frames, `${start}–${end}`);
  }
});

test("a retime keeps the frame grid: before or after a trim, the count is what the frames make", () => {
  assert.equal(compileTransformPlan(media, [trim(5.07, 6), retime(0.5)]).frameCount, 54);
  assert.equal(compileTransformPlan(media, [trim(5.07, 6), retime(1.5)]).frameCount, 18);
  assert.equal(compileTransformPlan(media, [retime(0.5), trim(0.03)]).frameCount, 358);
  assert.equal(compileTransformPlan(media, [trim(0.5), trim(0.02), retime(0.5)]).frameCount, 328);
});

test("an end a hair past the media (a duration probed to three decimals) is its end", () => {
  // 152 frames at 30 fps are 5.0667 s; hypit media probe says 5.067.
  const short = { frameDomain: { frameRate: { numerator: 30, denominator: 1 }, frameCount: 152 } } as never;
  assert.equal(compileTransformPlan(short, [trim(0, 5.067)]).frameCount, 152);
  assert.throws(() => compileTransformPlan(short, [trim(0, 5.2)]), /ends outside/u);
});

test("a trim that keeps fewer than two frames is refused with its reason", () => {
  // The last frame is at 5.967 s: nothing remains from 5.98 s.
  assert.throws(() => compileTransformPlan(media, [trim(5.98)]), /keeps 0 frame\(s\); a moving clip needs at least two/u);
  assert.throws(() => compileTransformPlan(media, [trim(0.6, 0.62)]), /keeps 1 frame/u);
});

test("picture and sound start on the same frame", () => {
  const plan = compileTransformPlan(media, [trim(5.07, 6)]);
  // The sound starts at the first kept frame, 5.1 s, not at 5.07 s a frame before the picture.
  assert.ok(plan.audioFilters.some((f) => f.startsWith("atrim=start=5.10000")), plan.audioFilters.join(" "));
});

test("ffmpeg writes exactly the planned frames", { skip: !ffmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "hypit-trim-end-"));
  try {
    const source = join(dir, "source.mp4"), output = join(dir, "output.mp4");
    assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=30:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]).status, 0);
    for (const operations of [[trim(5.07, 6)], [trim(4.1, 5.07)], [trim(5, 6)], [trim(5.07, 6), retime(0.5)], [trim(0.51, 1), retime(0.5)],
      [retime(1.3), trim(0.03)], [trim(0.5), trim(0.02), retime(0.5)]]) {
      const plan = compileTransformPlan(media, operations);
      assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-i", source, "-an", "-vf", plan.videoFilters.join(","), "-frames:v", String(plan.frameCount),
        "-r", "30/1", "-fps_mode", "cfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", output]).status, 0);
      const counted = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", output], { encoding: "utf8" });
      assert.equal(Number(counted.stdout.trim()), plan.frameCount, JSON.stringify(operations));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
