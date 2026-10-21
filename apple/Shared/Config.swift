import Foundation

enum Config {
    /// Paste the address from the site: 설정 > 캘린더 내보내기·가져오기 > "위젯·애플워치용 주소".
    /// It ends in `.png`; change that ending to `.json`.
    /// Example: "https://infotype.pages.dev/calendar/feed/AbCdEf…xyz.json"
    static let feedURL = "https://infotype.pages.dev/calendar/feed/_IRE8BdVltbGitaB3smVFH8rwPEGDH3Cz_ZoQKXrx68.json"

    /// Opened from the "사이트 열기" button (sign-in with your passkey happens there).
    static let siteURL = URL(string: "https://infotype.pages.dev")!
}
