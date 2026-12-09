/**
 * The backdrop's shapes (plugins/backdrop/shapes.ts): from a seed and a
 * count, the same shapes every time, within bounds. Config in, shapes out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOUNDS, count, SHAPES, SHAPES_MAX, shapes } from "../plugins/backdrop/shapes.ts";
import { shapeStyle } from "../plugins/backdrop/index.ts";

test("count: whole, from 1 to 8; anything else is the default", () => {
  assert.equal(count(undefined), SHAPES);
  assert.equal(count("6"), SHAPES);
  assert.equal(count(Number.NaN), SHAPES);
  assert.equal(count(0), 1);
  assert.equal(count(-3), 1);
  assert.equal(count(5.9), 5);
  assert.equal(count(99), SHAPES_MAX);
  assert.equal(shapes().length, SHAPES);
  assert.equal(shapes({ shapes: 20 }).length, SHAPES_MAX);
  assert.equal(shapes({ shapes: 0 }).length, 1);
});

test("seed: the same seed draws the same shapes, another seed others", () => {
  assert.deepEqual(shapes({ seed: 7, shapes: 6 }), shapes({ seed: 7, shapes: 6 }));
  assert.deepEqual(shapes(), shapes({ seed: 1 }), "the default seed is 1");
  assert.deepEqual(shapes({ seed: "x" as unknown as number }), shapes(), "a bad seed is the default");
  assert.notDeepEqual(shapes({ seed: 1 }), shapes({ seed: 2 }));
  assert.notDeepEqual(shapes({ seed: 1 }), shapes({ seed: 1.5 }), "fractional seeds differ too");
});

test("bounds: every value within its range, for many seeds and counts", () => {
  const within = (v: number, [lo, hi]: readonly [number, number], what: string) =>
    assert.ok(v >= lo && v <= hi, `${what} ${v} not in ${lo}..${hi}`);
  for (let seed = -20; seed < 200; seed++) {
    for (const n of [1, 4, 8]) {
      for (const s of shapes({ seed, shapes: n })) {
        within(s.x, BOUNDS.x, "x");
        within(s.y, BOUNDS.y, "y");
        within(s.size, BOUNDS.size, "size");
        within(s.aspect, BOUNDS.aspect, "aspect");
        within(s.rotate, BOUNDS.rotate, "rotate");
        within(s.strength, BOUNDS.strength, "strength");
        within(s.dx, BOUNDS.drift, "dx");
        within(s.dy, BOUNDS.drift, "dy");
        within(s.duration, BOUNDS.duration, "duration");
        assert.ok(s.delay <= 0 && s.delay >= -s.duration, `delay ${s.delay}`);
        assert.ok(s.tone === "fg" || s.tone === "panel");
      }
    }
  }
});

test("spread: shapes go left to right, shade and light take turns", () => {
  const list = shapes({ seed: 3, shapes: 8 });
  for (let i = 1; i < list.length; i++) {
    assert.ok(list[i]!.x >= list[i - 1]!.x, "each in its own slice of the width");
    assert.notEqual(list[i]!.tone, list[i - 1]!.tone);
  }
});

test("style: a shape's numbers as the properties its rule reads", () => {
  const [s] = shapes({ seed: 4, shapes: 1 });
  const st = shapeStyle(s!);
  assert.equal(st["--bd-x"], `${s!.x}%`);
  assert.equal(st["--bd-w"], `${s!.size}vmax`);
  assert.equal(st["--bd-t"], `${s!.duration}s`);
  assert.match(st["--bd-h"]!, /^[\d.]+vmax$/);
  assert.ok(Object.keys(st).every((k) => k.startsWith("--bd-")), "no colours: only its own numbers");
});
