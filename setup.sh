#!/usr/bin/env bash
# Installs the Arduino compiler and the ESP8266 / ESP32 toolchains into .arduino/
# Runs on the online machine only. Nothing is installed on your own computer.
set -euo pipefail
cd "$(dirname "$0")"
CLI_VERSION=1.3.1
ESP8266=3.1.2
ESP32=3.3.13
A="$PWD/.arduino"
mkdir -p "$A"
if ! command -v python3 >/dev/null; then sudo apt-get update && sudo apt-get install -y python3; fi
if [ ! -x "$A/arduino-cli" ]; then
  echo "Downloading arduino-cli $CLI_VERSION"
  case "$(uname -m)" in aarch64|arm64) arch=ARM64;; *) arch=64bit;; esac
  curl -fsSL --retry 3 "https://github.com/arduino/arduino-cli/releases/download/v$CLI_VERSION/arduino-cli_${CLI_VERSION}_Linux_$arch.tar.gz" | tar xz -C "$A" arduino-cli
fi
cat > "$A/cli.yaml" <<Y
directories:
  data: $A/data
  user: $A/user
  downloads: $A/staging
board_manager:
  additional_urls:
    - https://arduino.esp8266.com/stable/package_esp8266com_index.json
    - https://espressif.github.io/arduino-esp32/package_esp32_index.json
library:
  enable_unsafe_install: true
network:
  connection_timeout: 1800s
Y
cli() { "$A/arduino-cli" --config-file "$A/cli.yaml" --no-color "$@"; }
retry() { for i in 1 2 3; do "$@" && return 0; echo "Attempt $i failed, trying again"; sleep 5; done; return 1; }
echo "Updating indexes"
retry cli core update-index
retry cli lib update-index
echo "Installing ESP8266 support"
retry cli core install "esp8266:esp8266@$ESP8266"
touch "$A/esp8266.ready"
echo "Installing ESP32 support (large download)"
retry cli core install "esp32:esp32@$ESP32"
touch "$A/esp32.ready"
rm -rf "$A/staging"
echo "Setup finished"
