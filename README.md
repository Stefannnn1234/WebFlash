# WebFlash

Write Arduino code in your browser and upload it to an **ESP8266 or ESP32** over USB. No Arduino IDE to install.

**[See what it does](https://stefannnn1234.github.io/WebFlash/)**

[![Open WebFlash](https://github.com/codespaces/badge.svg)](https://codespaces.new/Stefannnn1234/WebFlash?quickstart=1)

![WebFlash with a sketch on the left and the serial monitor on the right](docs/screenshot.png)

- About 450 boards, with chip detection
- Serial monitor
- Arduino library search, and libraries from a GitHub link
- Click a compile error to jump to the line
- Stops before writing if the chosen board doesn't match the chip

## What you need

- **Chrome or Edge on a computer**, or **Chrome on an Android phone or tablet**. Firefox 151 or newer has the needed feature too, but hasn't been tested. Safari can't upload.
- A free GitHub account
- An ESP8266 or ESP32 and a USB cable that carries data

## Start

1. Press **Open in GitHub Codespaces** above, then the green button.
2. Open the link shown in the Terminal. Keep the first tab open.
3. Wait while the compilers install. This takes a few minutes and happens once.
4. Plug in the board, press **Upload to board** and pick its port.

Use the same button next time to continue with your sketches.

## From a phone

**Android** (new, tell us how it goes on your board): connect the board with a USB-C cable, open WebFlash in Chrome and press **Upload to board**. The phone powers the board and no driver is needed. It works with CH340, CP210x and FTDI chips, and with boards that have native USB. A board with a micro-USB socket needs a USB-C to micro-USB cable or an OTG adapter. If a USB-C board gets no power from a C-to-C cable, use an OTG adapter with a normal USB-A cable. Keep the screen on during the upload.

**iPhone and iPad:** you can write and check code, but not upload. Apple doesn't let any browser there reach USB boards, and that includes Chrome.

## Cost and privacy

WebFlash runs on a machine in **your own** GitHub account, and only you can open it. GitHub's free plan includes 60 hours a month on this machine size. It goes to sleep when idle, and you can stop it at [github.com/codespaces](https://github.com/codespaces).

GitHub deletes machines that aren't used for 30 days, so keep a copy with **File → Download all sketches**. Don't set port 8080 to public: anyone with the link could then read and change your sketches.

## If it doesn't work

| Problem | Try this |
|---|---|
| No port in the list | Use another cable or USB socket. Many cables only charge. |
| Still no port on a computer | Press **USB without a driver**. On Windows a driver may still be needed. |
| The chip did not answer | Hold BOOT (or FLASH) while pressing Upload. Let go when writing starts. |
| The port could not be opened | Close other programs that use it, such as Arduino IDE. |
| Upload fails halfway | Choose a lower upload speed at the bottom. |

Otherwise, [report the problem](https://github.com/Stefannnn1234/WebFlash/issues).

## Run it yourself

On Linux with Node 22.2 or newer: `npm ci && npm start`, then open http://localhost:8080. There is no login, so don't put it on the open internet.

`server.js` stores sketches and runs `arduino-cli`. `public/app.js` writes the compiled files to the chip from the browser. `setup.sh` installs the compilers. `test/` uploads to a simulated chip.

## License and credits

[MIT](LICENSE). WebFlash uses [esptool-js](https://github.com/espressif/esptool-js) (Apache 2.0) and [CodeMirror](https://codemirror.net/5/) (MIT), and the Chakra Petch and Figtree fonts ([OFL](docs/fonts/LICENSE.txt)). It downloads [arduino-cli](https://github.com/arduino/arduino-cli) and the [ESP8266](https://github.com/esp8266/Arduino) and [ESP32](https://github.com/espressif/arduino-esp32) Arduino cores, which have their own licenses.

WebFlash is an independent project, not affiliated with Arduino, Espressif or GitHub.
