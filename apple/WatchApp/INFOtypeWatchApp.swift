import SwiftUI
import WatchKit

@main
struct INFOtypeWatchApp: App {
    init() { FeedSync.shared.start() }

    var body: some Scene {
        WindowGroup {
            WatchRootView()
        }
    }
}

// MARK: - Root: three pages you scroll through with the Digital Crown

/// 지금 (what is on now, with a ring) → 다음 (the rest of today) → 오늘 (lunch, tasks, school).
struct WatchRootView: View {
    @State private var feed: LiveFeed?
    @State private var problem: String?
    @State private var isSample = false
    @State private var page = 0

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let now = context.date
            Group {
                if let feed {
                    TabView(selection: $page) {
                        if let sitting = feed.sitting {
                            SittingPage(sitting: sitting, finished: { Task { await reload() } })
                                .tag(-1)
                                .containerBackground(Color.nowGreen.opacity(0.32).gradient, for: .tabView)
                        }
                        NowPage(feed: feed, now: now, isSample: isSample, problem: problem, retry: { Task { await reload() } })
                            .tag(0)
                            .containerBackground(nowTint(feed, now).gradient, for: .tabView)
                        NextPage(feed: feed, now: now)
                            .tag(1)
                            .containerBackground(Color.nextBlue.opacity(0.35).gradient, for: .tabView)
                        TodayInfoPage(feed: feed)
                            .tag(2)
                            .containerBackground(Color.mealYellow.opacity(0.28).gradient, for: .tabView)
                    }
                    .tabViewStyle(.verticalPage)
                } else if let problem {
                    ProblemView(message: problem, retry: { Task { await reload() } })
                } else {
                    ProgressView().tint(.nowGreen)
                }
            }
        }
        .task { await firstLoad() }
        .task {
            // Refresh every five minutes while the app is open.
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 300_000_000_000)
                await reload()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .infotypeFeedDidUpdate)) { _ in
            if let fresh = LiveFeed.cached() {
                feed = fresh
                isSample = false
                problem = nil
            }
        }
    }

    /// The first page's background follows what is happening: green during a class or plan, grey in free time.
    private func nowTint(_ feed: LiveFeed, _ now: Date) -> Color {
        feed.current(at: now) == nil ? Color.dim.opacity(0.35) : Color.nowGreen.opacity(0.38)
    }

    private func firstLoad() async {
        if let cached = LiveFeed.cached() {
            feed = cached
        } else {
            // Never sit on a spinner while the first request waits: show an example until real data arrives.
            feed = LiveFeed.sample
            isSample = true
        }
        await reload()
    }

    private func reload() async {
        let result = await LiveFeed.load()
        if let fresh = result.feed {
            feed = fresh
            isSample = false
            problem = nil
            // Studying something: open on that page; when it is finished, back to 지금.
            if fresh.sitting != nil && page == 0 { page = -1 }
            if fresh.sitting == nil && page == -1 { page = 0 }
        } else {
            problem = result.problem
        }
    }
}

// MARK: - 자료함: the sitting in progress

/// Studying a book or printout (started by scanning it): a running clock, and finishing it from the wrist.
/// Turn the Digital Crown to set the page reached.
struct SittingPage: View {
    let sitting: FeedSitting
    let finished: () -> Void
    @State private var page: Double
    @State private var busy = false
    @State private var problem: String?

    init(sitting: FeedSitting, finished: @escaping () -> Void) {
        self.sitting = sitting
        self.finished = finished
        _page = State(initialValue: Double(sitting.pageFrom + (sitting.unit == "회" ? 1 : 0)))
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                Text("공부 중").font(.system(size: 12, weight: .bold)).foregroundStyle(Color.nowGreen)
                Text(sitting.title).font(.system(size: 16, weight: .bold)).lineLimit(2).multilineTextAlignment(.center).foregroundStyle(.white)
                Text(timerInterval: sitting.started...Date.distantFuture, countsDown: false, showsHours: true)
                    .font(.system(size: 30, weight: .heavy, design: .rounded).monospacedDigit())
                    .foregroundStyle(.white)
                if sitting.isBook {
                    let label = sitting.unit == "회" ? "\(Int(page))회까지" : "p.\(Int(page))까지"
                    Text(label)
                        .font(.system(size: 20, weight: .bold, design: .rounded).monospacedDigit())
                        .padding(.vertical, 4).padding(.horizontal, 12)
                        .background(.white.opacity(0.14), in: Capsule())
                        .focusable()
                        .digitalCrownRotation($page, from: 0, through: 5000, by: 1, sensitivity: .medium, isContinuous: false, isHapticFeedbackEnabled: true)
                    Text("크라운을 돌려 쪽을 맞추세요").font(.system(size: 10)).foregroundStyle(.white.opacity(0.6))
                    Button(busy ? "저장 중…" : "끝내기") { finish(pageTo: Int(page), done: false) }
                        .tint(.nowGreen).disabled(busy)
                } else {
                    Button(busy ? "저장 중…" : "다 풀었어요") { finish(pageTo: nil, done: true) }
                        .tint(.nowGreen).disabled(busy)
                    Button("아직 남았어요") { finish(pageTo: nil, done: false) }.disabled(busy)
                }
                if let problem { Text(problem).font(.system(size: 10)).foregroundStyle(Color.taskOrange) }
            }
            .padding(.horizontal, 4)
        }
    }

    private func finish(pageTo: Int?, done: Bool) {
        busy = true
        problem = nil
        Task {
            do {
                try await LiveFeed.finishSitting(id: sitting.id, pageTo: pageTo, done: done)
                WKInterfaceDevice.current().play(.success)
                finished()
            } catch {
                problem = "저장하지 못했어요. 다시 눌러 주세요."
            }
            busy = false
        }
    }
}

// MARK: - Page 1: now

struct NowPage: View {
    let feed: LiveFeed
    let now: Date
    let isSample: Bool
    let problem: String?
    let retry: () -> Void

    var body: some View {
        let current = feed.current(at: now)
        let next = feed.upcoming(at: now).first
        VStack(spacing: 6) {
            HStack {
                Text(dateLabel(now)).font(.system(size: 13, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
                Spacer()
                if isSample {
                    Text("예시").font(.system(size: 11, weight: .bold)).padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.white.opacity(0.2), in: Capsule())
                }
            }

            if let current {
                ProgressRing(progress: progress(of: current), tint: color(for: current.title)) {
                    VStack(spacing: 0) {
                        Text(timerInterval: now...feed.time(current.end), pauseTime: nil, countsDown: true, showsHours: false)
                            .font(.system(size: 26, weight: .bold, design: .rounded).monospacedDigit())
                            .multilineTextAlignment(.center)
                            .foregroundStyle(.white)
                        Text("남음").font(.system(size: 11, weight: .semibold)).foregroundStyle(.white.opacity(0.65))
                    }
                }
                .frame(width: 104, height: 104)
                Text(current.title)
                    .font(.system(size: 19, weight: .bold))
                    .lineLimit(1).minimumScaleFactor(0.7)
                    .foregroundStyle(.white)
                Text("\(hhmm(current.start)) – \(hhmm(current.end))")
                    .font(.system(size: 13, weight: .medium).monospacedDigit())
                    .foregroundStyle(.white.opacity(0.7))
            } else if let next {
                Spacer(minLength: 2)
                Text("빈 시간").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
                Text(timerInterval: now...feed.time(next.start), pauseTime: nil, countsDown: true, showsHours: true)
                    .font(.system(size: 34, weight: .bold, design: .rounded).monospacedDigit())
                    .foregroundStyle(.white)
                HStack(spacing: 5) {
                    Circle().fill(color(for: next.title)).frame(width: 7, height: 7)
                    Text("\(hhmm(next.start)) \(next.title)")
                        .font(.system(size: 15, weight: .semibold)).lineLimit(1)
                        .foregroundStyle(.white)
                }
                Spacer(minLength: 2)
            } else {
                Spacer(minLength: 6)
                Image(systemName: "moon.stars.fill").font(.system(size: 30)).foregroundStyle(.white.opacity(0.85))
                Text("오늘 남은 일정 없음").font(.system(size: 16, weight: .semibold)).foregroundStyle(.white)
                Spacer(minLength: 6)
            }

            if let problem, isSample {
                Button("다시 시도", action: retry).font(.system(size: 13, weight: .semibold))
                Text(problem).font(.system(size: 10)).foregroundStyle(.white.opacity(0.6)).lineLimit(2)
            }
        }
        .padding(.horizontal, 4)
    }

    private func progress(of block: FeedBlock) -> Double {
        let total = feed.time(block.end).timeIntervalSince(feed.time(block.start))
        guard total > 0 else { return 0 }
        return min(1, max(0, now.timeIntervalSince(feed.time(block.start)) / total))
    }
}

/// A thick ring that fills as the current class goes by, with content in the middle.
struct ProgressRing<Content: View>: View {
    let progress: Double
    let tint: Color
    @ViewBuilder let content: () -> Content

    var body: some View {
        ZStack {
            Circle().stroke(.white.opacity(0.18), lineWidth: 9)
            Circle()
                .trim(from: 0, to: max(0.02, progress))
                .stroke(tint, style: StrokeStyle(lineWidth: 9, lineCap: .round))
                .rotationEffect(.degrees(-90))
            content()
        }
        .padding(5)
    }
}

// MARK: - Page 2: the rest of today

struct NextPage: View {
    let feed: LiveFeed
    let now: Date

    var body: some View {
        let rest = feed.blocks.filter { feed.time($0.end) > now }.sorted { $0.start < $1.start }
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                Text("남은 일정").font(.system(size: 15, weight: .bold)).foregroundStyle(.white)
                if rest.isEmpty {
                    Text("오늘은 끝났어요").font(.system(size: 14)).foregroundStyle(.white.opacity(0.7)).padding(.top, 6)
                }
                ForEach(rest) { block in
                    let isNow = feed.time(block.start) <= now
                    HStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 2).fill(color(for: block.title)).frame(width: 4)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(block.title)
                                .font(.system(size: 16, weight: .semibold))
                                .lineLimit(1).minimumScaleFactor(0.75)
                                .foregroundStyle(.white)
                            Text(isNow ? "지금 · \(hhmm(block.end))까지" : "\(hhmm(block.start)) – \(hhmm(block.end))")
                                .font(.system(size: 12, weight: .medium).monospacedDigit())
                                .foregroundStyle(isNow ? Color.nowGreen : .white.opacity(0.65))
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 6).padding(.horizontal, 8)
                    .background(.white.opacity(isNow ? 0.16 : 0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
            .padding(.horizontal, 2)
        }
    }
}

// MARK: - Page 3: lunch, tasks, school

struct TodayInfoPage: View {
    let feed: LiveFeed

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("오늘").font(.system(size: 15, weight: .bold)).foregroundStyle(.white)
                InfoCard(icon: "fork.knife", title: "급식", tint: .mealYellow,
                         lines: feed.lunch.isEmpty ? ["급식 정보 없음"] : Array(feed.lunch.prefix(6)))
                if let plans = feed.plans, !plans.isEmpty {
                    InfoCard(icon: "books.vertical.fill", title: "오늘 분량", tint: .nextBlue,
                             lines: plans.prefix(4).map { $0.left > 0 ? "\($0.title) \($0.left)\($0.unit)" : "\($0.title) 끝" })
                }
                InfoCard(icon: "checklist", title: "할 일 \(feed.tasks.count)개", tint: .taskOrange,
                         lines: feed.tasks.isEmpty ? ["남은 할 일 없음"] : Array(feed.tasks.prefix(4)))
                if !feed.events.isEmpty {
                    InfoCard(icon: "graduationcap.fill", title: "학교", tint: .eventPurple, lines: Array(feed.events.prefix(3)))
                }
            }
            .padding(.horizontal, 2)
        }
    }
}

struct InfoCard: View {
    let icon: String
    let title: String
    let tint: Color
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(title, systemImage: icon)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(tint)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line).font(.system(size: 14, weight: .medium)).foregroundStyle(.white).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct ProblemView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: "wifi.exclamationmark").font(.system(size: 26)).foregroundStyle(Color.taskOrange)
            Text(message).font(.system(size: 12)).multilineTextAlignment(.center).foregroundStyle(.white.opacity(0.8))
            Button("다시 시도", action: retry)
        }
    }
}

// MARK: - Helpers

/// Same subject palette as the website, picked by the title so a subject keeps its colour.
private let subjectPalette: [Color] = [0x86ACD7, 0x8BBCA3, 0xD9A099, 0xB6A4D8, 0xD7B77C, 0x8FC5BF, 0xD6A1B6, 0xAAA5BC].map { Color(hex: $0) }

func color(for title: String) -> Color {
    if title.contains("점심") || title.contains("저녁") || title.contains("식사") { return .mealYellow }
    if title.contains("귀가") { return .dim }
    // "3교시 영어A" and "영어A" share a colour: drop the period prefix before hashing.
    let name = title.replacingOccurrences(of: #"^\d+교시\s*"#, with: "", options: .regularExpression)
    var h: UInt32 = 0
    for scalar in name.unicodeScalars { h = h &* 31 &+ scalar.value }
    return subjectPalette[Int(h % UInt32(subjectPalette.count))]
}

private func dateLabel(_ date: Date) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "ko_KR")
    f.timeZone = LiveFeed.kst.timeZone
    f.dateFormat = "M/d (E)"
    return f.string(from: date)
}
