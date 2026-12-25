# WebFlash

Write Arduino code in the browser and upload it to an ESP8266 or ESP32 over USB. No Arduino IDE on your computer.

## Open it

1. Go to https://codespaces.new/Stefannnn1234/WebFlash?quickstart=1 in **Chrome or Edge** and press the green button.
2. Wait for WebFlash to open in a new tab. If it does not, open the **Ports** tab at the bottom and click the globe next to 8080.
3. The first start installs the compilers on the online machine, which takes a few minutes. ESP8266 is ready first.
4. Plug in the board, press **Upload to board** and pick its port.

Use the same link next time. It continues the same machine with your sketches still there.

## Good to know

- The free GitHub plan covers 60 hours a month on the 2-core machine. It goes to sleep after 30 idle minutes. Stop it sooner at https://github.com/codespaces.
- GitHub deletes a machine that has not been used for 30 days. **File → Back up all sketches to GitHub** stores them in this repository. Keep the repository private if your sketches contain WiFi passwords.
- If no port shows up, try a USB cable that carries data. If the board has a CH340 chip and no driver is present, press **CH340 without a driver**.
- If the chip does not answer, hold BOOT (or FLASH) while pressing Upload.

## How it works

`server.js` stores sketches and runs `arduino-cli` on the online machine. `public/app.js` receives the compiled files and writes them to the chip from the browser with Espressif's esptool-js. `setup.sh` installs the compilers. `test/` flashes a simulated chip.
