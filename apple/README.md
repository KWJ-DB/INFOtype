# INFOtype — iPhone, iPad, Apple Watch

An app for each device, plus widgets (iPhone home/lock screen) and complications (Apple Watch face).
They read today's schedule from the site's widget feed; nothing else is stored on the device.

What you get
- **iPhone / iPad app**: the current lesson counts down by the second, then what is next, lunch and tasks. The app uses Apple AuthenticationServices for native passkey login (no Safari handoff). Pull down to refresh.
- **iPhone widgets**: small, medium, large (home screen) and circular, rectangular, inline (lock screen). Timers count down live and the widget changes by itself at every bell.
- **Apple Watch app** and **complications**: circular, rectangular, corner and inline.

## Set up (once, on your Mac)

1. Install Xcode from the App Store and open it once (accept the licence). Install XcodeGen: `brew install xcodegen`.
2. Open `Shared/Config.swift` and paste your feed address into `feedURL`: on the site, **설정 → 캘린더 내보내기·가져오기 → 위젯·애플워치용 주소**, copy it and change the ending `.png` to `.json`.
3. Open `project.yml` and change `BUNDLE_ID_PREFIX` to something unique to you (e.g. `com.yourname`). Optionally put your Team ID in `DEVELOPMENT_TEAM`.
4. In this folder run `./generate-project.sh`. It runs XcodeGen and applies/verifies the Xcode 26 watch-app embedding workaround, then creates `INFOtype.xcodeproj`; open it.
5. For each of the four targets (INFOtype, INFOtypeWidgets, INFOtypeWatch, INFOtypeWatchWidgets): **Signing & Capabilities → Team → your Apple ID (Personal Team)**.
6. Connect the iPhone with a cable (the watch must be paired to it), choose the **INFOtype** scheme and your iPhone, press Run. The first time, trust the developer on the phone: **설정 → 일반 → VPN 및 기기 관리**. Turn on Developer Mode if the phone asks (설정 → 개인정보 보호 및 보안 → 개발자 모드).
7. The watch app installs along with the phone app (it can take a minute; also check the Watch app on the phone → "Available Apps"). Add the widget: long-press the home screen → **+** → INFOtype. On the watch: long-press the face → **Edit** → complications → INFOtype.
8. iPad: choose the iPad as the run destination in step 6 (same app).

## Good to know
- With a free Apple ID the app expires after 7 days; run it again from Xcode to renew. A paid developer account (yearly) lasts a year.
- **Xcode 26 watch install fix:** use `./generate-project.sh`, not plain `xcodegen`. It patches the generated iOS host's watch-app embedding path and checks that the old `Watch/` path is gone. After running it, reopen the project and Clean Build Folder before installing.
- **Native passkey login:** the app requests a server challenge in its WKWebView session, invokes Apple AuthenticationServices, then posts the signed assertion to the existing server-side WebAuthn verifier. This requires the `webcredentials:infotype.pages.dev` Associated Domains entitlement and the matching `/.well-known/apple-app-site-association` file. Free Personal Team provisioning may reject this entitlement; if Xcode reports that capability is unsupported, native passkey login cannot be tested with that signing team. The code has not been compiled or device-tested here.
- The feed address is a secret: anyone with it can read today's schedule. If it leaks, press "주소 바꾸기" on the site and paste the new one into `Config.swift`.
- The site's server can be asleep; the first load may take up to a minute, the app says so. The last good copy is kept for widgets.
- Nothing here was compiled where it was written (no Xcode there), so expect to fix a typo or two: paste the red error into the chat.
