# INFOtype Home Node (Raspberry Pi 4)

This folder contains the optional home-side USB camera setup for INFOtype.

## Intended responsibilities

- Keep a Raspberry Pi 4 (4 GB) powered on at home.
- Connect the existing USB webcam and verify that it can take a still image.
- Keep camera captures local until an authenticated INFOtype upload flow is implemented.
- The iPhone remains the device that scans a location QR and book QR labels and changes a material's location in INFOtype.

The Pi is **not** a second inventory database and does not need a Supabase connection. Do not put `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, passkey secrets, or a user's session cookie on the Pi.

A single fixed camera cannot reliably determine which individual book moved between shelves. Do not treat camera images as proof of a book's location. The phone's explicit QR scan is the source of location changes.

## 1. Operating system

Use Raspberry Pi OS Lite (64-bit). Set:

- Hostname: `infotype-home`
- Time zone: `Asia/Seoul`
- SSH: enabled
- Network: home Wi-Fi or Ethernet
- User: a non-default personal Linux user

Do not overwrite an SD card that contains files you need. Raspberry Pi Imager erases the selected card.

## 2. Install camera tools

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y ffmpeg v4l-utils usbutils
```

Connect the USB webcam, then inspect it:

```bash
lsusb
v4l2-ctl --list-devices
v4l2-ctl --device=/dev/video0 --list-formats-ext
```

The webcam may appear as `/dev/video0`; use the device path shown by `--list-devices` if it differs.

## 3. Capture a local test image

From the repository root on the Pi:

```bash
mkdir -p "$HOME/infotype-home/photos"
bash raspberry-pi/camera-test.sh
```

The script writes a timestamped JPEG to `~/infotype-home/photos`. It does not upload the image or contact the INFOtype database.

## 4. Network and security

- Prefer Ethernet or a stable home Wi-Fi connection.
- Reserve a DHCP address for hostname `infotype-home` in the home router if desired.
- Do not forward SSH, camera, or development-server ports from the public internet.
- Do not expose the webcam stream publicly.
- Keep the Pi's OS packages updated.
- If remote access is added later, use a private VPN or a narrowly scoped, revocable device credential.
- INFOtype remains the source of truth. The Pi must never write directly to Supabase.

## 5. What is and is not automatic

The phone workflow in INFOtype changes a book's saved location: scan a printed location QR, then scan the book labels being moved. The Pi camera is initially for local still-image capture and later authenticated camera integration. It does not automatically track book movement with the current hardware alone.
