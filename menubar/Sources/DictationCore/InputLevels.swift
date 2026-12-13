import Accelerate

public enum InputLevels {
    public static let count = 19

    public static func measure(_ samples: UnsafePointer<Float>, frames: Int, stride: Int) -> [Float] {
        (0..<count).map { index in
            let start = frames * index / count
            let end = frames * (index + 1) / count
            guard end > start, stride > 0 else { return 0 }
            var rms: Float = 0
            vDSP_rmsqv(samples + start * stride, stride, &rms, vDSP_Length(end - start))
            guard rms.isFinite && rms > 0 else { return 0 }
            return min(1, max(0, (20 * log10f(rms) + 60) / 60))
        }
    }
}
