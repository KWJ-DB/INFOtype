# INFOtype Home Station — Raspberry Pi 4

This is a fixed home station with a monitor and the existing USB webcam. **No USB barcode scanner is required.** Hold a book's existing INFOtype QR/barcode label in front of the Pi webcam.

## What the station does

1. **Move books:** open INFOtype → 자료함 → 위치 이동 스캔. Choose a saved destination on the monitor (or scan a printed location QR), then present books one at a time to the USB webcam. INFOtype changes only each book's `materials.location`.
2. **Start studying:** open 자료함 → 스캔하고 시작. Present the book label to the webcam, then press the on-screen start button.
3. **Finish studying:** use the on-screen 집중 bar → 끝내기, enter the page/round reached, and save. Existing study sessions, pages, tasks, and progress remain in INFOtype.

The monitor is the control surface. A keyboard and mouse are useful for first setup; no physical GPIO buttons or extra sensors are needed.

## Hardware connections

- Pi 4 micro-HDMI 0 → HDMI monitor
- USB webcam → Pi USB-A port
- Keyboard/mouse → USB ports for setup (optional after kiosk is configured)
- Power → existing USB-C supply (verify it is rated for Pi 4, 5V/3A or 5.1V/3A)
- Network → home Wi-Fi or Ethernet

No new barcode scanner, RFID reader, PIR sensor, relay, or separate database is part of this design.

## 1. Install Raspberry Pi OS Desktop

Use Raspberry Pi Imager: https://www.raspberrypi.com/software/

Choose:
- Device: Raspberry Pi 4
- OS: Raspberry Pi OS (64-bit) **with Desktop**
- Hostname: `infotype-home`
- Time zone: `Asia/Seoul`
- Wi-Fi: your home network, or connect Ethernet
- Create a non-default Linux user

Desktop is intentional: the monitor displays INFOtype in Chromium and the USB webcam is accessed by the browser. Lite is not the right choice for this monitor-first workflow.

Do not overwrite an SD card that contains files you need. Imager erases the selected card.

## 2. Connect and test the webcam

Open a terminal on the Pi:

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y ffmpeg v4l-utils usbutils
lsusb
v4l2-ctl --list-devices
v4l2-ctl --device=/dev/video0 --list-formats-ext
```

The webcam may appear as `/dev/video0`; use the device path shown by `--list-devices` if it differs.

Optional local snapshot test:

```bash
mkdir -p "$HOME/infotype-home/photos"
bash raspberry-pi/camera-test.sh
```

The script writes a timestamped JPEG locally. It does not upload images.

## 3. Open INFOtype and grant camera access

Open Chromium and visit:

```
https://infotype.pages.dev/materials
```

Sign in to the existing INFOtype account. When Chromium asks for camera access, allow the USB webcam for this HTTPS site. Do not save any Supabase service key or database password on the Pi.

Test:
- 자료함 → **위치 이동 스캔**: choose a destination on the monitor, then show a book label to the webcam.
- 자료함 → **스캔하고 시작**: show a book label, then press the on-screen start button.
- During study, use the on-screen **끝내기** control and save the page/round reached.

For stable scanning, place the camera 20–35 cm from the book label, use diffuse lighting, and keep the QR/barcode flat and in focus.

## 4. Kiosk mode on the monitor

First sign in and grant the camera permission in ordinary Chromium. Then copy `raspberry-pi/start-kiosk.sh` to the Pi and run:

```bash
chmod +x raspberry-pi/start-kiosk.sh
INFOtype_HOME_URL=https://infotype.pages.dev/materials bash raspberry-pi/start-kiosk.sh
```

The script opens the existing Materials page full-screen in a separate Chromium profile. Sign in once in that profile and grant camera permission there too. The profile keeps its own site session and camera permission on the Pi.

Exit kiosk with `Alt+F4` or switch to a terminal with `Ctrl+Alt+F2`.

## Security and data preservation

- INFOtype on Pages remains the source of truth.
- The Pi does not connect directly to Supabase.
- Never store `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, passkey secrets, or copied session cookies in Pi scripts.
- Do not expose SSH or the webcam to the public internet.
- The existing materials API and current signed-in user's session perform book lookups and location updates.
- Location moves change only `materials.location`; they do not alter account records, study progress, tasks, ISBNs, or book codes.

## Camera limitation

A single fixed USB webcam cannot reliably infer which book moved or its shelf from a general image. The reliable workflow is to show the book's own QR/barcode label to the webcam; location is selected on-screen or by scanning a location QR. The Pi camera is not used for continuous room surveillance or automatic shelf-content guessing.
