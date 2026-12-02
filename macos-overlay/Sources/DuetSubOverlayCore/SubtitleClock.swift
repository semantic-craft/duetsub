import Foundation

public struct SubtitleClock {
    public private(set) var tick: PlaybackTick?
    private var anchorTimeMs: Double = 0
    private var anchorPerfMs: Double = 0
    private var blendOffsetMs: Double = 0
    private var blendDurationMs: Double = 0

    public init() {}

    public func estimate(at nowPerfMs: Double) -> Double {
        guard let tick else { return 0 }
        let elapsed = max(0, nowPerfMs - anchorPerfMs)
        let base = tick.paused ? anchorTimeMs : anchorTimeMs + elapsed * tick.playbackRate
        guard blendDurationMs > 0 else { return max(0, base) }
        let progress = min(1, elapsed / blendDurationMs)
        return max(0, base + blendOffsetMs * (1 - progress))
    }

    public mutating func reconcile(_ incoming: PlaybackTick, nowPerfMs: Double, nowEpochMs: Double? = nil) {
        let transit: Double
        if let nowEpochMs, nowEpochMs.isFinite, !incoming.paused {
            transit = min(500, max(0, nowEpochMs - incoming.sentAtEpochMs))
        } else {
            transit = 0
        }
        let target = max(0, incoming.timeMs + transit * incoming.playbackRate)
        let current = estimate(at: nowPerfMs)
        let delta = target - current
        let shouldSnap = tick == nil || tick?.tabId != incoming.tabId ||
            tick?.generation != incoming.generation || tick?.paused != incoming.paused ||
            tick?.playbackRate != incoming.playbackRate || abs(delta) >= 250

        if shouldSnap {
            anchor(incoming, target: target, now: nowPerfMs)
        } else if abs(delta) > 40 {
            anchor(incoming, target: target, now: nowPerfMs)
            if !incoming.paused {
                blendOffsetMs = -delta
                blendDurationMs = blendOffsetMs > 0
                    ? max(160, ceil(blendOffsetMs / (incoming.playbackRate * 0.5)))
                    : 160
            }
        }
    }

    private mutating func anchor(_ tick: PlaybackTick, target: Double, now: Double) {
        self.tick = tick
        anchorTimeMs = target
        anchorPerfMs = now
        blendOffsetMs = 0
        blendDurationMs = 0
    }
}

public struct LyricsTimeline {
    public let lines: [PairedSubtitleLine]
    private let prefixMaxEnd: [Double]

    public init(lines: [PairedSubtitleLine]) {
        self.lines = lines
        var maxEnd = 0.0
        prefixMaxEnd = lines.map { line in
            maxEnd = max(maxEnd, line.endMs)
            return maxEnd
        }
    }

    public func locate(atMs timeMs: Double) -> (activeIndex: Int?, nextIndex: Int?) {
        guard !lines.isEmpty else { return (nil, nil) }
        if timeMs.isNaN || timeMs == -.infinity { return (nil, 0) }
        if timeMs == .infinity { return (nil, nil) }

        var low = 0
        var high = lines.count
        while low < high {
            let mid = (low + high) / 2
            if lines[mid].startMs <= timeMs {
                low = mid + 1
            } else {
                high = mid
            }
        }

        let upper = low
        var index = upper - 1
        while index >= 0 && prefixMaxEnd[index] > timeMs {
            if timeMs < lines[index].endMs {
                return (index, index + 1 < lines.count ? index + 1 : nil)
            }
            index -= 1
        }
        return (nil, upper < lines.count ? upper : nil)
    }
}

public func locateLyricsCursor(lines: [PairedSubtitleLine], atMs timeMs: Double)
    -> (activeIndex: Int?, nextIndex: Int?) {
    LyricsTimeline(lines: lines).locate(atMs: timeMs)
}
