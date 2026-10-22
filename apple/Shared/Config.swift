import Foundation

enum Config {
    /// JSON feed used by the iPhone widgets and Apple Watch. The .live endpoint is HTML.
    static let feedURL = "https://infotype-api.onrender.com/calendar/feed/_IRE8BdVltbGitaB3smVFH8rwPEGDH3Cz_ZoQKXrx68.json"

    /// Opened from the "사이트 열기" button (sign-in with your passkey happens there).
    static let siteURL = URL(string: "https://infotype.pages.dev")!
}
