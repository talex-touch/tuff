import Foundation
import Capacitor
import LocalAuthentication
#if canImport(ActivityKit)
import ActivityKit
#endif
#if canImport(WidgetKit)
import WidgetKit
#endif

/**
 * Native Capacitor bridge for Tuff Mobile Companion on iOS (L075, L085, L092-L094).
 *
 * Bridges:
 * - LocalAuthentication (Face ID / Touch ID) for high-risk ToolGateway & Worktree approvals
 * - ActivityKit Live Activities & Dynamic Island for active desktop agent runs
 * - WidgetKit App Group UserDefaults snapshot synchronization (non-sensitive counts only)
 * - NetServiceBrowser Bonjour `_tuff-companion._tcp` LAN discovery
 * - App Group shared intake queue written by TuffShareExtension
 */
@objc(TuffCompanionPlugin)
public class TuffCompanionPlugin: CAPPlugin, CAPBridgedPlugin, NetServiceBrowserDelegate, NetServiceDelegate {
    public let identifier = "TuffCompanionPlugin"
    public let jsName = "TuffCompanion"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authenticateBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncWidgetSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverLanHosts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumePendingShareItems", returnType: CAPPluginReturnPromise)
    ]

    private static let appGroupId = "group.com.talextouch.tuff.mobile"
    private static let widgetSnapshotKey = "tuff_widget_snapshot_v1"
    private static let shareQueueKey = "tuff_pending_share_items_v1"

    private var serviceBrowser: NetServiceBrowser?
    private var resolvingServices: [NetService] = []
    private var discoveredHosts: [[String: Any]] = []
    private var discoveryCall: CAPPluginCall?

    @objc func authenticateBiometric(_ call: CAPPluginCall) {
        let reason = call.getString("reason") ?? "Confirm high-risk desktop action"
        let context = LAContext()
        var authError: NSError?

        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authError) else {
            call.resolve([
                "verified": false,
                "method": "none",
                "reason": authError?.localizedDescription ?? "BIOMETRIC_UNAVAILABLE"
            ])
            return
        }

        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, evalError in
            DispatchQueue.main.async {
                let methodName: String
                switch context.biometryType {
                case .faceID: methodName = "face_id"
                case .touchID: methodName = "touch_id"
                default: methodName = "passcode"
                }
                if success {
                    call.resolve([
                        "verified": true,
                        "method": methodName,
                        "verifiedAt": Int(Date().timeIntervalSince1970 * 1000)
                    ])
                } else {
                    call.resolve([
                        "verified": false,
                        "method": methodName,
                        "reason": evalError?.localizedDescription ?? "CANCELLED"
                    ])
                }
            }
        }
    }

    @objc func updateLiveActivity(_ call: CAPPluginCall) {
        let hostName = call.getString("hostName") ?? "Tuff Desktop"
        let activeWorkers = call.getInt("activeWorkerCount") ?? 0
        let pendingInbox = call.getInt("pendingInboxCount") ?? 0
        let phaseTag = call.getString("phaseTag") ?? "working"

        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let state = TuffAgentActivityAttributes.ContentState(
                activeWorkerCount: activeWorkers,
                pendingInboxCount: pendingInbox,
                phaseTag: phaseTag,
                updatedAt: Date()
            )
            if let existing = Activity<TuffAgentActivityAttributes>.activities.first {
                Task {
                    await existing.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(300)))
                    call.resolve(["ok": true, "activityId": existing.id])
                }
                return
            }
            if ActivityAuthorizationInfo().areActivitiesEnabled {
                do {
                    let attrs = TuffAgentActivityAttributes(hostName: hostName)
                    let activity = try Activity.request(
                        attributes: attrs,
                        content: ActivityContent(state: state, staleDate: Date().addingTimeInterval(300)),
                        pushType: .token
                    )
                    call.resolve(["ok": true, "activityId": activity.id])
                    return
                } catch {
                    call.resolve(["ok": false, "error": error.localizedDescription])
                    return
                }
            }
        }
        #endif
        call.resolve(["ok": false, "reason": "ACTIVITY_KIT_UNAVAILABLE"])
    }

    @objc func endLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            Task {
                for activity in Activity<TuffAgentActivityAttributes>.activities {
                    await activity.end(nil, dismissalPolicy: .immediate)
                }
                call.resolve(["ok": true])
            }
            return
        }
        #endif
        call.resolve(["ok": true])
    }

    @objc func syncWidgetSnapshot(_ call: CAPPluginCall) {
        guard let defaults = UserDefaults(suiteName: Self.appGroupId) else {
            call.resolve(["ok": false])
            return
        }
        let payload: [String: Any] = [
            "hostName": call.getString("hostName") ?? "Tuff Desktop",
            "connected": call.getBool("connected") ?? false,
            "pendingInboxCount": call.getInt("pendingInboxCount") ?? 0,
            "activeWorkerCount": call.getInt("activeWorkerCount") ?? 0,
            "updatedAt": call.getInt("updatedAt") ?? Int(Date().timeIntervalSince1970 * 1000)
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: []) {
            defaults.set(data, forKey: Self.widgetSnapshotKey)
        }
        #if canImport(WidgetKit)
        if #available(iOS 14.0, *) {
            WidgetCenter.shared.reloadAllTimelines()
        }
        #endif
        call.resolve(["ok": true])
    }

    @objc func discoverLanHosts(_ call: CAPPluginCall) {
        let timeoutMs = min(max(call.getInt("timeoutMs") ?? 1500, 400), 5000)
        discoveredHosts = []
        resolvingServices = []
        discoveryCall = call

        DispatchQueue.main.async {
            let browser = NetServiceBrowser()
            browser.delegate = self
            self.serviceBrowser = browser
            browser.searchForServices(ofType: "_tuff-companion._tcp.", inDomain: "local.")

            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) { [weak self] in
                guard let self = self else { return }
                self.serviceBrowser?.stop()
                self.serviceBrowser = nil
                if let pending = self.discoveryCall {
                    self.discoveryCall = nil
                    pending.resolve(["hosts": self.discoveredHosts])
                }
            }
        }
    }

    public func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        resolvingServices.append(service)
        service.delegate = self
        service.resolve(withTimeout: 1.2)
    }

    public func netServiceDidResolveAddress(_ sender: NetService) {
        guard let host = sender.hostName, sender.port > 0 else { return }
        let cleanHost = host.hasSuffix(".") ? String(host.dropLast()) : host
        var txtHostId = ""
        if let txtData = sender.txtRecordData() {
            let dict = NetService.dictionary(fromTXTRecord: txtData)
            if let idData = dict["hostId"], let idStr = String(data: idData, encoding: .utf8) {
                txtHostId = idStr
            }
        }
        let lanUrl = "ws://\(cleanHost):\(sender.port)/companion"
        if !discoveredHosts.contains(where: { ($0["lanUrl"] as? String) == lanUrl }) {
            discoveredHosts.append([
                "hostId": txtHostId,
                "hostName": sender.name,
                "lanUrl": lanUrl,
                "port": sender.port
            ])
        }
    }

    @objc func consumePendingShareItems(_ call: CAPPluginCall) {
        guard let defaults = UserDefaults(suiteName: Self.appGroupId),
              let raw = defaults.array(forKey: Self.shareQueueKey) as? [[String: Any]] else {
            call.resolve(["items": []])
            return
        }
        defaults.removeObject(forKey: Self.shareQueueKey)
        call.resolve(["items": raw])
    }
}
