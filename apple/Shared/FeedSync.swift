import Foundation
import WatchConnectivity

/// Keeps a copy of the latest INFOtype schedule on the paired Apple Watch.
final class FeedSync: NSObject, WCSessionDelegate {
    static let shared = FeedSync()
    private override init() { super.init() }

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func refreshAndSend() async {
        do { _ = try await LiveFeed.fetch() } catch { }
        guard let data = UserDefaults.standard.data(forKey: "infotype.lastFeed") else { return }
        #if os(iOS)
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        session.transferUserInfo(["infotype.feed": data])
        #endif
    }

    #if os(iOS)
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if activationState == .activated { Task { await refreshAndSend() } }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    #else
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String : Any] = [:]) {
        guard let data = userInfo["infotype.feed"] as? Data,
              (try? JSONSerialization.jsonObject(with: data)) != nil else { return }
        UserDefaults.standard.set(data, forKey: "infotype.lastFeed")
        NotificationCenter.default.post(name: .infotypeFeedDidUpdate, object: nil)
    }
    #endif
}

extension Notification.Name {
    static let infotypeFeedDidUpdate = Notification.Name("infotypeFeedDidUpdate")
}
