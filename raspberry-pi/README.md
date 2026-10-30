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
