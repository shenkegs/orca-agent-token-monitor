import { assert, test } from 'orca/testing'
import { createSpeedTracker, pushSample } from './speed'

test('speed holds the last measured rate between transcript writes', () => {
  const track = createSpeedTracker()
  assert.equal(pushSample(track, 0, 0, 15_000), 0)
  assert.equal(pushSample(track, 100, 1_000, 15_000), 100)
  assert.equal(pushSample(track, 100, 2_000, 15_000), 100)
  assert.equal(pushSample(track, 100, 10_000, 15_000), 100)
})

test('speed uses the window baseline when tokens increase', () => {
  const track = createSpeedTracker()
  pushSample(track, 0, 0, 15_000)
  pushSample(track, 100, 1_000, 15_000)
  assert.equal(pushSample(track, 300, 2_000, 15_000), 150)
})

test('speed returns to zero after the hold window expires', () => {
  const track = createSpeedTracker()
  pushSample(track, 0, 0, 15_000)
  pushSample(track, 100, 1_000, 15_000)
  assert.equal(pushSample(track, 100, 16_001, 15_000), 0)
})

test('speed resets when a session token count goes backwards', () => {
  const track = createSpeedTracker()
  pushSample(track, 100, 0, 15_000)
  assert.equal(pushSample(track, 50, 1_000, 15_000), 0)
  assert.equal(pushSample(track, 150, 2_000, 15_000), 100)
})
