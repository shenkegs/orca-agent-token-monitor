export interface SpeedSample {
  t: number
  generated: number
}

export interface SpeedTracker {
  samples: SpeedSample[]
  lastRate: number
  lastRateAt: number | null
}

export function createSpeedTracker(): SpeedTracker {
  return { samples: [], lastRate: 0, lastRateAt: null }
}

/**
 * Adds a sample and returns the most recently measured rate. Agents such as Pi write usage only
 * when a message completes, so the rate is held between writes instead of decaying every poll.
 */
export function pushSample(track: SpeedTracker, generated: number, now: number, windowMs: number): number {
  const previous = track.samples[track.samples.length - 1]
  if (previous !== undefined && generated < previous.generated) {
    track.samples = [{ t: now, generated }]
    track.lastRate = 0
    track.lastRateAt = null
    return 0
  }

  track.samples.push({ t: now, generated })
  const cutoff = now - windowMs
  while (track.samples.length > 2) {
    const second = track.samples[1]
    if (second === undefined || second.t >= cutoff) {
      break
    }
    track.samples.shift()
  }

  if (previous !== undefined && generated > previous.generated) {
    const first = track.samples[0]
    const seconds = first === undefined ? 0 : (now - first.t) / 1000
    if (first !== undefined && seconds > 0) {
      track.lastRate = (generated - first.generated) / seconds
      track.lastRateAt = now
    }
  }

  return track.lastRateAt !== null && now - track.lastRateAt <= windowMs ? track.lastRate : 0
}
