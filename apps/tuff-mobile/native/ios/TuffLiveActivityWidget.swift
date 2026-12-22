import Foundation
import SwiftUI
#if canImport(WidgetKit)
import WidgetKit
#endif
#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
public struct TuffAgentActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var activeWorkerCount: Int
        public var pendingInboxCount: Int
        public var phaseTag: String
        public var updatedAt: Date

        public init(activeWorkerCount: Int, pendingInboxCount: Int, phaseTag: String, updatedAt: Date) {
            self.activeWorkerCount = activeWorkerCount
            self.pendingInboxCount = pendingInboxCount
            self.phaseTag = phaseTag
            self.updatedAt = updatedAt
        }
    }

    public var hostName: String

    public init(hostName: String) {
        self.hostName = hostName
    }
}

/**
 * Dynamic Island & Lock Screen Live Activity (L093).
 * Strictly displays zero-knowledge operational counters (worker count, pending approvals, phase tag)
 * and never renders plaintext prompts, commands, or credentials.
 */
@available(iOS 16.2, *)
public struct TuffAgentLiveActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: TuffAgentActivityAttributes.self) { context in
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.attributes.hostName)
                        .font(.headline)
                    Text("\(context.state.activeWorkerCount) active · \(context.state.pendingInboxCount) inbox")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Link(destination: URL(string: context.state.pendingInboxCount > 0 ? "tuff://action/inbox" : "tuff://action/pulse")!) {
                    Text(context.state.pendingInboxCount > 0 ? "Review" : "Open")
                        .font(.caption.bold())
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(Color.accentColor.opacity(0.2)))
                }
            }
            .padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label("\(context.state.activeWorkerCount)", systemImage: "cpu")
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Label("\(context.state.pendingInboxCount)", systemImage: "tray.full")
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text("\(context.attributes.hostName) · \(context.state.phaseTag)")
                        .font(.caption)
                }
            } compactLeading: {
                Image(systemName: context.state.pendingInboxCount > 0 ? "exclamationmark.circle.fill" : "sparkles")
            } compactTrailing: {
                Text("\(max(context.state.activeWorkerCount, context.state.pendingInboxCount))")
            } minimal: {
                Image(systemName: "sparkles")
            }
            .widgetURL(URL(string: context.state.pendingInboxCount > 0 ? "tuff://action/inbox" : "tuff://action/pulse"))
        }
    }
}
#endif

#if canImport(WidgetKit)
public struct TuffStatusEntry: TimelineEntry {
    public let date: Date
    public let hostName: String
    public let connected: Bool
    public let activeWorkerCount: Int
    public let pendingInboxCount: Int
}

public struct TuffStatusTimelineProvider: TimelineProvider {
    private static let appGroupId = "group.com.talextouch.tuff.mobile"
    private static let snapshotKey = "tuff_widget_snapshot_v1"

    public func placeholder(in context: Context) -> TuffStatusEntry {
        TuffStatusEntry(date: Date(), hostName: "Tuff Desktop", connected: true, activeWorkerCount: 1, pendingInboxCount: 0)
    }

    public func getSnapshot(in context: Context, completion: @escaping (TuffStatusEntry) -> Void) {
        completion(loadEntry())
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<TuffStatusEntry>) -> Void) {
        let entry = loadEntry()
        let nextRefresh = Calendar.current.date(byAdding: .minute, value: 15, to: Date()) ?? Date().addingTimeInterval(900)
        completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
    }

    private func loadEntry() -> TuffStatusEntry {
        guard let defaults = UserDefaults(suiteName: Self.appGroupId),
              let data = defaults.data(forKey: Self.snapshotKey),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return TuffStatusEntry(date: Date(), hostName: "Tuff Desktop", connected: false, activeWorkerCount: 0, pendingInboxCount: 0)
        }
        return TuffStatusEntry(
            date: Date(),
            hostName: (json["hostName"] as? String) ?? "Tuff Desktop",
            connected: (json["connected"] as? Bool) ?? false,
            activeWorkerCount: (json["activeWorkerCount"] as? Int) ?? 0,
            pendingInboxCount: (json["pendingInboxCount"] as? Int) ?? 0
        )
    }
}

/**
 * Home Screen Status & Quick Actions Widget (L094).
 */
public struct TuffHomeStatusWidget: Widget {
    public let kind = "TuffHomeStatusWidget"

    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TuffStatusTimelineProvider()) { entry in
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(entry.hostName)
                        .font(.caption.bold())
                        .lineLimit(1)
                    Spacer()
                    Circle()
                        .fill(entry.connected ? Color.green : Color.orange)
                        .frame(width: 8, height: 8)
                }
                Text("\(entry.activeWorkerCount) workers · \(entry.pendingInboxCount) pending")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                HStack(spacing: 8) {
                    Link(destination: URL(string: "tuff://action/capture")!) {
                        Text("Capture").font(.caption2.bold())
                    }
                    Link(destination: URL(string: "tuff://action/voice")!) {
                        Text("Voice").font(.caption2.bold())
                    }
                    Link(destination: URL(string: "tuff://action/inbox")!) {
                        Text("Inbox").font(.caption2.bold())
                    }
                }
            }
            .padding()
        }
        .configurationDisplayName("Tuff Companion")
        .description("Live desktop agent counts and one-tap capture, voice, and inbox shortcuts.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
#endif
