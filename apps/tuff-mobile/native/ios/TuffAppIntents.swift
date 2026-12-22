import Foundation
#if canImport(AppIntents)
import AppIntents

/**
 * Siri Shortcuts & Apple App Intents for Tuff Mobile Companion (L094).
 * Routes hands-free invocations directly into the app's deep link URL dispatcher.
 */
@available(iOS 16.0, *)
public struct QuickCaptureIntent: AppIntent {
    public static var title: LocalizedStringResource = "Quick Capture to Tuff Desktop"
    public static var description = IntentDescription("Open Tuff Mobile Quick Capture and sync a note to Desktop Floating Notes.")
    public static var openAppWhenRun: Bool = true

    @Parameter(title: "Note")
    public var note: String?

    public init() {}

    public func perform() async throws -> some IntentResult & OpensIntent {
        let encoded = (note ?? "").addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let url = URL(string: encoded.isEmpty ? "tuff://action/capture" : "tuff://action/capture?text=\(encoded)")!
        return .result(opensIntent: OpenURLIntent(url))
    }
}

@available(iOS 16.0, *)
public struct AskTuffVoiceIntent: AppIntent {
    public static var title: LocalizedStringResource = "Speak to Tuff Agent"
    public static var description = IntentDescription("Launch Push-to-Talk voice command for your active desktop agent.")
    public static var openAppWhenRun: Bool = true

    public init() {}

    public func perform() async throws -> some IntentResult & OpensIntent {
        return .result(opensIntent: OpenURLIntent(URL(string: "tuff://action/voice")!))
    }
}

@available(iOS 16.0, *)
public struct CheckTuffInboxIntent: AppIntent {
    public static var title: LocalizedStringResource = "Check Tuff Human Inbox"
    public static var description = IntentDescription("Open pending desktop agent approvals and worker questions.")
    public static var openAppWhenRun: Bool = true

    public init() {}

    public func perform() async throws -> some IntentResult & OpensIntent {
        return .result(opensIntent: OpenURLIntent(URL(string: "tuff://action/inbox")!))
    }
}

@available(iOS 16.0, *)
public struct TuffMobileAppShortcuts: AppShortcutsProvider {
    public static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickCaptureIntent(),
            phrases: ["Quick capture in \(.applicationName)", "Save note to \(.applicationName)"],
            shortTitle: "Quick Capture",
            systemImageName: "square.and.pencil"
        )
        AppShortcut(
            intent: AskTuffVoiceIntent(),
            phrases: ["Ask \(.applicationName)", "Talk to \(.applicationName)"],
            shortTitle: "Ask Tuff",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: CheckTuffInboxIntent(),
            phrases: ["Check \(.applicationName) inbox", "Review \(.applicationName) approvals"],
            shortTitle: "Human Inbox",
            systemImageName: "tray.full"
        )
    }
}
#endif
