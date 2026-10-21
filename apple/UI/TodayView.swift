import SwiftUI
#if os(iOS)
import SafariServices
#endif

/// The app screen (iPhone, iPad and Apple Watch): the current block counts down by the second, then what is next, lunch and tasks.
struct TodayView: View {
    @State private var feed: LiveFeed?
    @State private var problem: String?
    @State private var showSite = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            scroll(now: context.date)
        }
        .background(Color.ink.ignoresSafeArea())
        .task { await reload() }
        .task {
            // Pick up changes to the schedule every five minutes while the app is open.
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 300_000_000_000)
                await reload()
            }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $showSite) { SafariView(url: Config.siteURL).ignoresSafeArea() }
        #endif
    }

    @ViewBuilder
    private func scroll(now: Date) -> some View {
        #if os(iOS)
        ScrollView { content(now: now).padding(20) }
            .refreshable { await reload() }
        #else
        ScrollView { content(now: now).padding(.horizontal, 4) }
        #endif
    }

    private func reload() async {
        let result = await LiveFeed.load()
        feed = result.feed
        problem = result.problem
    }

    #if os(watchOS)
    private let big: CGFloat = 38
    private let title: CGFloat = 24
    #else
    private let big: CGFloat = 64
    private let title: CGFloat = 40
    #endif

    @ViewBuilder
    private func content(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let feed {
                let current = feed.current(at: now)
                let next = feed.upcoming(at: now)

                if let current {
                    let end = feed.time(current.end)
                    let start = feed.time(current.start)
                    let left = max(0, Int(end.timeIntervalSince(now)))
                    Text(current.title)
                        .font(.system(size: title, weight: .bold))
                        .foregroundStyle(Color.nowGreen)
                        .minimumScaleFactor(0.6)
                    Text(String(format: "%d:%02d", left / 60, left % 60))
                        .font(.system(size: big, weight: .bold).monospacedDigit())
                        .foregroundStyle(.white)
                    Text("\(hhmm(current.start)) – \(hhmm(current.end))")
                        .font(.footnote)
                        .foregroundStyle(Color.dim)
                    ProgressView(value: min(1, max(0, now.timeIntervalSince(start) / max(1, end.timeIntervalSince(start)))))
                        .tint(Color.nowGreen)
                } else {
                    Text("지금은 빈 시간")
                        .font(.system(size: title * 0.8, weight: .bold))
                        .foregroundStyle(Color.dim)
                }

                if next.isEmpty {
                    Text("오늘 남은 일정이 없어요").font(.callout).foregroundStyle(Color.dim)
                }
                ForEach(Array(next.prefix(4).enumerated()), id: \.element.id) { index, block in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(hhmm(block.start))
                            .font(.headline.monospacedDigit())
                            .foregroundStyle(index == 0 ? Color.nextBlue : Color.dim)
                        Text(block.title)
                            .font(index == 0 ? .headline : .body)
                            .foregroundStyle(index == 0 ? Color.white : Color(hex: 0xD1D1D6))
                    }
                }

                if !feed.lunch.isEmpty { card("급식", feed.lunch.joined(separator: ", "), .mealYellow) }
                if !feed.tasks.isEmpty { card("할 일", "\(feed.tasks.count)개 · " + feed.tasks.prefix(3).joined(separator: ", "), .taskOrange) }
                ForEach(feed.events.prefix(2), id: \.self) { card("학교", $0, .eventPurple) }
            } else if let problem {
                Text(problem).font(.callout).foregroundStyle(Color.dim)
                Button("다시 불러오기") { Task { await reload() } }
            } else {
                ProgressView("서버를 깨우는 중이에요")
                    .tint(Color.dim)
                    .foregroundStyle(Color.dim)
            }

            #if os(iOS)
            Button { showSite = true } label: {
                Label("사이트 열기", systemImage: "safari")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .padding(.top, 8)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func card(_ label: String, _ text: String, _ color: Color) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label).font(.footnote.bold()).foregroundStyle(color)
            Text(text).font(.footnote).foregroundStyle(.white)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 3).padding(.vertical, 6)
        }
    }
}

#if os(iOS)
/// The site opens in a Safari sheet, so the passkey sign-in works exactly as it does in the browser.
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
#endif
