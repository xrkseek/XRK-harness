import { describe, expect, it } from 'vitest'
import {
  PRESENCE_GAZE_REACH_MAX_PX,
  PRESENCE_GAZE_REACH_MIN_PX,
  presenceGazeFromPointer,
  presenceGazeReachPx,
} from '../src/client/presence-gaze.ts'

describe('presenceGazeReachPx', () => {
  it('clamps to min/max around the short viewport edge', () => {
    expect(presenceGazeReachPx(400, 300)).toBe(PRESENCE_GAZE_REACH_MIN_PX)
    expect(presenceGazeReachPx(1_200, 900)).toBe(900 * 0.42)
    expect(presenceGazeReachPx(4_000, 3_000)).toBe(PRESENCE_GAZE_REACH_MAX_PX)
  })
})

describe('presenceGazeFromPointer', () => {
  it('returns graded normals inside reach and clamps outside', () => {
    const mid = presenceGazeFromPointer(600, 400, 500, 400, 200)
    expect(mid.nx).toBeCloseTo(0.5)
    expect(mid.ny).toBeCloseTo(0)

    const far = presenceGazeFromPointer(100, 50, 500, 400, 200)
    expect(far.nx).toBe(-1)
    expect(far.ny).toBe(-1)
  })

  it('tracks above the floor ball without saturating at stage edge', () => {
    // 72px stage used to saturate at ±36px; viewport reach keeps motion graded.
    const above = presenceGazeFromPointer(500, 520, 500, 700, 280)
    expect(above.nx).toBe(0)
    expect(above.ny).toBeCloseTo(-180 / 280)
    expect(Math.abs(above.ny)).toBeLessThan(1)
  })
})
