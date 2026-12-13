import Darwin
import MachO

public enum RunningImage {
    public static func matches(_ path: String) -> Bool {
        guard let image = _dyld_get_image_header(0) else { return false }
        let address = UInt64(UInt(bitPattern: image))
        var region = proc_regionwithpathinfo()
        let size = Int32(MemoryLayout.size(ofValue: region))
        var installed = stat()
        guard proc_pidinfo(getpid(), PROC_PIDREGIONPATHINFO, address, &region, size) == size,
              stat(path, &installed) == 0 else { return false }
        let mapped = region.prp_vip.vip_vi.vi_stat
        return mapped.vst_dev == installed.st_dev && mapped.vst_ino == installed.st_ino
    }
}
