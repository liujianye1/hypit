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

test("a trim that starts between two frames and runs to the end plans only the frames that remain", () => {
  // 5.07 s to 6 s is 27.9 frames long, rounded to 28, but only the frames at 5.1 s … 5.9667 s remain: 27.
  assert.equal(compileTransformPlan(media, [trim(5.07, 6)]).frameCount, 27);
  assert.equal(compileTransformPlan(media, [trim(5.07)]).frameCount, 27);
});

test("trims that already matched their frames plan the same count as before", () => {
  for (const [start, end, frames] of [[4.1, 5.07, 29], [3, 3.97, 29], [1.5, 2.46, 29], [0, 0.97, 29], [5, 6, 30], [5.07, 5.97, 27]] as const) {
    assert.equal(compileTransformPlan(media, [trim(start, end)]).frameCount, frames, `${start}–${end}`);
  }
});

test("after a retime the count is the rounded length again", () => {
  const plan = compileTransformPlan(media, [trim(5.07, 6), { kind: "retime", rate: 0.5 } as never]);
  assert.equal(plan.frameCount, Math.round(0.93 * 2 * 30));
});

test("ffmpeg writes exactly the planned frames for a trim to the end", { skip: !ffmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "hypit-trim-end-"));
  try {
    const source = join(dir, "source.mp4"), output = join(dir, "output.mp4");
    assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=30:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]).status, 0);
    for (const operations of [[trim(5.07, 6)], [trim(4.1, 5.07)], [trim(5, 6)]]) {
      const plan = compileTransformPlan(media, operations);
      assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-i", source, "-an", "-vf", plan.videoFilters.join(","), "-frames:v", String(plan.frameCount),
        "-r", "30/1", "-fps_mode", "cfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", output]).status, 0);
      const counted = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", output], { encoding: "utf8" });
      assert.equal(Number(counted.stdout.trim()), plan.frameCount);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
