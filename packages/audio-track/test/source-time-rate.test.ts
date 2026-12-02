import assert from "node:assert/strict";
import test from "node:test";

import { assertAudioTrackIdentity, sealAudioTrack } from "@hypit/composition";
import { sealTimeline } from "@hypit/timeline";

import { resolveAudioSourceTime } from "../src/source-time.js";

const timeline = sealTimeline({ id: "t", frameCount: 300, frameRate: { numerator: 30, denominator: 1 } } as never);
const zero = { unit: "frames", value: 0 };
const whole = { from: { edge: "start", offset: zero }, until: { edge: "end", offset: zero } };
const spec = (numerator: number, denominator: number) => ({ relations: [{ kind: "rate", target: whole, targetAt: { edge: "start", offset: zero },
  sourceAt: { edge: "start", offset: zero }, rate: { numerator, denominator }, source: whole }] }) as never;
const sourceEnd = (piece: { target: { startSample: number; endSampleExclusive: number }; sourceAtStart: { numerator: number; denominator: number }; rate: { numerator: number; denominator: number } }) => {
  const numerator = BigInt(piece.sourceAtStart.numerator) * BigInt(piece.rate.denominator)
    + BigInt(piece.target.endSampleExclusive - piece.target.startSample) * BigInt(piece.rate.numerator) * BigInt(piece.sourceAtStart.denominator);
  return { numerator, denominator: BigInt(piece.sourceAtStart.denominator) * BigInt(piece.rate.denominator) };
};

test("a rate piece starts and ends on whole source samples, within the source", () => {
  // Rate 3/2 over a window longer than the sped-up source ended at source sample 483201/2 (past the source, and between
  // two samples); rate 2/3 over 151 frames at 483200/3. The piece now ends on the last whole sample that fits.
  for (const [numerator, denominator, source, target] of [[3, 2, 241_600, 192_000], [2, 3, 241_600, 1600 * 151], [6, 4, 241_600, 192_000], [1, 1, 241_600, 1600 * 160]] as const) {
    const piece = resolveAudioSourceTime({ timeline, sourceSampleFrames: source, targetSampleFrames: target, spec: spec(numerator, denominator) } as never).pieces[0]!;
    const end = sourceEnd(piece as never);
    assert.equal(end.numerator % end.denominator, 0n, `${numerator}/${denominator} ends on a whole sample`);
    assert.ok(end.numerator / end.denominator <= BigInt(source), `${numerator}/${denominator} stays within the source`);
    // At most one step of the rate's grid (its denominator in lowest terms) short of what fits.
    assert.ok(piece.target.endSampleExclusive >= Math.min(target, Math.floor(source * denominator / numerator)) - denominator, JSON.stringify(piece.target));
  }
});

test("the composition accepts a sped-up voice that runs out before its window", () => {
  const sourceTime = resolveAudioSourceTime({ timeline, sourceSampleFrames: 241_600, targetSampleFrames: 192_000, spec: spec(3, 2) } as never);
  const track = sealAudioTrack({ timelineId: "t", id: "vo", clips: [{ id: "c", subjectId: "c",
    artifact: { kind: "blob", resource: "res_00000000-0000-4000-8000-000000000000", size: 1, mediaType: "audio/wav" },
    target: { startSample: 0, endSampleExclusive: 192_000 }, sourceTime, gain: 1, fadeInSamples: 0, fadeOutSamples: 0 }] } as never);
  assert.doesNotThrow(() => assertAudioTrackIdentity(track, timeline));
});
