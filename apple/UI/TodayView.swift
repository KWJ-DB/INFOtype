import SwiftUI
#if os(iOS)
import SafariServices
#endif

/// Native INFOtype dashboard for iPhone, iPad and Apple Watch.
struct TodayView: View {
    @State private var feed: LiveFeed?
    @State private var problem: String?
    @State private var showSite = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            scroll(now: context.date)
        }
        .background(Color.appCanvas.ignoresSafeArea())
        .task { await reload() }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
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
        ScrollView {
            content(now: now)
                .padding(.horizontal, 20)
                .padding(.top, 12)
                .padding(.bottom, 28)
        }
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
    private let big: CGFloat = 60
    private let title: CGFloat = 30
    #endif

    @ViewBuilder
    private func content(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            #if os(iOS)
            HStack(spacing: 12) {
                INFOtypeMark(size: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text("INFOtype").font(.system(size: 23, weight: .bold, design: .rounded)).foregroundStyle(Color.primaryInk)
                    Text(Date.now.formatted(.dateTime.month(.abbreviated).day().weekday(.wide)))
                        .font(.subheadline).foregroundStyle(Color.secondaryInk)
                }
                Spacer()
                Image(systemName: "sparkles")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Color.brandIndigo)
                    .padding(11)
                    .background(Color.white.opacity(0.8), in: Circle())
            }
            #endif

            if let feed {
                let current = feed.current(at: now)
                let next = feed.upcoming(at: now)

                #if os(iOS)
                currentCard(feed: feed, current: current, now: now)
                #else
                if let current {
                    watchCurrentCard(feed: feed, current: current, now: now)
                } else {
                    watchFreeCard(next: next)
                }
                #endif

                #if os(iOS)
                sectionHeader("다음 일정", subtitle: next.isEmpty ? "오늘 일정이 거의 끝났어요" : "차근차근 하나씩")
                VStack(spacing: 0) {
                    if next.isEmpty {
                        emptyRow("오늘 남은 일정이 없어요", symbol: "checkmark.circle")
                    } else {
                        ForEach(Array(next.prefix(5).enumerated()), id: \.element.id) { index, block in
                            HStack(spacing: 12) {
                                Text(hhmm(block.start))
                                    .font(.system(size: 14, weight: .bold, design: .rounded).monospacedDigit())
                                    .foregroundStyle(index == 0 ? Color.brandIndigo : Color.secondaryInk)
                                    .frame(width: 52, alignment: .leading)
                                RoundedRectangle(cornerRadius: 2).fill(index == 0 ? Color.brandIndigo : Color.lineSoft).frame(width: 3, height: 30)
                                Text(block.title).font(.system(size: 15, weight: index == 0 ? .semibold : .medium))
                                    .foregroundStyle(Color.primaryInk).lineLimit(1)
                                Spacer()
                                if index == 0 { Image(systemName: "arrow.up.right").font(.caption.bold()).foregroundStyle(Color.brandIndigo) }
                            }
                            .padding(.horizontal, 14).padding(.vertical, 10)
                            if index < min(next.count, 5) - 1 { Divider().overlay(Color.lineSoft).padding(.leading, 14) }
                        }
                    }
                }
                .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.lineSoft, lineWidth: 1))

                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                    if !feed.lunch.isEmpty {
                        infoCard(title: "오늘의 급식", detail: feed.lunch.prefix(3).joined(separator: " · "), symbol: "fork.knife", tint: Color(hex: 0xD99B23), background: Color(hex: 0xFFF5D9))
                    }
                    if !feed.tasks.isEmpty {
                        infoCard(title: "할 일", detail: "\(feed.tasks.count)개 · " + feed.tasks.prefix(2).joined(separator: " · "), symbol: "checklist", tint: Color(hex: 0xD97745), background: Color(hex: 0xFFF0E7))
                    }
                    if !feed.events.isEmpty {
                        infoCard(title: "학교 알림", detail: feed.events.prefix(2).joined(separator: " · "), symbol: "calendar", tint: Color(hex: 0x7668D8), background: Color(hex: 0xF0EDFF))
                    }
                }
                #else
                if !next.isEmpty {
                    VStack(alignment: .leading, spacing: 7) {
                        Label("다음 일정", systemImage: "arrow.right.circle.fill")
                            .font(.system(size: 12, weight: .bold, design: .rounded))
                            .foregroundStyle(Color(hex: 0x9CA4FF))
                        ForEach(Array(next.prefix(3).enumerated()), id: \.element.id) { index, block in
                            watchNextRow(block, highlight: index == 0)
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(hex: 0x1B1D28), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                }
                if !feed.lunch.isEmpty { watchInfoCard("오늘의 급식", feed.lunch.prefix(2).joined(separator: " · "), symbol: "fork.knife", tint: Color(hex: 0xFFD166)) }
                if !feed.tasks.isEmpty { watchInfoCard("할 일", "\(feed.tasks.count)개 · " + feed.tasks.prefix(2).joined(separator: " · "), symbol: "checkmark.circle", tint: Color(hex: 0xFFAD7A)) }
                #endif
            } else if let problem {
                VStack(alignment: .leading, spacing: 10) {
                    INFOtypeMark(size: 44)
                    Text("일정을 불러오지 못했어요").font(.headline).foregroundStyle(Color.primaryInk)
                    Text(problem).font(.subheadline).foregroundStyle(Color.secondaryInk)
                    Button("다시 시도") { Task { await reload() } }.buttonStyle(.borderedProminent).tint(Color.brandIndigo)
                }
                .padding(18).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 20))
            } else {
                HStack(spacing: 12) {
                    ProgressView().tint(Color.brandIndigo)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("일정을 준비하고 있어요").font(.headline).foregroundStyle(Color.primaryInk)
                        Text("처음 연결할 때 잠시 걸릴 수 있어요").font(.caption).foregroundStyle(Color.secondaryInk)
                    }
                }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 20))
            }

            #if os(iOS)
            Button { showSite = true } label: {
                HStack(spacing: 10) {
                    Image(systemName: "globe")
                    Text("INFOtype 전체 기능 열기").fontWeight(.semibold)
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.footnote.bold())
                }
                .foregroundStyle(.white)
                .padding(17)
                .background(LinearGradient(colors: [Color.brandIndigo, Color(hex: 0x6979E8)], startPoint: .leading, endPoint: .trailing), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
            }
            .buttonStyle(.plain)
            .padding(.top, 2)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    #if os(iOS)
    private func currentCard(feed: LiveFeed, current: FeedBlock?, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("지금 진행 중", systemImage: "waveform.path")
                    .font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.82))
                Spacer()
                Circle().fill(Color(hex: 0xA6F0C6)).frame(width: 7, height: 7)
                Text("LIVE").font(.system(size: 10, weight: .heavy, design: .rounded)).tracking(1).foregroundStyle(.white.opacity(0.9))
            }
            if let current {
                Text(current.title)
                    .font(.system(size: title, weight: .bold, design: .rounded))
                    .foregroundStyle(.white).lineLimit(2).minimumScaleFactor(0.7)
                HStack(alignment: .lastTextBaseline, spacing: 8) {
                    Text(String(format: "%d:%02d", max(0, Int(feed.time(current.end).timeIntervalSince(now))) / 60, max(0, Int(feed.time(current.end).timeIntervalSince(now))) % 60))
                        .font(.system(size: big, weight: .bold, design: .rounded).monospacedDigit())
                        .foregroundStyle(.white)
                    Text("남음").font(.subheadline.weight(.medium)).foregroundStyle(.white.opacity(0.72))
                }
                ProgressView(value: min(1, max(0, now.timeIntervalSince(feed.time(current.start)) / max(1, feed.time(current.end).timeIntervalSince(feed.time(current.start))))))
                    .tint(Color(hex: 0xA6F0C6))
                    .background(.white.opacity(0.2), in: Capsule())
                Text("\(hhmm(current.start)) – \(hhmm(current.end))")
                    .font(.caption.weight(.medium).monospacedDigit()).foregroundStyle(.white.opacity(0.78))
            } else {
                Text("지금은 여유 시간").font(.system(size: 25, weight: .bold, design: .rounded)).foregroundStyle(.white)
                Text("다음 일정을 확인해 보세요").font(.subheadline).foregroundStyle(.white.opacity(0.78))
            }
        }
        .padding(22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x397FC6), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private func sectionHeader(_ title: String, subtitle: String) -> some View {
        HStack(alignment: .lastTextBaseline) {
            Text(title).font(.system(size: 19, weight: .bold, design: .rounded)).foregroundStyle(Color.primaryInk)
            Spacer()
            Text(subtitle).font(.caption).foregroundStyle(Color.secondaryInk)
        }.padding(.top, 2)
    }

    private func emptyRow(_ text: String, symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.subheadline).foregroundStyle(Color.secondaryInk).padding(16)
    }

    private func infoCard(title: String, detail: String, symbol: String, tint: Color, background: Color) -> some View {
        VStack(alignment: .leading, spacing: 11) {
            Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 34, height: 34).background(.white.opacity(0.8), in: RoundedRectangle(cornerRadius: 11))
            Text(title).font(.system(size: 14, weight: .bold, design: .rounded)).foregroundStyle(Color.primaryInk)
            Text(detail).font(.caption).foregroundStyle(Color.secondaryInk).lineLimit(3).multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
        .padding(14)
        .background(background, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
    #endif

    #if os(watchOS)
    private func watchCurrentCard(feed: LiveFeed, current: FeedBlock, now: Date) -> some View {
        let remaining = max(0, Int(feed.time(current.end).timeIntervalSince(now)))
        let tint = watchTint(current.title)
        let duration = max(1, feed.time(current.end).timeIntervalSince(feed.time(current.start)))
        let elapsed = min(1, max(0, now.timeIntervalSince(feed.time(current.start)) / duration))
        return VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 5) {
                Circle().fill(tint).frame(width: 6, height: 6)
                Text(current.title)
                    .font(.system(size: 14, weight: .bold, design: .rounded))
                    .foregroundStyle(.white)
                    .lineLimit(1).minimumScaleFactor(0.75)
                Spacer(minLength: 0)
                Text("NOW")
                    .font(.system(size: 8, weight: .heavy, design: .rounded))
                    .tracking(0.8)
                    .foregroundStyle(Color(hex: 0x8CE5BD))
            }
            HStack(spacing: 11) {
                ZStack {
                    Circle().stroke(Color(hex: 0x252B35), lineWidth: 6)
                    Circle().trim(from: 0, to: elapsed).stroke(tint, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    VStack(spacing: 0) {
                        Text("\(max(0, remaining / 60))").font(.system(size: 20, weight: .heavy, design: .rounded).monospacedDigit()).foregroundStyle(.white)
                        Text("분 남음").font(.system(size: 8, weight: .medium)).foregroundStyle(Color(hex: 0xA5A9B8))
                    }
                }
                .frame(width: 76, height: 76)
                VStack(alignment: .leading, spacing: 6) {
                    Text("\(hhmm(current.start)) – \(hhmm(current.end))")
                        .font(.system(size: 10, weight: .semibold, design: .rounded).monospacedDigit())
                        .foregroundStyle(Color(hex: 0xD4D9E2))
                    Text("\(Int(elapsed * 100))% 진행")
                        .font(.system(size: 10, weight: .bold, design: .rounded).monospacedDigit())
                        .foregroundStyle(tint)
                    Text(String(format: "%d:%02d 남음", remaining / 60, remaining % 60))
                        .font(.system(size: 10, weight: .medium, design: .rounded).monospacedDigit())
                        .foregroundStyle(Color(hex: 0xA5A9B8))
                }
                Spacer(minLength: 0)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x16181F), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(tint.opacity(0.18), lineWidth: 1))
    }

    private func watchFreeCard(next: [FeedBlock]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: next.isEmpty ? "checkmark.circle.fill" : "sparkles")
                .font(.system(size: 20, weight: .semibold)).foregroundStyle(Color(hex: 0x8CE5BD))
            Text(next.isEmpty ? "오늘 일정 끝!" : "지금은 여유 시간")
                .font(.system(size: 17, weight: .bold, design: .rounded)).foregroundStyle(.white)
            if let first = next.first {
                Text("다음 · \(hhmm(first.start)) \(first.title)")
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(Color(hex: 0xA5A9C0)).lineLimit(2)
            } else {
                Text("오늘도 수고했어요").font(.system(size: 11)).foregroundStyle(Color(hex: 0xA5A9C0))
            }
        }
        .padding(13).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x1B1D28), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
    }

    private func watchNextRow(_ block: FeedBlock, highlight: Bool) -> some View {
        let nowParts = LiveFeed.kst.dateComponents([.hour, .minute], from: Date())
        let nowMinutes = (nowParts.hour ?? 0) * 60 + (nowParts.minute ?? 0)
        let minutesUntil = max(0, block.start - nowMinutes)
        return HStack(spacing: 7) {
            Image(systemName: watchSymbol(block.title))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(watchTint(block.title))
                .frame(width: 25, height: 25)
                .background(watchTint(block.title).opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title).font(.system(size: 12, weight: highlight ? .bold : .medium, design: .rounded))
                    .foregroundStyle(highlight ? .white : Color(hex: 0xC8CAD8)).lineLimit(1)
                Text("\(hhmm(block.start)) · \(minutesUntil < 60 ? "\(minutesUntil)분 후" : "\(minutesUntil / 60)시간 \(minutesUntil % 60)분 후")")
                    .font(.system(size: 9, weight: .medium, design: .rounded)).monospacedDigit()
                    .foregroundStyle(Color(hex: 0xA5A9B8))
            }
            Spacer(minLength: 0)
            if highlight { Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(watchTint(block.title)) }
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .background(highlight ? Color.white.opacity(0.06) : Color.clear, in: RoundedRectangle(cornerRadius: 9))
    }

    private func watchInfoCard(_ title: String, _ detail: String, symbol: String, tint: Color) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 12, weight: .bold)).foregroundStyle(tint).frame(width: 22, height: 22)
                .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 7))
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 11, weight: .bold, design: .rounded)).foregroundStyle(.white)
                Text(detail).font(.system(size: 10)).foregroundStyle(Color(hex: 0xB8BCD0)).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x1B1D28), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private func watchSymbol(_ title: String) -> String {
        let value = title.lowercased()
        if ["수학", "math", "대수", "기하"].contains(where: { value.contains($0) }) { return "function" }
        if ["영어", "english", "회화"].contains(where: { value.contains($0) }) { return "character.bubble" }
        if ["과학", "물리", "화학", "생명", "지구과학", "science"].contains(where: { value.contains($0) }) { return "flask" }
        if ["사회", "역사", "한국사", "세계사", "윤리", "정치", "경제"].contains(where: { value.contains($0) }) { return "globe.asia.australia" }
        if ["체육", "운동", "스포츠", "pe"].contains(where: { value.contains($0) }) { return "figure.run" }
        if ["음악", "합창"].contains(where: { value.contains($0) }) { return "music.note" }
        if ["미술", "디자인"].contains(where: { value.contains($0) }) { return "paintpalette" }
        if ["정보", "컴퓨터", "코딩", "기술", "가정"].contains(where: { value.contains($0) }) { return "laptopcomputer" }
        if ["국어", "문학", "독서", "언어", "korean"].contains(where: { value.contains($0) }) { return "book.closed" }
        if ["급식", "점심", "밥"].contains(where: { value.contains($0) }) { return "fork.knife" }
        if ["할 일", "과제", "task"].contains(where: { value.contains($0) }) { return "checklist" }
        return "calendar"
    }
    private func watchTint(_ title: String) -> Color {
        let value = title.lowercased()
        let subjects: [(keys: [String], hex: UInt32)] = [
            (["국어", "문학", "독서", "언어", "korean"], 0xFF8FAD),
            (["수학", "math", "대수", "기하"], 0x70B7FF),
            (["영어", "english", "회화"], 0x65A7E8),
            (["과학", "물리", "화학", "생명", "지구과학", "science"], 0x63DDB2),
            (["사회", "역사", "한국사", "세계사", "윤리", "정치", "경제"], 0xFFC36B),
            (["체육", "운동", "스포츠", "pe"], 0xFF967D),
            (["음악", "합창"], 0xFF83C1),
            (["미술", "디자인"], 0xE9A1B8),
            (["정보", "컴퓨터", "코딩", "기술", "가정"], 0x5FD5D0),
            (["급식", "점심", "밥"], 0xFFD166),
            (["할 일", "과제", "task"], 0xFFAD66),
            (["학원", "수업"], 0x8CB7D9)
        ]
        if let match = subjects.first(where: { entry in entry.keys.contains(where: { value.contains($0) }) }) {
            return Color(hex: match.hex)
        }
        let palette: [UInt32] = [0x7BC8B5, 0x6DA9E8, 0xF1A4B6, 0xE8B65F, 0x7DBBA0, 0xE58E79, 0x8CB7D9, 0xC4A47A]
        let hash = value.unicodeScalars.reduce(17) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return Color(hex: palette[hash % palette.count])
    }
    #endif

    private func card(_ label: String, _ text: String, _ color: Color) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label).font(.footnote.bold()).foregroundStyle(color)
            Text(text).font(.footnote).foregroundStyle(.white)
            Spacer(minLength: 0)
        }.padding(10).background(Color.card, in: RoundedRectangle(cornerRadius: 12))
    }
}

#if os(iOS)
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
#endif
