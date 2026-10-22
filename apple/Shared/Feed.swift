import Foundation
import SwiftUI

/// One block of today (a lesson, an event, a task with a time). Times are minutes after midnight, Korea time.
struct FeedBlock: Codable, Hashable, Identifiable {
    let title: String
    let start: Int
    let end: Int
    var id: String { "\(start)-\(end)-\(title)" }
}

/// Today as the site's widget feed describes it (`.json` address, the `live` part).
struct LiveFeed: Codable, Hashable {
    let date: String
    let blocks: [FeedBlock]
    let lunch: [String]
    let tasks: [String]
    let events: [String]
}

private struct FeedEnvelope: Codable { let live: LiveFeed }

enum FeedError: LocalizedError {
    case notConfigured
    case badResponse(Int)

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Config.swift에 위젯 주소를 넣어 주세요."
        case .badResponse(let code): return "서버 응답 오류 (HTTP \(code))"
        }
    }
}

extension LiveFeed {
    static let kst: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Seoul") ?? .current
        return c
    }()

    private static let cacheKey = "infotype.lastFeed"

    /// Fetches today's feed. A copy is kept so a widget still has something to show without a network.
    static func fetch() async throws -> LiveFeed {
        guard !Config.feedURL.contains("PASTE"), let url = URL(string: Config.feedURL) else { throw FeedError.notConfigured }
        // Bypass URLSession and intermediary CDN caches so schedule edits show up on the next refresh.
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        var query = components?.queryItems ?? []
        query.removeAll { $0.name == "_refresh" }
        query.append(URLQueryItem(name: "_refresh", value: String(Int(Date().timeIntervalSince1970))))
        components?.queryItems = query
        let freshURL = components?.url ?? url
        var request = URLRequest(url: freshURL)
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.setValue("no-cache, no-store, max-age=0", forHTTPHeaderField: "Cache-Control")
        request.setValue("no-cache", forHTTPHeaderField: "Pragma")
        request.timeoutInterval = 65
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw FeedError.badResponse(status) }
        let decoder = JSONDecoder()
        // Accept both the usual { "live": {...} } envelope and a direct feed payload.
        let feed: LiveFeed
        if let envelope = try? decoder.decode(FeedEnvelope.self, from: data) {
            feed = envelope.live
        } else {
            feed = try decoder.decode(LiveFeed.self, from: data)
        }
        UserDefaults.standard.set(data, forKey: cacheKey)
        return feed
    }

    /// The last feed that was fetched, if it is still about today.
    static func cached() -> LiveFeed? {
        guard let data = UserDefaults.standard.data(forKey: cacheKey) else { return nil }
        // Keep the last known schedule available when the watch is offline, including after midnight.
        if let envelope = try? JSONDecoder().decode(FeedEnvelope.self, from: data) { return envelope.live }
        return try? JSONDecoder().decode(LiveFeed.self, from: data)
    }

    static func load() async -> (feed: LiveFeed?, problem: String?) {
        do {
            return (try await fetch(), nil)
        } catch {
            if let old = cached() { return (old, nil) }
            let detail: String
            if let feedError = error as? LocalizedError, let description = feedError.errorDescription {
                detail = description
            } else if let urlError = error as? URLError {
                detail = "네트워크 오류 (\(urlError.code.rawValue): \(urlError.localizedDescription))"
            } else if error is DecodingError {
                detail = "피드 JSON 구조 오류: \(error.localizedDescription)"
            } else {
                detail = error.localizedDescription
            }
            return (nil, "일정 피드 오류: \(detail)")
        }
    }

    static func todayString(_ date: Date = Date()) -> String {
        let f = DateFormatter()
        f.calendar = kst
        f.timeZone = kst.timeZone
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    var midnight: Date {
        let f = DateFormatter()
        f.calendar = Self.kst
        f.timeZone = Self.kst.timeZone
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: date) ?? Self.kst.startOfDay(for: Date())
    }

    func time(_ minutes: Int) -> Date { midnight.addingTimeInterval(TimeInterval(minutes * 60)) }
    func current(at now: Date) -> FeedBlock? { blocks.first { time($0.start) <= now && now < time($0.end) } }
    func upcoming(at now: Date) -> [FeedBlock] { blocks.filter { time($0.start) > now }.sorted { $0.start < $1.start } }

    /// The moments the display changes: where a block starts or ends.
    func boundaries(after now: Date) -> [Date] {
        Set(blocks.flatMap { [time($0.start), time($0.end)] }).filter { $0 > now }.sorted()
    }

    static var sample: LiveFeed {
        let n = Self.kst.dateComponents([.hour, .minute], from: Date())
        let m = (n.hour ?? 10) * 60 + (n.minute ?? 0)
        return LiveFeed(
            date: todayString(),
            blocks: [FeedBlock(title: "영어A", start: m - 12, end: m + 38), FeedBlock(title: "수학", start: m + 48, end: m + 98), FeedBlock(title: "과학", start: m + 108, end: m + 158)],
            lunch: ["잡곡밥", "소고기미역국", "닭강정"],
            tasks: ["영어 단어 시험 준비"],
            events: ["2학기 2차 지필평가"]
        )
    }
}

func hhmm(_ minutes: Int) -> String {
    String(format: "%02d:%02d", (minutes / 60) % 24, minutes % 60)
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
    static let appCanvas = Color(hex: 0xF5F6FC)
    static let primaryInk = Color(hex: 0x20243A)
    static let secondaryInk = Color(hex: 0x7B8098)
    static let brandIndigo = Color(hex: 0x6F7BE7)
    static let lineSoft = Color(hex: 0xE8EAF4)
    static let ink = Color(hex: 0x0D0E12)
    static let card = Color(hex: 0x1A1C23)
    static let nowGreen = Color(hex: 0x30D158)
    static let nextBlue = Color(hex: 0x64D2FF)
    static let mealYellow = Color(hex: 0xFFD60A)
    static let taskOrange = Color(hex: 0xFF9F0A)
    static let eventPurple = Color(hex: 0xBF5AF2)
    static let dim = Color(hex: 0x8E8E93)
}
