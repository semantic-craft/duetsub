import Carbon
import Foundation

final class HotkeyController {
    var onToggleVisibility: (() -> Void)?
    var onToggleLock: (() -> Void)?

    private static let signature: OSType = 0x44535542 // 'DSUB'
    private static let visibilityID: UInt32 = 1
    private static let lockID: UInt32 = 2

    private var eventHandler: EventHandlerRef?
    private var hotKeyRefs: [EventHotKeyRef] = []

    func start() {
        guard eventHandler == nil else { return }
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        let installStatus = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, userData -> OSStatus in
                guard let event, let userData else { return OSStatus(eventNotHandledErr) }
                let controller = Unmanaged<HotkeyController>.fromOpaque(userData).takeUnretainedValue()
                return controller.handleHotKey(event)
            },
            1,
            &eventSpec,
            refcon,
            &eventHandler
        )
        guard installStatus == noErr else { return }

        let modifiers = UInt32(controlKey | optionKey)
        register(keyCode: UInt32(kVK_ANSI_D), modifiers: modifiers, id: Self.visibilityID)
        register(keyCode: UInt32(kVK_ANSI_L), modifiers: modifiers, id: Self.lockID)
    }

    func stop() {
        for ref in hotKeyRefs {
            UnregisterEventHotKey(ref)
        }
        hotKeyRefs.removeAll()
        if let handler = eventHandler {
            RemoveEventHandler(handler)
            eventHandler = nil
        }
    }

    deinit {
        stop()
    }

    private func register(keyCode: UInt32, modifiers: UInt32, id: UInt32) {
        let hotKeyID = EventHotKeyID(signature: Self.signature, id: id)
        var hotKeyRef: EventHotKeyRef?
        let status = RegisterEventHotKey(
            keyCode,
            modifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
        if status == noErr, let hotKeyRef {
            hotKeyRefs.append(hotKeyRef)
        }
    }

    private func handleHotKey(_ event: EventRef) -> OSStatus {
        var hotKeyID = EventHotKeyID()
        let status = GetEventParameter(
            event,
            EventParamName(kEventParamDirectObject),
            EventParamType(typeEventHotKeyID),
            nil,
            MemoryLayout<EventHotKeyID>.size,
            nil,
            &hotKeyID
        )
        guard status == noErr, hotKeyID.signature == Self.signature else {
            return OSStatus(eventNotHandledErr)
        }
        switch hotKeyID.id {
        case Self.visibilityID:
            onToggleVisibility?()
            return noErr
        case Self.lockID:
            onToggleLock?()
            return noErr
        default:
            return OSStatus(eventNotHandledErr)
        }
    }
}
