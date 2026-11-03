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
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(5 * 60))))
        }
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
                    Text(hhmm(block.start)).font(.caption.bold().monospacedDigit()).foregroundStyle(accent(for: block.title))
                    Text(block.title).font(.caption.weight(index == 0 ? .semibold : .regular)).foregroundStyle(accent(for: block.title).opacity(index == 0 ? 1 : 0.82)).lineLimit(1)
                }
            }
        }
    }

    // MARK: color system

    /// A stable accent by subject/category, with a vivid timeline palette inspired by Pocket Time.
    private func accent(for title: String) -> Color {
        let value = title.lowercased()
        let subjects: [(keys: [String], hex: UInt32)] = [
            (["국어", "문학", "독서", "언어", "korean"], 0xFF8FAD),
            (["수학", "math", "대수", "기하"], 0x70B7FF),
            (["영어", "english", "회화"], 0xB69CFF),
            (["과학", "물리", "화학", "생명", "지구과학", "science"], 0x63DDB2),
            (["사회", "역사", "한국사", "세계사", "윤리", "정치", "경제"], 0xFFC36B),
            (["체육", "운동", "스포츠", "pe"], 0xFF967D),
            (["음악", "합창"], 0xFF83C1),
            (["미술", "디자인"], 0xF08AE4),
            (["정보", "컴퓨터", "코딩", "기술", "가정"], 0x5FD5D0),
            (["급식", "점심", "밥"], 0xFFD166),
            (["할 일", "과제", "task"], 0xFFAD66),
            (["학원", "수업"], 0xA5C8FF)
        ]
        if let match = subjects.first(where: { entry in entry.keys.contains(where: { value.contains($0) }) }) {
            return Color(hex: match.hex)
        }
        let palette: [UInt32] = [0x8ED8D0, 0xA89BFF, 0xFF9FBA, 0xF5B96F, 0x7EB8FF, 0x7BD8A5, 0xD69BFF, 0xFF927D]
        let hash = value.unicodeScalars.reduce(17) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return Color(hex: palette[hash % palette.count])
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
                    VStack(spacing: 1) {
                        Text(String(current.title.prefix(3)))
                            .font(.system(size: 12, weight: .heavy, design: .rounded))
                            .lineLimit(1)
                        Text(timerInterval: entry.date...feed.time(current.end), pauseTime: nil, countsDown: true, showsHours: false)
                            .font(.system(size: 8, weight: .bold, design: .rounded).monospacedDigit())
                            .minimumScaleFactor(0.65)
                    }
                }
                .progressViewStyle(.circular)
                .tint(accent(for: current.title))
            } else if let first = next.first {
                ProgressView(timerInterval: entry.date...feed.time(first.start), countsDown: true) {
                    EmptyView()
                } currentValueLabel: {
                    VStack(spacing: 1) {
                        Text(hhmm(first.start))
                            .font(.system(size: 11, weight: .heavy, design: .rounded).monospacedDigit())
                        Text("NEXT").font(.system(size: 7, weight: .bold, design: .rounded))
                    }
                }
                .progressViewStyle(.circular)
                .tint(Color.nextBlue)
            } else {
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 2) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.nowGreen)
                        Text("완료").font(.system(size: 10, weight: .bold))
                    }
                }
            }
        case .accessoryRectangular:
            // A live progress bar (it moves by itself between updates): through the current class,
            // or, in free time, towards the next one; plus how far through the day's schedule.
            let sorted = feed.blocks.sorted { $0.start < $1.start }
            let finished = sorted.filter { feed.time($0.end) <= entry.date }.count
            VStack(alignment: .leading, spacing: 2) {
                if let current {
                    HStack(spacing: 5) {
                        Circle().fill(accent(for: current.title)).frame(width: 6, height: 6)
                        Text(current.title).font(.headline.bold()).lineLimit(1)
                        Spacer(minLength: 2)
                        Text("\(finished + 1)/\(sorted.count)").font(.system(size: 11, weight: .bold, design: .rounded).monospacedDigit()).foregroundStyle(Color.dim)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        countdown(feed, current)
                            .font(.system(size: 20, weight: .heavy, design: .rounded).monospacedDigit())
                            .foregroundStyle(accent(for: current.title))
                        Text("남음 · \(hhmm(current.end))까지").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.dim).lineLimit(1)
                    }
                    ProgressView(timerInterval: feed.time(current.start)...feed.time(current.end), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                        .progressViewStyle(.linear)
                        .tint(accent(for: current.title))
                } else if let first = next.first {
                    let since = sorted.last(where: { feed.time($0.end) <= entry.date }).map { feed.time($0.end) } ?? entry.date
                    HStack(spacing: 5) {
                        Image(systemName: "sparkles").foregroundStyle(Color.nextBlue)
                        Text("빈 시간").font(.headline.bold())
                        Spacer(minLength: 2)
                        Text("\(finished)/\(sorted.count)").font(.system(size: 11, weight: .bold, design: .rounded).monospacedDigit()).foregroundStyle(Color.dim)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(timerInterval: entry.date...feed.time(first.start), pauseTime: nil, countsDown: true, showsHours: true)
                            .font(.system(size: 18, weight: .heavy, design: .rounded).monospacedDigit())
                            .foregroundStyle(Color.nextBlue)
                        Text("뒤 \(first.title)").font(.system(size: 11, weight: .semibold)).lineLimit(1)
                    }
                    ProgressView(timerInterval: min(since, entry.date)...feed.time(first.start), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                        .progressViewStyle(.linear)
                        .tint(Color.nextBlue)
                } else {
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.nowGreen)
                        Text("오늘 일정 끝").font(.headline.bold())
                    }
                    ProgressView(value: 1).progressViewStyle(.linear).tint(Color.nowGreen)
                }
                if current != nil, let first = next.first {
                    Text("다음 \(hhmm(first.start)) \(first.title)")
                        .font(.caption2.bold()).foregroundStyle(Color.nextBlue).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .accessoryInline:
            if let current {
                (Text("● ").foregroundColor(accent(for: current.title)) + Text("\(current.title) ") + Text(timerInterval: entry.date...feed.time(current.end), pauseTime: nil, countsDown: true, showsHours: false))
            } else if let first = next.first {
                (Text("◷ ").foregroundColor(Color.nextBlue) + Text("\(hhmm(first.start)) \(first.title)"))
            } else {
                (Text(Image(systemName: "checkmark")).foregroundColor(Color.nowGreen) + Text(" 남은 일정 없음"))
            }
        #if os(watchOS)
        case .accessoryCorner:
            if let current {
                Text(String(current.title.prefix(4)))
                    .font(.system(size: 12, weight: .heavy, design: .rounded))
                    .foregroundStyle(accent(for: current.title))
                    .widgetCurvesContent()
                    .widgetLabel {
                        ProgressView(timerInterval: feed.time(current.start)...feed.time(current.end), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                            .tint(accent(for: current.title))
                    }
            } else {
                Text("여유")
                    .foregroundStyle(Color.nextBlue)
                    .widgetLabel(next.first.map { "\(hhmm($0.start)) · \($0.title)" } ?? "오늘 일정 끝")
            }
        #endif
        #if os(iOS)
        case .systemMedium:
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) { SiteLogo(size: 18); Text("INFOtype").font(.caption.bold()).foregroundStyle(.white); Spacer() }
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
                HStack(spacing: 7) { SiteLogo(size: 22); Text("INFOtype").font(.headline.bold()).foregroundStyle(.white); Spacer() }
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
                HStack(spacing: 5) { SiteLogo(size: 16); Text("INFOtype").font(.caption2.bold()).foregroundStyle(.white) }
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
                countdown(feed, current).font(.system(size: 34, weight: .bold).monospacedDigit()).foregroundStyle(.white)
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
                .containerBackground(for: .widget) { Color.ink }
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
