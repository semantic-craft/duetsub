import AppKit
import Darwin
import DuetSubOverlayCore

let arguments = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-psn_") }
if arguments == ["--help"] || arguments == ["-h"] {
    print(OverlayOptions.usage)
    exit(0)
}
if arguments == ["--check-docking-access"] {
    let access = DockingAccess()
    for host in [DockMessage.Host.antigravity, .codex] {
        print("\(host.rawValue) + Chrome: \(access.allowed(for: host) ? "allowed" : "not granted")")
    }
    exit(0)
}
switch MacOSPermProbeRequest.parse(arguments: arguments) {
case .success(let probeRequest?):
    exit(AppDelegate.runMacOSPermProbe(probeRequest))
case .failure:
    fputs(OverlayOptions.usage + "\n", stderr)
    exit(2)
case .success(nil):
    break
}
guard let options = OverlayOptions(arguments: arguments) else {
    fputs(OverlayOptions.usage + "\n", stderr)
    exit(2)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate(options: options)
app.delegate = delegate
app.run()
