import Foundation

enum Config {
    /// Live feed endpoint used by the iPhone widgets and Apple Watch.
    static let feedURL = "https://infotype.pages.dev/calendar/feed/_IRE8BdVltbGitaB3smVFH8rwPEGDH3Cz_ZoQKXrx68.live"

    /// Opened from the "사이트 열기" button (sign-in with your passkey happens there).
    static let siteURL = URL(string: "https://infotype.pages.dev")!
}
