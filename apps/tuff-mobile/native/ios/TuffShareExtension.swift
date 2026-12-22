import Foundation
import UniformTypeIdentifiers

/**
 * iOS Share Extension intake helper (L092).
 * Enqueues shared URLs, text snippets, or staged file references into the shared App Group queue
 * so `TuffCompanionPlugin.consumePendingShares` uploads them over E2EE when Tuff Mobile resumes.
 */
public final class TuffShareIntakeQueue {
    private static let appGroupId = "group.com.talextouch.tuff.mobile"
    private static let shareQueueKey = "tuff_pending_share_items_v1"

    public static func enqueueSharedPayload(text: String?, url: URL?, fileName: String?, mimeType: String?) {
        guard let defaults = UserDefaults(suiteName: appGroupId) else { return }
        var queue = (defaults.array(forKey: shareQueueKey) as? [[String: Any]]) ?? []
        var entry: [String: Any] = [
            "createdAt": Int(Date().timeIntervalSince1970 * 1000)
        ]
        if let text = text, !text.isEmpty {
            entry["text"] = text
        }
        if let url = url {
            entry["url"] = url.absoluteString
        }
        if let fileName = fileName, !fileName.isEmpty {
            entry["fileName"] = fileName
        }
        if let mimeType = mimeType, !mimeType.isEmpty {
            entry["mimeType"] = mimeType
        }
        queue.append(entry)
        if queue.count > 20 {
            queue = Array(queue.suffix(20))
        }
        defaults.set(queue, forKey: shareQueueKey)
    }
}
