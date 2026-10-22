import SwiftUI

@main
struct INFOtypeWatchApp: App {
    var body: some Scene {
        WindowGroup {
            WatchDashboardView()
                .preferredColorScheme(.light)
        }
    }
}

/// Watch app mirrors the key information exposed by the watch complication.
struct WatchDashboardView: View {
    @State private var feed: LiveFeed?
    @State private var problem: String?
    @State private var showingOfflineSample = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { timeline in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 7) {
                        SiteLogo(size: 24)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("INFOtype").font(.headline.bold()).foregroundStyle(Color.primaryInk)
                            Text("오늘의 흐름 · v1.0.1 (2)").font(.caption2).foregroundStyle(Color.secondaryInk)
                        }
                    }

                    if showingOfflineSample {
                        Text("오프라인 예시 화면 · 실제 일정 연결 대기 중")
                            .font(.caption2)
                            .foregroundStyle(Color.secondaryInk)
                            .padding(.horizontal, 8)
                        if let problem {
                            Text(problem)
                                .font(.system(size: 10))
                                .foregroundStyle(Color.red)
                                .textSelection(.enabled)
                            Button("다시 시도") { Task { await reload() } }
                        }
                    }

                    if let feed {
                        let now = timeline.date
                        let current = feed.current(at: now)
                        let next = feed.upcoming(at: now)

                        VStack(alignment: .leading, spacing: 5) {
                            Text(current == nil ? "지금은 빈 시간" : "지금 진행 중")
                                .font(.caption.bold()).foregroundStyle(Color.secondaryInk)
                            if let current {
                                Text(current.title)
                                    .font(.system(size: 20, weight: .bold, design: .rounded))
                                    .foregroundStyle(Color.brandIndigo).lineLimit(2)
                                Text(timerInterval: now...feed.time(current.end), pauseTime: nil, countsDown: true, showsHours: false)
                                    .font(.system(size: 32, weight: .bold, design: .rounded).monospacedDigit())
                                    .foregroundStyle(Color.primaryInk)
                                Text("\(hhmm(current.start))–\(hhmm(current.end))")
                                    .font(.caption2).foregroundStyle(Color.secondaryInk)
                            } else {
                                Text("여유 시간").font(.title3.bold()).foregroundStyle(Color.primaryInk)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color(hex: 0xEEF0FF), in: RoundedRectangle(cornerRadius: 16))

                        VStack(alignment: .leading, spacing: 7) {
                            Text("다음 일정").font(.caption.bold()).foregroundStyle(Color.primaryInk)
                            if next.isEmpty {
                                Text("남은 일정 없음").font(.caption).foregroundStyle(Color.secondaryInk)
                            } else {
                                ForEach(Array(next.prefix(4)), id: \.id) { block in
                                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                                        Text(hhmm(block.start))
                                            .font(.caption2.bold().monospacedDigit())
                                            .foregroundStyle(Color.brandIndigo)
                                        Text(block.title)
                                            .font(.caption).foregroundStyle(Color.primaryInk).lineLimit(1)
                                    }
                                }
                            }
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(hex: 0xF5F6FC), in: RoundedRectangle(cornerRadius: 16))

                        if !feed.lunch.isEmpty {
                            detailCard("급식", feed.lunch.prefix(4).joined(separator: ", "), Color(hex: 0xFFF5D9), Color(hex: 0xA36B00))
                        }
                        if !feed.tasks.isEmpty {
                            detailCard("할 일", feed.tasks.prefix(3).joined(separator: ", "), Color(hex: 0xFFF0E7), Color(hex: 0xB75B2D))
                        }
                        if !feed.events.isEmpty {
                            detailCard("학교", feed.events.prefix(2).joined(separator: ", "), Color(hex: 0xF0EDFF), Color(hex: 0x7668D8))
                        }
                    } else if let problem {
                        Text(problem).font(.caption).foregroundStyle(Color.secondaryInk)
                        Button("다시 시도") { Task { await reload() } }
                    } else {
                        ProgressView("불러오는 중").font(.caption).tint(Color.brandIndigo)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
            }
        }
        .task {
            if let cached = LiveFeed.cached() {
                feed = cached
                showingOfflineSample = false
            } else {
                // Never leave the watch app stuck on a spinner while the first network request waits.
                feed = LiveFeed.sample
                showingOfflineSample = true
            }
            await reload()
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 300_000_000_000)
                await reload()
            }
        }
    }

    private func detailCard(_ title: String, _ detail: String, _ background: Color, _ foreground: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.bold()).foregroundStyle(foreground)
            Text(detail).font(.caption2).foregroundStyle(Color.primaryInk).lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(background, in: RoundedRectangle(cornerRadius: 14))
    }

    private func reload() async {
        // Render the last known schedule immediately; do not make the watch wait on the network.
        if let cached = LiveFeed.cached() {
            feed = cached
            problem = nil
            showingOfflineSample = false
        } else if feed == nil {
            feed = LiveFeed.sample
            showingOfflineSample = true
        }
        let result = await LiveFeed.load()
        if let fresh = result.feed {
            feed = fresh
            problem = nil
            showingOfflineSample = false
        } else if showingOfflineSample {
            problem = result.problem
        } else if feed == nil {
            problem = result.problem
        }
    }
}
