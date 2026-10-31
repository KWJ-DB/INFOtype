# INFOtype Raspberry Pi Home Station

Raspberry Pi 4 home station: the monitor shows only two actions.

- **위치 변경**: choose a saved destination, then scan each book's existing INFOtype QR/barcode label with the USB webcam.
- **공부하기**: scan a book's existing label, press the on-screen start button, then enter the finished page/round and save at the end.

## Setup

1. Install Raspberry Pi OS Desktop (64-bit) and connect the USB webcam and monitor.
2. Connect the Pi to the home network.
3. Open a terminal and run:

```bash
sudo apt update
sudo apt install -y chromium
git clone https://github.com/KWJ-DB/INFOtype.git
cd INFOtype
chmod +x raspberry-pi/start-kiosk.sh raspberry-pi/install-autostart.sh
./raspberry-pi/start-kiosk.sh
```

The kiosk opens `https://infotype.pages.dev/home-station` in a dedicated Chromium profile and requests camera access for the INFOtype scanner. Sign in with the existing INFOtype account on the first run.

To open the kiosk automatically after each Raspberry Pi desktop login, run:

```bash
./raspberry-pi/install-autostart.sh
```

For a hands-off power-on experience, enable Desktop Auto Login in Raspberry Pi Configuration. The INFOtype kiosk then opens automatically after the desktop session starts.

To use another host, set `INFOTYPE_HOME_URL` before launching the script.

Press `Alt+F4` to leave kiosk mode for maintenance.

## Data and security

- INFOtype's existing authenticated API remains the source of truth.
- No Supabase credentials, service-role keys, database URLs, or session tokens are placed on the Pi.
- No database migration or new table is required.
- Location changes update only the selected book's location. Study sessions use the existing materials start/finish API.
- The local Chromium profile stores the normal signed-in browser session and camera permission; keep the Pi physically secure and sign out before disposing of it.
- The USB webcam is used for QR/barcode labels already attached to registered books. It does not identify an unlabelled book from its cover.


## Use an iPhone as the camera (instead of the USB webcam)

The iPhone shows a large split-flap clock with seconds while its front camera sends video directly to the Raspberry Pi without displaying a camera preview.

1. Update the Pi checkout to the latest `main` branch (`git pull origin main`), then start the kiosk as usual.
2. On the Pi's INFOtype Home Station, press **아이폰 연결**. Leave the eight-character pairing code visible.
3. On the iPhone, open Safari and visit `https://infotype.pages.dev/home-camera`. Sign in to the same INFOtype account as the Pi if asked.
4. Enter the code and allow camera access. Keep both devices on the same Wi-Fi network.
5. Once connected, the iPhone screen shows only the large clock (hours, minutes, and seconds); the front camera stays active without a visible preview. The Pi's scanner reads that stream in the existing **위치 변경** and **공부하기** screens.

The camera video travels directly between the two devices over WebRTC. The INFOtype API is used only to exchange short-lived pairing/connection messages; video is not uploaded to INFOtype or stored. Pairing codes and signaling are temporary in server memory. They expire after 30 minutes without the iPhone heartbeat, with a hard 24-hour maximum. A server restart requires pairing again. No database migration or Supabase change is involved.

A short two-note beep plays on the Raspberry Pi whenever a new label is recognized. Connect speakers or use the monitor's audio output and make sure the Pi's volume is turned up.

For reliable all-day use, keep the iPhone plugged in. The page requests the Screen Wake Lock API and shows whether it was granted. If the page cannot keep the display awake, set **Settings → Display & Brightness → Auto-Lock → Never** while it is acting as the camera clock. Keep the clock page in the foreground: iOS may suspend camera capture when Safari is sent to another app or the phone is locked. The clock-only page hides the preview, but it is not a true iOS background camera service. If the phone and Pi cannot establish a direct peer connection on the network, check that both are on the same Wi-Fi and that the router is not isolating wireless clients.
