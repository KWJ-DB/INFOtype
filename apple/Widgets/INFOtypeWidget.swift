import SwiftUI
import WidgetKit

struct TodayEntry: TimelineEntry {
    let date: Date
    let feed: LiveFeed?
    let problem: String?
}

/// One entry now and one at every moment a block starts or ends, so the widget changes by itself
/// (and its timers count down live) without asking the system to wake it every minute.
struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry { TodayEntry(date: Date(), feed: .sample, problem: nil) }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        if context.isPreview {
            completion(TodayEntry(date: Date(), feed: .sample, problem: nil))
            return
        }
        Task {
            let result = await LiveFeed.load()
            completion(TodayEntry(date: Date(), feed: result.feed, problem: result.problem))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        Task {
            let result = await LiveFeed.load()
            let now = Date()
            var dates = [now]
            if let feed = result.feed { dates += Array(feed.boundaries(after: now).prefix(40)) }
            let entries = dates.map { TodayEntry(date: $0, feed: result.feed, problem: result.problem) }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(15 * 60))))
        }
    }
}


/// Exact native SwiftUI recreation of web/public/favicon.svg.
private struct SiteLogo: View {
    let size: CGFloat

    var body: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                .fill(Color(hex: 0x1B1D21))
            Capsule()
                .fill(.white)
                .frame(width: size * 36 / 64, height: size * 5 / 64)
                .offset(x: size * 14 / 64, y: size * 16 / 64)
            Capsule()
                .fill(.white)
                .frame(width: size * 5 / 64, height: size * 27 / 64)
                .offset(x: size * 29.5 / 64, y: size * 21 / 64)
            Circle()
                .fill(Color(hex: 0x2F6FEB))
                .frame(width: size * 9 / 64, height: size * 9 / 64)
                .offset(x: size * 39.5 / 64, y: size * 39.5 / 64)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}

struct TodayWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TodayEntry

    var body: some View {
        if let feed = entry.feed {
            content(feed)
        } else {
            Text(entry.problem ?? "불러오는 중").font(.caption).foregroundStyle(Color.dim)
        }
    }

    // MARK: pieces

    private func countdown(_ feed: LiveFeed, _ block: FeedBlock) -> Text {
        Text(timerInterval: entry.date...feed.time(block.end), pauseTime: nil, countsDown: true, showsHours: false)
    }

    private func bar(_ feed: LiveFeed, _ block: FeedBlock) -> some View {
        ProgressView(timerInterval: feed.time(block.start)...feed.time(block.end), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
            .tint(Color.nowGreen)
    }

    private func upcomingRows(_ next: [FeedBlock], limit: Int) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if next.isEmpty { Text("오늘 남은 일정 없음").font(.caption).foregroundStyle(Color.dim) }
            ForEach(Array(next.prefix(limit).enumerated()), id: \.element.id) { index, block in
                HStack(spacing: 8) {
                    Text(hhmm(block.start)).font(.caption.bold().monospacedDigit()).foregroundStyle(index == 0 ? Color.nextBlue : Color.dim)
                    Text(block.title).font(.caption).foregroundStyle(index == 0 ? Color.white : Color(hex: 0xD1D1D6)).lineLimit(1)
                }
            }
        }
    }

    // MARK: families

    @ViewBuilder
    private func content(_ feed: LiveFeed) -> some View {
        let current = feed.current(at: entry.date)
        let next = feed.upcoming(at: entry.date)
        switch family {
        case .accessoryCircular:
            if let current {
                ProgressView(timerInterval: feed.time(current.start)...feed.time(current.end), countsDown: false) { EmptyView() } currentValueLabel: {
                    Text(String(current.title.prefix(3))).font(.system(size: 13, weight: .bold))
                }
                .progressViewStyle(.circular)
            } else {
                ZStack {
                    AccessoryWidgetBackground()
                    Text(next.first.map { hhmm($0.start) } ?? "–").font(.system(size: 13, weight: .bold).monospacedDigit())
                }
            }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                if let current {
                    Text(current.title).font(.headline).lineLimit(1)
                    countdown(feed, current).font(.system(size: 22, weight: .bold).monospacedDigit())
                } else {
                    Text("빈 시간").font(.headline)
                }
                if let first = next.first { Text("\(hhmm(first.start)) \(first.title)").font(.caption).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .accessoryInline:
            if let current {
                Text("\(current.title) ") + Text(timerInterval: entry.date...feed.time(current.end), pauseTime: nil, countsDown: true, showsHours: false)
            } else if let first = next.first {
                Text("\(hhmm(first.start)) \(first.title)")
            } else {
                Text("남은 일정 없음")
            }
        #if os(watchOS)
        case .accessoryCorner:
            if let current {
                Text(String(current.title.prefix(4)))
                    .widgetCurvesContent()
                    .widgetLabel {
                        ProgressView(timerInterval: feed.time(current.start)...feed.time(current.end), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                    }
            } else {
                Text("빈 시간").widgetLabel(next.first.map { "\(hhmm($0.start)) \($0.title)" } ?? "")
            }
        #endif
        #if os(iOS)
        case .systemMedium:
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) { SiteLogo(size: 20); Text("INFOtype").font(.caption.bold()).foregroundStyle(Color.primaryInk); Spacer() }
                HStack(alignment: .top, spacing: 16) {
                nowBlock(feed, current)
                VStack(alignment: .leading, spacing: 6) {
                    upcomingRows(next, limit: 4)
                    if !feed.lunch.isEmpty { Text("급식 " + feed.lunch.prefix(4).joined(separator: ", ")).font(.caption2).foregroundStyle(Color.mealYellow).lineLimit(2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        case .systemLarge:
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) { SiteLogo(size: 26); VStack(alignment: .leading, spacing: 1) { Text("INFOtype").font(.headline.bold()).foregroundStyle(Color.primaryInk); Text("오늘의 흐름").font(.caption2).foregroundStyle(Color.secondaryInk) }; Spacer() }
                nowBlock(feed, current)
                upcomingRows(next, limit: 5)
                if !feed.lunch.isEmpty { labeled("급식", feed.lunch.joined(separator: ", "), .mealYellow) }
                if !feed.tasks.isEmpty { labeled("할 일", "\(feed.tasks.count)개 · " + feed.tasks.prefix(3).joined(separator: ", "), .taskOrange) }
                ForEach(feed.events.prefix(2), id: \.self) { labeled("학교", $0, .eventPurple) }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .systemSmall:
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) { SiteLogo(size: 18); Text("INFOtype").font(.caption2.bold()).foregroundStyle(Color.primaryInk) }
                nowBlock(feed, current)
                Spacer(minLength: 0)
                if let first = next.first { Text("\(hhmm(first.start)) \(first.title)").font(.caption2).foregroundStyle(Color.nextBlue).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        #endif
        default:
            if let current { Text(current.title) } else { Text("빈 시간") }
        }
    }

    #if os(iOS)
    @ViewBuilder
    private func nowBlock(_ feed: LiveFeed, _ current: FeedBlock?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let current {
                Text(current.title).font(.system(size: 20, weight: .bold)).foregroundStyle(Color.nowGreen).lineLimit(1).minimumScaleFactor(0.6)
                countdown(feed, current).font(.system(size: 34, weight: .bold).monospacedDigit()).foregroundStyle(Color.primaryInk)
                bar(feed, current)
            } else {
                Text("지금은 빈 시간").font(.system(size: 18, weight: .bold)).foregroundStyle(Color.dim)
            }
        }
    }

    private func labeled(_ label: String, _ text: String, _ color: Color) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(label).font(.caption.bold()).foregroundStyle(color)
            Text(text).font(.caption).foregroundStyle(.white).lineLimit(2)
        }
    }
    #endif
}

struct TodayWidget: Widget {
    let kind = "INFOtypeToday"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TodayProvider()) { entry in
            TodayWidgetView(entry: entry)
                .containerBackground(for: .widget) { Color.appCanvas }
        }
        .configurationDisplayName("오늘")
        .description("지금 수업과 남은 시간, 다음 일정, 급식")
        .supportedFamilies(Self.families)
    }

    #if os(watchOS)
    static let families: [WidgetFamily] = [.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner]
    #else
    static let families: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline]
    #endif
}

@main
struct INFOtypeWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
    }
}
