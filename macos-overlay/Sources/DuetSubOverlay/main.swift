import AppKit
import Darwin

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--help"] || arguments == ["-h"] {
    print(OverlayOptions.usage)
    exit(0)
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
